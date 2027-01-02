import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { searchDocuments } from "../documents/search.js";
import {
  MIGRATIONS,
  SCHEMA_VERSION,
  appendEvent,
  eventsAfter,
  migrate,
  openDatabase,
  withTransaction,
  DEFERRED_TABLES,
  PHASE_0_1_TABLES,
  type Migration,
} from "../index.js";
import { USAGE_KINDS } from "@chaeyn/classify-protocol";
import { MODEL_USAGE_KINDS } from "./schema.js";
import { removeTempDirs, tempDatabaseFile } from "./temp-database.test-util.js";

afterEach(() => {
  removeTempDirs();
});

function tableNames(db: DatabaseSync): Set<string> {
  const names = new Set<string>();
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
    .all();
  for (const row of rows) {
    const name = row.name;
    if (typeof name === "string") names.add(name);
  }
  return names;
}

function columnNames(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all();
  const names: string[] = [];
  for (const row of rows) {
    const name = row.name;
    if (typeof name !== "string") throw new Error("table_info name is not text");
    names.push(name);
  }
  return names;
}

function journalMode(db: DatabaseSync): string {
  const row = db.prepare("PRAGMA journal_mode").get();
  const mode = row?.journal_mode;
  if (typeof mode !== "string") throw new Error("journal_mode missing");
  return mode;
}

function readDataIdSetting(db: DatabaseSync): string {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'data.id'").get();
  const value = row?.value;
  if (typeof value !== "string") throw new Error("data.id is missing");
  const parsed: unknown = JSON.parse(value) as unknown;
  if (typeof parsed !== "string") throw new Error("data.id is missing");
  return parsed;
}

function foreignKeys(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA foreign_keys").get();
  const value = row?.foreign_keys;
  if (typeof value !== "number") throw new Error("foreign_keys missing");
  return value;
}

describe("settings defaults migration", () => {
  it("sets resume on and the hand-off wait to 100 seconds without replacing explicit choices (migrations 92 and 110)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 91));
      migrate(db);
      const read = (key: string) => {
        const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
        return typeof row?.value === "string" ? JSON.parse(row.value) as unknown : undefined;
      };
      expect(read("resume")).toBe(true);
      expect(read("handoff.afterSeconds")).toBe(100);
    } finally {
      db.close();
    }

    const explicit = openDatabase(tempDatabaseFile());
    try {
      migrate(explicit, MIGRATIONS.filter((migration) => migration.version <= 91));
      explicit.prepare("INSERT INTO settings (key, value) VALUES ('resume', 'false')").run();
      explicit.prepare("INSERT INTO settings (key, value) VALUES ('handoff.afterSeconds', '30')").run();
      migrate(explicit);
      const value = (key: string) => {
        const row = explicit.prepare("SELECT value FROM settings WHERE key = ?").get(key);
        return typeof row?.value === "string" ? JSON.parse(row.value) as unknown : undefined;
      };
      expect(value("resume")).toBe(false);
      expect(value("handoff.afterSeconds")).toBe(30);
    } finally {
      explicit.close();
    }
  });
});

describe("command Workers migration", () => {
  it("rebuilds workers for the command kind and the command columns while keeping rows and indexes", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 99));
      const at = "2026-01-02T03:04:05.000Z";
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Ada', ?)").run(at);
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('conv-1', 'bot-1', 'main', 'Main', ?)",
      ).run(at);
      db.prepare(
        `INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, capabilities, inbox, started_at, updated_at)
         VALUES ('wrk-old', 'bot-1', 'conv-1', 'local-agent', 'Say hello', 'done', 'Hello', '["rerun"]', '[]', ?, ?)`,
      ).run(at, at);
      db.prepare(
        "INSERT INTO worker_tokens (worker_id, token_hash, bot_id, conversation_id, created_at) VALUES ('wrk-old', 'hash', 'bot-1', 'conv-1', ?)",
      ).run(at);
      migrate(db);
      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'workers' ORDER BY name")
        .all()
        .map((row) => row.name)
        .filter((name) => !String(name).startsWith("sqlite_"));
      expect(indexes).toEqual(["workers_bot", "workers_running"]);
      expect(db.prepare("SELECT kind, prompt FROM workers WHERE id = 'wrk-old'").get()).toEqual({
        kind: "local-agent",
        prompt: "Say hello",
      });
      expect(db.prepare("SELECT worker_id FROM worker_tokens WHERE worker_id = 'wrk-old'").get()).toEqual({
        worker_id: "wrk-old",
      });
      db.prepare(
        `INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, capabilities, inbox, started_at, updated_at, command, progress_file, progress_every_seconds)
         VALUES ('wrk-cmd', 'bot-1', 'conv-1', 'command', 'Run command: echo hi', 'running', 'Hi', '["stop","rerun","terminal"]', '[]', ?, ?, 'echo hi', '.classify-progress.md', 10)`,
      ).run(at, at);
      expect(db.prepare("SELECT command, progress_file, progress_every_seconds FROM workers WHERE id = 'wrk-cmd'").get()).toEqual({
        command: "echo hi",
        progress_file: ".classify-progress.md",
        progress_every_seconds: 10,
      });
      expect(() =>
        db.prepare(
          `INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, capabilities, inbox, started_at, updated_at, progress_every_seconds)
           VALUES ('wrk-bad', 'bot-1', 'conv-1', 'command', 'Run command: echo hi', 'running', 'Hi', '[]', '[]', ?, ?, 301)`,
        ).run(at, at),
      ).toThrow();
      expect(() =>
        db.prepare(
          `INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, capabilities, inbox, started_at, updated_at)
           VALUES ('wrk-bad-kind', 'bot-1', 'conv-1', 'exec', 'x', 'running', 'Hi', '[]', '[]', ?, ?)`,
        ).run(at, at),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("creates external memory tables, indexes, and FTS5 and adds receipt external columns (migration 104)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 103));
      expect(tableNames(db).has("memory_external_sources")).toBe(false);
      expect(tableNames(db).has("memory_external_documents")).toBe(false);
      expect(columnNames(db, "memory_prefetch_receipts")).not.toContain("external_selected_ids_json");

      migrate(db);
      expect(tableNames(db).has("memory_external_sources")).toBe(true);
      expect(tableNames(db).has("memory_external_documents")).toBe(true);
      expect(tableNames(db).has("memory_external_fts")).toBe(true);
      expect(columnNames(db, "memory_prefetch_receipts")).toEqual(
        expect.arrayContaining(["external_selected_ids_json", "external_rendered_ids_json"]),
      );
      const sourceIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_external_sources'")
        .all()
        .map((row) => row.name);
      expect(sourceIndexes).toContain("idx_memory_external_sources_device_root");
      const documentIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_external_documents'")
        .all()
        .map((row) => row.name);
      expect(documentIndexes).toContain("idx_memory_external_documents_source_path");

      const at = "2026-12-29T10:00:00.000Z";
      db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-1', 'test-box', 'joined')").run();
      db.prepare(
        `INSERT INTO memory_external_sources (
          id, kind, label, device_id, root_path, include_json, exclude_json, status, created_at, updated_at
        ) VALUES (?, 'aside', 'aside', 'dev-1', '/home/test/Aside', '["USER.md"]', '[]', 'idle', ?, ?)`,
      ).run("src_0123456789abcdef", at, at);
      expect(() =>
        db.prepare(
          `INSERT INTO memory_external_sources (
            id, kind, label, device_id, root_path, include_json, exclude_json, status, created_at, updated_at
          ) VALUES (?, 'aside', 'other', 'dev-1', '/home/test/Aside', '[]', '[]', 'idle', ?, ?)`,
        ).run("src_fedcba9876543210", at, at),
      ).toThrow();
      db.prepare(
        `INSERT INTO memory_external_documents (
          id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
        ) VALUES (?, ?, 'user/notes.md', 0, 'Notes', 'Staging host is heron-box.', 'h1', 'h2', ?, 26, ?)`,
      ).run("xmd_0123456789abcdef", "src_0123456789abcdef", at, at);
      db.prepare(
        "INSERT INTO memory_external_fts (chunk_id, heading, content) VALUES ('xmd_0123456789abcdef', 'Notes', 'Staging host is heron-box.')",
      ).run();
      expect(
        db.prepare("SELECT chunk_id FROM memory_external_fts WHERE memory_external_fts MATCH 'heron'").all(),
      ).toEqual([{ chunk_id: "xmd_0123456789abcdef" }]);

      const now = "2026-12-29T11:00:00.000Z";
      db.prepare(
        `INSERT INTO memory_prefetch_receipts (
          id, turn_id, conversation_id, bot_id, trigger, query_sha256,
          allowlist_json, project_status, selected_ids_json, rendered_ids_json, exclusions_json, created_at
        ) VALUES ('rcp_0123456789abcdef', 't', 'c', 'b', 'user', 'h', '[]', 'outside_repo', '[]', '[]', '{}', ?)`,
      ).run(now);
      expect(
        db
          .prepare("SELECT external_selected_ids_json, external_rendered_ids_json FROM memory_prefetch_receipts WHERE id = 'rcp_0123456789abcdef'")
          .get(),
      ).toEqual({ external_selected_ids_json: "[]", external_rendered_ids_json: "[]" });
    } finally {
      db.close();
    }
  });

  it("creates memory export targets and their unique device-root index (migration 105)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 104));
      expect(tableNames(db).has("memory_export_targets")).toBe(false);

      migrate(db);
      expect(tableNames(db).has("memory_export_targets")).toBe(true);
      expect(columnNames(db, "memory_export_targets")).toEqual([
        "id",
        "device_id",
        "root_path",
        "label",
        "status",
        "last_attempt_at",
        "last_export_at",
        "last_error",
        "manifest_hash",
        "created_at",
        "updated_at",
      ]);
      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_export_targets'")
        .all()
        .map((row) => row.name);
      expect(indexes).toContain("idx_memory_export_targets_device_root");

      const at = "2026-12-29T10:00:00.000Z";
      db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-1', 'test-box', 'joined')").run();
      db.prepare(
        `INSERT INTO memory_export_targets (
          id, device_id, root_path, status, created_at, updated_at
        ) VALUES (?, 'dev-1', '~/Aside/Export', 'idle', ?, ?)`,
      ).run("ext_0123456789abcdef", at, at);
      expect(
        db.prepare("SELECT label, status, manifest_hash FROM memory_export_targets WHERE id = 'ext_0123456789abcdef'").get(),
      ).toEqual({ label: "aside", status: "idle", manifest_hash: null });
      expect(() =>
        db.prepare(
          `INSERT INTO memory_export_targets (
            id, device_id, root_path, status, created_at, updated_at
          ) VALUES (?, 'dev-1', '~/Aside/Export', 'idle', ?, ?)`,
        ).run("ext_fedcba9876543210", at, at),
      ).toThrow();
      expect(() =>
        db.prepare(
          `INSERT INTO memory_export_targets (
            id, device_id, root_path, status, created_at, updated_at
          ) VALUES (?, 'dev-1', '~/Other', 'done', ?, ?)`,
        ).run("ext_0011223344556677", at, at),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("creates consolidation tables and rebuilds memory_records, its FTS index, and model_usage (migration 106)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 105));
      expect(tableNames(db).has("memory_consolidation_runs")).toBe(false);
      expect(tableNames(db).has("memory_consolidation_changes")).toBe(false);
      expect(tableNames(db).has("memory_consolidation_lock")).toBe(false);

      const at = "2026-12-29T10:00:00.000Z";
      db.prepare(
        `INSERT INTO memory_records (
          id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
          status, retention, admission, pinned, expires_at, review_due_at, created_at, updated_at
        ) VALUES (?, 'bot', 'test-bot', 'test-bot', 'decision', 'worker-model', 'Default worker model is deepseek eco.',
          'Hard tasks use Antigravity Neon.', '["worker","model"]', 'active', 'durable', 'auto_safe', 1, NULL, NULL, ?, ?)`,
      ).run("mem_0123456789abcdef", at, at);
      db.prepare(
        "INSERT INTO memory_records_fts (record_id, subject, tags, summary) VALUES ('mem_0123456789abcdef', 'worker model', 'worker model', 'default worker model deepseek eco')",
      ).run();
      db.prepare(
        "INSERT INTO model_usage (kind, bot_id, conversation_id, account_id, model, wire, input, output, created_at) VALUES ('chat', 'test-bot', 'conv-1', 'acct-1', 'model-a', 'wire-a', 10, 5, ?)",
      ).run(at);
      db.prepare(
        "INSERT INTO model_usage (kind, team_post_id, account_id, model, wire, input, output, created_at) VALUES ('chat', 'post-1', 'acct-1', 'model-a', 'wire-a', 10, 5, ?)",
      ).run(at);

      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 106));
      expect(columnNames(db, "memory_consolidation_runs")).toEqual([
        "id",
        "local_date",
        "status",
        "started_at",
        "finished_at",
        "window_start",
        "window_end",
        "source_conversation_ids_json",
        "reviewed_record_ids_json",
        "input_tokens",
        "output_tokens",
        "error",
        "log_path",
        "undone_at",
        "created_at",
      ]);
      expect(columnNames(db, "memory_consolidation_changes")).toEqual([
        "id",
        "run_id",
        "seq",
        "op",
        "record_id",
        "related_record_id",
        "source_turn_ids_json",
        "before_json",
        "after_json",
        "applied",
        "undone_at",
        "created_at",
      ]);
      expect(columnNames(db, "memory_consolidation_lock")).toEqual(["id", "pid", "started_at"]);
      const runIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_consolidation_runs'")
        .all()
        .map((row) => row.name);
      expect(runIndexes).toContain("idx_memory_consolidation_runs_started");

      expect(columnNames(db, "memory_records")).toEqual([
        "id",
        "scope_kind",
        "scope_ref",
        "bot_id",
        "kind",
        "subject",
        "summary",
        "detail",
        "tags_json",
        "status",
        "retention",
        "admission",
        "source_conversation_id",
        "source_turn_id",
        "superseded_by",
        "retire_reason",
        "pinned",
        "recall_count",
        "last_recalled_at",
        "expires_at",
        "review_due_at",
        "created_at",
        "updated_at",
      ]);
      expect(
        db.prepare("SELECT summary, detail, tags_json, pinned FROM memory_records WHERE id = 'mem_0123456789abcdef'").get(),
      ).toEqual({
        summary: "Default worker model is deepseek eco.",
        detail: "Hard tasks use Antigravity Neon.",
        tags_json: '["worker","model"]',
        pinned: 1,
      });
      expect(
        db.prepare("SELECT record_id FROM memory_records_fts WHERE memory_records_fts MATCH 'deepseek'").all(),
      ).toEqual([{ record_id: "mem_0123456789abcdef" }]);
      const recordIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_records'")
        .all()
        .map((row) => row.name);
      expect(recordIndexes).toEqual(
        expect.arrayContaining(["idx_memory_records_scope_status", "idx_memory_records_subject"]),
      );

      db.prepare(
        `INSERT INTO memory_records (
          id, scope_kind, scope_ref, kind, summary, status, retention, admission,
          retire_reason, created_at, updated_at
        ) VALUES ('mem_consolidated', 'global', 'default', 'fact', 'Consolidated fact.', 'active', 'durable',
          'consolidation', NULL, ?, ?)`,
      ).run(at, at);
      db.prepare(
        `INSERT INTO memory_records (
          id, scope_kind, scope_ref, kind, summary, status, retention, admission,
          retire_reason, created_at, updated_at
        ) VALUES ('mem_undone', 'global', 'default', 'fact', 'Undone fact.', 'retired', 'durable',
          'consolidation', 'consolidation_undo', ?, ?)`,
      ).run(at, at);
      expect(() =>
        db.prepare(
          `INSERT INTO memory_records (
            id, scope_kind, scope_ref, kind, summary, status, retention, admission,
            retire_reason, created_at, updated_at
          ) VALUES ('mem_bad', 'global', 'default', 'fact', 'Bad.', 'active', 'durable', 'other', NULL, ?, ?)`,
        ).run(at, at),
      ).toThrow();
      expect(() =>
        db.prepare(
          `INSERT INTO memory_records (
            id, scope_kind, scope_ref, kind, summary, status, retention, admission,
            retire_reason, created_at, updated_at
          ) VALUES ('mem_bad_reason', 'global', 'default', 'fact', 'Bad.', 'retired', 'durable',
            'consolidation', 'other', ?, ?)`,
        ).run(at, at),
      ).toThrow();

      expect(columnNames(db, "model_usage")).toEqual([
        "id",
        "kind",
        "turn_id",
        "bot_id",
        "conversation_id",
        "account_id",
        "model",
        "wire",
        "input",
        "cache_read",
        "cache_write",
        "output",
        "cost_usd",
        "created_at",
        "team_post_id",
      ]);
      const usageIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'model_usage' AND sql IS NOT NULL ORDER BY name")
        .all()
        .map((row) => row.name);
      expect(usageIndexes).toEqual([
        "model_usage_created",
        "model_usage_spend",
        "model_usage_team_post",
        "model_usage_turn",
      ]);
      expect(
        db.prepare("SELECT kind, team_post_id, input, output FROM model_usage ORDER BY id").all(),
      ).toEqual([
        { kind: "chat", team_post_id: null, input: 10, output: 5 },
        { kind: "chat", team_post_id: "post-1", input: 10, output: 5 },
      ]);
      db.prepare(
        "INSERT INTO model_usage (kind, account_id, model, wire, input, output, created_at) VALUES ('memory-consolidate', 'acct-1', 'model-a', 'wire-a', 10, 5, ?)",
      ).run(at);
      expect(db.prepare("SELECT kind FROM model_usage WHERE kind = 'memory-consolidate'").get()).toEqual({
        kind: "memory-consolidate",
      });
    } finally {
      db.close();
    }
  });
});

