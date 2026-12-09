/**
 * `npm run manifest:update -- --version 1.0.1 --file <zip> --base-url <url>`
 *
 * 给发布页生成 update-manifest.json：版本、大小、SHA-256 与下载地址
 * 地址使用发布页的固定资产名（默认 GitHub Releases 的 /releases/latest/download/）
 * 不联网、不签名；证书到位后在清单之外补签名文件
 */
import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildUpdateManifest } from "../src/update/manifest.js";

const USAGE = `Usage: npm run manifest:update -- --version <x.y.z> --file <zip> --base-url <url> [--platform win32-x64] [--notes <text>] [--out <dir>]

Writes update-manifest.json next to the release artifacts.
  --base-url  URL prefix where the zip is hosted, e.g.
              https://github.com/AriaLEntropy/Agent-host/releases/latest/download
`;

type CliOptions = {
  version?: string;
  file?: string;
  baseUrl?: string;
  platform: string;
  notes?: string;
  outDir?: string;
  help: boolean;
};

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { platform: "win32-x64", help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) throw new Error(`${arg} 需要一个值`);
      index += 1;
      return value;
    };
    if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "--version") options.version = next();
    else if (arg === "--file") options.file = next();
    else if (arg === "--base-url") options.baseUrl = next();
    else if (arg === "--platform") options.platform = next();
    else if (arg === "--notes") options.notes = next();
    else if (arg === "--out") options.outDir = next();
    else throw new Error(`未知参数：${arg}\n\n${USAGE}`);
  }
  return options;
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!options.version || !options.file || !options.baseUrl) {
    process.stderr.write(`缺少参数：--version、--file、--base-url 都必填\n\n${USAGE}`);
    return 1;
  }

  const file = resolve(options.file);
  const info = await stat(file);
  if (!info.isFile() || info.size <= 0) {
    process.stderr.write(`发布包不存在或为空：${file}\n`);
    return 1;
  }
  const sha256 = createHash("sha256").update(await readFile(file)).digest("hex");
  const url = `${options.baseUrl.replace(/\/+$/, "")}/${basename(file)}`;
  const manifest = buildUpdateManifest({
    version: options.version,
    platformKey: options.platform,
    url,
    size: info.size,
    sha256,
    ...(options.notes ? { notes: options.notes } : {}),
  });

  const outDir = options.outDir
    ? resolve(options.outDir)
    : join(dirname(fileURLToPath(import.meta.url)), "..", "release");
  const outPath = join(outDir, "update-manifest.json");
  await writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  process.stdout.write(`update manifest: ${outPath}\n`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
