import { describe, expect, it } from "vitest";
import { buildPlanRequest } from "./responses.js";
import { buildRequest } from "./request.js";
import type { ModelContent, ModelRequest } from "./types.js";
import type { Wire } from "./reduce.js";
import { MODEL_TOOLS } from "../tools/catalog.js";

const OLD_1 = "old-image-1";
const OLD_2 = "old-image-2";
const OLD_3 = "old-image-3";
const NEW = "new-image-4";
const WIRES = ["messages", "responses", "chat-completions"] as const satisfies readonly Wire[];

describe("prompt_cache_key", () => {
  it("is sent only on the responses wire, and only when the request has a cache key", () => {
    const keyed: ModelRequest = { ...request([{ role: "user", text: "hi" }]), cacheKey: "k".repeat(32) };
    expect(buildRequest("responses", keyed).body.prompt_cache_key).toBe("k".repeat(32));
    expect(buildRequest("messages", keyed).body).not.toHaveProperty("prompt_cache_key");
    expect(buildRequest("chat-completions", keyed).body).not.toHaveProperty("prompt_cache_key");
    expect(buildRequest("responses", request([{ role: "user", text: "hi" }])).body).not.toHaveProperty("prompt_cache_key");
  });
});

describe("Responses turn cache boundaries", () => {
  const model = "gpt-6.3-astra";
  const mark = { mode: "explicit" };
  const block = (text: string) => [{ type: "input_text", text, prompt_cache_breakpoint: mark }];
  const key = "k".repeat(32);
  const history: ModelContent[] = [{ role: "user", text: "Inspect this" }];
  const base = { model, cacheKey: key, system: "Rules", effort: "high", messages: history, historyLength: 1 };

  it("can read the previous write after tool calls, even when cues and the note change", () => {
    const messages = [...history];
    let previous: unknown[] = [];
    for (let step = 0; step < 8; step += 1) {
      const id = String(step);
      const note = `note ${id}`;
      const cue = `cue ${id}`;
      const turn: ModelRequest = {
        ...base, note, historyLength: messages.length, messages: [...messages, { role: "user", text: cue }],
      };
      const body = buildRequest("responses", turn).body;
      expect(body).toMatchObject({ prompt_cache_key: key, prompt_cache_options: mark, reasoning: { effort: "high" }, store: false });
      expect(body).not.toHaveProperty("instructions");
      const input = body.input as unknown[];
      expect(input[0]).toEqual({ role: "developer", content: block("Rules") });
      expect(input.slice(-2)).toEqual([
        { role: "user", content: [{ type: "input_text", text: cue }] },
        { role: "user", content: note },
      ]);
      const prefix = input.slice(0, -2);
      expect(prefix.at(-1)).toEqual(step === 0
        ? { role: "user", content: block("Inspect this") }
        : { type: "function_call_output", call_id: String(step - 1), output: block(`result ${String(step - 1)}`) });
      expect(JSON.stringify(prefix).match(/prompt_cache_breakpoint/g)?.length).toBeLessThanOrEqual(4);
      const tokens = (items: unknown[]) => JSON.stringify(items, (name, value: unknown) => name === "prompt_cache_breakpoint" ? undefined : value);
      expect(tokens(prefix.slice(0, previous.length))).toEqual(tokens(previous));
      if (previous.length > 0) expect(prefix[previous.length - 1]).toEqual(previous.at(-1));
      previous = prefix;
      messages.push(
        { role: "assistant", text: "", toolCalls: [{ id, name: "read", arguments: "{}" }] },
        { role: "tool", callId: id, text: `result ${id}` },
      );
    }
  });

  it("preserves media, echoed items and parallel results, marking only the end of the batch", () => {
    const output = [{ type: "reasoning", id: "r" }, { type: "function_call", call_id: "a" }, { type: "function_call", call_id: "b" }];
    const body = buildRequest("responses", {
      ...base, historyLength: 4, messages: [
        { role: "user", text: "look", images: [{ mediaType: "image/png", data: "AAAA" }] },
        { role: "assistant", output, text: "" },
        { role: "tool", callId: "a", text: "first" },
        { role: "tool", callId: "b", text: "second" },
      ],
    }).body;
    expect(body.input).toEqual([
      { role: "developer", content: block("Rules") },
      { role: "user", content: [...block("look"), { type: "input_image", image_url: "data:image/png;base64,AAAA" }] },
      ...output,
      { type: "function_call_output", call_id: "a", output: [{ type: "input_text", text: "first" }] },
      { type: "function_call_output", call_id: "b", output: block("second") },
    ]);
  });

  it.each(["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"])("keeps %s plan turns free of explicit cache controls", (planModel) => {
    const messages = [...history];
    const turn = { ...base, model: planModel, note: "Current work", tools: MODEL_TOOLS };
    let previous: unknown[] = [];
    for (let step = 0; step < 4; step += 1) {
      const id = String(step);
      const body = buildPlanRequest({ ...turn, messages, historyLength: messages.length }).body;
      expect(body).toMatchObject({ prompt_cache_key: key, reasoning: { effort: "high" }, store: false, stream: true });
      expect(body).not.toHaveProperty("prompt_cache_options");
      expect(JSON.stringify(body.input)).not.toContain("prompt_cache_breakpoint");
      const input = body.input as unknown[];
      expect(input.slice(0, previous.length)).toEqual(previous);
      expect(body).not.toHaveProperty("instructions");
      expect(input[0]).toEqual({ role: "developer", content: [{ type: "input_text", text: "Rules" }] });
      expect(input[1]).toEqual({ role: "user", content: "Inspect this" });
      expect(input[2]).toEqual({ role: "user", content: "Current work" });
      if (step > 0) expect(input.at(-1)).toMatchObject({ type: "function_call_output", output: "text" });
      previous = input;
      messages.push(
        { role: "assistant", text: "", toolCalls: [{ id, name: "read", arguments: "{}" }] },
        { role: "tool", callId: id, text: "text" },
      );
    }
  });

  it("separates anchored work from current tool and cue instructions on a plan", () => {
    const workNote = { position: 1, text: "Current work" };
    const messages: ModelContent[] = [
      ...history,
      { role: "assistant", text: "done" },
      { role: "user", text: "Follow up", turnStart: true },
      { role: "assistant", text: "", toolCalls: [{ id: "call", name: "read", arguments: "{}" }] },
      { role: "tool", callId: "call", text: "result" },
    ];
    const turn = { ...base, tools: MODEL_TOOLS, messages, historyLength: messages.length, workNote, note: "Current work\n\nWorker note" };
    const input = buildPlanRequest(turn).body.input as unknown[];
    expect(input[2]).toEqual({ role: "user", content: "Current work" });
    expect(input[5]).toEqual({ role: "user", content: "Worker note" });
    expect(input.at(-1)).toMatchObject({ type: "function_call_output" });
    const cue = { role: "user" as const, text: "Only mention the owner" };
    const withCue = buildPlanRequest({ ...turn, messages: [...messages, cue] }).body.input as unknown[];
    expect(withCue[2]).toEqual(input[2]);
    expect(withCue.slice(-2)).toEqual([{ role: "user", content: cue.text }, input[5]]);
    const changed = buildPlanRequest({ ...turn, note: "Current work changed" }).body.input as unknown[];
    expect(changed[2]).toEqual({ role: "assistant", content: "done" });
    expect(changed[4]).toEqual({ role: "user", content: "Current work changed" });
    for (const older of [{ ...turn, model: "gpt-4.1" }, { ...turn, tools: [] }]) {
      const unanchored = buildPlanRequest(older).body.input as unknown[];
      expect(unanchored.at(-1)).toEqual({ role: "user", content: turn.note });
    }
  });

  it("keeps changing notes and cues out of the reusable plan guidance", () => {
    const prefix = [
      { role: "developer", content: [{ type: "input_text", text: "Rules" }] },
      { role: "user", content: "Inspect this" },
    ];
    for (const note of ["First", "Second"]) {
      const messages: ModelContent[] = [...history, { role: "user", text: "Review " + note }];
      const body = buildPlanRequest({ ...base, messages, note }).body;
      expect(body.input).toEqual([...prefix, { role: "user", content: "Review " + note }, { role: "user", content: note }]);
    }
  });

  it("omits an empty plan developer message", () => {
    const body = buildPlanRequest({ ...base, system: "" }).body;
    expect(body).not.toHaveProperty("instructions");
    expect(body.input).toEqual([{ role: "user", content: "Inspect this" }]);
  });

  it("leaves older models and one-off calls unchanged", () => {
    for (const request of [{ ...base, model: "gpt-4.1" }, { model, system: "Rules", messages: history }]) {
      const body = buildPlanRequest(request).body;
      expect(body).not.toHaveProperty("prompt_cache_options");
      expect(body).toMatchObject({ instructions: "Rules", input: [{ role: "user", content: "Inspect this" }] });
    }
  });
});

