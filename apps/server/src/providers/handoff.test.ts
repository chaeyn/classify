import { describe, expect, it } from "vitest";
import { cleanHandoff, NEW_MESSAGE_MARKER } from "./handoff.js";
import { promptBlocks } from "./agent/prompt.js";
import type { ModelContent } from "./types.js";

const user = (text: string, turnStart = false): ModelContent => (turnStart ? { role: "user", text, turnStart: true } : { role: "user", text });
const assistant = (text: string, ...callId: string[]): ModelContent => ({
  role: "assistant",
  text,
  ...(callId.length === 0 ? {} : { toolCalls: callId.map((id) => ({ id, name: "shell", arguments: "{}" })) }),
});
const tool = (callId: string, text: string): ModelContent => ({ role: "tool", callId, text });

describe("handoff history", () => {
  it("leaves a clean history unchanged", () => {
    const messages: ModelContent[] = [user("earlier"), assistant("noted"), user("now", true)];
    expect(cleanHandoff(messages)).toBe(messages);
  });

  it("drops leading tool turns and notes what was dropped", () => {
    const messages: ModelContent[] = [
      assistant("", "call-1"),
      tool("call-1", "mail"),
      assistant("", "call-2"),
      tool("call-2", "calendar"),
      user("What next?", true),
    ];
    const cleaned = cleanHandoff(messages);
    expect(cleaned).toHaveLength(2);
    expect(cleaned[0]?.role).toBe("user");
    expect(cleaned[0]?.text).toContain("Earlier conversation history omitted");
    expect(cleaned[0]?.text).toContain("4 earlier messages");
    expect(cleaned[0]?.text).toContain("2 tool calls");
    expect(cleaned[0]?.text).toContain("shell");
    expect(cleaned[0]?.text).toContain("2 tool results");
    expect(cleaned[1]).toEqual(user("What next?", true));
  });

  it("drops an orphan tool result but keeps the complete history before the request", () => {
    const messages: ModelContent[] = [
      user("earlier"),
      tool("missing-call", "stale"),
      assistant("noted"),
      user("now", true),
    ];
    const cleaned = cleanHandoff(messages);
    expect(cleaned.map((message) => message.role)).toEqual(["user", "user", "assistant", "user"]);
    expect(cleaned[0]?.text).toContain("1 earlier message");
    expect(cleaned[0]?.text).toContain("1 tool result");
    expect(cleaned[1]).toEqual(user("earlier"));
    expect(cleaned[3]).toEqual(user("now", true));
  });

  it("finds the newest user message after a plain reply followed by tool-only turns", () => {
    const messages: ModelContent[] = [
      assistant("", "call-1"),
      tool("call-1", "stale"),
      assistant("warning"),
      assistant("", "call-2"),
      tool("call-2", "stale again"),
      user("now"),
    ];
    const cleaned = cleanHandoff(messages);
    expect(cleaned.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(cleaned[0]?.text).toContain("4 earlier messages");
    expect(cleaned[1]).toEqual(assistant("warning"));
    expect(cleaned[2]).toEqual(user("now"));
  });

  it("marks the newest user message in a fresh agent prompt and keeps resumed prompts to the new turn", () => {
    const request = {
      model: "gemini-4-hydrogen",
      system: "SYSTEM",
      messages: [
        assistant("", "call-1"),
        tool("call-1", "stale"),
        user("earlier"),
        assistant("noted"),
        user("now", true),
      ],
    };
    const blocks = promptBlocks(request, false, 0);
    expect(blocks.map((block) => (block.type === "text" ? block.text : ""))).toEqual([
      "SYSTEM",
      expect.stringContaining("Earlier conversation history omitted"),
      "earlier",
      "noted",
      NEW_MESSAGE_MARKER,
      "now",
    ]);
    expect(promptBlocks(request, false, 4).map((block) => (block.type === "text" ? block.text : ""))).toEqual(["now"]);
  });
});
