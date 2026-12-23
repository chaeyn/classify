import { describe, expect, it } from "vitest";
import { CLASSIFY_COMMANDS, METHOD_NAMES } from "@chaeyn/classify-protocol";
import { parseBotArgs } from "./bot.js";
import { parseArgs, USAGE } from "./run.js";

describe("classify later", () => {
  it("parses a follow-up, ls, and rm", () => {
    expect(parseArgs(["later", "--in", "20", "check", "the", "build"])).toEqual({
      command: "later",
      later: { action: "add", note: "check the build", inMinutes: 20 },
    });
    expect(parseArgs(["later", "--at", "2026-01-02T09:00:00Z", "--bot", "bot-1", "call back"])).toEqual({
      command: "later",
      later: { action: "add", note: "call back", at: "2026-01-02T09:00:00Z", bot: "bot-1" },
    });
    expect(parseArgs(["later", "ls"])).toEqual({ command: "later", later: { action: "ls" } });
    expect(parseArgs(["later", "ls", "--bot", "bot-1"])).toEqual({ command: "later", later: { action: "ls", bot: "bot-1" } });
    expect(parseArgs(["later", "rm", "wake-1"])).toEqual({ command: "later", later: { action: "rm", id: "wake-1" } });
  });

  it("refuses a follow-up without one time, a note, or a valid time", () => {
    expect(() => parseArgs(["later", "check"])).toThrow(/--in <minutes>/);
    expect(() => parseArgs(["later", "--in", "5", "--at", "2026-01-02T09:00:00Z", "x"])).toThrow(/--in <minutes>/);
    expect(() => parseArgs(["later", "--in", "5"])).toThrow(/note is missing/);
    expect(() => parseArgs(["later", "--in", "0", "x"])).toThrow(/1 to 43200/);
    expect(() => parseArgs(["later", "--in", "1.5", "x"])).toThrow(/whole minutes/);
    expect(() => parseArgs(["later", "--at", "tomorrow", "x"])).toThrow(/ISO time/);
    expect(() => parseArgs(["later", "--in", "5", "x".repeat(1001)])).toThrow(/1000/);
    expect(() => parseArgs(["later", "rm"])).toThrow(/classify later rm/);
  });

  it("is in the usage text and covers every wake method", () => {
    expect(USAGE).toContain("later --in <minutes> <note>");
    for (const method of METHOD_NAMES.filter((name) => name.startsWith("wake."))) {
      expect(CLASSIFY_COMMANDS.some((entry) => entry.method === method)).toBe(true);
    }
  });
});

describe("classify bot check-in and greeting flags", () => {
  it("sets and clears the check-in, and greets only on add", () => {
    expect(parseBotArgs(["set", "bot-1", "--check-in", "60"])).toEqual({
      action: "set",
      id: "bot-1",
      fields: { checkIn: 60 },
    });
    expect(parseBotArgs(["set", "bot-1", "--no-check-in"])).toEqual({ action: "set", id: "bot-1", fields: { checkIn: null } });
    expect(() => parseBotArgs(["set", "bot-1", "--check-in", "10"])).toThrow(/15 to 1440/);
    expect(() => parseBotArgs(["set", "bot-1", "--check-in", "60", "--no-check-in"])).toThrow(/cannot be combined/);
    expect(() => parseBotArgs(["set", "bot-1", "--greet"])).toThrow(/--greet/);
    expect(parseBotArgs(["add", "bot-1", "Bot", "--greet"])).toEqual({
      action: "add",
      id: "bot-1",
      name: "Bot",
      fields: { greet: true },
    });
    expect(parseBotArgs(["add", "bot-1", "Bot"])).toEqual({ action: "add", id: "bot-1", name: "Bot", fields: {} });
    expect(() => parseBotArgs(["add", "bot-1", "Bot", "--check-in", "60"])).toThrow(/--check-in/);
  });

  it("sets the approval window on set only, and resets it with default", () => {
    expect(parseBotArgs(["set", "bot-1", "--approval-minutes", "45"])).toEqual({
      action: "set",
      id: "bot-1",
      fields: { approvalMinutes: 45 },
    });
    expect(parseBotArgs(["set", "bot-1", "--approval-minutes=default"])).toEqual({
      action: "set",
      id: "bot-1",
      fields: { approvalMinutes: null },
    });
    expect(() => parseBotArgs(["set", "bot-1", "--approval-minutes", "0"])).toThrow(/1 to 60/);
    expect(() => parseBotArgs(["set", "bot-1", "--approval-minutes", "61"])).toThrow(/1 to 60/);
    expect(() => parseBotArgs(["add", "bot-1", "Bot", "--approval-minutes", "30"])).toThrow(/--approval-minutes/);
  });
});
