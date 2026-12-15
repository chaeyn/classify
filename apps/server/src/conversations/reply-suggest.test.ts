import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { featureMissingText, supports } from "@chaeyn/maru-protocol";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { LoopHost } from "../loop/engine.js";
import { applyTaskUpdate } from "../models/tasks.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { Hub } from "../protocol/hub.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { updateSettings } from "../settings/settings.js";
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

describe("suggestion old peers", () => {
  it("lets an old peer that lacks the methods skip them and names the update", () => {
    expect(supports(["hello"], "conversation.suggestReply")).toBe(false);
    expect(supports(["hello"], "conversation.suggestReply.mark")).toBe(false);
    expect(featureMissingText({ side: "server", feature: "conversation.suggestReply" })).toBe(
      "This needs a newer Maru Server. Update Maru Server.",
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
      const body = world.answer;
      return (async function* () {
        await Promise.resolve();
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
