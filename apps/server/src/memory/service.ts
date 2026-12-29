import type { DatabaseSync } from "node:sqlite";
import type {
  MemoryExternalKind as MemoryExternalKindView,
  MemoryHealthProblem as MemoryHealthProblemView,
  MemoryPrefetchReceiptSummary as MemoryPrefetchReceiptSummaryView,
  MemoryRecord as MemoryRecordView,
  MemoryRecordSummary as MemoryRecordSummaryView,
  MemoryScopeSummary as MemoryScopeSummaryView,
  Params,
  Result,
} from "@chaeyn/classify-protocol";
import { untrustedText } from "../bots/soul.js";
import { withTransaction } from "../db/database.js";
import { int, json, text, textOrNull } from "../db/rows.js";
import { botFolder } from "../permissions/paths.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import {
  defaultRetention,
  expiryFor,
  findMemoryHints,
  guardMemoryText,
  normalizeMemorySummary,
  relativeTimeWarning,
} from "./admission.js";
import { sweepExpiredMemory } from "./expiry.js";
import { importAllLegacyBotMemories, mirrorBotMemoryFiles } from "./legacy-sync.js";
import { reindexExternalFts } from "./external-store.js";
import { noteActiveMemoryWrite } from "./export-job.js";
import { externalExcerpt } from "./external.js";
import {
  memoryKeepDays,
  memoryLastRebuiltAt,
  writeMemoryLastRebuiltAt,
} from "../settings/memory.js";
import {
  memoryAllowlist,
  memoryCallerPolicy,
  requireMemoryLifecycle,
  requireMemoryManager,
  requireMemoryWritable,
  resolveCorrectScope,
  resolveSaveScope,
  type MemoryCallerPolicy,
} from "./policy.js";
import {
  getMemoryRecord,
  insertMemoryRecord,
  listMemoryRecordPage,
  listMemoryRecords,
  reindexMemoryRecords,
  updateMemoryRecord,
  MEMORY_DETAIL_CAP,
  MEMORY_SUMMARY_CAP,
  type MemoryRecord as StoredMemoryRecord,
  type MemoryRecordCursor,
  type MemoryScopeEntry,
  type MemoryStatus,
} from "./records.js";
import { selectMemoryRecall } from "./selector.js";

export interface MemoryHost {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly now: () => Date;
}

const DAY_MS = 86_400_000;
const SECONDS_SOON = 7 * DAY_MS;
const WORKER_REFUSAL = "A Worker can call only read-only memory recall, read, and diagnose.";

export function listMemory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.list">,
): Result<"memory.list"> {
  const policy = memoryCallerPolicy(host.db, caller);
  refuseWorker(policy);
  sweepExpiredMemory(host.db, host.now());
  const page = listMemoryRecordPage(host.db, {
    ...(params.scopeKind === undefined ? {} : { scopeKind: params.scopeKind }),
    ...(params.scopeRef === undefined ? {} : { scopeRef: params.scopeRef }),
    ...(params.status === undefined ? {} : { status: params.status }),
    ...(params.kind === undefined ? {} : { kind: params.kind }),
    ...(params.botId === undefined ? {} : { botId: params.botId }),
    ...(params.limit === undefined ? {} : { limit: params.limit }),
    ...(params.cursor === undefined ? {} : { cursor: decodeCursor(params.cursor) }),
  });
  return {
    records: page.records.map(toMemoryRecordSummary),
    hasMore: page.hasMore,
    ...(page.nextCursor === null ? {} : { nextCursor: encodeCursor(page.nextCursor) }),
  };
}

