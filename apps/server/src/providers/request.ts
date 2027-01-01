import { closeSync, openSync } from "node:fs";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { imageNameLine } from "./agent/image-part.js";
import type { Wire } from "./reduce.js";
import { newTurnFrom } from "./turn-input.js";
import { ProviderError, type ModelContent, type ModelRequest, type ModelTool } from "./types.js";

const DEFAULT_MAX_TOKENS = 4096;

export const WIRE_PATH: Record<Wire, string> = {
  messages: "/messages",
  responses: "/responses",
  "chat-completions": "/chat/completions",
};

export type BuiltRequest = {
  readonly path: string;
  readonly body: Readonly<Record<string, unknown>>;
};

export function buildRequest(wire: Wire, request: ModelRequest): BuiltRequest {
  const maxTokens = request.maxTokens ?? DEFAULT_MAX_TOKENS;
  if (wire === "chat-completions") return buildChatRequest(request, maxTokens);
  if (wire === "messages") {
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: maxTokens,
      stream: true,
      messages: [...messagesOf(request.messages), ...noteOf(request.note)],
    };
    if (request.system !== undefined && request.system.length > 0) body.system = request.system;
    const tools = request.tools?.map(messageTool);
    if (tools !== undefined && tools.length > 0) body.tools = tools;
    const effort = effortOf(request);
    if (effort !== null) body.output_config = { effort };
    return { path: WIRE_PATH.messages, body };
  }
  return buildResponsesRequest(request, "api-key");
}

export function buildResponsesRequest(request: ModelRequest, access: "api-key" | "plan"): BuiltRequest {
  const prefix = request.historyLength !== undefined && BREAKPOINT_MODELS.has(request.model);
  const cache = access === "api-key" && prefix ? responseBreakpoints(request) : null;
  const plan = access === "plan" && prefix;
  const work = plan ? planWorkNote(request) : undefined;
  const current = work === undefined ? request.note : request.note?.slice(work.text.length + 2);
  const answers = plan && request.tools?.length ? request.teamAnswers : undefined;
  const replace = answers?.replace;
  const assigned = replace !== undefined && current === replace.text && replace.post.role === "user"
    && answers?.labels.has(replace.post) && request.messages.includes(replace.post);
  const note = noteOf(assigned ? undefined : current);
  const position = plan && note.length > 0 ? planNotePosition(request) : request.messages.length;
  const messages = assigned ? planWorkerMessages(request) : request.messages;
  const input = responsesOf(messages, cache, note, position, work, answers?.labels);
  const system = request.system ?? "";
  if (prefix && system.length > 0) input.unshift({ role: "developer", content: [responseText(system, cache !== null)] });
  const body: Record<string, unknown> = {
    model: request.model,
    stream: true,
    store: false,
    max_output_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
    include: ["reasoning.encrypted_content"],
    input,
  };
  if (cache !== null) body.prompt_cache_options = { mode: "explicit" };
  if (!prefix && system.length > 0) body.instructions = system;
  if (request.tools !== undefined && request.tools.length > 0) body.tools = responseTools(request.tools);
  const effort = effortOf(request);
  if (effort !== null) body.reasoning = { effort };
  if (request.cacheKey !== undefined) body.prompt_cache_key = request.cacheKey;
  return { path: WIRE_PATH.responses, body };
}

function buildChatRequest(request: ModelRequest, maxTokens: number): BuiltRequest {
  const effort = effortOf(request);
  return {
    path: WIRE_PATH["chat-completions"],
    body: {
      model: request.model,
      max_tokens: maxTokens,
      stream: true,
      stream_options: { include_usage: true },
      messages: chatMessagesOf(request),
      tools: request.tools?.map(chatTool) ?? [],
      ...(effort === null ? {} : { reasoning_effort: effort }),
    },
  };
}

function effortOf(request: ModelRequest): string | null {
  const effort = request.effort;
  if (effort === undefined || effort.length === 0) return null;
  return effort;
}

function chatTool(tool: ModelTool): Readonly<Record<string, unknown>> {
  return { type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } };
}

function chatMessagesOf(request: ModelRequest): unknown[] {
  const out: unknown[] = [];
  const fresh = newTurnFrom(request.messages);
  if (request.system !== undefined && request.system.length > 0) out.push({ role: "system", content: request.system });
  for (let index = 0; index < request.messages.length; index += 1) {
    const message = request.messages[index];
    if (message === undefined) continue;
    if (message.role === "user") {
      out.push({ role: "user", content: messageParts(message) ? chatBlocks(message, index >= fresh) : message.text });
      continue;
    }
    if (message.role === "tool") {
      out.push({ role: "tool", tool_call_id: message.callId, content: message.text });
      continue;
    }
    out.push(chatAssistant(message));
  }
  return [...out, ...noteOf(request.note)];
}

