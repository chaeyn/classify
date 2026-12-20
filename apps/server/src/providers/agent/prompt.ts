import type { ModelContent, ModelRequest } from "../types.js";
import { newTurnFrom } from "../turn-input.js";
import { cleanHandoff, NEW_MESSAGE_MARKER } from "../handoff.js";
import { fileLines, imageBlocks, imageNameLines, type PromptBlock } from "./image-part.js";

type PromptPart = {
  readonly blocks: readonly PromptBlock[];
  readonly role: ModelContent["role"] | null;
  readonly droppable: boolean;
};

export function promptBlocks(request: ModelRequest, images: boolean, from = 0, maxBytes: number | null = null): PromptBlock[] {
  const messages = from === 0 ? cleanHandoff(request.messages) : request.messages;
  const fresh = newTurnFrom(messages);
  const note = request.note ?? "";
  const noteAt = note.length === 0 ? -1 : Math.min(Math.max(from, fresh), messages.length);
  const markerAt = from === 0 && fresh > 0 && fresh < messages.length && messages[fresh]?.role === "user" ? fresh : -1;
  const summaryNoteAt = from === 0 && messages !== request.messages ? 0 : -1;
  const protectedFrom = from === 0 ? Math.min(fresh, lastUserIndex(messages)) : fresh;
  const parts: PromptPart[] = [];
  if (from === 0 && request.system !== undefined && request.system.length > 0) {
    parts.push({ blocks: [{ type: "text", text: request.system }], role: null, droppable: false });
  }
  for (let index = from; index <= messages.length; index += 1) {
    if (index === noteAt) parts.push({ blocks: [{ type: "text", text: note }], role: null, droppable: false });
    if (index === markerAt) parts.push({ blocks: [{ type: "text", text: NEW_MESSAGE_MARKER }], role: null, droppable: false });
    const message = messages[index];
    if (message === undefined) continue;
    const messageBlocks: PromptBlock[] = [{ type: "text", text: blockText(message) }];
    if (message.role === "user") {
      const pictures = message.images ?? [];
      messageBlocks.push(...(index >= fresh ? imageBlocks(pictures, images) : imageNameLines(pictures)));
      messageBlocks.push(...fileLines(message.files ?? []));
    }
    parts.push({
      blocks: messageBlocks,
      role: message.role,
      droppable: from === 0 && index < protectedFrom && index !== summaryNoteAt,
    });
  }
  const all = parts.flatMap((part) => part.blocks);
  if (maxBytes === null || from !== 0 || textBytes(all) <= maxBytes) return finish(all);
  const droppable = parts.filter((part) => part.droppable);
  if (droppable.length === 0) return finish(all);
  const fixedBytes = parts.reduce((total, part) => (part.droppable ? total : total + textBytes(part.blocks)), 0);
  let keepStart = droppable.length;
  let keptBytes = 0;
  while (keepStart > 0) {
    const part = droppable[keepStart - 1];
    if (part === undefined) break;
    const dropped = keepStart - 1;
    const noteBytes = dropped > 0 ? Buffer.byteLength(omittedNote(dropped), "utf8") : 0;
    const bytes = textBytes(part.blocks);
    if (fixedBytes + keptBytes + bytes + noteBytes > maxBytes) break;
    keepStart -= 1;
    keptBytes += bytes;
  }
  while (keepStart < droppable.length) {
    const first = droppable[keepStart];
    if (first === undefined) break;
    const noteBytes = keepStart > 0 ? Buffer.byteLength(omittedNote(keepStart), "utf8") : 0;
    if (first.role === "user" && fixedBytes + keptBytes + noteBytes <= maxBytes) break;
    keptBytes -= textBytes(first.blocks);
    keepStart += 1;
  }
  const kept = new Set(droppable.slice(keepStart));
  const insertion = kept.size > 0 ? parts.find((part) => kept.has(part)) : droppable[0];
  const trimmed: PromptBlock[] = [];
  for (const part of parts) {
    if (part === insertion) trimmed.push({ type: "text", text: omittedNote(keepStart) });
    if (part.droppable && !kept.has(part)) continue;
    trimmed.push(...part.blocks);
  }
  return finish(trimmed);
}

function lastUserIndex(messages: readonly ModelContent[]): number {
  let found = -1;
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.role === "user") found = index;
  }
  return found === -1 ? messages.length : found;
}

function textBytes(blocks: readonly PromptBlock[]): number {
  let total = 0;
  for (const block of blocks) {
    if (block.type === "text") total += Buffer.byteLength(block.text, "utf8");
  }
  return total;
}

function omittedNote(count: number): string {
  const noun = count === 1 ? "message" : "messages";
  return `[Earlier conversation history omitted to fit the prompt size limit: ${String(count)} ${noun}.]`;
}

function finish(blocks: PromptBlock[]): PromptBlock[] {
  if (blocks.length === 0) return [{ type: "text", text: "" }];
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
