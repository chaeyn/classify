import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { SKIPPED_CALL_KINDS, type SkippedCallRow } from "@chaeyn/classify-protocol";
import { int, text, textOrNull } from "../db/rows.js";

const NAME_MAX = 200;

export function recordSkippedCall(
  db: DatabaseSync,
  call: { readonly kind: (typeof SKIPPED_CALL_KINDS)[number]; readonly botId: string; readonly routineId?: string; readonly createdAt: string },
): void {
  db.prepare("INSERT INTO skipped_calls (id, kind, bot_id, routine_id, created_at) VALUES (?, ?, ?, ?, ?)").run(
    randomUUID(),
    call.kind,
    call.botId,
    call.routineId ?? null,
    call.createdAt,
  );
}

export function readSkippedCalls(db: DatabaseSync, from: string, until: string): SkippedCallRow[] {
  return db
    .prepare(
      `SELECT skipped_calls.bot_id AS bot, bots.name AS bot_name, skipped_calls.kind AS kind, count(*) AS calls
       FROM skipped_calls LEFT JOIN bots ON bots.id = skipped_calls.bot_id
       WHERE skipped_calls.created_at >= ? AND skipped_calls.created_at <= ?
       GROUP BY skipped_calls.bot_id, skipped_calls.kind
       ORDER BY count(*) DESC, skipped_calls.bot_id, skipped_calls.kind`,
    )
    .all(from, until)
    .map((row) => {
      const name = textOrNull(row, "bot_name");
      const kind = SKIPPED_CALL_KINDS.find((known) => known === text(row, "kind"));
      if (kind === undefined) throw new Error("unknown skipped call kind");
      return {
        bot: textOrNull(row, "bot"),
        botName: name === null || name.length === 0 ? null : name.slice(0, NAME_MAX),
        kind,
        calls: int(row, "calls"),
      };
    });
}