export function memoryStatus(
  host: MemoryHost,
  caller: Caller,
): Result<"memory.status"> {
  const policy = memoryCallerPolicy(host.db, caller);
  refuseWorker(policy);
  const { db, now } = host;
  const nowDate = now();
  sweepExpiredMemory(db, nowDate);
  const nowIso = nowDate.toISOString();
  const byStatus: Record<MemoryStatus, number> = {
    active: 0,
    pending_review: 0,
    superseded: 0,
    retired: 0,
    expired: 0,
  };
  let total = 0;
  for (const row of db.prepare("SELECT status, count(*) AS n FROM memory_records GROUP BY status").all()) {
    const status = text(row, "status") as MemoryStatus;
    const count = readCount(row, "n");
    if (Object.hasOwn(byStatus, status)) byStatus[status] = count;
    total += count;
  }

  const scopes = new Map<string, MemoryScopeSummaryView>();
  const scopeRows = db
    .prepare(
      `SELECT scope_kind, scope_ref, status, count(*) AS n FROM memory_records
       GROUP BY scope_kind, scope_ref, status`,
    )
    .all();
  for (const row of scopeRows) {
    const scopeKind = text(row, "scope_kind") as MemoryScopeEntry["kind"];
    const scopeRef = text(row, "scope_ref");
    const key = `${scopeKind}\0${scopeRef}`;
    let entry = scopes.get(key);
    if (entry === undefined) {
      entry = { scopeKind, scopeRef, active: 0, pendingReview: 0, total: 0 };
      scopes.set(key, entry);
    }
    const status = text(row, "status");
    const count = readCount(row, "n");
    entry = {
      ...entry,
      active: entry.active + (status === "active" ? count : 0),
      pendingReview: entry.pendingReview + (status === "pending_review" ? count : 0),
      total: entry.total + count,
    };
    scopes.set(key, entry);
  }
  const byScope = [...scopes.values()].sort(
    (left, right) =>
      left.scopeKind.localeCompare(right.scopeKind) || left.scopeRef.localeCompare(right.scopeRef),
  );

  const soon = new Date(nowDate.getTime() + SECONDS_SOON).toISOString();
  const expiringSoonRow = db
    .prepare(
      "SELECT count(*) AS n FROM memory_records WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ?",
    )
    .get(nowIso, soon);
  const staleRow = db
    .prepare(
      `SELECT count(*) AS n FROM memory_records
       WHERE status IN ('active', 'expired')
         AND ((review_due_at IS NOT NULL AND review_due_at <= ?) OR (expires_at IS NOT NULL AND expires_at <= ?))`,
    )
    .get(nowIso, nowIso);

  const lastRebuiltAt = memoryLastRebuiltAt(db);
  const chunkCount = readSingleCount(db, "SELECT count(*) AS n FROM memory_external_documents");
  const lastUpdatedAt = newestTimestamp([
    maxTimestamp(db, "SELECT max(updated_at) AS t FROM memory_records"),
    maxTimestamp(db, "SELECT max(last_sync_at) AS t FROM memory_external_sources WHERE enabled = 1"),
    maxTimestamp(db, "SELECT max(last_export_at) AS t FROM memory_export_targets"),
    maxTimestamp(db, "SELECT max(finished_at) AS t FROM memory_consolidation_runs"),
    lastRebuiltAt,
  ]);
  return {
    pendingReview: byStatus.pending_review,
    total,
    byStatus,
    byScope,
    expiringSoon: expiringSoonRow === undefined ? 0 : readCount(expiringSoonRow, "n"),
    stale: staleRow === undefined ? 0 : readCount(staleRow, "n"),
    lastReceipt: readLastReceipt(db),
    health: memoryHealthOf(db),
    chunkCount,
    lastUpdatedAt,
    lastRebuiltAt,
  };
}

