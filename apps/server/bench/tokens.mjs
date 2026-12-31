#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request } from "node:http";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");
const bin = path.join(serverDir, "dist/cli/bin.js");

export const CACHE_MIN_TOKENS = 1024;
export const OPENAI_CACHE_STEP = 128;
export const CACHE_LOOKBACK_BLOCKS = 20;
export const CACHE_WRITE_PRICE = 1.25;
export const CACHE_READ_PRICE = 0.1;
export const WRITE_5M_COST = 1.25;
export const WRITE_1H_COST = 2;
export const CACHE_READ_COST = 0.05;
export const OUTPUT_COST = 5;
export const TTL_MS = { "5m": 5 * 60_000, "1h": 60 * 60_000 };

export const PROVIDER_CACHE = {
  agent: { kind: "anthropic", marks: true, minTokens: 1024, lookbackBlocks: 20, step: 1, write: true, defaultTtl: "5m" },
  subscription: { kind: "anthropic", marks: true, minTokens: 1024, lookbackBlocks: 20, step: 1, write: true, defaultTtl: "5m" },
  responses: { kind: "openai", marks: false, minTokens: 1024, lookbackBlocks: 20, step: 128, write: false, defaultTtl: "5m" },
  chat: { kind: "openai-compatible", marks: false, minTokens: 1024, lookbackBlocks: 20, step: 1, write: false, defaultTtl: "5m" },
  antigravity: { kind: "gemini-implicit", marks: false, minTokens: 1024, lookbackBlocks: 20, step: 1, write: false, defaultTtl: "5m" },
  codex: { kind: "openai", marks: false, minTokens: 1024, lookbackBlocks: 20, step: 128, write: false, defaultTtl: "5m" },
};

const SYSTEM_TITLES = {
  "Earlier conversation": "summary",
  Instructions: "instructions",
  Soul: "soul",
  Profile: "profile",
  Facts: "facts",
  Vault: "vault",
  Brief: "brief",
  Decisions: "decisions",
  Classify: "commands",
  Skills: "skills",
  Routing: "routing",
  Connectors: "connectors",
  Reactions: "reactions",
  "Team memory": "teamMemory",
};

export const PARTS = [
  ["tools", "Tool list and descriptions"],
  ["instructions", "System: instructions"],
  ["soul", "System: SOUL"],
  ["profile", "System: profile"],
  ["facts", "System: memory facts"],
  ["vault", "System: vault"],
  ["commands", "System: classify commands"],
  ["skills", "System: skill list"],
  ["routing", "System: routing"],
  ["connectors", "System: connectors"],
  ["reactions", "System: reactions"],
  ["teamMemory", "System: team memory"],
  ["summary", "System: earlier-conversation summary"],
  ["systemOther", "System: engine text and other notes"],
  ["flat", "History as one text block (agent wire)"],
  ["user", "History: person's messages"],
  ["reactionNotes", "History: reaction notes"],
  ["recall", "History: recall notes"],
  ["assistant", "History: bot replies"],
  ["toolCalls", "History: tool calls"],
  ["toolResultsNow", "Tool results, this turn"],
  ["toolResultsOld", "Tool results, earlier turns"],
];

const RECALL_HEADER = "[memory] ";
const REACTIONS_HEADER = "[reactions]";
const ENGINE_BILLING_LINE = "x-anthropic-billing-header:";

export function estimateTokens(text) {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if (char.charCodeAt(0) < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4) + other;
}

export function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function withoutCacheControl(block) {
  if (block === null || typeof block !== "object" || Array.isArray(block)) return block;
  const { cache_control: _dropped, ...rest } = block;
  void _dropped;
  return rest;
}

function marked(block) {
  return block !== null && typeof block === "object" && !Array.isArray(block) && block.cache_control !== undefined;
}

function ttlOf(block, fallback = "5m") {
  const ttl = block !== null && typeof block === "object" && !Array.isArray(block) ? block.cache_control?.ttl : undefined;
  return ttl === "1h" || ttl === "5m" ? ttl : fallback;
}

function resultText(content) {
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

function responsesMessages(input) {
  const messages = [];
  for (const item of input) {
    if (item.type === "function_call") {
      messages.push({ role: "assistant", blocks: [{ kind: "tool_use", text: `${item.name ?? ""} ${item.arguments ?? ""}`, mark: false, ttl: "5m" }] });
    } else if (item.type === "function_call_output") {
      messages.push({ role: "user", blocks: [{ kind: "tool_result", text: resultText(item.output), mark: false, ttl: "5m" }] });
    } else if (item.type === "reasoning") {
      messages.push({ role: "assistant", blocks: [{ kind: "text", text: JSON.stringify(item), mark: false, ttl: "5m" }] });
    } else {
      const content = typeof item.content === "string" ? [{ text: item.content }] : (item.content ?? []);
      const blocks = content.map((block) => ({ kind: "text", text: block.text ?? JSON.stringify(block), mark: false, ttl: "5m" }));
      messages.push({ role: item.role ?? "user", blocks });
    }
  }
  return messages;
}

export function normalize(body) {
  if (Array.isArray(body.input)) {
    const tools = (body.tools ?? []).map((tool) => ({ text: JSON.stringify(tool), mark: false }));
    const system = typeof body.instructions === "string" && body.instructions.length > 0 ? [{ text: body.instructions, mark: false }] : [];
    return { model: String(body.model ?? ""), tools, system, messages: responsesMessages(body.input) };
  }
  const tools = (body.tools ?? []).map((tool) => ({ text: JSON.stringify(withoutCacheControl(tool)), mark: marked(tool), ttl: ttlOf(tool) }));
  const system = [];
  const messages = [];
  if (typeof body.system === "string" && body.system.length > 0) system.push({ text: body.system, mark: false, ttl: "5m" });
  if (Array.isArray(body.system)) {
    for (const block of body.system) {
      const text = block.text ?? "";
      if (!text.startsWith(ENGINE_BILLING_LINE)) system.push({ text, mark: marked(block), ttl: ttlOf(block) });
    }
  }
  for (const message of body.messages ?? []) {
    if (message.role === "system" && messages.length === 0) {
      system.push({ text: resultText(message.content), mark: false, ttl: "5m" });
      continue;
    }
    const blocks = [];
    const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] : (message.content ?? []);
    for (const block of content) {
      if (block.type === "tool_result") blocks.push({ kind: "tool_result", text: resultText(block.content), mark: marked(block), ttl: ttlOf(block) });
      else if (block.type === "tool_use") blocks.push({ kind: "tool_use", text: `${block.name ?? ""} ${JSON.stringify(block.input ?? {})}`, mark: marked(block), ttl: ttlOf(block) });
      else if (block.type === "text") blocks.push({ kind: "text", text: block.text ?? "", mark: marked(block), ttl: ttlOf(block) });
      else blocks.push({ kind: "text", text: JSON.stringify(withoutCacheControl(block)), mark: marked(block), ttl: ttlOf(block) });
    }
    for (const call of message.tool_calls ?? []) {
      blocks.push({ kind: "tool_use", text: `${call.function?.name ?? ""} ${call.function?.arguments ?? ""}`, mark: false, ttl: "5m" });
    }
    if (message.role === "tool") {
      messages.push({ role: "user", blocks: [{ kind: "tool_result", text: resultText(message.content), mark: false, ttl: "5m" }] });
      continue;
    }
    messages.push({ role: message.role, blocks });
  }
  if (body.cache_control !== undefined) {
    const last = messages.at(-1)?.blocks.at(-1) ?? system.at(-1) ?? tools.at(-1);
    if (last !== undefined) {
      last.mark = true;
      last.ttl = ttlOf(body);
    }
  }
  return { model: String(body.model ?? ""), tools, system, messages };
}

export function requestBlocks(body) {
  const request = normalize(body);
  const blocks = [];
  for (const tool of request.tools) blocks.push({ part: "tools", text: tool.text, mark: tool.mark, ttl: tool.ttl });
  for (const block of request.system) blocks.push({ part: "system", text: block.text, mark: block.mark, ttl: block.ttl });
  for (const message of request.messages) {
    for (const block of message.blocks) blocks.push({ part: `${message.role}:${block.kind}`, text: block.text, mark: block.mark, ttl: block.ttl });
  }
  return blocks;
}

export function createCache(options = {}) {
  const current = options.now ?? Date.now;
  const minTokens = options.minTokens ?? CACHE_MIN_TOKENS;
  const lookback = options.lookbackBlocks ?? CACHE_LOOKBACK_BLOCKS;
  const stored = new Map();
  return {
    account(body, store = true, step = 1) {
      const blocks = requestBlocks(body);
      const marks = blocks.some((block) => block.mark);
      const hash = createHash("sha256");
      hash.update(String(body.model ?? ""));
      hash.update(`\0${String(body.prompt_cache_key ?? "")}`);
      const prefixes = [];
      const sums = [];
      let running = 0;
      for (const block of blocks) {
        hash.update(`\0${block.part}\0${block.text}`);
        prefixes.push(hash.copy().digest("hex"));
        running += estimateTokens(block.text);
        sums.push(running);
      }
      const total = running;
      const at = current();
      let lastMark = -1;
      let hit = -1;
      blocks.forEach((block, index) => {
        if (marks && !block.mark) return;
        if (marks) lastMark = index;
        for (let back = index; back >= 0 && (!marks || back > index - lookback); back -= 1) {
          const expiry = stored.get(prefixes[back]);
          if (expiry === undefined) continue;
          if (expiry <= at) {
            stored.delete(prefixes[back]);
            continue;
          }
          if (back > hit) hit = back;
          break;
        }
      });
      const read = hit >= 0 && sums[hit] >= minTokens ? Math.floor(sums[hit] / step) * step : 0;
      const through = lastMark >= 0 ? sums[lastMark] : 0;
      const write = marks && through > read && through >= minTokens ? through - read : 0;
      const writeTtl = lastMark >= 0 ? blocks[lastMark]?.ttl ?? "5m" : "5m";
      const write1h = writeTtl === "1h" ? write : 0;
      const write5m = writeTtl === "1h" ? 0 : write;
      blocks.forEach((block, index) => {
        if (!store || !(block.mark || !marks) || sums[index] < minTokens) return;
        stored.set(prefixes[index], at + (TTL_MS[block.ttl ?? "5m"] ?? TTL_MS["5m"]));
      });
      return { total, read, write, write5m, write1h, fresh: total - read - write, prefixes, sums, marks };
    },
  };
}

const SUGGESTION_MODE = "[SUGGESTION MODE:";

export function isPromptSuggestion(body) {
  const last = normalize(body).messages.at(-1);
  return last?.role === "user" && last.blocks.some((block) => block.kind === "text" && block.text.startsWith(SUGGESTION_MODE));
}

export function repeatedTokens(previous, current) {
  if (previous === null) return 0;
  let index = 0;
  while (index < previous.prefixes.length && index < current.prefixes.length && previous.prefixes[index] === current.prefixes[index]) {
    index += 1;
  }
  return index === 0 ? 0 : current.sums[index - 1];
}

export function splitSystem(text) {
  const parts = {};
  let current = "systemOther";
  let buffer = [];
  const flush = () => {
    const body = buffer.join("\n").trim();
    if (body.length > 0) parts[current] = (parts[current] ?? 0) + estimateTokens(body);
    buffer = [];
  };
  for (const line of text.split("\n")) {
    const title = line.startsWith("# ") ? SYSTEM_TITLES[line.slice(2).trim()] : undefined;
    if (title !== undefined) {
      flush();
      current = title;
    }
    buffer.push(line);
  }
  flush();
  return parts;
}

