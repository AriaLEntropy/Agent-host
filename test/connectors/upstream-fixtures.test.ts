/**
 * 上游契约样本（vendor contract fixtures）。
 *
 * 三家一档连接器读的是产品自己的会话格式。这里用按各产品源码形状写死的
 * synthetic 样本跑我们的 reader：厂商改了格式，这里先红，而不是手机列表悄悄变空。
 * 样本与版本见 test/fixtures/upstream/README.md。
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { HermesMessageReader } from "../../src/connectors/hermes/message-reader.js";
import { HermesStateReader } from "../../src/connectors/hermes/state-reader.js";
import { openClawEntriesFromPayload } from "../../src/connectors/openclaw/message-reader.js";
import { PiMessageReader } from "../../src/connectors/pi/message-reader.js";
import { PiSessionFile } from "../../src/connectors/pi/session-reader.js";

const UPSTREAM = fileURLToPath(new URL("../fixtures/upstream", import.meta.url));
// state.sql 里的时间：2026-12-12T03:00:00Z
const FIXTURE_NOW = new Date(1797045060 * 1000);

describe("upstream contract fixtures", { concurrency: false }, () => {
  test("pi v1.10.0 session file maps to a completed task and a linear transcript", async () => {
    const agentDirectory = join(UPSTREAM, "pi", "v1.10.0", "agent");
    const file = join(
      agentDirectory,
      "sessions",
      "demo-project",
      "20261212T030000_pi-demo-001.jsonl",
    );
    const parsed = PiSessionFile.parse(await readFile(file));
    assert.ok(parsed, "fixture header should parse");
    assert.equal(parsed.header.id, "pi-demo-001");
    assert.equal(parsed.header.cwd, "/home/demo/project");

    const summary = parsed.summary();
    assert.equal(summary.title, "演示会话");
    assert.equal(summary.tail, "completed");
    assert.equal(summary.lastAssistantText, "修好了，重跑通过");

    const { entries } = await new PiMessageReader({ paths: { agentDirectory } }).entries(
      "pi:pi-demo-001",
      20,
    );
    assert.deepEqual(
      entries.map((entry) => entry.message.role),
      ["user", "agent", "tool", "agent"],
    );
    assert.equal(entries[0].message.text, "构建挂了，帮我看看");
    assert.equal(entries[1].message.text, "先跑一遍测试");
    assert.match(entries[2].message.text ?? "", /npm test/);
    assert.equal(entries[3].message.text, "修好了，重跑通过");
  });

  test("hermes v1.0.3 state.db hides compression chains and hidden rows", async () => {
    const directory = await mkdtemp(join(tmpdir(), "upstream-hermes-"));
    try {
      const databasePath = join(directory, "state.db");
      const database = new DatabaseSync(databasePath);
      database.exec(await readFile(join(UPSTREAM, "hermes", "v1.0.3", "state.sql"), "utf8"));
      database.close();

      const reader = new HermesStateReader({ databasePath, now: () => FIXTURE_NOW });
      const tasks = reader.readSnapshot("hermes").tasks;
      assert.deepEqual(
        tasks.map((task) => task.id),
        ["hermes:s-done", "hermes:s-failed"],
      );
      const done = tasks[0];
      assert.equal(done.title, "修复构建");
      assert.equal(done.status, "completed");
      assert.equal(done.lastMessage, "已修复并重跑通过");
      assert.equal(done.projectPath, "/home/demo/project");
      assert.equal(tasks[1].status, "failed");

      const { entries } = await new HermesMessageReader({
        paths: () => ({ hermesHome: directory }),
      }).entries("hermes:s-done", 20);
      assert.deepEqual(
        entries.map((entry) => entry.message.role),
        ["user", "agent"],
      );
      assert.equal(entries[1].message.text, "已修复并重跑通过");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("hermes state.db stays readable while a writer holds an open WAL transaction", async () => {
    const directory = await mkdtemp(join(tmpdir(), "upstream-hermes-wal-"));
    try {
      const databasePath = join(directory, "state.db");
      const setup = new DatabaseSync(databasePath);
      setup.exec(await readFile(join(UPSTREAM, "hermes", "v1.0.3", "state.sql"), "utf8"));
      setup.exec("PRAGMA journal_mode=WAL");
      setup.close();

      // 模拟 Hermes 正在写：写事务没提交，读者应看到提交前的完整快照，而不是 busy 或半截数据。
      const writer = new DatabaseSync(databasePath);
      writer.exec("BEGIN IMMEDIATE");
      writer
        .prepare(
          "INSERT INTO messages (session_id, role, content, timestamp, finish_reason) VALUES (?, ?, ?, ?, ?)",
        )
        .run("s-done", "assistant", "未提交的内容", 1797045061, "stop");

      const reader = new HermesStateReader({ databasePath, now: () => FIXTURE_NOW });
      const tasks = reader.readSnapshot("hermes").tasks;
      assert.deepEqual(
        tasks.map((task) => task.id),
        ["hermes:s-done", "hermes:s-failed"],
      );
      assert.equal(tasks[0].lastMessage, "已修复并重跑通过");

      writer.exec("ROLLBACK");
      writer.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("pi legacy v1 session without id/parentId still renders linearly", async () => {
    const agentDirectory = join(UPSTREAM, "pi", "v1.0-legacy", "agent");
    const parsed = PiSessionFile.parse(
      await readFile(
        join(agentDirectory, "sessions", "demo-project", "20261212T040000_pi-legacy-001.jsonl"),
      ),
    );
    assert.ok(parsed, "legacy header should parse");
    assert.equal(parsed.header.id, "pi-legacy-001");

    const summary = parsed.summary();
    assert.equal(summary.title, "旧格式：先问一句");
    assert.equal(summary.tail, "completed");
    assert.equal(summary.lastAssistantText, "旧格式：答一句");

    const { entries } = await new PiMessageReader({ paths: { agentDirectory } }).entries(
      "pi:pi-legacy-001",
      20,
    );
    assert.deepEqual(
      entries.map((entry) => entry.message.role),
      ["user", "agent"],
    );
  });

  test("openclaw v2026.12.10 chat.history payload maps like the live gateway", async () => {
    const payload = JSON.parse(
      await readFile(join(UPSTREAM, "openclaw", "v2026.12.10", "chat-history.json"), "utf8"),
    );
    const entries = openClawEntriesFromPayload(payload);
    assert.deepEqual(
      entries.map((entry) => [entry.message.id, entry.message.role]),
      [
        ["msg-1", "user"],
        ["msg-2", "agent"],
        ["msg-2#1", "tool"],
        ["msg-4", "agent"],
      ],
    );
    assert.equal(entries[0].message.text, "帮我看看这个报错");
    assert.match(entries[2].message.text ?? "", /^\$ npm test$/);
    // 压缩边界是合成行，不该变成气泡
    assert.equal(entries.some((entry) => entry.message.text === ""), false);
  });
});
