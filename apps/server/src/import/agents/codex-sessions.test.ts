import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ImportStage, Worker } from "@chaeyn/classify-protocol";
import { listStoredMessages } from "../../conversations/messages.js";
import { migrate, openDatabase } from "../../db/database.js";
import { int, text, textOrNull, type Row } from "../../db/rows.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { readWorker } from "../../workers/workers.js";
import { agentSource } from "./registry.js";
import { runAgentImport, type RunAgentImportInput } from "./run.js";

const NOW = "2026-01-02T03:04:05.000Z";
const USER_AT = "2026-01-02T03:04:06.000Z";
const CALL_AT = "2026-01-02T03:04:09.000Z";
const ASSIST_AT = "2026-01-02T03:04:20.000Z";
const OUTPUT_AT = "2026-01-02T03:04:30.000Z";
const NEW_AT = "2026-01-02T03:04:40.000Z";
const DESKTOP_START = "2026-01-03T04:05:06.000Z";
const DESKTOP_AT = "2026-01-03T04:05:20.000Z";

const CLI_ID = "00000000-0000-4000-8000-000000000002";
const DESKTOP_ID = "00000000-0000-4000-8000-000000000003";
const WORKER_ID = "00000000-0000-4000-8000-000000000004";
const BARE_ID = "00000000-0000-4000-8000-000000000099";
const CLIP_ID = "00000000-0000-4000-8000-000000000010";
const PLAIN_ID = "00000000-0000-4000-8000-000000000011";
const OWNED_ID = "00000000-0000-4000-8000-000000000012";
const DUP_ID = "00000000-0000-4000-8000-000000000014";

const CLI_PATH = `sessions/2026/01/02/rollout-2026-01-02T03-04-05-${CLI_ID}.jsonl`;
const DESKTOP_PATH = `archived_sessions/rollout-2026-01-03T04-05-06-${DESKTOP_ID}.jsonl`;
const BARE_PATH = `sessions/2026/01/01/rollout-2026-01-01T00-00-00-${BARE_ID}.jsonl`;
const WORKER_PATH = `sessions/2026/01/04/rollout-2026-01-04T00-00-00-${WORKER_ID}.jsonl`;

const HIDDEN = [
  "fixture-token-value",
  "fixture-auth-value",
  "fixture-config-value",
  "fixture-link-secret",
  "fixture-db-value",
  "developer-only note",
  "Thinking about the build",
  "environment_context",
  "987654",
  "this-line-is-not-json",
  "this-index-line-is-not-json",
  "This old file must not import",
  "leave this session out",
  "Should stay out",
  "Old name",
  "Stale name",
];

afterEach(() => {
  removeTempHomes();
});

