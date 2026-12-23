import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type Params, type Result } from "@chaeyn/classify-protocol";
import { readBot, readConversation } from "../bots/bots.js";
import { dropConversation } from "../conversations/drop.js";
import { listStoredMessages } from "../conversations/messages.js";
import { withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { sendConversation, stopConversation, type LoopHost } from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import { mainConversationOf } from "./context.js";
import { expireQuick, expiresAt } from "./store.js";

const CLEAR_WAIT_MS = 5_000;
const CLEAR_POLL_MS = 50;
const ANSWER_CAP = 200_000;

export function openQuick(host: LoopHost, params: Params<"quick.open">): Result<"quick.open"> {
  const now = host.now();
  expireQuick(host.db, now);
  if (readBot(host.db, params.bot) === null) throw new MethodError("not_found", `no bot ${params.bot}`);
  const stored = withTransaction(host.db, () => {
    const existing = host.db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'quick'").get(params.bot);
    if (existing !== undefined) return text(existing, "id");
    const id = randomUUID();
    host.db
      .prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'quick', ?)")
      .run(id, params.bot, now.toISOString());
    return id;
  });
  const conversation = readConversation(host.db, stored);
  const created = host.db.prepare("SELECT created_at FROM conversations WHERE id = ?").get(stored);
  if (conversation === null || created === undefined) throw new Error("quick conversation was not stored");
  return { conversation, expiresAt: expiresAt(text(created, "created_at")) };
}

export async function clearQuick(host: LoopHost, params: Params<"quick.clear">): Promise<Record<string, never>> {
  const row = host.db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'quick'").get(params.bot);
  if (row === undefined) return {};
  const id = text(row, "id");
  stopConversation(host, { conversation: id, key: randomUUID() });
  const deadline = Date.now() + CLEAR_WAIT_MS;
  while (turnRunning(host.db, id)) {
    if (Date.now() > deadline) throw new MethodError("conflict", "the quick chat is still answering");
    await new Promise((resolve) => setTimeout(resolve, CLEAR_POLL_MS));
  }
  withTransaction(host.db, () => {
    dropConversation(host.db, id);
  });
  return {};
}

export function continueInMain(host: LoopHost, params: Params<"quick.continue">): Result<"quick.continue"> {
  const conversation = readConversation(host.db, params.conversation);
  if (conversation === null || conversation.kind !== "quick") {
    throw new MethodError("not_found", `no quick chat ${params.conversation}`);
  }
  const mainId = mainConversationOf(host.db, conversation.bot);
  if (mainId === null) throw new MethodError("not_found", "the bot has no main conversation");
  const rows = listStoredMessages(host.db, params.conversation).map((row) => row.message);
  const question = rows.find((message) => message.id === params.message);
  if (question === undefined || question.kind !== "user") {
    throw new MethodError("invalid_params", "message is not a question in this quick chat");
  }
  const answer = rows
    .filter((message) => message.kind === "assistant" && message.post === "reply" && message.turn === question.turn)
    .at(-1);
  if (answer === undefined || answer.kind !== "assistant") {
    throw new MethodError("conflict", "that question has no answer yet");
  }
  const body = ["From a quick chat:", "", `Q: ${question.text}`, "", `A: ${answer.text.slice(0, ANSWER_CAP)}`].join("\n");
  return sendConversation(host, { conversation: mainId, id: params.id, text: body });
}

function turnRunning(db: DatabaseSync, conversationId: string): boolean {
  return db.prepare("SELECT 1 FROM turns WHERE conversation_id = ? AND status = 'running' LIMIT 1").get(conversationId) !== undefined;
}
