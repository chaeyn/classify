import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { featureMissingText, supports } from "@chaeyn/classify-protocol";
import { createBot, listBots, updateConversationSettings } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { LoopHost } from "../loop/engine.js";
import { applyTaskUpdate } from "../models/tasks.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { Hub } from "../protocol/hub.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { readSettings, updateSettings } from "../settings/settings.js";
import { insertMessage } from "./messages.js";
import {
  buildSuggestPrompt,
  markReplySuggestion,
  parseSuggestionAnswer,
  readReplySuggestion,
  selectExamples,
  SUGGEST_SYSTEM,
  type SuggestPromptRow,
} from "./reply-suggest.js";
import {
  backoffFromHistory,
  BASE_CONFIDENCE,
  pruneReplySuggestionText,
  thresholdFromHistory,
  type LearningRow,
  type SuggestionOutcome,
} from "./reply-learning.js";
import { buildStylePrompt, settleReplyStyleWork, STYLE_SYSTEM } from "./reply-style.js";
import { createTeam, seatOf } from "./teams.js";

const START = Date.parse("2026-03-10T09:00:00.000Z");
const dbs: DatabaseSync[] = [];
let counter = 0;

afterEach(() => {
  vi.useRealTimers();
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

describe("suggestion prompt", () => {
  it("puts the fixed system text, style, examples, and conversation in order", () => {
    const rows: SuggestPromptRow[] = [
      { id: "m1", kind: "user", author: "person", text: "Ship the beta?" },
      {
        id: "m2",
        kind: "assistant",
        author: "Dev",
        text: "Ready to ship.",
        answer: true,
      },
    ];
    const prompt = buildSuggestPrompt(rows, [{ bot: "Ready?", reply: "Ship it" }], "Short casual Korean.");
    expect(prompt.startsWith(SUGGEST_SYSTEM)).toBe(true);
    const styleAt = prompt.indexOf("Short casual Korean.");
    const exampleAt = prompt.indexOf("Ready?");
    const replyAt = prompt.indexOf("Ship it");
    const conversationAt = prompt.indexOf("Ship the beta?");
    const answerAt = prompt.indexOf("Ready to ship.");
    expect(styleAt).toBeGreaterThan(-1);
    expect(exampleAt).toBeGreaterThan(styleAt);
    expect(replyAt).toBeGreaterThan(exampleAt);
    expect(conversationAt).toBeGreaterThan(replyAt);
    expect(answerAt).toBeGreaterThan(conversationAt);
    expect(prompt).toContain("person: Ship the beta?");
    expect(prompt).toContain("Dev: Ready to ship.");
  });

  it("clips each kind of row to its limit and keeps only the answer ends", () => {
    const answer = `${"F".repeat(400)}${"M".repeat(1000)}${"L".repeat(1600)}`;
    const rows: SuggestPromptRow[] = [
      { id: "old-bot", kind: "assistant", author: "Dev", text: `OLD${"B".repeat(320)}` },
      { id: "old-person", kind: "user", author: "person", text: `P${"Q".repeat(320)}` },
      { id: "answer", kind: "assistant", author: "Dev", text: answer, answer: true },
    ];
    const prompt = buildSuggestPrompt(rows, [{ bot: `X${"Y".repeat(450)}`, reply: `R${"S".repeat(250)}` }], null);
    expect(prompt).not.toContain("OLD");
    expect(prompt).toContain("B".repeat(300));
    expect(prompt).not.toContain(`P${"Q".repeat(320)}`);
    expect(prompt).toContain(`P${"Q".repeat(299)}`);
    expect(prompt).not.toContain("M".repeat(20));
    expect(prompt).toContain("F".repeat(400));
    expect(prompt).toContain("L".repeat(1600));
    expect(prompt).not.toContain(`X${"Y".repeat(10)}`);
    expect(prompt).toContain("Y".repeat(400));
    expect(prompt).toContain(`R${"S".repeat(199)}`);
    expect(prompt).not.toContain(`R${"S".repeat(200)}`);
  });

  it("takes only the last 8 messages before and including the answer", () => {
    const rows: SuggestPromptRow[] = Array.from({ length: 10 }, (_unused, index) => ({
      id: `m${String(index)}`,
      kind: index % 2 === 0 ? "user" : "assistant",
      author: index % 2 === 0 ? "person" : "Dev",
      text: `LINE-${String(index)}`,
      ...(index === 9 ? { answer: true } : {}),
    }));
    const prompt = buildSuggestPrompt(rows, [], null);
    expect(prompt).not.toContain("LINE-0");
    expect(prompt).not.toContain("LINE-1");
    expect(prompt).toContain("LINE-2");
    expect(prompt).toContain("LINE-9");
  });

  it("replaces files, images, choice cards, and run cards, and leaves out steps, events, SOUL, memory, and names", () => {
    const rows: SuggestPromptRow[] = [
      {
        id: "user-file",
        kind: "user",
        author: "person",
        text: "Look at this",
        attachments: [{ type: "image/png", name: "private.png" }],
      },
      {
        id: "bot-file",
        kind: "assistant",
        author: "Dev",
        text: "",
        attachments: [{ type: "application/pdf", name: "secret.pdf" }],
      },
      {
        id: "choice",
        kind: "assistant",
        author: "Dev",
        text: "Which date?",
        choice: { question: "Which launch date?", options: [{ key: "A", label: "Monday" }, { key: "B", label: "Friday" }] },
      },
      {
        id: "run",
        kind: "assistant",
        author: "Dev",
        text: "Run?",
        run: { reason: "Publish the package", command: "npm publish --token SECRET", output: "TOOL OUTPUT" },
      },
      { id: "step", kind: "step", author: "Dev", text: "step summary", result: "STEP RESULT" },
      { id: "event", kind: "event", author: "person", text: "system event" },
      {
        id: "answer",
        kind: "assistant",
        author: "Dev",
        text: "Here is the plan.",
        answer: true,
        personName: "Test Person",
        soul: "SOUL TEXT",
        memory: "MEMORY TEXT",
      },
    ];
    const prompt = buildSuggestPrompt(rows, [], null);
    expect(prompt).toContain("[image]");
    expect(prompt).toContain("[file]");
    expect(prompt).not.toContain("private.png");
    expect(prompt).not.toContain("secret.pdf");
    expect(prompt).toContain("Which launch date?");
    expect(prompt).toContain("Monday");
    expect(prompt).toContain("Friday");
    expect(prompt).toContain("Publish the package");
    expect(prompt).not.toContain("npm publish");
    expect(prompt).not.toContain("TOOL OUTPUT");
    expect(prompt).not.toContain("step summary");
    expect(prompt).not.toContain("STEP RESULT");
    expect(prompt).not.toContain("system event");
    expect(prompt).not.toContain("Test Person");
    expect(prompt).not.toContain("SOUL TEXT");
    expect(prompt).not.toContain("MEMORY TEXT");
  });
});

describe("suggestion answer parsing", () => {
  it("accepts a reply, fixes cuts, and adds the text length", () => {
    expect(
      parseSuggestionAnswer(
        JSON.stringify({ reply: "beta ship", cuts: [2, 4], kind: "go", confidence: 0.9 }),
        "Ready to ship?",
      ),
    ).toEqual({ text: "beta ship", cuts: [4, 9], kind: "go", confidence: 0.9 });
    expect(
      parseSuggestionAnswer(JSON.stringify({ reply: "베타 올려", cuts: [1], kind: "go", confidence: 0.8 }), "Ready?"),
    ).toEqual({ text: "베타 올려", cuts: [5], kind: "go", confidence: 0.8 });
  });

  it("drops replies that are empty, long, multiline, repeated, or unsure", () => {
    const cases = [
      JSON.stringify({ reply: "", cuts: [], kind: "go", confidence: 0.9 }),
      JSON.stringify({ reply: "x".repeat(201), cuts: [], kind: "go", confidence: 0.9 }),
      JSON.stringify({ reply: "one\ntwo", cuts: [], kind: "go", confidence: 0.9 }),
      JSON.stringify({ reply: "Should I ship?", cuts: [], kind: "question", confidence: 0.9 }),
      JSON.stringify({ reply: "베타 올려", cuts: [], kind: "go", confidence: 0.5 }),
      JSON.stringify({ reply: null, cuts: [], kind: "go", confidence: 0.9 }),
    ];
    for (const body of cases) {
      expect(parseSuggestionAnswer(body, "Done. Should I ship?").text).toBeNull();
    }
  });

  it("returns null fields for bad JSON and falls back to other for an unknown kind", () => {
    expect(parseSuggestionAnswer("not json", "Done.")).toEqual({ text: null, cuts: null, kind: null, confidence: null });
    expect(
      parseSuggestionAnswer(JSON.stringify({ reply: "ok", cuts: [], kind: "weird", confidence: 0.8 }), "Done."),
    ).toEqual({ text: "ok", cuts: [2], kind: "other", confidence: 0.8 });
  });
});

describe("example selection", () => {
  it("takes a person reply that follows a bot message within 30 minutes", () => {
    const world = seed({ fast: false });
    const bot = put(world, "assistant", "Should we ship?", { createdAt: iso(START) });
    const ok = put(world, "user", "Ship it", { createdAt: iso(START + 10 * 60_000) });
    put(world, "assistant", "Late bot", { createdAt: iso(START + 20 * 60_000) });
    put(world, "user", "Too late", { createdAt: iso(START + 51 * 60_000) });
    expect(selectExamples(world.host.db, { conversation: world.conversation, answerText: "", answerBot: "bot-1", now: new Date(START + 60 * 60_000) })).toEqual([
      { bot: "Should we ship?", reply: "Ship it" },
    ]);
    expect(ok.seq).toBeGreaterThan(bot.seq);
  });

  it("leaves out choice answers, slash commands, attachments, accepted suggestions, and bot-authored rows", () => {
    const world = seed({ fast: false });
    put(world, "assistant", "Pick one", {
      createdAt: iso(START),
      data: { choice: { question: "Which?", options: [{ key: "A", label: "Yes" }, { key: "B", label: "No" }] } },
    });
    put(world, "user", "Pick one", { createdAt: iso(START + 1000) });
    put(world, "assistant", "Card", { createdAt: iso(START + 2000) });
    const card = put(world, "assistant", "Pick two", {
      createdAt: iso(START + 3000),
      data: { choice: { question: "Which?", options: [{ key: "A", label: "Yes" }, { key: "B", label: "No" }] } },
    });
    put(world, "user", "Yes", { createdAt: iso(START + 4000), data: { replyTo: card.id } });
    put(world, "assistant", "Run?", { createdAt: iso(START + 5000) });
    put(world, "user", "/ship", { createdAt: iso(START + 6000) });
    put(world, "assistant", "File?", { createdAt: iso(START + 7000) });
    put(world, "user", "", { createdAt: iso(START + 8000), data: { attachments: [{ media: "med-1", name: "a.png", type: "image/png", size: 1 }] } });
    put(world, "assistant", "Accepted?", { createdAt: iso(START + 9000) });
    const accepted = put(world, "user", "Use this", { createdAt: iso(START + 10_000) });
    world.host.db
      .prepare(
        `INSERT INTO reply_suggestions (id, conversation_id, after_seq, bot_id, text, cuts, kind, confidence, outcome, message_id, created_at)
         VALUES ('rs-1', ?, 0, 'bot-1', 'Use this', '[8]', 'go', 0.9, 'accepted', ?, ?)`,
      )
      .run(world.conversation, accepted.id, iso(START + 10_000));
    put(world, "assistant", "From a bot", { createdAt: iso(START + 11_000) });
    put(world, "user", "Bot words", { createdAt: iso(START + 12_000), authorBotId: "bot-1" });
    put(world, "assistant", "Keep this one", { createdAt: iso(START + 13_000) });
    put(world, "user", "Good reply", { createdAt: iso(START + 14_000) });
    const examples = selectExamples(world.host.db, {
      conversation: world.conversation,
      answerText: "",
      answerBot: "bot-1",
      now: new Date(START + 60 * 60_000),
    });
    expect(examples).toEqual([{ bot: "Keep this one", reply: "Good reply" }]);
  });

  it("counts a team post once and skips its seat copies", () => {
    const world = seed({ fast: false });
    createBot(world.host.db, { id: "bot-2", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] }, iso(START));
    createTeam(world.host.db, { id: "team-1", title: "Launch", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, iso(START));
    const seat = seatOf(world.host.db, "team-1", "bot-2", iso(START));
    put(world, "assistant", "Ready?", { conversation: "team-1", createdAt: iso(START) });
    put(world, "user", "Ship the beta", { conversation: "team-1", createdAt: iso(START + 1000) });
    put(world, "user", "Ship the beta", { conversation: seat, createdAt: iso(START + 1000) });
    const examples = selectExamples(world.host.db, {
      conversation: "team-1",
      answerText: "",
      answerBot: "bot-1",
      now: new Date(START + 60 * 60_000),
    });
    expect(examples).toEqual([{ bot: "Ready?", reply: "Ship the beta" }]);
  });

  it("pairs a team reply with the newest answer before it, from the team or a seat", () => {
    const world = seed({ fast: false });
    createBot(world.host.db, { id: "bot-2", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] }, iso(START));
    createTeam(world.host.db, { id: "team-1", title: "Launch", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, iso(START));
    const seat = seatOf(world.host.db, "team-1", "bot-2", iso(START));
    const inTeam = { conversation: "team-1" };
    put(world, "assistant", "Team answer", { ...inTeam, createdAt: iso(START) });
    put(world, "assistant", "Seat answer", { conversation: seat, authorBotId: "bot-2", createdAt: iso(START + 1000) });
    put(world, "step", "Read a file", { ...inTeam, createdAt: iso(START + 1500) });
    put(world, "user", "After the seat", { ...inTeam, createdAt: iso(START + 2000) });
    put(world, "user", "After a person", { ...inTeam, createdAt: iso(START + 3000) });
    put(world, "assistant", "Same time", { ...inTeam, createdAt: iso(START + 4000) });
    put(world, "user", "At the same time", { ...inTeam, createdAt: iso(START + 4000) });
    put(world, "assistant", "Later answer", { ...inTeam, createdAt: iso(START + 5000) });
    const examples = selectExamples(world.host.db, {
      conversation: "team-1",
      answerText: "",
      answerBot: "bot-1",
      now: new Date(START + 60 * 60_000),
    });
    expect(examples).toEqual([
      { bot: "Same time", reply: "At the same time" },
      { bot: "Seat answer", reply: "After the seat" },
    ]);
  });

  it("ranks up to 3 matching pairs first, then fills with recent pairs without duplicates", () => {
    const world = seed({ fast: false });
    createBot(world.host.db, { id: "bot-2", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] }, iso(START));
    for (let index = 0; index < 5; index += 1) {
      put(world, "assistant", `Release plan ${String(index)}`, {
        createdAt: iso(START + index * 60_000),
        authorBotId: index === 4 ? "bot-1" : "bot-2",
      });
      put(world, "user", `Match ${String(index)}`, { createdAt: iso(START + index * 60_000 + 1000) });
    }
    for (let index = 0; index < 3; index += 1) {
      put(world, "assistant", `Unrelated ${String(index)}`, { createdAt: iso(START + (10 + index) * 60_000) });
      put(world, "user", `Recent ${String(index)}`, { createdAt: iso(START + (10 + index) * 60_000 + 1000) });
    }
    const examples = selectExamples(world.host.db, {
      conversation: world.conversation,
      answerText: "The release plan is ready to review.",
      answerBot: "bot-1",
      now: new Date(START + 2 * 60 * 60_000),
    });
    expect(examples).toHaveLength(6);
    expect(examples.slice(0, 3).map((entry) => entry.reply)).toEqual(["Match 4", "Match 3", "Match 2"]);
    expect(examples.slice(3).map((entry) => entry.reply)).toEqual(["Recent 2", "Recent 1", "Recent 0"]);
  });
});

describe("suggestion calls", () => {
  it("gives the reply-suggest helper a 5-minute cache lifetime", async () => {
    const world = seed({ fast: true });
    const after = seedFiveOwnThenAnswer(world, "Should I ship the beta?");
    world.answer = GO_REPLY;
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    expect(world.requests[0]?.cacheTtl).toBe("5m");
  });

  it("makes one call for two concurrent requests and stores the row once", async () => {
    const world = seed({ fast: true });
    const after = seedFiveOwnThenAnswer(world, "Which beta?");
    let release: () => void = () => undefined;
    world.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.answer = JSON.stringify({ reply: "베타 올려", cuts: [], kind: "go", confidence: 0.9 });
    const first = readReplySuggestion(world.host, { conversation: world.conversation, after });
    const second = readReplySuggestion(world.host, { conversation: world.conversation, after });
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(world.requests).toHaveLength(1);
    expect(a).toEqual(b);
    expect(a.suggestion).toMatchObject({ after, text: "베타 올려", kind: "go" });
    expect(a.suggestion?.cuts).toEqual([5]);
    expect(world.host.db.prepare("SELECT count(*) AS n FROM reply_suggestions").get()).toEqual({ n: 1 });
  });

  it("sends one Fast-tier call with the prompt, six-second limit, 160 token cap, and usage row", async () => {
    const world = seed({ fast: true });
    const after = seedFiveOwnThenAnswer(world, "Should I ship the beta?");
    world.answer = JSON.stringify({ reply: "베타 올려", cuts: [5], kind: "go", confidence: 0.9 });
    const result = await readReplySuggestion(world.host, { conversation: world.conversation, after });
    expect(result.suggestion?.text).toBe("베타 올려");
    expect(world.requests).toHaveLength(1);
    const request = world.requests[0];
    expect(request?.model).toBe("fast-model");
    expect(request?.maxTokens).toBe(160);
    expect(request?.effort).toBe("medium");
    expect(request?.system).toBe(SUGGEST_SYSTEM);
    expect(request?.messages[0]).toMatchObject({ role: "user" });
    expect(world.host.db.prepare("SELECT kind, bot_id, conversation_id, turn_id, model FROM model_usage").all()).toEqual([
      { kind: "reply-suggest", bot_id: "bot-1", conversation_id: world.conversation, turn_id: null, model: "fast-model" },
    ]);
  });

  it("returns null without a call for a newer message, switch off, no Fast model, and fewer than 5 own messages", async () => {
    {
      const world = seed({ fast: true });
      const after = seedFiveOwnThenAnswer(world, "Answer");
      put(world, "user", "Newer");
      world.answer = JSON.stringify({ reply: "go", cuts: [], kind: "go", confidence: 0.9 });
      expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
      expect(world.requests).toHaveLength(0);
    }
    {
      const world = seed({ fast: true });
      const after = seedFiveOwnThenAnswer(world, "Answer");
      updateSettings(world.host.db, { key: "k-off", replySuggest: false }, iso(world.clock));
      world.answer = JSON.stringify({ reply: "go", cuts: [], kind: "go", confidence: 0.9 });
      expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
      expect(world.requests).toHaveLength(0);
      expect(world.host.db.prepare("SELECT count(*) AS n FROM reply_suggestions").get()).toEqual({ n: 0 });
    }
    {
      const world = seed({ fast: true });
      const after = seedFiveOwnThenAnswer(world, "Answer");
      updateConversationSettings(world.host.db, {
        conversation: world.conversation,
        key: "k-conv-off",
        replySuggest: false,
      }, iso(world.clock));
      world.answer = JSON.stringify({ reply: "go", cuts: [], kind: "go", confidence: 0.9 });
      expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
      expect(world.requests).toHaveLength(0);
      expect(world.host.db.prepare("SELECT count(*) AS n FROM reply_suggestions").get()).toEqual({ n: 0 });
    }
    {
      const world = seed({ fast: false });
      const after = seedFiveOwnThenAnswer(world, "Answer");
      expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
      expect(world.requests).toHaveLength(0);
      expect(world.host.db.prepare("SELECT count(*) AS n FROM reply_suggestions").get()).toEqual({ n: 0 });
    }
    {
      const world = seed({ fast: true });
      const after = seedFewOwnThenAnswer(world, "Answer", 4);
      world.answer = JSON.stringify({ reply: "go", cuts: [], kind: "go", confidence: 0.9 });
      expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
      expect(world.requests).toHaveLength(0);
    }
  });

  it("stores a null row for bad JSON, timeout, low confidence, and an invalid reply, and never calls again", async () => {
    const world = seed({ fast: true });
    const after = seedFiveOwnThenAnswer(world, "Answer");
    world.answer = "not json";
    expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
    expect(world.requests).toHaveLength(1);
    expect(world.host.db.prepare("SELECT text, cuts, kind, confidence FROM reply_suggestions WHERE after_seq = ?").get(after)).toEqual({
      text: null,
      cuts: null,
      kind: null,
      confidence: null,
    });
    world.answer = JSON.stringify({ reply: "go", cuts: [], kind: "go", confidence: 0.9 });
    expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
    expect(world.requests).toHaveLength(1);
  });

  it("stores a null row when the model call times out", async () => {
    vi.useFakeTimers();
    const world = seed({ fast: true });
    const after = seedFiveOwnThenAnswer(world, "Answer");
    world.hang = true;
    const pending = readReplySuggestion(world.host, { conversation: world.conversation, after });
    await vi.advanceTimersByTimeAsync(6000);
    expect(await pending).toEqual({ suggestion: null });
    expect(world.requests).toHaveLength(1);
    expect(world.host.db.prepare("SELECT text FROM reply_suggestions WHERE after_seq = ?").get(after)).toEqual({ text: null });
  });

  it("drops an invalid reply and stores the kind and confidence on a low-confidence null row", async () => {
    const world = seed({ fast: true });
    const after = seedFiveOwnThenAnswer(world, "Answer");
    world.answer = JSON.stringify({ reply: "one\ntwo", cuts: [], kind: "go", confidence: 0.9 });
    expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
    expect(world.host.db.prepare("SELECT text FROM reply_suggestions WHERE after_seq = ?").get(after)).toEqual({ text: null });
    const second = seed({ fast: true });
    const afterTwo = seedFiveOwnThenAnswer(second, "Answer");
    second.answer = JSON.stringify({ reply: "go", cuts: [], kind: "go", confidence: 0.5 });
    expect(await readReplySuggestion(second.host, { conversation: second.conversation, after: afterTwo })).toEqual({ suggestion: null });
    expect(second.host.db.prepare("SELECT text, kind, confidence FROM reply_suggestions WHERE after_seq = ?").get(afterTwo)).toEqual({
      text: null,
      kind: "go",
      confidence: 0.5,
    });
  });
});

describe("style summary", () => {
  it("gives the reply-style helper a 5-minute cache lifetime", async () => {
    const world = seed({ fast: true });
    world.clock = START + 3_600_000;
    seedVoice(world, 20, START);
    const after = answerTurn(world, "Should we ship the beta?");
    world.answers = [GO_REPLY, "Short casual Korean."];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    const styleRequest = world.requests.find((request) => request.system === STYLE_SYSTEM);
    expect(styleRequest?.cacheTtl).toBe("5m");
  });

  it("builds and stores the style summary in the background after a suggestion request and uses it next time", async () => {
    const world = seed({ fast: true });
    world.clock = START + 3_600_000;
    seedVoice(world, 20, START);
    const after = answerTurn(world, "Should we ship the beta?");
    world.answers = [GO_REPLY, "Short casual Korean. Often says ㄱㄱ."];
    const result = await readReplySuggestion(world.host, { conversation: world.conversation, after });
    expect(result.suggestion?.text).toBe("베타 올려");
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(2);
    const styleRequest = world.requests[1];
    expect(styleRequest?.system).toBe(STYLE_SYSTEM);
    expect(styleRequest?.model).toBe("fast-model");
    const prompt = styleRequest?.messages[0]?.text ?? "";
    expect(prompt).toContain("Reply 19");
    expect(prompt).toContain("Reply 0");
    expect(prompt.indexOf("Reply 19")).toBeLessThan(prompt.indexOf("Reply 0"));
    const raw = world.host.db.prepare("SELECT value FROM settings WHERE key = 'reply.style'").get();
    expect(JSON.parse(String(raw?.["value"]))).toMatchObject({
      text: "Short casual Korean. Often says ㄱㄱ.",
      builtAt: iso(world.clock),
      fromCount: 20,
    });
    expect(readSettings(world.host.db).replyStyle).toEqual({
      text: "Short casual Korean. Often says ㄱㄱ.",
      builtAt: iso(world.clock),
      fromCount: 20,
    });
    expect(
      world.host.db.prepare("SELECT kind, bot_id, conversation_id, turn_id, model FROM model_usage ORDER BY id").all(),
    ).toEqual([
      { kind: "reply-suggest", bot_id: "bot-1", conversation_id: world.conversation, turn_id: null, model: "fast-model" },
      { kind: "reply-style", bot_id: null, conversation_id: null, turn_id: null, model: "fast-model" },
    ]);
    const nextAfter = answerTurn(world, "Ready?");
    world.answers = [GO_REPLY];
    await readReplySuggestion(world.host, { conversation: world.conversation, after: nextAfter });
    expect(world.requests).toHaveLength(3);
    expect(world.requests[2]?.messages[0]?.text ?? "").toContain("Short casual Korean. Often says ㄱㄱ.");
  });

  it("keeps the server responsive when a long team history is checked for a stored suggestion", async () => {
    const world = seed({ fast: true });
    const { db } = world.host;
    createBot(db, { id: "bot-2", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] }, iso(START));
    createTeam(db, { id: "team-1", title: "Launch", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, iso(START));
    const seat = seatOf(db, "team-1", "bot-2", iso(START));
    db.exec("BEGIN");
    for (let index = 0; index < 2000; index += 1) {
      const at = START + index * 4000;
      put(world, "user", `Post ${String(index)}`, { conversation: "team-1", createdAt: iso(at) });
      put(world, "assistant", `Answer ${String(index)}`, { conversation: "team-1", createdAt: iso(at + 1000) });
      put(world, "assistant", `Seat answer ${String(index)}`, {
        conversation: seat,
        authorBotId: "bot-2",
        createdAt: iso(at + 2000),
      });
    }
    db.exec("COMMIT");
    world.clock = START + 2000 * 4000;
    insertStyle(world, { text: "Short.", builtAt: iso(world.clock), fromCount: 200, throughSeq: ownThroughSeq(world) });
    const after = answerTurn(world, "Should we ship the beta?");
    world.answers = [GO_REPLY];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();

    const startedAt = performance.now();
    const stored = await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(1);
    expect(stored).toBeDefined();
    expect(performance.now() - startedAt).toBeLessThan(500);
  }, 60_000);

  it("sends only the person's own qualifying messages, newest first", async () => {
    const world = seed({ fast: true });
    world.clock = START + 3_600_000;
    seedVoice(world, 20, START);
    put(world, "assistant", "Question slash", { createdAt: iso(START + 100_000) });
    put(world, "user", "/ship", { createdAt: iso(START + 101_000) });
    put(world, "assistant", "Question long", { createdAt: iso(START + 102_000) });
    put(world, "user", `LONG${"x".repeat(200)}`, { createdAt: iso(START + 103_000) });
    const card = put(world, "assistant", "Pick one", {
      createdAt: iso(START + 104_000),
      data: { choice: { question: "Which?", options: [{ key: "A", label: "Yes" }] } },
    });
    put(world, "user", "Choice answer", { createdAt: iso(START + 105_000), data: { replyTo: card.id } });
    put(world, "assistant", "Accepted?", { createdAt: iso(START + 106_000) });
    const accepted = put(world, "user", "Use this", { createdAt: iso(START + 107_000) });
    world.host.db
      .prepare(
        `INSERT INTO reply_suggestions (id, conversation_id, after_seq, bot_id, text, cuts, kind, confidence, outcome, message_id, created_at)
         VALUES ('rs-style-accepted', ?, 0, 'bot-1', 'Use this', '[8]', 'go', 0.9, 'accepted', ?, ?)`,
      )
      .run(world.conversation, accepted.id, iso(START + 107_000));
    put(world, "assistant", "Bot authored?", { createdAt: iso(START + 108_000) });
    put(world, "user", "Bot words", { createdAt: iso(START + 109_000), authorBotId: "bot-1" });
    put(world, "assistant", "Newest question", { createdAt: iso(START + 110_000) });
    put(world, "user", "Newest reply", { createdAt: iso(START + 111_000) });
    const after = answerTurn(world, "Answer?", START + 112_000);
    world.answers = [GO_REPLY, "Short casual Korean."];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    const prompt = world.requests[1]?.messages[0]?.text ?? "";
    expect(prompt).toContain("Newest reply");
    expect(prompt).toContain("Reply 0");
    expect(prompt.indexOf("Newest reply")).toBeLessThan(prompt.indexOf("Reply 19"));
    for (const excluded of ["/ship", "LONG", "Choice answer", "Use this", "Bot words", "Question slash"]) {
      expect(prompt).not.toContain(excluded);
    }
  });

  it("does not build without a summary until the person has 20 own messages", async () => {
    const world = seed({ fast: true });
    world.clock = START + 3_600_000;
    seedVoice(world, 19, START);
    const after = answerTurn(world, "Should we ship?");
    world.answers = [GO_REPLY];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(1);
    expect(world.host.db.prepare("SELECT value FROM settings WHERE key = 'reply.style'").get()).toBeUndefined();
  });

  it("rebuilds after 100 new own messages, not after 99", async () => {
    const world = seed({ fast: true });
    world.clock = START + 3_600_000;
    seedVoice(world, 20, START);
    const after = answerTurn(world, "Should we ship?");
    world.answers = [GO_REPLY, "First style"];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(2);
    seedVoice(world, 99, START + 2_000_000, "New");
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(2);
    seedVoice(world, 1, START + 3_000_000, "Last");
    world.answers = ["Second style"];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(3);
    expect(world.requests[2]?.system).toBe(STYLE_SYSTEM);
    expect(readSettings(world.host.db).replyStyle?.text).toBe("Second style");
  });

  it("rebuilds when the summary is 14 days old and 20 new own messages arrived", async () => {
    const day = 24 * 60 * 60 * 1000;
    const world = seed({ fast: true });
    world.clock = START + 13 * day;
    seedVoice(world, 20, START - 2 * day);
    const throughSeq = ownThroughSeq(world);
    insertStyle(world, { text: "Old style", builtAt: iso(START), fromCount: 20, throughSeq });
    seedVoice(world, 20, world.clock - 3_600_000, "New");
    const after = answerTurn(world, "Should we ship?", world.clock - 1000);
    world.answers = [GO_REPLY];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(1);
    world.clock = START + 14 * day;
    world.answers = ["Fresh style"];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(2);
    expect(world.requests[1]?.system).toBe(STYLE_SYSTEM);
    expect(readSettings(world.host.db).replyStyle).toEqual({
      text: "Fresh style",
      builtAt: iso(world.clock),
      fromCount: 40,
    });
  });

  it("runs one style build at a time", async () => {
    const world = seed({ fast: true });
    world.clock = START + 3_600_000;
    seedVoice(world, 20, START);
    const after = answerTurn(world, "Should we ship?");
    let release: () => void = () => undefined;
    world.styleGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.answers = [GO_REPLY, "First style"];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await vi.waitFor(() => {
      expect(world.requests).toHaveLength(2);
    });
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(world.requests).toHaveLength(2);
    release();
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(2);
    expect(readSettings(world.host.db).replyStyle?.text).toBe("First style");
  });

  it("keeps the old summary after a failed build and waits an hour", async () => {
    const day = 24 * 60 * 60 * 1000;
    const world = seed({ fast: true });
    world.clock = START + 20 * day;
    seedVoice(world, 20, START);
    const throughSeq = ownThroughSeq(world);
    seedVoice(world, 20, START + day, "New");
    insertStyle(world, { text: "Old style", builtAt: iso(START), fromCount: 20, throughSeq });
    const after = answerTurn(world, "Should we ship?", world.clock - 1000);
    world.answers = [GO_REPLY, ""];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(2);
    expect(readSettings(world.host.db).replyStyle).toEqual({
      text: "Old style",
      builtAt: iso(START),
      fromCount: 20,
    });
    world.clock += 30 * 60_000;
    world.answers = ["Too soon"];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(2);
    world.clock += 30 * 60_000;
    world.answers = ["Fresh style"];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(world.requests).toHaveLength(3);
    expect(world.requests[2]?.system).toBe(STYLE_SYSTEM);
    expect(readSettings(world.host.db).replyStyle?.text).toBe("Fresh style");
  });

  it("caps the stored style at 600 characters", async () => {
    const world = seed({ fast: true });
    world.clock = START + 3_600_000;
    seedVoice(world, 20, START);
    const after = answerTurn(world, "Should we ship?");
    world.answers = [GO_REPLY, "x".repeat(700)];
    await readReplySuggestion(world.host, { conversation: world.conversation, after });
    await settleReplyStyleWork();
    expect(readSettings(world.host.db).replyStyle?.text).toHaveLength(600);
  });
});

describe("style prompt", () => {
  it("keeps the newest 200 messages, clips each to 200 characters, and caps the prompt at 12,000", () => {
    const short = Array.from({ length: 250 }, (_unused, index) => `m${String(249 - index)}`);
    const ordered = buildStylePrompt(short);
    expect(ordered).toContain("m249");
    expect(ordered).toContain("m50");
    expect(ordered).not.toContain("- m49");
    expect(ordered.indexOf("m249")).toBeLessThan(ordered.indexOf("m50"));
    const clipped = buildStylePrompt([`${"a".repeat(300)}TAIL`]);
    expect(clipped).toContain("a".repeat(200));
    expect(clipped).not.toContain("TAIL");
    const many = Array.from({ length: 250 }, (_unused, index) => `m${String(249 - index)}-${"x".repeat(300)}`);
    const capped = buildStylePrompt(many);
    expect(capped.length).toBeLessThanOrEqual(12_000);
    expect(capped).toContain("m249");
    expect(capped).not.toContain("m0-");
  });
});

describe("suggestion reset", () => {
  it("deletes the summary and every suggestion row, emits one settings event, and uses the key once", async () => {
    const world = seed({ fast: false });
    world.host.db
      .prepare(
        `INSERT INTO reply_suggestions (id, conversation_id, after_seq, bot_id, text, cuts, kind, confidence, created_at)
         VALUES ('rs-reset-1', ?, 1, 'bot-1', 'go', '[2]', 'go', 0.9, ?),
                ('rs-reset-2', ?, 2, 'bot-1', 'go', '[2]', 'go', 0.9, ?)`,
      )
      .run(world.conversation, iso(world.clock), world.conversation, iso(world.clock));
    insertStyle(world, { text: "Old style", builtAt: iso(world.clock), fromCount: 20, throughSeq: 10 });
    const services = { ...world.host, move: { assertAllows: () => undefined } } as unknown as Services;
    const before = world.host.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'settings'").get();
    const reset = { id: 1, method: "conversation.suggestReply.reset" as const, params: { key: "k-reset" } };
    expect(await dispatch(services, { kind: "local" }, reset)).toEqual({ id: 1, ok: true, result: {} });
    expect(world.host.db.prepare("SELECT count(*) AS n FROM reply_suggestions").get()).toEqual({ n: 0 });
    expect(world.host.db.prepare("SELECT value FROM settings WHERE key = 'reply.style'").get()).toBeUndefined();
    const after = world.host.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'settings'").get();
    expect(Number(after?.["n"])).toBe(Number(before?.["n"]) + 1);
    expect(await dispatch(services, { kind: "local" }, reset)).toEqual({ id: 1, ok: true, result: {} });
    const repeated = world.host.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'settings'").get();
    expect(Number(repeated?.["n"])).toBe(Number(after?.["n"]));
    const insertDevice = world.host.db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, ?, ?, ?)");
    insertDevice.run("dev-joined-reset", "test-box", "joined", "key-reset", iso(START));
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId: world.conversation, turnId: "t", orchestrator: false };
    const second = { ...reset, id: 2, params: { key: "k-reset-2" } };
    expect(await dispatch(services, bot, second)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await dispatch(services, { kind: "device", id: "dev-joined-reset" }, second)).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });
});

