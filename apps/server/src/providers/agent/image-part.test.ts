import { describe, expect, it } from "vitest";
import { IMAGE_LIMIT_BYTES, sizeText } from "../../tools/image-file.js";
import { fileLines, imageBlocks } from "./image-part.js";
import { promptBlocks } from "./prompt.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const STORED = "media/ab/shot";

describe("prompt images and files", () => {
  it("sends an image block after the user text when the adapter accepts images", () => {
    const blocks = promptBlocks(
      {
        model: "claude-sonnet",
        system: "be brief",
        messages: [
          {
            role: "user",
            text: "what is this",
            images: [{ mediaType: "image/png", data: PNG, name: "shot.png", path: STORED }],
            files: [{ name: "page.txt", type: "text/plain", size: 4, path: "media/ab/page" }],
          },
        ],
      },
      true,
    );
    expect(blocks).toEqual([
      { type: "text", text: "be brief" },
      { type: "text", text: "what is this" },
      { type: "image", mimeType: "image/png", data: PNG },
      { type: "text", text: "Attached file page.txt (text/plain, 4 bytes) at media/ab/page" },
    ]);
  });

  it("names an image the adapter cannot take, and still names other files", () => {
    const blocks = imageBlocks([{ mediaType: "image/png", data: PNG, name: "shot.png", path: STORED }], false);
    expect(blocks).toEqual([
      {
        type: "text",
        text: `Attached image shot.png (image/png) at ${STORED}. This engine cannot take images in a prompt, so open it with your tools.`,
      },
    ]);
    expect(fileLines([{ name: "page.txt", type: "text/plain", size: 2048, path: "media/ab/page" }])).toEqual([
      { type: "text", text: "Attached file page.txt (text/plain, 2 KB) at media/ab/page" },
    ]);
  });

  it("refuses an image over the limit with a line instead of failing", () => {
    const data = "A".repeat(Math.ceil(((IMAGE_LIMIT_BYTES + 1) * 4) / 3));
    const blocks = imageBlocks([{ mediaType: "image/png", data, name: "shot.png", path: STORED }], true);
    expect(blocks).toEqual([
      {
        type: "text",
        text: `Attached image shot.png (image/png) at ${STORED} is ${sizeText(IMAGE_LIMIT_BYTES + 1)}, over the ${sizeText(IMAGE_LIMIT_BYTES)} prompt limit, so it was not sent as a picture.`,
      },
    ]);
  });

  it("does not attach images or files to an assistant message", () => {
    const blocks = promptBlocks(
      {
        model: "claude-sonnet",
        messages: [{ role: "assistant", text: "done", toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] }],
      },
      true,
    );
    expect(blocks).toEqual([{ type: "text", text: "done\nread {}" }]);
  });

  it("sends one image block for the new turn and names the three older images", () => {
    const blocks = promptBlocks({ model: "claude-sonnet", messages: historyWithNewImage() }, true);
    expect(blocks.filter((block) => block.type === "image")).toEqual([{ type: "image", mimeType: "image/png", data: NEW }]);
    expect(blocks).toContainEqual({ type: "text", text: named("shot-1.png", "media/ab/shot-1") });
    expect(blocks).toContainEqual({ type: "text", text: named("shot-2.png", "media/ab/shot-2") });
    expect(blocks).toContainEqual({ type: "text", text: named("shot-3.png", "media/ab/shot-3") });
    expect(JSON.stringify(blocks)).not.toContain(OLD_1);
    expect(JSON.stringify(blocks)).not.toContain(OLD_2);
    expect(JSON.stringify(blocks)).not.toContain(OLD_3);
    const fileAt = blocks.findIndex((block) => block.type === "text" && block.text.includes("page.txt"));
    const secondName = blocks.findIndex((block) => block.type === "text" && block.text.includes("shot-2.png"));
    expect(fileAt).toBeGreaterThan(secondName);
  });

  it("sends a marked turn-start image even when an assistant reply follows it", () => {
    const blocks = promptBlocks(
      {
        model: "claude-sonnet",
        messages: [
          ...olderUsers(),
          { role: "assistant", text: "saw them" },
          { ...user("look again", "shot-4.png", "media/ab/shot-4", NEW), turnStart: true },
          { role: "assistant", text: "old reply" },
        ],
      },
      true,
    );
    expect(blocks.filter((block) => block.type === "image")).toEqual([{ type: "image", mimeType: "image/png", data: NEW }]);
    expect(JSON.stringify(blocks)).not.toContain(OLD_1);
  });

  it("sends no image block when a bot event starts the turn", () => {
    const blocks = promptBlocks(
      {
        model: "claude-sonnet",
        messages: [...olderUsers(), { role: "assistant", text: "saw them" }, { role: "user", text: "Event: the calendar changed." }],
      },
      true,
    );
    expect(blocks.some((block) => block.type === "image")).toBe(false);
    expect(blocks).toContainEqual({ type: "text", text: named("shot-1.png", "media/ab/shot-1") });
    expect(blocks).toContainEqual({ type: "text", text: named("shot-2.png", "media/ab/shot-2") });
    expect(blocks).toContainEqual({ type: "text", text: named("shot-3.png", "media/ab/shot-3") });
    expect(JSON.stringify(blocks)).not.toContain(OLD_1);
  });

  it("keeps this turn's image when a tool call already happened", () => {
    const blocks = promptBlocks(
      {
        model: "claude-sonnet",
        messages: [
          ...olderUsers(),
          { role: "assistant", text: "saw them" },
          user("the new shot", "shot-4.png", "media/ab/shot-4", NEW),
          { role: "assistant", text: "checking", toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] },
          { role: "tool", callId: "c1", text: "ok" },
        ],
      },
      true,
    );
    expect(blocks.filter((block) => block.type === "image")).toEqual([{ type: "image", mimeType: "image/png", data: NEW }]);
    expect(JSON.stringify(blocks)).not.toContain(OLD_1);
  });

  it("sends only the new image when the previous turn stopped on a tool call", () => {
    const blocks = promptBlocks(
      {
        model: "claude-sonnet",
        messages: [
          user("one", "shot-1.png", "media/ab/shot-1", OLD_1),
          { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] },
          { role: "tool", callId: "c1", text: "ok" },
          user("four", "shot-4.png", "media/ab/shot-4", NEW),
        ],
      },
      true,
    );
    expect(blocks.filter((block) => block.type === "image")).toEqual([{ type: "image", mimeType: "image/png", data: NEW }]);
    expect(blocks).toContainEqual({ type: "text", text: named("shot-1.png", "media/ab/shot-1") });
    expect(JSON.stringify(blocks)).not.toContain(OLD_1);
  });

  it("keeps this turn's image when a text cue follows the tool call", () => {
    const blocks = promptBlocks(
      {
        model: "claude-sonnet",
        messages: [
          user("one", "shot-1.png", "media/ab/shot-1", OLD_1),
          { role: "assistant", text: "saw them" },
          user("four", "shot-4.png", "media/ab/shot-4", NEW),
          { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] },
          { role: "tool", callId: "c1", text: "ok" },
          { role: "user", text: "The user mentioned other bots." },
        ],
      },
      true,
    );
    expect(blocks.filter((block) => block.type === "image")).toEqual([{ type: "image", mimeType: "image/png", data: NEW }]);
    expect(JSON.stringify(blocks)).not.toContain(OLD_1);
  });
});

const OLD_1 = "old-image-1";
const OLD_2 = "old-image-2";
const OLD_3 = "old-image-3";
const NEW = "new-image-4";

function named(name: string, path: string): string {
  return `Attached image ${name} (image/png) at ${path}`;
}

function user(text: string, name: string, path: string, data: string) {
  return {
    role: "user" as const,
    text,
    images: [{ mediaType: "image/png", data, name, path }],
  };
}

function olderUsers() {
  return [
    user("one", "shot-1.png", "media/ab/shot-1", OLD_1),
    {
      ...user("two", "shot-2.png", "media/ab/shot-2", OLD_2),
      files: [{ name: "page.txt", type: "text/plain", size: 4, path: "media/ab/page" }],
    },
    user("three", "shot-3.png", "media/ab/shot-3", OLD_3),
  ];
}

function historyWithNewImage() {
  return [
    ...olderUsers(),
    { role: "assistant" as const, text: "saw them" },
    user("four", "shot-4.png", "media/ab/shot-4", NEW),
  ];
}
