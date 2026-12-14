-- Synthetic Hermes state.db, shaped after hermes-agent v1.0.3
-- persistence/sqlite/_schema_ddl.py (subset of sessions / messages columns).
-- Times are fixed epoch seconds: 2026-12-12T03:00:00Z = 1797044400.

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'cli',
  model TEXT,
  title TEXT,
  cwd TEXT,
  parent_session_id TEXT,
  started_at REAL NOT NULL,
  ended_at REAL,
  end_reason TEXT,
  last_activity_at REAL,
  archived INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT,
  timestamp REAL NOT NULL,
  finish_reason TEXT,
  tool_calls TEXT,
  tool_name TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  compacted INTEGER NOT NULL DEFAULT 0,
  _compressed_summary INTEGER NOT NULL DEFAULT 0
);

INSERT INTO sessions (id, source, title, cwd, started_at, ended_at, end_reason, last_activity_at)
VALUES ('s-done', 'cli', '修复构建', '/home/demo/project', 1797044400, 1797045000, NULL, 1797045000);

INSERT INTO sessions (id, source, title, cwd, started_at, ended_at, end_reason, last_activity_at)
VALUES ('s-failed', 'cli', '跑测试报错', '/home/demo/project', 1797044400, 1797044900, 'error', 1797044900);

-- 压缩链条上的旧会话：end_reason='compression' 的不该出现在列表里
INSERT INTO sessions (id, source, title, cwd, started_at, ended_at, end_reason, last_activity_at)
VALUES ('s-compression', 'cli', '旧会话', '/home/demo/project', 1797044000, 1797044100, 'compression', 1797044100);

-- 用户在列表里隐藏的会话
INSERT INTO sessions (id, source, title, cwd, started_at, ended_at, end_reason, last_activity_at, hidden)
VALUES ('s-hidden', 'cli', '隐藏会话', '/home/demo/project', 1797044200, 1797044300, NULL, 1797044300, 1);

INSERT INTO messages (session_id, role, content, timestamp, finish_reason) VALUES
  ('s-done', 'user', '构建挂了，帮我看看', 1797044401, NULL),
  ('s-done', 'assistant', '已修复并重跑通过', 1797045000, 'stop'),
  ('s-failed', 'user', '跑一下测试', 1797044401, NULL),
  ('s-failed', 'assistant', '测试进程异常退出', 1797044900, 'stop');
