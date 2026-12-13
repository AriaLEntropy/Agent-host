import { join } from "node:path";
import {
  startArtifactMaintenance,
  stopArtifactMaintenance,
} from "../bus/artifact-maintenance.js";
import { acceptCommand, loadCommandLog, setCommandLogPath } from "../bus/commands.js";
import { putUpload, setArtifactPublisher } from "../bus/artifacts.js";
import { loadBusState } from "../bus/persistence.js";
import { busStore, hostPlatform } from "../bus/store.js";
import { createEphemeralKeyPair } from "../bus/relay-crypto.js";
import { RelayLink } from "../bus/relay-link.js";
import { setRelayOffer } from "../bus/relay-offer.js";
import { registerWithRelay } from "../bus/relay-registration.js";
import {
  applyHostSettings,
  flushConnectorSettings,
  reconcileAcpSessionsNow,
  refreshAgents,
  setRelayArtifactFetcher,
  startConnectorWatcher,
  startDedicatedConnectors,
  stopConnectorWatcher,
} from "../connectors/runtime.js";
import {
  checkRelayHealth,
  ensureAgentId,
  hostDataDir,
  loadConfig,
  requireRelayConfig,
  saveConfig,
  type Config,
} from "../config.js";
import {
  createLogger,
  initializeLogging,
  logPublic,
  shutdownLogging,
} from "../platform/log.js";
import { protectSecret, revealSecret } from "../platform/secret-store.js";
import { pair } from "../tunnel/pairing.js";
import { RelayClient } from "../tunnel/relay-client.js";
import { PLUGIN_VERSION } from "../tunnel/version.js";

/**
 * 启动前的本机准备：日志、命令日志、快照持久化、身份与 Agent 发现。
 *
 * CLI 的 `up` 和各条检查命令都走这里，桌面托盘也复用同一份，
 * 避免“CLI 能列 Agent、托盘列不出来”的两套启动逻辑。
 */
export async function prepareHost(): Promise<Config> {
  // 日志初始化失败不能挡住启动：文件出口失败时退回 stderr
  await initializeLogging().catch(() => undefined);
  setCommandLogPath(join(hostDataDir(), "commands.json"));
  await loadCommandLog();
  const config = await ensureAgentId(await loadConfig());
  applyHostSettings({
    projectsRoot: config.projectsRoot,
    allowMobileNewProjects: config.allowMobileNewProjects,
  });
  const statePath = join(hostDataDir(), "bus-state.json");
  busStore.configurePersistence(statePath);
  const state = await loadBusState(statePath);
  if (state) busStore.hydrate(state, config.agentId ?? "");
  busStore.identify({
    agentId: config.agentId ?? "",
    hostName: config.hostName,
    hostVersion: PLUGIN_VERSION,
    platform: hostPlatform(),
  });
  const found = await refreshAgents().catch(() => undefined);
  // 一档连接器不等手机下命令才立起来：Claude / Codex 的历史会话要在这时补进列表
  if (found) startDedicatedConnectors(found.agents);
  // ACP 的首轮对账也别等 60 秒定时器；OpenCode 的历史会话开机就该在
  void reconcileAcpSessionsNow().catch(() => undefined);
  createLogger("agent-host", "lifecycle").info("host prepared", {
    version: logPublic(PLUGIN_VERSION),
    platform: process.platform,
    agents: found?.agents.length ?? 0,
  });
  return config;
}

export type StartHostOptions = {
  /** CLI `up` 为 true：未配对时直接进入扫码；桌面托盘为 false，先显示「未配对」 */
  pairIfMissing?: boolean;
  /** 桌面托盘跳过启动前探活：Relay 暂时不可达也要起托盘，让连接自己重试 */
  skipRelayHealth?: boolean;
  /** 主机凭据被 Relay 拒绝时通知调用方（CLI 退出，桌面转「未配对」） */
  onAuthRejected?: (detail: string) => void;
  /** 手机端解散整组：Relay 已吊销全部凭据，调用方清掉本机配对状态 */
  onGroupRevoked?: () => void;
};

export type StartedHost = {
  config: Config;
  /** 未配对时没有 Relay 连接 */
  client?: RelayClient;
  /** 阶段二协议连接；没有注册成功时为空 */
  protocolLink?: RelayLink;
  stop: () => Promise<void>;
};

/**
 * 启动 Relay 连接与 ACP 清单热监视。
 *
 * 只做一次「起进程」这件事；状态展示、开关和菜单都交给调用方。
 */
