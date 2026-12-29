import type { DatabaseSync } from "node:sqlite";
import { memoryKeepDays } from "../settings/memory.js";

const DAY_MS = 86_400_000;

export function sweepExpiredMemory(db: DatabaseSync, now: Date): number {
  const keepDays = memoryKeepDays(db);
  if (keepDays === null) return 0;
  const cutoff = new Date(now.getTime() - keepDays * DAY_MS).toISOString();
  const result = db
    .prepare(
      `UPDATE memory_records SET status = 'expired', updated_at = ?
       WHERE status = 'active' AND pinned = 0 AND retention = 'standard' AND updated_at < ?`,
    )
    .run(now.toISOString(), cutoff);
  return Number(result.changes);
}
