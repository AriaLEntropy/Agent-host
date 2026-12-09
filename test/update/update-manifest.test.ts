import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { downloadUpdate } from "../../src/update/download.js";
import {
  buildUpdateManifest,
  evaluateUpdate,
  parseUpdateManifest,
  updateManifestPlatformKey,
} from "../../src/update/manifest.js";

const ZIP = Buffer.from("pretend zip bytes");

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    version: "1.0.1",
    notes: "修两处问题",
    assets: {
      "win32-x64": { url: "https://example.test/AgentBus-1.0.1.zip", size: ZIP.length, sha256: sha256(ZIP) },
    },
    ...overrides,
  };
}

test("manifest accepts a well-formed payload and selects the platform asset", () => {
  const parsed = parseUpdateManifest(manifest());
  assert.ok(parsed);
  assert.equal(parsed.version, "1.0.1");
  const decision = evaluateUpdate("1.0.0", parsed, "win32-x64");
  assert.equal(decision.available, true);
  assert.equal(decision.asset?.size, ZIP.length);
});

test("manifest rejects malformed versions, urls, sizes and hashes", () => {
  assert.equal(parseUpdateManifest(manifest({ version: "latest" })), undefined);
  assert.equal(
    parseUpdateManifest(manifest({ assets: { "win32-x64": { url: "ftp://x", size: 1, sha256: "0".repeat(64) } } })),
    undefined,
  );
  assert.equal(
    parseUpdateManifest(manifest({ assets: { "win32-x64": { url: "https://x.test/a", size: 0, sha256: "0".repeat(64) } } })),
    undefined,
  );
  assert.equal(
    parseUpdateManifest(manifest({ assets: { "win32-x64": { url: "https://x.test/a", size: 1, sha256: "not-a-hash" } } })),
    undefined,
  );
});

test("same or older versions are not offered", () => {
  const parsed = parseUpdateManifest(manifest());
  assert.ok(parsed);
  assert.equal(evaluateUpdate("1.0.1", parsed, "win32-x64").available, false);
  assert.equal(evaluateUpdate("1.0.2", parsed, "win32-x64").available, false);
});

test("missing platform assets and malformed platform keys are handled", () => {
  const parsed = parseUpdateManifest(manifest());
  assert.ok(parsed);
  assert.equal(evaluateUpdate("1.0.0", parsed, "darwin-arm64").available, false);
  assert.equal(updateManifestPlatformKey("win32", "x64"), "win32-x64");
  assert.equal(updateManifestPlatformKey("linux", "arm64"), "linux-arm64");
});

test("build manifest produces the same shape the runtime parses", () => {
  const built = buildUpdateManifest({
    version: "1.0.2",
    platformKey: "win32-x64",
    url: "https://example.test/AgentBus-1.0.2-win32-x64.zip",
    size: ZIP.length,
    sha256: sha256(ZIP),
    notes: "修两处问题",
  });
  assert.equal(built.version, "1.0.2");
  assert.equal(built.notes, "修两处问题");
  assert.equal(evaluateUpdate("1.0.1", built, "win32-x64").available, true);
});

test("build manifest rejects an invalid hash", () => {
  assert.throws(
    () =>
      buildUpdateManifest({
        version: "1.0.2",
        platformKey: "win32-x64",
        url: "https://example.test/a.zip",
        size: 10,
        sha256: "oops",
      }),
    /无效/,
  );
});

test("download writes the file only after size and hash match", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentbus-update-"));
  try {
    const target = join(dir, "update.zip");
    await downloadUpdate(
      { url: "https://example.test/a.zip", size: ZIP.length, sha256: sha256(ZIP) },
      target,
      async () => new Response(ZIP, { status: 200 }),
    );
    assert.deepEqual(await readFile(target), ZIP);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("download removes the file when the hash does not match", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentbus-update-"));
  try {
    const target = join(dir, "update.zip");
    await assert.rejects(
      downloadUpdate(
        { url: "https://example.test/a.zip", size: ZIP.length, sha256: "0".repeat(64) },
        target,
        async () => new Response(ZIP, { status: 200 }),
      ),
      /SHA-256/i,
    );
    await assert.rejects(readFile(target), /ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("download removes the file when the size does not match", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentbus-update-"));
  try {
    const target = join(dir, "update.zip");
    await assert.rejects(
      downloadUpdate(
        { url: "https://example.test/a.zip", size: ZIP.length + 1, sha256: sha256(ZIP) },
        target,
        async () => new Response(ZIP, { status: 200 }),
      ),
      /大小不符/,
    );
    await assert.rejects(readFile(target), /ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("download fails clearly on a non-2xx response", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentbus-update-"));
  try {
    const target = join(dir, "update.zip");
    await assert.rejects(
      downloadUpdate(
        { url: "https://example.test/a.zip", size: ZIP.length, sha256: sha256(ZIP) },
        target,
        async () => new Response("nope", { status: 404 }),
      ),
      /HTTP 404/,
    );
    await assert.rejects(readFile(target), /ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
