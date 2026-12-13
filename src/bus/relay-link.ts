/**
 * 电脑端到 Relay 的协议连接（/agent/ws）
 *
 * 只负责传输与密封；命令执行仍交给现有的 acceptCommand，去重与结果账本也复用它
 */
import type { KeyObject } from "node:crypto";
import { WebSocket } from "ws";
import { openKeyEnvelope, Sealer } from "./relay-crypto.js";
import { HOST_PROTOCOL_VERSION } from "./relay-registration.js";
import { openRelayCommand, sealSnapshot } from "./relay-snapshot.js";

export type RelayLinkStatus =
  | "idle"
  | "connecting"
  | "ready"
  | "waiting-claim"
  | "backoff"
  | "revoked"
  | "stopped";

type DomainSnapshot = Record<string, unknown>;

export type RelayCommandResult = {
  status: number;
  body: Record<string, unknown>;
};

export type RelayLinkOptions = {
  relayUrl: string;
  agentId: string;
  agentToken: string;
  agentName: string;
  minClientProtocol?: string;
  groupKey?: Buffer;
  ephemeral?: { privateKey: KeyObject; publicKeyBase64url: string };
  snapshot: () => DomainSnapshot;
  acceptCommand: (raw: unknown) => Promise<RelayCommandResult>;
  subscribe?: (listener: () => void) => () => void;
  onGroupKey?: (key: Buffer) => Promise<void> | void;
  onStatus?: (status: RelayLinkStatus) => void;
  onRevoked?: () => Promise<void> | void;
  onUpgradeRequired?: () => void;
  /** 测试注入；默认连真实 ws */
  createSocket?: (
    url: string,
    headers: Record<string, string>,
  ) => WebSocket;
  reconnect?: boolean;
};

export class RelayLink {
  private socket?: WebSocket;
  private groupKey?: Buffer;
  private ephemeral?: { privateKey: KeyObject; publicKeyBase64url: string };
  private pairId?: string;
  private retryMs = 1000;
  private fixedRetryMs?: number;
  private retryTimer?: NodeJS.Timeout;
  private pingTimer?: NodeJS.Timeout;
  private snapshotTimer?: NodeJS.Timeout;
  private unsubscribe?: () => void;
  private stopped = false;
  private ready = false;
  private status: RelayLinkStatus = "idle";

  constructor(private readonly options: RelayLinkOptions) {
    this.groupKey = options.groupKey;
    this.ephemeral = options.ephemeral;
  }

  /** 本地产物写入后同步一份密封字节到 Relay，供电脑离线时手机取用 */
  async publishArtifact(artifactId: string, bytes: Buffer): Promise<void> {
    if (!this.groupKey) return;
    try {
      const sealed = new Sealer(this.groupKey)
        .sealRaw(bytes, `artifact:${this.options.agentId}:${artifactId}`)
        .toString("base64url");
      await fetch(
        `${this.options.relayUrl.replace(/\/+$/, "")}/agent/artifacts/${artifactId}`,
        {
          method: "PUT",
          headers: {
            "x-protocol-version": HOST_PROTOCOL_VERSION,
            "x-agent-id": this.options.agentId,
            authorization: `Bearer ${this.options.agentToken}`,
            "content-type": "application/octet-stream",
          },
          body: sealed,
          signal: AbortSignal.timeout(10_000),
        },
      );
    } catch {
      // 产物同步失败不阻断本地读写；下次写入会重试
    }
  }

  /** 手机经 Relay 上传的附件：取密文、用组密钥解出原始字节 */
  async fetchUpload(artifactId: string): Promise<Buffer | undefined> {
    if (!this.groupKey) return undefined;
    try {
      const response = await fetch(
        `${this.options.relayUrl.replace(/\/+$/, "")}/agent/uploads/${artifactId}`,
        {
          headers: {
            "x-protocol-version": HOST_PROTOCOL_VERSION,
            "x-agent-id": this.options.agentId,
            authorization: `Bearer ${this.options.agentToken}`,
          },
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!response.ok) return undefined;
      const text = await response.text();
      const envelope = Buffer.from(text, "base64url");
      return new Sealer(this.groupKey).openRaw(
        envelope,
        `artifact:${this.options.agentId}:${artifactId}`,
      );
    } catch {
      return undefined;
    }
  }

  currentStatus(): RelayLinkStatus {
    return this.status;
  }

  hasGroupKey(): boolean {
    return this.groupKey !== undefined;
  }

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.options.subscribe?.(() => this.scheduleSnapshot());
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.clearTimers();
    this.socket?.close(1000, "stopped");
    this.socket = undefined;
    this.setStatus("stopped");
  }

