import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import { buildFtsField } from "./tokenize.js";

export type MemoryScopeKind = "global" | "bot" | "team" | "project";
export type MemoryKind = "fact" | "decision" | "preference" | "procedure" | "episode";
export type MemoryStatus = "active" | "pending_review" | "superseded" | "retired" | "expired";
export type MemoryRetention = "durable" | "standard" | "volatile";
type MemoryAdmission = "auto_safe" | "manual_approved" | "imported" | "compaction" | "consolidation";
type MemoryRetireReason = "no_longer_true" | "superseded" | "user_asked" | "consolidation_undo";

export interface MemoryScopeEntry {
  readonly kind: MemoryScopeKind;
  readonly ref: string;
}

export interface MemoryRecord {
  readonly id: string;
  readonly scopeKind: MemoryScopeKind;
  readonly scopeRef: string;
  readonly botId: string | null;
  readonly kind: MemoryKind;
  readonly subject: string | null;
  readonly summary: string;
  readonly detail: string | null;
  readonly tags: readonly string[];
  readonly status: MemoryStatus;
  readonly retention: MemoryRetention;
  readonly admission: MemoryAdmission;
  readonly sourceConversationId: string | null;
  readonly sourceTurnId: string | null;
  readonly supersededBy: string | null;
  readonly retireReason: MemoryRetireReason | null;
  readonly pinned: boolean;
  readonly recallCount: number;
  readonly lastRecalledAt: string | null;
  readonly expiresAt: string | null;
  readonly reviewDueAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface NewMemoryRecordInput {
  readonly id?: string;
  readonly scopeKind: MemoryScopeKind;
  readonly scopeRef: string;
  readonly botId?: string | null;
  readonly kind: MemoryKind;
  readonly subject?: string | null;
  readonly summary: string;
  readonly detail?: string | null;
  readonly tags?: readonly string[];
  readonly status?: MemoryStatus;
  readonly retention?: MemoryRetention;
  readonly admission?: MemoryAdmission;
  readonly sourceConversationId?: string | null;
  readonly sourceTurnId?: string | null;
  readonly supersededBy?: string | null;
  readonly retireReason?: MemoryRetireReason | null;
  readonly pinned?: boolean;
  readonly recallCount?: number;
  readonly lastRecalledAt?: string | null;
  readonly expiresAt?: string | null;
  readonly reviewDueAt?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface ListMemoryRecordsFilter {
  readonly scopeKind?: MemoryScopeKind;
  readonly scopeRef?: string;
  readonly status?: MemoryStatus;
  readonly kind?: MemoryKind;
  readonly botId?: string;
  readonly limit?: number;
}

export interface MemoryRecordPatch {
  readonly scopeKind?: MemoryScopeKind;
  readonly scopeRef?: string;
  readonly botId?: string | null;
  readonly kind?: MemoryKind;
  readonly subject?: string | null;
  readonly summary?: string;
  readonly detail?: string | null;
  readonly tags?: readonly string[];
  readonly status?: MemoryStatus;
  readonly retention?: MemoryRetention;
  readonly admission?: MemoryAdmission;
  readonly sourceConversationId?: string | null;
  readonly sourceTurnId?: string | null;
  readonly supersededBy?: string | null;
  readonly retireReason?: MemoryRetireReason | null;
  readonly pinned?: boolean;
  readonly recallCount?: number;
  readonly lastRecalledAt?: string | null;
  readonly expiresAt?: string | null;
  readonly reviewDueAt?: string | null;
  readonly updatedAt?: string;
}

export interface MemoryRecordCursor {
  readonly updatedAt: string;
  readonly id: string;
}

export interface MemoryRecordPage {
  readonly records: MemoryRecord[];
  readonly hasMore: boolean;
  readonly nextCursor: MemoryRecordCursor | null;
}

export const MEMORY_SUMMARY_CAP = 300;
export const MEMORY_DETAIL_CAP = 4_000;
export const MEMORY_TAGS_CAP = 8;

const SUBJECT_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

const INSERT_SQL = `
INSERT INTO memory_records (
  id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
  status, retention, admission, source_conversation_id, source_turn_id,
  superseded_by, retire_reason, pinned, recall_count, last_recalled_at,
  expires_at, review_due_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const SELECT_COLUMNS = `
  id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
  status, retention, admission, source_conversation_id, source_turn_id,
  superseded_by, retire_reason, pinned, recall_count, last_recalled_at,
  expires_at, review_due_at, created_at, updated_at
`;

export function newMemoryRecordId(): string {
  return `mem_${randomBytes(8).toString("hex")}`;
}

export function isValidMemorySubject(subject: string): boolean {
  return SUBJECT_RE.test(subject);
}

export function insertMemoryRecord(db: DatabaseSync, input: NewMemoryRecordInput): MemoryRecord {
  const now = new Date().toISOString();
  const createdAt = input.createdAt ?? now;
  const updatedAt = input.updatedAt ?? createdAt;
  const tags = normalizeTags(input.tags ?? []);
  const record: MemoryRecord = {
    id: input.id ?? newMemoryRecordId(),
    scopeKind: input.scopeKind,
    scopeRef: input.scopeRef,
    botId: input.botId ?? null,
    kind: input.kind,
    subject: input.subject ?? null,
    summary: input.summary,
    detail: input.detail ?? null,
    tags,
    status: input.status ?? "active",
    retention: input.retention ?? "durable",
    admission: input.admission ?? "auto_safe",
    sourceConversationId: input.sourceConversationId ?? null,
    sourceTurnId: input.sourceTurnId ?? null,
    supersededBy: input.supersededBy ?? null,
    retireReason: input.retireReason ?? null,
    pinned: input.pinned ?? false,
    recallCount: input.recallCount ?? 0,
    lastRecalledAt: input.lastRecalledAt ?? null,
    expiresAt: input.expiresAt ?? null,
    reviewDueAt: input.reviewDueAt ?? null,
    createdAt,
    updatedAt,
  };

  withTransaction(db, () => {
    db.prepare(INSERT_SQL).run(
      record.id,
      record.scopeKind,
      record.scopeRef,
      record.botId,
      record.kind,
      record.subject,
      record.summary,
      record.detail,
      JSON.stringify(record.tags),
      record.status,
      record.retention,
      record.admission,
      record.sourceConversationId,
      record.sourceTurnId,
      record.supersededBy,
      record.retireReason,
      record.pinned ? 1 : 0,
      record.recallCount,
      record.lastRecalledAt,
      record.expiresAt,
      record.reviewDueAt,
      record.createdAt,
      record.updatedAt,
    );
    syncMemoryRecordFts(db, record);
  });

  return record;
}

export function getMemoryRecord(db: DatabaseSync, id: string): MemoryRecord | null {
  const row = db.prepare(`SELECT ${SELECT_COLUMNS} FROM memory_records WHERE id = ?`).get(id);
  return row === undefined ? null : rowToMemoryRecord(row);
}

export function listMemoryRecords(db: DatabaseSync, filter: ListMemoryRecordsFilter = {}): MemoryRecord[] {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filter.scopeKind !== undefined) {
    clauses.push("scope_kind = ?");
    params.push(filter.scopeKind);
  }
  if (filter.scopeRef !== undefined) {
    clauses.push("scope_ref = ?");
    params.push(filter.scopeRef);
  }
  if (filter.status !== undefined) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  if (filter.kind !== undefined) {
    clauses.push("kind = ?");
    params.push(filter.kind);
  }
  if (filter.botId !== undefined) {
    clauses.push("bot_id = ?");
    params.push(filter.botId);
  }
  const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
  const limit = filter.limit !== undefined ? `LIMIT ${String(Math.max(0, Math.floor(filter.limit)))}` : "";
  const rows = db
    .prepare(`SELECT ${SELECT_COLUMNS} FROM memory_records ${where} ORDER BY pinned DESC, updated_at DESC, id ASC ${limit}`)
    .all(...params);
  return rows.map((row) => rowToMemoryRecord(row));
}

const MEMORY_LIST_DEFAULT_LIMIT = 50;
const MEMORY_LIST_MAX_LIMIT = 200;

export function listActiveMemoryRecordPage(
  db: DatabaseSync,
  filter: ListMemoryRecordsFilter & { readonly cursor?: MemoryRecordCursor; readonly nowIso: string },
): MemoryRecordPage {
  const clauses = ["status = 'active'", "(expires_at IS NULL OR expires_at > ?)"];
  const params: (string | number)[] = [filter.nowIso];
  if (filter.scopeKind !== undefined) {
    clauses.push("scope_kind = ?");
    params.push(filter.scopeKind);
  }
  if (filter.scopeRef !== undefined) {
    clauses.push("scope_ref = ?");
    params.push(filter.scopeRef);
  }
  if (filter.kind !== undefined) {
    clauses.push("kind = ?");
    params.push(filter.kind);
  }
  if (filter.cursor !== undefined) {
    clauses.push("(updated_at < ? OR (updated_at = ? AND id > ?))");
    params.push(filter.cursor.updatedAt, filter.cursor.updatedAt, filter.cursor.id);
  }
  const where = `WHERE ${clauses.join(" AND ")}`;
  const requested = filter.limit ?? MEMORY_LIST_DEFAULT_LIMIT;
  const limit = Math.min(MEMORY_LIST_MAX_LIMIT, Math.max(1, Math.floor(requested)));
  const rows = db
    .prepare(`SELECT ${SELECT_COLUMNS} FROM memory_records ${where} ORDER BY updated_at DESC, id ASC LIMIT ?`)
    .all(...params, limit + 1);
  const records = rows.slice(0, limit).map((row) => rowToMemoryRecord(row));
  const hasMore = rows.length > limit;
  const last = records.at(-1);
  const nextCursor = hasMore && last !== undefined ? { updatedAt: last.updatedAt, id: last.id } : null;
  return { records, hasMore, nextCursor };
}

export function listMemoryRecordPage(
  db: DatabaseSync,
  filter: ListMemoryRecordsFilter & { readonly cursor?: MemoryRecordCursor } = {},
): MemoryRecordPage {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filter.scopeKind !== undefined) {
    clauses.push("scope_kind = ?");
    params.push(filter.scopeKind);
  }
  if (filter.scopeRef !== undefined) {
    clauses.push("scope_ref = ?");
    params.push(filter.scopeRef);
  }
  if (filter.status !== undefined) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  if (filter.kind !== undefined) {
    clauses.push("kind = ?");
    params.push(filter.kind);
  }
  if (filter.botId !== undefined) {
    clauses.push("bot_id = ?");
    params.push(filter.botId);
  }
  if (filter.cursor !== undefined) {
    clauses.push("(updated_at < ? OR (updated_at = ? AND id > ?))");
    params.push(filter.cursor.updatedAt, filter.cursor.updatedAt, filter.cursor.id);
  }
  const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
  const requested = filter.limit ?? MEMORY_LIST_DEFAULT_LIMIT;
  const limit = Math.min(MEMORY_LIST_MAX_LIMIT, Math.max(1, Math.floor(requested)));
  const rows = db
    .prepare(`SELECT ${SELECT_COLUMNS} FROM memory_records ${where} ORDER BY updated_at DESC, id ASC LIMIT ?`)
    .all(...params, limit + 1);
  const records = rows.slice(0, limit).map((row) => rowToMemoryRecord(row));
  const hasMore = rows.length > limit;
  const last = records.at(-1);
  const nextCursor = hasMore && last !== undefined ? { updatedAt: last.updatedAt, id: last.id } : null;
  return { records, hasMore, nextCursor };
}

export function updateMemoryRecord(
  db: DatabaseSync,
  id: string,
  patch: MemoryRecordPatch,
): MemoryRecord | null {
  const existing = getMemoryRecord(db, id);
  if (existing === null) return null;
  const next: MemoryRecord = {
    ...existing,
    scopeKind: patch.scopeKind ?? existing.scopeKind,
    scopeRef: patch.scopeRef ?? existing.scopeRef,
    botId: patch.botId !== undefined ? patch.botId : existing.botId,
    kind: patch.kind ?? existing.kind,
    subject: patch.subject !== undefined ? patch.subject : existing.subject,
    summary: patch.summary ?? existing.summary,
    detail: patch.detail !== undefined ? patch.detail : existing.detail,
    tags: patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags,
    status: patch.status ?? existing.status,
    retention: patch.retention ?? existing.retention,
    admission: patch.admission ?? existing.admission,
    sourceConversationId:
      patch.sourceConversationId !== undefined ? patch.sourceConversationId : existing.sourceConversationId,
    sourceTurnId: patch.sourceTurnId !== undefined ? patch.sourceTurnId : existing.sourceTurnId,
    supersededBy: patch.supersededBy !== undefined ? patch.supersededBy : existing.supersededBy,
    retireReason: patch.retireReason !== undefined ? patch.retireReason : existing.retireReason,
    pinned: patch.pinned ?? existing.pinned,
    recallCount: patch.recallCount ?? existing.recallCount,
    lastRecalledAt: patch.lastRecalledAt !== undefined ? patch.lastRecalledAt : existing.lastRecalledAt,
    expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
    reviewDueAt: patch.reviewDueAt !== undefined ? patch.reviewDueAt : existing.reviewDueAt,
    updatedAt: patch.updatedAt ?? new Date().toISOString(),
  };
  withTransaction(db, () => {
    db.prepare(
      `UPDATE memory_records SET
        scope_kind = ?, scope_ref = ?, bot_id = ?, kind = ?, subject = ?, summary = ?, detail = ?,
        tags_json = ?, status = ?, retention = ?, admission = ?, source_conversation_id = ?,
        source_turn_id = ?, superseded_by = ?, retire_reason = ?, pinned = ?, recall_count = ?,
        last_recalled_at = ?, expires_at = ?, review_due_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      next.scopeKind,
      next.scopeRef,
      next.botId,
      next.kind,
      next.subject,
      next.summary,
      next.detail,
      JSON.stringify(next.tags),
      next.status,
      next.retention,
      next.admission,
      next.sourceConversationId,
      next.sourceTurnId,
      next.supersededBy,
      next.retireReason,
      next.pinned ? 1 : 0,
      next.recallCount,
      next.lastRecalledAt,
      next.expiresAt,
      next.reviewDueAt,
      next.updatedAt,
      next.id,
    );
    syncMemoryRecordFts(db, next);
  });
  return next;
}

