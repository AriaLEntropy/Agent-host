import assert from "node:assert/strict";
import { test } from "node:test";
import { TaskStore, type BusTask, type BusTaskMessages } from "../../src/bus/store.js";

function task(id: string): BusTask {
  return {
    id,
    agentId: "agent-1",
    source: "codex",
    title: `任务 ${id}`,
    projectPath: "C:/Work/Demo",
    projectName: "Demo",
    status: "running",
    origin: "phone",
    controllable: true,
    startedAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
}

function messages(taskId: string, text: string, revision: number): BusTaskMessages {
  return {
    taskId,
    agentId: "agent-1",
    messages: [{ id: `m-${revision}`, role: "user", text }],
    hasMore: false,
    fetchedAt: "2026-10-01T00:00:00.000Z",
  };
}

test("snapshot carries the latest taskMessages for long-poll clients", () => {
  const store = new TaskStore();
  store.upsertTask(task("a"), false);
  store.upsertTask(task("b"), false);
  const first = { ...messages("a", "first", 1), revision: 1 };
  const second = { ...messages("b", "second", 1), revision: 1 };
  const updated = { ...messages("a", "updated", 2), revision: 2 };
  store.emitTaskMessages(first);
  store.emitTaskMessages(second);
  store.emitTaskMessages(updated);

  const snapshot = store.snapshot() as { recentMessages: unknown[] };
  assert.deepEqual(snapshot.recentMessages, [updated]);
});

test("snapshot omits messages whose task is no longer visible", () => {
  const store = new TaskStore();
  store.upsertTask(task("a"), false);
  store.emitTaskMessages({ ...messages("a", "cached", 1), revision: 1 });
  store.removeTask("a");

  const snapshot = store.snapshot() as { recentMessages: unknown[] };
  assert.deepEqual(snapshot.recentMessages, []);
});

test("task message revisions stay monotonic and stable across snapshot replays", () => {
  const store = new TaskStore();
  store.upsertTask(task("a"), false);
  const events: BusTaskMessages[] = [];
  store.subscribe((event) => {
    if (event.kind === "taskMessages") events.push(event.taskMessages);
  });

  store.emitTaskMessages(messages("a", "first", 1));
  store.emitTaskMessages(messages("a", "second", 2));

  assert.equal(events[0].revision, 1);
  assert.equal(events[1].revision, 2);
  const firstSnapshot = store.snapshot() as { recentMessages: BusTaskMessages[] };
  const secondSnapshot = store.snapshot() as { recentMessages: BusTaskMessages[] };
  assert.deepEqual(firstSnapshot.recentMessages, secondSnapshot.recentMessages);
  assert.equal(firstSnapshot.recentMessages[0].revision, 2);
});
