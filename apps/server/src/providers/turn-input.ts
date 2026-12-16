import type { ModelContent } from "./types.js";

export function newTurnFrom(messages: readonly ModelContent[]): number {
  const marked = lastIndex(messages, (message) => message.role === "user" && message.turnStart === true);
  if (marked !== -1) return marked;
  const assistant = lastIndex(messages, (message) => message.role === "assistant");
  if (assistant === -1) return lastUserIndex(messages);
  const pictured = picturedUserFrom(messages, assistant + 1);
  if (pictured !== -1) return pictured;
  const reply = lastIndex(messages, (message) => message.role === "assistant" && (message.toolCalls?.length ?? 0) === 0);
  if (reply === -1) return lastUserIndex(messages);
  if (reply + 1 >= messages.length) return reply + 1;
  if (messages[reply + 1]?.role === "user") return reply + 1;
  return lastUserIndex(messages);
}

function lastUserIndex(messages: readonly ModelContent[]): number {
  const index = lastIndex(messages, (message) => message.role === "user");
  return Math.max(0, index);
}

function picturedUserFrom(messages: readonly ModelContent[], from: number): number {
  let firstUser = -1;
  for (let index = from; index < messages.length; index += 1) {
    const message = messages[index];
    if (message === undefined || message.role !== "user") continue;
    if (firstUser === -1) firstUser = index;
    if ((message.images?.length ?? 0) > 0) return firstUser;
  }
  return -1;
}

function lastIndex(messages: readonly ModelContent[], match: (message: ModelContent) => boolean): number {
  let found = -1;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message !== undefined && match(message)) found = index;
  }
  return found;
}