describe("readCodex", () => {
  it("imports a CLI rollout and a desktop rollout, then appends only new rows", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "codex");
    writeCodexRoot(root, dataDir);
    const cliFile = join(root, ...CLI_PATH.split("/"));
    const before = readFileSync(cliFile);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    seedBot(db);

    try {
      const dryStages: ImportStage[] = [];
      const dry = await runAgentImport(runInput(db, dataDir, root, true, dryStages));
      expect(dry.report).toBe(sessionReport(4));
      expect(dry.folder).toBe("import/codex-2026-01-02");
      expect(dryStages).toContain("reading");
      expect(dryStages).not.toContain("writing");
      expect(existsSync(join(dataDir, "import"))).toBe(false);
      expect(sourceIds(db, "worker")).toEqual([]);
      expect(auditTargets(db)).toEqual([]);
      expectAbsent(dataDir, HIDDEN);

      const real = await runAgentImport(runInput(db, dataDir, root, false, []));
      expect(real.report).toBe(dry.report);
      expect(real.folder).toBe(dry.folder);
      expect(readFileSync(join(dataDir, real.folder, "report.md"), "utf8")).toBe(dry.report);
      expect(lstatSync(join(dataDir, real.folder, "report.md")).mode & 0o777).toBe(0o600);
      expect(existsSync(join(dataDir, real.folder, "staging"))).toBe(false);
      expect(readFileSync(cliFile)).toEqual(before);
      expect(real.report).not.toContain("Fix the failing build");
      expect(real.report).not.toContain("fixture-token-value");
      expectAbsent(dataDir, HIDDEN);

      const cli = importedWorker(db, CLI_ID);
      const desktop = importedWorker(db, DESKTOP_ID);
      expect(cli).toMatchObject({
        bot: "bot-test",
        conversation: "conv-main",
        turn: null,
        kind: "local-agent",
        engine: "codex",
        prompt: "Fix the failing build",
        status: "done",
        title: "Fix the build",
        stopRequested: false,
        seen: true,
        device: "dev-1",
        folder: "/home/test/demo",
        capabilities: ["transcript"],
        links: null,
        startedAt: NOW,
        updatedAt: ASSIST_AT,
      });
      expect(desktop).toMatchObject({
        bot: "bot-test",
        conversation: "conv-main",
        kind: "local-agent",
        engine: "codex",
        prompt: "[redacted]",
        status: "done",
        title: "Desktop notes",
        seen: true,
        device: "dev-1",
        folder: "/home/test/app",
        capabilities: ["transcript"],
        links: null,
        startedAt: DESKTOP_START,
        updatedAt: DESKTOP_AT,
      });
      expect(sourceIds(db, "worker")).toEqual([`codex:${CLI_ID}`, `codex:${DESKTOP_ID}`]);
      expect(sourceIds(db, "conversation")).toEqual([`codex:${CLI_ID}`, `codex:${DESKTOP_ID}`]);
      expect(sourceIds(db, "message")).toEqual([
        `codex:${CLI_ID}:7:0`,
        `codex:${CLI_ID}:8:0`,
        `codex:${CLI_ID}:9:0`,
        `codex:${DESKTOP_ID}:7:0`,
        `codex:${DESKTOP_ID}:9:0`,
      ]);
      expect(sourceIds(db, "worker").join(" ")).not.toContain(WORKER_ID);
      expect(sourceIds(db, "worker").join(" ")).not.toContain(BARE_ID);

      const cliTranscript = requireText(cli.transcript, "transcript");
      const desktopTranscript = requireText(desktop.transcript, "transcript");
      const cliMessages = listStoredMessages(db, cliTranscript);
      const desktopMessages = listStoredMessages(db, desktopTranscript);
      expect(cliMessages.map((item) => item.message)).toMatchObject([
        { kind: "user", text: "Fix the failing build", createdAt: USER_AT },
        {
          kind: "step",
          tool: "exec_command",
          status: "running",
          summary: '{"cmd":"npm test"}',
          narration: null,
          createdAt: CALL_AT,
        },
        { kind: "assistant", text: "Looking at the test.", createdAt: ASSIST_AT },
      ]);
      expect(desktopMessages.map((item) => item.message)).toMatchObject([
        { kind: "user", text: "[redacted]", createdAt: DESKTOP_START },
        { kind: "assistant", text: "Renamed it.", createdAt: DESKTOP_AT },
      ]);
      expect(messageSource(db, cliMessages[0]?.message.id ?? "")).toBe(`codex:${CLI_ID}:7:0`);
      expect(messageSource(db, cliMessages[1]?.message.id ?? "")).toBe(`codex:${CLI_ID}:8:0`);
      expect(messageSource(db, cliMessages[2]?.message.id ?? "")).toBe(`codex:${CLI_ID}:9:0`);
      expect(conversationOf(db, cliTranscript)).toEqual({
        kind: "worker",
        title: "Fix the build",
        unread: 0,
        readThrough: 3,
      });
      expect(conversationOf(db, desktopTranscript)).toEqual({
        kind: "worker",
        title: "Desktop notes",
        unread: 0,
        readThrough: 2,
      });
      expect(conversationOf(db, "conv-main")).toMatchObject({ kind: "main", unread: 0, readThrough: 0 });
      expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = 'conv-main'")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE raw IS NOT NULL")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM turns")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM events WHERE type = 'worker-notice'")).toBe(0);
      const audit = auditTargets(db);
      expect(audit).toEqual(["codex dev-1 sessions=2/4 messages=4/4 steps=1/1 memory files=0/0 skills=0/0"]);
      expect(audit[0]).not.toContain(home);

      const events = eventCount(db);
      const messageIds = cliMessages.map((item) => item.message.id);
      const again = await runAgentImport(runInput(db, dataDir, root, false, []));
      expect(again.report).toBe(real.report);
      expect(importedWorker(db, CLI_ID).updatedAt).toBe(ASSIST_AT);
      expect(listStoredMessages(db, cliTranscript).map((item) => item.message.id)).toEqual(messageIds);
      expect(eventCount(db)).toBe(events);
      expect(auditTargets(db)).toHaveLength(2);

      appendFileSync(
        cliFile,
        document([functionOutput(OUTPUT_AT), codexMessage("assistant", "The build passes now.", NEW_AT)]),
      );
      const appended = readFileSync(cliFile);
      const grown = await runAgentImport(runInput(db, dataDir, root, false, []));
      expect(grown.report).toBe(sessionReport(5));
      expect(readFileSync(cliFile)).toEqual(appended);
      const settled = importedWorker(db, CLI_ID);
      expect(settled.id).toBe(cli.id);
      expect(settled.startedAt).toBe(NOW);
      expect(settled.updatedAt).toBe(NEW_AT);
      expect(settled.title).toBe("Fix the build");
      expect(importedWorker(db, DESKTOP_ID).updatedAt).toBe(DESKTOP_AT);
      const grownMessages = listStoredMessages(db, cliTranscript);
      expect(grownMessages.map((item) => item.message.id).slice(0, 3)).toEqual(messageIds);
      expect(grownMessages.map((item) => item.message)).toMatchObject([
        { kind: "user", text: "Fix the failing build", createdAt: USER_AT },
        {
          kind: "step",
          tool: "exec_command",
          status: "done",
          summary: '{"cmd":"npm test"}',
          narration: null,
          createdAt: CALL_AT,
        },
        { kind: "assistant", text: "Looking at the test.", createdAt: ASSIST_AT },
        { kind: "assistant", text: "The build passes now.", createdAt: NEW_AT },
      ]);
      expect(messageSource(db, grownMessages[3]?.message.id ?? "")).toBe(`codex:${CLI_ID}:11:0`);
      expect(sourceIds(db, "message")).toHaveLength(6);
      expect(sourceIds(db, "worker")).toHaveLength(2);
      expect(conversationOf(db, cliTranscript).readThrough).toBe(4);
      expect(conversationOf(db, cliTranscript).unread).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = 'conv-main'")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM events WHERE type = 'worker-notice'")).toBe(0);
      expectAbsent(dataDir, HIDDEN);
    } finally {
      db.close();
    }
  });

  it("clips a missing title, skips a stored Maru run, and skips a duplicate session", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "codex");
    writeFallbackRoot(root);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    seedBot(db);
    seedOwnedRun(db);

    try {
      const result = await runAgentImport(runInput(db, dataDir, root, false, []));
      expect(result.report).toBe(fallbackReport());
      const plainUser = `Alpha request\n${"b".repeat(140)}`;
      const plainTitle = `Alpha request ${"b".repeat(140)}`.slice(0, 120);
      expect(plainTitle).toHaveLength(120);
      expect(importedWorker(db, CLIP_ID)).toMatchObject({
        title: "x".repeat(120),
        prompt: "Short prompt",
        engine: "codex",
        status: "done",
        seen: true,
        capabilities: ["transcript"],
      });
      const plain = importedWorker(db, PLAIN_ID);
      expect(plain.title).toBe(plainTitle);
      expect(plain.prompt).toBe(plainUser);
      expect(plain.title).not.toContain("environment_context");
      expect(importedWorker(db, DUP_ID)).toMatchObject({ title: "Kept name", prompt: "Keep this thread" });
      expect(sourceIds(db, "worker")).toEqual([`codex:${CLIP_ID}`, `codex:${PLAIN_ID}`, `codex:${DUP_ID}`]);
      expect(count(db, "SELECT COUNT(*) AS n FROM workers")).toBe(4);
      expect(sourceIds(db, "message")).toHaveLength(3);
      expectAbsent(dataDir, [
        "x".repeat(130),
        "This duplicate must not import",
        "Owned title",
        "environment_context",
        "run-9/result.md",
      ]);
    } finally {
      db.close();
    }
  });
});

