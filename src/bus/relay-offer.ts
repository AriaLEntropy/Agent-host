/**
 * 协议 3.x 的配对 offer：经隧道给手机，手机拿 code 去 Relay 认领
 *
 * 只保存在内存；进程重启后重新注册。码过期后不再返回
 */
export type RelayOffer = {
  relay: string;
  code: string;
  agent: string;
  pk: string;
  expiresAt: number;
};

let current: RelayOffer | undefined;

export function setRelayOffer(offer: RelayOffer | undefined): void {
  current = offer;
}

export type RelayOfferView = Omit<RelayOffer, "expiresAt">;

export function getRelayOffer(now = Date.now()): RelayOfferView | undefined {
  if (!current) return undefined;
  if (current.expiresAt <= now) {
    current = undefined;
    return undefined;
  }
  const { expiresAt: _expiresAt, ...offer } = current;
  return offer;
}
