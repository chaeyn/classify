import type { DatabaseSync } from "node:sqlite";
import { recountUnread } from "../conversations/read.js";
import { appendEvent } from "../db/database.js";
import { text } from "../db/rows.js";

const CONTAINMENT_RATIO = 0.7;
const MIN_FUZZY_LENGTH = 20;
const MIN_SUBSEQUENCE_TOKENS = 3;
const SUBSEQUENCE_RATIO = 0.4;
const TRIGRAM_DICE = 0.75;
const TRIGRAM_SIZE = 3;

export function normalizeSendText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function isNearDuplicateSend(left: string, right: string): boolean {
  const a = normalizeSendText(left);
  const b = normalizeSendText(right);
  if (a.length === 0 || b.length === 0) return false;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (longer.includes(shorter) && shorter.length / longer.length >= CONTAINMENT_RATIO) return true;
  if (shorter.length < MIN_FUZZY_LENGTH) return false;
  const shortTokens = shorter.split(" ");
  const longTokens = longer.split(" ");
  if (
    shortTokens.length >= MIN_SUBSEQUENCE_TOKENS &&
    shortTokens.length / longTokens.length >= SUBSEQUENCE_RATIO &&
    isSubsequence(shortTokens, longTokens)
  ) {
    return true;
  }
  return dice(trigrams(a), trigrams(b)) >= TRIGRAM_DICE;
}

export interface DuplicateSendInput {
  readonly conversationId: string;
  readonly turnId: string;
  readonly botId: string;
  readonly newId: string;
  readonly newText: string;
  readonly now: string;
}

export function replaceDuplicateSends(db: DatabaseSync, input: DuplicateSendInput): readonly string[] {
  const rows = db
    .prepare(
      `SELECT id, text FROM messages
       WHERE conversation_id = ? AND turn_id = ? AND author_bot_id = ? AND id != ? AND replaced_by IS NULL
         AND (kind = 'file' OR (kind = 'progress' AND json_extract(data, '$.send') = 1))
       ORDER BY seq ASC`,
    )
    .all(input.conversationId, input.turnId, input.botId, input.newId);
  const replaced: string[] = [];
  for (const row of rows) {
    if (!isNearDuplicateSend(text(row, "text"), input.newText)) continue;
    const id = text(row, "id");
    db.prepare("UPDATE messages SET replaced_by = ? WHERE id = ?").run(input.newId, id);
    appendEvent(db, { type: "message", ref: id, createdAt: input.now });
    replaced.push(id);
  }
  if (replaced.length > 0) recountUnread(db, input.conversationId);
  return replaced;
}

function isSubsequence(shorter: readonly string[], longer: readonly string[]): boolean {
  let index = 0;
  for (const token of longer) {
    if (index === shorter.length) return true;
    if (token === shorter[index]) index += 1;
  }
  return index === shorter.length;
}

function trigrams(value: string): ReadonlySet<string> {
  const set = new Set<string>();
  for (let index = 0; index + TRIGRAM_SIZE <= value.length; index += 1) {
    set.add(value.slice(index, index + TRIGRAM_SIZE));
  }
  return set;
}

function dice(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const item of left) {
    if (right.has(item)) shared += 1;
  }
  return (2 * shared) / (left.size + right.size);
}