function memoryHealthOf(db: DatabaseSync): { ok: boolean; problems: MemoryHealthProblemView[] } {
  const recordCount = readSingleCount(db, "SELECT count(*) AS n FROM memory_records");
  const recordFtsCount = readSingleCount(db, "SELECT count(*) AS n FROM memory_records_fts");
  const documentCount = readSingleCount(
    db,
    `SELECT count(*) AS n FROM memory_external_documents d
     JOIN memory_external_sources s ON s.id = d.source_id WHERE s.enabled = 1`,
  );
  const externalFtsCount = readSingleCount(db, "SELECT count(*) AS n FROM memory_external_fts");
  const problems: MemoryHealthProblemView[] = [];
  if (recordFtsCount !== recordCount || externalFtsCount !== documentCount) {
    problems.push({ code: "index_stale", count: 1 });
  }
  const sourceErrors = readSingleCount(
    db,
    "SELECT count(*) AS n FROM memory_external_sources WHERE enabled = 1 AND status = 'error'",
  );
  if (sourceErrors > 0) problems.push({ code: "source_error", count: sourceErrors });
  const exportErrors = readSingleCount(db, "SELECT count(*) AS n FROM memory_export_targets WHERE status = 'error'");
  if (exportErrors > 0) problems.push({ code: "export_error", count: exportErrors });
  return { ok: problems.length === 0, problems };
}

function readSingleCount(db: DatabaseSync, sql: string): number {
  const row = db.prepare(sql).get();
  return row === undefined ? 0 : int(row, "n");
}

function maxTimestamp(db: DatabaseSync, sql: string): string | null {
  const row = db.prepare(sql).get();
  if (row === undefined) return null;
  const value = textOrNull(row, "t");
  return value === null || value.length === 0 ? null : value;
}

function newestTimestamp(values: readonly (string | null)[]): string | null {
  let newest: string | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (newest === null || value > newest) newest = value;
  }
  return newest;
}

export function readMemory(
  host: MemoryHost,
  _caller: Caller,
  params: Params<"memory.read">,
): Result<"memory.read"> {
  const record = requireRecord(host.db, params.id);
  return { record: toMemoryRecordView(record) };
}

