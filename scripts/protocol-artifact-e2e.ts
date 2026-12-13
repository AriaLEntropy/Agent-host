/**
 * 产物通道端到端：本地 Relay + 电脑端 RelayLink + 模拟手机。
 *
 * 覆盖两条路径，两边都用真组密钥封解，Relay 全程只见密文：
 *   1. 电脑写产物 → 密封镜像到 Relay → 手机按 /client/artifacts 取回并解开
 *   2. 手机密封上传到 /client/uploads → 电脑 RelayLink.fetchUpload 解出原字节
 *
 * 不读真实配置、不启真实 Agent、不依赖外部网络。需要 Relay 的 dist 构建；
 * CI 的 e2e workflow 检出并构建 Relay 后运行本脚本。
 */
import { createHash, diffieHellman } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEphemeralKeyPair,
  keyEnvelopeWrappingKey,
  publicKeyFromRaw,
  Sealer,
} from "../src/bus/relay-crypto.js";
import { RelayLink } from "../src/bus/relay-link.js";

const HOST_DIR = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const RELAY_DIR =
  process.env.AGENT_HOST_RELAY_DIR?.trim() ||
  resolve(HOST_DIR, "../dsh-scan-remote/relay");
const PROTOCOL = "3.9";
const GROUP_KEY_BYTES = 32;
// Relay 只接受 22 位 base64url（16 字节），与手机端 BUS_UPLOAD_ID_BYTES 一致
const ARTIFACT_ID_BYTES = 16;

let failures = 0;

function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures += 1;
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

async function waitForRelay(url: string, child: ChildProcess, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("relay exited");
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("relay did not become healthy");
}

/** 手机侧：把组密钥封给电脑 offer 里的临时公钥（与协议 3.x 的信封一致） */
function buildKeyEnvelope(groupKey: Buffer, agentId: string, offerPublicKey: Buffer) {
  const phone = createEphemeralKeyPair();
  const phonePublicRaw = Buffer.from(phone.publicKeyBase64url, "base64url");
  const shared = diffieHellman({
    privateKey: phone.privateKey,
    publicKey: publicKeyFromRaw(offerPublicKey),
  });
  const wrapping = keyEnvelopeWrappingKey(shared, offerPublicKey);
  const sealed = new Sealer(wrapping, "raw")
    .sealRaw(groupKey, `key-envelope:${agentId}`)
    .toString("base64url");
  return { epk: phonePublicRaw.toString("base64url"), sealed };
}

function artifactId(): string {
  return randomBytes(ARTIFACT_ID_BYTES).toString("base64url");
}

