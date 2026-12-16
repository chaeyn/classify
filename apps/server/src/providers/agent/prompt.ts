import type { ModelContent, ModelRequest } from "../types.js";
import { newTurnFrom } from "../turn-input.js";
import { cleanHandoff, NEW_MESSAGE_MARKER } from "../handoff.js";
import { fileLines, imageBlocks, imageNameLines, type PromptBlock } from "./image-part.js";

;

export function promptBlocks(request: ModelRequest, images: boolean, from = 0): PromptBlock[] {
  const blocks: PromptBlock[] = [];
  const messages = from === 0 ? cleanHandoff(request.messages) : request.messages;
  const fresh = newTurnFrom(messages);
  const note = request.note ?? "";
  const noteAt = note.length === 0 ? -1 : Math.min(Math.max(from, fresh), messages.length);
  const markerAt = from === 0 && fresh > 0 && fresh < messages.length && messages[fresh]?.role === "user" ? fresh : -1;
  if (from === 0 && request.system !== undefined && request.system.length > 0) blocks.push({ type: "text", text: request.system });
  for (let index = from; index <= messages.length; index += 1) {
    if (index === noteAt) blocks.push({ type: "text", text: note });
    if (index === markerAt) blocks.push({ type: "text", text: NEW_MESSAGE_MARKER });
    const message = messages[index];
    if (message === undefined) continue;
    blocks.push({ type: "text", text: blockText(message) });
    if (message.role !== "user") continue;
    const pictures = message.images ?? [];
    blocks.push(...(index >= fresh ? imageBlocks(pictures, images) : imageNameLines(pictures)));
    blocks.push(...fileLines(message.files ?? []));
  }
  if (blocks.length === 0) blocks.push({ type: "text", text: "" });
  return blocks;
}

function blockText(message: ModelContent): string {
  if (message.role === "assistant") {
    const calls = (message.toolCalls ?? []).map((call) => `${call.name} ${call.arguments}`).join("\n");
    if (message.text.length === 0) return calls;
    if (calls.length === 0) return message.text;
    return `${message.text}\n${calls}`;
  }
  return message.text;
}