export function composition(body, flattened) {
  const request = normalize(body);
  const parts = Object.fromEntries(PARTS.map(([key]) => [key, 0]));
  const add = (key, text) => {
    parts[key] += estimateTokens(text);
  };
  for (const tool of request.tools) add("tools", tool.text);
  for (const block of request.system) {
    for (const [key, tokens] of Object.entries(splitSystem(block.text))) parts[key] += tokens;
  }
  let turnStart = 0;
  request.messages.forEach((message, index) => {
    if (message.role === "user" && message.blocks.some((block) => block.kind !== "tool_result")) turnStart = index;
  });
  const userText = (text) => {
    const recallAt = text.indexOf(`\n\n${RECALL_HEADER}`);
    const beforeRecall = recallAt === -1 ? text : text.slice(0, recallAt);
    if (recallAt !== -1) add("recall", text.slice(recallAt + 2));
    const reactionsAt = beforeRecall.indexOf(`\n\n${REACTIONS_HEADER}\n`);
    if (reactionsAt !== -1) add("reactionNotes", beforeRecall.slice(reactionsAt + 2));
    add("user", reactionsAt === -1 ? beforeRecall : beforeRecall.slice(0, reactionsAt));
  };
  let first = true;
  request.messages.forEach((message, index) => {
    for (const block of message.blocks) {
      if (block.kind === "tool_result") add(index > turnStart ? "toolResultsNow" : "toolResultsOld", block.text);
      else if (block.kind === "tool_use") add("toolCalls", block.text);
      else if (message.role === "system") add("systemOther", block.text);
      else if (message.role === "user" && flattened && first) add("flat", block.text);
      else if (message.role === "user") userText(block.text);
      else add("assistant", block.text);
      if (message.role === "user") first = false;
    }
  });
  return parts;
}

function sse(frames) {
  return frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

function toolName(body, name) {
  for (const tool of body.tools ?? []) {
    const listed = tool.name ?? tool.function?.name ?? "";
    if (listed === name || listed.endsWith(`__${name}`)) return listed;
  }
  return name;
}

function outputTokens(step) {
  return estimateTokens(step.text) + 1;
}

function messagesReply(body, step, usage, serial) {
  const frames = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: `msg_tokens_${String(serial)}`,
          type: "message",
          role: "assistant",
          model: "fake-model",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: usage.fresh,
            cache_read_input_tokens: usage.read,
            cache_creation_input_tokens: usage.write,
            output_tokens: 1,
          },
        },
      },
    ],
  ];
  let index = 0;
  if (step.text.length > 0) {
    frames.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }]);
    frames.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: step.text } }]);
    frames.push(["content_block_stop", { type: "content_block_stop", index }]);
    index += 1;
  }
  for (const call of step.calls ?? []) {
    const id = `toolu_${String(serial)}_${String(index)}`;
    frames.push([
      "content_block_start",
      { type: "content_block_start", index, content_block: { type: "tool_use", id, name: toolName(body, call.name), input: {} } },
    ]);
    frames.push([
      "content_block_delta",
      { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } },
    ]);
    frames.push(["content_block_stop", { type: "content_block_stop", index }]);
    index += 1;
  }
  const stop = (step.calls ?? []).length > 0 ? "tool_use" : "end_turn";
  frames.push([
    "message_delta",
    { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: outputTokens(step) } },
  ]);
  frames.push(["message_stop", { type: "message_stop" }]);
  return sse(frames);
}

