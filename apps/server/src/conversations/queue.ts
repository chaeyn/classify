import type { DatabaseSync } from "node:sqlite";
import type { Params, QueuedItem, Result } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { DELIVERED_ELSEWHERE, QUEUE_ORDER, readProtocolMessage, readProtocolTurn } from "./messages.js";

const QUEUE_SQL = `
SELECT turns.id AS turn_id, messages.id AS message_id,
       json_extract(messages.data, '$.editedAt') AS edited_at,
       COALESCE(turns.queue_order, turns.rowid) AS sort_key,
       CASE WHEN ${DELIVERED_ELSEWHERE} THEN conversations.bot_id END AS waiting_for
FROM turns
JOIN messages ON messages.turn_id = turns.id AND messages.kind = 'user' AND messages.replaced_by IS NULL
  AND json_extract(messages.data, '$.runResult') IS NULL
JOIN conversations ON conversations.id = turns.conversation_id
WHERE turns.conversation_id = ?
  AND turns.status = 'running'
  AND turns.queued = 1
  AND turns.trigger = 'user'
ORDER BY ${QUEUE_ORDER}
`;

const KEY_LIMIT = 256;
const queueKeys = new WeakMap<DatabaseSync, Map<string, unknown>>();
const readMessages = new WeakMap<DatabaseSync, Map<string, Set<string>>>();

interface QueueRow {
  readonly turnId: string;
  readonly messageId: string;
  readonly editedAt: string | null;
  readonly sortKey: number;
  readonly waitingFor: string | null;
}

export function listQueue(db: DatabaseSync, conversationId: string): QueuedItem[] {
  const items: QueuedItem[] = [];
  for (const row of queueRows(db, conversationId)) {
    const message = readProtocolMessage(db, row.messageId);
    if (message?.kind !== "user") continue;
    items.push({
      turn: row.turnId,
      message: message.id,
      text: message.text,
      attachments: message.attachments,
      createdAt: message.createdAt,
      editedAt: row.editedAt,
      position: items.length,
      ...(row.waitingFor === null ? {} : { waitingFor: row.waitingFor }),
    });
  }
  return items;
}

export function noteQueueMoved(db: DatabaseSync, conversationId: string, now: string): void {
  const rows = db
    .prepare("SELECT id FROM turns WHERE conversation_id = ? AND status = 'running' AND queued = 1")
    .all(conversationId);
  for (const row of rows) appendEvent(db, { type: "turn", ref: text(row, "id"), createdAt: now });
}

export function readQueue(db: DatabaseSync, params: Params<"conversation.queue.list">): Result<"conversation.queue.list"> {
  requireConversation(db, params.conversation);
  return { items: listQueue(db, params.conversation) };
}

export function editQueued(db: DatabaseSync, params: Params<"conversation.queue.edit">, now: string): QueuedItem {
  if (params.text.trim().length === 0) throw new MethodError("invalid_params", "text must not be blank");
  return applyOnce(db, `edit:${params.key}`, () =>
    withTransaction(db, () => {
      const messageId = requireQueued(db, params.conversation, params.turn);
      requireUnread(db, params.conversation, params.turn, messageId);
      if (deliveredElsewhere(db, params.conversation, params.turn)) {
        throw new MethodError("conflict", `turn ${params.turn} is queued, but another member already has this post`);
      }
      db.prepare("UPDATE messages SET text = ?, data = json_set(COALESCE(data, '{}'), '$.editedAt', ?) WHERE id = ?").run(
        params.text,
        now,
        messageId,
      );
      appendEvent(db, { type: "message", ref: messageId, createdAt: now });
      appendEvent(db, { type: "conversation", ref: params.conversation, createdAt: now });
      appendEvent(db, { type: "queue", ref: params.conversation, createdAt: now });
      const item = listQueue(db, params.conversation).find((candidate) => candidate.turn === params.turn);
      if (item === undefined) throw new Error("the edited turn left the queue");
      return item;
    }),
  );
}

export function removeQueued(db: DatabaseSync, params: Params<"conversation.queue.remove">, now: string): Record<string, never> {
  return applyOnce(db, `remove:${params.key}`, () =>
    withTransaction(db, () => {
      const messageId = requireQueued(db, params.conversation, params.turn);
      requireUnread(db, params.conversation, params.turn, messageId);
      const shared = deliveredElsewhere(db, params.conversation, params.turn);
      db.prepare("UPDATE turns SET status = 'stopped', queued = 0, ended_at = ? WHERE id = ?").run(now, params.turn);
      if (!shared) db.prepare("UPDATE messages SET replaced_by = id WHERE id = ?").run(messageId);
      appendEvent(db, { type: "message", ref: messageId, createdAt: now });
      appendEvent(db, { type: "turn", ref: params.turn, createdAt: now });
      appendEvent(db, { type: "conversation", ref: params.conversation, createdAt: now });
      appendEvent(db, { type: "queue", ref: params.conversation, createdAt: now });
      noteQueueMoved(db, params.conversation, now);
      return {};
    }),
  );
}

