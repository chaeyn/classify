import { describe, expect, it } from "vitest";
import { handoffCue, readMentioned, skippedText } from "./handoff-fields.js";

describe("handoff fields", () => {
  it("asks the bot to decide for each mentioned bot", () => {
    const cue = handoffCue([
      { id: "scout", name: "Scout" },
      { id: "ada", name: "Ada" },
    ]);
    expect(cue).toContain("The user mentioned Scout (scout), Ada (ada). Nothing has been sent to them.");
    expect(cue).toContain("decide whether this message is work for that bot");
    expect(cue).toContain("classify bot message --handoff <bot> <brief>");
    expect(cue).toContain("only a reference");
    expect(cue).toContain("classify bot message --no-handoff <bot> <reason>");
    expect(cue).toContain("is ordinary text");
  });

  it("reads a stored mention list and drops bad entries", () => {
    expect(readMentioned([{ id: "scout", name: "Scout" }, { id: "" }, "ada", { id: "ada" }])).toEqual([
      { id: "scout", name: "Scout" },
      { id: "ada", name: "ada" },
    ]);
    expect(readMentioned(undefined)).toEqual([]);
  });

  it("writes the not-handed-off note on one clipped line", () => {
    expect(skippedText("Scout", null)).toBe("Not handed off to Scout");
    expect(skippedText("Scout", "  ")).toBe("Not handed off to Scout");
    expect(skippedText("Scout", "only a\nreference")).toBe("Not handed off to Scout: only a reference");
    const long = skippedText("Scout", "x".repeat(400));
    expect(long.length).toBe("Not handed off to Scout: ".length + 300);
    expect(long.endsWith("…")).toBe(true);
  });
});