function noteOf(note: string | undefined): unknown[] {
  return note === undefined || note.length === 0 ? [] : [{ role: "user", content: note }];
}

function chatAssistant(message: Extract<ModelContent, { role: "assistant" }>): Readonly<Record<string, unknown>> {
  const calls = message.toolCalls ?? [];
  if (calls.length === 0) return { role: "assistant", content: message.text };
  return {
    role: "assistant",
    content: message.text.length > 0 ? message.text : null,
    tool_calls: calls.map((call) => ({
      ...call.extra,
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments.length > 0 ? call.arguments : "{}" },
    })),
  };
}

function chatBlocks(message: UserContent, bytes: boolean): unknown[] {
  const blocks: unknown[] = [];
  if (message.text.length > 0) blocks.push({ type: "text", text: message.text });
  for (const image of message.images ?? []) blocks.push(imagePart("chat-completions", image, bytes));
  for (const file of message.files ?? []) {
    assertReadable("chat-completions", file.path);
    blocks.push({ type: "text", text: fileText(file) });
  }
  return blocks;
}

function messageTool(tool: ModelTool): Readonly<Record<string, unknown>> {
  return { name: tool.name, description: tool.description, input_schema: tool.parameters };
}

function responseTools(tools: readonly ModelTool[]): Readonly<Record<string, unknown>>[] {
  const strict = tools.every(isStrictTool);
  return tools.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    strict,
  }));
}

function isStrictTool(tool: ModelTool): boolean {
  const { additionalProperties, properties, required } = tool.parameters;
  return additionalProperties === false
    && isPlainObject(properties)
    && Array.isArray(required)
    && Object.keys(properties).every((property) => required.includes(property));
}

function messagesOf(messages: readonly ModelContent[]): unknown[] {
  const out: unknown[] = [];
  const fresh = newTurnFrom(messages);
  let index = 0;
  while (index < messages.length) {
    const message = messages[index];
    if (message === undefined) break;
    if (message.role === "tool") {
      const blocks: unknown[] = [];
      while (index < messages.length && messages[index]?.role === "tool") {
        const tool = messages[index];
        if (tool === undefined || tool.role !== "tool") break;
        blocks.push({ type: "tool_result", tool_use_id: tool.callId, content: tool.text });
        index += 1;
      }
      out.push({ role: "user", content: blocks });
      continue;
    }
    if (message.role === "user") {
      out.push({ role: "user", content: messageParts(message) ? messageBlocks(message, index >= fresh) : message.text });
    } else {
      out.push({ role: "assistant", content: assistantContent(message) });
    }
    index += 1;
  }
  return out;
}

function assistantContent(message: Extract<ModelContent, { role: "assistant" }>): unknown {
  const calls = message.toolCalls ?? [];
  if (calls.length === 0) return message.text;
  const blocks: unknown[] = [];
  if (message.text.length > 0) blocks.push({ type: "text", text: message.text });
  for (const call of calls) {
    blocks.push({ type: "tool_use", id: call.id, name: call.name, input: parseArguments(call.arguments) });
  }
  return blocks;
}

const BREAKPOINT_MODELS = new Set(["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"]);

function planWorkerMessages(request: ModelRequest): readonly ModelContent[] {
  const { messages, workerCue, historyLength } = request;
  if (workerCue === undefined || historyLength !== messages.length - 1) return messages;
  const { after, cue } = workerCue;
  if (messages.at(-1) !== cue || cue.role !== "user" || after.role !== "tool") return messages;
  const index = messages.indexOf(after);
  if (index < 0 || messages[index + 1]?.role !== "assistant") return messages;
  return [...messages.slice(0, index + 1), cue, ...messages.slice(index + 1, historyLength)];
}

function planWorkNote(request: ModelRequest): ModelRequest["workNote"] {
  const work = request.workNote;
  if (work === undefined || work.text.length === 0 || !request.tools?.length) return undefined;
  if (work.position > (request.historyLength ?? 0) || request.messages[work.position - 1]?.role !== "user") return undefined;
  if (request.note === work.text || request.note?.startsWith(`${work.text}\n\n`)) return work;
  return undefined;
}

function planNotePosition(request: ModelRequest): number {
  const { messages, historyLength, tools } = request;
  const end = messages.length;
  if (historyLength !== messages.length || !tools?.length) return end;
  const bot = request.botNotePosition;
  if (bot !== undefined && bot <= end && messages[bot - 1]?.role === "user") return bot;
  let index = messages.length;
  while (index > 0 && messages[index - 1]?.role === "tool") {
    while (index > 0 && messages[index - 1]?.role === "tool") index -= 1;
    const call = messages[index - 1];
    if (call?.role !== "assistant" || !call.toolCalls?.length) return end;
    index -= 1;
  }
  if (index === messages.length || messages[index - 1]?.role !== "user") return end;
  return index;
}

