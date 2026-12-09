import { app, clipboard, dialog, nativeImage, Tray } from "electron";
import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, hostDataDir } from "../config.js";
import { checkForUpdate, type UpdateStatus } from "../update/check.js";
import { spawnApplyUpdate, stageUpdatePackage, type StagedUpdate } from "../update/installer.js";
import type { UpdateAsset } from "../update/manifest.js";
import { HostController, type HostStatus } from "./host-controller.js";
import { PairingWindow } from "./pairing-window.js";
import { SettingsWindow } from "./settings-window.js";
import { applyDefaultStartup } from "./startup-preference.js";
import { TrayPanel } from "./panel-window.js";
import { agentStateLabel, trayIconName, trayTooltip } from "./tray-menu.js";

const here = dirname(fileURLToPath(import.meta.url));
const iconDir = join(here, "icons");

let controller: HostController | undefined;
let tray: Tray | undefined;
let panel: TrayPanel | undefined;
let pairingWindow: PairingWindow | undefined;
let settingsWindow: SettingsWindow | undefined;
let shuttingDown = false;
let currentIconName = "";
let updateStatus: UpdateStatus = { status: "idle" };
let availableUpdate: { version: string; asset: UpdateAsset } | undefined;
let stagedUpdate: StagedUpdate | undefined;

function iconFor(status: HostStatus) {
  return nativeImage.createFromPath(join(iconDir, trayIconName(status)));
}

function renderTray(status: HostStatus) {
  if (!tray) return;
  const iconName = trayIconName(status);
  if (iconName !== currentIconName) {
    tray.setImage(iconFor(status));
    currentIconName = iconName;
  }
  tray.setToolTip(trayTooltip(status));
}

async function confirmAddDevice(): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: "question",
    title: "添加手机？",
    message: "当前已配对的手机不会断开；用另一台手机扫描二维码加入这台电脑。",
    buttons: ["取消", "添加手机"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}

async function showAgentError(agentId: string, detail?: string): Promise<void> {
  const agent = controller?.status().agents.find((item) => item.id === agentId);
  if (!agent) return;
  const message = detail ?? agent.lastError ?? "未知错误";
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: `${agent.name} ${agentStateLabel(agent) === "出错" ? "出错" : "启动失败"}`,
    message,
    buttons: ["复制诊断信息", "关闭"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) {
    clipboard.writeText(`${agent.name}\n${message}`);
  }
}

function togglePanel(): void {
  panel?.toggle(tray?.getBounds());
}

async function runUpdateCheck(): Promise<UpdateStatus> {
  const manifestUrl = controller?.configSnapshot()?.updateManifestUrl?.trim() ?? "";
  if (!manifestUrl) {
    updateStatus = { status: "error", error: "未配置更新地址" };
    return updateStatus;
  }
  updateStatus = { status: "checking" };
  try {
    const result = await checkForUpdate({
      manifestUrl,
      currentVersion: app.getVersion(),
      platformKey: `${process.platform}-${process.arch}`,
    });
    if (result.available && result.manifest && result.asset) {
      if (availableUpdate?.version !== result.manifest.version) stagedUpdate = undefined;
      availableUpdate = { version: result.manifest.version, asset: result.asset };
      updateStatus = {
        status: "available",
        version: result.manifest.version,
        ...(result.notes ? { notes: result.notes } : {}),
      };
    } else {
      availableUpdate = undefined;
      updateStatus = { status: "latest" };
    }
  } catch (error) {
    updateStatus = { status: "error", error: error instanceof Error ? error.message : String(error) };
  }
  return updateStatus;
}

