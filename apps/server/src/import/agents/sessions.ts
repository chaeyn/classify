import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { appendEvent, withTransaction } from "../../db/database.js";
import { text, type Row } from "../../db/rows.js";
import { clipText, insertMessage, updateStep, type StepData } from "../../conversations/messages.js";
import { redactStoredText } from "../../tools/redact.js";
import { deriveStepMeta } from "../../tools/step-meta.js";
import type { StoredRow } from "../../engines/rows.js";
import { readWorker } from "../../workers/workers.js";

const TITLE_MAX = 120;
const PROMPT_MAX = 8000;
const FOLDER_MAX = 1024;
const FALLBACK = "(imported session)";
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const RUN_ID = /^[A-Za-z0-9._:-]+$/u;

export const CLASSIFY_WORKER_REASON = "a Classify Worker";

export interface ImportSessionRow {
  readonly sourceId: string;
  readonly createdAt: string;
  readonly row: StoredRow;
}

export interface ImportSessionPlan {
  readonly sourceId: string;
  readonly sessionId: string;
  readonly engine: "claude" | "codex";
  readonly title: string;
  readonly prompt: string;
  readonly folder: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly links: { readonly prUrl: string } | null;
  readonly rows: readonly ImportSessionRow[];
}

interface WriteSessionsInput {
  readonly db: DatabaseSync;
  readonly botId: string;
  readonly deviceId: string;
  readonly now: string;
  readonly sessions: readonly ImportSessionPlan[];
}

export function isClassifyWorkerSession(db: DatabaseSync | null, dataDir: string | null, firstUserText: string | null): boolean {
  if (firstUserText === null || firstUserText.length === 0) return false;
  if (dataDir !== null && namesRunsFolder(firstUserText, dataDir)) return true;
  if (db !== null && ownsStoredRun(db, firstUserText)) return true;
  return false;
}

export function writeImportSessions(input: WriteSessionsInput): void {
  for (const session of input.sessions) writeSession(input, session);
}

function writeSession(input: WriteSessionsInput, session: ImportSessionPlan): void {
  withTransaction(input.db, () => {
    const workerId = sourceRow(input.db, "worker", session.sourceId);
    if (workerId === null) {
      createSession(input, session);
      return;
    }
    const conversationId = sourceRow(input.db, "conversation", session.sourceId);
    if (conversationId === null) throw new Error(`imported session ${session.sessionId} has no conversation`);
    appendSession(input, session, workerId, conversationId);
  });
}

function createSession(input: WriteSessionsInput, session: ImportSessionPlan): void {
  const db = input.db;
  const workerId = randomUUID();
  const conversationId = randomUUID();
  const mainId = mainConversation(db, input.botId);
  const title = storedTitle(session.title);
  const prompt = storedPrompt(session.prompt);
  const startedAt = clock(session.startedAt, input.now);
  const updatedAt = clock(session.updatedAt, input.now);
  db.prepare("INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES (?, ?, 'worker', ?, ?)").run(
    conversationId,
    input.botId,
    title,
    startedAt,
  );
  appendEvent(db, { type: "conversation", ref: conversationId, createdAt: input.now });
  db.prepare(
    `INSERT INTO workers (
      id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title,
      progress, activity, stop_requested, seen, device_id, folder, placement_reason,
      tmux_target, transcript_conversation_id, capabilities, links, inbox, started_at, updated_at
    ) VALUES (
      ?, ?, ?, NULL, 'local-agent', ?, ?, 'done', ?,
      NULL, NULL, 0, 1, ?, ?, NULL,
      NULL, ?, ?, ?, '[]', ?, ?
    )`,
  ).run(
    workerId,
    input.botId,
    mainId,
    session.engine,
    prompt,
    title,
    input.deviceId,
    folderOf(session.folder),
    conversationId,
    '["transcript"]',
    linksJson(session.links),
    startedAt,
    updatedAt,
  );
  insertSource(db, "worker", session.sourceId, workerId);
  insertSource(db, "conversation", session.sourceId, conversationId);
  appendEvent(db, { type: "worker", ref: workerId, createdAt: input.now });
  for (const row of session.rows) insertImportedRow(db, randomUUID(), conversationId, row, input.now);
  markRead(db, conversationId);
  if (readWorker(db, workerId) === null) throw new Error("imported worker is missing");
}

function appendSession(input: WriteSessionsInput, session: ImportSessionPlan, workerId: string, conversationId: string): void {
  const db = input.db;
  let changed = false;
  let inserted = 0;
  for (const row of session.rows) {
    const existing = sourceRow(db, "message", row.sourceId);
    if (existing === null) {
      insertImportedRow(db, randomUUID(), conversationId, row, input.now);
      inserted += 1;
      changed = true;
      continue;
    }
    if (row.row.kind !== "step" || storedStatus(db, existing) === row.row.status) continue;
    updateStep(db, existing, stepData(row.row));
    appendEvent(db, { type: "message", ref: existing, createdAt: input.now });
    changed = true;
  }
  if (!changed) return;
  if (inserted > 0) markRead(db, conversationId);
  const updatedAt = clock(session.updatedAt, input.now);
  if (updatedAt !== workerUpdated(db, workerId)) {
    db.prepare("UPDATE workers SET updated_at = ? WHERE id = ?").run(updatedAt, workerId);
  }
  appendEvent(db, { type: "worker", ref: workerId, createdAt: input.now });
}

