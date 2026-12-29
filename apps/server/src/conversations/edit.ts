import type { DatabaseSync } from "node:sqlite";
import type { Attachment, MessageComment } from "@chaeyn/classify-protocol";
import { appendEvent } from "../db/database.js";
import { int, jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { bindAttachments } from "../media/store.js";
import { MethodError } from "../protocol/errors.js";
import { commentsOf } from "./messages.js";
import { hasCommentText } from "./comments.js";
import { recountUnread } from "./read.js";

export function editableMessage(
  db: DatabaseSync,
  conversationId: string,
  messageId: string,
): { readonly seq: number; readonly data: Record<string, unknown> } {
  const row = db
    .prepare("SELECT conversation_id, kind, replaced_by, seq, data FROM messages WHERE id = ?")
    .get(messageId);
  if (row === undefined || text(row, "conversation_id") !== conversationId) {
    throw new MethodError("not_found", `no message ${messageId}`);
  }
  if (text(row, "kind") !== "user" || textOrNull(row, "replaced_by") !== null || dataOf(row)["teamPost"] === true) {
    throw new MethodError("conflict", "that message cannot be edited");
  }
  return { seq: int(row, "seq"), data: dataOf(row) };
}

export function editMessage(
  db: DatabaseSync,
  input: {
    readonly conversationId: string;
    readonly messageId: string;
    readonly text: string;
    readonly attachments?: readonly Attachment[];
    readonly comments?: readonly MessageComment[];
    readonly now: string;
  },
): void {
  const edited = editableMessage(db, input.conversationId, input.messageId);
  const keptComments = input.comments ?? commentsOf(edited.data["comments"]);
  const keptAttachments =
    input.attachments !== undefined
      ? input.attachments.length
      : Array.isArray(edited.data["attachments"])
        ? edited.data["attachments"].length
        : 0;
  if (input.text.trim().length === 0 && !hasCommentText(keptComments) && (keptComments.length > 0 || keptAttachments === 0)) {
    throw new MethodError("invalid_params", "an edit with empty text needs at least one comment with text");
  }
  const { recall: _recall, ...kept } = edited.data;
  void _recall;
  const data: Record<string, unknown> = { ...kept };
  if (input.attachments !== undefined) {
    data["attachments"] = bindAttachments(db, input.conversationId, input.attachments);
  }
  if (input.comments !== undefined) {
    if (input.comments.length === 0) delete data["comments"];
    else data["comments"] = input.comments;
  }
  db.prepare("UPDATE messages SET text = ?, data = ? WHERE id = ?").run(input.text, JSON.stringify(data), input.messageId);
  const marked = db
    .prepare(
      `SELECT id FROM messages
       WHERE conversation_id = ? AND seq > ? AND replaced_by IS NULL
       ORDER BY seq ASC`,
    )
    .all(input.conversationId, edited.seq)
    .map((item) => text(item, "id"));
  for (const id of marked) {
    db.prepare("UPDATE messages SET replaced_by = ? WHERE id = ?").run(input.messageId, id);
  }
  appendEvent(db, { type: "message", ref: input.messageId, createdAt: input.now });
  for (const id of marked) appendEvent(db, { type: "message", ref: id, createdAt: input.now });
  recountUnread(db, input.conversationId);
}

function dataOf(row: Row): Record<string, unknown> {
  const value = jsonOrNull(row, "data");
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
