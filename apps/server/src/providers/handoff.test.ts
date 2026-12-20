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

  it("trims older history from the front under the Antigravity prompt byte budget", () => {
    const budget = 180_000;
    const messages: ModelContent[] = [
      assistant("", "stale-call"),
      tool("stale-call", "stale"),
      ...Array.from({ length: 10 }, (_, index) => [
        user(`history-${String(index)} ${"h".repeat(20_000)}`),
        assistant(`reply-${String(index)} ${"r".repeat(20_000)}`),
      ]).flat(),
      user("latest request", true),
    ];
    const blocks = promptBlocks(
      { model: "gemini-4-hydrogen", system: "SYSTEM", messages },
      false,
      0,
      budget,
    );
    const texts = blocks.map((block) => (block.type === "text" ? block.text : ""));
    const bytes = blocks.reduce(
      (total, block) => total + (block.type === "text" ? Buffer.byteLength(block.text, "utf8") : 0),
      0,
    );
    expect(bytes).toBeLessThanOrEqual(budget);
    expect(texts[0]).toBe("SYSTEM");
    const noteAt = texts.findIndex((text) => text.includes("Earlier conversation history omitted"));
    const markerAt = texts.indexOf(NEW_MESSAGE_MARKER);
    expect(noteAt).toBeGreaterThan(0);
    expect(markerAt).toBeGreaterThan(noteAt);
    expect(texts.at(-1)).toBe("latest request");
    expect(texts.some((text) => text.includes("history-0 "))).toBe(false);
    expect(texts.some((text) => text.includes("history-9 "))).toBe(true);
    for (const block of blocks) {
      if (block.type === "text") expect(Buffer.byteLength(block.text, "utf8")).toBeLessThanOrEqual(budget);
    }
  });

  it("keeps the whole latest turn with images and files when trimming history", () => {
    const budget = 180_000;
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const messages: ModelContent[] = [
      ...Array.from({ length: 10 }, (_, index) => [
        user(`history-${String(index)} ${"h".repeat(20_000)}`),
        assistant(`reply-${String(index)} ${"r".repeat(20_000)}`),
      ]).flat(),
      {
        role: "user",
        text: "latest with attachments",
        turnStart: true,
        images: [{ mediaType: "image/png", data: png, name: "shot.png", path: "media/ab/shot" }],
        files: [{ name: "page.txt", type: "text/plain", size: 4, path: "media/ab/page" }],
      },
    ];
    const blocks = promptBlocks(
      { model: "gemini-4-hydrogen", system: "SYSTEM", messages },
      true,
      0,
      budget,
    );
    const bytes = blocks.reduce(
      (total, block) => total + (block.type === "text" ? Buffer.byteLength(block.text, "utf8") : 0),
      0,
    );
    expect(bytes).toBeLessThanOrEqual(budget);
    const textAt = blocks.findIndex((block) => block.type === "text" && block.text === "latest with attachments");
    expect(textAt).toBeGreaterThan(0);
    expect(blocks[textAt + 1]).toEqual({ type: "image", mimeType: "image/png", data: png });
    expect(blocks).toContainEqual({ type: "text", text: "Attached file page.txt (text/plain, 4 bytes) at media/ab/page" });
    expect(blocks.some((block) => block.type === "text" && block.text === NEW_MESSAGE_MARKER)).toBe(true);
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
