import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDefaultStartup } from "../../src/desktop/startup-preference.js";

function harness(options: {
  platform?: NodeJS.Platform;
  markerExists?: boolean;
  installedBefore?: boolean;
  enabled?: boolean;
  failEnable?: boolean;
}) {
  const calls = { setEnabled: [] as boolean[], markerWrites: 0 };
  return {
    calls,
    run: () =>
      applyDefaultStartup({
        platform: options.platform ?? "win32",
        markerExists: options.markerExists ?? false,
        installedBefore: options.installedBefore ?? false,
        getEnabled: () => options.enabled ?? false,
        setEnabled: (value) => {
          if (options.failEnable) throw new Error("denied");
          calls.setEnabled.push(value);
        },
        writeMarker: async () => {
          calls.markerWrites += 1;
        },
      }),
  };
}

test("first run enables startup and records the marker", async () => {
  const h = harness({ enabled: false });
  const result = await h.run();
  assert.equal(result, "enabled");
  assert.deepEqual(h.calls.setEnabled, [true]);
  assert.equal(h.calls.markerWrites, 1);
});

test("first run keeps an existing enabled state and still records the marker", async () => {
  const h = harness({ enabled: true });
  const result = await h.run();
  assert.equal(result, "already-enabled");
  assert.deepEqual(h.calls.setEnabled, []);
  assert.equal(h.calls.markerWrites, 1);
});

test("an existing marker is never overridden", async () => {
  const h = harness({ markerExists: true, enabled: false });
  const result = await h.run();
  assert.equal(result, "skipped");
  assert.deepEqual(h.calls.setEnabled, []);
  assert.equal(h.calls.markerWrites, 0);
});

test("unsupported platforms are left untouched", async () => {
  const h = harness({ platform: "linux", enabled: false });
  const result = await h.run();
  assert.equal(result, "unsupported");
  assert.deepEqual(h.calls.setEnabled, []);
  assert.equal(h.calls.markerWrites, 0);
});

test("a failing platform call does not write the marker", async () => {
  const h = harness({ enabled: false, failEnable: true });
  const result = await h.run();
  assert.equal(result, "failed");
  assert.equal(h.calls.markerWrites, 0);
});

test("an existing install keeps the user's disabled choice", async () => {
  const h = harness({ installedBefore: true, enabled: false });
  const result = await h.run();
  assert.equal(result, "preserved");
  assert.deepEqual(h.calls.setEnabled, []);
  assert.equal(h.calls.markerWrites, 1);
});
