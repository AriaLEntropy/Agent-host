# Upstream contract fixtures

Synthetic samples shaped after the **vendor products** that the dedicated
connectors read. They are not recorded conversations: every path, title and
message below is invented. Their job is to freeze the format contract the
connector relies on, so a vendor format change shows up as a failing test
instead of an empty task list.

Pinned versions (checked when the fixture was written):

| Source | Repo | Version | Commit |
|---|---|---|---|
| pi | badlogic/pi-mono | v1.10.0 | e5f16d57 |
| hermes | NousResearch/hermes-agent | v1.0.3 | 23696eb0 |
| openclaw | openclaw/openclaw | v2026.12.10 | ffe90479 |

Each directory holds the vendor-version it was shaped after. When the vendor
changes its on-disk format or wire contract:

1. bump the version directory and keep the old one while supported;
2. update the fixture from the vendor's own schema/test sources;
3. only then touch the connector.

Format sources (read-only references, not copied verbatim):

- pi: `packages/coding-agent/src/core/session-manager.ts` (session JSONL v3),
  `packages/coding-agent/src/cli/args.ts` (`--mode json`, `--session`),
  `packages/coding-agent/src/core/agent-session.ts` (`agent_settled`).
  `v1.0-legacy/` keeps the pre-v3 shape (header without `version`, entries
  without `id`/`parentId`); pi rewrites such files to v3 the first time it
  opens them, and our read-only reader must still render them linearly.
- hermes: `persistence/sqlite/_schema_ddl.py` (`sessions` / `messages`),
  `hermes_cli/stream_json.py` (`system/init` → `text` → `result`),
  `hermes_cli/_parser.py` (`chat -q --format stream-json --in --resume`).
  The contract test also opens the fixture under an active WAL writer
  transaction: Hermes writes through WAL, and our read-only snapshot must
  stay available and committed-only while that transaction is open.
- openclaw: `docs/gateway/protocol/` (v4 handshake, `chat.history`,
  session control), `~/.openclaw/openclaw.json` (JSON5 config).