function sessionReport(messages: number): string {
  return [
    "| Kind | Source | Imported |",
    "| --- | --- | --- |",
    "| sessions | 4 | 2 |",
    `| messages | ${String(messages)} | ${String(messages)} |`,
    "| steps | 1 | 1 |",
    "| memory files | 0 | 0 |",
    "| skills | 0 | 0 |",
    "",
    "Skipped:",
    `- session ${WORKER_ID}: a Classify Worker`,
    `- session ${BARE_PATH}: unsupported format`,
    `- transcript ${DESKTOP_PATH}:8: did not parse`,
    "- transcript session_index.jsonl:2: did not parse",
    "",
  ].join("\n");
}

function fallbackReport(): string {
  return [
    "| Kind | Source | Imported |",
    "| --- | --- | --- |",
    "| sessions | 5 | 3 |",
    "| messages | 3 | 3 |",
    "| steps | 0 | 0 |",
    "| memory files | 0 | 0 |",
    "| skills | 0 | 0 |",
    "",
    "Skipped:",
    `- session ${OWNED_ID}: a Classify Worker`,
    `- session ${DUP_ID}: duplicate session`,
    "",
  ].join("\n");
}

function writeCodexRoot(root: string, dataDir: string): void {
  const cliEntries = [
    sessionMeta(CLI_ID, "/home/test/demo", NOW, "codex-tui"),
    environment("/home/test/demo", NOW),
    codexMessage("developer", "developer-only note", NOW),
    reasoning(NOW),
    tokenCount(NOW),
    tokenUsage(NOW),
    codexMessage("user", "Fix the failing build", USER_AT),
    functionCall(CALL_AT),
    codexMessage("assistant", "Looking at the test.", ASSIST_AT),
  ];
  const desktopEntries = [
    sessionMeta(DESKTOP_ID, "/home/test/app", DESKTOP_START, "Codex Desktop"),
    environment("/home/test/app", DESKTOP_START),
    codexMessage("developer", "developer-only note", DESKTOP_START),
    reasoning(DESKTOP_START),
    tokenCount(DESKTOP_START),
    tokenUsage(DESKTOP_START),
    codexMessage("user", "api_key=fixture-token-value", DESKTOP_START),
    "this-line-is-not-json",
    codexMessage("assistant", "Renamed it.", DESKTOP_AT),
  ];
  if (cliEntries.length !== 9 || desktopEntries.length !== 9) throw new Error("fixture line numbers drifted");
  writeRollout(root, CLI_PATH, cliEntries);
  writeRollout(root, DESKTOP_PATH, desktopEntries);
  writeRollout(root, BARE_PATH, [
    { id: BARE_ID, timestamp: "2026-01-01T00:00:00.000Z", cwd: "/home/test/demo" },
    codexMessage("user", "This old file must not import", "2026-01-01T00:00:01.000Z"),
  ]);
  writeRollout(root, WORKER_PATH, [
    sessionMeta(WORKER_ID, "/home/test/demo", "2026-01-04T00:00:00.000Z", "codex-tui"),
    environment("/home/test/demo", "2026-01-04T00:00:01.000Z"),
    codexMessage("user", `${dataDir}/runs/run-1\nleave this session out`, "2026-01-04T00:00:02.000Z"),
  ]);
  writeRollout(root, "session_index.jsonl", [
    threadLine(CLI_ID, "Old name", "2026-01-01T00:00:00.000Z"),
    "this-index-line-is-not-json",
    threadLine(CLI_ID, "Fix the build", NOW),
    threadLine(CLI_ID, "Stale name", "2026-01-01T12:00:00.000Z"),
    threadLine(DESKTOP_ID, "Desktop notes", DESKTOP_START),
    threadLine(WORKER_ID, "Should stay out", "2026-01-04T00:00:00.000Z"),
  ]);
  writeText(root, "auth.json", "fixture-auth-value\n");
  writeText(root, "config.toml", "fixture-config-value\n");
  writeText(root, "state.sqlite", "fixture-db-value\n");
  const linked = join(dirname(root), "linked.jsonl");
  writeFileSync(linked, "fixture-link-secret\n");
  const linkDir = join(root, "sessions", "2026", "01", "05");
  mkdirSync(linkDir, { recursive: true });
  symlinkSync(linked, join(linkDir, `rollout-2026-01-05T00-00-00-${BARE_ID}.jsonl`));
}

