import { afterEach, describe, expect, it } from "vitest";
import { editMessage } from "../conversations/edit.js";
import { listStoredMessages } from "../conversations/messages.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { toContents } from "../loop/context.js";
import { searchHistory } from "../tools/history.js";
import { attachRecall } from "./attach.js";
import { insertMemoryRecord } from "./records.js";
import { RECALL_NOTE_HEADER } from "./selector.js";
import { ask, BOT, openWorld, say, writeFacts, writeTeamRules, type World } from "./world.test-util.js";

const worlds: World[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) world.db.close();
  removeTempDirs();
});

async function world(): Promise<World> {
  const made = await openWorld();
  worlds.push(made);
  return made;
}

describe("attachRecall", () => {
  function seedOrchid(made: World): string {
    return insertMemoryRecord(made.db, {
      id: "mem_0000000000000001",
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "decision",
      summary: "We moved the Orchid launch date to March 3.",
      tags: ["orchid", "launch"],
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
    }).id;
  }

  it("stores the structured note once on the person's row and replays it unchanged", async () => {
    const made = await world();
    const id = seedOrchid(made);
    const asked = ask(made, made.seat, "What is the Orchid launch date?");
    const turn = { id: asked.turnId, conversationId: made.seat, botId: BOT };
    attachRecall(made.db, made.dataDir, turn);
    const expected = `What is the Orchid launch date?\n\n${RECALL_NOTE_HEADER}\n- [${id}] (bot, decision, 2026-11-20) We moved the Orchid launch date to March 3.`;
    expect(toContents(listStoredMessages(made.db, made.seat)).at(-1)?.text).toBe(expected);
    insertMemoryRecord(made.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "decision",
      summary: "The Orchid launch date is April 9.",
      tags: ["orchid", "launch"],
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
    });
    attachRecall(made.db, made.dataDir, turn);
    expect(toContents(listStoredMessages(made.db, made.seat)).at(-1)?.text).toBe(expected);
    expect(made.db.prepare("SELECT count(*) AS n FROM memory_prefetch_receipts WHERE turn_id = ?").get(turn.id)?.["n"]).toBe(1);
  });

  it("drops the note when the person edits the message", async () => {
    const made = await world();
    seedOrchid(made);
    const asked = ask(made, made.seat, "What is the Orchid launch date?");
    attachRecall(made.db, made.dataDir, { id: asked.turnId, conversationId: made.seat, botId: BOT });
    editMessage(made.db, { conversationId: made.seat, messageId: asked.messageId, text: "Write a haiku about rain.", now: "2026-12-01T10:05:00.000Z" });
    expect(toContents(listStoredMessages(made.db, made.seat)).at(-1)?.text).toBe("Write a haiku about rain.");
  });

  it("stores an empty note when nothing matches and leaves the text alone", async () => {
    const made = await world();
    const asked = ask(made, made.seat, "Write a haiku about rain.");
    attachRecall(made.db, made.dataDir, { id: asked.turnId, conversationId: made.seat, botId: BOT });
    expect(made.db.prepare("SELECT json_extract(data, '$.recall') AS recall FROM messages WHERE id = ?").get(asked.messageId)).toEqual({ recall: "" });
    expect(toContents(listStoredMessages(made.db, made.seat)).at(-1)?.text).toBe("Write a haiku about rain.");
  });

  it("does not throw when the turn has no row or the data folder is missing", async () => {
    const made = await world();
    expect(() => {
      attachRecall(made.db, undefined, { id: "no-turn", conversationId: made.seat, botId: BOT });
    }).not.toThrow();
  });
});

describe("history across the bot's chats and memory", () => {
  it("finds words that are apart, labels other chats and memory, and never another bot's chat", async () => {
    const made = await world();
    say(made, made.seat, "person", "The date of the Orchid launch is March 3.", "2026-11-20");
    say(made, made.main, "person", "Remind me about the launch checklist.", "2026-11-22");
    say(made, made.otherMain, "person", "The Orchid launch date secret plan.", "2026-11-23", { author: "other" });
    writeFacts(made, "- The launch date for Lily is May 5 (as of 2026-10-01) (superseded 2026-11-01)\n- Lily launch date is June 6 (as of 2026-11-01)\n");
    const found = searchHistory(made.db, made.main, "Orchid launch date", 10, made.dataDir).text;
    expect(found).toContain("[team Alpha 2026-11-20] The date of the Orchid launch is March 3.");
    expect(found).toMatch(/^\d+ user Remind me about the launch checklist\.$/m);
    expect(found).toContain("[memory] Lily launch date is June 6");
    expect(found).toContain("[superseded] The launch date for Lily is May 5");
    expect(found).not.toContain("secret plan");
  });

  it("finds active team rules for a member and never for a bot outside the team", async () => {
    const made = await world();
    writeTeamRules(
      made,
      "- Workers commit once per step. (as of 2026-11-20)\n- Workers commit twice per step. (as of 2026-01-01) (superseded 2026-02-01)\n",
    );
    const found = searchHistory(made.db, made.main, "Workers commit per step", 10, made.dataDir).text;
    expect(found).toContain("[team Alpha rule, as of 2026-11-20] Workers commit once per step.");
    expect(found).not.toContain("Workers commit twice");
    expect(searchHistory(made.db, made.otherMain, "Workers commit per step", 10, made.dataDir).text).toBe("No matches.");
  });

  it("finds Korean text with a particle on the word", async () => {
    const made = await world();
    say(made, made.main, "person", "\uc2e0\uc81c\ud488 \ucd9c\uc2dc\uc77c\uc740 4\uc6d4 17\uc77c\ub85c \uc633\uacbc\uc5b4.");
    expect(searchHistory(made.db, made.seat, "\uc2e0\uc81c\ud488 \ucd9c\uc2dc\uc77c", 5, made.dataDir).text).toContain("4\uc6d4 17\uc77c");
  });
});
