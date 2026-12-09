import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { APPLY_UPDATE_SCRIPT, stageUpdatePackage } from "../../src/update/installer.js";

const ZIP = Buffer.from("pretend zip bytes");

test("apply script waits, stops relay, backs up, rolls back and relaunches", () => {
  assert.match(APPLY_UPDATE_SCRIPT, /while \(Get-Process -Id \$ProcessId/);
  assert.match(APPLY_UPDATE_SCRIPT, /node\.exe/);
  assert.match(APPLY_UPDATE_SCRIPT, /Stop-Process/);
  assert.match(APPLY_UPDATE_SCRIPT, /Expand-Archive/);
  assert.match(APPLY_UPDATE_SCRIPT, /Move-Item -LiteralPath \$Target -Destination \$backup/);
  assert.match(APPLY_UPDATE_SCRIPT, /restoring backup/);
  assert.match(APPLY_UPDATE_SCRIPT, /start-agentbus\.cmd/);
});

test("stage downloads the package and writes the apply script", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentbus-stage-"));
  const updatesDir = join(dir, "updates");
  try {
    const staged = await stageUpdatePackage({
      asset: {
        url: "https://example.test/releases/AgentBus-1.0.1-win32-x64.zip",
        size: ZIP.length,
        sha256: createHash("sha256").update(ZIP).digest("hex"),
      },
      version: "1.0.1",
      targetDir: join(dir, "AgentBus-win32-x64"),
      updatesDir,
      fetchImpl: async () => new Response(ZIP, { status: 200 }),
    });

    assert.equal(staged.zipPath, join(updatesDir, "AgentBus-1.0.1-win32-x64.zip"));
    assert.equal((await stat(staged.zipPath)).size, ZIP.length);
    assert.match(await readFile(staged.scriptPath, "utf8"), /param\(/);
    assert.equal(staged.logPath, join(updatesDir, "apply-update.log"));
    assert.equal(staged.stageDir, join(updatesDir, "stage"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed download leaves no staged zip", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentbus-stage-"));
  try {
    await assert.rejects(
      stageUpdatePackage({
        asset: {
          url: "https://example.test/releases/AgentBus-1.0.1-win32-x64.zip",
          size: ZIP.length,
          sha256: "0".repeat(64),
        },
        version: "1.0.1",
        targetDir: join(dir, "AgentBus-win32-x64"),
        updatesDir: join(dir, "updates"),
        fetchImpl: async () => new Response(ZIP, { status: 200 }),
      }),
      /SHA-256/i,
    );
    await assert.rejects(readFile(join(dir, "updates", "AgentBus-1.0.1-win32-x64.zip")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
