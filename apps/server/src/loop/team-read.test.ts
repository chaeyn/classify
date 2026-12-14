import { describe, expect, it } from "vitest";
import type { Message } from "@chaeyn/maru-protocol";
import type { StoredMessage } from "../conversations/messages.js";
import { toContents } from "./context.js";

function readRow(text: string, teamAuthor?: string, turn: string | null = null): StoredMessage {
  const message: Message = {
    id: "m-read",
    conversation: "seat-ada",
    seq: 1,
    turn,
    createdAt: "2026-12-14T00:00:00.000Z",
    replaced: false,
    kind: "user",
    text,
    attachments: [],
    team: { conversation: "team-1", post: "p1", role: "read" },
  };
  return { message, output: null, step: null, ...(teamAuthor === undefined ? {} : { teamAuthor }) };
}

function userTexts(rows: readonly StoredMessage[], runningTurn?: string): string[] {
  return toContents(rows, runningTurn).flatMap((content) => (content.role === "user" ? [content.text] : []));
}

describe("a passive team read row in context", () => {
  it("is one line with the author and a whitespace-collapsed gist", () => {
    expect(userTexts([readRow("  Hello\n\nworld\tthis is the post.  ", "Test Person")])).toEqual([
      "[team] Test Person: Hello world this is the post.",
    ]);
  });

  it("falls back to person when no name is stored", () => {
    expect(userTexts([readRow("good morning", undefined)])).toEqual(["[team] person: good morning"]);
  });

  it("drops a leading quoted block and keeps the post after it", () => {
    const text = "> Ada wrote:\n> the old plan\n\nPlease use the new plan instead.";
    expect(userTexts([readRow(text)])).toEqual(["[team] person: Please use the new plan instead."]);
  });

  it("cuts the gist at about 120 characters", () => {
    expect(userTexts([readRow("x".repeat(200))])).toEqual([`[team] person: ${"x".repeat(120)}…`]);
  });

  it("says so when the post has no text", () => {
    expect(userTexts([readRow("  \n ")])).toEqual(["[team] person: (no text)"]);
  });

  it("keeps the full text on the read row of the turn it starts", () => {
    const text = "first line\nsecond line";
    expect(userTexts([readRow(text, "Test Person", "turn-1")], "turn-1")).toEqual([text]);
  });
});