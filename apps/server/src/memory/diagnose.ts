import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Params, Result } from "@chaeyn/classify-protocol";
import { jsonOrNull, text } from "../db/rows.js";
import { botFolder } from "../permissions/paths.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { memoryAllowlist, memoryCallerPolicy } from "./policy.js";
import { getMemoryRecord, type MemoryRecord, type MemoryScopeEntry } from "./records.js";
import { selectMemoryRecall, type MemoryRecallResult } from "./selector.js";

export interface DiagnoseHost {
  readonly db: DatabaseSync;
  readonly now: () => Date;
  readonly dataDir?: string;
}

interface PrefetchReceipt {
  readonly id: string;
  readonly turnId: string;
  readonly botId: string;
  readonly trigger: string;
  readonly querySha256: string;
  readonly allowlist: readonly MemoryScopeEntry[];
  readonly selectedIds: readonly string[];
  readonly renderedIds: readonly string[];
  readonly exclusions: Record<string, number>;
}

export function diagnoseMemory(
  host: DiagnoseHost,
  caller: Caller,
  params: Params<"memory.diagnose">,
): Result<"memory.diagnose"> {
  const { db } = host;
  const policy = memoryCallerPolicy(db, caller);
  const nowIso = host.now().toISOString();
  const folder = host.dataDir !== undefined && caller.kind === "bot" ? botFolder(host.dataDir, caller.botId) : undefined;
  const allowlist = memoryAllowlist(db, caller, policy, undefined, folder === undefined ? {} : { folder });
  const receipt = params.turn === undefined ? null : readReceipt(db, params.turn);

  if (receipt !== null && params.id !== undefined) {
    return diagnoseRecordInReceipt(db, receipt, params.id, allowlist, nowIso);
  }
  if (receipt !== null && params.query !== undefined) {
    if (sha256Hex(params.query) === receipt.querySha256) return diagnoseReceiptQuery(receipt);
    return diagnoseQuery(db, params.query, allowlist, nowIso);
  }
  if (receipt !== null) return diagnoseReceiptQuery(receipt);
  if (params.id !== undefined && params.query !== undefined) {
    return diagnoseRecordWithQuery(db, params.id, params.query, allowlist, nowIso);
  }
  if (params.id !== undefined) return diagnoseRecord(db, params.id, allowlist, nowIso);
  if (params.query !== undefined) return diagnoseQuery(db, params.query, allowlist, nowIso);
  if (params.turn !== undefined) return { lastProvenStage: "none", exclusionReason: "no_receipt" };
  return { lastProvenStage: "none" };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function diagnoseRecordInReceipt(
  db: DatabaseSync,
  receipt: PrefetchReceipt,
  id: string,
  fallbackAllowlist: readonly MemoryScopeEntry[],
  nowIso: string,
): Result<"memory.diagnose"> {
  const record = getMemoryRecord(db, id);
  if (record === null) throw new MethodError("not_found", `no memory record ${id}`);
  if (receipt.renderedIds.includes(id)) {
    return { lastProvenStage: "rendered", recordId: id, receiptId: receipt.id };
  }
  if (receipt.selectedIds.includes(id)) {
    return { lastProvenStage: "selected", exclusionReason: "not_rendered", recordId: id, receiptId: receipt.id };
  }
  const allowlist = receipt.allowlist.length > 0 ? receipt.allowlist : fallbackAllowlist;
  const reason = recordExclusionReason(db, record, allowlist, nowIso) ?? "not_selected";
  if (record.status === "pending_review") {
    return { lastProvenStage: "pending", exclusionReason: reason, recordId: id, receiptId: receipt.id };
  }
  return { lastProvenStage: "stored", exclusionReason: reason, recordId: id, receiptId: receipt.id };
}

function diagnoseReceiptQuery(receipt: PrefetchReceipt): Result<"memory.diagnose"> {
  if (receipt.renderedIds.length > 0) {
    return { lastProvenStage: "rendered", recordId: receipt.renderedIds[0] ?? "", receiptId: receipt.id };
  }
  if (receipt.selectedIds.length > 0) {
    return {
      lastProvenStage: "selected",
      exclusionReason: "not_rendered",
      recordId: receipt.selectedIds[0] ?? "",
      receiptId: receipt.id,
    };
  }
  const summary = summarizeExclusions(receipt.exclusions);
  if (summary !== null) return { lastProvenStage: "stored", exclusionReason: summary, receiptId: receipt.id };
  return { lastProvenStage: "none", exclusionReason: "no_records", receiptId: receipt.id };
}

function diagnoseRecord(
  db: DatabaseSync,
  id: string,
  allowlist: readonly MemoryScopeEntry[],
  nowIso: string,
): Result<"memory.diagnose"> {
  const record = getMemoryRecord(db, id);
  if (record === null) throw new MethodError("not_found", `no memory record ${id}`);
  const reason = recordExclusionReason(db, record, allowlist, nowIso);
  if (record.status === "pending_review") {
    return { lastProvenStage: "pending", exclusionReason: reason ?? "pending_review", recordId: id };
  }
  if (reason === null) return { lastProvenStage: "eligible", recordId: id };
  return { lastProvenStage: "stored", exclusionReason: reason, recordId: id };
}

function diagnoseRecordWithQuery(
  db: DatabaseSync,
  id: string,
  query: string,
  allowlist: readonly MemoryScopeEntry[],
  nowIso: string,
): Result<"memory.diagnose"> {
  const record = getMemoryRecord(db, id);
  if (record === null) throw new MethodError("not_found", `no memory record ${id}`);
  const result = selectMemoryRecall(db, { query, allowlist, limit: 10, now: nowIso });
  if (result.selected.some((entry) => entry.record.id === id)) {
    return { lastProvenStage: "selected", recordId: id };
  }
  if (result.rendered.renderedIds.includes(id)) {
    return { lastProvenStage: "selected", recordId: id };
  }
  const reason = recordExclusionReason(db, record, allowlist, nowIso);
  if (record.status === "pending_review") {
    return { lastProvenStage: "pending", exclusionReason: reason ?? "pending_review", recordId: id };
  }
  if (reason !== null) return { lastProvenStage: "stored", exclusionReason: reason, recordId: id };
  return { lastProvenStage: "eligible", exclusionReason: "not_matched", recordId: id };
}

function diagnoseQuery(
  db: DatabaseSync,
  query: string,
  allowlist: readonly MemoryScopeEntry[],
  nowIso: string,
): Result<"memory.diagnose"> {
  const result = selectMemoryRecall(db, { query, allowlist, limit: 10, now: nowIso });
  return stageOfQueryResult(result);
}

function stageOfQueryResult(result: MemoryRecallResult): Result<"memory.diagnose"> {
  const first = result.selected[0];
  if (first !== undefined) {
    return { lastProvenStage: "selected", recordId: first.record.id };
  }
  if (result.totalRecords === 0) return { lastProvenStage: "none", exclusionReason: "no_records" };
  if (result.eligibleCount === 0) {
    return {
      lastProvenStage: "stored",
      exclusionReason: summarizeExclusions(result.exclusions) ?? "no_eligible_records",
    };
  }
  return { lastProvenStage: "eligible", exclusionReason: "not_matched" };
}

function recordExclusionReason(
  db: DatabaseSync,
  record: MemoryRecord,
  allowlist: readonly MemoryScopeEntry[],
  nowIso: string,
): string | null {
  if (!scopeAllowed(record, allowlist)) return "scope_mismatch";
  if (record.status === "pending_review") return "pending_review";
  if (record.status === "retired") return "retired";
  if (record.status === "superseded") return "superseded";
  if (record.status === "expired" || (record.expiresAt !== null && record.expiresAt <= nowIso)) return "expired";
  if (record.subject !== null && shadowedBySubject(db, record)) return "subject_superseded";
  return null;
}

function scopeAllowed(record: MemoryRecord, allowlist: readonly MemoryScopeEntry[]): boolean {
  return allowlist.some((entry) => entry.kind === record.scopeKind && entry.ref === record.scopeRef);
}

function shadowedBySubject(db: DatabaseSync, record: MemoryRecord): boolean {
  if (record.subject === null) return false;
  const competing = db
    .prepare(
      `SELECT id, created_at, updated_at FROM memory_records
       WHERE scope_kind = ? AND scope_ref = ? AND subject = ? AND status NOT IN ('pending_review', 'retired')`,
    )
    .all(record.scopeKind, record.scopeRef, record.subject);
  if (competing.length <= 1) return false;
  const ordered = [...competing].sort((left, right) => {
    const created = compareTimeDesc(text(left, "created_at"), text(right, "created_at"));
    if (created !== 0) return created;
    const updated = compareTimeDesc(text(left, "updated_at"), text(right, "updated_at"));
    if (updated !== 0) return updated;
    return text(right, "id").localeCompare(text(left, "id"));
  });
  const first = ordered[0];
  return first !== undefined && text(first, "id") !== record.id;
}

function compareTimeDesc(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? 1 : -1;
}

function summarizeExclusions(exclusions: Record<string, number>): string | null {
  const entries = Object.entries(exclusions)
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  if (entries.length === 0) return null;
  return entries
    .map(([reason, count]) => `${reason}=${String(count)}`)
    .join(",")
    .slice(0, 200);
}

function readReceipt(db: DatabaseSync, turnId: string): PrefetchReceipt | null {
  const row = db
    .prepare(
      `SELECT id, turn_id, bot_id, trigger, query_sha256, allowlist_json, selected_ids_json,
              rendered_ids_json, exclusions_json
       FROM memory_prefetch_receipts
       WHERE turn_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    )
    .get(turnId);
  if (row === undefined) return null;
  return {
    id: text(row, "id"),
    turnId: text(row, "turn_id"),
    botId: text(row, "bot_id"),
    trigger: text(row, "trigger"),
    querySha256: text(row, "query_sha256"),
    allowlist: parseAllowlist(jsonOrNull(row, "allowlist_json")),
    selectedIds: parseIds(jsonOrNull(row, "selected_ids_json")),
    renderedIds: parseIds(jsonOrNull(row, "rendered_ids_json")),
    exclusions: parseExclusions(jsonOrNull(row, "exclusions_json")),
  };
}

function parseAllowlist(value: unknown): MemoryScopeEntry[] {
  if (!Array.isArray(value)) return [];
  const out: MemoryScopeEntry[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const kind = record["scopeKind"] ?? record["kind"];
    const ref = record["scopeRef"] ?? record["ref"];
    if (
      (kind === "global" || kind === "bot" || kind === "team" || kind === "project") &&
      typeof ref === "string" &&
      ref.length > 0
    ) {
      out.push({ kind, ref });
    }
  }
  return out;
}

function parseIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function parseExclusions(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, count] of Object.entries(value)) {
    if (typeof count === "number" && Number.isFinite(count) && count > 0) out[key] = count;
  }
  return out;
}

