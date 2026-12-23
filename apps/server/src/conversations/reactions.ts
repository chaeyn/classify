import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Params } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";

const KEY_LIMIT = 256;

const seenKeys = new WeakMap<DatabaseSync, Set<string>>();

interface StoredReaction {
  readonly id: string;
  readonly messageId: string;
  readonly conversationId: string;
  readonly actor: string;
  readonly emoji: string;
  readonly removedAt: string | null;
}

export function reactToMessage(
  db: DatabaseSync,
  caller: Caller,
  params: Params<"message.react">,
  now: string,
): Record<string, never> {
  if (seenKeys.get(db)?.has(params.key) === true) return {};
  withTransaction(db, () => {
    applyReaction(db, caller, params, now);
  });
  remember(db, params.key);
  return {};
}

export function readReaction(db: DatabaseSync, id: string): StoredReaction | null {
  const row = db
    .prepare(
      `SELECT reactions.id AS id, reactions.message_id AS message_id, reactions.actor AS actor,
              reactions.emoji AS emoji, reactions.removed_at AS removed_at, messages.conversation_id AS conversation_id
       FROM reactions
       JOIN messages ON messages.id = reactions.message_id
       WHERE reactions.id = ?`,
    )
    .get(id);
  if (row === undefined) return null;
  return {
    id: text(row, "id"),
    messageId: text(row, "message_id"),
    conversationId: text(row, "conversation_id"),
    actor: text(row, "actor"),
    emoji: text(row, "emoji"),
    removedAt: textOrNull(row, "removed_at"),
  };
}

export function userReactionLines(db: DatabaseSync, conversationId: string, turnStartedAt: string): string[] {
  const previous = db
    .prepare(
      `SELECT started_at FROM turns
       WHERE conversation_id = ? AND started_at < ?
       ORDER BY started_at DESC
       LIMIT 1`,
    )
    .get(conversationId, turnStartedAt);
  const after = previous === undefined ? null : text(previous, "started_at");
  return db
    .prepare(
      `SELECT r.emoji AS emoji, r.message_id AS message_id
       FROM reactions AS r
       JOIN messages AS m ON m.id = r.message_id
       WHERE m.conversation_id = ?
         AND r.actor = 'user'
         AND r.removed_at IS NULL
         AND r.created_at < ?
         AND r.created_at > ?
       ORDER BY r.created_at, r.message_id, r.emoji`,
    )
    .all(conversationId, turnStartedAt, after ?? "")
    .map((row) => `The user reacted ${text(row, "emoji")} to message ${text(row, "message_id")}.`);
}

export function attachReactionLines(db: DatabaseSync, turnId: string, lines: readonly string[]): boolean {
  const row = db
    .prepare("SELECT id, json_type(data, '$.reactions') AS noted FROM messages WHERE turn_id = ? AND kind = 'user' ORDER BY seq DESC LIMIT 1")
    .get(turnId);
  if (row === undefined) return false;
  if (lines.length === 0 || row["noted"] !== null) return true;
  db.prepare("UPDATE messages SET data = json_set(data, '$.reactions', ?) WHERE id = ?").run(lines.join("\n"), text(row, "id"));
  return true;
}

function applyReaction(db: DatabaseSync, caller: Caller, params: Params<"message.react">, now: string): void {
  const message = db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(params.message);
  if (message === undefined) throw new MethodError("not_found", `no message ${params.message}`);
  const conversationId = text(message, "conversation_id");
  if (caller.kind === "bot" && caller.conversationId !== conversationId) {
    throw new MethodError("forbidden", "a bot cannot react in another conversation");
  }
  const actor = caller.kind === "bot" ? caller.botId : "user";
  const row = db
    .prepare("SELECT id, removed_at FROM reactions WHERE message_id = ? AND actor = ? AND emoji = ?")
    .get(params.message, actor, params.emoji);
  const active = row !== undefined && textOrNull(row, "removed_at") === null;
  const activate = params.remove === true ? false : params.remove === false || caller.kind !== "bot" ? true : !active;
  if (activate === active) return;
  if (row === undefined) {
    const id = randomUUID();
    db.prepare(
      "INSERT INTO reactions (id, message_id, actor, emoji, created_at, removed_at) VALUES (?, ?, ?, ?, ?, NULL)",
    ).run(id, params.message, actor, params.emoji, now);
    appendEvent(db, { type: "reaction", ref: id, createdAt: now });
    return;
  }
  const id = textOrNull(row, "id") ?? randomUUID();
  if (activate) {
    db.prepare(
      "UPDATE reactions SET id = ?, removed_at = NULL, created_at = ? WHERE message_id = ? AND actor = ? AND emoji = ?",
    ).run(id, now, params.message, actor, params.emoji);
  } else {
    db.prepare(
      "UPDATE reactions SET id = ?, removed_at = ? WHERE message_id = ? AND actor = ? AND emoji = ?",
    ).run(id, now, params.message, actor, params.emoji);
  }
  appendEvent(db, { type: "reaction", ref: id, createdAt: now });
}

function remember(db: DatabaseSync, key: string): void {
  const keys = seenKeys.get(db) ?? new Set<string>();
  if (!seenKeys.has(db)) seenKeys.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.add(key);
}
