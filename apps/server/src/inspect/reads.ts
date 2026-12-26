import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import type { SQLInputValue } from "node:sqlite";
import type { DatabaseSync } from "node:sqlite";
import type { Params, Result } from "@chaeyn/classify-protocol";
import { dataPaths } from "../daemon/paths.js";
import { errorCode } from "../daemon/errors.js";
import { int, jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { redactCloudflareAccessText } from "../join/cloudflare-access.js";
import { readWorker } from "../workers/workers.js";
import { transcriptPath } from "../workers/transcript-paths.js";
import {
  inspectScope,
  requireInspectBot,
  requireInspectConversation,
  requireInspectTeam,
  requireInspectWorker,
  type InspectScope,
} from "./scope.js";
import type { Caller } from "../protocol/dispatch.js";

type TurnKind = Result<"inspect.turns">["turns"][number]["kind"];
type TurnTrigger = Result<"inspect.turns">["turns"][number]["trigger"];
type TurnState = Result<"inspect.turns">["turns"][number]["state"];
type ConversationKind = Result<"inspect.conversations">["conversations"][number]["kind"];
type ThreadMessageKind = Result<"inspect.thread">["messages"][number]["kind"];
type ThreadFilterKind = NonNullable<Params<"inspect.thread">["kinds"]>[number];
type LogLine = Result<"inspect.logs">["lines"][number];

const TURN_LIMIT = 20;
const TURN_LIMIT_MAX = 200;
const THREAD_LIMIT = 20;
const THREAD_LIMIT_MAX = 200;
const LOG_LIMIT = 50;
const LOG_LIMIT_MAX = 500;
const PROMPT_HEAD = 120;
const WAKE_LINE_HEAD = 160;
const TEXT_HEAD = 240;
const LOG_FIELD_HEAD = 500;
const LOG_TAIL_BYTES = 8 * 1024 * 1024;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const SECRET_FIELD = /(?:api_?key|token|passphrase|password|secret|authorization|cookie|cf[-_]?access[-_]?client[-_]?(?:id|secret))/i;
const TOKEN_VALUE = /\b(?:classify|maru)_(?:wrk|mcp)_[A-Za-z0-9_-]{6,}/g;
const BEARER_VALUE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

export function readInspectTurns(
  db: DatabaseSync,
  caller: Caller,
  params: Params<"inspect.turns">,
  now: Date,
): Result<"inspect.turns"> {
  const scope = inspectScope(db, caller);
  if (params.conversation !== undefined) requireInspectConversation(db, scope, params.conversation);
  if (params.team !== undefined) requireInspectTeam(db, scope, params.team);
  if (params.bot !== undefined) requireInspectBot(db, scope, params.bot);
  const where: string[] = [];
  const args: SQLInputValue[] = [];
  addScopeClause(where, args, scope);
  if (params.conversation !== undefined) {
    where.push("turns.conversation_id = ?");
    args.push(params.conversation);
  }
  if (params.team !== undefined) {
    where.push("(conversations.id = ? OR conversations.team_id = ?)");
    args.push(params.team, params.team);
  }
  if (params.bot !== undefined) {
    where.push("conversations.bot_id = ?");
    args.push(params.bot);
  }
  if (params.status === "running") where.push("turns.status = 'running' AND turns.queued = 0");
  if (params.status === "queued") where.push("turns.status = 'running' AND turns.queued = 1");
  if (params.status === "done") where.push("turns.status = 'done'");
  if (params.status === "failed") where.push("turns.status = 'error'");
  if (params.since !== undefined) {
    where.push("turns.started_at >= ?");
    args.push(params.since);
  }
  if (!scope.all && scope.conversationIds.size === 0) return { turns: [] };
  const limit = clampLimit(params.limit, TURN_LIMIT, TURN_LIMIT_MAX);
  const sql = `SELECT
      turns.id AS id,
      turns.conversation_id AS conversation,
      turns.trigger AS trigger,
      turns.status AS status,
      turns.queued AS queued,
      turns.started_at AS started_at,
      turns.ended_at AS ended_at,
      conversations.kind AS kind,
      conversations.bot_id AS bot,
      COALESCE(
        turns.prompt,
        (SELECT messages.text FROM messages
          WHERE messages.turn_id = turns.id AND messages.replaced_by IS NULL
            AND messages.kind IN ('user', 'event')
            AND COALESCE(json_extract(messages.data, '$.turnPrompt'), 0) = 0
          ORDER BY messages.seq ASC LIMIT 1),
        (SELECT messages.text FROM messages WHERE messages.id = turns.input_message_id)
      ) AS prompt_text
    FROM turns
    JOIN conversations ON conversations.id = turns.conversation_id
    ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
    ORDER BY turns.started_at DESC, turns.rowid DESC
    LIMIT ?`;
  args.push(limit);
  const rows = db.prepare(sql).all(...args);
  return {
    turns: rows.map((row) => {
      const queued = int(row, "queued") === 1;
      const startedAt = text(row, "started_at");
      const endedAt = textOrNull(row, "ended_at");
      return {
        id: text(row, "id"),
        conversation: text(row, "conversation"),
        kind: text(row, "kind") as TurnKind,
        bot: text(row, "bot"),
        trigger: text(row, "trigger") as TurnTrigger,
        state: turnStateOf(text(row, "status"), queued),
        queued,
        startedAt,
        endedAt,
        ageSeconds: ageSeconds(startedAt, endedAt, now),
        promptHead: clipHead(textOrNull(row, "prompt_text") ?? "", PROMPT_HEAD),
      };
    }),
  };
}

export function readInspectQueue(
  db: DatabaseSync,
  caller: Caller,
  params: Params<"inspect.queue">,
  now: Date,
): Result<"inspect.queue"> {
  const scope = inspectScope(db, caller);
  let targetIds: readonly string[] | null;
  let explicit = false;
  if (params.conversation !== undefined) {
    requireInspectConversation(db, scope, params.conversation);
    targetIds = [params.conversation];
    explicit = true;
  } else if (params.all === true) {
    targetIds = scope.all ? null : [...scope.conversationIds];
  } else if (caller.kind === "bot") {
    targetIds = [caller.conversationId];
    explicit = true;
  } else {
    targetIds = null;
  }
  if (targetIds !== null && targetIds.length === 0) return { conversations: [] };
  const where = ["turns.status = 'running'"];
  const args: SQLInputValue[] = [];
  if (targetIds !== null) {
    where.push(`turns.conversation_id IN (${placeholders(targetIds.length)})`);
    args.push(...targetIds);
  }
  const rows = db
    .prepare(
      `SELECT
         turns.id AS id,
         turns.conversation_id AS conversation,
         turns.trigger AS trigger,
         turns.queued AS queued,
         turns.started_at AS started_at,
         turns.prompt AS prompt,
         turns.input_message_id AS input_message_id,
         COALESCE(turns.queue_order, turns.rowid) AS sort_key,
         conversations.kind AS kind,
         conversations.bot_id AS bot
       FROM turns
       JOIN conversations ON conversations.id = turns.conversation_id
       WHERE ${where.join(" AND ")}
       ORDER BY turns.started_at ASC, turns.rowid ASC`,
    )
    .all(...args);
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const conversationId = text(row, "conversation");
    const group = groups.get(conversationId);
    if (group === undefined) groups.set(conversationId, [row]);
    else group.push(row);
  }
  const conversations: Result<"inspect.queue">["conversations"][number][] = [];
  const orderedIds = [...groups.keys()];
  if (explicit && targetIds !== null && !groups.has(targetIds[0] ?? "")) {
    orderedIds.unshift(targetIds[0] ?? "");
  }
  for (const conversationId of orderedIds.slice(0, 100)) {
    const group = groups.get(conversationId) ?? [];
    const info = conversationInfo(db, conversationId);
    if (info === undefined) throw new MethodError("not_found", `no conversation ${conversationId}`);
    const turns = [...group].sort((left, right) => {
      const queued = int(left, "queued") - int(right, "queued");
      if (queued !== 0) return queued;
      return int(left, "sort_key") - int(right, "sort_key");
    });
    const active: Result<"inspect.queue">["conversations"][number]["active"][number][] = [];
    const queued: Result<"inspect.queue">["conversations"][number]["queued"][number][] = [];
    for (const row of turns) {
      const isQueued = int(row, "queued") === 1;
      const prompt = turnPromptText(db, row);
      const trigger = text(row, "trigger") as TurnTrigger;
      const wake = trigger === "worker" ? wakeLinesOf(prompt) : [];
      const item: Result<"inspect.queue">["conversations"][number]["active"][number] = {
        id: text(row, "id"),
        trigger,
        state: isQueued ? "queued" : "running",
        queued: isQueued,
        startedAt: text(row, "started_at"),
        ageSeconds: ageSeconds(text(row, "started_at"), null, now),
        promptHead: clipHead(prompt, PROMPT_HEAD),
        ...(wake.length === 0 ? {} : { wakeLines: wake }),
        ...(isQueued ? { position: queued.length + 1 } : {}),
      };
      if (isQueued) queued.push(item);
      else active.push(item);
    }
    conversations.push({
      id: conversationId,
      kind: text(info, "kind") as ConversationKind,
      bot: text(info, "bot"),
      active: active.slice(0, 100),
      queued: queued.slice(0, 100),
    });
  }
  return { conversations };
}

