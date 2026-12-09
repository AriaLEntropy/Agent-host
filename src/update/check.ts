/**
 * 拉取更新清单并判断是否有适配本机的更新
 *
 * 不在这里下载；清单有大小上限，避免被一个异常响应拖垮启动检查
 */
import {
  evaluateUpdate,
  parseUpdateManifest,
  type UpdateAsset,
  type UpdateManifest,
} from "./manifest.js";

export type UpdateCheckOptions = {
  manifestUrl: string;
  currentVersion: string;
  platformKey: string;
  fetchImpl?: (url: string) => Promise<Response>;
};

export type UpdateCheckResult = {
  available: boolean;
  manifest?: UpdateManifest;
  asset?: UpdateAsset;
  notes?: string;
};

export type UpdateStatus = {
  status: "idle" | "checking" | "available" | "downloading" | "ready" | "latest" | "error";
  version?: string;
  notes?: string;
  error?: string;
};

const MAX_MANIFEST_BYTES = 64 * 1024;

export async function checkForUpdate(options: UpdateCheckOptions): Promise<UpdateCheckResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(options.manifestUrl);
  if (!response.ok) {
    throw new Error(`更新清单获取失败：HTTP ${response.status}`);
  }
  const text = await response.text();
  if (text.length > MAX_MANIFEST_BYTES) {
    throw new Error("更新清单过大");
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("更新清单不是合法 JSON");
  }
  const manifest = parseUpdateManifest(raw);
  if (!manifest) {
    throw new Error("更新清单缺少版本、平台包或校验值");
  }

  const decision = evaluateUpdate(options.currentVersion, manifest, options.platformKey);
  return {
    available: decision.available,
    manifest,
    ...(decision.asset ? { asset: decision.asset } : {}),
    ...(manifest.notes ? { notes: manifest.notes } : {}),
  };
}
