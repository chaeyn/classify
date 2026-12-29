import type { DatabaseSync } from "node:sqlite";
import {
  COMMENT_QUOTE_MAX,
  COMMENT_TEXT_MAX,
  MESSAGE_COMMENTS_MAX,
  commentInput,
  parse,
  type CommentInput,
  type MessageComment,
} from "@chaeyn/classify-protocol";
import { text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";

export interface ResolvedComment {
  readonly comment: MessageComment;
  readonly authorBotId: string | null;
  readonly conversationId: string;
  readonly inSeat: boolean;
}

export const COMMENT_ONLY_NOTE = "The person did not write a separate message; the marked comments above are the request.";

interface SourceRow {
  readonly conversationId: string;
  readonly kind: string;
  readonly authorBotId: string | null;
  readonly authorName: string | null;
  readonly text: string;
  readonly sourceKind: string | null;
  readonly sourceTeamId: string | null;
}

export function resolveComments(
  db: DatabaseSync,
  conversationId: string,
  inputs: readonly CommentInput[],
  options: { readonly text: string; readonly hasAttachments?: boolean },
): MessageComment[] {
  return resolveCommentDetails(db, conversationId, inputs, options).map((entry) => entry.comment);
}

export function resolveCommentDetails(
  db: DatabaseSync,
  conversationId: string,
  inputs: readonly CommentInput[],
  options: { readonly text: string; readonly hasAttachments?: boolean },
): ResolvedComment[] {
  const conversation = db.prepare("SELECT kind FROM conversations WHERE id = ?").get(conversationId);
  if (conversation === undefined) throw new MethodError("not_found", `no conversation ${conversationId}`);
  const team = text(conversation, "kind") === "team";
  if (inputs.length > MESSAGE_COMMENTS_MAX) {
    throw new MethodError("invalid_params", `at most ${String(MESSAGE_COMMENTS_MAX)} comments`);
  }
  const sources = new Map<string, SourceRow | null>();
  const resolved: ResolvedComment[] = [];
  for (const input of inputs) {
    const raw = input as unknown as Readonly<Record<string, unknown>>;
    const parsed = parse(commentInput, {
      source: raw["source"],
      quote: raw["quote"],
      ...(raw["comment"] === undefined ? {} : { comment: raw["comment"] }),
      ...(raw["occurrence"] === undefined ? {} : { occurrence: raw["occurrence"] }),
    });
    if (!parsed.ok) {
      const issue = parsed.issues[0];
      throw new MethodError(
        "invalid_params",
        `bad comment${issue === undefined ? "" : ` at ${issue.path}: ${issue.message}`}`,
      );
    }
    const quote = parsed.value.quote.trim();
    if (quote.length === 0) throw new MethodError("invalid_params", "a comment quote must not be blank");
    if (quote.length > COMMENT_QUOTE_MAX) {
      throw new MethodError("invalid_params", `a comment quote may be at most ${String(COMMENT_QUOTE_MAX)} characters`);
    }
    const commentText = parsed.value.comment?.trim();
    if (commentText !== undefined && commentText.length > COMMENT_TEXT_MAX) {
      throw new MethodError("invalid_params", `a comment may be at most ${String(COMMENT_TEXT_MAX)} characters`);
    }
    const sourceId = parsed.value.source;
    let row = sources.get(sourceId);
    if (row === undefined && !sources.has(sourceId)) {
      row = sourceRow(db, sourceId);
      sources.set(sourceId, row);
    }
    if (row === undefined || row === null) throw new MethodError("not_found", `no message ${sourceId}`);
    const inTeam = row.conversationId === conversationId;
    const inSeat = team && row.sourceKind === "seat" && row.sourceTeamId === conversationId;
    if (!inTeam && !inSeat) throw new MethodError("not_found", `no message ${sourceId} in this conversation`);
    if (row.kind !== "user" && row.kind !== "assistant") {
      throw new MethodError("invalid_params", `message ${sourceId} cannot be quoted`);
    }
    if (row.text.trim().length === 0) throw new MethodError("invalid_params", `message ${sourceId} has no text to quote`);
    const author = row.authorBotId === null ? null : (row.authorName ?? row.authorBotId);
    const comment: MessageComment = {
      source: sourceId,
      quote,
      ...(commentText === undefined || commentText.length === 0 ? {} : { comment: commentText }),
      ...(parsed.value.occurrence === undefined ? {} : { occurrence: parsed.value.occurrence }),
      ...(author === null ? {} : { author }),
    };
    resolved.push({ comment, authorBotId: row.authorBotId, conversationId: row.conversationId, inSeat });
  }
  if (
    options.text.trim().length === 0 &&
    !hasCommentText(resolved.map((entry) => entry.comment)) &&
    (resolved.length > 0 || options.hasAttachments !== true)
  ) {
    throw new MethodError("invalid_params", "a message with empty text needs at least one comment with text");
  }
  return resolved;
}

export function hasCommentText(comments: readonly MessageComment[]): boolean {
  return comments.some((item) => item.comment !== undefined && item.comment.trim().length > 0);
}

export function markedCommentsSection(comments: readonly MessageComment[]): string {
  if (comments.length === 0) return "";
  const lines = ["The person marked parts of earlier messages:"];
  comments.forEach((item, index) => {
    lines.push(`${String(index + 1)}. From ${item.author ?? "the person"}:`);
    for (const line of item.quote.split("\n")) lines.push(line.length > 0 ? `   > ${line}` : "   >");
    if (item.comment !== undefined && item.comment.length > 0) lines.push(`   Comment: ${item.comment}`);
  });
  return lines.join("\n");
}

export function bodyWithComments(comments: readonly MessageComment[], body: string): string {
  const section = markedCommentsSection(comments);
  if (section.length === 0) return body;
  if (body.trim().length > 0) return `${section}\n\n${body}`;
  return `${section}\n\n${COMMENT_ONLY_NOTE}`;
}

export function commentFallback(comments: readonly MessageComment[]): string | null {
  const withComment = comments.find((item) => item.comment !== undefined && item.comment.trim().length > 0);
  if (withComment?.comment !== undefined) return withComment.comment;
  const withQuote = comments.find((item) => item.quote.trim().length > 0);
  return withQuote?.quote ?? null;
}

function sourceRow(db: DatabaseSync, id: string): SourceRow | null {
  const row = db
    .prepare(
      `SELECT messages.conversation_id AS conversation_id, messages.kind AS kind, messages.text AS text,
              messages.author_bot_id AS author_bot_id, bots.name AS author_name,
              conversations.kind AS source_kind, conversations.team_id AS source_team_id
       FROM messages
       LEFT JOIN bots ON bots.id = messages.author_bot_id
       LEFT JOIN conversations ON conversations.id = messages.conversation_id
       WHERE messages.id = ?`,
    )
    .get(id);
  if (row === undefined) return null;
  return {
    conversationId: text(row, "conversation_id"),
    kind: text(row, "kind"),
    authorBotId: textOrNull(row, "author_bot_id"),
    authorName: textOrNull(row, "author_name"),
    text: textOrNull(row, "text") ?? "",
    sourceKind: textOrNull(row, "source_kind"),
    sourceTeamId: textOrNull(row, "source_team_id"),
  };
}
