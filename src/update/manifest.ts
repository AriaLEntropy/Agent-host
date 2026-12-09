/**
 * FR-14.7.1 的更新清单：版本、下载地址、大小、SHA-256
 *
 * 清单是发布页的机器可读版本，托管地址可以换；解析时拒绝任何不完整的条目，
 * 避免把缺校验值的包当成可安装更新
 */
import { compareVersions } from "../tunnel/version.js";

export type UpdateAsset = {
  url: string;
  size: number;
  sha256: string;
};

export type UpdateManifest = {
  version: string;
  notes?: string;
  assets: Record<string, UpdateAsset>;
};

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

/** 默认发布页：GitHub Releases 的固定资产名，发布时与 ZIP 一起上传 */
export const DEFAULT_UPDATE_MANIFEST_URL =
  "https://github.com/AriaLEntropy/Agent-host/releases/latest/download/update-manifest.json";

export function updateManifestPlatformKey(platform: string, arch: string): string {
  return `${platform}-${arch}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAsset(value: unknown): UpdateAsset | undefined {
  if (!isRecord(value)) return undefined;
  const url = value.url;
  const size = value.size;
  const sha256 = value.sha256;
  if (typeof url !== "string" || !/^https?:\/\/\S+$/i.test(url)) return undefined;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) return undefined;
  if (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)) return undefined;
  return { url, size, sha256: sha256.toLowerCase() };
}

export function parseUpdateManifest(value: unknown): UpdateManifest | undefined {
  if (!isRecord(value)) return undefined;
  const version = value.version;
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) return undefined;
  const notes = value.notes;
  if (notes !== undefined && typeof notes !== "string") return undefined;
  const assets = value.assets;
  if (!isRecord(assets)) return undefined;

  const parsedAssets: Record<string, UpdateAsset> = {};
  for (const [key, assetValue] of Object.entries(assets)) {
    const asset = parseAsset(assetValue);
    if (!asset) return undefined;
    parsedAssets[key] = asset;
  }
  if (Object.keys(parsedAssets).length === 0) return undefined;

  return {
    version,
    ...(typeof notes === "string" ? { notes } : {}),
    assets: parsedAssets,
  };
}

export type UpdateDecision = {
  available: boolean;
  asset?: UpdateAsset;
};

export function evaluateUpdate(
  currentVersion: string,
  manifest: UpdateManifest,
  platformKey: string,
): UpdateDecision {
  if (compareVersions(manifest.version, currentVersion) <= 0) return { available: false };
  const asset = manifest.assets[platformKey];
  if (!asset) return { available: false };
  return { available: true, asset };
}

export type BuildManifestInput = {
  version: string;
  platformKey: string;
  url: string;
  size: number;
  sha256: string;
  notes?: string;
};

/** 发布脚本用：生成一份清单并立即按同一套规则校验 */
export function buildUpdateManifest(input: BuildManifestInput): UpdateManifest {
  const raw = {
    version: input.version,
    ...(input.notes ? { notes: input.notes } : {}),
    assets: {
      [input.platformKey]: {
        url: input.url,
        size: input.size,
        sha256: input.sha256,
      },
    },
  };
  const manifest = parseUpdateManifest(raw);
  if (!manifest) {
    throw new Error("更新清单参数无效：检查版本号、下载地址、大小与 SHA-256");
  }
  return manifest;
}
