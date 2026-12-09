import assert from "node:assert/strict";
import { test } from "node:test";
import { checkForUpdate } from "../../src/update/check.js";

const manifestJson = JSON.stringify({
  version: "1.0.1",
  notes: "修两处问题",
  assets: {
    "win32-x64": {
      url: "https://example.test/AgentBus-1.0.1.zip",
      size: 10,
      sha256: "a".repeat(64),
    },
  },
});

test("a newer manifest returns the decision and notes", async () => {
  const result = await checkForUpdate({
    manifestUrl: "https://example.test/update-manifest.json",
    currentVersion: "1.0.0",
    platformKey: "win32-x64",
    fetchImpl: async () => new Response(manifestJson, { status: 200 }),
  });
  assert.equal(result.available, true);
  assert.equal(result.manifest?.version, "1.0.1");
  assert.equal(result.notes, "修两处问题");
  assert.equal(result.asset?.size, 10);
});

test("the same version is reported as up to date", async () => {
  const result = await checkForUpdate({
    manifestUrl: "https://example.test/update-manifest.json",
    currentVersion: "1.0.1",
    platformKey: "win32-x64",
    fetchImpl: async () => new Response(manifestJson, { status: 200 }),
  });
  assert.equal(result.available, false);
  assert.equal(result.asset, undefined);
});

test("missing platform asset is not an update", async () => {
  const result = await checkForUpdate({
    manifestUrl: "https://example.test/update-manifest.json",
    currentVersion: "1.0.0",
    platformKey: "darwin-arm64",
    fetchImpl: async () => new Response(manifestJson, { status: 200 }),
  });
  assert.equal(result.available, false);
  assert.equal(result.asset, undefined);
});

test("non-2xx responses fail with the status", async () => {
  await assert.rejects(
    checkForUpdate({
      manifestUrl: "https://example.test/update-manifest.json",
      currentVersion: "1.0.0",
      platformKey: "win32-x64",
      fetchImpl: async () => new Response("missing", { status: 404 }),
    }),
    /HTTP 404/,
  );
});

test("malformed json and invalid manifests are rejected", async () => {
  await assert.rejects(
    checkForUpdate({
      manifestUrl: "https://example.test/update-manifest.json",
      currentVersion: "1.0.0",
      platformKey: "win32-x64",
      fetchImpl: async () => new Response("{oops", { status: 200 }),
    }),
    /清单/,
  );
  await assert.rejects(
    checkForUpdate({
      manifestUrl: "https://example.test/update-manifest.json",
      currentVersion: "1.0.0",
      platformKey: "win32-x64",
      fetchImpl: async () => new Response(JSON.stringify({ version: "latest" }), { status: 200 }),
    }),
    /清单/,
  );
});