export function syncMemoryRecordFts(db: DatabaseSync, record: MemoryRecord): void {
  const rowidRow = db.prepare("SELECT rowid FROM memory_records WHERE id = ?").get(record.id);
  if (rowidRow === undefined) return;
  const rowid = int(rowidRow, "rowid");
  db.prepare("DELETE FROM memory_records_fts WHERE rowid = ?").run(rowid);
  db.prepare("INSERT INTO memory_records_fts (rowid, record_id, subject, tags, summary) VALUES (?, ?, ?, ?, ?)").run(
    rowid,
    record.id,
    record.subject === null ? "" : buildFtsField(record.subject),
    buildFtsField(record.tags.join(" ")),
    buildFtsField(record.summary),
  );
}

export function reindexMemoryRecords(db: DatabaseSync): number {
  return withTransaction(db, () => {
    db.exec("DELETE FROM memory_records_fts;");
    const rows = db.prepare(`SELECT rowid, ${SELECT_COLUMNS} FROM memory_records`).all();
    const insert = db.prepare(
      "INSERT INTO memory_records_fts (rowid, record_id, subject, tags, summary) VALUES (?, ?, ?, ?, ?)",
    );
    for (const row of rows) {
      const record = rowToMemoryRecord(row);
      const rowid = int(row, "rowid");
      insert.run(
        rowid,
        record.id,
        record.subject === null ? "" : buildFtsField(record.subject),
        buildFtsField(record.tags.join(" ")),
        buildFtsField(record.summary),
      );
    }
    return rows.length;
  });
}