describe("responses tool strictness", () => {
  it("gives every tool in one request the same strict setting", () => {
    const tools = [
      {
        name: "closed",
        description: "A closed tool.",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
      },
      {
        name: "open",
        description: "A tool with an optional property.",
        parameters: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false },
      },
    ];
    const sent = buildRequest("responses", { ...request([{ role: "user", text: "hi" }]), tools }).body.tools as { strict: boolean }[];
    expect(sent.map((tool) => tool.strict)).toEqual([false, false]);
    const catalog = buildRequest("responses", { ...request([{ role: "user", text: "hi" }]), tools: MODEL_TOOLS }).body.tools as { strict: boolean }[];
    expect(catalog.every((tool) => !tool.strict)).toBe(true);
  });

  it("keeps strict mode when every tool is closed with all properties required", () => {
    const tools = ["one", "two"].map((name) => ({
      name,
      description: "A closed tool.",
      parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false },
    }));
    const sent = buildRequest("responses", { ...request([{ role: "user", text: "hi" }]), tools }).body.tools as { strict: boolean }[];
    expect(sent.map((tool) => tool.strict)).toEqual([true, true]);
  });
});

describe("turn note", () => {
  it("is sent after the history as the last user message, and the system prompt stays the same", () => {
    const history: ModelContent[] = [
      { role: "user", text: "hi" },
      { role: "assistant", text: "", toolCalls: [{ id: "call-1", name: "shell", arguments: "{}" }] },
      { role: "tool", callId: "call-1", text: "ran" },
    ];
    for (const wire of WIRES) {
      const plain = buildRequest(wire, { ...request(history), system: "You are a bot." }).body;
      const noted = buildRequest(wire, { ...request(history), system: "You are a bot.", note: "Ongoing work: the plan." }).body;
      const list = (body: Readonly<Record<string, unknown>>): unknown[] => {
        const value = body["messages"] ?? body["input"];
        return Array.isArray(value) ? value : [];
      };
      expect(list(noted).slice(0, -1)).toEqual(list(plain));
      expect(list(noted).at(-1)).toEqual({ role: "user", content: "Ongoing work: the plan." });
      expect(noted["system"] ?? noted["instructions"]).toEqual(plain["system"] ?? plain["instructions"]);
    }
  });
});

