import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { insertMessage, listStoredMessages, type StepData } from "../conversations/messages.js";
import { attachReactionLines } from "../conversations/reactions.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { attachRecall } from "../memory/attach.js";
import { RECALL_HEADER } from "../memory/recall.js";
import { ask, BOT, openWorld, say, type World } from "../memory/world.test-util.js";
import { contextFor, skillsSection, SKILL_LINE_CHARS, toContents } from "./context.js";
import { SENT_RESULT_CHARS, sentResult } from "./sent-result.js";

const worlds: World[] = [];

afterEach(() => {
  for (const made of worlds.splice(0)) made.db.close();
  removeTempDirs();
});

async function world(): Promise<World> {
  const made = await openWorld();
  worlds.push(made);
  return made;
}

function step(made: World, turnId: string, callId: string, result: string): string {
  const id = randomUUID();
  const data: StepData = { tool: "read", status: "done", summary: "Read report.md", narration: null, callId, arguments: "{\"path\":\"report.md\"}", batch: turnId, result };
  insertMessage(made.db, {
    id,
    conversationId: made.main,
    kind: "step",
    authorBotId: BOT,
    turnId,
    text: data.summary,
    data,
    createdAt: "2026-12-01T10:00:01.000Z",
    unread: false,
  });
  return id;
}

function toolTexts(contents: ReturnType<typeof toContents>): string[] {
  return contents.flatMap((content) => (content.role === "tool" ? [content.text] : []));
}

