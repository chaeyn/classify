import type { DatabaseSync } from "node:sqlite";
import { choice, parse, type Choice, type ChoiceAnswer } from "@chaeyn/classify-protocol";
import { appendEvent } from "../db/database.js";
import { text } from "../db/rows.js";

interface Answering {
  readonly text: string;
  readonly replyTo?: string;
}

export function choiceOf(value: unknown): Choice | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(choice, value);
  return parsed.ok ? parsed.value : null;
}

export function choiceText(card: Pick<Choice, "question" | "options">): string {
  const rows = card.options.map((option) =>
    option.description === undefined ? `${option.key}. ${option.label}` : `${option.key}. ${option.label} — ${option.description}`,
  );
  return [card.question, "", ...rows].join("\n");
}

export function answerFor(card: Choice, cardId: string, message: Answering): ChoiceAnswer {
  if (message.replyTo !== cardId) return { by: "text" };
  const picked = card.options.find((option) => option.label === message.text.trim());
  return picked === undefined ? { by: "text" } : { by: "option", key: picked.key };
}

export function answerOpenChoices(db: DatabaseSync, conversationId: string, message: Answering, now: string): void {
  const cards = db
    .prepare(
      `SELECT id, data FROM messages
       WHERE conversation_id = ? AND kind = 'assistant' AND replaced_by IS NULL
         AND json_extract(data, '$.choice') IS NOT NULL`,
    )
    .all(conversationId);
  const replied = cards.filter((row) => text(row, "id") === message.replyTo);
  for (const row of replied.length > 0 ? replied : cards) {
    const id = text(row, "id");
    const data = JSON.parse(text(row, "data")) as Record<string, unknown>;
    const card = choiceOf(data["choice"]);
    if (card === null || card.answer !== undefined) continue;
    const answered = { ...data, choice: { ...card, answer: answerFor(card, id, message) } };
    db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(answered), id);
    appendEvent(db, { type: "message", ref: id, createdAt: now });
  }
}
