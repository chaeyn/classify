import { MEMORY_SCOPE_KINDS, type MemoryExternalKind, type Params, type Result } from "@chaeyn/classify-protocol";
import { textOrNull, text, int } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { externalExcerpt } from "./external.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";
import { rowToMemoryRecord, type MemoryKind, type MemoryRecord } from "./records.js";
import { loadExternalChunks, searchExternalChunks, searchMemoryRecords, type MemorySearchMatch } from "./selector.js";
import type { MemoryHost } from "./service.js";

const DEFAULT_SEARCH_LIMIT = 20;
const SEARCH_SEED_COLUMNS = `
  id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
  status, retention, admission, source_conversation_id, source_turn_id,
  superseded_by, retire_reason, pinned, recall_count, last_recalled_at,
  expires_at, review_due_at, created_at, updated_at
`;

interface SearchCursor {
  readonly k: "native" | "external";
  readonly s: number;
  readonly id: string;
}

interface CombinedEntry {
  readonly kind: "native" | "external";
  readonly score: number;
  readonly id: string;
  readonly record?: MemoryRecord;
  readonly external?: Result<"memory.search">["external"][number];
}

export function memoryTree(host: MemoryHost, caller: Caller): Result<"memory.tree"> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "read the memory tree");
  const nowIso = host.now().toISOString();
  const rows = host.db
    .prepare(
      `SELECT scope_kind, scope_ref, status, kind, expires_at, count(*) AS n
       FROM memory_records
       GROUP BY scope_kind, scope_ref, status, kind, expires_at`,
    )
    .all();
  const scopes = new Map<string, MutableScope>();
  for (const row of rows) {
    const scopeKind = text(row, "scope_kind") as MemoryRecord["scopeKind"];
    const scopeRef = text(row, "scope_ref");
    const status = text(row, "status");
    const kind = text(row, "kind") as MemoryKind;
    const expiresAt = textOrNull(row, "expires_at");
    const count = int(row, "n");
    const key = `${scopeKind}\0${scopeRef}`;
    let entry = scopes.get(key);
    if (entry === undefined) {
      entry = {
        scopeKind,
        scopeRef,
        active: 0,
        pendingReview: 0,
        archived: 0,
        byKind: { fact: 0, decision: 0, preference: 0, procedure: 0, episode: 0 },
      };
      scopes.set(key, entry);
    }
    const expiredEffective = status === "expired" || (status === "active" && expiresAt !== null && expiresAt <= nowIso);
    if (status === "active" && !expiredEffective) {
      entry.active += count;
      entry.byKind[kind] += count;
    } else if (status === "pending_review") {
      entry.pendingReview += count;
    } else if (status === "superseded" || status === "retired" || status === "expired" || expiredEffective) {
      entry.archived += count;
    }
  }
  const sorted = [...scopes.values()].sort(
    (left, right) =>
      MEMORY_SCOPE_KINDS.indexOf(left.scopeKind) - MEMORY_SCOPE_KINDS.indexOf(right.scopeKind) ||
      left.scopeRef.localeCompare(right.scopeRef),
  );
  return { scopes: sorted };
}

interface MutableScope {
  readonly scopeKind: MemoryRecord["scopeKind"];
  readonly scopeRef: string;
  active: number;
  pendingReview: number;
  archived: number;
  readonly byKind: Record<MemoryKind, number>;
}

export function memorySearch(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.search">,
): Result<"memory.search"> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "search memory");
  const now = host.now();
  const nowIso = now.toISOString();
  const status = params.status ?? "active";
  const cursor = params.cursor === undefined ? null : decodeSearchCursor(params.cursor);
  const records = loadSearchRecords(host, params).filter((record) => matchesSearchStatus(record, status, nowIso));
  const native = searchMemoryRecords(records, params.query, now.getTime()).map((entry) => nativeEntry(entry));
  const external =
    status === "active" || status === "all"
      ? searchExternalChunks(loadExternalChunks(host.db), params.query).map((entry) => externalEntry(entry))
      : [];
  const nativeSlice = cursor === null || cursor.k === "native" ? native.filter((entry) => afterCursor(entry, cursor)) : [];
  const externalCursor = cursor === null || cursor.k === "native" ? null : cursor;
  const externalSlice = external.filter((entry) => afterCursor(entry, externalCursor));
  const combined = [...nativeSlice, ...externalSlice];
  const limit = params.limit ?? DEFAULT_SEARCH_LIMIT;
  const page = combined.slice(0, limit);
  const hasMore = combined.length > limit;
  const last = page.at(-1);
  const nextCursor = hasMore && last !== undefined ? encodeSearchCursor({ k: last.kind, s: last.score, id: last.id }) : null;
  return {
    records: page.flatMap((entry) => (entry.kind === "native" && entry.record !== undefined ? [toSummary(entry.record)] : [])),
    external: page.flatMap((entry) => (entry.kind === "external" && entry.external !== undefined ? [entry.external] : [])),
    hasMore,
    ...(nextCursor === null ? {} : { nextCursor }),
  };
}

