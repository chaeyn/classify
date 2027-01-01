import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Worker } from "@chaeyn/classify-protocol";
import { insertMessage } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import type { LoopHost } from "../loop/engine.js";
import { writeTurnNotice } from "../loop/notice.js";
import { codingAssignment, completionFor, linkedRequirement, originalText } from "./policy.js";

export function requestForTurn(db: DatabaseSync, turn: string): string | null {
  const delegated = db.prepare("SELECT request FROM work_delegations WHERE turn = ?").get(turn);
  if (delegated !== undefined) return text(delegated, "request");
  const row = db.prepare(
    `SELECT m.id, m.conversation_id, c.bot_id, c.kind FROM turns t
     JOIN messages m ON m.id = COALESCE(t.team_post_id, t.input_message_id,
       (SELECT id FROM messages WHERE turn_id = t.id AND kind = 'user' LIMIT 1))
     JOIN conversations c ON c.id = m.conversation_id
     WHERE t.id = ? AND t.trigger IN ('user','retry') AND m.kind = 'user' AND m.replaced_by IS NULL
       AND c.kind IN ('main','team')`,
  ).get(turn);
  if (row === undefined) return null;
  const id = text(row, "id");
  db.prepare("INSERT OR IGNORE INTO work_requests(id,origin,post,reporter) VALUES(?,?,?,?)")
    .run(id, text(row, "conversation_id"), row.kind === "team" ? id : null, text(row, "bot_id"));
  return id;
}

export function trackDelegation(db: DatabaseSync, owner: string, turn: string, now: string, required?: string, assignment = ""): void {
  const request = requestForTurn(db, owner);
  if (request === null) return;
  const parent = db.prepare("SELECT required FROM work_delegations WHERE turn=?").get(owner);
  const origin = originalText(db, request);
  const level = completionFor(origin, assignment, parent?.required, required) ??
    (codingAssignment(assignment) || codingAssignment(origin) ? "run" : null);
  db.prepare("INSERT OR IGNORE INTO work_delegations(turn,request,assigned,required) VALUES(?,?,?,?)").run(turn, request, now, level);
}

export function requirement(db: DatabaseSync, request: string, worker: Worker, requested?: string): string {
  const delegated = worker.turn === null ? null : db.prepare("SELECT required FROM work_delegations WHERE turn=?").get(worker.turn)?.required;
  const origin = originalText(db, request);
  const level = completionFor(origin, worker.prompt, delegated, requested);
  return level ?? (worker.links?.prUrl === undefined ? "run" : linkedRequirement(origin, worker.prompt));
}

export function trackLaunch(db: DatabaseSync, worker: Worker, now: string): void {
  if (worker.turn === null) return;
  const request = requestForTurn(db, worker.turn);
  if (request === null) return;
  const required = requirement(db, request, worker);
  db.prepare(`INSERT OR IGNORE INTO work_items(worker,request,required,dependencies,slots,claimed)
    VALUES(?,?,?,'[]',8,?)`).run(worker.id, request, required, now);
}

function publish(db: DatabaseSync, request: Row, body: string, now: string): string {
  const conversationId = text(request, "origin");
  const post = textOrNull(request, "post");
  const team = post === null ? {} : { team: { conversation: conversationId, post } };
  const id = randomUUID();
  insertMessage(db, {
    id, conversationId, authorBotId: text(request, "reporter"), kind: "assistant",
    turnId: null, text: body, unread: true, createdAt: now,
    data: { post: "reply", attachments: [], ...team },
  });
  appendEvent(db, { type: "message", ref: id, createdAt: now });
  writeTurnNotice(db, conversationId, id, now);
  return id;
}

export function itemOutcome(row: Row): string {
  const status = text(row, "status");
  if (status !== "done") return status;
  if (row.run === null) return "unconfirmed";
  if (row.required === "run") return "done";
  if (row.evidence === "failed" || row.evidence === "closed") return "blocked";
  if (row.evidence === "merged" || (row.required === "checks" && row.evidence === "passed")) return "done";
  if (row.pr === null) return "awaiting PR";
  return row.evidence === "passed" ? "awaiting merge" : "awaiting checks";
}