export function readInspectConversations(
  db: DatabaseSync,
  caller: Caller,
  params: Params<"inspect.conversations">,
): Result<"inspect.conversations"> {
  const scope = inspectScope(db, caller);
  if (params.team !== undefined) requireInspectTeam(db, scope, params.team);
  if (params.bot !== undefined) requireInspectBot(db, scope, params.bot);
  if (!scope.all && scope.conversationIds.size === 0) return { conversations: [] };
  const where: string[] = [];
  const args: SQLInputValue[] = [];
  addScopeClause(where, args, scope);
  if (params.team !== undefined) {
    where.push("(conversations.id = ? OR conversations.team_id = ?)");
    args.push(params.team, params.team);
  }
  if (params.bot !== undefined) {
    where.push("conversations.bot_id = ?");
    args.push(params.bot);
  }
  if (params.kind !== undefined) {
    where.push("conversations.kind = ?");
    args.push(params.kind);
  }
  const rows = db
    .prepare(
      `SELECT
         conversations.id AS id,
         conversations.kind AS kind,
         conversations.bot_id AS bot,
         conversations.team_id AS team_id,
         max(
           conversations.created_at,
           COALESCE((SELECT max(messages.created_at) FROM messages WHERE messages.conversation_id = conversations.id), ''),
           COALESCE((SELECT max(turns.started_at) FROM turns WHERE turns.conversation_id = conversations.id), '')
         ) AS last_activity
       FROM conversations
       ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
       ORDER BY last_activity DESC, conversations.id ASC
       LIMIT 200`,
    )
    .all(...args);
  return {
    conversations: rows.map((row) => ({
      id: text(row, "id"),
      kind: text(row, "kind") as ConversationKind,
      bot: text(row, "bot"),
      team: textOrNull(row, "team_id"),
      lastActivity: text(row, "last_activity"),
    })),
  };
}

