import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isPlainObject } from "@chaeyn/maru-protocol";
import { appendEvent } from "../db/database.js";
import { int, json, jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { approvalBinding, canonicalJson } from "../permissions/canonical.js";
import { displayTokenValues, withoutTokenArguments } from "../tools/token-args.js";
import { approvalExpiry } from "./store.js";

export interface PreviewMatch {
  readonly id: string;
  readonly address: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly plan: unknown;
  readonly planMatches: boolean;
  readonly approvedAt: string | null;
  readonly approvalId: string | null;
}

export interface RecordPreviewInput {
  readonly botId: string;
  readonly conversationId: string;
  readonly address: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly plan: unknown;
  readonly approved: boolean;
  readonly approvalId: string | null;
  readonly now: string;
}

export function previewBindingFor(
  address: string,
  tool: string,
  args: Readonly<Record<string, unknown>>,
): string {
  return approvalBinding({ address, tool, arguments: withoutTokenArguments(args) });
}

export function previewPlanMatches(plan: unknown, args: Readonly<Record<string, unknown>>): boolean {
  if (plan === null || plan === undefined) return true;
  if (!isPlainObject(plan)) return false;
  return canonicalJson(withoutTokenArguments(plan)) === canonicalJson(withoutTokenArguments(args));
}

export function recordPreview(db: DatabaseSync, input: RecordPreviewInput): string {
  const id = randomUUID();
  const binding = previewBindingFor(input.address, input.tool, input.arguments);
  const plan = input.plan === null || input.plan === undefined ? null : JSON.stringify(displayTokenValues(input.plan));
  const expiresAt = approvalExpiry(db, input.botId, input.now);
  db.prepare(
    `INSERT INTO connector_previews (
      id, bot_id, conversation_id, address, tool, binding, arguments, plan, plan_matches,
      approved_at, approval_id, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.botId,
    input.conversationId,
    input.address,
    input.tool,
    binding,
    JSON.stringify(displayTokenValues(input.arguments)),
    plan,
    previewPlanMatches(input.plan, input.arguments) ? 1 : 0,
    input.approved ? input.now : null,
    input.approvalId,
    input.now,
    expiresAt,
  );
  db.prepare("DELETE FROM connector_previews WHERE expires_at <= ?").run(input.now);
  return id;
}

export function findPreview(
  db: DatabaseSync,
  input: {
    readonly conversationId: string;
    readonly address: string;
    readonly tool: string;
    readonly binding: string;
    readonly now: string;
  },
): PreviewMatch | null {
  const row = db
    .prepare(
      `SELECT * FROM connector_previews
       WHERE conversation_id = ? AND address = ? AND tool = ? AND binding = ? AND expires_at > ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get(input.conversationId, input.address, input.tool, input.binding, input.now);
  if (row === undefined) return null;
  return toPreview(row);
}

export function markPreviewApproved(
  db: DatabaseSync,
  id: string,
  approvalId: string | null,
  now: string,
): void {
  db.prepare(
    "UPDATE connector_previews SET approved_at = ?, approval_id = ? WHERE id = ? AND approved_at IS NULL",
  ).run(now, approvalId, id);
}

export function markApprovalPreview(db: DatabaseSync, id: string, now: string): void {
  const updated = db.prepare("UPDATE approvals SET preview_only = 1 WHERE id = ? AND preview_only = 0").run(id);
  if (Number(updated.changes) === 0) return;
  appendEvent(db, { type: "approval", ref: id, createdAt: now });
}

function toPreview(row: Row): PreviewMatch {
  const args = json(row, "arguments");
  return {
    id: text(row, "id"),
    address: text(row, "address"),
    tool: text(row, "tool"),
    arguments: isPlainObject(args) ? args : {},
    plan: jsonOrNull(row, "plan"),
    planMatches: int(row, "plan_matches") === 1,
    approvedAt: textOrNull(row, "approved_at"),
    approvalId: textOrNull(row, "approval_id"),
  };
}

export { displayTokenArguments };