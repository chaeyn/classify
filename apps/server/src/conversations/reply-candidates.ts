import type { DatabaseSync } from "node:sqlite";
import { SUGGESTION_TEXT_MAX, isPlainObject } from "@chaeyn/classify-protocol";
import { int, text, textOrNull, type Row } from "../db/rows.js";

const EXAMPLE_DAYS = 90;
const EXAMPLE_WINDOW_MS = 30 * 60_000;

export interface ReplyCandidate {
  readonly replyId: string;
  readonly replyRowId: number;
  readonly conversationId: string;
  readonly conversationKind: string;
  readonly replyText: string;
  readonly replyAt: string;
  readonly replyTime: number;
  readonly seq: number;
  readonly botId: string;
  readonly botText: string;
  readonly botAt: string;
  readonly botTime: number;
  readonly botAuthor: string | null;
}

export function replyCandidates(db: DatabaseSync, now: Date): ReplyCandidate[] {
  const since = new Date(now.getTime() - EXAMPLE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT m.rowid AS rowid, m.id AS id, m.conversation_id AS conversation_id, m.seq AS seq,
         m.text AS text, m.created_at AS created_at, c.kind AS conversation_kind
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE m.kind = 'user' AND m.author_bot_id IS NULL AND m.replaced_by IS NULL
         AND c.kind IN ('main', 'briefing', 'team', 'quick')
         AND length(trim(coalesce(m.text, ''))) > 0 AND length(trim(m.text)) <= ?
         AND substr(ltrim(m.text), 1, 1) <> '/'
         AND m.created_at >= ?
         AND NOT EXISTS (
           SELECT 1 FROM reply_suggestions rs WHERE rs.message_id = m.id AND rs.outcome = 'accepted'
         )
         AND NOT EXISTS (
           SELECT 1 FROM messages card
           WHERE card.id = json_extract(m.data, '$.replyTo')
             AND card.kind = 'assistant'
             AND json_extract(card.data, '$.choice') IS NOT NULL
         )`,
    )
    .all(SUGGESTION_TEXT_MAX, since);
  const candidates: ReplyCandidate[] = [];
  const timelines = new Map<string, readonly TimelineEntry[]>();
  for (const row of rows) {
    const conversationId = text(row, "conversation_id");
    const conversationKind = text(row, "conversation_kind");
    const replyAt = text(row, "created_at");
    const replyId = text(row, "id");
    const predecessor =
      conversationKind === "team"
        ? teamPredecessor(db, timelineOf(db, timelines, conversationId), replyAt, replyId)
        : conversationPredecessor(db, conversationId, int(row, "seq"));
    if (predecessor === undefined) continue;
    if (predecessor.kind !== "assistant" && predecessor.kind !== "card" && predecessor.kind !== "file") continue;
    if (predecessor.author === null) continue;
    if (predecessor.choice) continue;
    const replyTime = Date.parse(replyAt);
    const botTime = Date.parse(predecessor.createdAt);
    if (!Number.isFinite(replyTime) || !Number.isFinite(botTime)) continue;
    const diff = replyTime - botTime;
    if (diff < 0 || diff > EXAMPLE_WINDOW_MS) continue;
    candidates.push({
      replyId,
      replyRowId: int(row, "rowid"),
      conversationId,
      conversationKind,
      replyText: text(row, "text"),
      replyAt,
      replyTime,
      seq: int(row, "seq"),
      botId: predecessor.id,
      botText: predecessor.text,
      botAt: predecessor.createdAt,
      botTime,
      botAuthor: predecessor.author,
    });
  }
  return candidates;
}

interface Predecessor {
  readonly id: string;
  readonly kind: string;
  readonly author: string | null;
  readonly text: string;
  readonly createdAt: string;
  readonly choice: boolean;
}

function conversationPredecessor(db: DatabaseSync, conversationId: string, seq: number): Predecessor | undefined {
  const row = db
    .prepare(
      `SELECT id, kind, author_bot_id, text, data, created_at
       FROM messages
       WHERE conversation_id = ? AND seq < ? AND replaced_by IS NULL
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(conversationId, seq);
  return row === undefined ? undefined : predecessorOf(row);
}

interface TimelineEntry {
  readonly id: string;
  readonly createdAt: string;
}

function timelineOf(
  db: DatabaseSync,
  timelines: Map<string, readonly TimelineEntry[]>,
  teamId: string,
): readonly TimelineEntry[] {
  const known = timelines.get(teamId);
  if (known !== undefined) return known;
  const timeline = db
    .prepare(
      `SELECT id, created_at FROM (
         SELECT m.id AS id, m.seq AS seq, m.created_at AS created_at
         FROM messages m
         WHERE m.conversation_id = ? AND m.replaced_by IS NULL AND m.kind IN ('user', 'assistant')
         UNION ALL
         SELECT m.id AS id, m.seq AS seq, m.created_at AS created_at
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         WHERE c.kind = 'seat' AND c.team_id = ? AND m.replaced_by IS NULL AND m.kind = 'assistant'
       )
       ORDER BY created_at, seq`,
    )
    .all(teamId, teamId)
    .map((row) => ({ id: text(row, "id"), createdAt: text(row, "created_at") }));
  timelines.set(teamId, timeline);
  return timeline;
}

function teamPredecessor(
  db: DatabaseSync,
  timeline: readonly TimelineEntry[],
  replyAt: string,
  replyId: string,
): Predecessor | undefined {
  let low = 0;
  let high = timeline.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((timeline[middle]?.createdAt ?? "") <= replyAt) low = middle + 1;
    else high = middle;
  }
  let at = low - 1;
  if (timeline[at]?.id === replyId) at -= 1;
  const entry = timeline[at];
  if (entry === undefined) return undefined;
  const row = db.prepare("SELECT id, kind, author_bot_id, text, data, created_at FROM messages WHERE id = ?").get(entry.id);
  return row === undefined ? undefined : predecessorOf(row);
}

function predecessorOf(row: Row): Predecessor {
  const rawData = textOrNull(row, "data");
  let data: Record<string, unknown> = {};
  if (rawData !== null) {
    try {
      const parsed = JSON.parse(rawData) as unknown;
      if (isPlainObject(parsed)) data = parsed;
    } catch {
      data = {};
    }
  }
  return {
    id: text(row, "id"),
    kind: text(row, "kind"),
    author: textOrNull(row, "author_bot_id"),
    text: textOrNull(row, "text") ?? "",
    createdAt: text(row, "created_at"),
    choice: data["choice"] !== undefined && data["choice"] !== null,
  };
}