export function rowToMemoryRecord(row: Row): MemoryRecord {
  const parsedTags = json(row, "tags_json");
  const tags = Array.isArray(parsedTags) ? parsedTags.filter((item): item is string => typeof item === "string") : [];
  return {
    id: text(row, "id"),
    scopeKind: text(row, "scope_kind") as MemoryScopeKind,
    scopeRef: text(row, "scope_ref"),
    botId: textOrNull(row, "bot_id"),
    kind: text(row, "kind") as MemoryKind,
    subject: textOrNull(row, "subject"),
    summary: text(row, "summary"),
    detail: textOrNull(row, "detail"),
    tags,
    status: text(row, "status") as MemoryStatus,
    retention: text(row, "retention") as MemoryRetention,
    admission: text(row, "admission") as MemoryAdmission,
    sourceConversationId: textOrNull(row, "source_conversation_id"),
    sourceTurnId: textOrNull(row, "source_turn_id"),
    supersededBy: textOrNull(row, "superseded_by"),
    retireReason: textOrNull(row, "retire_reason") as MemoryRetireReason | null,
    pinned: int(row, "pinned") === 1,
    recallCount: int(row, "recall_count"),
    lastRecalledAt: textOrNull(row, "last_recalled_at"),
    expiresAt: textOrNull(row, "expires_at"),
    reviewDueAt: textOrNull(row, "review_due_at"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
  };
}

function normalizeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const clean = tag.replace(/\s+/g, " ").trim();
    if (clean.length === 0) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length === MEMORY_TAGS_CAP) break;
  }
  return out;
}
