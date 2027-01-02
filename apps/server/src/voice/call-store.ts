import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  choice as choiceSchema,
  isPlainObject,
  parse,
  runCard as runCardSchema,
  secretCard as secretCardSchema,
  type VoiceCallWaitingFor,
} from "@chaeyn/classify-protocol";
import { insertMessage } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import type { LoopHost } from "../loop/engine.js";
import { writeTurnNotice } from "../loop/notice.js";
import type { BackgroundTarget } from "../models/tasks.js";

export function pendingWaitingFor(host: LoopHost, conversationId: string): VoiceCallWaitingFor | null {
  const rows = host.db
    .prepare(
      `SELECT data FROM messages
       WHERE conversation_id = ? AND kind = 'assistant' AND replaced_by IS NULL
         AND (json_extract(data, '$.choice') IS NOT NULL
           OR json_extract(data, '$.run') IS NOT NULL
           OR json_extract(data, '$.secret') IS NOT NULL)
       ORDER BY seq DESC LIMIT 50`,
    )
    .all(conversationId);
  for (const row of rows) {
    let data: unknown;
    try {
      data = JSON.parse(text(row, "data")) as unknown;
    } catch {
      continue;
    }
    if (!isPlainObject(data)) continue;
    if (data["choice"] !== undefined) {
      const card = parse(choiceSchema, data["choice"]);
      if (card.ok && card.value.answer === undefined) return "choice";
    }
    if (data["run"] !== undefined) {
      const card = parse(runCardSchema, data["run"]);
      if (card.ok && card.value.outcome === undefined) return "approval";
    }
    if (data["secret"] !== undefined) {
      const card = parse(secretCardSchema, data["secret"]);
      if (card.ok && card.value.outcome === undefined && Date.parse(card.value.expiresAt) > host.now().getTime()) {
        return "approval";
      }
    }
  }
  const approval = host.db
    .prepare(
      `SELECT kind FROM approvals
       WHERE conversation_id = ? AND status = 'pending' AND expires_at > ?
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(conversationId, host.now().toISOString());
  if (approval !== undefined) return text(approval, "kind") === "draft" ? "draft" : "approval";
  return null;
}

export function pendingTranscript(db: DatabaseSync, messageId: string | null): boolean {
  if (messageId === null) return false;
  return (
    db
      .prepare("SELECT 1 FROM messages WHERE id = ? AND turn_id IS NULL AND json_extract(data, '$.voiceCall') = 1")
      .get(messageId) !== undefined
  );
}

export function clearPendingTranscript(db: DatabaseSync, messageId: string | null): void {
  if (messageId === null) return;
  db.prepare("UPDATE messages SET data = json_remove(data, '$.voiceCall') WHERE id = ? AND json_extract(data, '$.voiceCall') = 1").run(
    messageId,
  );
}

function newestPendingTranscript(db: DatabaseSync, conversationId: string): string | null {
  const row = db
    .prepare(
      `SELECT id FROM messages
       WHERE conversation_id = ? AND kind = 'user' AND author_bot_id IS NULL AND turn_id IS NULL AND replaced_by IS NULL
         AND json_extract(data, '$.voiceCall') = 1
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(conversationId);
  return row === undefined ? null : text(row, "id");
}

export function storeTranscript(host: LoopHost, conversationId: string, value: string): string {
  const id = randomUUID();
  const now = host.now().toISOString();
  withTransaction(host.db, () => {
    insertMessage(host.db, {
      id,
      conversationId,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: value,
      data: { attachments: [], voiceCall: true },
      createdAt: now,
      unread: false,
    });
    appendEvent(host.db, { type: "message", ref: id, createdAt: now });
  });
  host.hub.flush();
  return id;
}

export function storeAssistantMessage(
  host: LoopHost,
  conversationId: string,
  botId: string,
  value: string,
  target: BackgroundTarget,
  replyTo: string | null = null,
): void {
  if (value.length === 0) return;
  const id = randomUUID();
  const now = host.now().toISOString();
  const targetId = replyTo ?? newestPendingTranscript(host.db, conversationId);
  withTransaction(host.db, () => {
    insertMessage(host.db, {
      id,
      conversationId,
      kind: "assistant",
      authorBotId: botId,
      turnId: null,
      text: value,
      data: {
        post: "reply",
        attachments: [],
        model: { account: target.account, model: target.model },
        ...(targetId === null ? {} : { voiceReplyTo: targetId }),
      },
      createdAt: now,
      unread: true,
    });
    appendEvent(host.db, { type: "message", ref: id, createdAt: now });
    writeTurnNotice(host.db, conversationId, id, now);
    clearPendingTranscript(host.db, targetId);
  });
  host.hub.flush();
}
