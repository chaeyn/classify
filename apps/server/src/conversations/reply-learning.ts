import type { DatabaseSync } from "node:sqlite";
import { SUGGESTION_KINDS, type SuggestionKind } from "@chaeyn/classify-protocol";
import { text, textOrNull, type Row } from "../db/rows.js";

export type SuggestionOutcome = "accepted" | "edited" | "matched" | "ignored" | "dismissed" | "unseen";

export interface LearningRow {
  readonly kind: SuggestionKind;
  readonly outcome: SuggestionOutcome;
  readonly createdAt: string;
}

export const BASE_CONFIDENCE = 0.7;
const SUGGESTION_TEXT_RETENTION_DAYS = 30;

const LEARNING_ROWS = 40;
const LEARNING_MIN_ROWS = 10;
const OFF_RATE = 0.1;
const RAISED_RATE = 0.2;
const LOWERED_RATE = 0.6;
const OFF_DAYS = 7;
const OFF_PROBE = 5;
const BACKOFF_ROWS = 20;
const BACKOFF_RATE = 0.05;
const BACKOFF_PROBE = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

export function thresholdFromHistory(
  history: readonly LearningRow[],
  kind: SuggestionKind,
  afterSeq: number,
  now: Date,
  base = BASE_CONFIDENCE,
): number {
  const rows = history
    .filter((row) => row.kind === kind && row.outcome !== "unseen")
    .sort(newestFirst)
    .slice(0, LEARNING_ROWS);
  const shown = rows.length;
  if (shown < LEARNING_MIN_ROWS) return base;
  const rate = scoreOf(rows) / shown;
  if (rate < OFF_RATE) {
    const newest = rows[0];
    const newestAt = newest === undefined ? Number.NaN : Date.parse(newest.createdAt);
    if (!Number.isFinite(newestAt) || now.getTime() - newestAt < OFF_DAYS * DAY_MS) return Number.POSITIVE_INFINITY;
    if (afterSeq % OFF_PROBE !== 0) return Number.POSITIVE_INFINITY;
    return base;
  }
  if (rate < RAISED_RATE) return round2(base + 0.15);
  if (rate > LOWERED_RATE) return Math.max(0.6, round2(base - 0.05));
  return base;
}

export function backoffFromHistory(history: readonly LearningRow[], afterSeq: number): boolean {
  const rows = history
    .filter((row) => row.outcome !== "unseen")
    .sort(newestFirst)
    .slice(0, BACKOFF_ROWS);
  if (rows.length < BACKOFF_ROWS) return false;
  if (scoreOf(rows) / rows.length >= BACKOFF_RATE) return false;
  return afterSeq % BACKOFF_PROBE !== 0;
}