export function moveQueued(db: DatabaseSync, params: Params<"conversation.queue.move">, now: string): Result<"conversation.queue.move"> {
  return applyOnce(db, `move:${params.key}`, () =>
    withTransaction(db, () => {
      requireQueued(db, params.conversation, params.turn);
      const rows = queueRows(db, params.conversation);
      const from = rows.findIndex((row) => row.turnId === params.turn);
      const to = Math.min(params.index, rows.length - 1);
      if (from === to) return { items: listQueue(db, params.conversation) };
      const moved = moveItem(rows, from, to);
      const update = db.prepare("UPDATE turns SET queue_order = ? WHERE id = ?");
      moved.forEach((row, slot) => update.run(rows[slot]?.sortKey ?? row.sortKey, row.turnId));
      appendEvent(db, { type: "queue", ref: params.conversation, createdAt: now });
      noteQueueMoved(db, params.conversation, now);
      return { items: listQueue(db, params.conversation) };
    }),
  );
}

export function requireQueued(db: DatabaseSync, conversationId: string, turnId: string): string {
  const turn = readProtocolTurn(db, turnId);
  if (turn === null || turn.conversation !== conversationId || turn.trigger !== "user") {
    throw new MethodError("not_found", `no queued turn ${turnId}`);
  }
  if (turn.state !== "queued") throw new MethodError("conflict", `turn ${turnId} is ${turn.state}`);
  const row = db
    .prepare("SELECT id, json_extract(data, '$.runResult') AS run_result FROM messages WHERE turn_id = ? AND kind = 'user' AND replaced_by IS NULL ORDER BY seq ASC LIMIT 1")
    .get(turnId);
  if (row === undefined || textOrNull(row, "run_result") !== null) throw new MethodError("not_found", `no queued turn ${turnId}`);
  return text(row, "id");
}

export function noteTurnRead(db: DatabaseSync, conversationId: string, messageIds: readonly string[]): void {
  if (messageIds.length === 0) return;
  const conversations = readMessages.get(db) ?? new Map<string, Set<string>>();
  if (!readMessages.has(db)) readMessages.set(db, conversations);
  let read = conversations.get(conversationId);
  if (read === undefined) {
    read = new Set();
    conversations.set(conversationId, read);
  }
  for (const id of messageIds) read.add(id);
}

export function clearTurnRead(db: DatabaseSync, conversationId: string): void {
  readMessages.get(db)?.delete(conversationId);
}

function wasRead(db: DatabaseSync, conversationId: string, messageId: string): boolean {
  return readMessages.get(db)?.get(conversationId)?.has(messageId) === true;
}

export function applyOnce<T>(db: DatabaseSync, key: string, apply: () => T): T {
  const keys = queueKeys.get(db) ?? new Map<string, unknown>();
  if (!queueKeys.has(db)) queueKeys.set(db, keys);
  if (keys.has(key)) return keys.get(key) as T;
  const result = apply();
  if (keys.size >= KEY_LIMIT) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, result);
  return result;
}

function deliveredElsewhere(db: DatabaseSync, conversationId: string, turnId: string): boolean {
  return queueRows(db, conversationId).some((row) => row.turnId === turnId && row.waitingFor !== null);
}

function requireUnread(db: DatabaseSync, conversationId: string, turnId: string, messageId: string): void {
  if (!wasRead(db, conversationId, messageId)) return;
  throw new MethodError("conflict", `turn ${turnId} is queued, but the running turn has already read this message`);
}

function queueRows(db: DatabaseSync, conversationId: string): QueueRow[] {
  return db
    .prepare(QUEUE_SQL)
    .all(conversationId)
    .map((row) => ({
      turnId: text(row, "turn_id"),
      messageId: text(row, "message_id"),
      editedAt: textOrNull(row, "edited_at"),
      sortKey: int(row, "sort_key"),
      waitingFor: textOrNull(row, "waiting_for"),
    }));
}

function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item === undefined) return next;
  next.splice(to, 0, item);
  return next;
}

function requireConversation(db: DatabaseSync, conversationId: string): void {
  const row = db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(conversationId);
  if (row === undefined) throw new MethodError("not_found", `no conversation ${conversationId}`);
}
