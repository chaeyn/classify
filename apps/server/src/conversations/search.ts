import type { DatabaseSync } from "node:sqlite";
import { int, text } from "../db/rows.js";

const DEFAULT_LIMIT = 20;
const SNIPPET_TOKENS = 14;
const MARK_BEFORE = "«";
const MARK_AFTER = "»";

interface MessageHit {
  readonly message: string;
  readonly conversation: string;
  readonly bot: string;
  readonly seq: number;
  readonly createdAt: string;
  readonly snippet: string;
}

interface MessageSearchParams {
  readonly query: string;
  readonly bot?: string;
  readonly conversation?: string;
  readonly from?: string;
  readonly to?: string;
  readonly limit?: number;
}

function matchOf(query: string): string | null {
  const words = query.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return null;
  const last = words.length - 1;
  return words.map((word, at) => (at === last ? `"${word}"*` : `"${word}"`)).join(" AND ");
}

const SEARCH_SQL = `
SELECT m.id AS id, m.conversation_id AS conversation, c.bot_id AS bot, m.seq AS seq, m.created_at AS created_at,
  snippet(messages_fts, 0, '${MARK_BEFORE}', '${MARK_AFTER}', '…', ${String(SNIPPET_TOKENS)}) AS snippet
FROM messages_fts
JOIN messages AS m ON m.rowid = messages_fts.rowid
JOIN conversations AS c ON c.id = m.conversation_id
WHERE messages_fts MATCH ?
  AND m.replaced_by IS NULL
  AND m.kind IN ('user', 'assistant')
  AND COALESCE(json_extract(m.data, '$.turnPrompt'), 0) = 0
  AND COALESCE(json_extract(m.data, '$.planInput'), 0) = 0
  AND (
    (c.kind IN ('main', 'team') AND (? IS NULL OR c.id = ?))
    OR (c.kind = 'seat' AND c.team_id = ? AND m.kind = 'assistant'
      AND json_extract(m.data, '$.planStep') IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM turns AS t WHERE t.id = m.turn_id
        AND (t.plan_step IS NOT NULL OR json_extract(t.team, '$.role') IN ('read', 'work'))
      ))
  )
  AND (? IS NULL OR c.bot_id = ?)
  AND (? IS NULL OR m.created_at >= ?)
  AND (? IS NULL OR m.created_at <= ?)
ORDER BY messages_fts.rowid DESC
LIMIT ?`;

export function searchMessages(db: DatabaseSync, params: MessageSearchParams): { readonly hits: MessageHit[] } {
  const match = matchOf(params.query);
  if (match === null) return { hits: [] };
  const conversation = params.conversation ?? null;
  const bot = params.bot ?? null;
  const from = params.from ?? null;
  const to = params.to ?? null;
  const rows = db
    .prepare(SEARCH_SQL)
    .all(match, conversation, conversation, conversation, bot, bot, from, from, to, to, params.limit ?? DEFAULT_LIMIT);
  return {
    hits: rows.map((row) => ({
      message: text(row, "id"),
      conversation: text(row, "conversation"),
      bot: text(row, "bot"),
      seq: int(row, "seq"),
      createdAt: text(row, "created_at"),
      snippet: text(row, "snippet"),
    })),
  };
}