  private connect(): void {
    if (this.stopped) return;
    this.setStatus("connecting");
    const url = `${this.options.relayUrl.replace(/\/+$/, "").replace(/^http/, "ws")}/agent/ws`;
    const headers: Record<string, string> = {
      "x-protocol-version": HOST_PROTOCOL_VERSION,
      "x-agent-id": this.options.agentId,
      authorization: `Bearer ${this.options.agentToken}`,
    };
    if (this.pairId) headers["x-pair-hint"] = this.pairId;
    const socket = this.options.createSocket
      ? this.options.createSocket(url, headers)
      : new WebSocket(url, { headers });
    this.socket = socket;

    socket.on("open", () => {
      if (this.socket !== socket) return;
      this.retryMs = 1000;
      this.ready = false;
      socket.send(
        JSON.stringify({
          type: "ready",
          ...(this.options.minClientProtocol
            ? { minClientProtocol: this.options.minClientProtocol }
            : {}),
        }),
      );
      this.pingTimer = setInterval(() => {
        try {
          socket.ping();
        } catch {
          // 下一次 close 会触发重连
        }
      }, 30_000);
      this.pingTimer.unref?.();
    });

    socket.on("message", (data) => {
      if (this.socket !== socket) return;
      void this.handleFrame(data.toString());
    });

    socket.on("unexpected-response", (_request, response) => {
      const status = response.statusCode ?? 0;
      this.socket = undefined;
      this.clearTimers();
      this.ready = false;
      if (status === 409) {
        this.setStatus("waiting-claim");
        this.retryTimer = setTimeout(() => this.connect(), 5000);
        this.retryTimer.unref?.();
      } else if (status === 412) {
        this.options.onUpgradeRequired?.();
        this.retryTimer = setTimeout(() => this.connect(), 60_000);
        this.retryTimer.unref?.();
      } else if (status === 401) {
        this.setStatus("revoked");
        void this.options.onRevoked?.();
      }
      response.destroy();
    });

    socket.on("close", (code) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.clearTimers();
      this.ready = false;
      if (this.stopped) return;
      if (code === 4000) {
        this.setStatus("stopped");
        return;
      }
      if (code === 4001 || code === 401) {
        this.setStatus("revoked");
        void this.options.onRevoked?.();
        return;
      }
      this.setStatus("backoff");
      if (this.options.reconnect === false) return;
      const fixed = this.fixedRetryMs;
      this.fixedRetryMs = undefined;
      const wait = fixed ?? this.retryMs * (0.5 + Math.random());
      this.retryMs = Math.min(this.retryMs * 2, 60_000);
      this.retryTimer = setTimeout(() => this.connect(), wait);
      this.retryTimer.unref?.();
    });

    socket.on("error", () => {
      // close 会跟着到来
    });
  }

  private async handleFrame(raw: string): Promise<void> {
    let frame: any;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    if (frame?.type === "hello" && typeof frame.pairId === "string") {
      this.pairId = frame.pairId;
      if (!this.groupKey) {
        if (!this.ephemeral || !frame.keyEnvelope) {
          this.setStatus("waiting-claim");
          return;
        }
        try {
          this.groupKey = openKeyEnvelope({
            keyEnvelope: frame.keyEnvelope,
            privateKey: this.ephemeral.privateKey,
            publicKeyBase64url: this.ephemeral.publicKeyBase64url,
            agentId: this.options.agentId,
          });
          this.ephemeral = undefined;
          await this.options.onGroupKey?.(this.groupKey);
        } catch {
          this.setStatus("waiting-claim");
          return;
        }
      }
      this.ready = true;
      this.setStatus("ready");
      this.sendSnapshot();
      return;
    }

    if (frame?.type === "command" && frame.command?.id) {
      await this.handleCommand(frame.command);
    }
  }

  private async handleCommand(sealedCommand: {
    id: string;
    agentId: string;
    sealed: string;
  }): Promise<void> {
    if (!this.groupKey || !this.socket) return;
    let parsed: unknown;
    try {
      parsed = openRelayCommand(sealedCommand, this.options.agentId, new Sealer(this.groupKey));
    } catch {
      return;
    }
    // 先 ack 再派发：Relay 按 ack 删队列，重复投递交给 acceptCommand 的去重
    this.socket.send(JSON.stringify({ type: "ack", commandIds: [sealedCommand.id] }));
    await this.options.acceptCommand(parsed).catch(() => undefined);
    this.scheduleSnapshot();
  }

  private scheduleSnapshot(): void {
    if (!this.ready || this.snapshotTimer) return;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = undefined;
      this.sendSnapshot();
    }, 100);
    this.snapshotTimer.unref?.();
  }

  private sendSnapshot(): void {
    if (!this.ready || !this.groupKey || !this.socket) return;
    try {
      const sealed = sealSnapshot(this.options.snapshot(), this.options.agentId, new Sealer(this.groupKey));
      this.socket.send(JSON.stringify({ type: "event", event: { kind: "snapshot", snapshot: sealed } }));
    } catch {
      // 序列化失败不打断连接，等下一次变化
    }
  }

  private clearTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.pingTimer = undefined;
    this.retryTimer = undefined;
    this.snapshotTimer = undefined;
  }

  private setStatus(status: RelayLinkStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus?.(status);
  }
}
