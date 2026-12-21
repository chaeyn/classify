import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { parseConversationArgs } from "./conversation.js";

describe("classify conversation search", () => {
  it("joins the words and reads the filters", () => {
    expect(
      parseConversationArgs(["search", "launch", "budget", "--bot", "bot-1", "--from=2026-11-01", "--limit", "5"]),
    ).toEqual({ action: "search", query: "launch budget", bot: "bot-1", from: "2026-11-01", limit: 5 });
  });

  it("needs words and refuses an unknown or repeated option", () => {
    expect(() => parseConversationArgs(["search"])).toThrow(UsageError);
    expect(() => parseConversationArgs(["search", "x", "--nope"])).toThrow(UsageError);
    expect(() => parseConversationArgs(["search", "x", "--bot", "a", "--bot", "b"])).toThrow(UsageError);
    expect(() => parseConversationArgs(["search", "x", "--limit", "many"])).toThrow(UsageError);
  });
});