function responseBreakpoints(request: ModelRequest): Set<number> | null {
  if (request.historyLength === undefined) return null;
  const marks = new Set<number>();
  for (let index = request.historyLength - 1; index >= 0 && marks.size < 3; index -= 1) {
    const message = request.messages[index];
    if (message === undefined || message.role === "assistant" || message.text.length === 0) continue;
    if (message.role === "tool" && request.messages[index + 1]?.role === "tool") continue;
    marks.add(index);
  }
  return marks.size > 0 || (request.system ?? "").length > 0 ? marks : null;
}

function responseText(text: string, mark: boolean): unknown {
  return { type: "input_text", text, ...(mark ? { prompt_cache_breakpoint: { mode: "explicit" } } : {}) };
}

function responsesOf(
  messages: readonly ModelContent[],
  cache: Set<number> | null,
  note: unknown[],
  position: number,
  work: ModelRequest["workNote"],
  labels: ReadonlyMap<ModelContent, string> | undefined,
): unknown[] {
  const input: unknown[] = [];
  const fresh = newTurnFrom(messages);
  for (let index = 0; index < messages.length; index += 1) {
    if (index === position) input.push(...note);
    const message = messages[index];
    if (message === undefined) continue;
    if (message.role === "user") {
      const blocks = (cache !== null && message.text.length > 0) || messageParts(message);
      const content = blocks ? responseBlocks(message, index >= fresh, cache?.has(index) ?? false) : message.text;
      input.push({ role: "user", content });
      const label = labels?.get(message);
      if (label !== undefined) input.push({ role: "user", content: label });
      if (work?.position === index + 1) input.push({ role: "user", content: work.text });
      continue;
    }
    if (message.role === "tool") {
      const output = cache === null || message.text.length === 0 ? message.text : [responseText(message.text, cache.has(index))];
      input.push({ type: "function_call_output", call_id: message.callId, output });
      continue;
    }
    if (message.output !== undefined && message.output.length > 0) {
      input.push(...message.output);
      continue;
    }
    if (message.text.length > 0) input.push({ role: "assistant", content: message.text });
    for (const call of message.toolCalls ?? []) {
      input.push({
        type: "function_call",
        call_id: call.id,
        name: call.name,
        arguments: call.arguments.length > 0 ? call.arguments : "{}",
      });
    }
  }
  if (position === messages.length) input.push(...note);
  return input;
}

type UserContent = Extract<ModelContent, { role: "user" }>;

function messageParts(message: UserContent): boolean {
  return (message.images?.length ?? 0) > 0 || (message.files?.length ?? 0) > 0;
}

function messageBlocks(message: UserContent, bytes: boolean): unknown[] {
  const blocks: unknown[] = [];
  if (message.text.length > 0) blocks.push({ type: "text", text: message.text });
  for (const image of message.images ?? []) blocks.push(imagePart("messages", image, bytes));
  for (const file of message.files ?? []) {
    assertReadable("messages", file.path);
    blocks.push({ type: "text", text: fileText(file) });
  }
  return blocks;
}

function responseBlocks(message: UserContent, bytes: boolean, mark: boolean): unknown[] {
  const blocks: unknown[] = [];
  if (message.text.length > 0) blocks.push(responseText(message.text, mark));
  for (const image of message.images ?? []) blocks.push(imagePart("responses", image, bytes));
  for (const file of message.files ?? []) {
    assertReadable("responses", file.path);
    blocks.push({ type: "input_text", text: fileText(file) });
  }
  return blocks;
}

type UserImage = NonNullable<UserContent["images"]>[number];

function imagePart(wire: Wire, image: UserImage, bytes: boolean): unknown {
  if (!bytes) {
    const text = imageNameLine(image);
    return wire === "responses" ? { type: "input_text", text } : { type: "text", text };
  }
  if (wire === "messages") return { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } };
  if (wire === "responses") return { type: "input_image", image_url: `data:${image.mediaType};base64,${image.data}` };
  return { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.data}` } };
}

function fileText(file: { readonly name: string; readonly type: string; readonly size: number; readonly path: string }): string {
  return JSON.stringify({ file: { name: file.name, type: file.type, size: file.size, path: file.path } });
}

function assertReadable(wire: Wire, path: string): void {
  try {
    closeSync(openSync(path, "r"));
  } catch (error) {
    const failure = new ProviderError(wire, "the provider cannot read the file", 400, {}, {
      error: { type: "invalid_request_error", message: "the provider cannot read the file" },
    });
    failure.cause = error;
    throw failure;
  }
}

function parseArguments(text: string): unknown {
  if (text.trim().length === 0) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError("messages", "a tool call's arguments are not JSON", 400, {}, {
      error: { type: "invalid_request_error", message: "a tool call's arguments are not JSON" },
    });
  }
}
