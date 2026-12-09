/**
 * 便携包更新：下载校验后交给独立的 PowerShell 脚本替换目录
 *
 * 主程序运行时 exe 与 relay 的 node.exe 都占用文件，不能就地覆盖
 * 顺序是：等主进程退出 → 停掉本目录的 relay → 解压到 stage → 备份旧目录 →
 * 换上新目录 → 失败回滚 → 重新拉起 start-agentbus.cmd
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { UpdateAsset } from "./manifest.js";
import { downloadUpdate, type FetchLike } from "./download.js";

/** 脚本保持纯 ASCII，避免 Windows PowerShell 5.1 按 ANSI 读取中文时乱码 */
export const APPLY_UPDATE_SCRIPT = `param(
  [Parameter(Mandatory=$true)][int]$ProcessId,
  [Parameter(Mandatory=$true)][string]$Zip,
  [Parameter(Mandatory=$true)][string]$Target,
  [Parameter(Mandatory=$true)][string]$Stage,
  [Parameter(Mandatory=$true)][string]$Log
)
$ErrorActionPreference = "Stop"
function Write-Log([string]$Message) {
  $stamp = (Get-Date).ToString("s")
  Add-Content -LiteralPath $Log -Value "$stamp $Message" -Encoding UTF8
}
try {
  Write-Log "waiting for pid $ProcessId"
  while (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) {
    Start-Sleep -Milliseconds 500
  }
  Write-Log "stopping bundled relay processes"
  $node = Join-Path $Target "node.exe"
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.ExecutablePath -eq $node } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    $busy = @(Get-CimInstance Win32_Process |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($Target, [System.StringComparison]::OrdinalIgnoreCase) })
    if ($busy.Count -eq 0) { break }
    Start-Sleep -Milliseconds 500
  }
  if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
  New-Item -ItemType Directory -Path $Stage | Out-Null
  Write-Log "expanding package"
  Expand-Archive -LiteralPath $Zip -DestinationPath $Stage -Force
  $candidates = @(Get-ChildItem -LiteralPath $Stage -Directory)
  $newRoot = $null
  foreach ($dir in $candidates) {
    if (Test-Path -LiteralPath (Join-Path $dir.FullName "AgentBus.exe")) {
      $newRoot = $dir.FullName
      break
    }
  }
  if (-not $newRoot -and (Test-Path -LiteralPath (Join-Path $Stage "AgentBus.exe"))) {
    $newRoot = $Stage
  }
  if (-not $newRoot) { throw "AgentBus.exe not found in update package" }
  $backup = "$Target.old"
  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }
  Write-Log "moving current install to backup"
  Move-Item -LiteralPath $Target -Destination $backup
  try {
    Move-Item -LiteralPath $newRoot -Destination $Target
  } catch {
    Write-Log "move failed, restoring backup"
    Move-Item -LiteralPath $backup -Destination $Target
    throw
  }
  Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $Zip -Force -ErrorAction SilentlyContinue
  Write-Log "relaunching"
  Start-Process -FilePath (Join-Path $Target "start-agentbus.cmd") -WorkingDirectory $Target
  Write-Log "done"
  exit 0
} catch {
  Write-Log ("failed: " + $_.Exception.Message)
  exit 1
}
`;

export type StagedUpdate = {
  targetDir: string;
  zipPath: string;
  scriptPath: string;
  stageDir: string;
  logPath: string;
};

function packageFileName(asset: UpdateAsset, version: string): string {
  try {
    const name = basename(new URL(asset.url).pathname);
    if (name) return name;
  } catch {
    // 交给下面的兜底名
  }
  return `AgentBus-${version}-win32-x64.zip`;
}

export async function stageUpdatePackage(options: {
  asset: UpdateAsset;
  version: string;
  targetDir: string;
  updatesDir: string;
  fetchImpl?: FetchLike;
}): Promise<StagedUpdate> {
  await mkdir(options.updatesDir, { recursive: true, mode: 0o700 });
  const zipPath = join(options.updatesDir, packageFileName(options.asset, options.version));
  await downloadUpdate(options.asset, zipPath, options.fetchImpl);
  const scriptPath = join(options.updatesDir, "apply-update.ps1");
  await writeFile(scriptPath, APPLY_UPDATE_SCRIPT, "utf8");
  return {
    targetDir: options.targetDir,
    zipPath,
    scriptPath,
    stageDir: join(options.updatesDir, "stage"),
    logPath: join(options.updatesDir, "apply-update.log"),
  };
}

export function spawnApplyUpdate(staged: StagedUpdate, parentPid: number): void {
  const child = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      staged.scriptPath,
      "-ProcessId",
      String(parentPid),
      "-Zip",
      staged.zipPath,
      "-Target",
      staged.targetDir,
      "-Stage",
      staged.stageDir,
      "-Log",
      staged.logPath,
    ],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  child.unref();
}
