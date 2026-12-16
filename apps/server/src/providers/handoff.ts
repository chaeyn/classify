import { newTurnFrom } from "./turn-input.js";
import type { ModelContent } from "./types.js";

export const NEW_MESSAGE_MARKER = "New message from the user:";

export function cleanHandoff(messages: readonly ModelContent[]): readonly ModelContent[] {
  const fresh = newTurnFrom(messages);
  if (fresh <= 0 || fresh >= messages.length) return messages;
  const history = messages.slice(0, fresh);
  const current = messages.slice(fresh);
  const { kept, dropped } = wholeHistory(history);
  if (dropped.length === 0) return messages;
  return [{ role: "user", text: omittedNote(dropped) }, ...kept, ...current];
}

function wholeHistory(history: readonly ModelContent[]): { readonly kept: ModelContent[]; readonly dropped: ModelContent[] } {
  const dropped: ModelContent[] = [];
  const kept: ModelContent[] = [];
  const calls = new Set<string>();
  let rooted = false;
  for (const message of history) {
    if (message.role === "user") {
      rooted = true;
      calls.clear();
      kept.push(message);
      continue;
    }
    if (message.role === "tool") {
      if (rooted && calls.has(message.callId)) {
        calls.delete(message.callId);
        kept.push(message);
      } else {
        dropped.push(message);
      }
      continue;
    }
    const toolCalls = message.toolCalls ?? [];
    if (!rooted && toolCalls.length > 0) {
      dropped.push(message);
      continue;
    }
    for (const call of toolCalls) calls.add(call.id);
    kept.push(message);
  }
  return { kept, dropped };
}

function omittedNote(dropped: readonly ModelContent[]): string {
  const tools: string[] = [];
  let callCount = 0;
  let resultCount = 0;
  for (const message of dropped) {
    if (message.role === "assistant") {
      const calls = message.toolCalls ?? [];
      callCount += calls.length;
      for (const call of calls) {
        if (!tools.includes(call.name)) tools.push(call.name);
      }
    } else if (message.role === "tool") {
      resultCount += 1;
    }
  }
  const count = dropped.length;
  const parts = [`${String(count)} earlier ${count === 1 ? "message" : "messages"}`];
  if (callCount > 0) {
    const names = tools.slice(0, 8).join(", ");
    parts.push(`${String(callCount)} tool ${callCount === 1 ? "call" : "calls"}${names.length > 0 ? ` (${names}${tools.length > 8 ? ", ..." : ""})` : ""}`);
  }
  if (resultCount > 0) parts.push(`${String(resultCount)} tool ${resultCount === 1 ? "result" : "results"}`);
  return `[Earlier conversation history omitted to start at a complete user message: ${parts.join(", ")}.]`;
}