async function applyUpdate(): Promise<{ ok: boolean; error?: string }> {
  if (!app.isPackaged) return { ok: false, error: "开发模式不执行更新" };
  if (!availableUpdate) return { ok: false, error: "没有可用的更新" };
  if (controller && controller.activeTaskCount() > 0) {
    return { ok: false, error: "有任务正在运行，结束后再更新" };
  }
  const version = availableUpdate.version;
  try {
    if (!stagedUpdate) {
      updateStatus = { status: "downloading", version };
      stagedUpdate = await stageUpdatePackage({
        asset: availableUpdate.asset,
        version,
        targetDir: dirname(app.getPath("exe")),
        updatesDir: join(hostDataDir(), "updates"),
      });
      updateStatus = { status: "ready", version };
    }
    const { response } = await dialog.showMessageBox({
      type: "question",
      title: "更新已就绪",
      message: `AgentBus ${version} 已下载并校验通过。现在重启完成更新？`,
      detail: "重启时本机 Relay 会短暂断开，手机端会自动重连。",
      buttons: ["稍后", "重启并更新"],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1) return { ok: true };
    spawnApplyUpdate(stagedUpdate, process.pid);
    setTimeout(() => app.quit(), 200).unref?.();
    return { ok: true };
  } catch (error) {
    updateStatus = { status: "error", error: error instanceof Error ? error.message : String(error) };
    stagedUpdate = undefined;
    return { ok: false, error: updateStatus.error };
  }
}

function scheduleUpdateChecks(): void {
  if (!app.isPackaged) return;
  const timer = setTimeout(() => {
    void runUpdateCheck();
  }, 10_000);
  timer.unref?.();
  const daily = setInterval(() => {
    void runUpdateCheck();
  }, 24 * 60 * 60 * 1000);
  daily.unref?.();
}

async function applyStartupDefault(): Promise<void> {
  // 开发态（electron .）不写系统登录项，避免把 electron.exe 注册成开机启动
  if (!app.isPackaged) return;
  const marker = join(hostDataDir(), "startup-initialized");
  const markerExists = await access(marker).then(
    () => true,
    () => false,
  );
  // 升级前已经用过的实例：尊重系统里现有的登录项状态
  const installedBefore = await access(configPath()).then(
    () => true,
    () => false,
  );
  const result = await applyDefaultStartup({
    platform: process.platform,
    markerExists,
    installedBefore,
    getEnabled: () => app.getLoginItemSettings().openAtLogin,
    setEnabled: (enabled) => app.setLoginItemSettings({ openAtLogin: enabled }),
    writeMarker: async () => {
      await mkdir(dirname(marker), { recursive: true, mode: 0o700 });
      await writeFile(marker, `${new Date().toISOString()}\n`, { mode: 0o600 });
    },
  });
  if (result === "failed") {
    console.warn("开机启动默认值写入失败，保持系统现状");
  }
}

async function bootstrap(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.setName("AgentBus");
  app.setAppUserModelId("com.agentbus.host");
  app.dock?.hide();

  await applyStartupDefault().catch((error: unknown) => {
    console.warn("开机启动默认值处理失败", error);
  });

  const host = new HostController();
  controller = host;
  try {
    await host.start();
  } catch (error) {
    dialog.showErrorBox(
      "AgentBus 启动失败",
      error instanceof Error ? error.message : String(error),
    );
    app.quit();
    return;
  }

  pairingWindow = new PairingWindow(host);
  settingsWindow = new SettingsWindow(host, {
    showAgentError,
    repair: () => {
      if (host.relayInfo().paired) {
        void confirmAddDevice().then((ok) => {
          if (ok) pairingWindow?.open("auto");
        });
      } else {
        pairingWindow?.open("auto");
      }
    },
    checkUpdate: runUpdateCheck,
    applyUpdate,
    updateStatus: () => updateStatus,
  });
  panel = new TrayPanel({
    status: () => host.status(),
    subscribe: (listener) => host.subscribe(listener),
    toggleAgent: async (agentId, enabled) => {
      const agent = host.status().agents.find((item) => item.id === agentId);
      if (!agent) return;
      const error = await host.setAgentEnabled(agent, enabled);
      if (error) await showAgentError(agentId, error);
    },
    showAgentError: (agentId) => showAgentError(agentId),
    copyProblems: () => {
      const text = host
        .status()
        .manifestProblems.map((problem) => `${problem.file} · ${problem.reason}`)
        .join("\n");
      clipboard.writeText(text);
    },
    refresh: () => host.refreshAgents(),
    openEntry: (id) => {
      if (id === "configure-relay") {
        pairingWindow?.open("relay");
        return;
      }
      if (id === "pair") {
        if (host.relayInfo().paired) {
          void confirmAddDevice().then((ok) => {
            if (ok) pairingWindow?.open("auto");
          });
        } else {
          pairingWindow?.open("auto");
        }
        return;
      }
      if (id === "settings") settingsWindow?.open();
    },
    quit: () => app.quit(),
  });

  const status = host.status();
  tray = new Tray(iconFor(status));
  currentIconName = trayIconName(status);
  tray.setToolTip(trayTooltip(status));
  // 左键和右键都打开自绘弹层；再点一次托盘收起
  tray.on("click", togglePanel);
  tray.on("right-click", togglePanel);
  host.subscribe(renderTray);
  renderTray(status);
  scheduleUpdateChecks();
}

app.whenReady().then(bootstrap).catch((error) => {
  dialog.showErrorBox("AgentBus 启动失败", error instanceof Error ? error.message : String(error));
  app.quit();
});

// 没有窗口，托盘常驻；订阅该事件即不触发默认的「关窗退出」
app.on("window-all-closed", () => {
  // 保持托盘进程
});

app.on("before-quit", (event) => {
  if (shuttingDown) return;
  event.preventDefault();
  shuttingDown = true;
  settingsWindow?.close();
  pairingWindow?.close();
  panel?.close();
  void controller?.stop().finally(() => app.quit());
});