export function saveMemory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.save">,
): Result<"memory.save"> {
  const { db, dataDir, now } = host;
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryWritable(policy);
  const nowDate = now();
  const nowIso = nowDate.toISOString();
  const summary = normalizeMemorySummary(params.summary);
  if (summary.length === 0) throw new MethodError("invalid_params", "Summary is empty.");
  if (summary.length > MEMORY_SUMMARY_CAP) {
    throw new MethodError("invalid_params", `Summary is at most ${String(MEMORY_SUMMARY_CAP)} characters.`);
  }
  const detail = normalizeDetail(params.detail ?? null);
  const kind = params.kind ?? "fact";
  guardMemoryText({
    summary,
    detail,
    kind,
    untrustedSources: untrustedSourcesForCaller(db, caller),
    checkInstruction: true,
  });
  const scope = resolveSaveScope(db, caller, params);
  const retention = params.retention ?? (params.expiresDays !== undefined ? "volatile" : defaultRetention(kind));
  if (params.expiresDays !== undefined && retention !== "volatile") {
    throw new MethodError("invalid_params", "expiresDays applies only to volatile retention.");
  }
  const expiry = expiryFor({
    retention,
    kind,
    now: nowDate,
    keepDays: memoryKeepDays(db),
    pinned: params.pinned ?? false,
    ...(params.expiresDays === undefined ? {} : { expiresDays: params.expiresDays }),
  });
  let replaced: StoredMemoryRecord | null = null;
  if (params.replaces !== undefined) {
    replaced = requireRecord(db, params.replaces);
  }
  const hints = findMemoryHints(activeInScope(db, scope, nowIso), {
    summary,
    subject: params.subject ?? null,
    ...(params.replaces === undefined ? {} : { excludeId: params.replaces }),
  });
  if (hints.duplicate !== null) {
    return {
      record: toMemoryRecordView(hints.duplicate),
      status: "already_remembered",
      duplicateOf: hints.duplicate.id,
    };
  }

  const warnings: string[] = [];
  const relative = relativeTimeWarning([summary, detail]);
  if (relative !== null) warnings.push(relative);
  if (hints.subjectHeldBy !== null) {
    warnings.push(
      `Subject ${params.subject ?? ""} is already active in ${hints.subjectHeldBy.id}. Run \`classify memory correct ${hints.subjectHeldBy.id}\` if this replaces it.`,
    );
  }
  if (hints.similar !== null) {
    warnings.push(
      `A similar active record exists (${hints.similar.id}). Run \`classify memory correct ${hints.similar.id}\` if this replaces it.`,
    );
  }

  const status = policy.autoActive ? "active" : "pending_review";
  const botId = authorBotId(caller, scope);
  const record = withTransaction(db, () => {
    const inserted = insertMemoryRecord(db, {
      scopeKind: scope.kind,
      scopeRef: scope.ref,
      botId,
      kind,
      subject: params.subject ?? null,
      summary,
      detail,
      tags: params.tags ?? [],
      status,
      retention,
      admission: "auto_safe",
      sourceConversationId: caller.kind === "bot" ? caller.conversationId : null,
      sourceTurnId: caller.kind === "bot" ? caller.turnId : null,
      pinned: params.pinned ?? false,
      expiresAt: expiry.expiresAt,
      reviewDueAt: expiry.reviewDueAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    if (replaced !== null) {
      updateMemoryRecord(db, replaced.id, {
        status: "superseded",
        supersededBy: inserted.id,
        retireReason: "superseded",
        updatedAt: nowIso,
      });
    }
    return inserted;
  });
  mirrorScopes(db, dataDir, scope, replaced);
  if (status === "active" || replaced !== null) noteActiveMemoryWrite(db);
  return {
    record: toMemoryRecordView(record),
    status: status === "active" ? "saved" : "pending_review",
    ...(hints.subjectHeldBy === null ? {} : { subjectHeldBy: hints.subjectHeldBy.id }),
    ...(hints.similar === null ? {} : { similarRecordId: hints.similar.id }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

export function correctMemory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.correct">,
): Result<"memory.correct"> {
  const { db, dataDir, now } = host;
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryWritable(policy);
  if (
    params.summary === undefined &&
    params.subject === undefined &&
    params.tags === undefined &&
    params.detail === undefined &&
    params.kind === undefined &&
    params.retention === undefined &&
    params.scopeKind === undefined &&
    params.scopeRef === undefined &&
    params.pinned === undefined
  ) {
    throw new MethodError("invalid_params", "Nothing to change.");
  }
  const old = requireRecord(db, params.id);
  const nowDate = now();
  const nowIso = nowDate.toISOString();
  const summary = params.summary === undefined ? old.summary : normalizeMemorySummary(params.summary);
  if (summary.length === 0) throw new MethodError("invalid_params", "Summary is empty.");
  if (summary.length > MEMORY_SUMMARY_CAP) {
    throw new MethodError("invalid_params", `Summary is at most ${String(MEMORY_SUMMARY_CAP)} characters.`);
  }
  const detail = params.detail === undefined ? old.detail : normalizeDetail(params.detail);
  const kind = params.kind ?? old.kind;
  guardMemoryText({
    summary,
    detail,
    kind,
    untrustedSources: untrustedSourcesForCaller(db, caller),
    checkInstruction: summary !== old.summary || kind !== old.kind,
  });
  const scope = resolveCorrectScope(db, caller, old, params);
  const retention = params.retention ?? old.retention;
  const oldExpired =
    old.status === "expired" || (old.expiresAt !== null && old.expiresAt <= nowIso);
  const expiry =
    params.retention !== undefined || oldExpired
      ? expiryFor({ retention, kind, now: nowDate, keepDays: memoryKeepDays(db), pinned: params.pinned ?? old.pinned })
      : { expiresAt: old.expiresAt, reviewDueAt: old.reviewDueAt };
  const status = policy.autoActive ? "active" : "pending_review";
  const warnings: string[] = [];
  const relative = relativeTimeWarning([summary, detail]);
  if (relative !== null) warnings.push(relative);

  const { inserted, previous } = withTransaction(db, () => {
    const created = insertMemoryRecord(db, {
      scopeKind: scope.kind,
      scopeRef: scope.ref,
      botId: authorBotId(caller, scope),
      kind,
      subject: params.subject ?? old.subject,
      summary,
      detail,
      tags: params.tags ?? old.tags,
      status,
      retention,
      admission: "auto_safe",
      sourceConversationId: caller.kind === "bot" ? caller.conversationId : old.sourceConversationId,
      sourceTurnId: caller.kind === "bot" ? caller.turnId : old.sourceTurnId,
      pinned: params.pinned ?? old.pinned,
      expiresAt: expiry.expiresAt,
      reviewDueAt: expiry.reviewDueAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const prior = updateMemoryRecord(db, old.id, {
      status: "superseded",
      supersededBy: created.id,
      retireReason: "superseded",
      updatedAt: nowIso,
    });
    if (prior === null) throw new MethodError("not_found", `no memory record ${old.id}`);
    return { inserted: created, previous: prior };
  });
  mirrorScopes(db, dataDir, scope, old);
  noteActiveMemoryWrite(db);
  return {
    record: toMemoryRecordView(inserted),
    previous: toMemoryRecordView(previous),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

export function approveMemory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.approve">,
): Result<"memory.approve"> {
  const { db, dataDir, now } = host;
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryManager(policy, "review memory");
  const record = requireRecord(db, params.id);
  if (record.status !== "pending_review") {
    throw new MethodError("conflict", "Only a pending review memory can be approved.");
  }
  guardMemoryText({
    summary: record.summary,
    detail: record.detail,
    kind: record.kind,
    untrustedSources: [],
    checkInstruction: true,
  });
  const nowIso = now().toISOString();
  const { updated, linked } = withTransaction(db, () => {
    const approved = updateMemoryRecord(db, record.id, {
      status: "active",
      admission: "manual_approved",
      retireReason: null,
      supersededBy: null,
      updatedAt: nowIso,
    });
    if (approved === null) throw new MethodError("not_found", `no memory record ${record.id}`);
    const superseded: StoredMemoryRecord[] = [];
    const links = db
      .prepare(
        `SELECT id, related_record_id FROM memory_consolidation_changes
         WHERE record_id = ? AND applied = 0 AND related_record_id IS NOT NULL`,
      )
      .all(record.id);
    for (const link of links) {
      const relatedId = text(link, "related_record_id");
      const related = getMemoryRecord(db, relatedId);
      if (related === null || related.status !== "active") continue;
      const prior = updateMemoryRecord(db, related.id, {
        status: "superseded",
        supersededBy: approved.id,
        retireReason: "superseded",
        updatedAt: nowIso,
      });
      if (prior !== null) superseded.push(prior);
    }
    db.prepare("UPDATE memory_consolidation_changes SET applied = 1 WHERE record_id = ? AND applied = 0").run(record.id);
    return { updated: approved, linked: superseded };
  });
  mirrorScopes(db, dataDir, { kind: updated.scopeKind, ref: updated.scopeRef });
  for (const prior of linked) mirrorScopes(db, dataDir, { kind: prior.scopeKind, ref: prior.scopeRef });
  noteActiveMemoryWrite(db);
  return { record: toMemoryRecordView(updated) };
}

export function rejectMemory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.reject">,
): Result<"memory.reject"> {
  const { db, dataDir, now } = host;
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryManager(policy, "review memory");
  const record = requireRecord(db, params.id);
  if (record.status !== "pending_review") {
    throw new MethodError("conflict", "Only a pending review memory can be rejected.");
  }
  const updated = updateMemoryRecord(db, record.id, {
    status: "retired",
    retireReason: "user_asked",
    updatedAt: now().toISOString(),
  });
  if (updated === null) throw new MethodError("not_found", `no memory record ${record.id}`);
  mirrorScopes(db, dataDir, { kind: updated.scopeKind, ref: updated.scopeRef });
  return { record: toMemoryRecordView(updated) };
}

export function retireMemory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.retire">,
): Result<"memory.retire"> {
  const { db, dataDir, now } = host;
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryLifecycle(policy, "retire");
  const record = requireRecord(db, params.id);
  if (record.status === "superseded") {
    throw new MethodError("conflict", "A superseded memory cannot be retired.");
  }
  const updated = updateMemoryRecord(db, record.id, {
    status: "retired",
    retireReason: params.reason,
    updatedAt: now().toISOString(),
  });
  if (updated === null) throw new MethodError("not_found", `no memory record ${record.id}`);
  mirrorScopes(db, dataDir, { kind: updated.scopeKind, ref: updated.scopeRef });
  noteActiveMemoryWrite(db);
  return { record: toMemoryRecordView(updated) };
}

export function restoreMemory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.restore">,
): Result<"memory.restore"> {
  const { db, dataDir, now } = host;
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryLifecycle(policy, "restore");
  const nowIso = now().toISOString();
  const record = requireRecord(db, params.id);
  const expired =
    record.status === "expired" || (record.expiresAt !== null && record.expiresAt <= nowIso);
  if (record.status !== "retired" && !expired) {
    throw new MethodError("conflict", "Only a retired or expired memory can be restored.");
  }
  if (record.status === "superseded") {
    throw new MethodError("conflict", "A superseded memory cannot be restored.");
  }
  guardMemoryText({
    summary: record.summary,
    detail: record.detail,
    kind: record.kind,
    untrustedSources: [],
    checkInstruction: true,
  });
  const updated = updateMemoryRecord(db, record.id, {
    status: "active",
    retireReason: null,
    supersededBy: null,
    expiresAt: expired ? null : record.expiresAt,
    updatedAt: nowIso,
  });
  if (updated === null) throw new MethodError("not_found", `no memory record ${record.id}`);
  mirrorScopes(db, dataDir, { kind: updated.scopeKind, ref: updated.scopeRef });
  noteActiveMemoryWrite(db);
  return { record: toMemoryRecordView(updated) };
}

export function reindexMemory(
  host: MemoryHost,
  caller: Caller,
): Result<"memory.reindex"> {
  const { db, dataDir, now } = host;
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryManager(policy, "reindex memory");
  const nowIso = now().toISOString();
  const imported = importAllLegacyBotMemories(db, dataDir, { now: nowIso });
  const indexed = reindexMemoryRecords(db);
  reindexExternalFts(db);
  const bots = db.prepare("SELECT id FROM bots WHERE archived_at IS NULL ORDER BY id ASC").all();
  let mirrored = 0;
  for (const row of bots) {
    mirrorBotMemoryFiles(db, dataDir, text(row, "id"));
    mirrored += 1;
  }
  writeMemoryLastRebuiltAt(db, nowIso);
  return {
    imported: imported.importedActive + imported.importedSuperseded,
    mirrored,
    indexed,
    rebuiltAt: nowIso,
  };
}

export function recallMemory(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.recall">,
): Result<"memory.recall"> {
  const { db, dataDir, now } = host;
  const policy = memoryCallerPolicy(db, caller);
  const folder = caller.kind === "bot" ? botFolder(dataDir, caller.botId) : undefined;
  const allowlist = memoryAllowlist(db, caller, policy, params.scope, folder === undefined ? {} : { folder });
  const limit = params.limit ?? 5;
  const result = selectMemoryRecall(db, {
    query: params.query,
    allowlist,
    ...(params.kind === undefined ? {} : { kinds: [params.kind] }),
    limit,
    externalLimit: limit,
    now: now().toISOString(),
  });
  const external = result.externalSelected.map((entry) => ({
    id: entry.chunk.id,
    sourceId: entry.chunk.sourceId,
    sourceLabel: entry.chunk.sourceLabel,
    sourceKind: entry.chunk.sourceKind as MemoryExternalKindView,
    relPath: entry.chunk.relPath,
    heading: entry.chunk.heading,
    mtime: entry.chunk.mtime,
    excerpt: externalExcerpt(entry.chunk.content, 300),
    lastSyncedAt: entry.chunk.lastSyncedAt,
  }));
  return {
    records: result.selected.map((entry) => toMemoryRecordSummary(entry.record)),
    ...(external.length === 0 ? {} : { external }),
  };
}

function toMemoryRecordSummary(record: StoredMemoryRecord): MemoryRecordSummaryView {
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

function toMemoryRecordView(record: StoredMemoryRecord): MemoryRecordView {
  return {
    ...toMemoryRecordSummary(record),
    detail: record.detail,
    sourceConversationId: record.sourceConversationId,
    sourceTurnId: record.sourceTurnId,
  };
}

function refuseWorker(policy: MemoryCallerPolicy): void {
  if (policy.kind === "worker") throw new MethodError("forbidden", WORKER_REFUSAL);
}

function requireRecord(db: DatabaseSync, id: string): StoredMemoryRecord {
  const record = getMemoryRecord(db, id);
  if (record === null) throw new MethodError("not_found", `no memory record ${id}`);
  return record;
}

function normalizeDetail(detail: string | null): string | null {
  if (detail === null) return null;
  if (detail.trim().length === 0) throw new MethodError("invalid_params", "Detail is empty.");
  if (detail.length > MEMORY_DETAIL_CAP) {
    throw new MethodError("invalid_params", `Detail is at most ${String(MEMORY_DETAIL_CAP)} characters.`);
  }
  return detail;
}

function untrustedSourcesForCaller(db: DatabaseSync, caller: Caller): string[] {
  if (caller.kind !== "bot") return [];
  return untrustedText(db, caller.botId, caller.turnId);
}

function authorBotId(caller: Caller, scope: MemoryScopeEntry): string | null {
  if (caller.kind === "bot") return caller.botId;
  return scope.kind === "bot" ? scope.ref : null;
}

function activeInScope(db: DatabaseSync, scope: MemoryScopeEntry, nowIso: string): StoredMemoryRecord[] {
  return listMemoryRecords(db, { scopeKind: scope.kind, scopeRef: scope.ref, status: "active" }).filter(
    (record) => record.expiresAt === null || record.expiresAt > nowIso,
  );
}

function mirrorScopes(
  db: DatabaseSync,
  dataDir: string,
  scope: MemoryScopeEntry,
  other?: StoredMemoryRecord | null,
): void {
  const refs = new Set<string>();
  if (scope.kind === "bot") refs.add(scope.ref);
  if (other !== undefined && other !== null && other.scopeKind === "bot") refs.add(other.scopeRef);
  for (const botId of refs) mirrorBotMemoryFiles(db, dataDir, botId);
}

function encodeCursor(cursor: MemoryRecordCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string): MemoryRecordCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new MethodError("invalid_params", "The cursor is not valid.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new MethodError("invalid_params", "The cursor is not valid.");
  }
  const updatedAt = (parsed as Record<string, unknown>)["updatedAt"];
  const id = (parsed as Record<string, unknown>)["id"];
  if (typeof updatedAt !== "string" || updatedAt.length === 0 || typeof id !== "string" || id.length === 0) {
    throw new MethodError("invalid_params", "The cursor is not valid.");
  }
  return { updatedAt, id };
}

function readCount(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

function readLastReceipt(db: DatabaseSync): MemoryPrefetchReceiptSummaryView | null {
  const row = db
    .prepare(
      `SELECT id, turn_id, bot_id, trigger, selected_ids_json, rendered_ids_json, created_at
       FROM memory_prefetch_receipts
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    )
    .get();
  if (row === undefined) return null;
  return {
    id: text(row, "id"),
    turnId: text(row, "turn_id"),
    botId: text(row, "bot_id"),
    trigger: text(row, "trigger"),
    selected: stringArrayLength(json(row, "selected_ids_json")),
    rendered: stringArrayLength(json(row, "rendered_ids_json")),
    createdAt: text(row, "created_at"),
  };
}

function stringArrayLength(value: unknown): number {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").length : 0;
}