function writeFallbackRoot(root: string): void {
  const plainUser = `Alpha request\n${"b".repeat(140)}`;
  writeRollout(root, `sessions/2026/03/01/rollout-2026-03-01T00-00-00-${CLIP_ID}.jsonl`, [
    sessionMeta(CLIP_ID, "/home/test/demo", "2026-03-01T00:00:00.000Z", "codex-tui"),
    codexMessage("user", "Short prompt", "2026-03-01T00:00:01.000Z"),
  ]);
  writeRollout(root, `sessions/2026/03/02/rollout-2026-03-02T00-00-00-${PLAIN_ID}.jsonl`, [
    sessionMeta(PLAIN_ID, "/home/test/demo", "2026-03-02T00:00:00.000Z", "codex-tui"),
    environment("/home/test/demo", "2026-03-02T00:00:01.000Z"),
    codexMessage("user", plainUser, "2026-03-02T00:00:02.000Z"),
  ]);
  writeRollout(root, `sessions/2026/03/03/rollout-2026-03-03T00-00-00-${OWNED_ID}.jsonl`, [
    sessionMeta(OWNED_ID, "/home/test/demo", "2026-03-03T00:00:00.000Z", "codex-tui"),
    environment("/home/test/demo", "2026-03-03T00:00:01.000Z"),
    codexMessage("user", "Read /home/test/demo/runs/run-9/result.md", "2026-03-03T00:00:02.000Z"),
  ]);
  writeRollout(root, `sessions/2026/03/04/rollout-2026-03-04T00-00-00-${DUP_ID}.jsonl`, [
    sessionMeta(DUP_ID, "/home/test/demo", "2026-03-04T00:00:00.000Z", "codex-tui"),
    codexMessage("user", "Keep this thread", "2026-03-04T00:00:01.000Z"),
  ]);
  writeRollout(root, "sessions/2026/03/05/rollout-2026-03-05T00-00-00-00000000-0000-4000-8000-000000000015.jsonl", [
    sessionMeta(DUP_ID, "/home/test/demo", "2026-03-05T00:00:00.000Z", "Codex Desktop"),
    codexMessage("user", "This duplicate must not import", "2026-03-05T00:00:01.000Z"),
  ]);
  writeRollout(root, "session_index.jsonl", [
    threadLine(CLIP_ID, "x".repeat(130), "2026-03-01T00:00:00.000Z"),
    threadLine(DUP_ID, "Kept name", "2026-03-04T00:00:00.000Z"),
    threadLine(OWNED_ID, "Owned title", "2026-03-03T00:00:00.000Z"),
  ]);
}