function loadSearchRecords(host: MemoryHost, params: Params<"memory.search">): MemoryRecord[] {
  const clauses: string[] = [];
  const values: string[] = [];
  if (params.scopeKind !== undefined) {
    clauses.push("scope_kind = ?");
    values.push(params.scopeKind);
  }
  if (params.scopeRef !== undefined) {
    clauses.push("scope_ref = ?");
    values.push(params.scopeRef);
  }
  if (params.kind !== undefined) {
    clauses.push("kind = ?");
    values.push(params.kind);
  }
  if (params.status === "pending_review") {
    clauses.push("status = 'pending_review'");
  }
  const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
  const rows = host.db
    .prepare(`SELECT ${SEARCH_SEED_COLUMNS} FROM memory_records ${where} ORDER BY updated_at DESC, id ASC`)
    .all(...values);
  return rows.map((row) => rowToMemoryRecord(row));
}

function matchesSearchStatus(record: MemoryRecord, status: NonNullable<Params<"memory.search">["status"]>, nowIso: string): boolean {
  const expiredEffective = record.status === "expired" || (record.status === "active" && record.expiresAt !== null && record.expiresAt <= nowIso);
  switch (status) {
    case "active":
      return record.status === "active" && !expiredEffective;
    case "pending_review":
      return record.status === "pending_review";
    case "archived":
      return record.status === "superseded" || record.status === "retired" || expiredEffective;
    case "all":
      return true;
  }
}

function nativeEntry(match: MemorySearchMatch): CombinedEntry {
  return { kind: "native", score: match.score, id: match.record.id, record: match.record };
}

function externalEntry(match: ReturnType<typeof searchExternalChunks>[number]): CombinedEntry {
  const chunk = match.chunk;
  const external: Result<"memory.search">["external"][number] = {
    id: chunk.id,
    sourceId: chunk.sourceId,
    sourceLabel: chunk.sourceLabel,
    sourceKind: chunk.sourceKind as MemoryExternalKind,
    relPath: chunk.relPath,
    heading: chunk.heading,
    mtime: chunk.mtime,
    excerpt: externalExcerpt(chunk.content, 300),
    lastSyncedAt: chunk.lastSyncedAt,
  };
  return { kind: "external", score: match.score, id: chunk.id, external };
}

function afterCursor(entry: CombinedEntry, cursor: SearchCursor | null): boolean {
  if (cursor === null) return true;
  if (entry.score !== cursor.s) return entry.score < cursor.s;
  return entry.id > cursor.id;
}

function toSummary(record: MemoryRecord): Result<"memory.search">["records"][number] {
  return {
    id: record.id,
    scopeKind: record.scopeKind,
    scopeRef: record.scopeRef,
    botId: record.botId,
    kind: record.kind,
    subject: record.subject,
    summary: record.summary,
    tags: [...record.tags],
    status: record.status,
    retention: record.retention,
    admission: record.admission,
    supersededBy: record.supersededBy,
    retireReason: record.retireReason,
    pinned: record.pinned,
    recallCount: record.recallCount,
    lastRecalledAt: record.lastRecalledAt,
    expiresAt: record.expiresAt,
    reviewDueAt: record.reviewDueAt,
    hasDetail: record.detail !== null && record.detail.length > 0,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function encodeSearchCursor(cursor: SearchCursor): string {
  return Buffer.from(JSON.stringify({ k: cursor.k, s: cursor.s, i: cursor.id }), "utf8").toString("base64url");
}

function decodeSearchCursor(raw: string): SearchCursor {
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
  const k = record["k"];
  const s = record["s"];
  const i = record["i"];
  if ((k !== "native" && k !== "external") || typeof s !== "number" || !Number.isFinite(s) || typeof i !== "string" || i.length === 0) {
    throw new MethodError("invalid_params", "The cursor is not valid.");
  }
  return { k, s, id: i };
}
