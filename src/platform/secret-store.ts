/**
 * 协议组密钥的落盘保护：Electron 有 safeStorage 时用系统凭据加密，否则保持 base64
 *
 * 只在 desktop 主进程可用；CLI 场景 safeStorage 不存在，退回明文字段并在文档里标为限制
 */
const SAFE_PREFIX = "safe:";

export async function protectSecret(plain: string): Promise<string> {
  try {
    const electron = (await import("electron")) as unknown as {
      safeStorage?: {
        isEncryptionAvailable(): boolean;
        encryptString(value: string): Buffer;
      };
    };
    const storage = electron.safeStorage;
    if (storage?.isEncryptionAvailable()) {
      return `${SAFE_PREFIX}${storage.encryptString(plain).toString("base64")}`;
    }
  } catch {
    // 纯 Node（CLI / 测试）没有 safeStorage
  }
  return plain;
}

export async function revealSecret(value: string): Promise<string> {
  if (!value.startsWith(SAFE_PREFIX)) return value;
  const electron = (await import("electron")) as unknown as {
    safeStorage?: { decryptString(value: Buffer): string };
  };
  const storage = electron.safeStorage;
  if (!storage) throw new Error("safeStorage 不可用，无法读取加密的组密钥");
  return storage.decryptString(Buffer.from(value.slice(SAFE_PREFIX.length), "base64"));
}