describe("suggestion old peers", () => {
  it("lets an old peer that lacks the methods skip them and names the update", () => {
    expect(supports(["hello"], "conversation.suggestReply")).toBe(false);
    expect(supports(["hello"], "conversation.suggestReply.mark")).toBe(false);
    expect(featureMissingText({ side: "server", feature: "conversation.suggestReply" })).toBe(
      "This needs a newer Classify Server. Update Classify Server.",
    );
  });
});

describe("suggestion marks and callers", () => {
  it("keeps the first time of each fact and uses the key once", () => {
    const world = seed({ fast: false });
    world.host.db
      .prepare(
        `INSERT INTO reply_suggestions (id, conversation_id, after_seq, bot_id, text, cuts, kind, confidence, created_at)
         VALUES ('rs-mark', ?, 0, 'bot-1', 'go', '[2]', 'go', 0.9, ?)`,
      )
      .run(world.conversation, iso(world.clock));
    expect(markReplySuggestion(world.host.db, { suggestion: "rs-mark", event: "shown", key: "k-1" }, iso(world.clock + 1000))).toEqual({});
    expect(markReplySuggestion(world.host.db, { suggestion: "rs-mark", event: "used", key: "k-2" }, iso(world.clock + 2000))).toEqual({});
    expect(markReplySuggestion(world.host.db, { suggestion: "rs-mark", event: "shown", key: "k-1" }, iso(world.clock + 3000))).toEqual({});
    expect(markReplySuggestion(world.host.db, { suggestion: "rs-mark", event: "shown", key: "k-3" }, iso(world.clock + 4000))).toEqual({});
    expect(
      world.host.db.prepare("SELECT shown_at, used_at, dismissed_at FROM reply_suggestions WHERE id = 'rs-mark'").get(),
    ).toEqual({ shown_at: iso(world.clock + 1000), used_at: iso(world.clock + 2000), dismissed_at: null });
    expect(() => markReplySuggestion(world.host.db, { suggestion: "missing", event: "shown", key: "k-4" }, iso(world.clock))).toThrow(
      MethodError,
    );
  });

  it("answers the paired app and the local CLI, and refuses a bot and a joined computer", async () => {
    const world = seed({ fast: false });
    world.host.db
      .prepare(
        `INSERT INTO reply_suggestions (id, conversation_id, after_seq, bot_id, text, cuts, kind, confidence, created_at)
         VALUES ('rs-api', ?, 0, 'bot-1', 'go', '[2]', 'go', 0.9, ?)`,
      )
      .run(world.conversation, iso(world.clock));
    const insertDevice = world.host.db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, ?, ?, ?)");
    insertDevice.run("dev-app", "Laptop", "client", "key-a", iso(START));
    insertDevice.run("dev-joined", "test-box", "joined", "key-b", iso(START));
    const services = { ...world.host, move: { assertAllows: () => undefined } } as unknown as Services;
    const read = { id: 1, method: "conversation.suggestReply" as const, params: { conversation: world.conversation, after: 0 } };
    const mark = {
      id: 2,
      method: "conversation.suggestReply.mark" as const,
      params: { suggestion: "rs-api", event: "shown" as const, key: "k-api" },
    };
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId: world.conversation, turnId: "t", orchestrator: false };
    for (const caller of [bot, { kind: "device", id: "dev-joined" } as const]) {
      expect(await dispatch(services, caller, read)).toMatchObject({ ok: false, error: { code: "forbidden" } });
      expect(await dispatch(services, caller, mark)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(await dispatch(services, { kind: "device", id: "dev-app" }, read)).toEqual({
      id: 1,
      ok: true,
      result: { suggestion: { id: "rs-api", after: 0, text: "go", cuts: [2], kind: "go" } },
    });
    expect(await dispatch(services, { kind: "local" }, mark)).toEqual({ id: 2, ok: true, result: {} });
  });
});

