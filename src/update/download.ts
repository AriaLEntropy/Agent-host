/**
 * 下载更新包并校验大小与 SHA-256
 *
 * 校验失败时删除半成品，不留一个「看起来能装」的文件；不做签名校验，
 * 证书到位后在这之后补一层
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { UpdateAsset } from "./manifest.js";

export type FetchLike = (url: string) => Promise<Response>;

export async function downloadUpdate(
  asset: UpdateAsset,
  destination: string,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  const response = await fetchImpl(asset.url);
  if (!response.ok || !response.body) {
    throw new Error(`更新包下载失败：HTTP ${response.status}`);
  }

  const hash = createHash("sha256");
  let bytes = 0;
  const source = Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream);
  source.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    hash.update(chunk);
  });

  try {
    await pipeline(source, createWriteStream(destination));
    if (bytes !== asset.size) {
      throw new Error(`更新包大小不符：期望 ${asset.size}，实际 ${bytes}`);
    }
    const actual = hash.digest("hex");
    if (actual !== asset.sha256) {
      throw new Error(`更新包 SHA-256 不符：期望 ${asset.sha256}，实际 ${actual}`);
    }
  } catch (error) {
    await rm(destination, { force: true }).catch(() => {});
    throw error;
  }
}
