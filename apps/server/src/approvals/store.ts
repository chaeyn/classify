import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { APPROVAL_MINUTES_DEFAULT, parse, type Approval, type DraftPreview, draftPreview } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { readBot } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { writeTurnNotice } from "../loop/notice.js";
import { MethodError } from "../protocol/errors.js";
import type { Hub } from "../protocol/hub.js";
import { Cancelled } from "../providers/index.js";
import { markRunDismissed } from "../conversations/run-card.js";
import { writeAudit } from "./audit.js";
import { listenTurnEnd } from "./token.js";

const WAITING_STATUS = "Waiting for approval";

type ApprovalAnswer = "allow" | "deny" | "expire";

type ApprovalDecision = "allow-once" | "deny" | "send" | "discard";

interface ApprovalRequestBase {
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly now: string;
  readonly botId: string;
  readonly conversationId: string;
  readonly turnId: string;
  readonly tool: string;
  readonly summary: string;
  readonly detail: string;
  readonly observed?: unknown;
  readonly actor: string;
  readonly signal?: AbortSignal;
  readonly binding?: string;
  readonly recheck?: () => Promise<boolean>;
  readonly onCreated?: (id: string) => void;
}

type ApprovalRequest = ApprovalRequestBase &
  ({ readonly kind?: "ask" } | { readonly kind: "draft"; readonly preview: DraftPreview });

interface Settler {
  allow(): void;
  deny(): void;
  expire(): void;
}

const waiters = new Map<string, Settler>();
const rechecks = new Map<string, () => Promise<boolean>>();

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted;
}

