/**
 * 电脑端向 Relay 注册（协议 3.x）
 *
 * 返回 agentId / agentToken / 6 位码；码和 X25519 公钥一起经隧道交给手机
 */
export const HOST_PROTOCOL_VERSION = "3.10";

export type RelayRegistration = {
  agentId: string;
  agentToken: string;
  code: string;
  expiresAt: string;
};

export async function registerWithRelay(options: {
  relayUrl: string;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}): Promise<RelayRegistration> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${options.relayUrl.replace(/\/+$/, "")}/agent/register`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "x-protocol-version": HOST_PROTOCOL_VERSION,
      "content-type": "application/json",
    },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Relay 注册失败：HTTP ${response.status}`);
  }
  const body = (await response.json()) as Partial<RelayRegistration>;
  if (
    typeof body.agentId !== "string" ||
    typeof body.agentToken !== "string" ||
    typeof body.code !== "string" ||
    typeof body.expiresAt !== "string"
  ) {
    throw new Error("Relay 注册响应缺少字段");
  }
  return {
    agentId: body.agentId,
    agentToken: body.agentToken,
    code: body.code,
    expiresAt: body.expiresAt,
  };
}
