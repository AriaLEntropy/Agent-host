import test from "node:test";
import assert from "node:assert/strict";
import { AddressInfo } from "node:net";
import { diffieHellman, randomBytes } from "node:crypto";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { RelayLink } from "../../src/bus/relay-link.js";
import {
  createEphemeralKeyPair,
  keyEnvelopeWrappingKey,
  publicKeyFromRaw,
  Sealer,
} from "../../src/bus/relay-crypto.js";

function keyEnvelopeFor(agentId: string, macPublic: string, groupKey: Buffer) {
  const phone = createEphemeralKeyPair();
  const macRaw = Buffer.from(macPublic, "base64url");
  const shared = diffieHellman({
    privateKey: phone.privateKey,
    publicKey: publicKeyFromRaw(macRaw),
  });
  const wrapping = keyEnvelopeWrappingKey(shared, macRaw);
  return {
    epk: phone.publicKeyBase64url,
    sealed: new Sealer(wrapping, "raw")
      .sealRaw(groupKey, `key-envelope:${agentId}`)
      .toString("base64url"),
  };
}

function messages(ws: any): () => Promise<any> {
  const items: any[] = [];
  const waiters: Array<(value: any) => void> = [];
  ws.on("message", (data: Buffer) => {
    const value = JSON.parse(data.toString());
    const waiter = waiters.shift();
    if (waiter) waiter(value);
    else items.push(value);
  });
  return () =>
    items.length
      ? Promise.resolve(items.shift())
      : new Promise((resolve) => waiters.push(resolve));
}

test("relay link opens the envelope, streams snapshots and acks commands", async (t) => {
  const agentId = "agent_link";
  const groupKey = randomBytes(32);
  const mac = createEphemeralKeyPair();
  const envelope = keyEnvelopeFor(agentId, mac.publicKeyBase64url, groupKey);

  const wss = new WebSocketServer({ port: 0 });
  await once(wss, "listening");
  const port = (wss.address() as AddressInfo).port;
  t.after(() => wss.close());

  const accepted: unknown[] = [];
  const serverFrames: Array<() => Promise<any>> = [];
  wss.on("connection", (ws) => {
    const take = messages(ws);
    serverFrames.push(take);
  });

  const link = new RelayLink({
    relayUrl: `http://127.0.0.1:${port}`,
    agentId,
    agentToken: "token",
    agentName: "Test Host",
    groupKey: undefined,
    ephemeral: mac,
    snapshot: () => ({
      agents: [
        {
          agentId,
          name: "Test Host",
          platform: "windows",
          online: true,
          lastSeenAt: "2026-12-09T00:00:00Z",
        },
      ],
      tasks: [
        {
          id: "task1",
          agentId,
          source: "codex",
          title: "任务",
          status: "running",
          updatedAt: "2026-12-09T01:00:00Z",
        },
      ],
      projects: [],
      recentResults: [],
      recentMessages: [],
      seq: 3,
      generatedAt: "2026-12-09T01:00:00Z",
    }),
    acceptCommand: async (raw) => {
      accepted.push(raw);
      return { status: 202, body: { commandId: "c1" } };
    },
  });
  t.after(() => link.stop());
  link.start();

  while (serverFrames.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
  const take = serverFrames[0]!;
  const ready = await take();
  assert.equal(ready.type, "ready");

  const ws = [...(wss.clients as Set<any>)][0]!;
  ws.send(JSON.stringify({ type: "hello", pairId: "pair_1", keyEnvelope: envelope }));

  const eventFrame = await take();
  assert.equal(eventFrame.type, "event");
  assert.equal(eventFrame.event.kind, "snapshot");
  const snapshot = eventFrame.event.snapshot;
  assert.equal(snapshot.tasks.length, 1);
  const task = new Sealer(groupKey).open(
    snapshot.tasks[0].sealed,
    `task:${agentId}:task1`,
  );
  assert.equal((task as any).title, "任务");
  assert.equal((task as any).agentId, agentId);

  const command = {
    id: "c1",
    agentId,
    createdAt: "2026-12-09T02:00:00Z",
    sealed: new Sealer(groupKey).seal(
      { id: "c1", kind: "interrupt", interrupt: { taskId: "task1" } },
      `command:${agentId}:c1`,
    ),
  };
  ws.send(JSON.stringify({ type: "command", command }));
  const ack = await take();
  assert.deepEqual(ack, { type: "ack", commandIds: ["c1"] });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(accepted, [
    { id: "c1", kind: "interrupt", interrupt: { taskId: "task1" } },
  ]);
});
