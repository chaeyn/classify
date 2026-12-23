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
      messages: [...messagesOf(request.messages), ...noteOf(request)],
    };
    if (request.system !== undefined && request.system.length > 0) body.system = request.system;
    const tools = request.tools?.map(messageTool);
    if (tools !== undefined && tools.length > 0) body.tools = tools;
    const effort = effortOf(request);
    if (effort !== null) body.output_config = { effort };
    return { path: WIRE_PATH.messages, body };
  }
  const body: Record<string, unknown> = {
    model: request.model,
    stream: true,
    store: false,
    max_output_tokens: maxTokens,
    include: ["reasoning.encrypted_content"],
    input: [...responsesOf(request.messages), ...noteOf(request)],
  };
  if (request.system !== undefined && request.system.length > 0) body.instructions = request.system;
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
  return [...out, ...noteOf(request)];
}

function noteOf(request: ModelRequest): unknown[] {
  return request.note === undefined || request.note.length === 0 ? [] : [{ role: "user", content: request.note }];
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

function responsesOf(messages: readonly ModelContent[]): unknown[] {
  const input: unknown[] = [];
  const fresh = newTurnFrom(messages);
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message === undefined) continue;
    if (message.role === "user") {
      input.push({ role: "user", content: messageParts(message) ? responseBlocks(message, index >= fresh) : message.text });
      continue;
    }
    if (message.role === "tool") {
      input.push({ type: "function_call_output", call_id: message.callId, output: message.text });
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

function responseBlocks(message: UserContent, bytes: boolean): unknown[] {
  const blocks: unknown[] = [];
  if (message.text.length > 0) blocks.push({ type: "input_text", text: message.text });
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