export async function startHost(options: StartHostOptions = {}): Promise<StartedHost> {
  const prepared = await prepareHost();
  // 桌面首次启动：未配对也别因为缺 PUBLIC_RELAY_URL 直接崩，托盘先显示「未配对」
  if (!prepared.hostToken && !options.pairIfMissing) {
    return { config: prepared, stop: makeStop(undefined, undefined) };
  }
  let config = requireRelayConfig(prepared, "up");
  if (!options.skipRelayHealth) await checkRelayHealth(config);

  let client: RelayClient | undefined;
  let protocolLink: RelayLink | undefined;
  if (!config.hostToken) {
    config = await pair(config);
  }

  client = new RelayClient(config, {
    onAuthRejected: (detail) => options.onAuthRejected?.(detail),
    onGroupRevoked: () => {
      const next: Config = { ...config };
      delete next.hostId;
      delete next.hostToken;
      delete next.e2eeMasterKey;
      delete next.protocolAgentId;
      delete next.protocolAgentToken;
      delete next.protocolPairId;
      delete next.protocolGroupKey;
      protocolLink?.stop();
      setArtifactPublisher(undefined);
      setRelayArtifactFetcher(undefined);
      setRelayOffer(undefined);
      void saveConfig(next)
        .catch(() => undefined)
        .finally(() => {
          client?.stop();
          options.onGroupRevoked?.();
        });
    },
  });
  await client.start();
  // 清单增删改后自动重新发现 agent；失败只记日志，不影响隧道
  await startConnectorWatcher();
  // 产物 7 天保留期要有真的执行者，否则磁盘只涨不消
  startArtifactMaintenance();
  const startAndSchedule = async (): Promise<RelayLink | undefined> => {
    const started = await startProtocolLink(config).catch((error) => {
      createLogger("agent-host", "protocol").warning("protocol link unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    });
    if (!started) return undefined;
    const link = started.link;
    setArtifactPublisher((artifactId, bytes) => {
      void link.publishArtifact(artifactId, bytes);
    });
    setRelayArtifactFetcher(async (artifactId, contentType, title) => {
      const bytes = await link.fetchUpload(artifactId);
      if (!bytes) return false;
      try {
        await putUpload(artifactId, bytes, contentType, new Date(), title);
        return true;
      } catch {
        return false;
      }
    });
    if (started.offerExpiresAt && !started.link.hasGroupKey()) {
      const delay = Math.max(1_000, started.offerExpiresAt - Date.now() + 1_000);
      const timer = setTimeout(() => {
        if (started.link.hasGroupKey()) return;
        const status = started.link.currentStatus();
        if (status === "revoked" || status === "stopped") return;
        started.link.stop();
        void startAndSchedule().then((next) => {
          protocolLink = next;
        });
      }, delay);
      timer.unref?.();
    }
    return started.link;
  };
  protocolLink = await startAndSchedule();
  return { config, client, protocolLink, stop: makeStop(client, protocolLink) };
}

async function startProtocolLink(
  config: Config,
): Promise<{ link: RelayLink; offerExpiresAt?: number } | undefined> {
  if (!config.hostToken) return undefined;
  let current = config;
  let groupKey: Buffer | undefined;
  if (current.protocolGroupKey) {
    try {
      groupKey = Buffer.from(await revealSecret(current.protocolGroupKey), "base64");
    } catch {
      groupKey = undefined;
    }
  }
  let ephemeral: { privateKey: import("node:crypto").KeyObject; publicKeyBase64url: string } | undefined;

  let offerExpiresAt: number | undefined;
  if (!groupKey) {
    const registration = await registerWithRelay({ relayUrl: current.relay });
    current = {
      ...current,
      protocolAgentId: registration.agentId,
      protocolAgentToken: registration.agentToken,
    };
    await saveConfig(current).catch(() => undefined);
    ephemeral = createEphemeralKeyPair();
    const expiresAt = Number.isNaN(Date.parse(registration.expiresAt))
      ? Date.now() + 5 * 60_000
      : Date.parse(registration.expiresAt);
    offerExpiresAt = expiresAt;
    setRelayOffer({
      relay: current.publicRelayUrl?.trim() || current.relay,
      code: registration.code,
      agent: registration.agentId,
      pk: ephemeral.publicKeyBase64url,
      expiresAt,
    });
  }

  const agentId = current.protocolAgentId;
  const agentToken = current.protocolAgentToken;
  if (!agentId || !agentToken) return undefined;

  const link = new RelayLink({
    relayUrl: current.relay,
    agentId,
    agentToken,
    agentName: current.hostName,
    ...(groupKey ? { groupKey } : {}),
    ...(ephemeral ? { ephemeral } : {}),
    snapshot: () => busStore.snapshot() as never,
    acceptCommand,
    subscribe: (listener) => busStore.subscribe(listener),
    onGroupKey: async (key) => {
      const stored = await protectSecret(key.toString("base64"));
      current = { ...current, protocolGroupKey: stored };
      await saveConfig(current).catch(() => undefined);
      setRelayOffer(undefined);
    },
    onRevoked: async () => {
      const next = { ...current };
      delete next.protocolAgentId;
      delete next.protocolAgentToken;
      delete next.protocolPairId;
      delete next.protocolGroupKey;
      await saveConfig(next).catch(() => undefined);
      setRelayOffer(undefined);
    },
  });
  link.start();
  return { link, ...(offerExpiresAt ? { offerExpiresAt } : {}) };
}

function makeStop(
  client: RelayClient | undefined,
  protocolLink: RelayLink | undefined,
): () => Promise<void> {
  let stopping = false;
  return async () => {
    if (stopping) return;
    stopping = true;
    try {
      stopArtifactMaintenance();
      stopConnectorWatcher();
      await flushConnectorSettings();
      await busStore.flushPersistence();
      await shutdownLogging();
    } finally {
      setArtifactPublisher(undefined);
      setRelayArtifactFetcher(undefined);
      protocolLink?.stop();
      client?.stop();
    }
  };
}
