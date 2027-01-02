import { describe, expect, it } from "vitest";
import { reduceWire, type ModelEvent, type Wire } from "./reduce.js";

function reports(wire: Wire, payloads: readonly unknown[]): ModelEvent[] {
  const frames = payloads.map((payload) => ({ event: undefined, data: typeof payload === "string" ? payload : JSON.stringify(payload) }));
  return reduceWire(wire, frames).events.filter((event) => event.type === "usage");
}

const messageStart = (usage: Record<string, number | null>) => ({ type: "message_start", message: { usage } });
const messageDelta = (usage: Record<string, number | null>) => ({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage });
const MESSAGE_STOP = { type: "message_stop" };

const chatChunk = (usage?: Record<string, unknown>) => ({
  choices: usage === undefined ? [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] : [],
  ...(usage === undefined ? {} : { usage }),
});

describe("a provider's usage report", () => {
  it("counts every input token on the Anthropic wire, cached ones included", () => {
    const events = reports("messages", [
      messageStart({ input_tokens: 20, cache_read_input_tokens: 9000, cache_creation_input_tokens: 300, output_tokens: 1 }),
      messageDelta({ output_tokens: 42 }),
      MESSAGE_STOP,
    ]);
    expect(events).toEqual([{ type: "usage", input: 9320, output: 42, cacheRead: 9000, cacheWrite: 300 }]);
  });

  it("takes the cumulative counts of the last message_delta", () => {
    const events = reports("messages", [
      messageStart({ input_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1 }),
      messageDelta({ input_tokens: 20, cache_read_input_tokens: 9000, cache_creation_input_tokens: 300, output_tokens: 42 }),
      MESSAGE_STOP,
    ]);
    expect(events).toEqual([{ type: "usage", input: 9320, output: 42, cacheRead: 9000, cacheWrite: 300 }]);
  });

  it("reports no cache counts when an Anthropic-style provider sends none", () => {
    const events = reports("messages", [messageStart({ input_tokens: 50, output_tokens: 1 }), messageDelta({ output_tokens: 7 }), MESSAGE_STOP]);
    expect(events).toEqual([{ type: "usage", input: 50, output: 7, cacheRead: null, cacheWrite: null }]);
  });

  it("tells a reported zero from a missing count", () => {
    const events = reports("messages", [
      messageStart({ input_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: null, output_tokens: 1 }),
      MESSAGE_STOP,
    ]);
    expect(events).toEqual([{ type: "usage", input: 50, output: 1, cacheRead: 0, cacheWrite: null }]);
  });

  it("takes prompt_tokens of chat completions as the whole input, with the cached tokens inside it", () => {
    const events = reports("chat-completions", [
      chatChunk(),
      chatChunk({ prompt_tokens: 9500, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 9000 } }),
      "[DONE]",
    ]);
    expect(events).toEqual([{ type: "usage", input: 9500, output: 12, cacheRead: 9000, cacheWrite: null }]);
  });

  it("reports no cache read when chat completions sends no details", () => {
    const events = reports("chat-completions", [chatChunk(), chatChunk({ prompt_tokens: 800, completion_tokens: 5 }), "[DONE]"]);
    expect(events).toEqual([{ type: "usage", input: 800, output: 5, cacheRead: null, cacheWrite: null }]);
  });

  it("reports once with the last counts when a chat provider repeats usage in every chunk", () => {
    const events = reports("chat-completions", [
      chatChunk({ prompt_tokens: 800, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 600 } }),
      chatChunk({ prompt_tokens: 800, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 600 } }),
      "[DONE]",
    ]);
    expect(events).toEqual([{ type: "usage", input: 800, output: 9, cacheRead: 600, cacheWrite: null }]);
  });

  it("takes input_tokens of the Responses wire as the whole input, with the cached tokens inside it", () => {
    const events = reports("responses", [
      {
        type: "response.completed",
        response: { status: "completed", usage: { input_tokens: 8000, input_tokens_details: { cached_tokens: 6000 }, output_tokens: 30 } },
      },
    ]);
    expect(events).toEqual([{ type: "usage", input: 8000, output: 30, cacheRead: 6000, cacheWrite: null }]);
  });

  it.each([0, 1500])("records %i Responses write tokens without adding them to total input", (writes) => {
    const usage = { input_tokens: 8000, input_tokens_details: { cached_tokens: 6000, cache_write_tokens: writes }, output_tokens: 30 };
    expect(reports("responses", [{ type: "response.completed", response: { status: "completed", usage } }])).toEqual([
      { type: "usage", input: 8000, output: 30, cacheRead: 6000, cacheWrite: writes },
    ]);
  });

  it("keeps reasoning tokens inside output tokens on the Responses wire", () => {
    const events = reports("responses", [
      {
        type: "response.completed",
        response: {
          status: "completed",
          usage: {
            input_tokens: 8000,
            input_tokens_details: { cached_tokens: 6000 },
            output_tokens: 120,
            output_tokens_details: { reasoning_tokens: 70 },
          },
        },
      },
    ]);
    expect(events).toEqual([{ type: "usage", input: 8000, output: 120, cacheRead: 6000, cacheWrite: null }]);
  });

  it("keeps reasoning tokens inside completion tokens on chat completions", () => {
    const events = reports("chat-completions", [
      chatChunk(),
      chatChunk({
        prompt_tokens: 500,
        completion_tokens: 30,
        prompt_tokens_details: { cached_tokens: 400 },
        completion_tokens_details: { reasoning_tokens: 10 },
      }),
      "[DONE]",
    ]);
    expect(events).toEqual([{ type: "usage", input: 500, output: 30, cacheRead: 400, cacheWrite: null }]);
  });

  it("reports nothing when the provider sends no usage", () => {
    expect(reports("chat-completions", [chatChunk(), "[DONE]"])).toEqual([]);
  });
});
