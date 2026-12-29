import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  MemoryConsolidationRun,
  MemoryHistoryChanges,
  MemoryHistoryRun,
  Params,
  Result,
} from "@chaeyn/classify-protocol";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { redactStoredText } from "../tools/redact.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";
import type { MemoryHost } from "./service.js";

const HISTORY_DEFAULT_LIMIT = 30;
const HISTORY_MAX_LIMIT = 100;
const EXTRACTION_ERROR_LIMIT = 200;

interface HistoryCursor {
  readonly startedAt: string;
  readonly id: string;
}

interface ConsolidationRow {
  readonly id: string;
  readonly localDate: string;
  readonly status: string;
  readonly trigger: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly error: string | null;
  readonly undoneAt: string | null;
}

export function newExtractionRunId(): string {
  return `mer_${randomBytes(8).toString("hex")}`;
}

export function insertExtractionRun(
  db: DatabaseSync,
  input: {
    readonly id: string;
    readonly botId: string;
    readonly conversationId: string | null;
    readonly turnId: string | null;
    readonly status: "completed" | "failed";
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly added: number;
    readonly retired: number;
    readonly capped: number | null;
    readonly error: string | null;
  },
): void {
  db.prepare(
    `INSERT INTO memory_extraction_runs (
       id, bot_id, conversation_id, turn_id, status, started_at, finished_at,
       added, retired, capped, error, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.botId,
    input.conversationId,
    input.turnId,
    input.status,
    input.startedAt,
    input.finishedAt,
    input.added,
    input.retired,
    input.capped,
    input.error,
    input.startedAt,
  );
}

export function clipExtractionError(raw: string): string {
  const line = redactStoredText(raw.replace(/\s+/g, " ").trim());
  if (line.length === 0) return "the extraction call failed";
  return line.length > EXTRACTION_ERROR_LIMIT ? line.slice(0, EXTRACTION_ERROR_LIMIT) : line;
}

export function memoryHistory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.history">,
): Result<"memory.history"> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "read memory history");
  const limit = Math.min(HISTORY_MAX_LIMIT, Math.max(1, params.limit ?? HISTORY_DEFAULT_LIMIT));
  const cursor = params.cursor === undefined ? null : decodeHistoryCursor(params.cursor);
  const runs: MemoryHistoryRun[] = [];
  if (params.kind === undefined || params.kind === "extraction") {
    runs.push(...loadExtractionRuns(host.db));
  }
  if (params.kind === undefined || params.kind === "consolidation") {
    const rows = loadConsolidationRows(host.db);
    const changes = loadChangeCounts(host.db);
    for (const row of rows) runs.push(consolidationRowToHistory(row, changes.get(row.id) ?? emptyChanges()));
  }
  const filtered = runs
    .filter((run) => params.date === undefined || run.localDate === params.date)
    .filter((run) => cursor === null || afterCursor(run, cursor))
    .sort((left, right) =>
      left.startedAt !== right.startedAt ? (left.startedAt < right.startedAt ? 1 : -1) : right.id.localeCompare(left.id),
    );
  const page = filtered.slice(0, limit);
  const hasMore = filtered.length > limit;
  const last = page.at(-1);
  const nextCursor = hasMore && last !== undefined ? encodeHistoryCursor({ startedAt: last.startedAt, id: last.id }) : null;
  return {
    today: localDateOfDate(host.now()),
    runs: page,
    hasMore,
    ...(nextCursor === null ? {} : { nextCursor }),
  };
}

export function consolidationHistoryRun(db: DatabaseSync, run: MemoryConsolidationRun): MemoryHistoryRun {
  const row: ConsolidationRow = {
    id: run.id,
    localDate: run.localDate,
    status: run.status,
    trigger: run.trigger ?? "schedule",
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    error: run.error,
    undoneAt: run.undoneAt,
  };
  const changes = loadChangeCounts(db).get(run.id) ?? emptyChanges();
  return consolidationRowToHistory(row, changes);
}

function loadExtractionRuns(db: DatabaseSync): MemoryHistoryRun[] {
  let rows: Row[];
  try {
    rows = db
      .prepare(
        `SELECT id, bot_id, conversation_id, turn_id, status, started_at, finished_at, added, retired, capped, error
         FROM memory_extraction_runs`,
      )
      .all();
  } catch {
    return [];
  }
  return rows.map((row) => {
    const startedAt = text(row, "started_at");
    const finishedAt = textOrNull(row, "finished_at");
    const status = text(row, "status") === "failed" ? "failed" : "completed";
    return {
      id: text(row, "id"),
      kind: "extraction",
      localDate: localDateOfTimestamp(startedAt),
      trigger: "automatic",
      status,
      startedAt,
      finishedAt,
      durationMs: durationMs(startedAt, finishedAt),
      changes: {
        added: int(row, "added"),
        changed: 0,
        retired: int(row, "retired"),
        pending: 0,
      },
      note: null,
      error: status === "failed" ? textOrNull(row, "error") : null,
      undoneAt: null,
      undoable: false,
      botId: text(row, "bot_id"),
    };
  });
}

function loadConsolidationRows(db: DatabaseSync): ConsolidationRow[] {
  return db
    .prepare(
      `SELECT id, local_date, status, trigger, started_at, finished_at, error, undone_at
       FROM memory_consolidation_runs`,
    )
    .all()
    .map((row) => rowToConsolidation(row));
}

function rowToConsolidation(row: Row): ConsolidationRow {
  return {
    id: text(row, "id"),
    localDate: text(row, "local_date"),
    status: text(row, "status"),
    trigger: text(row, "trigger"),
    startedAt: text(row, "started_at"),
    finishedAt: textOrNull(row, "finished_at"),
    error: textOrNull(row, "error"),
    undoneAt: textOrNull(row, "undone_at"),
  };
}

function loadChangeCounts(db: DatabaseSync): Map<string, MemoryHistoryChanges> {
  const out = new Map<string, MemoryHistoryChanges>();
  let rows: Row[];
  try {
    rows = db
      .prepare("SELECT run_id, op, count(*) AS n FROM memory_consolidation_changes GROUP BY run_id, op")
      .all();
  } catch {
    return out;
  }
  for (const row of rows) {
    const runId = text(row, "run_id");
    const entry = out.get(runId) ?? emptyChanges();
    const count = int(row, "n");
    const op = text(row, "op");
    const next: MemoryHistoryChanges =
      op === "add"
        ? { ...entry, added: entry.added + count }
        : op === "merge" || op === "supersede" || op === "normalize_date"
          ? { ...entry, changed: entry.changed + count }
          : op === "pending_supersede"
            ? { ...entry, pending: entry.pending + count }
            : entry;
    out.set(runId, next);
  }
  return out;
}

function emptyChanges(): MemoryHistoryChanges {
  return { added: 0, changed: 0, retired: 0, pending: 0 };
}

function consolidationRowToHistory(row: ConsolidationRow, changes: MemoryHistoryChanges): MemoryHistoryRun {
  const status = row.status === "skipped" || row.status === "failed" ? row.status : "completed";
  const skipped = status === "skipped";
  return {
    id: row.id,
    kind: "consolidation",
    localDate: row.localDate,
    trigger: row.trigger === "manual" ? "manual" : "automatic",
    status,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    durationMs: durationMs(row.startedAt, row.finishedAt),
    changes,
    note: skipped ? skippedNote(row.error) : null,
    error: status === "failed" ? row.error : null,
    undoneAt: row.undoneAt,
    undoable: status === "completed" && row.undoneAt === null,
    botId: null,
  };
}

function skippedNote(error: string | null): string {
  if (error === "no-fast-model") return "no fast model is configured";
  if (error === null || error.length === 0) return "no new activity";
  return error;
}

function durationMs(startedAt: string, finishedAt: string | null): number | null {
  if (finishedAt === null) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function localDateOfDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${String(date.getFullYear())}-${month}-${day}`;
}

function localDateOfTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 10);
  return localDateOfDate(parsed);
}

function afterCursor(run: MemoryHistoryRun, cursor: HistoryCursor): boolean {
  if (run.startedAt !== cursor.startedAt) return run.startedAt < cursor.startedAt;
  return run.id < cursor.id;
}

function encodeHistoryCursor(cursor: HistoryCursor): string {
  return Buffer.from(JSON.stringify({ s: cursor.startedAt, i: cursor.id }), "utf8").toString("base64url");
}

function decodeHistoryCursor(raw: string): HistoryCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new MethodError("invalid_params", "The cursor is not valid.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new MethodError("invalid_params", "The cursor is not valid.");
  }
  const record = parsed as Record<string, unknown>;
  const s = record["s"];
  const i = record["i"];
  if (typeof s !== "string" || s.length === 0 || typeof i !== "string" || i.length === 0) {
    throw new MethodError("invalid_params", "The cursor is not valid.");
  }
  return { startedAt: s, id: i };
}