function writeRollout(root: string, relativePath: string, entries: readonly unknown[]): void {
  writeText(root, relativePath, document(entries));
}

function writeText(root: string, relativePath: string, body: string): void {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, body);
}

function document(entries: readonly unknown[]): string {
  return `${entries.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))).join("\n")}\n`;
}

function sessionMeta(id: string, cwd: string, timestamp: string, originator: string): unknown {
  return {
    timestamp,
    type: "session_meta",
    ordinal: 0,
    payload: { id, timestamp, cwd, originator, cli_version: "0.16.0" },
  };
}

function codexMessage(role: string, body: string, timestamp: string): unknown {
  const block = role === "assistant" ? "output_text" : "input_text";
  return {
    timestamp,
    type: "response_item",
    payload: { type: "message", role, content: [{ type: block, text: body }] },
  };
}

function environment(cwd: string, timestamp: string): unknown {
  return codexMessage("user", `<environment_context>\n<cwd>${cwd}</cwd>\n</environment_context>`, timestamp);
}

function reasoning(timestamp: string): unknown {
  return {
    timestamp,
    type: "response_item",
    payload: { type: "reasoning", summary: [{ type: "summary_text", text: "Thinking about the build" }] },
  };
}

function tokenCount(timestamp: string): unknown {
  return {
    timestamp,
    type: "event_msg",
    payload: { type: "token_count", info: { total_token_usage: { total_tokens: 987654 } } },
  };
}

function tokenUsage(timestamp: string): unknown {
  return { timestamp, type: "token_usage_record", payload: { total_tokens: 987654 } };
}

function functionCall(timestamp: string): unknown {
  return {
    timestamp,
    type: "response_item",
    payload: {
      type: "function_call",
      name: "exec_command",
      arguments: '{"cmd":"npm test"}',
      call_id: "call-1",
    },
  };
}

function functionOutput(timestamp: string): unknown {
  return {
    timestamp,
    type: "response_item",
    payload: { type: "function_call_output", call_id: "call-1", output: "ok" },
  };
}

function threadLine(id: string, name: string, updatedAt: string): unknown {
  return { id, thread_name: name, updated_at: updatedAt };
}

