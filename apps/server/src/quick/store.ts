import type { DatabaseSync } from "node:sqlite";
import { QUICK_LIFETIME_MS } from "@chaeyn/classify-protocol";
import { dropConversation } from "../conversations/drop.js";
import { withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";

export function expiresAt(createdAt: string): string {
  return new Date(Date.parse(createdAt) + QUICK_LIFETIME_MS).toISOString();
}

export function expireQuick(db: DatabaseSync, now: Date): number {
  const cutoff = new Date(now.getTime() - QUICK_LIFETIME_MS).toISOString();
  const ids = db
    .prepare(
      `SELECT id FROM conversations
       WHERE kind = 'quick' AND created_at <= ?
         AND NOT EXISTS (SELECT 1 FROM turns WHERE turns.conversation_id = conversations.id AND turns.status = 'running')`,
    )
    .all(cutoff)
    .map((row) => text(row, "id"));
  if (ids.length === 0) return 0;
  withTransaction(db, () => {
    for (const id of ids) dropConversation(db, id);
  });
  return ids.length;
}

const SWEEP_MS = 10 * 60 * 1000;

export function startQuickSweep(db: DatabaseSync, now: () => Date): { stop(): void } {
  const sweep = (): void => {
    try {
      expireQuick(db, now());
    } catch {} // oxlint-disable-line no-empty
  };
  sweep();
  const timer = setInterval(sweep, SWEEP_MS);
  timer.unref();
  return { stop: () => { clearInterval(timer); } };
}

export function purgeQuick(db: DatabaseSync): void {
  const ids = db
    .prepare("SELECT id FROM conversations WHERE kind = 'quick'")
    .all()
    .map((row) => text(row, "id"));
  for (const id of ids) dropConversation(db, id);
}