export function readInspectThread(
  db: DatabaseSync,
  caller: Caller,
  params: Params<"inspect.thread">,
): Result<"inspect.thread"> {
  const scope = inspectScope(db, caller);
  requireInspectConversation(db, scope, params.conversation);
  const where = [
    "messages.conversation_id = ?",
    "messages.replaced_by IS NULL",
    "COALESCE(json_extract(messages.data, '$.turnPrompt'), 0) = 0",
  ];
  const args: SQLInputValue[] = [params.conversation];
  if (params.since !== undefined) {
    where.push("messages.created_at >= ?");
    args.push(params.since);
  }
  if (params.kinds !== undefined && params.kinds.length > 0) {
    where.push(`(${params.kinds.map(threadKindClause).join(" OR ")})`);
  }
  const limit = clampLimit(params.limit, THREAD_LIMIT, THREAD_LIMIT_MAX);
  args.push(limit + 1);
  const rows = db
    .prepare(
      `SELECT
         messages.id AS id,
         messages.seq AS seq,
         messages.kind AS kind,
         messages.author_bot_id AS author_bot_id,
         messages.text AS text,
         messages.data AS data,
         messages.created_at AS created_at,
         bots.name AS author_name,
         turns.status AS turn_status,
         turns.queued AS turn_queued,
         conversations.kind AS conversation_kind
       FROM messages
       JOIN conversations ON conversations.id = messages.conversation_id
       LEFT JOIN turns ON turns.id = messages.turn_id
       LEFT JOIN bots ON bots.id = messages.author_bot_id
       WHERE ${where.join(" AND ")}
       ORDER BY messages.seq DESC
       LIMIT ?`,
    )
    .all(...args);
  const more = rows.length > limit;
  const kept = rows.slice(0, limit).reverse();
  return {
    conversation: params.conversation,
    messages: kept.map((row) => {
      const storedKind = text(row, "kind");
      const data = jsonOrNull(row, "data");
      const kind = threadKindOf(storedKind, data);
      const status = textOrNull(row, "turn_status");
      const rawText = textOrNull(row, "text") ?? "";
      const summary = rawText.length > 0 ? rawText : stepSummary(data);
      return {
        seq: int(row, "seq"),
        createdAt: text(row, "created_at"),
        kind,
        author: authorOf(row, storedKind, text(row, "conversation_kind")),
        turnState: status === null ? null : turnStateOf(status, int(row, "turn_queued") === 1),
        textHead: clipHead(summary, TEXT_HEAD),
      };
    }),
    more,
  };
}