export function requestApproval(input: ApprovalRequest): Promise<ApprovalAnswer> {
  const signal = input.signal;
  if (isAborted(signal)) return Promise.reject(new Cancelled());
  const id = randomUUID();
  const expiresAt = approvalExpiry(input.db, input.botId, input.now);
  let resolveAnswer: (answer: ApprovalAnswer) => void = () => undefined;
  const promise = new Promise<ApprovalAnswer>((resolve) => {
    resolveAnswer = resolve;
  });

  let settled = false;
  const finish = (run: () => void): void => {
    if (settled) return;
    settled = true;
    waiters.delete(id);
    rechecks.delete(id);
    run();
  };
  const settler: Settler = {
    allow: () => {
      finish(() => {
        resolveAnswer("allow");
      });
    },
    deny: () => {
      finish(() => {
        resolveAnswer("deny");
      });
    },
    expire: () => {
      finish(() => {
        resolveAnswer("expire");
      });
    },
  };
  waiters.set(id, settler);
  if (input.recheck !== undefined) rechecks.set(id, input.recheck);

  const onStop = (): void => {
    conclude(input.db, input.hub, id, "deny", input.botId, new Date().toISOString(), `bot:${input.botId}`, "tool.deny");
  };
  let stopListening = (): void => undefined;
  const onAbort = (): void => {
    onStop();
  };

  const delay = Math.max(0, Date.parse(expiresAt) - Date.now());
  const timer = setTimeout(() => {
    try {
      expireDue(input.db, input.hub, new Date().toISOString());
    } catch (error) {
      if (!databaseClosed(error)) throw error;
    }
  }, delay);
  timer.unref();

  try {
    const kind = input.kind === "draft" ? "draft" : "ask";
    const preview = input.kind === "draft" ? JSON.stringify(input.preview) : null;
    const observed = input.observed === undefined || input.observed === null ? null : JSON.stringify(input.observed);
    withTransaction(input.db, () => {
      input.db
        .prepare(
          `INSERT INTO approvals (
            id, bot_id, conversation_id, tool, summary, detail, status, created_at, expires_at, decided_by, decided_at, binding, kind, preview, observed
          ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.botId,
          input.conversationId,
          clipTool(input.tool),
          clipSummary(input.summary),
          clipDetail(input.detail),
          input.now,
          expiresAt,
          input.binding ?? null,
          kind,
          preview,
          observed,
        );
      appendEvent(input.db, { type: "approval", ref: id, createdAt: input.now });
      writeAudit(input.db, input.now, input.actor, "tool.ask", `${id} ${clipTool(input.tool)}`);
    });
  } catch (error) {
    clearTimeout(timer);
    stopListening();
    signal?.removeEventListener("abort", onAbort);
    waiters.delete(id);
    rechecks.delete(id);
    throw error;
  }
  input.onCreated?.(id);

  stopListening = listenTurnEnd(input.turnId, onStop);
  signal?.addEventListener("abort", onAbort, { once: true });
  if (isAborted(signal)) onStop();
  markWaiting(input.db, input.hub, input.turnId, input.now, true);
  input.hub.flush();

  return promise.finally(() => {
    clearTimeout(timer);
    stopListening();
    signal?.removeEventListener("abort", onAbort);
    markWaiting(input.db, input.hub, input.turnId, input.now, false);
  });
}

export function approvalExpiry(db: DatabaseSync, botId: string, now: string): string {
  const minutes = readBot(db, botId)?.approvalMinutes ?? APPROVAL_MINUTES_DEFAULT;
  return new Date(Date.parse(now) + minutes * 60_000).toISOString();
}

export function listApprovals(db: DatabaseSync, hub: Hub, now: string): Approval[] {
  expireDue(db, hub, now);
  return db
    .prepare("SELECT * FROM approvals ORDER BY expires_at, id")
    .all()
    .map((row) => toApproval(row));
}

export function resolveApproval(
  db: DatabaseSync,
  hub: Hub,
  id: string,
  decision: ApprovalDecision,
  decidedBy: string,
  actor: string,
  now: string,
): Approval {
  return resolveApprovalResult(db, hub, id, decision, decidedBy, actor, now).approval;
}

export function resolveApprovalResult(
  db: DatabaseSync,
  hub: Hub,
  id: string,
  decision: ApprovalDecision,
  decidedBy: string,
  actor: string,
  now: string,
): { readonly approval: Approval; readonly applied: boolean } {
  const existing = readRow(db, id);
  if (existing === null) throw new MethodError("not_found", `no approval ${id}`);
  if (text(existing, "status") !== "pending") return { approval: toApproval(existing), applied: false };
  if (!decisionFits(text(existing, "kind"), decision)) {
    throw new MethodError("invalid_params", "that decision does not match this approval");
  }
  const status = decision === "send" || decision === "allow-once" ? "allow-once" : "deny";
  const applied = conclude(db, hub, id, status, decidedBy, now, actor, auditAction(decision));
  const stored = readRow(db, id);
  if (stored === null) throw new MethodError("not_found", `no approval ${id}`);
  if (text(stored, "status") === "pending") throw new MethodError("unavailable", "the approval could not be saved");
  return { approval: toApproval(stored), applied };
}

export function expireDue(db: DatabaseSync, hub: Hub, now: string): number {
  const due = db.prepare("SELECT id, bot_id, tool FROM approvals WHERE status = 'pending' AND expires_at <= ?").all(now);
  let count = 0;
  for (const row of due) {
    const id = text(row, "id");
    const botId = text(row, "bot_id");
    const tool = text(row, "tool");
    if (conclude(db, hub, id, "deny", null, now, `bot:${botId}`, "tool.expire", `${id} ${tool}`)) count += 1;
  }
  return count;
}

export async function allowCleared(db: DatabaseSync, hub: Hub, now: string): Promise<number> {
  let count = 0;
  for (const [id, recheck] of [...rechecks]) {
    const row = readRow(db, id);
    if (row === null || text(row, "status") !== "pending") continue;
    const cleared = await recheck().catch(() => false);
    if (cleared && conclude(db, hub, id, "allow-once", null, now, `bot:${text(row, "bot_id")}`, "tool.allow")) count += 1;
  }
  return count;
}

export function denyAllPending(db: DatabaseSync, now: string): number {
  const rows = db.prepare("SELECT id, bot_id, tool FROM approvals WHERE status = 'pending'").all();
  let count = 0;
  for (const row of rows) {
    const id = text(row, "id");
    const botId = text(row, "bot_id");
    const tool = text(row, "tool");
    if (conclude(db, null, id, "deny", botId, now, `bot:${botId}`, "tool.deny", `${id} ${tool}`)) count += 1;
  }
  return count;
}

export function readApproval(db: DatabaseSync, id: string): Approval | null {
  const row = readRow(db, id);
  return row === null ? null : toApproval(row);
}

function conclude(
  db: DatabaseSync,
  hub: Hub | null,
  id: string,
  decision: "allow-once" | "deny",
  decidedBy: string | null,
  now: string,
  actor: string,
  action: string,
  target?: string,
): boolean {
  let won: boolean;
  try {
    won = withTransaction(db, () => {
      const updated = db
        .prepare(
          "UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
        )
        .run(decision, decidedBy, now, id);
      if (Number(updated.changes) === 0) return false;
      appendEvent(db, { type: "approval", ref: id, createdAt: now });
      const tool = target ?? auditTarget(db, id);
      writeAudit(db, now, actor, action, tool);
      if (decision === "deny") markRunDismissed(db, id, now);
      if (action === "tool.expire") noteExpired(db, id, now);
      return true;
    });
  } catch {
    return false;
  }
  if (!won) return false;
  const waiter = waiters.get(id);
  if (decision === "allow-once") waiter?.allow();
  else if (decidedBy === null) waiter?.expire();
  else waiter?.deny();
  hub?.flush();
  return true;
}

function noteExpired(db: DatabaseSync, id: string, now: string): void {
  const row = db
    .prepare(
      `SELECT approvals.conversation_id, approvals.summary, approvals.created_at, approvals.expires_at, bots.name
       FROM approvals JOIN bots ON bots.id = approvals.bot_id WHERE approvals.id = ?`,
    )
    .get(id);
  if (row === undefined) return;
  const conversationId = text(row, "conversation_id");
  const minutes = Math.max(1, Math.round((Date.parse(text(row, "expires_at")) - Date.parse(text(row, "created_at"))) / 60_000));
  const messageId = randomUUID();
  insertMessage(db, {
    id: messageId,
    conversationId,
    kind: "event",
    authorBotId: null,
    turnId: null,
    text: `Approval expired after ${String(minutes)} min with no answer: ${text(row, "summary")}. Nothing ran. Reply to ${text(row, "name")} to try again.`,
    data: { type: "approval-expired" },
    createdAt: now,
    unread: true,
  });
  appendEvent(db, { type: "message", ref: messageId, createdAt: now });
  writeTurnNotice(db, conversationId, messageId, now);
}

function auditTarget(db: DatabaseSync, id: string): string {
  const row = readRow(db, id);
  if (row === null) return id;
  return `${id} ${text(row, "tool")}`;
}

function readRow(db: DatabaseSync, id: string): Row | null {
  const row = db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
  return row === undefined ? null : row;
}

function decisionFits(kind: string, decision: ApprovalDecision): boolean {
  if (kind === "draft") return decision === "send" || decision === "discard";
  if (kind === "ask" || kind === "run") return decision === "allow-once" || decision === "deny";
  return false;
}

function auditAction(decision: ApprovalDecision): string {
  switch (decision) {
    case "allow-once":
      return "tool.allow-once";
    case "deny":
      return "tool.deny";
    case "send":
      return "tool.send";
    case "discard":
      return "tool.discard";
    default:
      return unreachable(decision);
  }
}

function unreachable(value: never): never {
  throw new Error(`unhandled decision ${String(value)}`);
}

function toApproval(row: Row): Approval {
  const status = text(row, "status");
  const decidedBy = textOrNull(row, "decided_by");
  let state: Approval["state"];
  if (status === "pending") state = "pending";
  else if (status === "allow-once") state = "allowed";
  else if (status === "deny" && decidedBy === null) state = "expired";
  else state = "denied";
  const base = {
    id: text(row, "id"),
    bot: text(row, "bot_id"),
    conversation: text(row, "conversation_id"),
    tool: clipTool(text(row, "tool")),
    summary: text(row, "summary"),
    detail: textOrNull(row, "detail") ?? "",
    createdAt: text(row, "created_at"),
    expiresAt: text(row, "expires_at"),
    state,
    decidedBy,
    decidedAt: textOrNull(row, "decided_at"),
  };
  const kind = text(row, "kind");
  if (kind === "ask") return { kind, ...base };
  if (kind === "run") return { kind, ...base, command: runCommand(row), binding: runBinding(row) };
  if (kind !== "draft") throw new Error(`unknown approval kind ${kind}`);
  const previewOnly = int(row, "preview_only") === 1;
  const edited = int(row, "edited") === 1;
  const observed = jsonOrNull(row, "observed");
  return {
    kind,
    ...base,
    preview: readPreview(row),
    ...(previewOnly ? { previewOnly: true } : {}),
    ...(edited ? { edited: true } : {}),
    ...(observed === null ? {} : { observed }),
  };
}

function runCommand(row: Row): string {
  const command = textOrNull(row, "detail") ?? "";
  if (command.length === 0 || command.length > 4000) throw new Error("run approval has no command");
  return command;
}

function runBinding(row: Row): string {
  const binding = textOrNull(row, "binding");
  if (binding === null || !/^[0-9a-f]{64}$/.test(binding)) throw new Error("run approval has no binding");
  return binding;
}

function readPreview(row: Row): DraftPreview {
  const raw = textOrNull(row, "preview");
  if (raw === null) throw new Error("draft approval has no preview");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("draft approval preview is not json");
  }
  const preview = parse(draftPreview, parsed);
  if (!preview.ok) throw new Error("draft approval preview is not valid");
  return preview.value;
}

function markWaiting(db: DatabaseSync, hub: Hub, turnId: string, now: string, waiting: boolean): void {
  let wrote: boolean;
  try {
    wrote = withTransaction(db, () => {
      const updated = waiting
        ? db.prepare("UPDATE turns SET status_text = ? WHERE id = ? AND status = 'running'").run(WAITING_STATUS, turnId)
        : db
            .prepare("UPDATE turns SET status_text = NULL WHERE id = ? AND status = 'running' AND status_text = ?")
            .run(turnId, WAITING_STATUS);
      if (Number(updated.changes) === 0) return false;
      appendEvent(db, { type: "turn", ref: turnId, createdAt: now });
      return true;
    });
  } catch {
    return;
  }
  if (wrote) hub.flush();
}

function databaseClosed(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ERR_INVALID_STATE" && error.message === "database is not open";
}

function clipTool(value: string): string {
  const clipped = value.slice(0, 200);
  return clipped.length > 0 ? clipped : "tool";
}

function clipSummary(value: string): string {
  const line = value.split("\n")[0] ?? "";
  const clipped = line.slice(0, 500);
  return clipped.length > 0 ? clipped : "Approval";
}

function clipDetail(value: string): string {
  return value.slice(0, 4000);
}