async function main() {
  const port = await freePort();
  const relayUrl = `http://127.0.0.1:${port}`;
  const dataDir = await mkdtemp(join(tmpdir(), "agent-host-artifact-e2e-"));
  const relay = spawn(process.execPath, [join(RELAY_DIR, "dist", "server.js")], {
    cwd: RELAY_DIR,
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      HOST: "127.0.0.1",
      DATABASE_PATH: join(dataDir, "relay.sqlite"),
      JWT_SECRET: randomBytes(48).toString("base64url"),
      ALLOW_LEGACY_WEB_PROXY: "0",
      PAIR_RATE_LIMIT_PER_MINUTE: "1000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  relay.stdout?.on("data", (chunk) => process.stderr.write(String(chunk)));
  relay.stderr?.on("data", (chunk) => process.stderr.write(String(chunk)));

  let link: RelayLink | undefined;
  try {
    await waitForRelay(relayUrl, relay);

    // 1. 电脑注册，拿到 agent 凭据与 6 位注册码
    const registered = await fetch(`${relayUrl}/agent/register`, {
      method: "POST",
      headers: { "x-protocol-version": PROTOCOL },
      signal: AbortSignal.timeout(5_000),
    });
    const registration = (await registered.json()) as {
      agentId: string;
      agentToken: string;
      code: string;
    };
    check(
      "agent registers",
      registered.status === 201 && Boolean(registration.agentId) && Boolean(registration.code),
      `status=${registered.status}`,
    );

    // 2. 模拟手机用注册码 + 密钥信封认领这一组
    const groupKey = randomBytes(GROUP_KEY_BYTES);
    // 信封要封给 offer 的公钥。真实流程里 offer 来自电脑的配对链接；这里用一对
    // 一次性密钥满足信封结构，随后直接把 groupKey 交给 RelayLink——这正是
    // start-host 解开信封之后拿到的东西，后面的封解链路与真实完全一致
    const offer = createEphemeralKeyPair();
    const keyEnvelope = buildKeyEnvelope(
      groupKey,
      registration.agentId,
      Buffer.from(offer.publicKeyBase64url, "base64url"),
    );
    const claimed = await fetch(`${relayUrl}/pair/claim`, {
      method: "POST",
      headers: { "x-protocol-version": PROTOCOL, "content-type": "application/json" },
      body: JSON.stringify({
        code: registration.code,
        sealedName: new Sealer(groupKey).seal("E2E 手机", "client"),
        keyEnvelope,
      }),
      signal: AbortSignal.timeout(5_000),
    });
    const claim = (await claimed.json()) as { pairId?: string; clientToken?: string };
    check(
      "phone claims the pair",
      claimed.status === 201 && Boolean(claim.pairId) && Boolean(claim.clientToken),
      `status=${claimed.status}`,
    );
    const pairId = claim.pairId ?? "";
    const clientToken = claim.clientToken ?? "";

    link = new RelayLink({
      relayUrl,
      agentId: registration.agentId,
      agentToken: registration.agentToken,
      agentName: "E2E Computer",
      groupKey,
      snapshot: () => ({}),
      acceptCommand: async () => ({ status: 200, body: {} }),
      reconnect: false,
    });

    // 3. 电脑 → 手机：本地产物密封镜像到 Relay，手机取回并解开
    const hostBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const hostArtifact = artifactId();
    await link.publishArtifact(hostArtifact, hostBytes);
    const downloaded = await fetch(
      `${relayUrl}/client/artifacts/${registration.agentId}/${hostArtifact}`,
      {
        headers: {
          "x-protocol-version": PROTOCOL,
          "x-pair-id": pairId,
          authorization: `Bearer ${clientToken}`,
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
    const downloadedBody = await downloaded.text();
    check(
      "phone downloads the mirrored artifact",
      downloaded.status === 200 && downloadedBody.length > 0,
      `status=${downloaded.status}`,
    );
    const opened = new Sealer(groupKey).openRaw(
      Buffer.from(downloadedBody, "base64url"),
      `artifact:${registration.agentId}:${hostArtifact}`,
    );
    check("mirrored artifact decrypts to the same bytes", opened.equals(hostBytes));

    // 4. 手机 → 电脑：密封上传，电脑 fetchUpload 解出原字节
    const phoneBytes = Buffer.from("phone upload for the host");
    const phoneArtifact = artifactId();
    const sealedUpload = new Sealer(groupKey)
      .sealRaw(phoneBytes, `artifact:${registration.agentId}:${phoneArtifact}`)
      .toString("base64url");
    const uploaded = await fetch(
      `${relayUrl}/client/uploads/${registration.agentId}/${phoneArtifact}`,
      {
        method: "PUT",
        headers: {
          "x-protocol-version": PROTOCOL,
          "x-pair-id": pairId,
          authorization: `Bearer ${clientToken}`,
          "content-type": "application/octet-stream",
        },
        body: sealedUpload,
        signal: AbortSignal.timeout(5_000),
      },
    );
    check("phone uploads a sealed artifact", uploaded.status === 201, `status=${uploaded.status}`);
    const pulled = await link.fetchUpload(phoneArtifact);
    check(
      "host pulls and decrypts the phone upload",
      pulled !== undefined && pulled.equals(phoneBytes),
      pulled ? `bytes=${pulled.length}` : "undefined",
    );

    // 5. 密文没泄漏：Relay 存的是信封，不是原字节
    const stored = await fetch(
      `${relayUrl}/client/artifacts/${registration.agentId}/${hostArtifact}`,
      {
        headers: {
          "x-protocol-version": PROTOCOL,
          "x-pair-id": pairId,
          authorization: `Bearer ${clientToken}`,
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
    const storedText = await stored.text();
    const digest = createHash("sha256").update(hostBytes).digest("hex");
    check(
      "relay only stores the sealed envelope",
      !storedText.includes(hostBytes.toString("utf8")) &&
        !storedText.includes(digest) &&
        storedText.length > hostBytes.length,
      `stored=${storedText.length} plain=${hostBytes.length}`,
    );
  } finally {
    link?.stop();
    relay.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 150));
    if (relay.exitCode === null) relay.kill("SIGKILL");
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  }

  if (failures > 0) {
    console.error(`PROTOCOL_ARTIFACT_E2E FAIL (${failures} checks)`);
    process.exitCode = 1;
  } else {
    console.log("PROTOCOL_ARTIFACT_E2E PASS");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