interface World {
  host: LoopHost;
  conversation: string;
  clock: number;
  answer: string;
  requests: ModelRequest[];
  gate: Promise<void> | null;
  styleGate: Promise<void> | null;
  answers: string[];
  hang: boolean;
  advance(ms: number): void;
}

function seed(options: { fast: boolean }): World {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-1", name: "Dev", chain: [{ account: "acct-1", model: "model-a" }] }, iso(START));
  if (options.fast) applyTaskUpdate(db, { tier: "fast", model: { account: "acct-1", model: "fast-model" }, effort: "medium" });
  const conversation = listBots(db).conversations.find((item) => item.bot === "bot-1" && item.kind === "main");
  if (conversation === undefined) throw new Error("no conversation");
  const world: World = {
    host: null as unknown as LoopHost,
    conversation: conversation.id,
    clock: START,
    answer: "",
    requests: [],
    gate: null,
    styleGate: null,
    answers: [],
    hang: false,
    advance(ms) {
      world.clock += ms;
    },
  };
  const provider: Provider = {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      world.requests.push(request);
      return (async function* () {
        await Promise.resolve();
        if (request.system === STYLE_SYSTEM && world.styleGate !== null) await world.styleGate;
        const body = world.answers.length > 0 ? (world.answers.shift() ?? "") : world.answer;
        if (world.hang) {
          await new Promise<void>((resolve) => {
            if (request.signal?.aborted === true) resolve();
            else request.signal?.addEventListener("abort", () => { resolve(); }, { once: true });
          });
          return;
        }
        if (world.gate !== null) await world.gate;
        const events: ModelEvent[] = [
          { type: "text", text: body },
          { type: "usage", input: 640, output: 70, cacheRead: 0, cacheWrite: null },
          { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
        ];
        yield* events;
      })();
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
  const account: ProviderAccount = { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
  world.host = {
    db,
    hub: new Hub(db),
    secrets: {} as SecretStore,
    fetch: () => Promise.reject(new Error("no network")),
    now: () => new Date(world.clock),
    loadProvider: () => Promise.resolve({ provider, account }),
  };
  return world;
}

function put(
  world: World,
  kind: "user" | "assistant" | "step" | "event" | "card" | "file",
  body: string,
  options: {
    readonly data?: Record<string, unknown>;
    readonly createdAt?: string;
    readonly authorBotId?: string | null;
    readonly conversation?: string;
  } = {},
): { readonly seq: number; readonly id: string } {
  counter += 1;
  const createdAt = options.createdAt ?? iso((world.clock += 1000));
  const conversationId = options.conversation ?? world.conversation;
  const authorBotId =
    options.authorBotId !== undefined ? options.authorBotId : kind === "user" || kind === "event" ? null : "bot-1";
  const inserted = insertMessage(world.host.db, {
    id: `msg-${String(counter)}`,
    conversationId,
    kind,
    authorBotId,
    turnId: null,
    text: body,
    data: options.data ?? (kind === "assistant" ? { post: "reply", attachments: [], model: null } : { attachments: [] }),
    createdAt,
    unread: false,
  });
  return { seq: inserted.seq, id: inserted.id };
}

const GO_REPLY = JSON.stringify({ reply: "베타 올려", cuts: [5], kind: "go", confidence: 0.9 });

function seedVoice(world: World, count: number, start: number, prefix = "Reply"): void {
  for (let index = 0; index < count; index += 1) {
    const questionAt = start + index * 2000;
    put(world, "assistant", `Question ${prefix} ${String(index)}`, { createdAt: iso(questionAt) });
    put(world, "user", `${prefix} ${String(index)}`, { createdAt: iso(questionAt + 1000) });
  }
}

function ownThroughSeq(world: World): number {
  const row = world.host.db
    .prepare("SELECT coalesce(max(rowid), 0) AS seq FROM messages WHERE kind = 'user' AND author_bot_id IS NULL")
    .get();
  return row === undefined ? 0 : Number(row["seq"]);
}

function answerTurn(world: World, answerText: string, at = world.clock): number {
  const answer = put(world, "assistant", answerText, { createdAt: iso(at) });
  const turnId = `turn-${String(answer.seq)}`;
  world.host.db
    .prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts) VALUES (?, ?, 'user', 'done', ?, ?, '[]')")
    .run(turnId, world.conversation, iso(at), iso(at));
  world.host.db.prepare("UPDATE messages SET turn_id = ? WHERE id = ?").run(turnId, answer.id);
  return answer.seq;
}

function insertStyle(
  world: World,
  style: { readonly text: string; readonly builtAt: string; readonly fromCount: number; readonly throughSeq: number },
): void {
  world.host.db
    .prepare(
      `INSERT INTO settings (key, value) VALUES ('reply.style', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .run(JSON.stringify(style));
}

function seedFiveOwnThenAnswer(world: World, answerText: string): number {
  return seedFewOwnThenAnswer(world, answerText, 5);
}

function seedFewOwnThenAnswer(world: World, answerText: string, own: number): number {
  for (let index = 0; index < own; index += 1) put(world, "user", `Own message ${String(index)}`);
  const answer = put(world, "assistant", answerText);
  const turnId = `turn-${String(answer.seq)}`;
  world.host.db
    .prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts) VALUES (?, ?, 'user', 'done', ?, ?, '[]')")
    .run(turnId, world.conversation, iso(world.clock), iso(world.clock));
  world.host.db.prepare("UPDATE messages SET turn_id = ? WHERE id = ?").run(turnId, answer.id);
  return answer.seq;
}


describe("learning from outcomes", () => {
  it("derives each outcome from the facts and the next person message", () => {
    const cases: readonly {
      readonly name: string;
      readonly text: string;
      readonly cuts: readonly number[];
      readonly facts: { readonly shown?: boolean; readonly used?: boolean; readonly dismissed?: boolean };
      readonly message: string;
      readonly outcome: SuggestionOutcome;
    }[] = [
      {
        name: "accepted after Tab",
        text: "베타 올려",
        cuts: [5],
        facts: { shown: true, used: true },
        message: "베타 올려",
        outcome: "accepted",
      },
      {
        name: "accepted with spaces and a final period",
        text: "베타 올려",
        cuts: [5],
        facts: { shown: true, used: true },
        message: "  베타 올려.  ",
        outcome: "accepted",
      },
      {
        name: "accepted up to a prefix cut",
        text: "Ship the beta now",
        cuts: [13, 17],
        facts: { shown: true, used: true },
        message: "Ship the beta",
        outcome: "accepted",
      },
      {
        name: "edited after Tab",
        text: "베타 올려",
        cuts: [5],
        facts: { shown: true, used: true },
        message: "보류",
        outcome: "edited",
      },
      {
        name: "matched when typed by hand",
        text: "Ship the beta now",
        cuts: [13, 17],
        facts: { shown: true },
        message: "Ship the beta.",
        outcome: "matched",
      },
      {
        name: "ignored",
        text: "베타 올려",
        cuts: [5],
        facts: { shown: true },
        message: "다른 답",
        outcome: "ignored",
      },
      {
        name: "dismissed",
        text: "베타 올려",
        cuts: [5],
        facts: { shown: true, dismissed: true },
        message: "베타 올려",
        outcome: "dismissed",
      },
      {
        name: "unseen",
        text: "베타 올려",
        cuts: [5],
        facts: {},
        message: "베타 올려",
        outcome: "unseen",
      },
    ];
    for (const item of cases) {
      const world = seed({ fast: false });
      const at = iso(world.clock);
      insertSuggestionRow(world, {
        id: "rs-learn",
        after_seq: 0,
        text: item.text,
        cuts: item.cuts,
        shown_at: item.facts.shown === true ? at : null,
        used_at: item.facts.used === true ? at : null,
        dismissed_at: item.facts.dismissed === true ? at : null,
      });
      const sent = put(world, "user", item.message);
      expect(
        world.host.db.prepare("SELECT outcome, message_id FROM reply_suggestions WHERE id = 'rs-learn'").get(),
        item.name,
      ).toEqual({ outcome: item.outcome, message_id: sent.id });
    }
  });

  it("resolves a team suggestion row from the team post and from a later seat answer", () => {
    {
      const world = seed({ fast: false });
      createBot(world.host.db, { id: "bot-2", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] }, iso(START));
      createTeam(world.host.db, { id: "team-1", title: "Launch", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, iso(START));
      insertSuggestionRow(world, {
        id: "rs-team-post",
        conversation: "team-1",
        after_seq: 99,
        text: "베타 올려",
        cuts: [5],
        shown_at: iso(START),
      });
      const sent = put(world, "user", "베타 올려", { conversation: "team-1" });
      expect(world.host.db.prepare("SELECT outcome, message_id FROM reply_suggestions WHERE id = 'rs-team-post'").get()).toEqual({
        outcome: "matched",
        message_id: sent.id,
      });
    }
    {
      const world = seed({ fast: false });
      createBot(world.host.db, { id: "bot-2", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] }, iso(START));
      createTeam(world.host.db, { id: "team-1", title: "Launch", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, iso(START));
      const seat = seatOf(world.host.db, "team-1", "bot-2", iso(START));
      insertSuggestionRow(world, {
        id: "rs-team-seat",
        conversation: "team-1",
        after_seq: 99,
        text: "베타 올려",
        cuts: [5],
        shown_at: iso(START),
      });
      put(world, "assistant", "New answer", { conversation: seat, authorBotId: "bot-2" });
      expect(world.host.db.prepare("SELECT outcome, message_id FROM reply_suggestions WHERE id = 'rs-team-seat'").get()).toEqual({
        outcome: "ignored",
        message_id: null,
      });
    }
  });

  it("keeps the first person message and ends an open row on a new bot answer with no message", () => {
    {
      const world = seed({ fast: false });
      insertSuggestionRow(world, {
        id: "rs-first",
        after_seq: 0,
        text: "베타 올려",
        cuts: [5],
        shown_at: iso(START),
        used_at: iso(START),
      });
      const first = put(world, "user", "베타 올려");
      expect(world.host.db.prepare("SELECT outcome, message_id FROM reply_suggestions WHERE id = 'rs-first'").get()).toEqual({
        outcome: "accepted",
        message_id: first.id,
      });
      put(world, "user", "Later message");
      expect(world.host.db.prepare("SELECT outcome, message_id FROM reply_suggestions WHERE id = 'rs-first'").get()).toEqual({
        outcome: "accepted",
        message_id: first.id,
      });
    }
    const cases: readonly {
      readonly facts: { readonly shown?: boolean; readonly used?: boolean; readonly dismissed?: boolean };
      readonly outcome: SuggestionOutcome;
    }[] = [
      { facts: { shown: true, used: true }, outcome: "edited" },
      { facts: { shown: true }, outcome: "ignored" },
      { facts: { shown: true, dismissed: true }, outcome: "dismissed" },
      { facts: {}, outcome: "unseen" },
    ];
    for (const item of cases) {
      const world = seed({ fast: false });
      const at = iso(world.clock);
      insertSuggestionRow(world, {
        id: "rs-bot",
        after_seq: 0,
        text: "베타 올려",
        cuts: [5],
        shown_at: item.facts.shown === true ? at : null,
        used_at: item.facts.used === true ? at : null,
        dismissed_at: item.facts.dismissed === true ? at : null,
      });
      put(world, "assistant", "New answer");
      expect(world.host.db.prepare("SELECT outcome, message_id FROM reply_suggestions WHERE id = 'rs-bot'").get(), item.outcome).toEqual({
        outcome: item.outcome,
        message_id: null,
      });
    }
  });
});

describe("suggestion thresholds", () => {
  it("uses the base threshold for fewer than 10 rows", () => {
    const history = learningHistory("go", Array<SuggestionOutcome>(9).fill("ignored"));
    expect(thresholdFromHistory(history, "go", 0, new Date(START + 60_000))).toBe(BASE_CONFIDENCE);
  });

  it("applies each rate boundary from the spec", () => {
    const now = new Date(START + 60_000);
    const boundary = (outcomes: readonly SuggestionOutcome[]): number =>
      thresholdFromHistory(learningHistory("go", outcomes), "go", 0, now);
    expect(boundary(["accepted", ...Array<SuggestionOutcome>(9).fill("ignored")])).toBe(0.85);
    expect(boundary([...Array<SuggestionOutcome>(2).fill("accepted"), ...Array<SuggestionOutcome>(8).fill("ignored")])).toBe(BASE_CONFIDENCE);
    expect(boundary([...Array<SuggestionOutcome>(6).fill("accepted"), ...Array<SuggestionOutcome>(4).fill("ignored")])).toBe(BASE_CONFIDENCE);
    expect(boundary([...Array<SuggestionOutcome>(7).fill("accepted"), ...Array<SuggestionOutcome>(3).fill("ignored")])).toBe(0.65);
    expect(boundary([...Array<SuggestionOutcome>(2).fill("edited"), ...Array<SuggestionOutcome>(8).fill("ignored")])).toBe(0.85);
    expect(boundary([...Array<SuggestionOutcome>(3).fill("matched"), ...Array<SuggestionOutcome>(7).fill("ignored")])).toBe(BASE_CONFIDENCE);
  });

  it("uses only the last 40 outcomes of that kind and ignores unseen rows", () => {
    const now = new Date(START + 600_000);
    const older = learningHistory("go", Array<SuggestionOutcome>(10).fill("accepted"), START);
    const newer = learningHistory("go", Array<SuggestionOutcome>(40).fill("ignored"), START + 100_000);
    expect(thresholdFromHistory([...newer, ...older], "go", 0, now)).toBe(Number.POSITIVE_INFINITY);
    const choices = learningHistory("choice", Array<SuggestionOutcome>(10).fill("accepted"), START + 200_000);
    const unseen = learningHistory("go", Array<SuggestionOutcome>(40).fill("unseen"), START + 300_000);
    expect(thresholdFromHistory([...unseen, ...choices], "go", 0, now)).toBe(BASE_CONFIDENCE);
  });

  it("turns a kind off for 7 days and then probes 1 in 5 answers", () => {
    const rows = learningHistory("go", Array<SuggestionOutcome>(10).fill("ignored"));
    const newest = Date.parse(rows.at(-1)?.createdAt ?? "");
    expect(thresholdFromHistory(rows, "go", 0, new Date(newest + 6 * 24 * 60 * 60 * 1000))).toBe(Number.POSITIVE_INFINITY);
    const probeTime = new Date(newest + 7 * 24 * 60 * 60 * 1000);
    const thresholds = [0, 1, 2, 3, 4].map((after) => thresholdFromHistory(rows, "go", after, probeTime));
    expect(thresholds.filter((value) => value === BASE_CONFIDENCE)).toHaveLength(1);
    expect(thresholds.filter((value) => value === Number.POSITIVE_INFINITY)).toHaveLength(4);
  });

  it("uses the learned threshold for the answer kind", async () => {
    {
      const world = seed({ fast: true });
      const after = seedFiveOwnThenAnswer(world, "Pick one");
      seedLearning(world, "choice", Array<SuggestionOutcome>(10).fill("ignored").map((outcome, index) => ({
        kind: "choice",
        outcome: index === 0 ? "accepted" : outcome,
        createdAt: iso(START + index * 1000),
      })));
      world.answer = JSON.stringify({ reply: "go", cuts: [2], kind: "choice", confidence: 0.8 });
      expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
      expect(world.host.db.prepare("SELECT text, kind, confidence FROM reply_suggestions WHERE after_seq = ?").get(after)).toEqual({
        text: null,
        kind: "choice",
        confidence: 0.8,
      });
    }
    {
      const world = seed({ fast: true });
      const after = seedFiveOwnThenAnswer(world, "Ready?");
      seedLearning(world, "go", Array<SuggestionOutcome>(10).fill("accepted").map((outcome, index) => ({
        kind: "go",
        outcome,
        createdAt: iso(START + index * 1000),
      })));
      world.answer = JSON.stringify({ reply: "go", cuts: [2], kind: "go", confidence: 0.67 });
      const result = await readReplySuggestion(world.host, { conversation: world.conversation, after });
      expect(result.suggestion?.text).toBe("go");
    }
  });
});

describe("cost backoff", () => {
  const rows = (outcomes: readonly SuggestionOutcome[]): LearningRow[] =>
    outcomes.map((outcome, index) => ({ kind: "choice", outcome, createdAt: iso(START + index * 1000) }));

  it("skips 3 of 4 answers when the last 20 shown suggestions have a rate under 0.05", () => {
    const ignored = rows(Array<SuggestionOutcome>(20).fill("ignored"));
    expect(backoffFromHistory(ignored, 6)).toBe(true);
    expect(backoffFromHistory(ignored, 8)).toBe(false);
    expect(backoffFromHistory(rows(Array<SuggestionOutcome>(19).fill("ignored")), 6)).toBe(false);
    expect(backoffFromHistory(rows(["accepted", ...Array<SuggestionOutcome>(19).fill("ignored")]), 6)).toBe(false);
    expect(backoffFromHistory(rows(["edited", ...Array<SuggestionOutcome>(19).fill("ignored")]), 6)).toBe(true);
    const older = [
      ...rows(Array<SuggestionOutcome>(5).fill("accepted")).map((row, index) => ({ ...row, createdAt: iso(START + index * 1000) })),
      ...rows(Array<SuggestionOutcome>(20).fill("ignored")).map((row, index) => ({ ...row, createdAt: iso(START + 100_000 + index * 1000) })),
    ];
    expect(backoffFromHistory(older, 6)).toBe(true);
  });

  it("stores a null row without a call or usage, and asks on the 1-in-4 answer", async () => {
    {
      const world = seed({ fast: true });
      seedLearning(world, "choice", rows(Array<SuggestionOutcome>(20).fill("ignored")));
      const after = seedFiveOwnThenAnswer(world, "Ready?");
      world.answer = GO_REPLY;
      expect(await readReplySuggestion(world.host, { conversation: world.conversation, after })).toEqual({ suggestion: null });
      expect(world.requests).toHaveLength(0);
      expect(world.host.db.prepare("SELECT text, cuts, kind, confidence FROM reply_suggestions WHERE after_seq = ?").get(after)).toEqual({
        text: null,
        cuts: null,
        kind: null,
        confidence: null,
      });
      expect(world.host.db.prepare("SELECT count(*) AS n FROM model_usage").get()).toEqual({ n: 0 });
    }
    {
      const world = seed({ fast: true });
      seedLearning(world, "choice", rows(Array<SuggestionOutcome>(20).fill("ignored")));
      const after = seedFewOwnThenAnswer(world, "Ready?", 7);
      world.answer = GO_REPLY;
      const result = await readReplySuggestion(world.host, { conversation: world.conversation, after });
      expect(after % 4).toBe(0);
      expect(world.requests).toHaveLength(1);
      expect(result.suggestion?.text).toBe("베타 올려");
    }
    {
      const world = seed({ fast: true });
      seedLearning(world, "choice", rows(["accepted", ...Array<SuggestionOutcome>(19).fill("ignored")]));
      const after = seedFiveOwnThenAnswer(world, "Ready?");
      world.answer = GO_REPLY;
      const result = await readReplySuggestion(world.host, { conversation: world.conversation, after });
      expect(world.requests).toHaveLength(1);
      expect(result.suggestion?.text).toBe("베타 올려");
    }
  });
});

describe("suggestion text pruning", () => {
  it("clears text older than 30 days and keeps the learning counts", () => {
    const world = seed({ fast: false });
    const now = new Date(START + 40 * 24 * 60 * 60 * 1000);
    for (let index = 0; index < 10; index += 1) {
      insertSuggestionRow(world, {
        id: `rs-old-${String(index)}`,
        after_seq: 100 + index,
        text: "Old text",
        cuts: [8],
        kind: "go",
        confidence: 0.9,
        outcome: "accepted",
        shown_at: iso(START),
        created_at: iso(START + index),
      });
    }
    insertSuggestionRow(world, {
      id: "rs-young",
      after_seq: 200,
      text: "New text",
      cuts: [8],
      kind: "go",
      confidence: 0.8,
      outcome: "accepted",
      shown_at: iso(START + 20 * 24 * 60 * 60 * 1000),
      created_at: iso(START + 20 * 24 * 60 * 60 * 1000),
    });
    expect(pruneReplySuggestionText(world.host.db, now)).toBe(10);
    expect(
      world.host.db.prepare("SELECT text, cuts, kind, confidence, outcome, created_at FROM reply_suggestions WHERE id = 'rs-old-0'").get(),
    ).toEqual({
      text: null,
      cuts: null,
      kind: "go",
      confidence: 0.9,
      outcome: "accepted",
      created_at: iso(START),
    });
    expect(world.host.db.prepare("SELECT text, cuts FROM reply_suggestions WHERE id = 'rs-young'").get()).toEqual({
      text: "New text",
      cuts: "[8]",
    });
    expect(
      thresholdFromHistory(
        [
          ...Array<SuggestionOutcome>(10).fill("accepted").map((outcome, index) => ({
            kind: "go" as const,
            outcome,
            createdAt: iso(START + index),
          })),
        ],
        "go",
        0,
        now,
      ),
    ).toBe(0.65);
  });
});

function learningHistory(
  kind: LearningRow["kind"],
  outcomes: readonly SuggestionOutcome[],
  start = START,
): LearningRow[] {
  return outcomes.map((outcome, index) => ({ kind, outcome, createdAt: iso(start + index * 1000) }));
}

function insertSuggestionRow(
  world: World,
  input: {
    readonly id: string;
    readonly conversation?: string;
    readonly after_seq: number;
    readonly text?: string | null;
    readonly cuts?: readonly number[] | null;
    readonly kind?: string | null;
    readonly confidence?: number | null;
    readonly shown_at?: string | null;
    readonly used_at?: string | null;
    readonly dismissed_at?: string | null;
    readonly outcome?: string | null;
    readonly message_id?: string | null;
    readonly created_at?: string;
  },
): void {
  world.host.db
    .prepare(
      `INSERT INTO reply_suggestions (
        id, conversation_id, after_seq, bot_id, text, cuts, kind, confidence, shown_at, used_at, dismissed_at, outcome, message_id, created_at
      ) VALUES (?, ?, ?, 'bot-1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.conversation ?? world.conversation,
      input.after_seq,
      input.text ?? null,
      input.cuts === undefined || input.cuts === null ? null : JSON.stringify(input.cuts),
      input.kind ?? "go",
      input.confidence ?? 0.9,
      input.shown_at ?? null,
      input.used_at ?? null,
      input.dismissed_at ?? null,
      input.outcome ?? null,
      input.message_id ?? null,
      input.created_at ?? iso(world.clock),
    );
}

function seedLearning(world: World, _kind: string, rowsToInsert: readonly LearningRow[]): void {
  rowsToInsert.forEach((row, index) => {
    const outcome = row.outcome;
    insertSuggestionRow(world, {
      id: `rs-seed-${String(index)}`,
      after_seq: 1000 + index,
      text: "seed",
      cuts: [4],
      kind: row.kind,
      confidence: 0.9,
      outcome,
      ...(outcome === "unseen" ? {} : { shown_at: row.createdAt }),
      ...(outcome === "accepted" || outcome === "edited" ? { used_at: row.createdAt } : {}),
      ...(outcome === "dismissed" ? { dismissed_at: row.createdAt } : {}),
      created_at: row.createdAt,
    });
  });
}
