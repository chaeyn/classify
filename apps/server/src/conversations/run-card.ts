import type { DatabaseSync } from "node:sqlite";
import { isPlainObject, parse, runCard, type RunCard, type RunOutcome } from "@chaeyn/classify-protocol";
import { appendEvent } from "../db/database.js";
import { text, type Row } from "../db/rows.js";

export function runOf(value: unknown): RunCard | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(runCard, value);
  return parsed.ok ? parsed.value : null;
}

interface StoredRunCard {
  readonly messageId: string;
  readonly command: string;
  readonly binding: string;
  readonly outcome: RunOutcome | null;
  readonly device: string | null;
}

export function readRunCard(db: DatabaseSync, approvalId: string): StoredRunCard | null {
  const found = findCard(db, approvalId);
  if (found === null) return null;
  return {
    messageId: found.messageId,
    command: found.card.command,
    binding: found.card.binding,
    outcome: found.card.outcome ?? null,
    device: found.card.device ?? null,
  };
}

export function writeRunOutcome(db: DatabaseSync, approvalId: string, outcome: RunOutcome, now: string): boolean {
  return storeOutcome(db, approvalId, outcome, now);
}

export function markRunDismissed(db: DatabaseSync, approvalId: string, now: string): void {
  storeOutcome(db, approvalId, { by: "dismissed" }, now);
}

interface FoundCard {
  readonly messageId: string;
  readonly data: Record<string, unknown>;
  readonly card: RunCard;
}

function findCard(db: DatabaseSync, approvalId: string): FoundCard | null {
  const row = db
    .prepare(
      `SELECT id, data FROM messages
       WHERE json_extract(data, '$.run.approval') = ?
       ORDER BY rowid DESC
       LIMIT 1`,
    )
    .get(approvalId);
  if (row === undefined) return null;
  return parseRow(row);
}

function parseRow(row: Row): FoundCard | null {
  const raw = text(row, "data");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const card = runOf(parsed["run"]);
  if (card === null) return null;
  return { messageId: text(row, "id"), data: parsed, card };
}

function storeOutcome(db: DatabaseSync, approvalId: string, outcome: RunOutcome, now: string): boolean {
  const found = findCard(db, approvalId);
  if (found === null || found.card.outcome !== undefined) return false;
  const next = { ...found.data, run: { ...found.card, outcome } };
  const updated = db
    .prepare("UPDATE messages SET data = ? WHERE id = ? AND json_extract(data, '$.run.outcome') IS NULL")
    .run(JSON.stringify(next), found.messageId);
  if (Number(updated.changes) === 0) return false;
  appendEvent(db, { type: "message", ref: found.messageId, createdAt: now });
  return true;
}
