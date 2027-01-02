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
import { int, text, textOrNull, type Row } from "../db/rows.js";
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
  target: BackgroundTarget | null,
  replyTo: string | null,
): void {
  if (value.length === 0) return;
  const id = randomUUID();
  const now = host.now().toISOString();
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
        ...(target === null ? {} : { model: { account: target.account, model: target.model } }),
        ...(replyTo === null ? {} : { voiceReplyTo: replyTo }),
      },
      createdAt: now,
      unread: true,
    });
    appendEvent(host.db, { type: "message", ref: id, createdAt: now });
    writeTurnNotice(host.db, conversationId, id, now);
    clearPendingTranscript(host.db, replyTo);
  });
  host.hub.flush();
}

export interface CallRecapInput {
  readonly conversationId: string;
  readonly botId: string;
  readonly callId: string;
  readonly startedAt: Date;
  readonly endedAt: Date;
  readonly committedMessageIds: readonly string[];
}

interface RecapTurn {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
  readonly at: number;
  readonly rowid: number;
}

export function storeCallRecap(host: LoopHost, input: CallRecapInput): void {
  const transcript = recapTranscript(host.db, input.conversationId, input.committedMessageIds);
  const startedAt = input.startedAt.toISOString();
  const endedAt = input.endedAt.toISOString();
  const durationMs = Math.max(0, input.endedAt.getTime() - input.startedAt.getTime());
  const id = randomUUID();
  withTransaction(host.db, () => {
    insertMessage(host.db, {
      id,
      conversationId: input.conversationId,
      kind: "assistant",
      authorBotId: input.botId,
      turnId: null,
      text: "",
      data: {
        post: "reply",
        attachments: [],
        model: null,
        voiceCall: {
          callId: input.callId,
          startedAt,
          endedAt,
          durationSeconds: Math.floor(durationMs / 1000),
          durationMs,
          transcript: transcript.map((turn) => ({ role: turn.role, text: turn.text, at: turn.at })),
        },
      },
      createdAt: endedAt,
      unread: false,
    });
    appendEvent(host.db, { type: "message", ref: id, createdAt: endedAt });
  });
  host.hub.flush();
}

function recapTranscript(
  db: DatabaseSync,
  conversationId: string,
  committedMessageIds: readonly string[],
): RecapTurn[] {
  const byId = new Map<string, RecapTurn>();
  const add = (row: Row, role: "user" | "assistant"): void => {
    const id = text(row, "id");
    if (byId.has(id)) return;
    const body = textOrNull(row, "text") ?? "";
    if (role === "assistant" && body.trim().length === 0) return;
    const createdAt = text(row, "created_at");
    const parsed = Date.parse(createdAt);
    byId.set(id, {
      id,
      role,
      text: body,
      createdAt,
      at: Number.isFinite(parsed) ? parsed : 0,
      rowid: int(row, "rowid"),
    });
  };
  const replySelect = "SELECT id, text, created_at, rowid FROM messages WHERE kind = 'assistant' AND replaced_by IS NULL";
  for (const messageId of committedMessageIds) {
    const user = db
      .prepare("SELECT id, text, created_at, rowid, turn_id FROM messages WHERE id = ? AND kind = 'user'")
      .get(messageId);
    if (user === undefined) continue;
    add(user, "user");
    for (const row of db
      .prepare(`${replySelect} AND conversation_id = ? AND json_extract(data, '$.voiceReplyTo') = ?`)
      .all(conversationId, messageId)) {
      add(row, "assistant");
    }
    const turnId = textOrNull(user, "turn_id");
    if (turnId !== null) {
      for (const row of db.prepare(`${replySelect} AND turn_id = ?`).all(turnId)) add(row, "assistant");
    }
    for (const row of db
      .prepare(
        `SELECT messages.id AS id, messages.text AS text, messages.created_at AS created_at, messages.rowid AS rowid
         FROM messages JOIN turns ON turns.id = messages.turn_id
         WHERE messages.kind = 'assistant' AND messages.replaced_by IS NULL
           AND json_extract(turns.team, '$.post') = ?`,
      )
      .all(messageId)) {
      add(row, "assistant");
    }
  }
  return [...byId.values()].sort((left, right) => {
    if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? -1 : 1;
    return left.rowid - right.rowid;
  });
}