describe("replayed images", () => {
  it("sends one image for the new turn and names the three older images", () => {
    for (const wire of WIRES) {
      const built = buildRequest(wire, request(historyWithNewImage()));
      expect(sentImages(built.body)).toEqual([NEW]);
      const json = JSON.stringify(built.body);
      expect(json).toContain(named("shot-1.png", "media/ab/shot-1"));
      expect(json).toContain(named("shot-2.png", "media/ab/shot-2"));
      expect(json).toContain(named("shot-3.png", "media/ab/shot-3"));
      expect(json).not.toContain(OLD_1);
      expect(json).not.toContain(OLD_2);
      expect(json).not.toContain(OLD_3);
    }
  });

  it("sends no image when a bot event starts the turn", () => {
    const messages: ModelContent[] = [
      ...olderUsers(),
      { role: "assistant", text: "saw them" },
      { role: "user", text: "Event: the calendar changed." },
    ];
    for (const wire of WIRES) {
      const built = buildRequest(wire, request(messages));
      expect(sentImages(built.body)).toEqual([]);
      const json = JSON.stringify(built.body);
      expect(json).toContain(named("shot-1.png", "media/ab/shot-1"));
      expect(json).not.toContain(OLD_1);
    }
  });

  it("keeps this turn's image when a tool call already happened", () => {
    const messages: ModelContent[] = [
      ...olderUsers(),
      { role: "assistant", text: "saw them" },
      user("the new shot", "shot-4.png", "media/ab/shot-4", NEW),
      { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] },
      { role: "tool", callId: "c1", text: "ok" },
    ];
    for (const wire of WIRES) expect(sentImages(buildRequest(wire, request(messages)).body)).toEqual([NEW]);
  });

  it("sends only the new image when the previous turn stopped on a tool call", () => {
    const messages: ModelContent[] = [
      user("one", "shot-1.png", "media/ab/shot-1", OLD_1),
      { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] },
      { role: "tool", callId: "c1", text: "ok" },
      user("four", "shot-4.png", "media/ab/shot-4", NEW),
    ];
    for (const wire of WIRES) {
      const built = buildRequest(wire, request(messages));
      expect(sentImages(built.body)).toEqual([NEW]);
      expect(JSON.stringify(built.body)).toContain(named("shot-1.png", "media/ab/shot-1"));
      expect(JSON.stringify(built.body)).not.toContain(OLD_1);
    }
  });

  it("sends a marked turn-start image even when an assistant reply follows it", () => {
    const marked: ModelContent = {
      role: "user",
      text: "look again",
      turnStart: true,
      images: [{ mediaType: "image/png", data: NEW, name: "shot-4.png", path: "media/ab/shot-4" }],
    };
    const messages: ModelContent[] = [
      user("one", "shot-1.png", "media/ab/shot-1", OLD_1),
      marked,
      { role: "assistant", text: "old reply" },
    ];
    for (const wire of WIRES) {
      const built = buildRequest(wire, request(messages));
      expect(sentImages(built.body)).toEqual([NEW]);
      expect(JSON.stringify(built.body)).toContain(named("shot-1.png", "media/ab/shot-1"));
      expect(JSON.stringify(built.body)).not.toContain(OLD_1);
    }
  });
});

