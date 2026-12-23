import type { DatabaseSync } from "node:sqlite";
import type { EventData, Message } from "@chaeyn/classify-protocol";
import { readBot } from "../bots/bots.js";
import { readProtocolMessage, readProtocolTurn } from "../conversations/messages.js";
import { appendEvent } from "../db/database.js";
import { text } from "../db/rows.js";
import { isBotHidden } from "../prefs/prefs.js";

type NoticeKind = EventData<"notice">["kind"];

export function noticeKind(db: DatabaseSync, message: Message): NoticeKind | null {
  if (message.kind === "assistant") {
    if (message.post !== "reply") return null;
    if (message.choice !== undefined || message.secret !== undefined) return "input";
    if (message.run !== undefined) return "approval";
    return "reply";
  }
  if (message.kind === "card") {
    if (message.error !== undefined) return "failed";
    if (message.turn === null) return "reply";
    const turn = readProtocolTurn(db, message.turn);
    return turn !== null && turn.state === "error" ? "failed" : "reply";
  }
  if (message.kind === "event") return message.type === "turn-failed" ? "failed" : null;
  return null;
}

function teamTurnRow(db: DatabaseSync, messageId: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM messages JOIN turns ON turns.id = messages.turn_id
         WHERE messages.id = ? AND turns.team IS NOT NULL LIMIT 1`,
      )
      .get(messageId) !== undefined
  );
}

export function writeTurnNotice(db: DatabaseSync, conversationId: string, messageId: string, now: string): void {
  const row = db.prepare("SELECT bot_id, kind FROM conversations WHERE id = ?").get(conversationId);
  if (row === undefined) return;
  const botId = text(row, "bot_id");
  if (readBot(db, botId) === null) return;
  if (text(row, "kind") === "main" && teamTurnRow(db, messageId)) return;
  const message = readProtocolMessage(db, messageId);
  if (message !== null && text(row, "kind") === "main" && isBotHidden(db, botId)) {
    const kind = noticeKind(db, message);
    if (kind === "reply" || kind === "worker") return;
  }
  appendEvent(db, { type: "notice", ref: messageId, createdAt: now });
}
