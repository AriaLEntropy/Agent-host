import test from "node:test";
import assert from "node:assert/strict";
import { diffieHellman, randomBytes } from "node:crypto";
import {
  canonicalJson,
  createEphemeralKeyPair,
  keyEnvelopeWrappingKey,
  keyFingerprint,
  openKeyEnvelope,
  Sealer,
  publicKeyFromRaw,
} from "../../src/bus/relay-crypto.js";

test("canonical json sorts keys recursively without whitespace", () => {
  assert.equal(
    canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } }),
    '{"a":{"c":[3,{"e":5,"f":4}],"d":2},"b":1}',
  );
  assert.equal(canonicalJson({ skip: undefined, keep: null }), '{"keep":null}');
});

test("content sealing round-trips and rejects tampering or wrong aad", () => {
  const key = randomBytes(32);
  const sealer = new Sealer(key);
  const sealed = sealer.seal({ taskId: "t1", title: "你好" }, "task:agent1:t1");
  assert.equal(typeof sealed, "string");
  assert.deepEqual(sealer.open(sealed, "task:agent1:t1"), { taskId: "t1", title: "你好" });

  const raw = Buffer.from(sealed, "base64url");
  raw[raw.length - 1] ^= 0xff;
  assert.throws(() => sealer.open(raw.toString("base64url"), "task:agent1:t1"));

  const other = sealer.seal({ x: 1 }, "task:agent1:t1");
  assert.throws(() => sealer.open(other, "task:agent1:t2"));

  const badVersion = Buffer.from(sealed, "base64url");
  badVersion[0] = 2;
  assert.throws(() => sealer.openRaw(badVersion, "task:agent1:t1"), /版本/);
});

test("notify and content subkeys cannot open each other", () => {
  const key = randomBytes(32);
  const content = new Sealer(key, "content");
  const notify = new Sealer(key, "notify");
  const sealed = content.seal({ body: "hi" }, "notify:a1:t1");
  assert.throws(() => notify.open(sealed, "notify:a1:t1"));
});

test("fixed key fingerprint matches the protocol vector", () => {
  const key = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
  assert.equal(keyFingerprint(key), "630dcd29");
});

test("key envelope opens to the phone-sealed group key", () => {
  const agentId = "agent_test";
  const mac = createEphemeralKeyPair();
  const phone = createEphemeralKeyPair();
  const macPublicRaw = Buffer.from(mac.publicKeyBase64url, "base64url");
  const shared = diffieHellman({
    privateKey: phone.privateKey,
    publicKey: publicKeyFromRaw(macPublicRaw),
  });
  const wrapping = keyEnvelopeWrappingKey(shared, macPublicRaw);
  const groupKey = randomBytes(32);
  const keyEnvelope = {
    epk: phone.publicKeyBase64url,
    sealed: new Sealer(wrapping, "raw")
      .sealRaw(groupKey, `key-envelope:${agentId}`)
      .toString("base64url"),
  };

  const opened = openKeyEnvelope({
    keyEnvelope,
    privateKey: mac.privateKey,
    publicKeyBase64url: mac.publicKeyBase64url,
    agentId,
  });
  assert.deepEqual(opened, groupKey);
  assert.equal(keyFingerprint(opened), keyFingerprint(groupKey));
});