export function thresholdForKind(
  db: DatabaseSync,
  kind: SuggestionKind,
  afterSeq: number,
  now: Date,
): number {
  const rows = db
    .prepare(
      `SELECT kind, outcome, created_at FROM reply_suggestions
       WHERE kind = ? AND outcome IS NOT NULL AND outcome <> 'unseen'
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(kind, LEARNING_ROWS);
  return thresholdFromHistory(rows.map(learningRowOf), kind, afterSeq, now);
}

export function backoffSkips(db: DatabaseSync, afterSeq: number): boolean {
  const rows = db
    .prepare(
      `SELECT kind, outcome, created_at FROM reply_suggestions
       WHERE outcome IS NOT NULL AND outcome <> 'unseen'
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(BACKOFF_ROWS);
  return backoffFromHistory(rows.map(learningRowOf), afterSeq);
}

interface SuggestionFacts {
  readonly text: string | null;
  readonly cuts: readonly number[] | null;
  readonly shown_at: string | null;
  readonly used_at: string | null;
  readonly dismissed_at: string | null;
}

function derivedOutcome(facts: SuggestionFacts, messageText: string | null): SuggestionOutcome {
  const matches = messageText !== null && matchesSuggestion(facts.text, facts.cuts, messageText);
  if (facts.used_at !== null) return matches ? "accepted" : "edited";
  if (facts.dismissed_at !== null) return "dismissed";
  if (facts.shown_at !== null) return matches ? "matched" : "ignored";
  return "unseen";
}

export function matchesSuggestion(
  body: string | null,
  cuts: readonly number[] | null,
  message: string,
): boolean {
  if (body === null || cuts === null || cuts.length === 0) return false;
  const target = normalizeText(message);
  return cuts.some(
    (cut) =>
      Number.isInteger(cut) &&
      cut > 0 &&
      cut <= body.length &&
      normalizeText(body.slice(0, cut)) === target,
  );
}

function normalizeText(value: string): string {
  let trimmed = value.trim();
  if (trimmed.endsWith(".")) trimmed = trimmed.slice(0, -1).trimEnd();
  return trimmed;
}

export function deriveOnPersonMessage(
  db: DatabaseSync,
  message: { readonly id: string; readonly conversationId: string; readonly seq: number; readonly text: string },
): void {
  const conversation = conversationOf(db, message.conversationId);
  const rows =
    conversation.kind === "team"
      ? db
          .prepare(
            `SELECT id, text, cuts, shown_at, used_at, dismissed_at FROM reply_suggestions
             WHERE conversation_id = ? AND outcome IS NULL`,
          )
          .all(message.conversationId)
      : db
          .prepare(
            `SELECT id, text, cuts, shown_at, used_at, dismissed_at FROM reply_suggestions
             WHERE conversation_id = ? AND outcome IS NULL AND after_seq < ?`,
          )
          .all(message.conversationId, message.seq);
  const update = db.prepare(
    "UPDATE reply_suggestions SET outcome = ?, message_id = ? WHERE id = ? AND outcome IS NULL",
  );
  for (const row of rows) {
    const facts = factsOf(row);
    update.run(derivedOutcome(facts, message.text), message.id, text(row, "id"));
  }
}

export function deriveOnBotAnswer(
  db: DatabaseSync,
  message: { readonly conversationId: string; readonly seq: number },
): void {
  const conversation = conversationOf(db, message.conversationId);
  const targets: { readonly id: string; readonly kind: string }[] = [
    { id: message.conversationId, kind: conversation.kind },
  ];
  if (conversation.kind === "seat" && conversation.teamId !== null) {
    targets.push({ id: conversation.teamId, kind: "team" });
  }
  const selectAll = db.prepare(
    `SELECT id, text, cuts, shown_at, used_at, dismissed_at FROM reply_suggestions
     WHERE conversation_id = ? AND outcome IS NULL`,
  );
  const selectBefore = db.prepare(
    `SELECT id, text, cuts, shown_at, used_at, dismissed_at FROM reply_suggestions
     WHERE conversation_id = ? AND outcome IS NULL AND after_seq < ?`,
  );
  const update = db.prepare("UPDATE reply_suggestions SET outcome = ? WHERE id = ? AND outcome IS NULL");
  for (const target of targets) {
    const rows = target.kind === "team" ? selectAll.all(target.id) : selectBefore.all(target.id, message.seq);
    for (const row of rows) {
      update.run(derivedOutcome(factsOf(row), null), text(row, "id"));
    }
  }
}

export function pruneReplySuggestionText(
  db: DatabaseSync,
  now: Date,
  days = SUGGESTION_TEXT_RETENTION_DAYS,
): number {
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  const result = db
    .prepare(
      `UPDATE reply_suggestions SET text = NULL, cuts = NULL
       WHERE created_at < ? AND (text IS NOT NULL OR cuts IS NOT NULL)`,
    )
    .run(cutoff);
  return Number(result.changes);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function newestFirst(left: LearningRow, right: LearningRow): number {
  if (left.createdAt === right.createdAt) return 0;
  return left.createdAt < right.createdAt ? 1 : -1;
}

function scoreOf(rows: readonly LearningRow[]): number {
  let score = 0;
  for (const row of rows) {
    if (row.outcome === "accepted" || row.outcome === "matched") score += 1;
    else if (row.outcome === "edited") score += 0.5;
  }
  return score;
}

function learningRowOf(row: Row): LearningRow {
  const rawKind = textOrNull(row, "kind");
  const kind =
    rawKind !== null && (SUGGESTION_KINDS as readonly string[]).includes(rawKind)
      ? (rawKind as SuggestionKind)
      : "other";
  const rawOutcome = textOrNull(row, "outcome");
  return {
    kind,
    outcome: outcomeOf(rawOutcome),
    createdAt: text(row, "created_at"),
  };
}

function outcomeOf(value: string | null): SuggestionOutcome {
  switch (value) {
    case "accepted":
    case "edited":
    case "matched":
    case "ignored":
    case "dismissed":
    case "unseen":
      return value;
    default:
      return "unseen";
  }
}

function factsOf(row: Row): SuggestionFacts {
  return {
    text: textOrNull(row, "text"),
    cuts: cutsOf(textOrNull(row, "cuts")),
    shown_at: textOrNull(row, "shown_at"),
    used_at: textOrNull(row, "used_at"),
    dismissed_at: textOrNull(row, "dismissed_at"),
  };
}

function cutsOf(raw: string | null): readonly number[] | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.filter((value): value is number => typeof value === "number" && Number.isInteger(value));
}

function conversationOf(db: DatabaseSync, id: string): { readonly kind: string; readonly teamId: string | null } {
  const row = db.prepare("SELECT kind, team_id FROM conversations WHERE id = ?").get(id);
  if (row === undefined) return { kind: "main", teamId: null };
  return { kind: text(row, "kind"), teamId: textOrNull(row, "team_id") };
}