function request(messages: readonly ModelContent[]): ModelRequest {
  return { model: "test-model", messages };
}

function named(name: string, path: string): string {
  return `Attached image ${name} (image/png) at ${path}`;
}

function user(text: string, name: string, path: string, data: string): ModelContent {
  return { role: "user", text, images: [{ mediaType: "image/png", data, name, path }] };
}

function olderUsers(): ModelContent[] {
  return [
    user("one", "shot-1.png", "media/ab/shot-1", OLD_1),
    user("two", "shot-2.png", "media/ab/shot-2", OLD_2),
    user("three", "shot-3.png", "media/ab/shot-3", OLD_3),
  ];
}

function historyWithNewImage(): ModelContent[] {
  return [...olderUsers(), { role: "assistant", text: "saw them" }, user("four", "shot-4.png", "media/ab/shot-4", NEW)];
}

function sentImages(value: unknown): string[] {
  if (typeof value === "string") return [];
  if (Array.isArray(value)) return value.flatMap(sentImages);
  if (value === null || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const found: string[] = [];
  const source = record.source;
  if (record.type === "image" && isRecord(source) && typeof source.data === "string") found.push(source.data);
  const imageUrl = record.image_url;
  if (record.type === "image_url" && isRecord(imageUrl) && typeof imageUrl.url === "string") found.push(bytesOf(imageUrl.url));
  if (record.type === "input_image" && typeof imageUrl === "string") found.push(bytesOf(imageUrl));
  for (const child of Object.values(record)) found.push(...sentImages(child));
  return found;
}

function bytesOf(url: string): string {
  const marker = "base64,";
  const at = url.indexOf(marker);
  return at === -1 ? url : url.slice(at + marker.length);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
