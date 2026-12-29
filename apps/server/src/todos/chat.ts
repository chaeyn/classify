import { randomUUID } from "node:crypto";
import type { Params, Result } from "@chaeyn/classify-protocol";
import { resolveComments } from "../conversations/comments.js";
import { insertMessage } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import type { LoopHost } from "../loop/engine.js";
import { bindAttachments } from "../media/store.js";
import { MethodError } from "../protocol/errors.js";
import { matchTodoAddPhrase } from "./phrase.js";
import { addTodo } from "./todos.js";

export function sendTodoPhrase(host: LoopHost, params: Params<"conversation.send">): Result<"conversation.send"> | null {
  const phrase = matchTodoAddPhrase(params.text);
  if (phrase === null) return null;
  const conversation = host.db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(params.conversation);
  if (conversation === undefined) return null;
  const existing = host.db.prepare("SELECT conversation_id, turn_id FROM messages WHERE id = ?").get(params.id);
  if (existing !== undefined) {
    if (text(existing, "conversation_id") !== params.conversation) {
      throw new MethodError("conflict", "that message id belongs to another conversation");
    }
    return { message: params.id, turn: textOrNull(existing, "turn_id") ?? params.id };
  }
  const now = host.now();
  const createdAt = now.toISOString();
  withTransaction(host.db, () => {
    if (params.replyTo !== undefined) {
      const target = host.db
        .prepare("SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?")
        .get(params.replyTo, params.conversation);
      if (target === undefined) {
        throw new MethodError("not_found", `no message ${params.replyTo} in this conversation`);
      }
    }
    const attachments = bindAttachments(host.db, params.conversation, params.attachments ?? []);
    const comments = resolveComments(host.db, params.conversation, params.comments ?? [], {
      text: params.text,
      hasAttachments: attachments.length > 0,
    });
    const todo = addTodo(host.db, { text: phrase, source: "chat" }, now);
    insertMessage(host.db, {
      id: params.id,
      conversationId: params.conversation,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: params.text,
      data: {
        attachments,
        ...(comments.length === 0 ? {} : { comments }),
        ...(params.replyTo === undefined ? {} : { replyTo: params.replyTo }),
      },
      createdAt,
      unread: false,
    });
    appendEvent(host.db, { type: "message", ref: params.id, createdAt });
    const noticeId = randomUUID();
    insertMessage(host.db, {
      id: noticeId,
      conversationId: params.conversation,
      kind: "event",
      authorBotId: null,
      turnId: null,
      text: `Added to today's list: ${todo.text}`,
      data: { type: "todo-added" },
      createdAt,
      unread: false,
    });
    appendEvent(host.db, { type: "message", ref: noticeId, createdAt });
  });
  host.hub.flush();
  return { message: params.id, turn: params.id };
}
