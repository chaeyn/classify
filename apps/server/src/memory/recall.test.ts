import { afterEach, describe, expect, it } from "vitest";
import { editMessage } from "../conversations/edit.js";
import { listStoredMessages } from "../conversations/messages.js";
import { createTeam } from "../conversations/teams.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { toContents } from "../loop/context.js";
import { searchHistory } from "../tools/history.js";
import { attachRecall } from "./attach.js";
import { RECALL_CHARS, RECALL_HEADER, recallNote } from "./recall.js";
import { ask, BOT, openWorld, say, WORLD_NOW, writeFacts, writeTeamRules, type World } from "./world.test-util.js";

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

function scope(made: World, conversationId: string, botId = BOT) {
  return { db: made.db, dataDir: made.dataDir, botId, conversationId };
}

describe("recall note", () => {
  it("reminds a seat of what the person said in the 1:1 chat, and the reverse", async () => {
    const made = await world();
    say(made, made.main, "person", "We moved the Orchid launch date to March 3.", "2026-11-20");
    say(made, made.seat, "person", "The offsite travel budget is capped at 4200 dollars.", "2026-11-21");
    expect(recallNote(scope(made, made.seat), "What is the Orchid launch date?", "")).toBe(
      `${RECALL_HEADER}\n- (1:1 chat, 2026-11-20) Person: We moved the Orchid launch date to March 3.`,
    );
    expect(recallNote(scope(made, made.main), "What is the offsite travel budget?", "")).toBe(
      `${RECALL_HEADER}\n- (team Alpha, 2026-11-21) Person: The offsite travel budget is capped at 4200 dollars.`,
    );
  });

  it("writes nothing for a weak match, another bot's chat, a hidden row, or this chat's live rows", async () => {
    const made = await world();
    say(made, made.main, "person", "We moved the Orchid launch date to March 3.");
    say(made, made.otherMain, "person", "The harbor festival ticket price is 30 dollars.", "2026-11-30", { author: "other" });
    say(made, made.main, "person", "The lighthouse tour password hint is seagull.", "2026-11-30", { data: { route: { hidden: true } } });
    say(made, made.seat, "person", "The quarterly report template uses blue headers.");
    expect(recallNote(scope(made, made.seat), "Please draft the launch email for customers.", "")).toBe("");
    expect(recallNote(scope(made, made.seat), "What is the harbor festival ticket price?", "")).toBe("");
    expect(recallNote(scope(made, made.seat), "What is the lighthouse tour hint?", "")).toBe("");
    expect(recallNote(scope(made, made.seat), "Which headers does the quarterly report template use?", "")).toBe("");
  });

  it("recalls folded rows of this chat and items that did not fit in the Facts section", async () => {
    const made = await world();
    const first = say(made, made.main, "person", "The newsletter goes out on Thursdays.", "2026-09-02");
    const row = made.db.prepare("SELECT seq FROM messages WHERE id = ?").get(first);
    made.db.prepare("UPDATE conversations SET context_summary = 'x', summarized_through_seq = ? WHERE id = ?").run(row?.["seq"] as number, made.main);
    writeFacts(made, "- The door code rotates every 45 days (as of 2025-12-01)\n- The kettle is new (as of 2026-01-01)\n");
    expect(recallNote(scope(made, made.main), "Which day does the newsletter go out?", "")).toContain(
      "(earlier in this chat, 2026-09-02) Person: The newsletter goes out on Thursdays.",
    );
    expect(recallNote(scope(made, made.main), "How often does the door code rotate?", "- The kettle is new (as of 2026-01-01)")).toContain(
      "(memory, as of 2025-12-01) The door code rotates every 45 days",
    );
    expect(recallNote(scope(made, made.main), "How often does the door code rotate?", "- The door code rotates every 45 days (as of 2025-12-01)")).toBe("");
  });

  it("recalls a team rule in a member's 1:1 chat with the team label and not in its seat", async () => {
    const made = await world();
    writeTeamRules(made, "- Workers commit once per step. (as of 2026-11-20)\n");
    expect(recallNote(scope(made, made.main), "What is the workers commit step rule?", "")).toBe(
      `${RECALL_HEADER}\n- (team Alpha rule, as of 2026-11-20) Workers commit once per step.`,
    );
    expect(recallNote(scope(made, made.seat), "What is the workers commit step rule?", "")).toBe("");
  });

  it("recalls team rules only for teams the bot is in now", async () => {
    const made = await world();
    writeTeamRules(made, "- Workers commit once per step. (as of 2026-11-20)\n");
    createTeam(made.db, { id: "team-2", title: "Beta", coordinator: "lead", members: ["lead", "other"] }, WORLD_NOW);
    writeTeamRules(made, "- Reports stay under five lines. (as of 2026-11-25)\n", "team-2");
    expect(recallNote(scope(made, made.otherMain, "other"), "What is the workers commit step rule?", "")).toBe("");
    expect(recallNote(scope(made, made.main), "What is the reports stay rule?", "")).toBe("");
    expect(recallNote(scope(made, made.otherMain, "other"), "What is the reports stay rule?", "")).toBe(
      `${RECALL_HEADER}\n- (team Beta rule, as of 2026-11-25) Reports stay under five lines.`,
    );
    made.db.prepare("DELETE FROM team_members WHERE conversation_id = 'team-1' AND bot_id = ?").run(BOT);
    expect(recallNote(scope(made, made.main), "What is the workers commit step rule?", "")).toBe("");
  });

  it("stays within three lines and the character cap and redacts a secret", async () => {
    const made = await world();
    for (let index = 0; index < 6; index += 1) {
      say(made, made.main, "person", `Orchid launch date note ${String(index)}: ${"detail ".repeat(40)}`);
    }
    say(made, made.main, "person", "Orchid launch date password: hunter2-not-real");
    const note = recallNote(scope(made, made.seat), "What is the Orchid launch date?", "");
    expect(note.length).toBeLessThanOrEqual(RECALL_CHARS);
    expect(note.split("\n").length).toBeLessThanOrEqual(4);
    expect(note).not.toContain("hunter2");
  });
});

describe("attachRecall", () => {
  it("stores the note once on the person's row and replays it unchanged", async () => {
    const made = await world();
    say(made, made.main, "person", "We moved the Orchid launch date to March 3.", "2026-11-20");
    const asked = ask(made, made.seat, "What is the Orchid launch date?");
    const turn = { id: asked.turnId, conversationId: made.seat, botId: BOT };
    attachRecall(made.db, made.dataDir, turn);
    const first = toContents(listStoredMessages(made.db, made.seat)).at(-1);
    expect(first?.text).toBe(
      `What is the Orchid launch date?\n\n${RECALL_HEADER}\n- (1:1 chat, 2026-11-20) Person: We moved the Orchid launch date to March 3.`,
    );
    say(made, made.main, "person", "Correction, the Orchid launch date is April 9.", "2026-11-28");
    attachRecall(made.db, made.dataDir, turn);
    expect(toContents(listStoredMessages(made.db, made.seat)).at(-1)).toEqual(first);
  });

  it("drops the note when the person edits the message", async () => {
    const made = await world();
    say(made, made.main, "person", "We moved the Orchid launch date to March 3.", "2026-11-20");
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
    say(made, made.main, "person", "신제품 출시일은 4월 17일로 옮겼어.");
    expect(searchHistory(made.db, made.seat, "신제품 출시일", 5, made.dataDir).text).toContain("4월 17일");
  });
});