export function readInspectWorker(
  db: DatabaseSync,
  caller: Caller,
  params: Params<"inspect.worker">,
  now: Date,
): Result<"inspect.worker"> {
  const worker = readWorker(db, params.id);
  if (worker === null) throw new MethodError("not_found", `no worker ${params.id}`);
  const scope = inspectScope(db, caller);
  requireInspectWorker(scope, caller, worker.id);
  const conversationId = worker.transcript ?? worker.conversation;
  const rows = db
    .prepare(
      `SELECT
         turns.id AS id,
         turns.trigger AS trigger,
         turns.status AS status,
         turns.queued AS queued,
         turns.started_at AS started_at,
         turns.ended_at AS ended_at,
         turns.prompt AS prompt,
         turns.input_message_id AS input_message_id
       FROM turns
       WHERE turns.conversation_id = ?
       ORDER BY turns.started_at DESC, turns.rowid DESC
       LIMIT 5`,
    )
    .all(conversationId);
  return {
    id: worker.id,
    bot: worker.bot,
    conversation: worker.conversation,
    turn: worker.turn,
    kind: worker.kind,
    engine: worker.engine,
    model: worker.model ?? null,
    account: worker.account ?? null,
    status: worker.status,
    title: worker.title,
    seen: worker.seen,
    startedAt: worker.startedAt,
    updatedAt: worker.updatedAt,
    folder: worker.folder,
    transcript: worker.transcript,
    transcriptPath: transcriptPath(db, worker.id),
    device: worker.device,
    recentTurns: rows.map((row) => {
      const queued = int(row, "queued") === 1;
      const startedAt = text(row, "started_at");
      const endedAt = textOrNull(row, "ended_at");
      return {
        id: text(row, "id"),
        trigger: text(row, "trigger") as TurnTrigger,
        state: turnStateOf(text(row, "status"), queued),
        queued,
        startedAt,
        endedAt,
        ageSeconds: ageSeconds(startedAt, endedAt, now),
        promptHead: clipHead(turnPromptText(db, row), PROMPT_HEAD),
      };
    }),
  };
}