function insertImportedRow(
  db: DatabaseSync,
  messageId: string,
  conversationId: string,
  row: ImportSessionRow,
  now: string,
): void {
  const createdAt = clock(row.createdAt, now);
  if (row.row.kind === "step") {
    const step = stepData(row.row);
    insertMessage(db, {
      id: messageId,
      conversationId,
      kind: "step",
      authorBotId: null,
      turnId: null,
      text: clipText(step.summary),
      data: step,
      createdAt,
      unread: false,
    });
  } else {
    insertMessage(db, {
      id: messageId,
      conversationId,
      kind: row.row.kind,
      authorBotId: null,
      turnId: null,
      text: clipText(redactStoredText(row.row.text)),
      data: {},
      createdAt,
      unread: false,
    });
  }
  appendEvent(db, { type: "message", ref: messageId, createdAt: now });
  insertSource(db, "message", row.sourceId, messageId);
}

function stepData(row: Extract<StoredRow, { kind: "step" }>): StepData {
  const callId = row.callId.length > 0 ? row.callId : "call";
  const args = row.arguments === undefined ? "{}" : redactStoredText(row.arguments);
  const meta = deriveStepMeta({
    tool: row.tool,
    arguments: args,
    ...(row.purpose === undefined ? {} : { purpose: row.purpose }),
  });
  return {
    tool: bounded(redactStoredText(row.tool), 200, "tool"),
    status: row.status,
    summary: redactStoredText(row.summary),
    narration: null,
    callId,
    arguments: args,
    batch: callId,
    ...(row.result === undefined ? {} : { result: redactStoredText(row.result) }),
    kind: row.stepKind ?? meta.kind,
    ...(meta.purpose === undefined ? {} : { purpose: meta.purpose }),
  };
}

function storedStatus(db: DatabaseSync, messageId: string): string | null {
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(messageId);
  if (row === undefined) return null;
  const raw = textOrEmpty(row, "data");
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const status = parsed["status"];
  return typeof status === "string" ? status : null;
}

function namesRunsFolder(text: string, dataDir: string): boolean {
  const root = dataDir.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (root.length === 0) return false;
  return text.replaceAll("\\", "/").includes(`${root}/runs/`);
}

function ownsStoredRun(db: DatabaseSync, text: string): boolean {
  if (!text.includes("/result.md")) return false;
  const rows = db
    .prepare(
      `SELECT DISTINCT json_extract(m.data, '$.extra.run') AS run
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE c.kind = 'worker' AND json_type(m.data, '$.extra.run') = 'text'`,
    )
    .all();
  for (const row of rows) {
    const run = optionalText(row, "run");
    if (run === null || !RUN_ID.test(run)) continue;
    if (text.includes(`/${run}/result.md`)) return true;
  }
  return false;
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main'").get(botId);
  if (row === undefined) throw new Error(`bot ${botId} has no main conversation`);
  return text(row, "id");
}

function workerUpdated(db: DatabaseSync, workerId: string): string {
  const row = db.prepare("SELECT updated_at FROM workers WHERE id = ?").get(workerId);
  if (row === undefined) throw new Error(`imported worker ${workerId} is missing`);
  return text(row, "updated_at");
}

function sourceRow(db: DatabaseSync, kind: string, sourceId: string): string | null {
  const row = db.prepare("SELECT row_id FROM import_sources WHERE kind = ? AND source_id = ?").get(kind, sourceId);
  if (row === undefined) return null;
  return text(row, "row_id");
}

function insertSource(db: DatabaseSync, kind: string, sourceId: string, rowId: string): void {
  db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES (?, ?, ?)").run(kind, sourceId, rowId);
}

function markRead(db: DatabaseSync, conversationId: string): void {
  db.prepare(
    `UPDATE conversations
     SET read_through_seq = (SELECT coalesce(max(seq), 0) FROM messages WHERE conversation_id = ?),
         unread_count = 0
     WHERE id = ?`,
  ).run(conversationId, conversationId);
}

function linksJson(links: ImportSessionPlan["links"]): string | null {
  if (links === null) return null;
  return JSON.stringify({ prUrl: links.prUrl });
}

function folderOf(folder: string | null): string | null {
  if (folder === null || folder.length === 0 || folder.length > FOLDER_MAX) return null;
  return folder;
}

function storedTitle(title: string): string {
  return bounded(oneLine(redactStoredText(title)), TITLE_MAX, FALLBACK);
}

function storedPrompt(prompt: string): string {
  return bounded(redactStoredText(prompt), PROMPT_MAX, FALLBACK);
}

function oneLine(value: string): string {
  return value.replace(/[\r\n\t]+/gu, " ").replace(/ {2,}/gu, " ").trim();
}

function bounded(value: string, max: number, fallback: string): string {
  const clipped = value.length <= max ? value : value.slice(0, max);
  return clipped.length > 0 ? clipped : fallback;
}

function clock(value: string, fallback: string): string {
  return TIME.test(value) ? value : fallback;
}

function textOrEmpty(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

function optionalText(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