function chatReply(body, step, usage, serial) {
  const chunk = (delta, finish) => ({
    id: `chatcmpl-tokens-${String(serial)}`,
    object: "chat.completion.chunk",
    model: "fake-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const calls = step.calls ?? [];
  const frames = [chunk({ role: "assistant", content: "" }, null)];
  if (step.text.length > 0) frames.push(chunk({ content: step.text }, null));
  calls.forEach((call, index) => {
    frames.push(
      chunk(
        {
          tool_calls: [
            {
              index,
              id: `call_${String(serial)}_${String(index)}`,
              type: "function",
              function: { name: toolName(body, call.name), arguments: JSON.stringify(call.input) },
            },
          ],
        },
        null,
      ),
    );
  });
  frames.push(chunk({}, calls.length > 0 ? "tool_calls" : "stop"));
  frames.push({
    id: `chatcmpl-tokens-${String(serial)}`,
    object: "chat.completion.chunk",
    model: "fake-model",
    choices: [],
    usage: {
      prompt_tokens: usage.total,
      completion_tokens: outputTokens(step),
      prompt_tokens_details: { cached_tokens: usage.read },
    },
  });
  return `${frames.map((data) => `data: ${JSON.stringify(data)}\n\n`).join("")}data: [DONE]\n\n`;
}

function responsesReply(body, step, usage, serial) {
  const id = `resp_tokens_${String(serial)}`;
  const items = [];
  if (step.text.length > 0) {
    items.push({ type: "message", id: `msg_${String(serial)}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: step.text, annotations: [] }] });
  }
  (step.calls ?? []).forEach((call, index) => {
    items.push({
      type: "function_call",
      id: `fc_${String(serial)}_${String(index)}`,
      call_id: `call_${String(serial)}_${String(index)}`,
      name: toolName(body, call.name),
      arguments: JSON.stringify(call.input),
      status: "completed",
    });
  });
  const frames = [["response.created", { type: "response.created", response: { id, status: "in_progress", output: [] } }]];
  items.forEach((item, index) => {
    frames.push(["response.output_item.added", { type: "response.output_item.added", output_index: index, item }]);
    if (item.type === "message") {
      frames.push(["response.output_text.delta", { type: "response.output_text.delta", output_index: index, item_id: item.id, content_index: 0, delta: step.text }]);
    }
    frames.push(["response.output_item.done", { type: "response.output_item.done", output_index: index, item }]);
  });
  frames.push([
    "response.completed",
    {
      type: "response.completed",
      response: {
        id,
        status: "completed",
        output: items,
        usage: {
          input_tokens: usage.total,
          input_tokens_details: { cached_tokens: usage.read },
          output_tokens: outputTokens(step),
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: usage.total + outputTokens(step),
        },
      },
    },
  ]);
  return sse(frames);
}

const LEFT_OUT = /\[Lines (\d+) to (\d+) of \d+ are left out\. To read them, call read with path (result:[\w-]+) and offset (\d+)\. One call shows up to (\d+) of these lines\.\]/g;
const MAX_FIND_READS = 20;

function callInput(text) {
  const space = text.indexOf(" ");
  try {
    return { name: text.slice(0, space), input: JSON.parse(text.slice(space + 1)) };
  } catch {
    return { name: text.slice(0, space), input: null };
  }
}

export function findStep(body, planned) {
  const blocks = normalize(body).messages.flatMap((message) => message.blocks);
  const results = blocks.filter((block) => block.kind === "tool_result").map((block) => block.text);
  if (results.some((text) => text.includes(planned.find))) return { text: planned.text, reached: true };
  const hints = results.flatMap((text) => [...text.matchAll(LEFT_OUT)]);
  const hint = hints.at(-1);
  if (hint === undefined) return { text: planned.text, reached: false };
  const [, , to, file, offset, fit] = hint;
  const reads = blocks
    .filter((block) => block.kind === "tool_use")
    .map((block) => callInput(block.text).input)
    .filter((input) => input?.path === file);
  const next = reads.reduce((from, input) => Math.max(from, Number(input.offset ?? 0) + Number(input.limit ?? 0)), Number(offset));
  if (next >= Number(to) || reads.length >= MAX_FIND_READS) return { text: planned.text, reached: false };
  return { text: "", calls: [{ name: "read", input: { path: file, offset: next, limit: Number(fit) } }] };
}

export async function startRecordingModel(dumpDir = null, options = {}) {
  const clock = options.now ?? Date.now;
  const turnRequests = [];
  const suggestions = [];
  let lastRequestAt = Date.now();
  let background = 0;
  const backgroundRequests = [];
  let plan = [];
  let routes = [];
  let teamPlans = [];
  const routingRequests = [];
  let cache = createCache({ now: clock });
  let serial = 0;
  const server = createHttpServer((req, res) => {
    const url = req.url ?? "";
    if (req.method === "GET" && url.startsWith("/v1/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "fake-model", display_name: "Fake model" }], has_more: false }));
      return;
    }
    const chat = url.startsWith("/v1/chat/completions");
    const responses = url.startsWith("/v1/responses");
    if (req.method === "POST" && (chat || responses || url.startsWith("/v1/messages"))) {
      const chunks = [];
      req.on("data", (chunk) => {
        chunks.push(chunk);
      });
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        serial += 1;
        lastRequestAt = Date.now();
        const toolNames = (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name ?? "");
        if (toolNames.includes("team_route") || toolNames.includes("team_plan")) {
          const routing = toolNames.includes("team_route");
          const pick = routing
            ? (routes.shift() ?? { answer: null, answererInScope: false, work: [], read: [], alert: [] })
            : { steps: (teamPlans.shift() ?? []) };
          const step = { text: "", calls: [{ name: routing ? "team_route" : "team_plan", input: pick }] };
          if (routing) routingRequests.push({ counted: createCache().account(body, false) });
          const usage = { total: 1, read: 0, write: 0, write5m: 0, write1h: 0, fresh: 1 };
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
          res.end(chat ? chatReply(body, step, usage, serial) : responses ? responsesReply(body, step, usage, serial) : messagesReply(body, step, usage, serial));
          return;
        }
        const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
        const kind = !hasTools ? "background" : isPromptSuggestion(body) ? "suggestion" : "turn";
        let step = { text: "Noted." };
        let usage = { total: 0, fresh: 0, read: 0, write: 0 };
        if (kind === "turn") {
          const planned = plan[0];
          step = planned?.find === undefined ? (plan.shift() ?? { text: "Done." }) : findStep(body, planned);
          if (step.reached !== undefined) plan.shift();
          usage = cache.account(body, true, responses ? OPENAI_CACHE_STEP : 1);
          turnRequests.push({ body, counted: usage, output: outputTokens(step), ...(step.reached === undefined ? {} : { reached: step.reached }) });
        } else if (kind === "suggestion") {
          usage = cache.account(body, false);
          suggestions.push({ body, counted: usage, output: outputTokens(step) });
        } else {
          background += 1;
          backgroundRequests.push({ body, counted: createCache().account(body, false) });
        }
        if (dumpDir !== null && kind !== "background") {
          const name = `${String(serial).padStart(4, "0")}${kind === "suggestion" ? "-suggestion" : ""}.json`;
          writeFileSync(path.join(dumpDir, name), `${JSON.stringify(body, null, 2)}\n`);
        }
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.end(
          chat ? chatReply(body, step, usage, serial) : responses ? responsesReply(body, step, usage, serial) : messagesReply(body, step, usage, serial),
        );
      });
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { type: "not_found_error", message: "the fake model has no such route" } }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake model did not bind a port");
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}/v1`,
    plan: (steps) => {
      plan = [...steps];
    },
    route: (pick) => {
      routes.push(pick);
    },
    teamPlan: (steps) => {
      teamPlans.push(steps);
    },
    planLeft: () => plan.length,
    drain: () => turnRequests.splice(0, turnRequests.length),
    drainSuggestions: () => suggestions.splice(0, suggestions.length),
    drainBackground: () => backgroundRequests.splice(0, backgroundRequests.length),
    drainRouting: () => routingRequests.splice(0, routingRequests.length),
    quiet: async (ms, longest = 10_000) => {
      const deadline = Date.now() + longest;
      while (Date.now() - lastRequestAt < ms && Date.now() < deadline) await sleep(50);
    },
    reset: () => {
      turnRequests.splice(0, turnRequests.length);
      suggestions.splice(0, suggestions.length);
      backgroundRequests.splice(0, backgroundRequests.length);
      plan = [];
      routes = [];
      teamPlans = [];
      routingRequests.splice(0, routingRequests.length);
      cache = createCache({ now: clock });
    },
    backgroundCount: () => background,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

export function rpc(socketPath, method, params) {
  const body = JSON.stringify({ id: 1, method, params });
  return new Promise((resolve, reject) => {
    const call = request({ socketPath, path: "/rpc", method: "POST", headers: { "content-type": "application/json" } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => {
        chunks.push(chunk);
      });
      response.on("end", () => {
        let frame;
        try {
          frame = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch (error) {
          reject(new Error(`the daemon answered ${method} with non-JSON`, { cause: error }));
          return;
        }
        if (frame.ok !== true) {
          reject(new Error(`${method} failed: ${frame.error?.code} ${frame.error?.message}`));
          return;
        }
        resolve(frame.result);
      });
    });
    call.on("error", reject);
    call.end(body);
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

export async function startServe(env) {
  const port = await freePort();
  const child = spawn(process.execPath, [bin, "serve", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  const state = { stderr: "", port: null, child };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    state.stderr += chunk;
    const match = /"event":"listening".*?"port":(\d+)/.exec(state.stderr);
    if (state.port === null && match !== null) state.port = Number(match[1]);
  });
  const deadline = Date.now() + 15_000;
  while (state.port === null) {
    if (child.exitCode !== null) throw new Error(`the daemon exited early\n${state.stderr}`);
    if (Date.now() > deadline) throw new Error(`the daemon did not listen\n${state.stderr}`);
    await sleep(5);
  }
  return state;
}

export async function stopServe(state) {
  if (state.child.exitCode !== null) return;
  const exited = new Promise((resolve) => {
    state.child.once("exit", resolve);
  });
  state.child.kill("SIGTERM");
  const killer = setTimeout(() => {
    state.child.kill("SIGKILL");
  }, 5000);
  await exited;
  clearTimeout(killer);
}

export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function assertOutsideUserData(target) {
  const resolved = path.resolve(target);
  const user = path.resolve(process.env.MARU_HOME ?? path.join(homedir(), ".maru"));
  if (resolved === user || resolved.startsWith(`${user}${path.sep}`)) {
    throw new Error(`refusing to use ${resolved}: it is inside the user's data folder`);
  }
}

const TOPICS = ["launch", "budget", "hiring", "roadmap", "pricing", "support", "design", "billing", "onboarding", "search"];

function factLines(count) {
  const lines = [];
  for (let index = 0; index < count; index += 1) {
    const topic = TOPICS[index % TOPICS.length];
    const day = String((index % 27) + 1).padStart(2, "0");
    lines.push(
      `- The ${topic} review ${String(index + 1)} moved to room ${String(100 + index)}, and Test Person owns the ${topic} notes for it (as of 2026-11-${day})`,
    );
  }
  return lines.join("\n");
}

export function teamRuleLines(count) {
  const lines = [];
  for (let index = 0; index < count; index += 1) {
    const topic = TOPICS[index % TOPICS.length];
    const day = String((index % 27) + 1).padStart(2, "0");
    lines.push(`- Keep the ${topic} notes at most five lines and add dates to them (as of 2026-12-${day})`);
  }
  return lines.join("\n");
}

function reportText(lines) {
  const out = ["# Quarterly report", ""];
  for (let index = 0; index < lines; index += 1) {
    const topic = TOPICS[index % TOPICS.length];
    out.push(
      `${String(index + 1)}. The ${topic} team closed item ${String(1000 + index)} with a note for Test Person about the ${topic} plan and its next step.`,
    );
  }
  return out.join("\n");
}

const PROFILE = [
  "# Test Person",
  "",
  "- Works at Example Co on the product team, based in Seoul.",
  "- Prefers short answers in Korean, with exact dates.",
  "- Reviews the quarterly report with the team at example.com every month.",
  "- 답은 짧게, 날짜는 정확하게 쓰는 것을 좋아한다.",
].join("\n");

const INSTRUCTIONS = [
  "You are Bench Bot, the assistant of Test Person.",
  "Answer in the language of the conversation. Keep answers short.",
  "Use the files in your folder before the web. Say what you checked.",
  "When a request is unclear, ask one question before working.",
].join("\n");

export function instructionsFor(name) {
  return INSTRUCTIONS.replace("You are Bench Bot,", `You are ${name},`);
}

const SOUL = [
  "## Role",
  "Keeps the reports and notes of Test Person in order.",
  "",
  "## In scope",
  "Reading the quarterly report, answering questions about it, keeping memory current.",
  "",
  "## Out of scope",
  "Sending mail or changing settings.",
  "",
  "## How I work",
  "Check the file first, then answer with the item number.",
].join("\n");

function paragraph(index) {
  const topic = TOPICS[index % TOPICS.length];
  const lines = [];
  for (let line = 0; line < 6; line += 1) {
    lines.push(
      `Point ${String(line + 1)} of answer ${String(index + 1)}: the ${topic} review kept item ${String(1000 + index * 7 + line)} open, and Test Person asked for a short note on it.`,
    );
  }
  return lines.join(" ");
}

function longPost(index) {
  return Array.from({ length: 8 }, (_unused, part) => paragraph(index * 8 + part)).join("\n\n");
}

function longReply(index) {
  return Array.from({ length: 40 }, (_unused, part) => paragraph(index * 40 + part)).join("\n\n");
}

const ask = (question) => ({
  name: "shell",
  input: { command: `"${process.execPath}" "${bin}" ask --option Yes --option No ${JSON.stringify(question)}` },
});

const read = (file) => ({ name: "read", input: { path: file } });
const search = (query) => ({ name: "search", input: { query } });
const write = (file, content) => ({ name: "write", input: { path: file, content } });

const CHAT_ASKS = [
  (topic, number) => `${topic} 회의 ${String(number)}번은 어떻게 됐지?`,
  (topic, number) => `Who owns the ${topic} notes for review ${String(number)}?`,
  (topic) => `${topic} 일정을 한 줄로 알려 줘.`,
  (topic) => `Thanks. Anything else on ${topic}?`,
];

const MEMORY_ASKS = [
  (topic, review) => `Which room is the ${topic} review ${String(review)} in?`,
  (topic, review) => `${topic} review ${String(review)} 는 누가 맡고 있지?`,
  (topic, review) => `What about the ${topic} review ${String(review)} and its notes?`,
  (topic, review) => `${topic} review ${String(review)} 방 번호를 알려 줘.`,
];

const TOOL_TURNS = new Map([
  [2, { text: "분기 보고서에서 launch 항목을 찾아 줘.", steps: [{ text: "보고서를 확인하겠습니다.", calls: [read("report.md")] }, { text: "launch 항목은 1, 11, 21번입니다." }] }],
  [5, { text: "Check the budget items in the plan notes.", steps: [{ text: "Checking.", calls: [read("notes/plan.md"), search("budget")] }, { text: "The budget items are 2, 12, and 22." }] }],
  [
    8,
    {
      react: true,
      text: "Remember that the hiring review moved to Monday.",
      steps: [{ text: "Saving that.", calls: [write("notes/hiring.md", "The hiring review moved to Monday.\n")] }, { text: "Saved." }],
    },
  ],
  [
    11,
    {
      text: "roadmap 항목을 보고서와 계획 노트에서 모두 찾아 줘.",
      steps: [{ text: "", calls: [search("roadmap")] }, { text: "", calls: [read("notes/plan.md"), read("notes/hiring.md")] }, { text: "roadmap 항목은 4, 14, 24번입니다." }],
    },
  ],
  [14, { text: "What does the plan say about pricing?", steps: [{ text: "Reading the plan.", calls: [read("notes/plan.md")] }, { text: "Pricing is item 5 of the plan." }] }],
  [
    17,
    {
      react: true,
      text: "Search the report for support and design items.",
      steps: [{ text: "Searching.", calls: [search("support"), search("design")] }, { text: "Support is item 6 and design is item 7." }],
    },
  ],
  [
    20,
    {
      text: "보고서를 다시 읽고 billing 항목을 알려 줘.",
      steps: [{ text: "", calls: [read("report.md")] }, { text: "", calls: [search("billing")] }, { text: "billing 항목은 8, 18, 28번입니다." }],
    },
  ],
  [22, { text: "Note that onboarding moved to room 210.", steps: [{ text: "Writing it down.", calls: [write("notes/onboarding.md", "Onboarding moved to room 210.\n")] }, { text: "Noted." }] }],
]);

export const SCENARIOS = [
  {
    id: "chat",
    label: "8 short turns, no tools",
    facts: 20,
    turns: [
      { text: "안녕, 오늘 할 일을 정리해 줘." },
      { text: "What did we decide about the launch review?" },
      { text: "그럼 budget 회의는 언제였지?" },
      { text: "Summarize that in one line." },
      { text: "좋아. 다음 주 일정도 알려 줘." },
      { text: "Who owns the hiring notes?" },
      { text: "고마워. 방금 내용 다시 한 번만." },
      { text: "That is all for today." },
    ],
  },
  {
    id: "tools",
    label: "6 turns, 3 with tool calls, a reaction, a memory edit",
    facts: 20,
    turns: [
      {
        text: "분기 보고서를 읽고 launch 항목을 찾아 줘.",
        steps: [
          { text: "보고서를 확인하겠습니다.", calls: [read("report.md")] },
          { text: "", calls: [search("launch"), read("notes/plan.md")] },
          { text: "launch 항목은 1, 11, 21번입니다." },
        ],
      },
      {
        text: "Now check the budget items in the same report.",
        steps: [{ text: "Checking the report.", calls: [read("report.md"), search("budget")] }, { text: "The budget items are 2, 12, and 22." }],
      },
      { text: "그중 가장 최근 것은?" },
      {
        react: true,
        text: "Remember that the budget review moved to Friday.",
        steps: [
          { text: "Saving that.", calls: [{ name: "write", input: { path: "notes/budget.md", content: "The budget review moved to Friday.\n" } }] },
          { text: "", calls: [read("notes/plan.md")] },
          { text: "Saved." },
        ],
      },
      { text: "hiring 항목도 한 줄로 알려 줘." },
      { text: "Thanks, that is all." },
    ],
  },
  {
    id: "long",
    label: "30 turns with paragraph replies, no tools",
    facts: 20,
    turns: Array.from({ length: 30 }, (_unused, index) => ({
      text:
        index % 2 === 0
          ? `${TOPICS[index % TOPICS.length]} 검토 ${String(index + 1)}번 내용을 정리해 줘.`
          : `What changed in the ${TOPICS[index % TOPICS.length]} review ${String(index + 1)} since last week?`,
      steps: [{ text: paragraph(index) }],
    })),
  },
  {
    id: "memory",
    label: "5 short turns with a memory file over the prompt budget",
    facts: 150,
    turns: [
      { text: "Which room is the launch review 41 in?" },
      { text: "pricing review 는 누가 맡고 있지?" },
      { text: "What about the support review 96 and its notes?" },
      { text: "onboarding review 방 번호를 알려 줘." },
      { text: "Thanks." },
    ],
  },
  {
    id: "chat-24",
    label: "24 short turns, no tools",
    facts: 20,
    turns: Array.from({ length: 24 }, (_unused, index) => ({ text: CHAT_ASKS[index % CHAT_ASKS.length](TOPICS[index % TOPICS.length], index + 1) })),
  },
  {
    id: "tools-24",
    label: "24 turns, 8 with tool calls, two reactions",
    facts: 20,
    turns: Array.from({ length: 24 }, (_unused, index) => TOOL_TURNS.get(index) ?? { text: CHAT_ASKS[index % CHAT_ASKS.length](TOPICS[index % TOPICS.length], index + 1) }),
  },
  {
    id: "memory-20",
    label: "20 short turns with a memory file over the prompt budget",
    facts: 150,
    turns: Array.from({ length: 20 }, (_unused, index) => {
      const review = ((index * 37) % 150) + 1;
      return { text: MEMORY_ASKS[index % MEMORY_ASKS.length](TOPICS[(review - 1) % TOPICS.length], review) };
    }),
  },
  {
    id: "middle",
    label: "3 turns, the answer needs line 300 of the 600-line report",
    facts: 20,
    turns: [
      {
        text: "보고서 300번 항목은 어느 팀 건이었지?",
        steps: [
          { text: "보고서를 확인하겠습니다.", calls: [read("report.md")] },
          { find: "300. The search team closed item 1299 ", text: "300번은 search 팀이 닫은 1299번 항목입니다." },
        ],
      },
      { text: "Thanks. Who gets the note for it?" },
      { text: "좋아, 고마워." },
    ],
  },
  {
    id: "chat-long",
    label: "1:1 chat: 40 turns of long posts and long replies, so the history passes 160,000 tokens",
    facts: 20,
    turns: Array.from({ length: 40 }, (_unused, index) => ({ text: longPost(index), steps: [{ text: longReply(index) }] })),
  },
  {
    id: "team-pattern",
    label: "the team chat pattern of #1640 in one conversation: 40 turns of long posts and replies, the SOUL's ongoing work rewritten before every turn, every fourth turn ended by the bot with maru ask",
    facts: 20,
    turns: Array.from({ length: 40 }, (_unused, index) => ({
      soul: `- Item ${String(1000 + index)}: ${TOPICS[index % TOPICS.length]} follow-up, step ${String(index + 1)}.`,
      text: longPost(index),
      steps: index % 4 === 3 ? [{ text: "", calls: [ask(`Ship the ${TOPICS[index % TOPICS.length]} plan?`)] }] : [{ text: longReply(index) }],
    })),
  },
  {
    id: "team",
    label: "one team conversation with two bots: person posts, a passive read, two Worker reports and a plan report wake turn",
    facts: 20,
    team: true,
    teamMemory: 8,
    turns: [
      { kind: "teamPost", text: "We are planning the launch review this week.", route: { answer: "b" } },
      { kind: "teamPost", text: "Share the budget notes with the team.", route: { answer: "b", read: ["a"] } },
      { kind: "workerReport", bot: "b", title: "Draft the budget notes" },
      {
        kind: "teamPost",
        text: "Write one launch note for the plan.",
        route: { answer: "b", work: ["a"] },
        plan: [{ bot: "a", task: "Write the launch note", after: [] }],
      },
      { kind: "teamPost", text: "Please confirm the hiring plan.", route: { answer: "b" } },
      { kind: "workerReport", bot: "b", title: "Review the hiring notes" },
    ],
  },
  {
    id: "return",
    label: "one person conversation: a wake turn, then person turns after 10, 40 and 70 idle minutes",
    facts: 20,
    turns: [
      { wake: true, text: "Review what is open and send one short note." },
      { text: "What did we decide about the launch review?" },
      { idle: 10 },
      { text: "Who owns the budget notes?" },
      { idle: 40 },
      { text: "Summarize that in one line." },
      { idle: 70 },
      { text: "Thanks. That is all." },
    ],
  },
];

export async function turnDone(socketPath, conversation, turn, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const row = page.turns.find((item) => item.id === turn);
    if (row !== undefined && row.state !== "running" && row.state !== "queued") return { row, page };
    await sleep(5);
  }
  throw new Error(`turn ${turn} did not finish`);
}

export function seedBot(dataDir, bot, scenario, instructions = INSTRUCTIONS) {
  const root = path.join(dataDir, "bots", bot);
  if (!existsSync(root)) throw new Error(`no bot folder at ${root}`);
  mkdirSync(path.join(root, "memory"), { recursive: true });
  mkdirSync(path.join(root, "notes"), { recursive: true });
  writeFileSync(path.join(root, "instructions.md"), `${instructions}\n`);
  writeFileSync(path.join(root, "memory", "SOUL.md"), `${SOUL}\n`);
  writeFileSync(path.join(root, "memory", "facts.md"), `${factLines(scenario.facts)}\n`);
  writeFileSync(path.join(root, "report.md"), `${reportText(600)}\n`);
  writeFileSync(path.join(root, "notes", "plan.md"), `${reportText(60)}\n`);
  writeFileSync(path.join(dataDir, "profile.md"), `${PROFILE}\n`);
}

export const EXTRA_SKILLS = 24;

export function seedSkills(dataDir) {
  for (let index = 0; index < EXTRA_SKILLS; index += 1) {
    const topic = TOPICS[index % TOPICS.length];
    const name = `bench-${topic}-${String(index + 1)}`;
    const description = [
      `Prepare the ${topic} brief ${String(index + 1)} for Test Person from the files in the bot folder.`,
      `Use when the person asks for a ${topic} summary, a ${topic} checklist, or the weekly ${topic} notes.`,
      `Reads the quarterly report and the plan notes, groups the items by owner, and writes one page with the open items first.`,
      `Do not use for sending mail, for calendar changes, or for questions that the report already answers in one line.`,
    ].join(" ");
    const folder = path.join(dataDir, "skills", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nWrite the brief.\n`);
  }
}

export const WIRES = [
  {
    id: "agent",
    label: "Claude Agent SDK (an Anthropic API key account)",
    flattened: true,
    reports: "turn",
    cacheWrite: true,
    model: "fake-model",
    account: { kind: "api-key", provider: "anthropic" },
  },
  {
    id: "chat",
    label: "chat completions (an OpenAI-compatible account)",
    flattened: false,
    reports: "request",
    cacheWrite: false,
    model: "fake-model",
    account: { kind: "api-key", provider: "openai-compatible" },
  },
  {
    id: "responses",
    label: "responses (an OpenAI API key account)",
    flattened: false,
    reports: "request",
    cacheWrite: false,
    model: "fake-model",
    account: { kind: "api-key", provider: "openai" },
  },
  {
    id: "subscription",
    label: "Claude subscription (a live Claude Code session)",
    flattened: true,
    reports: "turn",
    cacheWrite: true,
    model: "claude-sonnet-5-5",
    account: { kind: "subscription", engine: "claude" },
  },
  {
    id: "antigravity",
    label: "Antigravity (Gemini, the ACP engine)",
    flattened: false,
    reports: "turn",
    cacheWrite: false,
    model: "gemini-4-neon",
    accountId: "engine:antigravity",
    account: { kind: "subscription", engine: "antigravity" },
  },
  {
    id: "codex",
    label: "Codex Worker (the CLI against the responses wire)",
    flattened: false,
    reports: "request",
    cacheWrite: false,
    model: "fake-model",
    account: { kind: "api-key", provider: "openai" },
  },
].map((wire) => ({ ...wire, cache: PROVIDER_CACHE[wire.id] }));

function subscriptionEnv(baseUrl) {
  return { ANTHROPIC_BASE_URL: baseUrl.replace(/\/v1\/?$/, ""), CLAUDE_CODE_OAUTH_TOKEN: "bench-not-a-token" };
}

async function addAccount(socketPath, wire, baseUrl) {
  const named = { ...wire.account, id: wire.accountId ?? `bench-${wire.id}`, label: `Bench ${wire.id}` };
  if (wire.account.kind !== "subscription") {
    await rpc(socketPath, "account.add", { ...named, apiKey: "bench-not-a-key", baseUrl });
    return;
  }
  const added = await rpc(socketPath, "account.add", named);
  if (added.status !== "signed-in") {
    throw new Error(`the ${wire.id} wire is ${String(added.status)} after account.add${added.error ? `: ${String(added.error)}` : ""}`);
  }
}

export function testClock(file) {
  const offset = () => {
    try {
      const parsed = Number(readFileSync(file, "utf8").trim());
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  };
  return {
    offset,
    now: () => Date.now() + offset(),
    advance: (minutes) => {
      const next = offset() + Math.round(minutes * 60_000);
      writeFileSync(file, String(next));
      return next;
    },
  };
}

function usageLines(file) {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function usageRequest(line) {
  return {
    body: { model: "gemini-4-neon", messages: [] },
    counted: {
      total: line.inputTokens + line.cachedReadTokens,
      fresh: line.inputTokens,
      read: line.cachedReadTokens,
      write: 0,
      write5m: 0,
      write1h: 0,
      prefixes: [],
      sums: [],
      marks: [],
    },
    output: line.outputTokens,
  };
}

function drainRequests(context, wire, seen) {
  if (wire.id === "antigravity") {
    const lines = usageLines(context.usageFile);
    const fresh = lines.slice(seen.count);
    seen.count = lines.length;
    return fresh.map(usageRequest);
  }
  return context.model.drain();
}

function processStarts(text) {
  const summary = { total: 0, historyChanged: 0, restartAfterIdle: 0, reuse: 0, reasons: {} };
  for (const line of text.split("\n")) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const event = typeof row.event === "string" ? row.event : "";
    if (event === "claude sdk session") {
      if (row.resumeFrom !== undefined) {
        summary.reuse += 1;
        continue;
      }
      summary.total += 1;
      const reason = typeof row.fresh === "string" ? row.fresh : "";
      summary.reasons[reason] = (summary.reasons[reason] ?? 0) + 1;
      if (reason === "history changed") summary.historyChanged += 1;
      if (reason === "idle") summary.restartAfterIdle += 1;
      continue;
    }
    if (!/ process (start|reuse)$/.test(event)) continue;
    if (event.endsWith("reuse")) {
      summary.reuse += 1;
      continue;
    }
    summary.total += 1;
    const reason = typeof row.reason === "string" ? row.reason : "";
        summary.reasons[reason] = (summary.reasons[reason] ?? 0) + 1;
    if (reason === "history changed") summary.historyChanged += 1;
    if (reason === "restart after idle") summary.restartAfterIdle += 1;
  }
  return summary;
}

async function waitGreeting(socketPath, conversation) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const row = page.turns.find((turn) => turn.trigger === "wake" && turn.state !== "running" && turn.state !== "queued");
    if (row !== undefined) {
      if (row.state !== "done") {
        const errors = (row.attempts ?? []).map((attempt) => attempt.error).filter((error) => typeof error === "string");
        throw new Error(`the wake turn ended ${String(row.state)}${errors.length > 0 ? `: ${errors.join("; ")}` : ""}`);
      }
      return { row, page };
    }
    await sleep(20);
  }
  throw new Error("the wake turn did not finish");
}

async function idleGap(context, minutes) {
  context.clock.advance(minutes);
  await sleep(200);
}

async function teamSeats(socketPath, teamId) {
  const listed = await rpc(socketPath, "bot.list", {});
  const team = listed.conversations.find((item) => item.id === teamId);
  return new Map((team?.seats ?? []).map((seat) => [seat.bot, seat.conversation]));
}

async function turnIds(socketPath, conversations) {
  const ids = new Set();
  for (const conversation of conversations) {
    const page = await rpc(socketPath, "conversation.read", { conversation, limit: 500 });
    for (const turn of page.turns) ids.add(turn.id);
  }
  return ids;
}

async function waitNewTurn(socketPath, conversation, known, predicate, what) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation, limit: 500 });
    const found = page.turns.filter((turn) => !known.has(turn.id) && predicate(turn));
    if (found.length > 0) {
      const row = found.at(-1);
      if (row.state !== "running" && row.state !== "queued") {
        if (row.state !== "done") {
          const errors = (row.attempts ?? []).map((attempt) => attempt.error).filter((error) => typeof error === "string");
          throw new Error(`${what} ended ${String(row.state)}${errors.length > 0 ? `: ${errors.join("; ")}` : ""}`);
        }
        return { row, page };
      }
    }
    await sleep(20);
  }
  throw new Error(`${what} did not finish`);
}

// A Worker wake turn is silent now: its final answer stays in the turn record with no message,
// so conversation.read does not list it. Read the turns table directly instead.
function workerTurnIds(dataDir, conversation) {
  const db = new DatabaseSync(path.join(dataDir, "maru.db"), { readOnly: true });
  try {
    return new Set(
      db
        .prepare("SELECT id FROM turns WHERE conversation_id = ? AND trigger = 'worker'")
        .all(conversation)
        .map((row) => row.id),
    );
  } finally {
    db.close();
  }
}

async function waitWorkerTurn(dataDir, conversation, known, what) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const db = new DatabaseSync(path.join(dataDir, "maru.db"), { readOnly: true });
    let found;
    try {
      found = db
        .prepare("SELECT id, status FROM turns WHERE conversation_id = ? AND trigger = 'worker' ORDER BY rowid")
        .all(conversation)
        .find((row) => !known.has(row.id));
    } finally {
      db.close();
    }
    if (found !== undefined && found.status !== "running" && found.status !== "queued") {
      if (found.status !== "done") throw new Error(`${what} ended ${String(found.status)}`);
      return found.id;
    }
    await sleep(20);
  }
  throw new Error(`${what} did not finish`);
}

async function runTeamScenario(context, wire, scenario, run) {
  const { socketPath, dataDir, model } = context;
  const base = `bench-${wire.id}-team-${String(run)}`;
  const botA = `${base}-a`;
  const botB = `${base}-b`;
  const teamId = `${base}-team`;
  const account = wire.accountId ?? `bench-${wire.id}`;
  const mapBot = (value) => (value === "a" ? botA : value === "b" ? botB : value);
  model.reset();
  writeFileSync(context.usageFile, "");
  const startedAt = Date.now();
  const logFrom = context.serve?.stderr.length ?? 0;
  for (const [id, name] of [
    [botA, "Bench Bot A"],
    [botB, "Bench Bot B"],
  ]) {
    await rpc(socketPath, "bot.create", { id, name, chain: [{ account, model: wire.model }] });
    await rpc(socketPath, "bot.update", { id, key: `bench-handoff-${id}`, handoff: "off" });
    seedBot(dataDir, id, scenario, instructionsFor(name));
  }
  await rpc(socketPath, "team.create", { id: teamId, title: "Bench Team", coordinator: botA, members: [botA, botB] });
  if ((scenario.teamMemory ?? 0) > 0) {
    const teamMemoryDir = path.join(dataDir, "teams", teamId, "memory");
    mkdirSync(teamMemoryDir, { recursive: true });
    writeFileSync(path.join(teamMemoryDir, "facts.md"), `${teamRuleLines(scenario.teamMemory)}\n`);
  }
  await rpc(socketPath, "conversation.settings", {
    conversation: teamId,
    key: `bench-team-model-${teamId}`,
    model: { account: "bench-router", model: "fake-model" },
  });
  const seen = { count: 0 };
  const turns = [];
  const routing = [];
  for (const [index, step] of scenario.turns.entries()) {
    if (step.kind === "teamPost") {
      const seats = await teamSeats(socketPath, teamId);
      const before = await turnIds(socketPath, [teamId, ...seats.values()]);
      const route = {
        answer: mapBot(step.route?.answer ?? "b"),
        answererInScope: false,
        work: (step.route?.work ?? []).map(mapBot),
        read: (step.route?.read ?? []).map(mapBot),
        alert: (step.route?.alert ?? []).map(mapBot),
      };
      model.route(route);
      if (step.plan !== undefined) model.teamPlan(step.plan.map((item) => ({ bot: mapBot(item.bot), task: item.task, after: item.after })));
      const sent = await rpc(socketPath, "conversation.send", {
        conversation: teamId,
        id: `${base}-post-${String(index)}`,
        text: step.text,
      });
      const seatsAfter = await teamSeats(socketPath, teamId);
      const answerConv = seatsAfter.get(route.answer);
      if (answerConv === undefined) throw new Error(`no seat for ${route.answer}`);
      if (step.plan !== undefined && step.plan.length > 0) {
        const workBot = mapBot(step.plan[0].bot);
        const workConv = seatsAfter.get(workBot);
        if (workConv === undefined) throw new Error(`no seat for ${workBot}`);
        const workDone = await turnDone(socketPath, workConv, sent.turn);
        if (workDone.row.state !== "done") throw new Error(`the work turn ended ${String(workDone.row.state)}`);
        const wake = await waitNewTurn(socketPath, answerConv, new Set([...before, sent.turn]), (turn) => turn.trigger === "wake", "the wake turn");
        const both = drainRequests(context, wire, seen);
        const workRequests = both.length >= 2 ? [both[0]] : [];
        const wakeRequests = both.length >= 2 ? both.slice(1) : both;
        turns.push({ id: sent.turn, requests: workRequests });
        turns.push({ id: wake.row.id, requests: wakeRequests });
      } else {
        const done = await turnDone(socketPath, answerConv, sent.turn);
        if (done.row.state !== "done") {
          const errors = (done.row.attempts ?? []).map((attempt) => attempt.error).filter((error) => typeof error === "string");
          throw new Error(`team post ${String(index + 1)} ended ${String(done.row.state)}${errors.length > 0 ? `: ${errors.join("; ")}` : ""}`);
        }
        turns.push({ id: sent.turn, requests: drainRequests(context, wire, seen) });
      }
      routing.push(...model.drainRouting());
    } else if (step.kind === "workerReport") {
      const bot = mapBot(step.bot);
      const seats = await teamSeats(socketPath, teamId);
      const conversation = seats.get(bot);
      if (conversation === undefined) throw new Error(`no seat for ${bot}`);
      const before = workerTurnIds(dataDir, conversation);
      await rpc(socketPath, "worker.start", {
        id: `${base}-worker-${String(index)}`,
        title: step.title,
        kind: "other",
        prompt: `Run ${step.title}.`,
        bot,
        conversation,
        status: "done",
      });
      const found = await waitWorkerTurn(dataDir, conversation, before, "the Worker report");
      turns.push({ id: found, requests: drainRequests(context, wire, seen) });
    }
  }
  await model.quiet(SETTLE_MS);
  const suggestions = wire.id === "antigravity" ? [] : model.drainSuggestions();
  const background = wire.id === "antigravity" ? [] : model.drainBackground();
  const seats = await teamSeats(socketPath, teamId);
  const conversations = [teamId, ...seats.values()];
  const stored = new Map();
  for (const conversation of conversations) {
    const usage = await storedUsage(socketPath, conversation);
    for (const [id, value] of usage) stored.set(id, value);
  }
  for (const turn of turns) {
    if (stored.get(turn.id) === undefined) stored.set(turn.id, dbTurnUsage(dataDir, turn.id));
  }
  const requests = turns.flatMap((turn) => turn.requests);
  const own = summarize(requests, wire.flattened);
  const starts = processStarts(context.serve?.stderr.slice(logFrom) ?? "");
  return {
    ...own,
    found: null,
    turns: turns.length,
    background: { requests: background.length, input: background.reduce((total, request) => total + request.counted.total, 0) },
    suggestions: {
      requests: suggestions.length,
      input: suggestions.reduce((total, request) => total + request.counted.total, 0),
      read: suggestions.reduce((total, request) => total + request.counted.read, 0),
    },
    reported: reportedSummary(turns.map((turn) => ({ requests: turn.requests, stored: stored.get(turn.id) ?? null })), wire),
    routing: summarizeRouting(
      routing,
      scenario.turns.filter((turn) => turn.kind === "teamPost").length,
    ),
    sessionFiles: sessionFiles(dataDir, startedAt),
    historyChangedStarts: starts.historyChanged,
    restartAfterIdleStarts: starts.restartAfterIdle,
    reusedStarts: starts.reuse,
    processStarts: starts.total,
    processReasons: starts.reasons,
  };
}

async function runScenario(context, wire, scenario, run) {
  if (scenario.team === true) return runTeamScenario(context, wire, scenario, run);
  const { socketPath, dataDir, model } = context;
  const bot = `bench-${wire.id}-${scenario.id}-${String(run)}`;
  model.reset();
  writeFileSync(context.usageFile, "");
  const startedAt = Date.now();
  const logFrom = context.serve?.stderr.length ?? 0;
  const greet = scenario.turns[0]?.wake === true;
  await rpc(socketPath, "bot.create", { id: bot, name: "Bench Bot", chain: [{ account: wire.accountId ?? `bench-${wire.id}`, model: wire.model }] });
  await rpc(socketPath, "bot.update", { id: bot, key: `bench-handoff-${bot}`, handoff: "off" });
  seedBot(dataDir, bot, scenario);
  const listed = await rpc(socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === bot)?.id;
  if (conversation === undefined) throw new Error(`no conversation for ${bot}`);
  const seen = { count: 0 };
  const turns = [];
  let lastReply = null;
  if (greet) {
    if (wire.id !== "antigravity") model.plan([{ text: "Greeting." }]);
    await rpc(socketPath, "bot.create", { id: bot, name: "Bench Bot", greet: true });
    const done = await waitGreeting(socketPath, conversation);
    if (wire.id !== "antigravity" && model.planLeft() !== 0) throw new Error(`${scenario.id} wake turn left ${String(model.planLeft())} planned steps unused`);
    turns.push({ id: done.row.id, requests: drainRequests(context, wire, seen) });
    lastReply = done.page.messages.filter((message) => message.kind === "assistant").at(-1)?.id ?? lastReply;
  }
  for (const [index, turn] of scenario.turns.entries()) {
    if (turn.idle !== undefined) {
      await idleGap(context, turn.idle);
      continue;
    }
    if (turn.wake === true) continue;
    if (turn.react === true) {
      if (lastReply === null) throw new Error(`${scenario.id} turn ${String(index + 1)} has no reply to react to`);
      await rpc(socketPath, "message.react", { message: lastReply, emoji: "👍", key: `react-${bot}-${String(index)}` });
      await sleep(20);
    }
    if (turn.soul !== undefined) writeFileSync(path.join(dataDir, "bots", bot, "memory", "SOUL.md"), `${SOUL}\n\n## Ongoing work\n${turn.soul}\n`);
    const steps = turn.steps ?? [{ text: `Answer ${String(index + 1)}: the item is in the report, as noted.` }];
    if (wire.id !== "antigravity") model.plan(steps);
    const sent = await rpc(socketPath, "conversation.send", { conversation, id: `${bot}-turn-${String(index)}`, text: turn.text });
    const done = await turnDone(socketPath, conversation, sent.turn);
    if (done.row.state !== "done") {
      const errors = (done.row.attempts ?? []).map((attempt) => attempt.error).filter((error) => typeof error === "string");
      throw new Error(`${scenario.id} turn ${String(index + 1)} ended ${String(done.row.state)}${errors.length > 0 ? `: ${errors.join("; ")}` : ""}`);
    }
    if (wire.id !== "antigravity" && model.planLeft() !== 0) {
      throw new Error(`${scenario.id} turn ${String(index + 1)} left ${String(model.planLeft())} planned steps unused`);
    }
    turns.push({ id: sent.turn, requests: drainRequests(context, wire, seen) });
    const replies = done.page.messages.filter((message) => message.kind === "assistant");
    lastReply = replies.at(-1)?.id ?? lastReply;
  }
  await model.quiet(SETTLE_MS);
  const suggestions = wire.id === "antigravity" ? [] : model.drainSuggestions();
  const background = wire.id === "antigravity" ? [] : model.drainBackground();
  const stored = await storedUsage(socketPath, conversation);
  const requests = turns.flatMap((turn) => turn.requests);
  const own = summarize(requests, wire.flattened);
  const finds = requests.filter((request) => request.reached !== undefined);
  const starts = processStarts(context.serve?.stderr.slice(logFrom) ?? "");
  return {
    ...own,
    found: finds.length === 0 ? null : finds.every((request) => request.reached),
    turns: scenario.turns.filter((turn) => turn.idle === undefined && turn.wake !== true).length,
    background: { requests: background.length, input: background.reduce((total, request) => total + request.counted.total, 0) },
    suggestions: {
      requests: suggestions.length,
      input: suggestions.reduce((total, request) => total + request.counted.total, 0),
      read: suggestions.reduce((total, request) => total + request.counted.read, 0),
    },
    reported: reportedSummary(turns.map((turn) => ({ requests: turn.requests, stored: stored.get(turn.id) ?? null })), wire),
    sessionFiles: sessionFiles(dataDir, startedAt),
    historyChangedStarts: starts.historyChanged,
    restartAfterIdleStarts: starts.restartAfterIdle,
    reusedStarts: starts.reuse,
    processStarts: starts.total,
    processReasons: starts.reasons,
  };
}

const SETTLE_MS = 1000;

const SESSION_FILE = /[/\\]projects[/\\][^/\\]+[/\\][0-9a-f-]{36}\.jsonl$/;

export function sessionFiles(dataDir, since) {
  const home = path.dirname(dataDir);
  const engineHome = `${path.join(dataDir, "engines", "claude-sdk-home")}${path.sep}`;
  const claudeHome = `${path.join(home, ".claude")}${path.sep}`;
  const accountsHome = `${path.join(dataDir, "claude-accounts")}${path.sep}`;
  const found = { kept: 0, elsewhere: [] };
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory() && entry.name !== "node_modules") walk(full);
      else if (entry.isFile() && SESSION_FILE.test(full)) {
        if (!full.startsWith(engineHome) && !full.startsWith(claudeHome) && !full.startsWith(accountsHome)) found.elsewhere.push(full);
        else if (statSync(full).mtimeMs >= since) found.kept += 1;
      }
    }
  };
  walk(home);
  return found;
}

// Turns without messages (silent Worker wake turns) are not listed by conversation.read,
// so read their stored usage from the model_usage table directly.
function dbTurnUsage(dataDir, turnId) {
  const db = new DatabaseSync(path.join(dataDir, "maru.db"), { readOnly: true });
  try {
    const row = db
      .prepare(
        `SELECT count(*) AS reports, sum(input) AS input, sum(cache_read) AS cache_read, sum(cache_write) AS cache_write, sum(output) AS output
         FROM model_usage WHERE turn_id = ?`,
      )
      .get(turnId);
    if (row === undefined || Number(row.reports) === 0) return null;
    return {
      input: Number(row.input),
      cacheRead: row.cache_read === null ? null : Number(row.cache_read),
      cacheWrite: row.cache_write === null ? null : Number(row.cache_write),
      output: Number(row.output),
      reports: Number(row.reports),
    };
  } finally {
    db.close();
  }
}

export async function storedUsage(socketPath, conversation) {
  const usage = new Map();
  let before;
  for (;;) {
    const page = await rpc(socketPath, "conversation.read", { conversation, limit: 500, ...(before === undefined ? {} : { before }) });
    for (const turn of page.turns) usage.set(turn.id, turn.usage ?? null);
    if (!page.more || page.messages.length === 0) return usage;
    before = page.messages[0].seq;
  }
}

const MEASURES = ["input", "cacheRead", "cacheWrite", "output", "reports"];

function countedOf(requests, wire) {
  const sum = (read) => requests.reduce((total, request) => total + read(request), 0);
  return {
    input: sum((request) => request.counted.total),
    cacheRead: sum((request) => request.counted.read),
    cacheWrite: wire.cacheWrite ? sum((request) => request.counted.write) : null,
    output: sum((request) => request.output),
    reports: wire.reports === "turn" ? 1 : requests.length,
  };
}

export function reportedSummary(turns, wire) {
  const mismatches = [];
  const counted = turns.map((turn) => countedOf(turn.requests, wire));
  turns.forEach((turn, index) => {
    const stored = turn.stored ?? { input: 0, cacheRead: null, cacheWrite: null, output: 0, reports: 0 };
    for (const measure of MEASURES) {
      if (stored[measure] !== counted[index][measure]) {
        mismatches.push({ turn: index + 1, measure, counted: counted[index][measure], reported: stored[measure] });
      }
    }
  });
  const total = (list, measure) => {
    const values = list.map((item) => item?.[measure] ?? null);
    return values.every((value) => value === null) ? null : values.reduce((sum, value) => sum + (value ?? 0), 0);
  };
  const stored = turns.map((turn) => turn.stored);
  const later = (list) => list.slice(1);
  const ratio = (list) => {
    const input = total(later(list), "input") ?? 0;
    return input === 0 ? 0 : (total(later(list), "cacheRead") ?? 0) / input;
  };
  return {
    ...Object.fromEntries(MEASURES.map((measure) => [measure, total(stored, measure)])),
    counted: Object.fromEntries(MEASURES.map((measure) => [measure, total(counted, measure)])),
    hitFromSecond: ratio(stored),
    countedHitFromSecond: ratio(counted),
    fromSecondTurn: (turns[0]?.requests.length ?? 0) > 1,
    mismatches,
  };
}

export function summarize(requests, flattened) {
  const rows = [];
  let previous = null;
  let previousSystem = null;
  let systemChanges = 0;
  for (const entry of requests) {
    const { counted, body } = entry;
    const system = JSON.stringify(normalize(body).system.map((block) => block.text));
    if (previousSystem !== null && previousSystem !== system) systemChanges += 1;
    previousSystem = system;
    const write5m = counted.write5m ?? 0;
    const write1h = counted.write1h ?? 0;
    const output = entry.output ?? 0;
    rows.push({
      input: counted.total,
      read: counted.read,
      write: counted.write,
      write5m,
      write1h,
      fresh: counted.fresh,
      output,
      repeated: repeatedTokens(previous, counted),
      billed: counted.fresh + counted.write * CACHE_WRITE_PRICE + counted.read * CACHE_READ_PRICE,
      cost: counted.fresh + counted.read * CACHE_READ_COST + write5m * WRITE_5M_COST + write1h * WRITE_1H_COST + output * OUTPUT_COST,
      parts: composition(body, flattened),
    });
    previous = counted;
  }
  const sum = (key, from = 0) => rows.slice(from).reduce((total, row) => total + row[key], 0);
  const input = sum("input");
  const laterInput = sum("input", 1);
  const parts = Object.fromEntries(PARTS.map(([key]) => [key, median(rows.map((row) => row.parts[key]))]));
  const last = rows.at(-1)?.parts ?? {};
  return {
    requests: rows.length,
    inputTotal: input,
    inputMedian: median(rows.map((row) => row.input)),
    inputLast: rows.at(-1)?.input ?? 0,
    billedTotal: Math.round(sum("billed")),
    billedMedian: Math.round(median(rows.map((row) => row.billed))),
    costTotal: Math.round(sum("cost")),
    costMedian: Math.round(median(rows.map((row) => row.cost))),
    write5mTotal: Math.round(sum("write5m")),
    write1hTotal: Math.round(sum("write1h")),
    cacheHit: input === 0 ? 0 : sum("read") / input,
    cacheHitMedian: median(rows.map((row) => (row.input === 0 ? 0 : row.read / row.input))),
    repeated: input === 0 ? 0 : sum("repeated") / input,
    hitFromSecond: laterInput === 0 ? 0 : sum("read", 1) / laterInput,
    ceilingFromSecond: laterInput === 0 ? 0 : sum("repeated", 1) / laterInput,
    systemChanges,
    parts,
    lastParts: last,
  };
}

export function summarizeRouting(requests, posts) {
  const inputs = requests.map((entry) => entry.counted.total);
  const inputTotal = inputs.reduce((total, value) => total + value, 0);
  return {
    requests: requests.length,
    posts,
    inputTotal,
    inputMedian: median(inputs),
    inputPerPost: posts > 0 ? Math.round(inputTotal / posts) : 0,
  };
}

function medianOf(results) {
  const pick = (read) => median(results.map(read));
  const range = (read) => {
    const values = results.map(read);
    return { min: Math.min(...values), max: Math.max(...values) };
  };
  const partsOf = (name) => Object.fromEntries(PARTS.map(([key]) => [key, Math.round(pick((result) => result[name][key] ?? 0))]));
  const routing = results.some((result) => result.routing !== undefined)
    ? {
        requests: Math.round(pick((result) => result.routing?.requests ?? 0)),
        inputTotal: Math.round(pick((result) => result.routing?.inputTotal ?? 0)),
        inputMedian: Math.round(pick((result) => result.routing?.inputMedian ?? 0)),
        inputPerPost: Math.round(pick((result) => result.routing?.inputPerPost ?? 0)),
        ranges: {
          requests: range((result) => result.routing?.requests ?? 0),
          inputTotal: range((result) => result.routing?.inputTotal ?? 0),
          inputMedian: range((result) => result.routing?.inputMedian ?? 0),
        },
      }
    : undefined;
  return {
    ...(routing === undefined ? {} : { routing }),
    requests: pick((result) => result.requests),
    inputTotal: Math.round(pick((result) => result.inputTotal)),
    inputMedian: Math.round(pick((result) => result.inputMedian)),
    inputLast: Math.round(pick((result) => result.inputLast)),
    billedTotal: Math.round(pick((result) => result.billedTotal)),
    billedMedian: Math.round(pick((result) => result.billedMedian)),
    costTotal: Math.round(pick((result) => result.costTotal)),
    costMedian: Math.round(pick((result) => result.costMedian)),
    write5mTotal: Math.round(pick((result) => result.write5mTotal)),
    write1hTotal: Math.round(pick((result) => result.write1hTotal)),
    ranges: {
      requests: range((result) => result.requests),
      inputTotal: range((result) => result.inputTotal),
      inputMedian: range((result) => result.inputMedian),
      inputLast: range((result) => result.inputLast),
      billedTotal: range((result) => result.billedTotal),
      billedMedian: range((result) => result.billedMedian),
      costTotal: range((result) => result.costTotal),
      costMedian: range((result) => result.costMedian),
      cacheReadTotal: range((result) => result.reported.counted.cacheRead),
      cacheWriteTotal: range((result) => result.reported.counted.cacheWrite ?? 0),
      write5mTotal: range((result) => result.write5mTotal),
      write1hTotal: range((result) => result.write1hTotal),
    },
    cacheHit: pick((result) => result.cacheHit),
    cacheHitMedian: pick((result) => result.cacheHitMedian),
    repeated: pick((result) => result.repeated),
    hitFromSecond: pick((result) => result.hitFromSecond),
    ceilingFromSecond: pick((result) => result.ceilingFromSecond),
    systemChanges: pick((result) => result.systemChanges),
    found: results.some((result) => result.found === null) ? null : results.every((result) => result.found),
    cacheReadTotal: Math.round(pick((result) => result.reported.counted.cacheRead)),
    cacheWriteTotal: Math.round(pick((result) => result.reported.counted.cacheWrite ?? 0)),
    historyChangedStarts: Math.round(pick((result) => result.historyChangedStarts ?? 0)),
    restartAfterIdleStarts: Math.round(pick((result) => result.restartAfterIdleStarts ?? 0)),
    reusedStarts: Math.round(pick((result) => result.reusedStarts ?? 0)),
    processStarts: Math.round(pick((result) => result.processStarts ?? 0)),
    turns: pick((result) => result.turns ?? 0),
    background: {
      requests: pick((result) => result.background?.requests ?? 0),
      input: Math.round(pick((result) => result.background?.input ?? 0)),
    },
    parts: partsOf("parts"),
    lastParts: partsOf("lastParts"),
    suggestions: {
      requests: pick((result) => result.suggestions.requests),
      input: Math.round(pick((result) => result.suggestions.input)),
      read: Math.round(pick((result) => result.suggestions.read)),
    },
    reported: medianReported(results.map((result) => result.reported)),
    sessionFiles: {
      kept: pick((result) => result.sessionFiles.kept),
      elsewhere: results.flatMap((result) => result.sessionFiles.elsewhere),
    },
  };
}

function medianReported(reports) {
  const pick = (read) => {
    const values = reports.map(read);
    return values.some((value) => value === null) ? null : median(values);
  };
  return {
    ...Object.fromEntries(MEASURES.map((measure) => [measure, pick((report) => report[measure])])),
    counted: Object.fromEntries(MEASURES.map((measure) => [measure, pick((report) => report.counted[measure])])),
    hitFromSecond: pick((report) => report.hitFromSecond),
    countedHitFromSecond: pick((report) => report.countedHitFromSecond),
    fromSecondTurn: reports.some((report) => report.fromSecondTurn),
    mismatches: reports.flatMap((report, run) => report.mismatches.map((mismatch) => ({ run: run + 1, ...mismatch }))),
  };
}

export function mismatchText(mismatch) {
  const shown = (value) => (value === null ? "not reported" : count(value));
  const by = mismatch.counted !== null && mismatch.reported !== null ? `, ${mismatch.reported >= mismatch.counted ? "+" : ""}${count(mismatch.reported - mismatch.counted)}` : "";
  return `run ${String(mismatch.run)} turn ${String(mismatch.turn)} ${mismatch.measure}: provider ${shown(mismatch.reported)}, bench ${shown(mismatch.counted)}${by}`;
}

const perTurn = (value, result) => (result.turns > 0 ? value / result.turns : 0);
const perRequest = (value, result) => (result.requests > 0 ? value / result.requests : 0);
const percent = (value) => `${(value * 100).toFixed(1)}%`;
const count = (value) => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const withRange = (result, key, format) => {
  const range = result.ranges?.[key];
  if (range === undefined) return format(result[key]);
  return `${format(result[key])} [${format(range.min)} to ${format(range.max)}]`;
};
const reportedCount = (value) => (value === null ? "not reported" : count(value));
const foundText = (found) => (found === null || found === undefined ? "" : found ? "yes" : "no");
const routingCell = (result, key) => {
  const routing = result.routing;
  if (routing === undefined) return "n/a";
  const range = routing.ranges?.[key];
  return range === undefined ? count(routing[key]) : `${count(routing[key])} [${count(range.min)} to ${count(range.max)}]`;
};

function renderWire(wire, runs) {
  const ids = wire.scenarios.map((scenario) => scenario.id);
  const head = (first) => [`| ${[first, ...ids].join(" | ")} |`, `| ${["---", ...ids.map(() => "---:")].join(" | ")} |`];
  const row = (label, read) => `| ${[label, ...wire.scenarios.map((scenario) => read(scenario.result))].join(" | ")} |`;
  const shown = PARTS.filter(([key]) => wire.scenarios.some((scenario) => scenario.result.parts[key] > 0 || scenario.result.lastParts[key] > 0));
  return [
    `## ${wire.label}`,
    "",
    `Median of ${String(runs)} runs.`,
    "",
    ...head("Per scenario"),
    row("Model requests", (result) => withRange(result, "requests", count)),
    ...(wire.scenarios.some((scenario) => scenario.result.routing !== undefined)
      ? [
          row("Routing calls", (result) => routingCell(result, "requests")),
          row("Routing call input tokens, all calls", (result) => routingCell(result, "inputTotal")),
          row("Routing call input tokens, median call", (result) => routingCell(result, "inputMedian")),
          row("Routing call input tokens per post", (result) => routingCell(result, "inputPerPost")),
        ]
      : []),
    row("Input tokens, all requests", (result) => withRange(result, "inputTotal", count)),
    row("Input tokens, median request", (result) => withRange(result, "inputMedian", count)),
    row("Input tokens, last request", (result) => withRange(result, "inputLast", count)),
    row("Cache hit (read / input)", (result) => percent(result.cacheHit)),
    row("Cache hit, median request", (result) => percent(result.cacheHitMedian)),
    row("Same as the request before", (result) => percent(result.repeated)),
    row("Cache hit from the 2nd request on", (result) => percent(result.hitFromSecond)),
    row("Ceiling from the 2nd request on", (result) => percent(result.ceilingFromSecond)),
    row("Billed input, all requests", (result) => withRange(result, "billedTotal", count)),
    row("Billed input, median request", (result) => withRange(result, "billedMedian", count)),
    row("Cost (input-token equivalent), all requests", (result) => withRange(result, "costTotal", count)),
    row("Cost, median request", (result) => withRange(result, "costMedian", count)),
    row("Cache write tokens, 5 minutes", (result) => withRange(result, "write5mTotal", count)),
    row("Cache write tokens, 1 hour", (result) => withRange(result, "write1hTotal", count)),
    row("System prompt changes", (result) => count(result.systemChanges)),
    row("Engine process starts", (result) => count(result.processStarts ?? 0)),
    row("Process starts with history changed", (result) => count(result.historyChangedStarts ?? 0)),
    row("Process starts after idle", (result) => count(result.restartAfterIdleStarts ?? 0)),
    row("Process reuses (session kept)", (result) => count(result.reusedStarts ?? 0)),
    ...(wire.scenarios.some((scenario) => scenario.result.found !== null)
      ? [row("Needed line reached the model before the reply, every run", (result) => foundText(result.found))]
      : []),
    row("Cache read tokens, all requests", (result) => withRange(result, "cacheReadTotal", count)),
    row("Cache write tokens, all requests", (result) => withRange(result, "cacheWriteTotal", count)),
    row("Input tokens per turn", (result) => count(perTurn(result.inputTotal, result))),
    row("Cache write tokens per turn", (result) => count(perTurn(result.cacheWriteTotal, result))),
    row("Input tokens per request", (result) => count(perRequest(result.inputTotal, result))),
    row("Cache write tokens per request", (result) => count(perRequest(result.cacheWriteTotal, result))),
    row("Background requests (summaries and other calls with no tools)", (result) => count(result.background?.requests ?? 0)),
    row("Background input tokens", (result) => count(result.background?.input ?? 0)),
    row("Provider-reported input", (result) => reportedCount(result.reported.input)),
    row("Provider-reported cache read", (result) => reportedCount(result.reported.cacheRead)),
    row("Provider-reported cache write", (result) => reportedCount(result.reported.cacheWrite)),
    row("Provider-reported hit from the 2nd request on", (result) => `${percent(result.reported.hitFromSecond)}${result.reported.fromSecondTurn ? " †" : ""}`),
    row("Provider-reported equals the bench", (result) => (result.reported.mismatches.length === 0 ? "yes" : `no, ${String(result.reported.mismatches.length)} differences`)),
    row("Prompt suggestion requests, not in the turn's usage", (result) => count(result.suggestions.requests)),
    row("Prompt suggestion input tokens", (result) => count(result.suggestions.input)),
    row("Prompt suggestion cache read", (result) => count(result.suggestions.read)),
    row("Engine session files written and kept, data folder", (result) => count(result.sessionFiles.kept)),
    row("Engine session files outside the data folder", (result) => count(result.sessionFiles.elsewhere.length)),
    "",
    ...head("Median request, by part"),
    ...shown.map(([key, label]) => row(label, (result) => count(result.parts[key]))),
    "",
    ...head("Last request, by part"),
    ...shown.map(([key, label]) => row(label, (result) => count(result.lastParts[key]))),
    "",
  ];
}

export function renderMarkdown(report) {
  const lines = [
    "# Token use of a bot turn",
    "",
    "Tokens are estimated: ASCII characters / 4, every other character 1.",
    "",
    ...SCENARIOS.filter((scenario) => report.wires.some((wire) => wire.scenarios.some((item) => item.id === scenario.id))).map(
      (scenario) => `- \`${scenario.id}\`: ${scenario.label}`,
    ),
    "",
    ...report.wires.flatMap((wire) => renderWire(wire, report.runs)),
    `Billed input counts a cache write as ${String(CACHE_WRITE_PRICE)} and a cache read as ${String(CACHE_READ_PRICE)} of an input token. The fake model keeps a cache by the provider's rules. With \`cache_control\` marks in the request, a prefix is stored at each mark when it has ${String(CACHE_MIN_TOKENS)} tokens or more, and a request reads the longest stored prefix that ends within ${String(CACHE_LOOKBACK_BLOCKS)} blocks before one of its marks. With no marks, the longest prefix of ${String(CACHE_MIN_TOKENS)} tokens or more that an earlier request also began with is read, and nothing is charged for a write. An entry expires once its lifetime passes: 5 minutes by default, or the \`cache_control.ttl\` the request asks for. A hit refreshes its lifetime. The fake model reads the clock through \`CLASSIFY_TEST_CLOCK_FILE\`, so an idle step moves the server and the model clock together.`,
    "",
    "Provider-reported rows sum the usage that the server stored for each turn, read back through `conversation.read`. The fake model fills the usage fields of each wire from its own cache model, so they equal the bench's count when every report reaches the database unchanged. The Claude Agent SDK and a live Claude session report once per turn and the HTTP wires once per request. Chat completions and responses have no cache write field, and a responses cache read is rounded down to a multiple of 128 tokens, as OpenAI reports it. A live Claude Code session also asks the model for a suggestion of the person's next message after a turn; those requests are not part of the turn, the adapter leaves them out of the turn's usage, and they get rows of their own (counted as cache reads only, with nothing stored). † The first turn makes more than one request and a turn's stored usage is a sum, so this hit is from the 2nd turn on; the bench's own count for the same turns is the same.",
    "",
    "Engine session files are Claude Code session files (`projects/<folder>/<id>.jsonl`) anywhere in the bench's temporary home folder. The data folder row counts those in an account's `engines/claude-sdk-home/<account>/projects/`, the subscription account's `.claude/projects/`, or `claude-accounts/<account>/projects/` that the scenario wrote and that are still there when it ends. A file anywhere else fails the run.",
    ...(report.wires.some((wire) => wire.scenarios.some((scenario) => scenario.result.found !== null && scenario.result.found !== undefined))
      ? [
          "",
          "In a scenario with a needed line, the fake model answers only once a tool result it was sent holds that line. Until then it makes the next read that the left-out line of a shortened result describes. The needed line row says whether the line was in the request that got the reply, in every run. A run where it was not fails the bench. A fake model cannot judge an answer, so this shows only that the line reached the model and what the reads cost.",
        ]
      : []),
  ];
  return `${lines.join("\n")}\n`;
}

export function renderCompare(before, after) {
  const lines = [
    "| Wire | Scenario | Measure | Before | After | Change |",
    "| --- | --- | --- | ---: | ---: | ---: |",
  ];
  const change = (from, to) => (from === 0 ? "" : `${to >= from ? "+" : ""}${(((to - from) / from) * 100).toFixed(1)}%`);
  for (const wire of after.wires) {
    const old = before.wires.find((item) => item.id === wire.id);
    for (const scenario of wire.scenarios) {
      const was = old?.scenarios.find((item) => item.id === scenario.id)?.result;
      if (was === undefined) continue;
      const now = scenario.result;
      const add = (label, read, show) => {
        if (read(was) === undefined || read(now) === undefined) return;
        lines.push(`| ${wire.id} | ${scenario.id} | ${label} | ${show(read(was))} | ${show(read(now))} | ${show === count ? change(read(was), read(now)) : ""} |`);
      };
      add("Model requests", (result) => result.requests, count);
      add("Input tokens, all requests", (result) => result.inputTotal, count);
      add("Input tokens, median request", (result) => result.inputMedian, count);
      add("Input tokens, last request", (result) => result.inputLast, count);
      add("Billed input, all requests", (result) => result.billedTotal, count);
      add("Billed input, median request", (result) => result.billedMedian, count);
      add("Cost (input-token equivalent), all requests", (result) => result.costTotal, count);
      add("Cache hit (read / input)", (result) => result.cacheHit, percent);
      add("Cache hit from the 2nd request on", (result) => result.hitFromSecond, percent);
      add("Ceiling from the 2nd request on", (result) => result.ceilingFromSecond, percent);
      add("System prompt changes", (result) => result.systemChanges, count);
      add("Cache write tokens, all requests", (result) => result.cacheWriteTotal, count);
      add("Input tokens per turn", (result) => (result.turns ? perTurn(result.inputTotal, result) : undefined), count);
      add("Cache write tokens per turn", (result) => (result.turns ? perTurn(result.cacheWriteTotal, result) : undefined), count);
      add("Input tokens per request", (result) => perRequest(result.inputTotal, result), count);
      add("Cache write tokens per request", (result) => perRequest(result.cacheWriteTotal, result), count);
      add("Background input tokens (summaries)", (result) => result.background?.input, count);
      if (now.found !== null && now.found !== undefined) add("Needed line reached the model before the reply", (result) => result.found ?? undefined, foundText);
      if (was.routing !== undefined && now.routing !== undefined) {
        const routeAdd = (label, read) =>
          lines.push(
            `| ${wire.id} | ${scenario.id} | ${label} | ${count(read(was.routing))} | ${count(read(now.routing))} | ${change(read(was.routing), read(now.routing))} |`,
          );
        routeAdd("Routing call input tokens, all calls", (routing) => routing.inputTotal);
        routeAdd("Routing call input tokens, median call", (routing) => routing.inputMedian);
        routeAdd("Routing call input tokens per post", (routing) => routing.inputPerPost);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

const USAGE = "Use --runs <n>, --json <file>, --scenario <id,...>, --wire <agent,chat,responses,subscription>, --dump <dir>, --compare <before.json>, --team-rules <n>";

function onPath(name) {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir.length === 0) continue;
    const file = path.join(dir, name);
    if (existsSync(file)) return true;
  }
  return false;
}

export function parseArgs(argv) {
  const options = { runs: 3, json: null, scenario: null, wire: null, dump: null, compare: null, teamRules: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      index += 1;
      const next = argv[index];
      if (next === undefined) throw new Error(`${arg} needs a value. ${USAGE}`);
      return next;
    };
    if (arg === "--runs") options.runs = Math.max(1, Math.floor(Number(value())) || 3);
    else if (arg === "--json") options.json = value();
    else if (arg === "--scenario") options.scenario = value();
    else if (arg === "--wire") options.wire = value();
    else if (arg === "--dump") options.dump = value();
    else if (arg === "--compare") options.compare = value();
    else if (arg === "--team-rules") {
      const raw = Number(value());
      if (!Number.isInteger(raw) || raw < 0) throw new Error(`--team-rules needs a whole number of at least 0. ${USAGE}`);
      options.teamRules = raw;
    } else throw new Error(`unknown option ${arg}. ${USAGE}`);
  }
  return options;
}

export function pickById(items, wanted, noun) {
  if (wanted === null) return items;
  const ids = wanted.split(",").map((id) => id.trim()).filter((id) => id.length > 0);
  const unknown = ids.filter((id) => !items.some((item) => item.id === id));
  if (ids.length === 0 || unknown.length > 0) throw new Error(`no ${noun} ${unknown.join(", ") || wanted}. Known: ${items.map((item) => item.id).join(", ")}`);
  return items.filter((item) => ids.includes(item.id));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(bin)) throw new Error(`missing ${bin}. Run: npm run build -w @chaeyn/classify-server`);
  const scenarios = pickById(SCENARIOS, options.scenario, "scenario").map((scenario) =>
    options.teamRules !== null && scenario.team === true ? { ...scenario, teamMemory: options.teamRules } : scenario,
  );
  const wires = pickById(WIRES, options.wire, "wire");
  const before = options.compare === null ? null : JSON.parse(readFileSync(options.compare, "utf8"));
  if (options.dump !== null) mkdirSync(options.dump, { recursive: true });
  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-tokens-home-"));
  const credentials = mkdtempSync(path.join(tmpdir(), "classify-bench-tokens-cred-"));
  const dataDir = path.join(home, "maru");
  assertOutsideUserData(dataDir);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  const binDir = path.join(home, "bin");
  const tmuxDir = path.join(home, "tmux");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(tmuxDir, { recursive: true });
  const fakeAgent = path.resolve(here, "../src/providers/agent/fake-agent.ts");
  writeFileSync(path.join(binDir, "agy"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeAgent)} "$@"\n`, { mode: 0o755 });
  const clockFile = path.join(home, "test-clock");
  writeFileSync(clockFile, "0");
  const usageFile = path.join(home, "antigravity-usage.jsonl");
  writeFileSync(usageFile, "");
  const env = {
    PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    TMUX_TMPDIR: tmuxDir,
    LANG: process.env.LANG ?? "C.UTF-8",
    CREDENTIALS_DIRECTORY: credentials,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    CLASSIFY_TEST_CLOCK_FILE: clockFile,
    CLASSIFY_FAKE_ANTIGRAVITY: "1",
    CLASSIFY_FAKE_AUTH: "oauth-personal",
    CLASSIFY_FAKE_USAGE_FILE: usageFile,
    CLASSIFY_FAKE_CACHE_MIN_TOKENS: String(PROVIDER_CACHE.antigravity.minTokens),
  };
  const clock = testClock(clockFile);
  const model = await startRecordingModel(options.dump, { now: clock.now });
  if (wires.some((wire) => wire.account.kind === "subscription" && wire.account.engine === "claude")) Object.assign(env, subscriptionEnv(model.baseUrl));
  let serve;
  try {
    if (wires.some((wire) => wire.id === "agent" || wire.id === "subscription")) {
      execFileSync(process.execPath, [path.join(here, "prepare-claude.mjs")], { env, stdio: "inherit" });
    }
    serve = await startServe(env);
    const socketPath = path.join(dataDir, "server.sock");
    seedSkills(dataDir);
    await rpc(socketPath, "account.add", {
      kind: "api-key",
      id: "bench-router",
      label: "Bench router",
      provider: "openai-compatible",
      apiKey: "bench-not-a-key",
      baseUrl: model.baseUrl,
    });
    const report = { runs: options.runs, wires: [] };
    for (const wire of wires) {
      if (wire.id === "codex" && !onPath("codex")) {
        process.stderr.write("bench:tokens: skipping wire codex: no codex binary on PATH\n");
        continue;
      }
      await addAccount(socketPath, wire, model.baseUrl);
      const measured = { id: wire.id, label: wire.label, scenarios: [] };
      for (const scenario of scenarios) {
        const results = [];
        for (let run = 0; run < options.runs; run += 1) {
          results.push(await runScenario({ socketPath, dataDir, model, serve, clock, usageFile }, wire, scenario, run));
        }
        measured.scenarios.push({ id: scenario.id, label: scenario.label, result: medianOf(results), runs: results });
      }
      report.wires.push(measured);
    }
    if (options.json !== null) writeFileSync(options.json, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(before === null ? renderMarkdown(report) : renderCompare(before, report));
    const mismatches = report.wires.flatMap((wire) =>
      wire.scenarios.flatMap((scenario) => scenario.result.reported.mismatches.map((mismatch) => `${wire.id} ${scenario.id} ${mismatchText(mismatch)}`)),
    );
    if (mismatches.length > 0) {
      process.stderr.write(`bench:tokens: the stored provider usage differs from the bench's count:\n${mismatches.map((line) => `  ${line}`).join("\n")}\n`);
      process.exitCode = 1;
    }
    const missed = report.wires.flatMap((wire) => wire.scenarios.filter((scenario) => scenario.result.found === false).map((scenario) => `${wire.id} ${scenario.id}`));
    if (missed.length > 0) {
      process.stderr.write(`bench:tokens: the needed line never reached the model before its reply in some run:\n${missed.map((line) => `  ${line}`).join("\n")}\n`);
      process.exitCode = 1;
    }
    const stray = report.wires.flatMap((wire) => wire.scenarios.flatMap((scenario) => scenario.result.sessionFiles.elsewhere));
    if (stray.length > 0) {
      process.stderr.write(`bench:tokens: engine session files outside the data folder's engine homes:\n${stray.map((file) => `  ${file}`).join("\n")}\n`);
      process.exitCode = 1;
    }
  } catch (error) {
    if (serve !== undefined) process.stderr.write(`bench:tokens: the daemon log ends with\n${serve.stderr.slice(-6000)}\n`);
    throw error;
  } finally {
    if (serve !== undefined) await stopServe(serve);
    await model.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(credentials, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`bench:tokens: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