function seedBot(db: DatabaseSync): void {
  db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-test', 'Test Bot', ?)").run(NOW);
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('conv-main', 'bot-test', 'main', ?)").run(NOW);
}

function seedOwnedRun(db: DatabaseSync): void {
  db.prepare(
    "INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('conv-owned', 'bot-test', 'worker', 'Owned', ?)",
  ).run(NOW);
  db.prepare(
    `INSERT INTO workers (
      id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title,
      progress, activity, stop_requested, seen, device_id, folder, placement_reason,
      tmux_target, transcript_conversation_id, capabilities, links, inbox, started_at, updated_at
    ) VALUES (
      'worker-owned', 'bot-test', 'conv-main', NULL, 'local-agent', 'codex', 'prompt', 'done', 'Owned',
      NULL, NULL, 0, 1, 'dev-1', NULL, NULL,
      NULL, 'conv-owned', '["transcript"]', NULL, '[]', ?, ?
    )`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO messages (
      id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at
    ) VALUES ('msg-owned', 'conv-owned', 1, 'user', NULL, 'stored', ?, NULL, ?)`,
  ).run(JSON.stringify({ extra: { run: "run-9" } }), NOW);
}

function runInput(
  db: DatabaseSync,
  dataDir: string,
  root: string,
  dryRun: boolean,
  stages: ImportStage[],
): RunAgentImportInput {
  return {
    db,
    dataDir,
    now: NOW,
    actor: "local",
    source: agentSource("codex"),
    deviceId: "dev-1",
    root,
    exportDir: null,
    dryRun,
    botId: "bot-test",
    emit(stage) {
      stages.push(stage);
    },
  };
}

function importedWorker(db: DatabaseSync, sessionId: string): Worker {
  const worker = readWorker(db, workerRowId(db, `codex:${sessionId}`));
  if (worker === null) throw new Error("missing worker");
  return worker;
}

function workerRowId(db: DatabaseSync, sourceId: string): string {
  return text(one(db, "SELECT row_id FROM import_sources WHERE kind = 'worker' AND source_id = ?", sourceId), "row_id");
}

function messageSource(db: DatabaseSync, rowId: string): string {
  return text(one(db, "SELECT source_id FROM import_sources WHERE kind = 'message' AND row_id = ?", rowId), "source_id");
}

function sourceIds(db: DatabaseSync, kind: string): string[] {
  return db
    .prepare("SELECT source_id FROM import_sources WHERE kind = ? ORDER BY source_id")
    .all(kind)
    .map((row) => text(row, "source_id"));
}

function conversationOf(
  db: DatabaseSync,
  id: string,
): { kind: string; title: string | null; unread: number; readThrough: number } {
  const row = one(db, "SELECT kind, title, unread_count, read_through_seq FROM conversations WHERE id = ?", id);
  return {
    kind: text(row, "kind"),
    title: textOrNull(row, "title"),
    unread: int(row, "unread_count"),
    readThrough: int(row, "read_through_seq"),
  };
}

function auditTargets(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT target FROM audit WHERE action = 'import.run' ORDER BY id")
    .all()
    .map((row) => text(row, "target"));
}

function eventCount(db: DatabaseSync): number {
  return count(db, "SELECT COUNT(*) AS n FROM events");
}

function count(db: DatabaseSync, sql: string): number {
  const row = db.prepare(sql).get();
  if (row === undefined) throw new Error("missing count");
  return int(row, "n");
}

function one(db: DatabaseSync, sql: string, arg: string): Row {
  const row = db.prepare(sql).get(arg);
  if (row === undefined) throw new Error("missing row");
  return row;
}

function requireText(value: string | null, label: string): string {
  if (value === null) throw new Error(`missing ${label}`);
  return value;
}

function expectAbsent(dir: string, needles: readonly string[]): void {
  for (const needle of needles) expect(contains(dir, needle)).toBe(false);
}

function contains(dir: string, needle: string): boolean {
  const bytes = Buffer.from(needle);
  const walk = (current: string): boolean => {
    if (!existsSync(current)) return false;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        if (walk(absolute)) return true;
        continue;
      }
      if (!entry.isFile()) continue;
      if (readFileSync(absolute).includes(bytes)) return true;
    }
    return false;
  };
  return walk(dir);
}