describe("tool results in history", () => {
  it("sends the same first-entry form during the running turn and on every later turn", async () => {
    const made = await world();
    const long = "line of the report\n".repeat(2_000);
    const first = ask(made, made.main, "Read the report.");
    const step1 = step(made, first.turnId, "call-1", long);
    step(made, first.turnId, "call-2", "short result");
    say(made, made.main, "bot", "Read it.", "2026-12-01", { turnId: first.turnId });
    const second = ask(made, made.main, "Read it again.");
    const step3 = step(made, second.turnId, "call-3", long);
    const rows = listStoredMessages(made.db, made.main);

    const running = toolTexts(contextFor(rows, { id: second.turnId, trigger: "user" }, null));
    expect(running.length).toBe(3);
    expect(running[0]).toBe(sentResult(long, step1));
    expect(running[0]?.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
    expect(running[1]).toBe("short result");
    expect(running[2]).toBe(`[Same text as result:${step1}. It has not changed.]`);
    expect(step3).not.toBe(step1);

    const next = ask(made, made.main, "Thanks.");
    const later = toolTexts(contextFor(listStoredMessages(made.db, made.main), { id: next.turnId, trigger: "user" }, null));
    expect(later).toEqual(running);
  });

  it("sends a repeated result as a pointer on every later request of the conversation", async () => {
    const made = await world();
    const long = "line of the report\n".repeat(2_000);
    const first = ask(made, made.main, "Read the report.");
    const step1 = step(made, first.turnId, "call-1", long);
    step(made, first.turnId, "call-2", long);
    say(made, made.main, "bot", "Read it.", "2026-12-01", { turnId: first.turnId });
    const expected = [sentResult(long, step1), `[Same text as result:${step1}. It has not changed.]`];
    const firstTurn = toolTexts(contextFor(listStoredMessages(made.db, made.main), { id: first.turnId, trigger: "user" }, null));
    expect(firstTurn).toEqual(expected);
    const second = ask(made, made.main, "Thanks.");
    const later = toolTexts(contextFor(listStoredMessages(made.db, made.main), { id: second.turnId, trigger: "user" }, null));
    expect(later).toEqual(expected);
    const third = ask(made, made.main, "Thanks again.");
    const muchLater = toolTexts(contextFor(listStoredMessages(made.db, made.main), { id: third.turnId, trigger: "user" }, null));
    expect(muchLater).toEqual(expected);
  });

  it("sends a result in full after its twin was compacted away", async () => {
    const made = await world();
    const long = "line of the report\n".repeat(2_000);
    const first = ask(made, made.main, "Read the report.");
    const step1 = step(made, first.turnId, "call-1", long);
    const step2 = step(made, first.turnId, "call-2", long);
    say(made, made.main, "bot", "Read it.", "2026-12-01", { turnId: first.turnId });
    expect(toolTexts(toContents(listStoredMessages(made.db, made.main)))).toEqual([
      sentResult(long, step1),
      `[Same text as result:${step1}. It has not changed.]`,
    ]);
    const row = listStoredMessages(made.db, made.main).find((item) => item.message.id === step1);
    if (row === undefined) throw new Error("no first step");
    made.db.prepare("UPDATE conversations SET summarized_through_seq = ? WHERE id = ?").run(row.message.seq, made.main);
    expect(toolTexts(toContents(listStoredMessages(made.db, made.main, row.message.seq)))).toEqual([sentResult(long, step2)]);
  });

  it("keeps results at or under the cap whole in toContents", async () => {
    const made = await world();
    const within = "x".repeat(SENT_RESULT_CHARS);
    const first = ask(made, made.main, "Read the report.");
    step(made, first.turnId, "call-1", within);
    expect(toolTexts(toContents(listStoredMessages(made.db, made.main)))).toEqual([within]);
  });
});

describe("attachReactionLines", () => {
  it("stores the lines once on the person's message, before the recall note", async () => {
    const made = await world();
    say(made, made.seat, "person", "We moved the Orchid launch date to March 3.", "2026-11-20");
    const asked = ask(made, made.main, "What is the Orchid launch date?");
    expect(attachReactionLines(made.db, asked.turnId, ["The user reacted star to message m-1."])).toBe(true);
    attachRecall(made.db, made.dataDir, { id: asked.turnId, conversationId: made.main, botId: BOT });
    const first = toContents(listStoredMessages(made.db, made.main)).at(-1);
    expect(first?.text).toContain("What is the Orchid launch date?\n\n[reactions]\nThe user reacted star to message m-1.\n\n");
    expect(first?.text.indexOf("[reactions]")).toBeLessThan(first?.text.indexOf(RECALL_HEADER) ?? -1);

    expect(attachReactionLines(made.db, asked.turnId, ["The user reacted bolt to message m-2."])).toBe(true);
    expect(toContents(listStoredMessages(made.db, made.main)).at(-1)).toEqual(first);
  });

  it("writes nothing for no lines, and says so when the turn has no message of the person", async () => {
    const made = await world();
    const asked = ask(made, made.main, "Hello.");
    expect(attachReactionLines(made.db, asked.turnId, [])).toBe(true);
    expect(toContents(listStoredMessages(made.db, made.main)).at(-1)?.text).toBe("Hello.");
    expect(attachReactionLines(made.db, asked.turnId, ["The user reacted star to message m-1."])).toBe(true);
    expect(toContents(listStoredMessages(made.db, made.main)).at(-1)?.text).toBe("Hello.\n\n[reactions]\nThe user reacted star to message m-1.");
    expect(attachReactionLines(made.db, "no-such-turn", ["The user reacted star to message m-1."])).toBe(false);
  });
});

describe("skillsSection", () => {
  it("cuts a long description and keeps a short one", () => {
    const long = `Start. ${"word ".repeat(200)}`;
    const text = skillsSection([
      { name: "long", description: long },
      { name: "short", description: "Commands a bot\ncan run." },
    ]).text;
    const lines = text.split("\n");
    expect(lines[0]).toBe("# Skills");
    expect(lines[1]?.startsWith("- `long`: Start. word word")).toBe(true);
    expect(lines[1]?.endsWith("…")).toBe(true);
    expect(lines[1]).not.toContain(" …");
    expect((lines[1] ?? "").length).toBeLessThanOrEqual("- `long`: ".length + SKILL_LINE_CHARS);
    expect(lines[2]).toBe("- `short`: Commands a bot can run.");
  });
});