export function readInspectLogs(
  db: DatabaseSync,
  dataDir: string,
  caller: Caller,
  params: Params<"inspect.logs">,
): Result<"inspect.logs"> {
  const scope = inspectScope(db, caller);
  if (params.conversation !== undefined) requireInspectConversation(db, scope, params.conversation);
  const limit = clampLimit(params.limit, LOG_LIMIT, LOG_LIMIT_MAX);
  const grep = params.grep?.toLowerCase();
  const sinceMs = params.since === undefined ? null : Date.parse(params.since);
  const rawLines = logLines(dataPaths(dataDir).logFile);
  const selected: LogLine[] = [];
  for (let index = rawLines.length - 1; index >= 0 && selected.length < limit; index -= 1) {
    const raw = rawLines[index];
    if (raw === undefined || raw.trim().length === 0) continue;
    if (grep !== undefined && !raw.toLowerCase().includes(grep)) continue;
    if (params.conversation !== undefined && !raw.includes(params.conversation)) continue;
    const entry = parseLogLine(raw);
    if (sinceMs !== null && (entry.tsMs === null || entry.tsMs < sinceMs)) continue;
    if (params.conversation === undefined && scope.logIds !== null) {
      if (!entry.values.some((value) => scope.logIds?.has(value) === true)) continue;
    }
    selected.push({ ts: entry.ts, level: entry.level, event: entry.event, fields: entry.fields });
  }
  return { lines: selected.reverse() };
}

function addScopeClause(where: string[], args: SQLInputValue[], scope: InspectScope): void {
  if (scope.all) return;
  if (scope.conversationIds.size === 0) {
    where.push("0 = 1");
    return;
  }
  const ids = [...scope.conversationIds];
  where.push(`conversations.id IN (${placeholders(ids.length)})`);
  args.push(...ids);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || value < 1) return fallback;
  return Math.min(value, max);
}

function turnStateOf(status: string, queued: boolean): TurnState {
  if (status === "running" && queued) return "queued";
  if (status === "running" || status === "done" || status === "error" || status === "stopped" || status === "interrupted") {
    return status;
  }
  throw new Error(`unknown turn status ${status}`);
}

function ageSeconds(startedAt: string, endedAt: string | null, now: Date): number {
  const start = Date.parse(startedAt);
  const end = endedAt === null ? now.getTime() : Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, Math.floor((end - start) / 1000));
}

