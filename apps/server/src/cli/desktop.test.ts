import { describe, expect, it } from "vitest";
import { parseDesktopArgs } from "./desktop.js";

describe("classify desktop", () => {
  it("parses lifecycle commands and keeps tool text in --arg", () => {
    expect(parseDesktopArgs(["ls"])).toEqual({ action: "ls" });
    expect(parseDesktopArgs(["start", "bot-1", "--network", "restricted", "--idle", "15"])).toEqual({
      action: "start",
      bot: "bot-1",
      network: "restricted",
      idleMinutes: 15,
    });
    expect(parseDesktopArgs(["start", "bot-1", "--device", "mac"])).toEqual({
      action: "start",
      bot: "bot-1",
      device: "mac",
    });
    expect(parseDesktopArgs(["task", "bot-1", "--url", "https://example.com/settings", "open settings"])).toEqual({
      action: "tool",
      bot: "bot-1",
      name: "task",
      arguments: { url: "https://example.com/settings", task: "open settings" },
    });
    expect(parseDesktopArgs(["tool", "bot-1", "type", "--arg", "text=한글"])).toEqual({
      action: "tool",
      bot: "bot-1",
      name: "type",
      arguments: { text: "한글" },
    });
    expect(parseDesktopArgs(["mcp"])).toEqual({ action: "mcp" });
  });
});