describe("migrate from an empty file", () => {
  it("creates the phase 0 and 1 tables, then does nothing the second time", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      expect(tableNames(db).has("events")).toBe(false);
      expect(journalMode(db)).toBe("wal");
      expect(foreignKeys(db)).toBe(1);

      migrate(db);

      const names = tableNames(db);
      for (const table of PHASE_0_1_TABLES) {
        expect(names.has(table)).toBe(true);
      }
      expect(names.has("messages_fts")).toBe(true);
      expect(names.has("schema_migrations")).toBe(true);
      for (const table of DEFERRED_TABLES) {
        expect(names.has(table)).toBe(false);
      }
      expect(names.has("routines")).toBe(true);
      expect(names.has("routine_runs")).toBe(true);
      expect(names.has("team_members")).toBe(true);
      expect(names.has("group_members")).toBe(false);
      expect(names.has("workers")).toBe(true);
      expect(names.has("cache_rows")).toBe(true);
      expect(names.has("client_prefs_pins")).toBe(true);
      expect(names.has("client_prefs_hidden")).toBe(true);
      expect(names.has("pins")).toBe(true);
      expect(names.has("worker_defaults")).toBe(true);
      expect(names.has("worker_tokens")).toBe(true);
      expect(names.has("agents")).toBe(true);
      expect(names.has("device_workers")).toBe(true);
      expect(names.has("worker_outbox")).toBe(true);
      expect(names.has("device_cursors")).toBe(true);
      expect(names.has("hooks")).toBe(true);
      expect(names.has("hook_runs")).toBe(true);
      expect(names.has("skill_evidence")).toBe(true);
      expect(names.has("skill_proposals")).toBe(true);
      expect(names.has("skill_versions")).toBe(true);
      expect(names.has("soul_changes")).toBe(true);
      expect(names.has("souls")).toBe(true);
      expect(names.has("handoff_choices")).toBe(true);
      expect(columnNames(db, "bots")).toContain("handoff");

      const recorded = db
        .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
        .all();
      expect(recorded).toEqual([
        { version: 1, name: "phase0_phase1" },
        { version: 2, name: "account_error" },
        { version: 3, name: "turn_runtime" },
        { version: 4, name: "connectors" },
        { version: 5, name: "entry_skips" },
        { version: 6, name: "chatgpt_account" },
        { version: 7, name: "plugin_skills" },
        { version: 8, name: "approval_binding" },
        { version: 9, name: "reaction_row" },
        { version: 10, name: "approval_draft" },
        { version: 11, name: "routines" },
        { version: 12, name: "connect_card" },
        { version: 13, name: "team_members" },
        { version: 14, name: "import_sources" },
        { version: 15, name: "workers" },
        { version: 16, name: "import_source_kinds" },
        { version: 17, name: "cache_rows" },
        { version: 18, name: "client_prefs" },
        { version: 19, name: "worker_adapter" },
        { version: 20, name: "queue_order" },
        { version: 21, name: "pins" },
        { version: 22, name: "agents" },
        { version: 23, name: "worker_outbox" },
        { version: 24, name: "device_cursors" },
        { version: 25, name: "hooks" },
        { version: 26, name: "worker_model" },
        { version: 27, name: "skill_loop" },
        { version: 28, name: "wakes" },
        { version: 29, name: "skill_loop_on" },
        { version: 30, name: "plugin_cwd" },
        { version: 31, name: "worker_outbox_rows" },
        { version: 32, name: "full_access" },
        { version: 33, name: "notes" },
        { version: 34, name: "run_card" },
        { version: 35, name: "agent_identity" },
        { version: 36, name: "documents" },
        { version: 37, name: "document_conversation" },
        { version: 38, name: "task_models" },
        { version: 39, name: "approval_created" },
        { version: 40, name: "connection_account" },
        { version: 41, name: "run_answer" },
        { version: 42, name: "run_progress" },
        { version: 43, name: "turn_answer" },
        { version: 44, name: "device_worker_screens" },
        { version: 45, name: "turn_resume" },
        { version: 46, name: "env_settings" },
        { version: 47, name: "device_version" },
        { version: 48, name: "worker_account" },
        { version: 49, name: "soul" },
        { version: 50, name: "handoff" },
        { version: 51, name: "guidelines_origin" },
        { version: 52, name: "handoff_countdown" },
        { version: 53, name: "cursor_is_grok" },
        { version: 54, name: "device_update_target" },
        { version: 55, name: "device_machine_id" },
        { version: 56, name: "quick_conversation" },
        { version: 57, name: "device_requests" },
        { version: 58, name: "turn_team" },
        { version: 59, name: "web_search" },
        { version: 60, name: "team_seat" },
        { version: 61, name: "hot_path_indexes" },
        { version: 62, name: "turn_usage" },
        { version: 63, name: "account_identity" },
        { version: 64, name: "connector_icon" },
        { version: 65, name: "agent_connected_default" },
        { version: 66, name: "voice_two_choices" },
        { version: 67, name: "catch_ups" },
        { version: 68, name: "quiet_check_ins_and_routine_failures" },
        { version: 69, name: "model_usage" },
        { version: 70, name: "routine_precheck_and_skipped_calls" },
        { version: 71, name: "bot_approval_minutes" },
        { version: 72, name: "summary_chunks" },
        { version: 73, name: "vault_notes_and_fts" },
        { version: 74, name: "vault_runs" },
        { version: 75, name: "vault_ingest" },
        { version: 76, name: "vault_job_version" },
        { version: 77, name: "model_usage_vault_tidy" },
        { version: 78, name: "vault_vectors" },
        { version: 79, name: "push_tokens" },
        { version: 80, name: "account_auth" },
        { version: 81, name: "team_post_usage" },
        { version: 82, name: "team_plan_steps" },
        { version: 83, name: "bot_designer_storage" },
        { version: 84, name: "soul_changes_designer_source" },
        { version: 85, name: "model_usage_designer" },
        { version: 86, name: "two_step_connector_approvals" },
        { version: 87, name: "client_prefs_hidden" },
        { version: 88, name: "reply_suggestions" },
        { version: 89, name: "model_usage_reply_style" },
        { version: 90, name: "reply_suggestion_learning" },
        { version: 91, name: "conversation_reply_suggest" },
        { version: 92, name: "settings_defaults" },
        { version: 93, name: "turn_input_message" },
        { version: 94, name: "worker_stream_turns" },
        { version: 95, name: "team_route_log" },
        { version: 96, name: "team_member_seats" },
        { version: 97, name: "approval_edit" },
        { version: 98, name: "worker_defaults" },
        { version: 99, name: "worker_tokens" },
        { version: 100, name: "command_workers" },
        { version: 101, name: "todos" },
        { version: 102, name: "worker_transcript_path" },
        { version: 103, name: "memory_records" },
        { version: 104, name: "memory_external_sources" },
        { version: 105, name: "memory_export_targets" },
        { version: 106, name: "memory_consolidation" },
        { version: 107, name: "memory_management_ui" },
        { version: 108, name: "model_apply_keys" },
        { version: 109, name: "elicitations" },
        { version: 110, name: "handoff_seconds_default" },
        { version: 111, name: "requested_work" },
        { version: 112, name: "worker_pstack" },
        { version: 113, name: "eval_jobs" },
        { version: 114, name: "dsh_worker_usage" },
      ]);
      expect(SCHEMA_VERSION).toBe(114);
      expect(tableNames(db).has("summary_chunks")).toBe(true);
      expect(tableNames(db).has("vault_notes")).toBe(true);
      expect(tableNames(db).has("vault_runs")).toBe(true);
      expect(tableNames(db).has("vault_vectors")).toBe(true);
      expect(tableNames(db).has("push_tokens")).toBe(true);
      expect(tableNames(db).has("agent_disconnects")).toBe(true);
      expect(tableNames(db).has("catch_ups")).toBe(true);
      expect(tableNames(db).has("skipped_calls")).toBe(true);
      expect(columnNames(db, "connectors")).toEqual(expect.arrayContaining(["icon", "icon_checked_at"]));
      expect(tableNames(db).has("web_search_providers")).toBe(true);
      expect(columnNames(db, "devices")).toEqual(expect.arrayContaining(["update_target", "machine_id", "device_requests"]));
      expect(columnNames(db, "workers")).toContain("transcript_path");
      expect(columnNames(db, "agents")).toContain("identity");
      expect(columnNames(db, "accounts")).toContain("identity");
      expect(names.has("import_sources")).toBe(true);
      expect(columnNames(db, "reactions")).toEqual(expect.arrayContaining(["id", "removed_at"]));
      expect(names.has("plugins")).toBe(true);
      expect(columnNames(db, "plugins")).toContain("skills");
      expect(names.has("connectors")).toBe(true);
      expect(names.has("connections")).toBe(true);
      expect(columnNames(db, "connections")).toContain("account");
      expect(names.has("entry_skips")).toBe(true);
      expect(names.has("mcp_servers")).toBe(false);
      expect(columnNames(db, "accounts")).toEqual(
        expect.arrayContaining(["error", "client_id", "subject", "model_list_builtin"]),
      );
      expect(columnNames(db, "approvals")).toEqual(expect.arrayContaining(["binding", "kind", "preview"]));
      expect(columnNames(db, "turns")).toEqual(
        expect.arrayContaining(["queued", "status_text", "partial_message_id", "partial_text", "routine_id", "prompt"]),
      );
      const appliedAt = db
        .prepare("SELECT applied_at FROM schema_migrations WHERE version = 1")
        .get()?.applied_at;
      const connectorsAppliedAt = db
        .prepare("SELECT applied_at FROM schema_migrations WHERE version = 4")
        .get()?.applied_at;

      migrate(db);
      expect(db.prepare("SELECT applied_at FROM schema_migrations WHERE version = 1").get()?.applied_at).toBe(
        appliedAt,
      );
      expect(db.prepare("SELECT applied_at FROM schema_migrations WHERE version = 4").get()?.applied_at).toBe(
        connectorsAppliedAt,
      );
      expect(journalMode(db)).toBe("wal");
    } finally {
      db.close();
    }

    const reopened = openDatabase(filename);
    try {
      expect(journalMode(reopened)).toBe("wal");
      expect(foreignKeys(reopened)).toBe(1);
      migrate(reopened);
      expect(tableNames(reopened).has("events")).toBe(true);
    } finally {
      reopened.close();
    }

    const persisted = new DatabaseSync(filename, { readOnly: true });
    try {
      expect(journalMode(persisted)).toBe("wal");
    } finally {
      persisted.close();
    }
  });

  it("adds the document tables, notion and obsidian sources, and a stable data id", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 30),
      );
      expect(tableNames(db).has("notes")).toBe(false);
      expect(() => {
        db.prepare(
          "INSERT INTO import_sources (kind, source_id, row_id) VALUES ('notion', 'src-notion', 'row-notion')",
        ).run();
      }).toThrow();
      migrate(db);
      const names = tableNames(db);
      for (const table of [
        "documents",
        "document_updates",
        "document_links",
        "document_media",
        "document_revisions",
        "documents_fts",
        "backups",
        "mcp_tokens",
        "import_runs",
      ]) {
        expect(names.has(table)).toBe(true);
      }
      db.prepare(
        "INSERT INTO import_sources (kind, source_id, row_id) VALUES ('notion', 'src-notion', 'row-notion')",
      ).run();
      db.prepare(
        "INSERT INTO import_sources (kind, source_id, row_id) VALUES ('obsidian', 'src-obsidian', 'row-obsidian')",
      ).run();
      const dataId = readDataIdSetting(db);
      expect(dataId).toMatch(/^[0-9a-f]{32}$/);
      migrate(db);
      expect(readDataIdSetting(db)).toBe(dataId);
      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 33").get()).toEqual({ name: "notes" });
    } finally {
      db.close();
    }
  });

  it("keeps a document row when the notes tables are renamed", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 35),
      );
      const doc = new Y.Doc();
      doc.getText("body").insert(0, "Kept body maru://note/kept-1");
      doc.getMap("props").set("see", "maru://note/kept-1");
      const ystate = Y.encodeStateAsUpdate(doc);
      doc.destroy();
      db.prepare(
        `INSERT INTO notes (
          id, kind, parent, position, title, body, props, "schema", views, ystate, update_seq, created, updated, updated_by
        ) VALUES (?, 'page', NULL, 'a0', ?, ?, ?, NULL, NULL, ?, 0, ?, ?, 'local')`,
      ).run(
        "kept-1",
        "Kept title",
        "Kept body maru://note/kept-1",
        '{"see":"maru://note/kept-1"}',
        ystate,
        "2026-01-02T03:04:05.000Z",
        "2026-01-02T03:04:05.000Z",
      );
      db.prepare("INSERT INTO notes_fts(notes_fts) VALUES ('rebuild')").run();
      db.prepare("INSERT INTO events (type, ref, created_at) VALUES ('note', 'kept-1', ?)").run("2026-01-02T03:04:05.000Z");
      db.prepare("INSERT INTO settings (key, value) VALUES ('notes.plugin.seeded', 'true')").run();
      migrate(db);
      const row = db.prepare("SELECT title, body, props, ystate FROM documents WHERE id = ?").get("kept-1") as {
        title: string;
        body: string;
        props: string;
        ystate: Uint8Array;
      };
      expect(row.title).toBe("Kept title");
      expect(row.body).toBe("Kept body maru://document/kept-1");
      expect(row.props).toBe('{"see":"maru://document/kept-1"}');
      const loaded = new Y.Doc();
      Y.applyUpdate(loaded, row.ystate);
      expect(loaded.getText("body").toJSON()).toBe("Kept body maru://document/kept-1");
      expect(loaded.getMap("props").get("see")).toBe("maru://document/kept-1");
      loaded.destroy();
      expect(columnNames(db, "document_updates")).toContain("document");
      expect(columnNames(db, "backups")).toContain("document_seq");
      expect(db.prepare("SELECT type FROM events WHERE ref = 'kept-1'").get()).toEqual({ type: "document" });
      expect(searchDocuments(db, { query: "Kept" }).documents.map((document) => document.id)).toEqual(["kept-1"]);
      expect(db.prepare("SELECT key FROM settings WHERE key = 'documents.plugin.seeded'").get()).toEqual({
        key: "documents.plugin.seeded",
      });
      expect(tableNames(db).has("notes")).toBe(false);
      expect(tableNames(db).has("notes_fts")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("adds the account error column to a database created before it", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    const first = MIGRATIONS[0];
    if (first === undefined || first.version !== 1) throw new Error("version 1 migration missing");
    try {
      migrate(db, [first]);
      expect(columnNames(db, "accounts")).not.toContain("error");
      expect(tableNames(db).has("routines")).toBe(false);
      expect(tableNames(db).has("routine_runs")).toBe(false);
      expect(tableNames(db).has("workers")).toBe(false);
      migrate(db);
      expect(columnNames(db, "accounts")).toEqual(
        expect.arrayContaining(["error", "client_id", "subject", "model_list_builtin"]),
      );
      expect(db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all()).toEqual([
        { version: 1, name: "phase0_phase1" },
        { version: 2, name: "account_error" },
        { version: 3, name: "turn_runtime" },
        { version: 4, name: "connectors" },
        { version: 5, name: "entry_skips" },
        { version: 6, name: "chatgpt_account" },
        { version: 7, name: "plugin_skills" },
        { version: 8, name: "approval_binding" },
        { version: 9, name: "reaction_row" },
        { version: 10, name: "approval_draft" },
        { version: 11, name: "routines" },
        { version: 12, name: "connect_card" },
        { version: 13, name: "team_members" },
        { version: 14, name: "import_sources" },
        { version: 15, name: "workers" },
        { version: 16, name: "import_source_kinds" },
        { version: 17, name: "cache_rows" },
        { version: 18, name: "client_prefs" },
        { version: 19, name: "worker_adapter" },
        { version: 20, name: "queue_order" },
        { version: 21, name: "pins" },
        { version: 22, name: "agents" },
        { version: 23, name: "worker_outbox" },
        { version: 24, name: "device_cursors" },
        { version: 25, name: "hooks" },
        { version: 26, name: "worker_model" },
        { version: 27, name: "skill_loop" },
        { version: 28, name: "wakes" },
        { version: 29, name: "skill_loop_on" },
        { version: 30, name: "plugin_cwd" },
        { version: 31, name: "worker_outbox_rows" },
        { version: 32, name: "full_access" },
        { version: 33, name: "notes" },
        { version: 34, name: "run_card" },
        { version: 35, name: "agent_identity" },
        { version: 36, name: "documents" },
        { version: 37, name: "document_conversation" },
        { version: 38, name: "task_models" },
        { version: 39, name: "approval_created" },
        { version: 40, name: "connection_account" },
        { version: 41, name: "run_answer" },
        { version: 42, name: "run_progress" },
        { version: 43, name: "turn_answer" },
        { version: 44, name: "device_worker_screens" },
        { version: 45, name: "turn_resume" },
        { version: 46, name: "env_settings" },
        { version: 47, name: "device_version" },
        { version: 48, name: "worker_account" },
        { version: 49, name: "soul" },
        { version: 50, name: "handoff" },
        { version: 51, name: "guidelines_origin" },
        { version: 52, name: "handoff_countdown" },
        { version: 53, name: "cursor_is_grok" },
        { version: 54, name: "device_update_target" },
        { version: 55, name: "device_machine_id" },
        { version: 56, name: "quick_conversation" },
        { version: 57, name: "device_requests" },
        { version: 58, name: "turn_team" },
        { version: 59, name: "web_search" },
        { version: 60, name: "team_seat" },
        { version: 61, name: "hot_path_indexes" },
        { version: 62, name: "turn_usage" },
        { version: 63, name: "account_identity" },
        { version: 64, name: "connector_icon" },
        { version: 65, name: "agent_connected_default" },
        { version: 66, name: "voice_two_choices" },
        { version: 67, name: "catch_ups" },
        { version: 68, name: "quiet_check_ins_and_routine_failures" },
        { version: 69, name: "model_usage" },
        { version: 70, name: "routine_precheck_and_skipped_calls" },
        { version: 71, name: "bot_approval_minutes" },
        { version: 72, name: "summary_chunks" },
        { version: 73, name: "vault_notes_and_fts" },
        { version: 74, name: "vault_runs" },
        { version: 75, name: "vault_ingest" },
        { version: 76, name: "vault_job_version" },
        { version: 77, name: "model_usage_vault_tidy" },
        { version: 78, name: "vault_vectors" },
        { version: 79, name: "push_tokens" },
        { version: 80, name: "account_auth" },
        { version: 81, name: "team_post_usage" },
        { version: 82, name: "team_plan_steps" },
        { version: 83, name: "bot_designer_storage" },
        { version: 84, name: "soul_changes_designer_source" },
        { version: 85, name: "model_usage_designer" },
        { version: 86, name: "two_step_connector_approvals" },
        { version: 87, name: "client_prefs_hidden" },
        { version: 88, name: "reply_suggestions" },
        { version: 89, name: "model_usage_reply_style" },
        { version: 90, name: "reply_suggestion_learning" },
        { version: 91, name: "conversation_reply_suggest" },
        { version: 92, name: "settings_defaults" },
        { version: 93, name: "turn_input_message" },
        { version: 94, name: "worker_stream_turns" },
        { version: 95, name: "team_route_log" },
        { version: 96, name: "team_member_seats" },
        { version: 97, name: "approval_edit" },
        { version: 98, name: "worker_defaults" },
        { version: 99, name: "worker_tokens" },
        { version: 100, name: "command_workers" },
        { version: 101, name: "todos" },
        { version: 102, name: "worker_transcript_path" },
        { version: 103, name: "memory_records" },
        { version: 104, name: "memory_external_sources" },
        { version: 105, name: "memory_export_targets" },
        { version: 106, name: "memory_consolidation" },
        { version: 107, name: "memory_management_ui" },
        { version: 108, name: "model_apply_keys" },
        { version: 109, name: "elicitations" },
        { version: 110, name: "handoff_seconds_default" },
        { version: 111, name: "requested_work" },
        { version: 112, name: "worker_pstack" },
        { version: 113, name: "eval_jobs" },
        { version: 114, name: "dsh_worker_usage" },
      ]);
      expect(tableNames(db).has("entry_skips")).toBe(true);
      expect(columnNames(db, "turns")).toEqual(expect.arrayContaining(["partial_text", "prompt", "routine_id"]));
    } finally {
      db.close();
    }
  });

  it("adds the icon columns to a database that already has a custom connector, with no icon", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 63),
      );
      db.prepare(
        "INSERT INTO connectors (id, title, plugin_id, transport, url, auth) VALUES ('wiki', 'Team wiki', NULL, 'http', 'https://wiki.example.com/mcp', 'none')",
      ).run();
      migrate(db);
      expect(db.prepare("SELECT id, icon, icon_checked_at FROM connectors").all()).toEqual([
        { id: "wiki", icon: null, icon_checked_at: null },
      ]);
    } finally {
      db.close();
    }
  });

  it("moves each turn's usage to model_usage with its kind, bot, and conversation, then drops turn_usage", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 68),
      );
      db.prepare(
        `INSERT INTO bots (id, name, appearance, fallback_chain, allowlist, created_at)
         VALUES ('bot-1', 'Test Bot', '{}', '[]', '[]', '2026-03-01T00:00:00.000Z')`,
      ).run();
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-1', 'bot-1', 'main', '2026-03-01T00:00:00.000Z')").run();
      const conversation = "conv-1";
      const turn = db.prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES (?, ?, ?, 'done', '2026-03-01T00:00:00.000Z')");
      turn.run("turn-chat", conversation, "user");
      turn.run("turn-routine", conversation, "routine");
      turn.run("turn-wake", conversation, "wake");
      const usage = db.prepare(
        `INSERT INTO turn_usage (turn_id, seq, account_id, model, wire, input, cache_read, cache_write, output, created_at)
         VALUES (?, ?, 'acct-1', 'model-a', 'messages', ?, ?, NULL, 5, ?)`,
      );
      usage.run("turn-chat", 2, 200, 150, "2026-03-01T00:00:02.000Z");
      usage.run("turn-chat", 1, 100, null, "2026-03-01T00:00:01.000Z");
      usage.run("turn-routine", 1, 300, 0, "2026-03-01T00:00:03.000Z");
      usage.run("turn-wake", 1, 400, 10, "2026-03-01T00:00:04.000Z");
      migrate(db);
      expect(tableNames(db).has("turn_usage")).toBe(false);
      expect(
        db.prepare("SELECT kind, turn_id, bot_id, conversation_id, account_id, input, cache_read, cache_write, output, cost_usd, created_at FROM model_usage ORDER BY id").all(),
      ).toEqual([
        { kind: "chat", turn_id: "turn-chat", bot_id: "bot-1", conversation_id: conversation, account_id: "acct-1", input: 100, cache_read: null, cache_write: null, output: 5, cost_usd: null, created_at: "2026-03-01T00:00:01.000Z" },
        { kind: "chat", turn_id: "turn-chat", bot_id: "bot-1", conversation_id: conversation, account_id: "acct-1", input: 200, cache_read: 150, cache_write: null, output: 5, cost_usd: null, created_at: "2026-03-01T00:00:02.000Z" },
        { kind: "routine", turn_id: "turn-routine", bot_id: "bot-1", conversation_id: conversation, account_id: "acct-1", input: 300, cache_read: 0, cache_write: null, output: 5, cost_usd: null, created_at: "2026-03-01T00:00:03.000Z" },
        { kind: "check-in", turn_id: "turn-wake", bot_id: "bot-1", conversation_id: conversation, account_id: "acct-1", input: 400, cache_read: 10, cache_write: null, output: 5, cost_usd: null, created_at: "2026-03-01T00:00:04.000Z" },
      ]);
    } finally {
      db.close();
    }
  });

  it("keeps every usage row and index and accepts vault tidy calls (migration 77)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 76),
      );
      const insert = db.prepare(
        `INSERT INTO model_usage (kind, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, created_at)
         VALUES (?, 'acct-1', 'model-a', 'messages', 100, 40, NULL, 5, 0.25, '2026-03-01T00:00:01.000Z')`,
      );
      insert.run("soul");
      expect(() => insert.run("vault-tidy")).toThrow();
      migrate(db);
      insert.run("vault-tidy");
      expect(db.prepare("SELECT id, kind, input, cache_read, output, cost_usd FROM model_usage ORDER BY id").all()).toEqual([
        { id: 1, kind: "soul", input: 100, cache_read: 40, output: 5, cost_usd: 0.25 },
        { id: 2, kind: "vault-tidy", input: 100, cache_read: 40, output: 5, cost_usd: 0.25 },
      ]);
      const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'model_usage' AND sql IS NOT NULL ORDER BY name").all();
      expect(indexes.map((row) => row["name"])).toEqual([
        "model_usage_created",
        "model_usage_spend",
        "model_usage_team_post",
        "model_usage_turn",
      ]);
    } finally {
      db.close();
    }
  });

  it("adds team_post_id to turns and model_usage (migration 81)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 80),
      );
      db.prepare(
        `INSERT INTO bots (id, name, appearance, fallback_chain, allowlist, created_at)
         VALUES ('bot-1', 'Test Bot', '{}', '[]', '[]', '2026-03-01T00:00:00.000Z')`,
      ).run();
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-1', 'bot-1', 'main', '2026-03-01T00:00:00.000Z')",
      ).run();
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('turn-1', 'conv-1', 'user', 'done', '2026-03-01T00:00:00.000Z')",
      ).run();
      db.prepare(
        `INSERT INTO model_usage (kind, turn_id, account_id, model, wire, input, output, created_at)
         VALUES ('chat', 'turn-1', 'acct-1', 'model-a', 'messages', 10, 1, '2026-03-01T00:00:00.000Z')`,
      ).run();
      migrate(db);
      expect(db.prepare("SELECT team_post_id FROM turns").all()).toEqual([{ team_post_id: null }]);
      expect(db.prepare("SELECT team_post_id FROM model_usage").all()).toEqual([{ team_post_id: null }]);
      db.prepare("UPDATE turns SET team_post_id = 'post-1' WHERE id = 'turn-1'").run();
      expect(db.prepare("SELECT team_post_id FROM turns").all()).toEqual([{ team_post_id: "post-1" }]);
      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'model_usage' AND sql IS NOT NULL ORDER BY name")
        .all();
      expect(indexes.map((row) => row["name"])).toEqual([
        "model_usage_created",
        "model_usage_spend",
        "model_usage_team_post",
        "model_usage_turn",
      ]);
    } finally {
      db.close();
    }
  });

  it("adds plan_step and needs_input to turns (migration 82)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 81),
      );
      db.prepare(
        `INSERT INTO bots (id, name, appearance, fallback_chain, allowlist, created_at)
         VALUES ('bot-1', 'Test Bot', '{}', '[]', '[]', '2026-03-01T00:00:00.000Z')`,
      ).run();
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-1', 'bot-1', 'main', '2026-03-01T00:00:00.000Z')",
      ).run();
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('turn-1', 'conv-1', 'user', 'done', '2026-03-01T00:00:00.000Z')",
      ).run();
      migrate(db);
      expect(db.prepare("SELECT plan_step, needs_input FROM turns").all()).toEqual([{ plan_step: null, needs_input: 0 }]);
      db.prepare("UPDATE turns SET plan_step = 's0', needs_input = 1 WHERE id = 'turn-1'").run();
      expect(db.prepare("SELECT plan_step, needs_input FROM turns").all()).toEqual([{ plan_step: "s0", needs_input: 1 }]);
      expect(() => db.prepare("UPDATE turns SET needs_input = 2 WHERE id = 'turn-1'").run()).toThrow(/CHECK/);
      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'turns' AND sql IS NOT NULL ORDER BY name")
        .all();
      expect(indexes.map((row) => row["name"])).toEqual(
        expect.arrayContaining(["turns_plan_step", "turns_team_post"]),
      );
    } finally {
      db.close();
    }
  });

  it("adds a seat for every team member that lacks one (migration 96)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 95),
      );
      const at = "2026-03-01T00:00:00.000Z";
      db.prepare(
        `INSERT INTO bots (id, name, appearance, fallback_chain, allowlist, created_at)
         VALUES ('lead', 'Lead', '{}', '[]', '[]', ?), ('scout', 'Scout', '{}', '[]', '[]', ?)`,
      ).run(at, at);
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('team-1', 'lead', 'team', 'Launch', ?)",
      ).run(at);
      db.prepare(
        "INSERT INTO team_members (conversation_id, bot_id, role) VALUES ('team-1', 'lead', 'leader'), ('team-1', 'scout', 'member')",
      ).run();
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, team_id, created_at) VALUES ('seat-lead', 'lead', 'seat', 'team-1', ?)",
      ).run(at);
      migrate(db);
      const seats = db
        .prepare("SELECT id, bot_id, team_id, kind FROM conversations WHERE kind = 'seat' ORDER BY bot_id")
        .all() as { id: string; bot_id: string; team_id: string; kind: string }[];
      expect(seats.map((seat) => [seat.bot_id, seat.team_id, seat.kind])).toEqual([
        ["lead", "team-1", "seat"],
        ["scout", "team-1", "seat"],
      ]);
      expect(seats[0]?.id).toBe("seat-lead");
      expect(seats[1]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      db.close();
    }
  });

  it("gives the job the vault notes it wrote before job_version existed (migration 76)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 75),
      );
      const insert = db.prepare("INSERT INTO vault_notes (path, version, updated, owner_job, tidied_version) VALUES (?, ?, '2026-03-01T00:00:00.000Z', ?, ?)");
      insert.run("Home.md", "v-home", 0, "v-home");
      insert.run("Review/Stale tasks.md", "v-stale", 1, "v-stale");
      insert.run("Projects/Launch.md", "v-launch", 0, "v-launch");
      migrate(db);
      expect(db.prepare("SELECT path, job_version FROM vault_notes ORDER BY path").all()).toEqual([
        { path: "Home.md", job_version: "v-home" },
        { path: "Projects/Launch.md", job_version: null },
        { path: "Review/Stale tasks.md", job_version: "v-stale" },
      ]);
    } finally {
      db.close();
    }
  });

  it("keeps the usage kinds of the table and of the protocol the same", () => {
    expect([...MODEL_USAGE_KINDS]).toEqual([...USAGE_KINDS]);
  });

  it("moves the GPU server address to the external voice address and drops the Soniox settings with a notice", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 65),
      );
      const insert = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
      insert.run("voice.gpuServer", JSON.stringify("http://gpu-box:8000"));
      insert.run("voice.api", JSON.stringify({ enabled: true, last4: "0042" }));
      migrate(db);
      expect(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'voice.%' ORDER BY key").all()).toEqual([
        { key: "voice.external", value: JSON.stringify("http://gpu-box:8000") },
        { key: "voice.notice", value: JSON.stringify("soniox_removed") },
      ]);
    } finally {
      db.close();
    }
  });

  it("leaves voice settings alone when nothing older was saved", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'voice.%'").all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("adds entry_skips to a database that already has connectors", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 4),
      );
      expect(tableNames(db).has("entry_skips")).toBe(false);
      migrate(db);
      expect(tableNames(db).has("entry_skips")).toBe(true);
      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 5").get()).toEqual({ name: "entry_skips" });
      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 6").get()).toEqual({ name: "chatgpt_account" });
    } finally {
      db.close();
    }
  });

  it("keeps model rows and entry skips when the accounts table gains the chatgpt kind", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    const throughConnectors = MIGRATIONS.filter((migration) => migration.version <= 4);
    const throughSkips = MIGRATIONS.filter((migration) => migration.version <= 5);
    try {
      migrate(db, throughConnectors);
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES ('work', 'openai', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
      ).run();
      db.prepare(
        `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
         VALUES ('work', 'gpt-test', 'GPT', '[]', NULL, '2026-01-02T03:04:05.000Z')`,
      ).run();
      migrate(db, throughSkips);
      db.prepare(
        `INSERT INTO entry_skips (account_id, model_id, skip_until, error)
         VALUES ('work', 'gpt-test', '2026-01-02T03:14:05.000Z', 'limit')`,
      ).run();
      migrate(db);
      expect(foreignKeys(db)).toBe(1);
      const account = db.prepare("SELECT kind, client_id, subject, model_list_builtin FROM accounts WHERE id = 'work'").get();
      expect(account).toEqual({ kind: "api-key", client_id: null, subject: null, model_list_builtin: 0 });
      expect(db.prepare("SELECT model_id FROM models WHERE account_id = 'work'").get()).toEqual({ model_id: "gpt-test" });
      expect(db.prepare("SELECT model_id, error FROM entry_skips WHERE account_id = 'work'").get()).toEqual({
        model_id: "gpt-test",
        error: "limit",
      });
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error,
          client_id, subject, model_list_builtin
        ) VALUES ('plan', 'openai', 'chatgpt', 'Plan', NULL, 'unknown', NULL, 'stale', NULL, NULL, 'oaiapp_test', 'subject-1', 0)`,
      ).run();
      expect(() => {
        db.prepare(
          `INSERT INTO accounts (
            id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
          ) VALUES ('nope', 'openai', 'subscription', 'Nope', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
        ).run();
      }).toThrow();
    } finally {
      db.close();
    }
  });

  it("keeps chatgpt columns when version 5 was already the account rebuild", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    const chatGpt = MIGRATIONS.find((migration) => migration.version === 6 && migration.name === "chatgpt_account");
    if (chatGpt === undefined) throw new Error("chatgpt migration missing");
    const legacy: readonly Migration[] = [
      ...MIGRATIONS.filter((migration) => migration.version <= 4),
      { version: 5, name: "chatgpt_account", sql: chatGpt.sql, foreignKeys: "off" },
    ];
    try {
      migrate(db, legacy);
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error,
          client_id, subject, model_list_builtin
        ) VALUES ('plan', 'openai', 'chatgpt', 'Plan', NULL, 'unknown', NULL, 'stale', NULL, NULL, 'oaiapp_kept', 'subject-kept', 1)`,
      ).run();
      db.prepare(
        `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
         VALUES ('plan', 'gpt-test', 'GPT', '[]', NULL, '2026-01-02T03:04:05.000Z')`,
      ).run();
      migrate(db);
      expect(
        db.prepare("SELECT kind, client_id, subject, model_list_builtin FROM accounts WHERE id = 'plan'").get(),
      ).toEqual({ kind: "chatgpt", client_id: "oaiapp_kept", subject: "subject-kept", model_list_builtin: 1 });
      expect(tableNames(db).has("entry_skips")).toBe(true);
      expect(tableNames(db).has("routines")).toBe(true);
      expect(tableNames(db).has("routine_runs")).toBe(true);
      expect(tableNames(db).has("workers")).toBe(true);
      expect(db.prepare("SELECT model_id FROM models WHERE account_id = 'plan'").get()).toEqual({ model_id: "gpt-test" });
      expect(db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all()).toEqual([
        { version: 1, name: "phase0_phase1" },
        { version: 2, name: "account_error" },
        { version: 3, name: "turn_runtime" },
        { version: 4, name: "connectors" },
        { version: 5, name: "entry_skips" },
        { version: 6, name: "chatgpt_account" },
        { version: 7, name: "plugin_skills" },
        { version: 8, name: "approval_binding" },
        { version: 9, name: "reaction_row" },
        { version: 10, name: "approval_draft" },
        { version: 11, name: "routines" },
        { version: 12, name: "connect_card" },
        { version: 13, name: "team_members" },
        { version: 14, name: "import_sources" },
        { version: 15, name: "workers" },
        { version: 16, name: "import_source_kinds" },
        { version: 17, name: "cache_rows" },
        { version: 18, name: "client_prefs" },
        { version: 19, name: "worker_adapter" },
        { version: 20, name: "queue_order" },
        { version: 21, name: "pins" },
        { version: 22, name: "agents" },
        { version: 23, name: "worker_outbox" },
        { version: 24, name: "device_cursors" },
        { version: 25, name: "hooks" },
        { version: 26, name: "worker_model" },
        { version: 27, name: "skill_loop" },
        { version: 28, name: "wakes" },
        { version: 29, name: "skill_loop_on" },
        { version: 30, name: "plugin_cwd" },
        { version: 31, name: "worker_outbox_rows" },
        { version: 32, name: "full_access" },
        { version: 33, name: "notes" },
        { version: 34, name: "run_card" },
        { version: 35, name: "agent_identity" },
        { version: 36, name: "documents" },
        { version: 37, name: "document_conversation" },
        { version: 38, name: "task_models" },
        { version: 39, name: "approval_created" },
        { version: 40, name: "connection_account" },
        { version: 41, name: "run_answer" },
        { version: 42, name: "run_progress" },
        { version: 43, name: "turn_answer" },
        { version: 44, name: "device_worker_screens" },
        { version: 45, name: "turn_resume" },
        { version: 46, name: "env_settings" },
        { version: 47, name: "device_version" },
        { version: 48, name: "worker_account" },
        { version: 49, name: "soul" },
        { version: 50, name: "handoff" },
        { version: 51, name: "guidelines_origin" },
        { version: 52, name: "handoff_countdown" },
        { version: 53, name: "cursor_is_grok" },
        { version: 54, name: "device_update_target" },
        { version: 55, name: "device_machine_id" },
        { version: 56, name: "quick_conversation" },
        { version: 57, name: "device_requests" },
        { version: 58, name: "turn_team" },
        { version: 59, name: "web_search" },
        { version: 60, name: "team_seat" },
        { version: 61, name: "hot_path_indexes" },
        { version: 62, name: "turn_usage" },
        { version: 63, name: "account_identity" },
        { version: 64, name: "connector_icon" },
        { version: 65, name: "agent_connected_default" },
        { version: 66, name: "voice_two_choices" },
        { version: 67, name: "catch_ups" },
        { version: 68, name: "quiet_check_ins_and_routine_failures" },
        { version: 69, name: "model_usage" },
        { version: 70, name: "routine_precheck_and_skipped_calls" },
        { version: 71, name: "bot_approval_minutes" },
        { version: 72, name: "summary_chunks" },
        { version: 73, name: "vault_notes_and_fts" },
        { version: 74, name: "vault_runs" },
        { version: 75, name: "vault_ingest" },
        { version: 76, name: "vault_job_version" },
        { version: 77, name: "model_usage_vault_tidy" },
        { version: 78, name: "vault_vectors" },
        { version: 79, name: "push_tokens" },
        { version: 80, name: "account_auth" },
        { version: 81, name: "team_post_usage" },
        { version: 82, name: "team_plan_steps" },
        { version: 83, name: "bot_designer_storage" },
        { version: 84, name: "soul_changes_designer_source" },
        { version: 85, name: "model_usage_designer" },
        { version: 86, name: "two_step_connector_approvals" },
        { version: 87, name: "client_prefs_hidden" },
        { version: 88, name: "reply_suggestions" },
        { version: 89, name: "model_usage_reply_style" },
        { version: 90, name: "reply_suggestion_learning" },
        { version: 91, name: "conversation_reply_suggest" },
        { version: 92, name: "settings_defaults" },
        { version: 93, name: "turn_input_message" },
        { version: 94, name: "worker_stream_turns" },
        { version: 95, name: "team_route_log" },
        { version: 96, name: "team_member_seats" },
        { version: 97, name: "approval_edit" },
        { version: 98, name: "worker_defaults" },
        { version: 99, name: "worker_tokens" },
        { version: 100, name: "command_workers" },
        { version: 101, name: "todos" },
        { version: 102, name: "worker_transcript_path" },
        { version: 103, name: "memory_records" },
        { version: 104, name: "memory_external_sources" },
        { version: 105, name: "memory_export_targets" },
        { version: 106, name: "memory_consolidation" },
        { version: 107, name: "memory_management_ui" },
        { version: 108, name: "model_apply_keys" },
        { version: 109, name: "elicitations" },
        { version: 110, name: "handoff_seconds_default" },
        { version: 111, name: "requested_work" },
        { version: 112, name: "worker_pstack" },
        { version: 113, name: "eval_jobs" },
        { version: 114, name: "dsh_worker_usage" },
      ]);
      db.prepare(
        `INSERT INTO entry_skips (account_id, model_id, skip_until, error)
         VALUES ('plan', 'gpt-test', '2026-01-02T03:14:05.000Z', 'limit')`,
      ).run();
      const recorded = db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all();
      migrate(db);
      expect(db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all()).toEqual(recorded);
      expect(db.prepare("SELECT client_id FROM accounts WHERE id = 'plan'").get()).toEqual({ client_id: "oaiapp_kept" });
      expect(db.prepare("SELECT error FROM entry_skips WHERE account_id = 'plan'").get()).toEqual({ error: "limit" });
    } finally {
      db.close();
    }
  });

  it("creates entry_skips after the version 6 rebuild already ran", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    const chatGpt = MIGRATIONS.find((migration) => migration.version === 6 && migration.name === "chatgpt_account");
    if (chatGpt === undefined) throw new Error("chatgpt migration missing");
    const legacy: readonly Migration[] = [
      ...MIGRATIONS.filter((migration) => migration.version <= 4),
      { version: 5, name: "chatgpt_account", sql: chatGpt.sql, foreignKeys: "off" },
    ];
    try {
      migrate(db, legacy);
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error,
          client_id, subject, model_list_builtin
        ) VALUES ('plan', 'openai', 'chatgpt', 'Plan', NULL, 'unknown', NULL, 'stale', NULL, NULL, 'oaiapp_kept', 'subject-kept', 1)`,
      ).run();
      db.exec("PRAGMA foreign_keys = OFF");
      db.exec(chatGpt.sql);
      db.exec("PRAGMA foreign_keys = ON");
      db.prepare(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (6, 'chatgpt_account', '2026-01-02T03:04:05.000Z')",
      ).run();
      expect(db.prepare("SELECT client_id FROM accounts WHERE id = 'plan'").get()).toEqual({ client_id: null });
      expect(tableNames(db).has("entry_skips")).toBe(false);
      migrate(db);
      expect(tableNames(db).has("entry_skips")).toBe(true);
      expect(db.prepare("SELECT client_id FROM accounts WHERE id = 'plan'").get()).toEqual({ client_id: null });
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version IN (5, 6) ORDER BY version").all()).toEqual([
        { version: 5, name: "entry_skips" },
        { version: 6, name: "chatgpt_account" },
      ]);
      db.prepare(
        `INSERT INTO entry_skips (account_id, model_id, skip_until, error)
         VALUES ('plan', 'gpt-test', '2026-01-02T03:14:05.000Z', 'limit')`,
      ).run();
      const recorded = db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all();
      migrate(db);
      expect(db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all()).toEqual(recorded);
    } finally {
      db.close();
    }
  });

  it("rolls back a migration that fails and applies the fixed one later", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    const first: Migration = {
      version: 1,
      name: "ok",
      sql: "CREATE TABLE sample (id INTEGER PRIMARY KEY);",
    };
    const broken: Migration = {
      version: 2,
      name: "broken",
      sql: "CREATE TABLE nope (id INTEGER PRIMARY KEY); THIS IS NOT SQL;",
    };
    const fixed: Migration = {
      version: 2,
      name: "fixed",
      sql: "CREATE TABLE kept (id INTEGER PRIMARY KEY);",
    };
    try {
      migrate(db, [first]);
      expect(() => {
        migrate(db, [first, broken]);
      }).toThrow();
      expect(tableNames(db).has("nope")).toBe(false);
      expect(tableNames(db).has("sample")).toBe(true);
      const versions = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all();
      expect(versions).toEqual([{ version: 1 }]);

      migrate(db, [first, fixed]);
      expect(tableNames(db).has("kept")).toBe(true);
      expect(db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all()).toEqual([
        { version: 1, name: "ok" },
        { version: 2, name: "fixed" },
      ]);
    } finally {
      db.close();
    }
  });

  it("keeps full-text search aligned with message text", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(db);
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run(
        "bot-1",
        "Ada",
        "2026-01-01T00:00:00.000Z",
      );
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'main', ?)",
      ).run("conv-1", "bot-1", "2026-01-01T00:00:00.000Z");
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'team', ?)",
      ).run("conv-2", "bot-1", "2026-01-01T00:00:00.000Z");
      const insert = db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, ?, 'user', ?, ?)",
      );
      insert.run("m1", "conv-1", 1, "the harbour light", "2026-01-01T00:00:01.000Z");
      insert.run("m2", "conv-2", 1, "the harbour wall", "2026-01-01T00:00:02.000Z");

      const search = db.prepare(`
        SELECT m.id AS id
        FROM messages_fts
        JOIN messages AS m ON m.rowid = messages_fts.rowid
        WHERE messages_fts MATCH ? AND m.conversation_id = ?
        ORDER BY m.seq
      `);
      expect(search.all("harbour", "conv-1")).toEqual([{ id: "m1" }]);
      expect(search.all("cafe", "conv-1")).toEqual([]);

      db.prepare("UPDATE messages SET text = ? WHERE id = ?").run("the café meadow", "m1");
      expect(search.all("harbour", "conv-1")).toEqual([]);
      expect(search.all("cafe", "conv-1")).toEqual([{ id: "m1" }]);

      db.prepare("DELETE FROM messages WHERE id = ?").run("m1");
      expect(search.all("cafe", "conv-1")).toEqual([]);
      expect(search.all("harbour", "conv-2")).toEqual([{ id: "m2" }]);
    } finally {
      db.close();
    }
  });

  it("rewrites a group conversation to team and keeps the message that points at it", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 12),
      );
      expect(tableNames(db).has("team_members")).toBe(false);
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run(
        "lead",
        "Lead",
        "2026-01-01T00:00:00.000Z",
      );
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'group', ?)").run(
        "conv-g",
        "lead",
        "2026-01-01T00:00:00.000Z",
      );
      db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, ?, 'user', ?, ?)",
      ).run("msg-1", "conv-g", 1, "hello", "2026-01-01T00:00:01.000Z");
      migrate(db);
      expect(foreignKeys(db)).toBe(1);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("SELECT kind FROM conversations WHERE id = 'conv-g'").get()).toEqual({ kind: "team" });
      expect(() => {
        db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'group', ?)").run(
          "conv-bad",
          "lead",
          "2026-01-01T00:00:00.000Z",
        );
      }).toThrow();
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'team', ?)").run(
        "conv-t",
        "lead",
        "2026-01-01T00:00:00.000Z",
      );
      expect(tableNames(db).has("team_members")).toBe(true);
      expect(db.prepare("SELECT conversation_id, text FROM messages WHERE id = 'msg-1'").get()).toEqual({
        conversation_id: "conv-g",
        text: "hello",
      });
      db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, ?, 'user', ?, ?)",
      ).run("msg-2", "conv-g", 2, "still here", "2026-01-01T00:00:02.000Z");
      expect(() => {
        db.prepare(
          "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, ?, 'user', ?, ?)",
        ).run("msg-3", "missing", 1, "nope", "2026-01-01T00:00:03.000Z");
      }).toThrow();
    } finally {
      db.close();
    }
  });

  it("moves team-tagged turns out of a member's main into its seat and leaves older rows", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 59),
      );
      const at = "2026-01-01T00:00:00.000Z";
      for (const bot of ["lead", "ada"]) db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run(bot, bot, at);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-ada', 'ada', 'main', ?)").run(at);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-team', 'lead', 'team', ?)").run(at);
      db.prepare("UPDATE conversations SET context_summary = 'old summary', summarized_through_seq = 4 WHERE id = 'conv-ada'").run();
      const tag = JSON.stringify({ conversation: "conv-team", post: "post-1" });
      const turn = db.prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at, team) VALUES (?, ?, 'user', 'done', ?, ?)");
      turn.run("turn-own", "conv-ada", at, null);
      turn.run("turn-team", "conv-ada", at, tag);
      const message = db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, turn_id, created_at) VALUES (?, 'conv-ada', ?, ?, ?, ?, ?)",
      );
      message.run("msg-own", 1, "user", "hi", "turn-own", at);
      message.run("msg-own-answer", 2, "assistant", "hello", "turn-own", at);
      message.run("msg-team", 3, "user", "@ada check", "turn-team", at);
      message.run("msg-team-answer", 4, "assistant", "checked", "turn-team", at);
      message.run("msg-later", 5, "user", "back to us", null, at);
      migrate(db);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      const seat = db.prepare("SELECT id, bot_id, team_id FROM conversations WHERE kind = 'seat'").all();
      expect(seat).toHaveLength(1);
      expect(seat[0]).toMatchObject({ bot_id: "ada", team_id: "conv-team" });
      const seatId = String(seat[0]?.["id"]);
      const rows = (conversation: string) =>
        db.prepare("SELECT id, seq FROM messages WHERE conversation_id = ? ORDER BY seq").all(conversation).map((row) => row["id"]);
      expect(rows("conv-ada")).toEqual(["msg-own", "msg-own-answer", "msg-later"]);
      expect(rows(seatId)).toEqual(["msg-team", "msg-team-answer"]);
      expect(db.prepare("SELECT conversation_id FROM turns WHERE id = 'turn-team'").get()).toEqual({ conversation_id: seatId });
      expect(db.prepare("SELECT conversation_id FROM turns WHERE id = 'turn-own'").get()).toEqual({ conversation_id: "conv-ada" });
      expect(db.prepare("SELECT context_summary, summarized_through_seq FROM conversations WHERE id = 'conv-ada'").get()).toEqual({
        context_summary: null,
        summarized_through_seq: null,
      });
      expect(() => {
        db.prepare("INSERT INTO conversations (id, bot_id, kind, team_id, created_at) VALUES ('seat-2', 'ada', 'seat', 'conv-team', ?)").run(at);
      }).toThrow();
      expect(() => {
        db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('seat-3', 'lead', 'seat', ?)").run(at);
      }).toThrow();
    } finally {
      db.close();
    }
  });

  it("enforces the phase 0 and 1 constraints", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(db);
      const accountColumns = columnNames(db, "accounts");
      for (const name of accountColumns) {
        expect(name).not.toMatch(/secret|token|password|api_key/i);
      }

      db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run(
        "bot-1",
        "Ada",
        "2026-01-01T00:00:00.000Z",
      );
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'main', ?)",
      ).run("conv-main", "bot-1", "2026-01-01T00:00:00.000Z");
      expect(() =>
        db
          .prepare(
            "INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'main', ?)",
          )
          .run("conv-main-2", "bot-1", "2026-01-01T00:00:00.000Z"),
      ).toThrow();
      expect(() =>
        db
          .prepare(
            "INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'nope', ?)",
          )
          .run("conv-x", "bot-1", "2026-01-01T00:00:00.000Z"),
      ).toThrow();
      expect(() =>
        db
          .prepare(
            "INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'main', ?)",
          )
          .run("conv-missing-bot", "missing", "2026-01-01T00:00:00.000Z"),
      ).toThrow();

      db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, 1, 'user', 'hi', ?)",
      ).run("m1", "conv-main", "2026-01-01T00:00:01.000Z");
      expect(() =>
        db
          .prepare(
            "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, 2, 'nope', 'hi', ?)",
          )
          .run("m2", "conv-main", "2026-01-01T00:00:02.000Z"),
      ).toThrow();

      db.prepare(
        "INSERT INTO devices (id, name, kind, paired_at) VALUES (?, ?, 'primary', ?)",
      ).run("dev-1", "home", "2026-01-01T00:00:00.000Z");
      expect(() =>
        db
          .prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES (?, ?, 'primary', ?)")
          .run("dev-2", "other", "2026-01-01T00:00:00.000Z"),
      ).toThrow();
      db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(
        "2026-01-02T00:00:00.000Z",
        "dev-1",
      );
      db.prepare(
        "INSERT INTO devices (id, name, kind, paired_at) VALUES (?, ?, 'primary', ?)",
      ).run("dev-2", "other", "2026-01-02T00:00:00.000Z");
    } finally {
      db.close();
    }
  });

  it("hides an event until its transaction commits, and drops it on rollback", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    const reader = openDatabase(filename);
    try {
      migrate(db);
      expect(() =>
        withTransaction(db, () => {
          appendEvent(db, {
            type: "turn",
            ref: "turn-1",
            createdAt: "2026-01-01T00:00:00.000Z",
          });
          expect(eventsAfter(reader, 0)).toEqual([]);
          throw new Error("cancel");
        }),
      ).toThrow("cancel");
      expect(eventsAfter(db, 0)).toEqual([]);
      expect(eventsAfter(reader, 0)).toEqual([]);

      const stored = withTransaction(db, () =>
        appendEvent(db, {
          type: "message",
          ref: "message-1",
          createdAt: "2026-01-01T00:00:01.000Z",
        }),
      );
      expect(eventsAfter(reader, 0)).toEqual([stored]);
    } finally {
      reader.close();
      db.close();
    }
  });

  it("does not reuse a deleted event seq", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(db);
      const first = appendEvent(db, {
        type: "message",
        ref: "m1",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      db.prepare("DELETE FROM events WHERE seq = ?").run(first.seq);
      const second = appendEvent(db, {
        type: "message",
        ref: "m2",
        createdAt: "2026-01-01T00:00:01.000Z",
      });
      expect(second.seq).toBeGreaterThan(first.seq);
      expect(eventsAfter(db, 0).map((event) => event.ref)).toEqual(["m2"]);
    } finally {
      db.close();
    }
  });

  it("stores an http or stdio connector and refuses a mismatched row", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      db.prepare(
        `INSERT INTO connectors (id, title, transport, url, auth)
         VALUES ('notes', 'Notes', 'http', 'https://example.com/mcp', 'key')`,
      ).run();
      db.prepare(
        `INSERT INTO connectors (id, title, transport, command, args, auth)
         VALUES ('local-notes', 'Local notes', 'stdio', 'notes-mcp', '[]', 'local')`,
      ).run();
      expect(() => {
        db.prepare(
          `INSERT INTO connectors (id, title, transport, url, command, auth)
           VALUES ('bad-http', 'Bad', 'http', 'https://example.com/mcp', 'notes-mcp', 'none')`,
        ).run();
      }).toThrow(/CHECK/);
      expect(() => {
        db.prepare(
          `INSERT INTO connectors (id, title, transport, url, auth)
           VALUES ('Notes', 'Notes', 'http', 'https://example.com/mcp', 'none')`,
        ).run();
      }).toThrow(/CHECK/);
      db.prepare(
        `INSERT INTO connections (id, connector_id, label, state, created_at)
         VALUES ('notes-work', 'notes', 'work', 'needs_auth', '2026-01-02T03:04:05.000Z')`,
      ).run();
      db.prepare(
        `INSERT INTO connections (id, connector_id, label, state, created_at)
         VALUES ('notes-older', 'notes', 'older', 'needs_auth', '2026-01-02T03:04:04.000Z')`,
      ).run();
      db.prepare("UPDATE connectors SET default_connection_id = 'notes-work' WHERE id = 'notes'").run();
      expect(() => {
        db.prepare("UPDATE connectors SET default_connection_id = 'missing' WHERE id = 'notes'").run();
      }).toThrow(/FOREIGN KEY/);
      expect(() => {
        db.prepare("UPDATE connectors SET default_connection_id = 'notes-work' WHERE id = 'local-notes'").run();
      }).toThrow(/FOREIGN KEY/);
      expect(() => {
        db.prepare("DELETE FROM connections WHERE id = 'notes-work'").run();
      }).toThrow(/FOREIGN KEY/);
      db.prepare("UPDATE connectors SET default_connection_id = 'notes-older' WHERE id = 'notes'").run();
      db.prepare("DELETE FROM connections WHERE id = 'notes-work'").run();
      expect(() => {
        db.prepare(
          `INSERT INTO connections (id, connector_id, label, state, created_at)
           VALUES ('notes-other', 'notes', 'Work', 'loading', '2026-01-02T03:04:06.000Z')`,
        ).run();
      }).toThrow(/CHECK/);
      db.prepare("DELETE FROM connectors WHERE id = 'notes'").run();
      expect(db.prepare("SELECT id FROM connections WHERE connector_id = 'notes'").all()).toEqual([]);
      expect(tableNames(db).has("mcp_servers")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("fails a second writer at once when the busy timeout is zero", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    const blocked = openDatabase(filename, { timeoutMs: 0 });
    try {
      migrate(db);
      db.exec("BEGIN IMMEDIATE");
      appendEvent(db, { type: "hold", ref: "1", createdAt: "2026-01-01T00:00:00.000Z" });
      expect(() =>
        appendEvent(blocked, { type: "other", ref: "2", createdAt: "2026-01-01T00:00:01.000Z" }),
      ).toThrow();
      db.exec("ROLLBACK");
      expect(eventsAfter(blocked, 0)).toEqual([]);
    } finally {
      blocked.close();
      db.close();
    }
  });

  it("migrates a version 9 database and accepts a connect card", () => {
    const filename = tempDatabaseFile();
    const db = openDatabase(filename);
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 9),
      );
      expect(MIGRATIONS[0]?.sql.includes("'connect'")).toBe(false);
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run(
        "bot-1",
        "Bot",
        "2026-01-01T00:00:00.000Z",
      );
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'main', ?)").run(
        "conv-1",
        "bot-1",
        "2026-01-01T00:00:00.000Z",
      );
      db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, 1, 'user', ?, ?)",
      ).run("m1", "conv-1", "keep this harbour", "2026-01-01T00:00:01.000Z");
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES (?, ?, 'user', 'done', ?)",
      ).run("turn-1", "conv-1", "2026-01-01T00:00:01.000Z");
      expect(() => {
        db.prepare(
          "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES ('m-early', 'conv-1', 2, 'connect', 'x', '2026-01-01T00:00:02.000Z')",
        ).run();
      }).toThrow(/CHECK/);
      migrate(db);
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 12").get()).toEqual({
        version: 12,
        name: "connect_card",
      });
      expect(db.prepare("SELECT text FROM messages WHERE id = 'm1'").get()).toEqual({ text: "keep this harbour" });
      db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, 2, 'connect', ?, ?)",
      ).run("m-connect", "conv-1", "Sign in to Mail", "2026-01-01T00:00:02.000Z");
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at, prompt) VALUES (?, ?, 'connect', 'done', ?, ?)",
      ).run("turn-connect", "conv-1", "2026-01-01T00:00:03.000Z", "mail/work is connected. Continue.");
      const search = db.prepare(`
        SELECT m.id AS id
        FROM messages_fts
        JOIN messages AS m ON m.rowid = messages_fts.rowid
        WHERE messages_fts MATCH ? AND m.conversation_id = ?
        ORDER BY m.seq
      `);
      expect(search.all("harbour", "conv-1")).toEqual([{ id: "m1" }]);
      expect(search.all("Mail", "conv-1")).toEqual([{ id: "m-connect" }]);
      expect(db.prepare("SELECT trigger, prompt FROM turns WHERE id = 'turn-1'").get()).toEqual({
        trigger: "user",
        prompt: null,
      });
    } finally {
      db.close();
    }
  });

  it("rebuilds turns for the wake trigger and keeps every row, column, and index (migration 28)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 27),
      );
      expect(MIGRATIONS.find((migration) => migration.version === 12)?.sql.includes("'wake'")).toBe(false);
      const columnsBefore = columnNames(db, "turns");
      const at = "2026-01-01T00:00:00.000Z";
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Bot', ?)").run(at);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-1', 'bot-1', 'main', ?)").run(at);
      db.prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, queued, queue_order, prompt)
         VALUES ('turn-1', 'conv-1', 'connect', 'done', ?, 0, 7, 'go on')`,
      ).run(at);
      db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, turn_id, created_at) VALUES ('m1', 'conv-1', 1, 'assistant', 'hi', 'turn-1', ?)",
      ).run(at);
      expect(() => {
        db.prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('t-early', 'conv-1', 'wake', 'done', ?)").run(at);
      }).toThrow(/CHECK/);
      migrate(db);
      expect(columnNames(db, "turns")).toEqual([
        ...columnsBefore,
        "answer",
        "progress",
        "interrupt_reason",
        "team",
        "team_post_id",
        "plan_step",
        "needs_input",
        "input_message_id",
      ]);
      expect(db.prepare("SELECT trigger, queue_order, prompt FROM turns WHERE id = 'turn-1'").get()).toEqual({
        trigger: "connect",
        queue_order: 7,
        prompt: "go on",
      });
      db.prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('t-wake', 'conv-1', 'wake', 'done', ?)").run(at);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'turns_conversation'").get()).toEqual({
        name: "turns_conversation",
      });
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(() => {
        db.prepare("INSERT INTO messages (id, conversation_id, seq, kind, text, turn_id, created_at) VALUES ('m2', 'conv-1', 2, 'assistant', 'x', 'no-turn', ?)").run(at);
      }).toThrow(/FOREIGN KEY/);
      expect(tableNames(db).has("wakes")).toBe(true);
      expect(columnNames(db, "bots")).toEqual(expect.arrayContaining(["check_in_minutes", "check_in_next_at"]));
      expect(() => {
        db.prepare("UPDATE bots SET check_in_minutes = 10 WHERE id = 'bot-1'").run();
      }).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });

  it("rebuilds turns for the resume trigger and the interrupt reason, keeping every row (migration 45)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 44),
      );
      const columnsBefore = columnNames(db, "turns");
      const at = "2026-01-01T00:00:00.000Z";
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Bot', ?)").run(at);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-1', 'bot-1', 'main', ?)").run(at);
      db.prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, queued, queue_order, prompt, answer)
         VALUES ('turn-1', 'conv-1', 'wake', 'interrupted', ?, 0, 3, 'go on', 'done')`,
      ).run(at);
      db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, text, turn_id, created_at) VALUES ('m1', 'conv-1', 1, 'assistant', 'hi', 'turn-1', ?)",
      ).run(at);
      migrate(db);
      expect(columnNames(db, "turns")).toEqual([
        ...columnsBefore,
        "interrupt_reason",
        "team",
        "team_post_id",
        "plan_step",
        "needs_input",
        "input_message_id",
      ]);
      expect(db.prepare("SELECT trigger, queue_order, prompt, answer, interrupt_reason FROM turns WHERE id = 'turn-1'").get()).toEqual({
        trigger: "wake",
        queue_order: 3,
        prompt: "go on",
        answer: "done",
        interrupt_reason: null,
      });
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at, interrupt_reason) VALUES ('t-resume', 'conv-1', 'resume', 'interrupted', ?, 'restart')",
      ).run(at);
      expect(() => {
        db.prepare(
          "INSERT INTO turns (id, conversation_id, trigger, status, started_at, interrupt_reason) VALUES ('t-bad', 'conv-1', 'user', 'interrupted', ?, 'crash')",
        ).run(at);
      }).toThrow(/CHECK/);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'turns_conversation'").get()).toEqual({
        name: "turns_conversation",
      });
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("relabels Worker transcript turns as worker-stream and keeps owner Worker turns (migration 94)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 91),
      );
      const at = "2026-01-01T00:00:00.000Z";
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Bot', ?)").run(at);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-main', 'bot-1', 'main', ?)").run(at);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-worker', 'bot-1', 'worker', ?)").run(at);
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('owner-wake', 'conv-main', 'worker', 'done', ?)",
      ).run(at);
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('draft-done', 'conv-worker', 'worker', 'done', ?)",
      ).run(at);
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('draft-running', 'conv-worker', 'worker', 'running', ?)",
      ).run(at);
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('user-turn', 'conv-main', 'user', 'done', ?)",
      ).run(at);
      migrate(db);
      expect(
        db.prepare("SELECT id, trigger FROM turns ORDER BY id").all(),
      ).toEqual([
        { id: "draft-done", trigger: "worker-stream" },
        { id: "draft-running", trigger: "worker-stream" },
        { id: "owner-wake", trigger: "worker" },
        { id: "user-turn", trigger: "user" },
      ]);
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('draft-new', 'conv-worker', 'worker-stream', 'done', ?)",
      ).run(at);
      expect(() => {
        db.prepare(
          "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('bad', 'conv-worker', 'worker-transcript', 'done', ?)",
        ).run(at);
      }).toThrow(/CHECK/);
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'turns' AND name LIKE 'turns_%' ORDER BY name")
          .all()
          .map((row) => row.name),
      ).toEqual([
        "turns_conversation",
        "turns_plan_step",
        "turns_restart",
        "turns_running",
        "turns_team_post",
      ]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("makes a plugin connector folder under the data directory relative to it (migration 30)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 29),
      );
      db.prepare(
        "INSERT INTO plugins (id, version, title, source, manifest_hash, installed_at, skills) VALUES ('notes', '1.0.0', 'Notes', 'folder', ?, '2026-01-01T00:00:00.000Z', '[]')",
      ).run("0".repeat(64));
      const insert = db.prepare(
        "INSERT INTO connectors (id, title, plugin_id, transport, command, args, cwd, auth) VALUES (?, ?, ?, 'stdio', 'node', '[]', ?, 'local')",
      );
      insert.run("root", "Root", "notes", "/home/test/.maru/plugins/notes");
      insert.run("sub", "Sub", "notes", "/home/test/.maru/plugins/notes/server");
      insert.run("outside", "Outside", "notes", "/opt/notes");
      insert.run("prefix", "Prefix", "notes", "/home/test/.maru/plugins/notes-old");
      insert.run("mine", "Mine", null, "/home/test/.maru/plugins/notes");
      migrate(db);
      const cwd = Object.fromEntries(
        db
          .prepare("SELECT id, cwd FROM connectors ORDER BY id")
          .all()
          .map((row) => [String(row.id), row.cwd]),
      );
      expect(cwd).toEqual({
        root: "plugins/notes",
        sub: "plugins/notes/server",
        outside: "/opt/notes",
        prefix: "/home/test/.maru/plugins/notes-old",
        mine: "/home/test/.maru/plugins/notes",
      });
    } finally {
      db.close();
    }
  });

  it("gives an approval from before created_at the time it was asked (migration 39)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 38),
      );
      const at = "2026-01-02T03:04:05.000Z";
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Bot', ?)").run(at);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-1', 'bot-1', 'main', ?)").run(at);
      db.prepare(
        "INSERT INTO approvals (id, bot_id, conversation_id, tool, summary, status, expires_at, decided_by, decided_at) VALUES ('ap-1', 'bot-1', 'conv-1', 'connector_call', 'Send', 'allow-once', '2026-01-02T03:14:05.250Z', 'device-1', ?)",
      ).run(at);
      migrate(db);
      expect(db.prepare("SELECT created_at FROM approvals WHERE id = 'ap-1'").get()).toEqual({
        created_at: "2026-01-02T03:04:05.250Z",
      });
    } finally {
      db.close();
    }
  });

  it("moves Cursor Workers, agents, and sign-in settings to Grok Build (migration 53)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 52),
      );
      const at = "2026-01-02T03:04:05.000Z";
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Bot', ?)").run(at);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-1', 'bot-1', 'main', ?)").run(at);
      const worker = db.prepare(
        "INSERT INTO workers (id, bot_id, conversation_id, kind, engine, prompt, status, title, capabilities, started_at, updated_at) VALUES (?, 'bot-1', 'conv-1', 'local-agent', ?, 'Fix it', 'done', 'Fix', '[]', ?, ?)",
      );
      worker.run("wrk-cursor", "cursor", at, at);
      worker.run("wrk-claude", "claude", at, at);
      db.prepare("INSERT INTO device_workers (worker, tmux, run, engine) VALUES ('wrk-cursor', 'maru:1', 'run-1', 'cursor')").run();
      db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-a', 'test-box', 'primary'), ('dev-b', 'other-box', 'ssh')").run();
      const agent = db.prepare("INSERT INTO agents (device_id, name, version, checked_at) VALUES (?, ?, '1.0.0', ?)");
      agent.run("dev-a", "cursor", at);
      agent.run("dev-b", "cursor", at);
      agent.run("dev-b", "grok", at);
      const setting = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
      setting.run("engine.cursor.auth", JSON.stringify("cursor_login"));
      setting.run("engine.cursor.auth.dev-a", JSON.stringify("cursor_login"));
      setting.run("engine.grok.auth.dev-a", JSON.stringify("cached_token"));
      migrate(db);
      expect(db.prepare("SELECT id, engine FROM workers ORDER BY id").all()).toEqual([
        { id: "wrk-claude", engine: "claude" },
        { id: "wrk-cursor", engine: "grok" },
      ]);
      expect(db.prepare("SELECT engine FROM device_workers").all()).toEqual([{ engine: "grok" }]);
      expect(db.prepare("SELECT device_id, name FROM agents ORDER BY device_id, name").all()).toEqual([
        { device_id: "dev-a", name: "grok" },
        { device_id: "dev-b", name: "grok" },
      ]);
      expect(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'engine.%' ORDER BY key").all()).toEqual([
        { key: "engine.grok.auth", value: '"cursor_login"' },
        { key: "engine.grok.auth.dev-a", value: '"cached_token"' },
      ]);
    } finally {
      db.close();
    }
  });

  it("clears stored permission modes and allowlists (migration 32)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 31),
      );
      const at = "2026-01-02T03:04:05.000Z";
      db.prepare(
        "INSERT INTO bots (id, name, created_at, permission_mode, allowlist) VALUES ('bot-1', 'Bot', ?, 'read-only', ?)",
      ).run(at, JSON.stringify(["npm test", "connector:mail/send"]));
      db.prepare(
        "INSERT INTO conversations (id, bot_id, kind, permission_mode, created_at) VALUES ('conv-1', 'bot-1', 'main', 'workspace', ?)",
      ).run(at);
      db.prepare("INSERT INTO settings (key, value) VALUES ('permission', ?)").run(JSON.stringify("guarded"));
      db.prepare("INSERT INTO settings (key, value) VALUES ('effort', ?)").run(JSON.stringify("high"));
      migrate(db);
      expect(db.prepare("SELECT permission_mode, allowlist FROM bots WHERE id = 'bot-1'").get()).toEqual({
        permission_mode: "full",
        allowlist: "[]",
      });
      expect(db.prepare("SELECT permission_mode FROM conversations WHERE id = 'conv-1'").get()).toEqual({
        permission_mode: null,
      });
      expect(db.prepare("SELECT value FROM settings WHERE key = 'permission'").get()).toEqual({ value: '"full"' });
      expect(db.prepare("SELECT value FROM settings WHERE key = 'effort'").get()).toEqual({ value: '"high"' });
    } finally {
      db.close();
    }
  });

  it("turns a stored skill loop setting on once and adds the notice column (migration 29)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 28),
      );
      const off = { enabled: false, judge: 40, bot: null, enabledAt: null, lastRunAt: "2026-01-01T05:00:00.000Z" };
      db.prepare("INSERT INTO settings (key, value) VALUES ('skill_loop', ?)").run(JSON.stringify(off));
      migrate(db);
      const stored = JSON.parse(String(db.prepare("SELECT value FROM settings WHERE key = 'skill_loop'").get()?.value)) as Record<
        string,
        unknown
      >;
      expect(stored).toMatchObject({ enabled: true, judge: 40, lastRunAt: "2026-01-01T05:00:00.000Z" });
      expect(typeof stored["enabledAt"]).toBe("string");
      expect(columnNames(db, "skill_proposals")).toContain("notice_turn_id");

      db.prepare("UPDATE settings SET value = ? WHERE key = 'skill_loop'").run(JSON.stringify(off));
      migrate(db);
      expect(JSON.parse(String(db.prepare("SELECT value FROM settings WHERE key = 'skill_loop'").get()?.value))).toEqual(off);
    } finally {
      db.close();
    }
  });

  it("connects existing agents on live joined and ssh devices and records primary disconnects (migration 65)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 64),
      );
      const at = "2026-01-02T03:04:05.000Z";
      const addDevice = db.prepare(
        "INSERT INTO devices (id, name, kind, ssh_alias, paired_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      addDevice.run("dev-primary", "Primary", "primary", null, at, null);
      addDevice.run("dev-joined", "Joined", "joined", null, at, null);
      addDevice.run("dev-joined-old", "Old Joined", "joined", null, at, at);
      addDevice.run("dev-ssh", "SSH", "ssh", "test-box", at, null);
      addDevice.run("dev-ssh-old", "Old SSH", "ssh", "old-box", at, at);
      addDevice.run("dev-client", "Client", "client", null, at, null);
      const addAgent = db.prepare(
        "INSERT INTO agents (device_id, name, version, signed_in, connected, checked_at) VALUES (?, ?, '1.0.0', ?, ?, ?)",
      );
      addAgent.run("dev-primary", "claude", 1, 1, at);
      addAgent.run("dev-primary", "codex", 1, 0, at);
      addAgent.run("dev-joined", "claude", 1, 0, at);
      addAgent.run("dev-joined", "codex", 0, 0, at);
      addAgent.run("dev-joined", "grok", null, 1, at);
      addAgent.run("dev-joined-old", "claude", 1, 0, at);
      addAgent.run("dev-ssh", "claude", 1, 0, at);
      addAgent.run("dev-ssh-old", "claude", 1, 0, at);
      addAgent.run("dev-client", "claude", 1, 0, at);

      migrate(db);
      expect(db.prepare("SELECT device_id, name, connected FROM agents ORDER BY device_id, name").all()).toEqual([
        { device_id: "dev-client", name: "claude", connected: 0 },
        { device_id: "dev-joined", name: "claude", connected: 1 },
        { device_id: "dev-joined", name: "codex", connected: 1 },
        { device_id: "dev-joined", name: "grok", connected: 1 },
        { device_id: "dev-joined-old", name: "claude", connected: 0 },
        { device_id: "dev-primary", name: "claude", connected: 1 },
        { device_id: "dev-primary", name: "codex", connected: 0 },
        { device_id: "dev-ssh", name: "claude", connected: 1 },
        { device_id: "dev-ssh-old", name: "claude", connected: 0 },
      ]);
      expect(db.prepare("SELECT device_id, name, disconnected_at FROM agent_disconnects ORDER BY device_id, name").all()).toEqual([
        { device_id: "dev-primary", name: "codex", disconnected_at: at },
      ]);
      migrate(db);
      expect(db.prepare("SELECT device_id, name FROM agent_disconnects ORDER BY device_id, name").all()).toEqual([
        { device_id: "dev-primary", name: "codex" },
      ]);
    } finally {
      db.close();
    }
  });

  it("creates structured memory tables, indexes, and FTS5 table (migration 103)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 102),
      );
      expect(tableNames(db).has("memory_records")).toBe(false);
      expect(tableNames(db).has("memory_records_fts")).toBe(false);
      expect(tableNames(db).has("memory_prefetch_receipts")).toBe(false);

      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 103));
      expect(tableNames(db).has("memory_records")).toBe(true);
      expect(tableNames(db).has("memory_records_fts")).toBe(true);
      expect(tableNames(db).has("memory_prefetch_receipts")).toBe(true);

      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_records'")
        .all()
        .map((row) => row.name);
      expect(indexes).toEqual(
        expect.arrayContaining(["idx_memory_records_scope_status", "idx_memory_records_subject"]),
      );

      expect(columnNames(db, "memory_records")).toEqual([
        "id",
        "scope_kind",
        "scope_ref",
        "bot_id",
        "kind",
        "subject",
        "summary",
        "detail",
        "tags_json",
        "status",
        "retention",
        "admission",
        "source_conversation_id",
        "source_turn_id",
        "superseded_by",
        "retire_reason",
        "pinned",
        "recall_count",
        "last_recalled_at",
        "expires_at",
        "review_due_at",
        "created_at",
        "updated_at",
      ]);

      expect(columnNames(db, "memory_prefetch_receipts")).toEqual([
        "id",
        "turn_id",
        "conversation_id",
        "bot_id",
        "trigger",
        "query_sha256",
        "allowlist_json",
        "project_status",
        "selected_ids_json",
        "rendered_ids_json",
        "exclusions_json",
        "created_at",
      ]);

      const now = "2026-12-25T10:00:00.000Z";
      db.prepare(
        `INSERT INTO memory_records (
          id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
          status, retention, admission, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "mem_0123456789abcdef",
        "project",
        "repo:0123456789abcdef0123456789abcdef",
        "scout",
        "decision",
        "worker-model",
        "Default worker model is deepseek eco.",
        null,
        JSON.stringify(["worker", "model"]),
        "active",
        "durable",
        "auto_safe",
        now,
        now,
      );

      db.prepare(
        "INSERT INTO memory_records_fts (record_id, subject, tags, summary) VALUES (?, ?, ?, ?)",
      ).run("mem_0123456789abcdef", "worker model", "worker model", "default worker model deepseek eco");

      const ftsHits = db
        .prepare("SELECT record_id FROM memory_records_fts WHERE memory_records_fts MATCH 'deepseek'")
        .all();
      expect(ftsHits).toEqual([{ record_id: "mem_0123456789abcdef" }]);

      db.prepare(
        `INSERT INTO memory_prefetch_receipts (
          id, turn_id, conversation_id, bot_id, trigger, query_sha256,
          allowlist_json, project_status, selected_ids_json, rendered_ids_json, exclusions_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "rcp_0123456789abcdef",
        "turn-1",
        "conv-1",
        "scout",
        "user",
        "a".repeat(64),
        JSON.stringify(["global:default", "bot:scout"]),
        "resolved",
        JSON.stringify(["mem_0123456789abcdef"]),
        JSON.stringify(["mem_0123456789abcdef"]),
        JSON.stringify({ scope_mismatch: 0, expired: 0, superseded: 0, retired: 0, pending_review: 0 }),
        now,
      );

      expect(() =>
        db
          .prepare(
            `INSERT INTO memory_records (
              id, scope_kind, scope_ref, kind, summary, status, retention, admission, created_at, updated_at
            ) VALUES ('mem_bad', 'invalid', 'default', 'fact', 'x', 'active', 'durable', 'auto_safe', ?, ?)`,
          )
          .run(now, now),
      ).toThrow();

      expect(() =>
        db
          .prepare(
            `INSERT INTO memory_records (
              id, scope_kind, scope_ref, kind, summary, status, retention, admission, created_at, updated_at
            ) VALUES ('mem_empty', 'bot', 'scout', 'fact', '', 'active', 'durable', 'auto_safe', ?, ?)`,
          )
          .run(now, now),
      ).toThrow();

      expect(() =>
        db
          .prepare(
            `INSERT INTO memory_prefetch_receipts (
              id, turn_id, conversation_id, bot_id, trigger, query_sha256,
              allowlist_json, project_status, selected_ids_json, rendered_ids_json, exclusions_json, created_at
            ) VALUES ('rcp_bad', 't', 'c', 'b', 'user', 'h', '[]', 'unknown', '[]', '[]', '{}', ?)`,
          )
          .run(now),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("creates external memory tables, indexes, and FTS5 and adds receipt external columns (migration 104)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 103));
      expect(tableNames(db).has("memory_external_sources")).toBe(false);
      expect(tableNames(db).has("memory_external_documents")).toBe(false);
      expect(columnNames(db, "memory_prefetch_receipts")).not.toContain("external_selected_ids_json");

      migrate(db);
      expect(tableNames(db).has("memory_external_sources")).toBe(true);
      expect(tableNames(db).has("memory_external_documents")).toBe(true);
      expect(tableNames(db).has("memory_external_fts")).toBe(true);
      expect(columnNames(db, "memory_prefetch_receipts")).toEqual(
        expect.arrayContaining(["external_selected_ids_json", "external_rendered_ids_json"]),
      );
      const sourceIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_external_sources'")
        .all()
        .map((row) => row.name);
      expect(sourceIndexes).toContain("idx_memory_external_sources_device_root");
      const documentIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_external_documents'")
        .all()
        .map((row) => row.name);
      expect(documentIndexes).toContain("idx_memory_external_documents_source_path");

      const at = "2026-12-29T10:00:00.000Z";
      db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-1', 'test-box', 'joined')").run();
      db.prepare(
        `INSERT INTO memory_external_sources (
          id, kind, label, device_id, root_path, include_json, exclude_json, status, created_at, updated_at
        ) VALUES (?, 'aside', 'aside', 'dev-1', '/home/test/Aside', '["USER.md"]', '[]', 'idle', ?, ?)`,
      ).run("src_0123456789abcdef", at, at);
      expect(() =>
        db.prepare(
          `INSERT INTO memory_external_sources (
            id, kind, label, device_id, root_path, include_json, exclude_json, status, created_at, updated_at
          ) VALUES (?, 'aside', 'other', 'dev-1', '/home/test/Aside', '[]', '[]', 'idle', ?, ?)`,
        ).run("src_fedcba9876543210", at, at),
      ).toThrow();
      db.prepare(
        `INSERT INTO memory_external_documents (
          id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
        ) VALUES (?, ?, 'user/notes.md', 0, 'Notes', 'Staging host is heron-box.', 'h1', 'h2', ?, 26, ?)`,
      ).run("xmd_0123456789abcdef", "src_0123456789abcdef", at, at);
      db.prepare(
        "INSERT INTO memory_external_fts (chunk_id, heading, content) VALUES ('xmd_0123456789abcdef', 'Notes', 'Staging host is heron-box.')",
      ).run();
      expect(
        db.prepare("SELECT chunk_id FROM memory_external_fts WHERE memory_external_fts MATCH 'heron'").all(),
      ).toEqual([{ chunk_id: "xmd_0123456789abcdef" }]);

      const now = "2026-12-29T11:00:00.000Z";
      db.prepare(
        `INSERT INTO memory_prefetch_receipts (
          id, turn_id, conversation_id, bot_id, trigger, query_sha256,
          allowlist_json, project_status, selected_ids_json, rendered_ids_json, exclusions_json, created_at
        ) VALUES ('rcp_0123456789abcdef', 't', 'c', 'b', 'user', 'h', '[]', 'outside_repo', '[]', '[]', '{}', ?)`,
      ).run(now);
      expect(
        db
          .prepare("SELECT external_selected_ids_json, external_rendered_ids_json FROM memory_prefetch_receipts WHERE id = 'rcp_0123456789abcdef'")
          .get(),
      ).toEqual({ external_selected_ids_json: "[]", external_rendered_ids_json: "[]" });
    } finally {
      db.close();
    }
  });

  it("extends external source kinds and enabled, adds run triggers, and creates extraction runs (migration 107)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 106));
      expect(columnNames(db, "memory_external_sources")).not.toContain("enabled");
      expect(columnNames(db, "memory_consolidation_runs")).not.toContain("trigger");
      expect(tableNames(db).has("memory_extraction_runs")).toBe(false);
      const at = "2026-12-29T10:00:00.000Z";
      db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-1', 'test-box', 'joined')").run();
      db.prepare(
        `INSERT INTO memory_external_sources (
          id, kind, label, device_id, root_path, include_json, exclude_json, status,
          file_count, chunk_count, blocked_secret_count, created_at, updated_at
        ) VALUES (?, 'aside', 'aside', 'dev-1', '/home/test/Aside', '[]', '[]', 'idle', 1, 1, 0, ?, ?)`,
      ).run("src_0123456789abcdef", at, at);
      db.prepare(
        `INSERT INTO memory_external_documents (
          id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
        ) VALUES (?, ?, 'user/notes.md', 0, 'Notes', 'Staging host is heron-box.', 'h1', 'h2', ?, 26, ?)`,
      ).run("xmd_0123456789abcdef", "src_0123456789abcdef", at, at);
      db.prepare(
        `INSERT INTO memory_consolidation_runs (
          id, local_date, status, started_at, finished_at, window_start, window_end,
          source_conversation_ids_json, reviewed_record_ids_json, input_tokens, output_tokens,
          error, log_path, undone_at, created_at
        ) VALUES ('mcr_0123456789abcdef', '2026-12-29', 'completed', ?, ?, NULL, NULL, '[]', '[]', 0, 0, NULL, NULL, NULL, ?)`,
      ).run(at, at, at);

      migrate(db);
      expect(columnNames(db, "memory_external_sources")).toContain("enabled");
      expect(columnNames(db, "memory_consolidation_runs")).toContain("trigger");
      expect(tableNames(db).has("memory_extraction_runs")).toBe(true);
      expect(
        db
          .prepare("SELECT enabled, file_count, chunk_count FROM memory_external_sources WHERE id = 'src_0123456789abcdef'")
          .get(),
      ).toEqual({ enabled: 1, file_count: 1, chunk_count: 1 });
      expect(
        db.prepare("SELECT source_id FROM memory_external_documents WHERE id = 'xmd_0123456789abcdef'").get(),
      ).toEqual({ source_id: "src_0123456789abcdef" });
      expect(
        db.prepare("SELECT trigger FROM memory_consolidation_runs WHERE id = 'mcr_0123456789abcdef'").get(),
      ).toEqual({ trigger: "schedule" });
      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_external_sources'")
        .all()
        .map((row) => row.name);
      expect(indexes).toContain("idx_memory_external_sources_device_root");
      const extractionIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'memory_extraction_runs'")
        .all()
        .map((row) => row.name);
      expect(extractionIndexes).toContain("idx_memory_extraction_runs_started");
      for (const kind of ["aside", "obsidian", "folder", "file"]) {
        expect(() =>
          db
            .prepare(
              `INSERT INTO memory_external_sources (
                id, kind, label, device_id, root_path, include_json, exclude_json, enabled, status,
                file_count, chunk_count, blocked_secret_count, created_at, updated_at
              ) VALUES (?, ?, ?, 'dev-1', ?, '[]', '[]', 1, 'idle', 0, 0, 0, ?, ?)`,
            )
            .run(`src_${kind.padEnd(16, "0")}`, kind, kind, `/home/test/${kind}`, at, at),
        ).not.toThrow();
      }
      expect(() => db.prepare("UPDATE memory_external_sources SET kind = 'other' WHERE id = 'src_0123456789abcdef'").run()).toThrow();
      expect(() => db.prepare("UPDATE memory_external_sources SET enabled = 2 WHERE id = 'src_0123456789abcdef'").run()).toThrow();
      expect(() => db.prepare("UPDATE memory_consolidation_runs SET trigger = 'other' WHERE id = 'mcr_0123456789abcdef'").run()).toThrow();
    } finally {
      db.close();
    }
  });

  it("creates model_apply_keys for idempotent model.apply results (migration 108)", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db, MIGRATIONS.filter((migration) => migration.version <= 107));
      expect(tableNames(db).has("model_apply_keys")).toBe(false);
      migrate(db);
      expect(tableNames(db).has("model_apply_keys")).toBe(true);
      expect(columnNames(db, "model_apply_keys")).toEqual(["key", "result_json", "created_at"]);
      const at = "2026-12-29T10:00:00.000Z";
      const resultJson = '{"scope":"overrides","conversations":[],"changed":0}';
      db.prepare("INSERT INTO model_apply_keys (key, result_json, created_at) VALUES ('k-1', ?, ?)").run(resultJson, at);
      expect(
        db.prepare("SELECT key, result_json, created_at FROM model_apply_keys WHERE key = 'k-1'").get(),
      ).toEqual({ key: "k-1", result_json: resultJson, created_at: at });
      expect(() =>
        db.prepare("INSERT INTO model_apply_keys (key, result_json, created_at) VALUES ('k-2', 'not json', ?)").run(at),
      ).toThrow();
      expect(() =>
        db.prepare("INSERT INTO model_apply_keys (key, result_json, created_at) VALUES ('k-1', ?, ?)").run(resultJson, at),
      ).toThrow();
    } finally {
      db.close();
    }
  });
});