function flatten(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

function clipHead(value: string, max: number): string {
  const flat = flatten(value);
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}

function clipPlain(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function turnPromptText(db: DatabaseSync, row: Row): string {
  const stored = textOrNull(row, "prompt");
  if (stored !== null && stored.length > 0) return stored;
  const inputId = textOrNull(row, "input_message_id");
  if (inputId !== null) {
    const message = db.prepare("SELECT text FROM messages WHERE id = ? AND replaced_by IS NULL").get(inputId);
    const value = message === undefined ? null : textOrNull(message, "text");
    if (value !== null && value.length > 0) return value;
  }
  const first = db
    .prepare(
      `SELECT messages.text FROM messages
       WHERE messages.turn_id = ? AND messages.replaced_by IS NULL
         AND messages.kind IN ('user', 'event')
         AND COALESCE(json_extract(messages.data, '$.turnPrompt'), 0) = 0
       ORDER BY messages.seq ASC LIMIT 1`,
    )
    .get(text(row, "id"));
  const value = first === undefined ? null : textOrNull(first, "text");
  return value ?? "";
}

function wakeLinesOf(prompt: string): string[] {
  if (prompt.length === 0) return [];
  return prompt
    .split("\n")
    .map((line) => clipHead(line, WAKE_LINE_HEAD))
    .filter((line) => line.length > 0)
    .slice(0, 50);
}

function conversationInfo(db: DatabaseSync, conversationId: string): Row | undefined {
  const row = db
    .prepare("SELECT id AS id, kind AS kind, bot_id AS bot FROM conversations WHERE id = ?")
    .get(conversationId);
  return row;
}

function threadKindClause(kind: ThreadFilterKind): string {
  switch (kind) {
    case "user":
      return "messages.kind = 'user'";
    case "assistant":
      return "messages.kind = 'assistant'";
    case "progress":
      return "messages.kind = 'progress'";
    case "worker":
      return "(messages.kind = 'step' AND json_extract(messages.data, '$.tool') = 'worker')";
    case "step":
      return "(messages.kind = 'step' AND COALESCE(json_extract(messages.data, '$.tool'), '') <> 'worker')";
  }
}

function threadKindOf(storedKind: string, data: unknown): ThreadMessageKind {
  if (storedKind === "step" && dataTool(data) === "worker") return "worker";
  if (
    storedKind === "user" ||
    storedKind === "assistant" ||
    storedKind === "progress" ||
    storedKind === "step" ||
    storedKind === "event" ||
    storedKind === "card" ||
    storedKind === "file" ||
    storedKind === "connect"
  ) {
    return storedKind;
  }
  throw new Error(`unknown message kind ${storedKind}`);
}

function dataTool(data: unknown): string | null {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
  const tool = (data as Record<string, unknown>)["tool"];
  return typeof tool === "string" ? tool : null;
}

function stepSummary(data: unknown): string {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return "";
  const summary = (data as Record<string, unknown>)["summary"];
  return typeof summary === "string" ? summary : "";
}

function authorOf(row: Row, storedKind: string, conversationKind: string): string {
  const authorBotId = textOrNull(row, "author_bot_id");
  if (authorBotId !== null) {
    const name = textOrNull(row, "author_name");
    return name !== null && name.trim().length > 0 ? name.trim() : authorBotId;
  }
  if (storedKind === "user") return "person";
  if (conversationKind === "worker") return "worker";
  return "system";
}

function logLines(filePath: string): string[] {
  const source = readLogTail(filePath);
  if (source.length === 0) return [];
  return source.split("\n").map((line) => line.replace(/\r$/, ""));
}

function readLogTail(filePath: string): string {
  let info;
  try {
    info = statSync(filePath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return "";
    throw error;
  }
  if (!info.isFile()) return "";
  if (info.size <= LOG_TAIL_BYTES) return readFileSync(filePath, "utf8");
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(LOG_TAIL_BYTES);
    readSync(fd, buffer, 0, LOG_TAIL_BYTES, info.size - LOG_TAIL_BYTES);
    const tail = buffer.toString("utf8");
    const newline = tail.indexOf("\n");
    return newline === -1 ? "" : tail.slice(newline + 1);
  } finally {
    closeSync(fd);
  }
}

interface ParsedLogLine {
  readonly ts: string | null;
  readonly tsMs: number | null;
  readonly level: "info" | "error" | null;
  readonly event: string | null;
  readonly fields: string;
  readonly values: readonly string[];
}

function parseLogLine(raw: string): ParsedLogLine {
  const parsed = parseLogObject(raw);
  if (parsed === null) {
    return {
      ts: null,
      tsMs: null,
      level: null,
      event: null,
      fields: clipPlain(redactString(raw), LOG_FIELD_HEAD),
      values: [],
    };
  }
  const tsValue = parsed["ts"];
  const ts = typeof tsValue === "string" && TIMESTAMP_PATTERN.test(tsValue) ? tsValue : null;
  const levelValue = parsed["level"];
  const level = levelValue === "info" || levelValue === "error" ? levelValue : null;
  const eventValue = parsed["event"];
  const event =
    typeof eventValue === "string" && eventValue.length > 0 ? clipPlain(redactString(eventValue), 200) : null;
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "ts" || key === "level" || key === "event") continue;
    rest[key] = value;
  }
  return {
    ts,
    tsMs: ts === null ? null : Date.parse(ts),
    level,
    event,
    fields: clipPlain(formatLogFields(redact(rest)), LOG_FIELD_HEAD),
    values: collectStrings(parsed),
  };
}

function parseLogObject(raw: string): Record<string, unknown> | null {
  if (!raw.startsWith("{")) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

function formatLogFields(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "";
  return Object.entries(value as Record<string, unknown>)
    .map(([key, item]) => `${key}=${formatLogValue(item)}`)
    .join("  ");
}

function formatLogValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") {
    return value.length === 0 || /\s/.test(value) ? JSON.stringify(value) : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function redact(value: unknown): unknown {
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SECRET_FIELD.test(key) ? "[redacted]" : redact(item);
  }
  return out;
}

function redactString(value: string): string {
  return redactCloudflareAccessText(value).replaceAll(TOKEN_VALUE, "[redacted]").replaceAll(BEARER_VALUE, "[redacted]");
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}
