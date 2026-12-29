import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import type { MemoryScopeEntry } from "./records.js";

export const PREFETCH_RECEIPT_CAP = 500;

export interface PrefetchReceiptInput {
  readonly turnId: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly trigger: string;
  readonly querySha256: string;
  readonly allowlist: readonly MemoryScopeEntry[];
  readonly projectStatus: "resolved" | "outside_repo" | "ambiguous_remote";
  readonly selectedIds: readonly string[];
  readonly renderedIds: readonly string[];
  readonly externalSelectedIds?: readonly string[];
  readonly externalRenderedIds?: readonly string[];
  readonly exclusions: Readonly<Record<string, number>>;
  readonly createdAt: string;
}

function newPrefetchReceiptId(): string {
  return `rcp_${randomBytes(8).toString("hex")}`;
}

export function savePrefetchReceipt(db: DatabaseSync, input: PrefetchReceiptInput): string {
  const id = newPrefetchReceiptId();
  const allowlist = input.allowlist.map((entry) => ({ scopeKind: entry.kind, scopeRef: entry.ref }));
  const exclusions = Object.fromEntries(
    Object.entries(input.exclusions)
      .filter(([, count]) => typeof count === "number" && Number.isFinite(count) && count > 0)
      .sort((left, right) => left[0].localeCompare(right[0])),
  );
  withTransaction(db, () => {
    db.prepare("DELETE FROM memory_prefetch_receipts WHERE turn_id = ?").run(input.turnId);
    db.prepare(
      `INSERT INTO memory_prefetch_receipts (
         id, turn_id, conversation_id, bot_id, trigger, query_sha256, allowlist_json, project_status,
         selected_ids_json, rendered_ids_json, external_selected_ids_json, external_rendered_ids_json,
         exclusions_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.turnId,
      input.conversationId,
      input.botId,
      input.trigger,
      input.querySha256,
      JSON.stringify(allowlist),
      input.projectStatus,
      JSON.stringify(input.selectedIds),
      JSON.stringify(input.renderedIds),
      JSON.stringify(input.externalSelectedIds ?? []),
      JSON.stringify(input.externalRenderedIds ?? []),
      JSON.stringify(exclusions),
      input.createdAt,
    );
    prunePrefetchReceipts(db);
  });
  return id;
}

export function prunePrefetchReceipts(db: DatabaseSync, cap = PREFETCH_RECEIPT_CAP): number {
  const result = db
    .prepare(
      `DELETE FROM memory_prefetch_receipts
       WHERE rowid NOT IN (
         SELECT rowid FROM memory_prefetch_receipts ORDER BY created_at DESC, rowid DESC LIMIT ?
       )`,
    )
    .run(cap);
  return Number(result.changes);
}
