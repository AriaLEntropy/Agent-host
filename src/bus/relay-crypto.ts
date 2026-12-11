/**
 * BotBus 3.x 的组密钥与应用层密封（电脑端）
 *
 * 信封 0x01 ‖ nonce(12) ‖ 密文 ‖ tag(16)，base64url 无填充；
 * 明文是键排序、无多余空白的 JSON；产物字节直接按原始字节封
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";

export const PAIR_KEY_BYTES = 32;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;
export const ENVELOPE_VERSION = 1;
export const CONTENT_INFO = "botbus/v1/content";
export const NOTIFY_INFO = "botbus/v1/notify";
export const KEY_ENVELOPE_INFO = "botbus/v1/key-envelope";

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");

export type Sealed = string;

/** 键按字典序递归排序，无多余空白；与 Swift ProtocolJSON 的 sortedKeys 对齐 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item !== undefined) sorted[key] = sortValue(item);
    }
    return sorted;
  }
  return value;
}

export function deriveSubkey(masterKey: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync("sha256", masterKey, Buffer.alloc(0), Buffer.from(info), PAIR_KEY_BYTES));
}

export class Sealer {
  private readonly key: Buffer;

  constructor(masterKey: Buffer, purpose: "content" | "notify" | "raw" = "content") {
    if (masterKey.length !== PAIR_KEY_BYTES) throw new Error("组密钥必须是 32 字节");
    this.key =
      purpose === "raw"
        ? Buffer.from(masterKey)
        : deriveSubkey(masterKey, purpose === "content" ? CONTENT_INFO : NOTIFY_INFO);
  }

  sealRaw(plaintext: Buffer, aad: string): Buffer {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([Buffer.from([ENVELOPE_VERSION]), nonce, body, tag]);
  }

  openRaw(envelope: Buffer, aad: string): Buffer {
    if (envelope.length < 1 + NONCE_BYTES + TAG_BYTES) throw new Error("信封长度不足");
    if (envelope[0] !== ENVELOPE_VERSION) throw new Error("不支持的信封版本");
    const nonce = envelope.subarray(1, 1 + NONCE_BYTES);
    const tag = envelope.subarray(envelope.length - TAG_BYTES);
    const body = envelope.subarray(1 + NONCE_BYTES, envelope.length - TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", this.key, nonce);
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  }

  seal(value: unknown, aad: string): Sealed {
    return this.sealRaw(Buffer.from(canonicalJson(value), "utf8"), aad).toString("base64url");
  }

  open<T = unknown>(sealed: Sealed, aad: string): T {
    const bytes = Buffer.from(sealed, "base64url");
    if (bytes.toString("base64url") !== sealed) throw new Error("非规范 base64url");
    return JSON.parse(this.openRaw(bytes, aad).toString("utf8")) as T;
  }
}

export type EphemeralKeyPair = {
  publicKeyBase64url: string;
  privateKey: KeyObject;
};

export function createEphemeralKeyPair(): EphemeralKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const der = publicKey.export({ type: "spki", format: "der" });
  const raw = der.subarray(der.length - 32);
  return { publicKeyBase64url: raw.toString("base64url"), privateKey };
}

export function privateKeyFromRaw(raw: Buffer): KeyObject {
  if (raw.length !== 32) throw new Error("X25519 私钥必须是 32 字节");
  return createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, raw]),
    format: "der",
    type: "pkcs8",
  });
}

export function publicKeyFromRaw(raw: Buffer): KeyObject {
  if (raw.length !== 32) throw new Error("X25519 公钥必须是 32 字节");
  return createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
}

export function keyEnvelopeWrappingKey(
  shared: Buffer,
  recipientPublic: Buffer,
): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      shared,
      recipientPublic,
      Buffer.from(KEY_ENVELOPE_INFO),
      PAIR_KEY_BYTES,
    ),
  );
}

/** 电脑侧：用 offer 的临时私钥解开 hello 里带回来的信封，得到 32 字节组密钥 */
export function openKeyEnvelope(options: {
  keyEnvelope: { epk: string; sealed: string };
  privateKey: KeyObject;
  publicKeyBase64url: string;
  agentId: string;
}): Buffer {
  const epk = Buffer.from(options.keyEnvelope.epk, "base64url");
  if (epk.toString("base64url") !== options.keyEnvelope.epk || epk.length !== 32) {
    throw new Error("信封里的临时公钥格式不对");
  }
  const recipientRaw = Buffer.from(options.publicKeyBase64url, "base64url");
  const shared = diffieHellman({
    privateKey: options.privateKey,
    publicKey: publicKeyFromRaw(epk),
  });
  const wrapping = keyEnvelopeWrappingKey(shared, recipientRaw);
  const sealer = new Sealer(wrapping, "raw");
  const master = sealer.openRaw(
    Buffer.from(options.keyEnvelope.sealed, "base64url"),
    `key-envelope:${options.agentId}`,
  );
  return Buffer.from(master);
}

export function keyFingerprint(masterKey: Buffer): string {
  return createHash("sha256").update(masterKey).digest("hex").slice(0, 8);
}