function observe(db: DatabaseSync, request: Row, now: string, cutoff: string): void {
  const id = text(request, "id");
  let pending = false;
  const lines: string[] = [];
  const delegates = db.prepare(`SELECT t.id,t.status,t.queued,d.assigned,d.warned,d.required,
    EXISTS(SELECT 1 FROM workers w JOIN work_items i ON i.worker=w.id WHERE w.turn_id=t.id AND i.request=d.request) AS launched
    FROM work_delegations d
    JOIN turns t ON t.id = d.turn WHERE d.request = ?`).all(id);
  for (const turn of delegates) {
    const queued = turn.queued === 1 && turn.status === "running";
    pending ||= turn.status === "running";
    const missing = turn.required !== null && turn.launched === 0 && turn.status === "done";
    const failed = missing || (turn.status !== "done" && turn.status !== "running");
    if (failed && turn.required !== null) lines.push("- Assignment: failed to start");
    if ((failed || ((queued || (turn.required !== null && turn.launched === 0 && turn.status === "running")) && text(turn, "assigned") < cutoff)) && turn.warned === 0) {
      publish(db, request, missing ? "No Worker started for the assignment. Check the recipient and reassign it." : failed ? "Delegation interrupted. Check the recipient and retry." : "Assignment still queued. Check the recipient’s availability.", now);
      db.prepare("UPDATE work_delegations SET warned = 1 WHERE turn = ?").run(text(turn, "id"));
    }
  }
  const items = db.prepare(`SELECT i.*,w.status,w.title,json_extract(w.links,'$.prUrl') AS pr,w.started_at FROM work_items i
    JOIN workers w ON w.id=i.worker WHERE i.request=? ORDER BY i.rowid`).all(id);
  if (items.length === 0) {
    if (!pending) db.prepare("DELETE FROM work_requests WHERE id=?").run(id);
    return;
  }
  for (const item of items) {
    const state = itemOutcome(item);
    const done = ["done", "failed", "cancelled"].includes(state);
    pending ||= !done;
    const delayed = text(item, "started_at") < cutoff;
    const alert = ["blocked", "needs-input", "stale"].includes(state) || (state === "failed" && items.length > 1) ||
      (delayed && (state.startsWith("awaiting ") || (item.run === null && !done)));
    const label = `Worker ${text(item, "worker")}`;
    if (alert && item.alert !== state) {
      publish(db, request, `${label}: ${state}. Check the Worker and its required evidence before retrying.`, now);
    }
    if (item.alert !== (alert ? state : null)) {
      db.prepare("UPDATE work_items SET alert=? WHERE worker=?").run(alert ? state : null, text(item, "worker"));
    }
    if (done) {
      const evidence = textOrNull(item, "evidence");
      const pr = textOrNull(item, "pr");
      const reference = pr !== null && /^https:\/\/github\.com\/[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+\/pull\/\d+$/.test(pr) ? ` ${pr}` : "";
      const title = request.post === null ? text(item, "title") : label;
      lines.push(`- ${title}: ${state}${evidence === null ? "" : ` (${evidence})`}${reference}`);
    }
  }
  if (pending) return;
  if (db.prepare(`SELECT 1 FROM turns WHERE status='running' AND
    (team_post_id=? OR input_message_id=? OR id IN (SELECT turn_id FROM workers JOIN work_items i ON workers.id=i.worker WHERE i.request=?)) LIMIT 1`)
    .get(id, id, id) !== undefined) return;
  const message = publish(db, request, lines.join("\n"), now);
  db.prepare("UPDATE work_requests SET delivered=? WHERE id=?").run(message, id);
}

export function reconcileRequests(host: LoopHost, timeoutMs = 300_000): void {
  const { db } = host;
  const now = host.now();
  const cutoff = new Date(now.getTime() - timeoutMs).toISOString();
  if (!db.prepare("SELECT 1 FROM work_requests WHERE delivered IS NULL LIMIT 1").get()) return;
  withTransaction(db, () => {
    const requests = db.prepare("SELECT * FROM work_requests WHERE delivered IS NULL").all();
    for (const request of requests) observe(db, request, now.toISOString(), cutoff);
  });
  host.hub.flush();
}
