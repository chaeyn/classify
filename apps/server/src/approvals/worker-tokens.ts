import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { text } from "../db/rows.js";

const TOKEN_PREFIX = "classify_wrk_";
const TOKEN_PATTERN = /^(?:classify|maru)_wrk_[A-Za-z0-9_-]{43}$/;

export interface WorkerTokenGrant {
  readonly workerId: string;
  readonly botId: string;
  readonly conversationId: string;
}

export function hashWorkerToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function issueWorkerToken(
  db: DatabaseSync,
  input: { readonly workerId: string; readonly botId: string; readonly conversationId: string },
  now: string,
): string {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  if (!TOKEN_PATTERN.test(token)) throw new Error("the worker token could not be created");
  db.prepare(
    `INSERT INTO worker_tokens (worker_id, token_hash, bot_id, conversation_id, created_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL)
     ON CONFLICT (worker_id) DO UPDATE SET
       token_hash = excluded.token_hash,
       bot_id = excluded.bot_id,
       conversation_id = excluded.conversation_id,
       created_at = excluded.created_at,
       revoked_at = NULL`,
  ).run(input.workerId, hashWorkerToken(token), input.botId, input.conversationId, now);
  return token;
}

export function revokeWorkerToken(db: DatabaseSync, workerId: string, now: string): void {
  db.prepare("UPDATE worker_tokens SET revoked_at = ? WHERE worker_id = ? AND revoked_at IS NULL").run(now, workerId);
}

export function workerGrantForToken(db: DatabaseSync, token: string): WorkerTokenGrant | null {
  if (!TOKEN_PATTERN.test(token)) return null;
  const row = db
    .prepare("SELECT worker_id, bot_id, conversation_id FROM worker_tokens WHERE token_hash = ? AND revoked_at IS NULL")
    .get(hashWorkerToken(token));
  if (row === undefined) return null;
  return {
    workerId: text(row, "worker_id"),
    botId: text(row, "bot_id"),
    conversationId: text(row, "conversation_id"),
  };
}
