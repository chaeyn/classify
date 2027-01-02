import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { createBot, listBots } from "../bots/bots.js";
import { insertMessage, readConversationPage } from "../conversations/messages.js";
import { readTurnUsage } from "../usage/model-usage.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { Hub } from "../protocol/hub.js";
import type { FailureClass, ModelContent, ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { estimateTokens } from "./tokens.js";
import type { SecretStore } from "../secrets/store.js";
import { searchHistory } from "../tools/history.js";
import { provisionBotFolder } from "../bots/files.js";
import { readSoul } from "../bots/soul.js";
import { settleSoulWork } from "../bots/soul-fast.js";
import { applyTaskUpdate } from "../models/tasks.js";
import { updateSettings } from "../settings/settings.js";
import { SUMMARY_SECTIONS, compactTurn, type CompactRequest, type CompactTiming } from "./compact.js";
import { readTokenUsage } from "../usage/tokens.js";
import { FOLDING_STATUS, sendConversation, stopConversation, type LoopHost } from "./engine.js";

const NOW = "2026-01-02T03:04:05.000Z";
const SUMMARY = "Earlier turns covered the harbour.";
const SUMMARY_PREFACE = "Summarize this conversation so a different model can continue it.";
const ASK = "please reply with the word pong";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

describe("compaction", () => {
  it("summarizes once near the window and keeps the recent message for both models", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    insertWindow(db);
    const oldSeq = insertOld(db, conversationId);
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const host = makeHost(db, fallingBack(requests, summaries));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
    await settle(db, sent.turn);

    const chats = requests.filter((request) => !isSummary(request));
    expect(summaries.n).toBe(1);
    expect(chats).toHaveLength(2);
    for (const chat of chats) {
      expect(chat.system ?? "").toContain(SUMMARY);
      const user = chat.messages.find((message) => message.role === "user");
      expect(user).toEqual({ role: "user", text: ASK });
      expect(JSON.stringify(chat)).not.toContain("lighthouse-token");
    }
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.some((message) => message.kind === "user" && message.text.includes("lighthouse-token"))).toBe(true);
    const found = searchHistory(db, conversationId, "lighthouse-token", 5);
    expect(found.status).toBe("done");
    expect(found.text).toContain("lighthouse-token");
    const turn = page.turns.find((item) => item.id === sent.turn);
    expect(turn?.state).toBe("done");
    expect(turn?.attempts.at(-1)).toMatchObject({ model: "model-b", outcome: "answered" });
    expect(summaryRow(db, conversationId)).toEqual({
      context_summary: SUMMARY,
      summarized_through_seq: oldSeq,
    });
  });

  it("gives the compaction summary a 5-minute cache lifetime", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertWindow(db);
    insertOld(db, conversationId);
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const host = makeHost(db, pongs(requests, summaries));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-cache", text: ASK });
    await settle(db, sent.turn);
    const summary = requests.find(isSummary);
    expect(summary?.cacheTtl).toBe("5m");
  });

  it("reads the history again after a near-window fold leaves folded rows out of the request", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertWindow(db);
    const oldSeq = insertOld(db, conversationId);
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const host = makeHost(db, pongs(requests, summaries));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-fold", text: ASK });
    await settle(db, sent.turn);
    expect(summaries.n).toBe(1);
    expect(summaryRow(db, conversationId)).toEqual({ context_summary: SUMMARY, summarized_through_seq: oldSeq });
    const chat = requests.find((request) => !isSummary(request));
    expect(chat).toBeDefined();
    expect(JSON.stringify(chat)).not.toContain("lighthouse-token");
    expect(chat?.messages.find((message) => message.role === "user")).toEqual({ role: "user", text: ASK });
  });

  it("stores the summary call as a compaction row of the bot and of the turn", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertWindow(db);
    insertOld(db, conversationId);
    const host = makeHost(db, {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) =>
        isSummary(request)
          ? events([{ type: "text", text: SUMMARY }, { type: "usage", input: 900, output: 40, cacheRead: null, cacheWrite: null }, done("end")])
          : events([{ type: "text", text: "pong" }, { type: "usage", input: 300, output: 2, cacheRead: 250, cacheWrite: 0 }, done("end")]),
      classify: () => failure("network", "stop", "failed"),
    });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
    await settle(db, sent.turn);

    expect(db.prepare("SELECT kind, turn_id, bot_id, conversation_id, model, input, output, cache_read FROM model_usage ORDER BY id").all()).toEqual([
      { kind: "compaction", turn_id: sent.turn, bot_id: "bot-1", conversation_id: conversationId, model: "model-a", input: 900, output: 40, cache_read: null },
      { kind: "chat", turn_id: sent.turn, bot_id: "bot-1", conversation_id: conversationId, model: "model-a", input: 300, output: 2, cache_read: 250 },
    ]);
    const turn = readConversationPage(db, { conversation: conversationId }).turns.find((item) => item.id === sent.turn);
    expect(turn?.usage).toEqual({ input: 1200, cacheRead: 250, cacheWrite: 0, output: 42, reports: 2 });
    const day = readTokenUsage(db, "2026-01-02T00:00:00.000Z", new Date(NOW)).rows;
    expect(day.map((row) => [row.kind, row.calls, row.input, row.output])).toEqual([
      ["compaction", 1, 900, 40],
      ["chat", 1, 300, 2],
    ]);
  });

  it("counts Korean text as one token per character, and English text as before", async () => {
    for (const [text, folds] of [
      ["가".repeat(1_800), 1],
      ["h".repeat(1_800), 0],
    ] as const) {
      const db = open();
      const { conversationId } = seedOne(db);
      db.prepare(
        `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
         VALUES ('acct-1', 'model-a', 'Model A', '[]', 2000, ?)`,
      ).run(NOW);
      insertMessage(db, {
        id: "old-long",
        conversationId,
        kind: "user",
        authorBotId: null,
        turnId: null,
        text,
        data: {},
        createdAt: NOW,
        unread: false,
      });
      const requests: ModelRequest[] = [];
      const summaries = { n: 0 };
      const provider: Provider = {
        wire: "messages",
        models: () => Promise.resolve({ models: [], builtIn: false }),
        stream: (request) => {
          requests.push(request);
          if (!isSummary(request)) return answer("pong");
          summaries.n += 1;
          return summaryAnswer();
        },
        classify: () => failure("network", "stop", "failed"),
      };
      const sent = sendConversation(makeHost(db, provider), { conversation: conversationId, id: "msg-1", text: ASK });
      await settle(db, sent.turn);
      expect(summaries.n).toBe(folds);
      const chat = requests.find((request) => !isSummary(request));
      expect((chat?.system ?? "").includes(SUMMARY)).toBe(folds === 1);
      expect(chat?.messages.length).toBe(folds === 1 ? 1 : 2);
    }
  });

  it("compacts once after context too long and retries the same model", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    const oldSeq = insertOld(db, conversationId);
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const host = makeHost(db, tooLongThenPong(requests, summaries));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
    await settle(db, sent.turn);

    const chats = requests.filter((request) => !isSummary(request));
    expect(summaries.n).toBe(1);
    expect(chats).toHaveLength(2);
    const second = chats[1];
    if (second === undefined) throw new Error("missing retry");
    expect(second.system ?? "").toContain(SUMMARY);
    const user = second.messages.find((message) => message.role === "user");
    expect(user).toEqual({ role: "user", text: ASK });
    expect(JSON.stringify(second)).not.toContain("lighthouse-token");
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.some((message) => message.kind === "user" && message.text.includes("lighthouse-token"))).toBe(true);
    expect(page.turns.find((item) => item.id === sent.turn)?.state).toBe("done");
    expect(summaryRow(db, conversationId)).toEqual({
      context_summary: SUMMARY,
      summarized_through_seq: oldSeq,
    });
  });

  it("proposes SOUL changes from the folded history after compaction", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    const dataDir = mkdtempSync(join(tmpdir(), "classify-compact-soul-"));
    try {
      await provisionBotFolder(dataDir, "bot-1", "Bot", "Do chores.");
      applyTaskUpdate(db, { tier: "fast", model: { account: "acct-1", model: "model-a" } });
      insertOld(db, conversationId);
      const requests: ModelRequest[] = [];
      const base = tooLongThenPong(requests, { n: 0 });
      const provider: Provider = {
        ...base,
        stream: (request) =>
          (request.system ?? "").startsWith("You keep a bot's SOUL current")
            ? answer(JSON.stringify({ proposals: [{ section: "outputs", text: "- Reports go in the reports folder." }] }))
            : base.stream(request, accountFor(), { fetch: () => Promise.reject(new Error("no")) }),
      };
      const host = { ...makeHost(db, provider), dataDir };
      const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
      await settle(db, sent.turn);
      await settleSoulWork();
      const soul = readSoul({ db, hub: host.hub, now: host.now, dataDir }, "bot-1");
      expect(soul.sections.outputs).toBe("- Reports go in the reports folder.");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const http = { id: "acct-1", baseUrl: "https://example.test/v1", apiKey: "test-key" } as const;
  it.each<readonly [string, ProviderAccount]>([
    ["messages", { ...http, provider: "anthropic", wire: "messages" }],
    ["responses", { ...http, provider: "openai", wire: "responses" }],
    ["chat-completions", { ...http, provider: "openai-compatible", wire: "chat-completions" }],
    ["agent (Claude Agent SDK)", { id: "acct-1", provider: "claude", wire: "agent", sdk: { apiKey: "test-key" } }],
    ["agent (Antigravity)", { id: "acct-1", provider: "antigravity", wire: "agent" }],
  ])(
    "folds a history over the history budget on the %s wire although the model window is far larger",
    async (_wire, account) => {
      const db = open();
      const { conversationId } = seedOne(db);
      insertModelWindow(db, 1_000_000);
      updateSettings(db, { key: "budget-1", historyTokens: 10_000 }, NOW);
      for (let index = 1; index <= 6; index += 1) insertUser(db, conversationId, `exchange-${String(index)} ${"h".repeat(8_000)}`);
      const requests: ModelRequest[] = [];
      const summaries = { n: 0 };
      const host = makeHost(db, pongs(requests, summaries), account);

      const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
      await settle(db, first.turn);
      expect(summaries.n).toBe(1);
      const chat = requests.filter((request) => !isSummary(request)).at(-1);
      const sent = JSON.stringify(chat?.messages ?? []);
      expect(chat?.system ?? "").toContain(SUMMARY);
      expect(sent).toContain("exchange-6");
      expect(sent).toContain("exchange-5");
      expect(sent).not.toContain("exchange-4");
      expect(sent.length).toBeLessThan(10_000 * 4);

      const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "and again" });
      await settle(db, second.turn);
      expect(summaries.n).toBe(1);
    },
  );

  it("folds at the default history budget of 160,000 tokens on a 1,000,000-token model", async () => {
    for (const [chars, folds] of [
      [150_000 * 4, false],
      [170_000 * 4, true],
    ] as const) {
      const db = open();
      const { conversationId } = seedOne(db);
      insertModelWindow(db, 1_000_000);
      for (let index = 1; index <= 4; index += 1) insertUser(db, conversationId, `part-${String(index)} ${"h".repeat(chars / 4)}`);
      const requests: ModelRequest[] = [];
      const summaries = { n: 0 };
      const sent = sendConversation(makeHost(db, pongs(requests, summaries)), { conversation: conversationId, id: "msg-1", text: ASK });
      await settle(db, sent.turn);
      expect(summaries.n > 0).toBe(folds);
      expect((summaryRow(db, conversationId) as { context_summary: string | null }).context_summary !== null).toBe(folds);
    }
  });

  it.each([
    [46_000, null, false],
    [50_000, null, true],
    [50_000, 160_000, false],
    [50_000, 60_000, false],
  ] as const)("uses the foreground ChatGPT budget for %i tokens with setting %s", async (size, setting, folds) => {
    const db = open();
    const { conversationId } = seedOne(db);
    db.prepare("UPDATE accounts SET kind = 'chatgpt', provider = 'openai' WHERE id = 'acct-1'").run();
    insertAccount(db, "acct-2", "Fast");
    applyTaskUpdate(db, { tier: "fast", model: { account: "acct-2", model: "model-b" } });
    if (setting !== null) updateSettings(db, { key: "budget", historyTokens: setting }, NOW);
    for (let index = 0; index < 10; index += 1) insertUser(db, conversationId, `part-${String(index)} ${"h".repeat(size * 4 / 10)}`);
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const host = makeHost(db, pongs(requests, summaries), { ...http, wire: "responses", provider: "openai", plan: true });
    const first = sendConversation(host, { conversation: conversationId, id: "msg-budget", text: ASK });
    await settle(db, first.turn);
    const chat = requests.find((request) => !isSummary(request));
    expect(chat?.historyLength).toBe(chat?.messages.length);
    expect(chat?.messages.at(-1)).toMatchObject({ text: ASK });
    const sent = JSON.stringify(chat?.messages);
    expect(sent).toContain("part-9");
    expect(sent.includes("part-0")).toBe(!folds);
    expect(summaries.n > 0).toBe(folds);
    if (folds) {
      expect(requests.find(isSummary)?.model).toBe("model-b");
      expect(chat?.system).toContain(SUMMARY);
      expect(searchHistory(db, conversationId, "part-0", 5).text).toContain("part-0");
      const before = summaries.n;
      const second = sendConversation(host, { conversation: conversationId, id: "again", text: "continue" });
      await settle(db, second.turn);
      expect(summaries.n).toBe(before);
    }
  });

  it("counts tool call arguments toward the history budget", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    updateSettings(db, { key: "budget-tools", historyTokens: 10_000 }, NOW);
    insertUser(db, conversationId, "Earlier note.");
    for (let index = 0; index < 3; index += 1) {
      insertMessage(db, {
        id: `old-tool-${String(index)}`,
        conversationId,
        kind: "step",
        authorBotId: "bot-1",
        turnId: null,
        text: "ran",
        data: {
          tool: "shell",
          status: "done",
          summary: "ran",
          narration: null,
          callId: `call-${String(index)}`,
          arguments: `{"command":"echo ${"a".repeat(16_000)}"}`,
          batch: `batch-${String(index)}`,
          result: "ok",
        },
        createdAt: NOW,
        unread: false,
      });
    }
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const sent = sendConversation(makeHost(db, pongs(requests, summaries)), { conversation: conversationId, id: "msg-tools", text: ASK });
    await settle(db, sent.turn);

    expect(summaries.n).toBeGreaterThan(0);
    const chat = requests.filter((request) => !isSummary(request)).at(-1);
    expect(chat).toBeDefined();
    expect(estimateTokens(chat?.system ?? "") + contentTokens(chat?.messages ?? [])).toBeLessThanOrEqual(10_000);
    expect(chat?.messages.at(-1)).toEqual({ role: "user", text: ASK });
    expect(JSON.stringify(chat)).not.toContain("Earlier note.");
  });

  it("reads every folded message in chunks and merges them into the fixed template", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertUser(db, conversationId, `first fact-early-harbour ${"h".repeat(100_000)}`);
    for (let index = 2; index <= 4; index += 1) insertUser(db, conversationId, `filler-${String(index)} ${"h".repeat(100_000)}`);
    insertUser(db, conversationId, "last fact-late-lantern");
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const sent = sendConversation(makeHost(db, tooLongThenTemplate(requests, summaries)), {
      conversation: conversationId,
      id: "msg-1",
      text: ASK,
    });
    await settle(db, sent.turn);

    const calls = requests.filter(isSummary);
    expect(calls.length).toBeGreaterThan(2);
    for (const call of calls) {
      expect(call.maxTokens).toBeGreaterThanOrEqual(1024);
      expect(call.maxTokens).toBeLessThanOrEqual(4096);
      expect(call.messages.map((message) => message.text).join("").length).toBeLessThanOrEqual(120_000);
    }
    const folded = calls.map((call) => JSON.stringify(call.messages)).join("");
    expect(folded).toContain("fact-early-harbour");
    expect(folded).toContain("fact-late-lantern");
    const stored = summaryRow(db, conversationId) as { context_summary: string };
    expect(stored.context_summary).toContain("fact-early-harbour");
    expect(stored.context_summary).toContain("fact-late-lantern");
    expect(headings(stored.context_summary)).toEqual(SUMMARY_SECTIONS.map((section) => `## ${section}`));
    expect(headings(calls[0]?.system ?? "")).toEqual(SUMMARY_SECTIONS.map((section) => `## ${section}`));
    expect(readTurnUsage(db, sent.turn)).toMatchObject({ reports: calls.length, input: calls.length * 100, output: calls.length * 10 });
  });

  it("starts the reply within the wait budget on a 300,000-token history and finishes the fold in the background", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertModelWindow(db, 1_000_000);
    insertUser(db, conversationId, `row-1 fact-early-harbour ${"h".repeat(120_000)}`);
    for (let index = 2; index <= 7; index += 1) insertUser(db, conversationId, `row-${String(index)} ${"h".repeat(120_000)}`);
    insertUser(db, conversationId, `row-8 fact-late-lantern ${"h".repeat(120_000)}`);
    for (let index = 9; index <= 10; index += 1) insertUser(db, conversationId, `row-${String(index)} ${"h".repeat(120_000)}`);
    const calls = { started: 0, finished: 0, running: 0, most: 0 };
    const seen: { chatWhilePending: boolean | null; foldStatus: unknown[]; chatStatus: unknown } = {
      chatWhilePending: null,
      foldStatus: [],
      chatStatus: undefined,
    };
    const statusOf = (): unknown => db.prepare("SELECT status_text FROM turns WHERE status = 'running'").get()?.status_text;
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        if (!isSummary(request)) {
          seen.chatWhilePending = calls.finished < calls.started;
          seen.chatStatus = statusOf();
          return answer("pong");
        }
        seen.foldStatus.push(statusOf());
        calls.started += 1;
        calls.running += 1;
        calls.most = Math.max(calls.most, calls.running);
        return delayed(100, templateEvents(request), () => {
          calls.running -= 1;
          calls.finished += 1;
        });
      },
      classify: () => failure("network", "stop", "failed"),
    };
    const host = { ...makeHost(db, provider), compactTiming: { waitMs: 20, callMs: 5_000 } };
    const started = Date.now();
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
    await settle(db, sent.turn);

    expect(Date.now() - started).toBeLessThan(1_000);
    expect(turnState(db, conversationId, sent.turn)).toBe("done");
    expect(seen.chatWhilePending).toBe(true);
    expect(seen.chatStatus).toBeNull();
    expect(seen.foldStatus[0]).toBe(FOLDING_STATUS);
    const stored = await storedSummary(db, conversationId);
    expect(stored).toContain("fact-early-harbour");
    expect(stored).toContain("fact-late-lantern");
    expect(headings(stored)).toEqual(SUMMARY_SECTIONS.map((section) => `## ${section}`));
    expect(calls.most).toBe(3);
  });

  it("keeps folding after the person stops the turn, so the next turn does not start over", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    updateSettings(db, { key: "budget-1", historyTokens: 10_000 }, NOW);
    insertFolds(db, conversationId);
    const release = gate();
    const sources: string[] = [];
    const provider = summarizing(sources, (request) => delayedUntil(release.opened, templateEvents(request)));
    const host = makeHost(db, provider);
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
    await until(() => sources.length > 0);
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    await settle(db, first.turn);
    expect(turnState(db, conversationId, first.turn)).toBe("stopped");

    release.open();
    const stored = await storedSummary(db, conversationId);
    expect(stored).toContain("fact-early-harbour");
    const calls = sources.length;
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: ASK });
    await settle(db, second.turn);
    expect(turnState(db, conversationId, second.turn)).toBe("done");
    expect(sources).toHaveLength(calls);
  });

  it("reuses the chunk summaries of a failed fold on the next turn", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    updateSettings(db, { key: "budget-1", historyTokens: 10_000 }, NOW);
    insertFolds(db, conversationId);
    const sources: string[] = [];
    let failed = false;
    const provider = summarizing(sources, (request) => {
      if (!failed && JSON.stringify(request.messages).includes("filler-3")) {
        failed = true;
        return events([done("error")]);
      }
      return templateEvents(request);
    });
    const host = makeHost(db, provider);
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
    await settle(db, first.turn);
    expect(turnState(db, conversationId, first.turn)).toBe("done");
    expect(summaryRow(db, conversationId)).toEqual({ context_summary: null, summarized_through_seq: null });
    const firstCalls = sources.length;

    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: ASK });
    await settle(db, second.turn);
    const again = sources.slice(firstCalls);
    expect(again.filter((source) => source.includes("filler-3"))).toHaveLength(1);
    expect(again.some((source) => source.includes("fact-early-harbour") && !source.startsWith("##"))).toBe(false);
    const stored = await storedSummary(db, conversationId);
    expect(stored).toContain("fact-early-harbour");
    expect(db.prepare("SELECT COUNT(*) AS n FROM summary_chunks").get()).toEqual({ n: 0 });
  });

  it("ends a hung summary call at its time limit", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    updateSettings(db, { key: "budget-1", historyTokens: 10_000 }, NOW);
    insertFolds(db, conversationId);
    const sources: string[] = [];
    let hang = true;
    const provider = summarizing(sources, (request) => (hang ? never() : templateEvents(request)));
    const host = { ...makeHost(db, provider), compactTiming: { waitMs: 20, callMs: 100 } satisfies CompactTiming };
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
    await settle(db, first.turn);
    expect(turnState(db, conversationId, first.turn)).toBe("done");

    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    hang = false;
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: ASK });
    await settle(db, second.turn);
    expect(await storedSummary(db, conversationId)).toContain("fact-early-harbour");
  });

  it("answers a too-long chat from a summary of the newest folded text and replaces it when the full fold ends", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertFolds(db, conversationId);
    const release = gate();
    let chats = 0;
    const requests: ModelRequest[] = [];
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        requests.push(request);
        if (isSummary(request)) {
          const source = JSON.stringify(request.messages);
          if (source.includes("Older text was omitted")) return answer("tail summary fact-late-lantern");
          return delayedUntil(release.opened, templateEvents(request));
        }
        chats += 1;
        return chats === 1 ? events([done("context_window")]) : answer("pong");
      },
      classify: (error) =>
        isPlainObject(error) && error.stop === "context_window"
          ? failure("context_too_long", "compact", "too long")
          : failure("network", "stop", "failed"),
    };
    const host = { ...makeHost(db, provider), compactTiming: { waitMs: 20, callMs: 5_000 } };
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: ASK });
    await settle(db, sent.turn);

    expect(turnState(db, conversationId, sent.turn)).toBe("done");
    const retry = requests.filter((request) => !isSummary(request)).at(-1);
    expect(retry?.system ?? "").toContain("tail summary fact-late-lantern");
    expect(JSON.stringify(retry?.messages ?? [])).not.toContain("filler-3");

    release.open();
    await until(() => (summaryRow(db, conversationId) as { context_summary: string }).context_summary.includes("## Goals"));
    expect((summaryRow(db, conversationId) as { context_summary: string }).context_summary).toContain("fact-early-harbour");
  });

  it("does not summarize a one-message conversation that is already too long", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const host = makeHost(db, alwaysTooLong(requests, summaries));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);

    expect(summaries.n).toBe(0);
    expect(requests.some((request) => isSummary(request))).toBe(false);
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.turns.find((item) => item.id === sent.turn)?.state).toBe("error");
    expect(page.messages.some((message) => message.kind === "user" && message.text === "hi")).toBe(true);
    expect(summaryRow(db, conversationId)).toEqual({ context_summary: null, summarized_through_seq: null });
  });

  it("does not forward the fast tier effort to compaction summary requests", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertModelWindow(db, 1_000_000);
    applyTaskUpdate(db, { tier: "fast", model: { account: "acct-1", model: "model-a" }, effort: "medium" });
    updateSettings(db, { key: "budget-effort", historyTokens: 10_000 }, NOW);
    for (let index = 1; index <= 6; index += 1) {
      insertUser(db, conversationId, `effort-${String(index)} ${"h".repeat(8_000)}`);
    }
    const requests: ModelRequest[] = [];
    const summaries = { n: 0 };
    const sent = sendConversation(makeHost(db, pongs(requests, summaries)), {
      conversation: conversationId,
      id: "msg-effort",
      text: ASK,
    });
    await settle(db, sent.turn);

    expect(summaries.n).toBe(1);
    const summary = requests.find(isSummary);
    expect(summary).toBeDefined();
    expect(summary?.effort).toBeUndefined();
  });

  it("retries an empty max_tokens summary once with a larger budget", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertWindow(db);
    const oldSeq = insertOld(db, conversationId);
    const requests: ModelRequest[] = [];
    let summaryCalls = 0;
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        requests.push(request);
        if (!isSummary(request)) return answer("pong");
        summaryCalls += 1;
        return summaryCalls === 1 ? events([done("max_tokens")]) : summaryAnswer();
      },
      classify: () => failure("network", "stop", "failed"),
    };
    const sent = sendConversation(makeHost(db, provider), { conversation: conversationId, id: "msg-retry", text: ASK });
    await settle(db, sent.turn);

    expect(summaryCalls).toBe(2);
    expect(requests.filter(isSummary).map((request) => request.maxTokens)).toEqual([1024, 16_384]);
    expect(summaryRow(db, conversationId)).toEqual({ context_summary: SUMMARY, summarized_through_seq: oldSeq });
  });

  it("keeps a timed-out ChatGPT window through failure, retry and cooldown without advancing the summary", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    db.prepare("UPDATE accounts SET kind = 'chatgpt', provider = 'openai' WHERE id = 'acct-1'").run();
    insertAccount(db, "acct-2", "Fast");
    updateSettings(db, { key: "budget", historyTokens: 10_000 }, NOW);
    insertUser(db, conversationId, `old lighthouse-token ${"h".repeat(40_000)}`);
    insertUser(db, conversationId, `recent ${"r".repeat(16_000)}`);
    const release = gate();
    let calls = 0;
    let clock = Date.parse(NOW);
    const provider = summarizing([], () => {
      calls += 1;
      if (calls === 1) return delayedUntil(release.opened, events([done("error")]));
      return calls === 2 ? events([done("error")]) : summaryAnswer();
    });
    const call = () => compactTurn({
      ...directRequest(db, conversationId, provider, { now: () => new Date(clock), timing: { waitMs: 20, callMs: 5_000 } }),
      account: "acct-2",
      foreground: { account: "acct-1", model: "model-a" },
    });
    const first = await call();
    expect(first.rows?.map((row) => row.message.id)).toEqual(["old-recent"]);
    expect(first.notice).toContain("searchable with history");
    release.open();
    await new Promise<void>((resolve) => setImmediate(resolve));
    insertUser(db, conversationId, `added ${"a".repeat(6_000)}`);
    for (let i = 0; i < 2; i += 1) {
      const next = await call();
      expect(next.rows?.map((row) => row.message.id)).toEqual(["old-recent", "old-added"]);
    }
    expect(calls).toBe(2);
    expect(summaryRow(db, conversationId)).toMatchObject({ summarized_through_seq: null });
    expect(searchHistory(db, conversationId, "lighthouse-token", 5).text).toContain("lighthouse-token");
    const other = await compactTurn({ ...directRequest(db, conversationId, provider), account: "acct-2" });
    expect(other.rows).toHaveLength(3);
    insertUser(db, conversationId, `newest ${"z".repeat(18_500)}`);
    expect((await call()).rows?.map((row) => row.message.id)).toEqual(["old-newest"]);
    expect(calls).toBe(2);
    clock += 60_000;
    expect((await call()).folded).toBe(true);
    expect(calls).toBe(3);
    expect(summaryRow(db, conversationId)).toMatchObject({ context_summary: SUMMARY });
  });

  it("returns full live rows when a near-window fold fails fast", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertWindow(db);
    insertOld(db, conversationId);
    const provider = failingSummaries();
    const result = await compactTurn(directRequest(db, conversationId, provider));

    expect(result.folded).toBe(false);
    expect(result.rows).toHaveLength(1);
    const row = result.rows?.[0];
    expect(row?.message.kind).toBe("user");
    if (row?.message.kind === "user") expect(row.message.text).toContain("lighthouse-token");
  });

  it("backs off repeated fold failures on near-window and resets after a fold succeeds", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertWindow(db);
    const oldSeq = insertOld(db, conversationId);
    const timing: CompactTiming = { waitMs: 30_000, callMs: 5_000, backoffBaseMs: 60_000, backoffMaxMs: 900_000 };
    let clock = Date.parse(NOW);
    let fail = true;
    let summaryCalls = 0;
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        if (!isSummary(request)) return answer("pong");
        summaryCalls += 1;
        return fail ? events([done("error")]) : summaryAnswer();
      },
      classify: () => failure("network", "stop", "failed"),
    };
    const call = (): ReturnType<typeof compactTurn> =>
      compactTurn(directRequest(db, conversationId, provider, { now: () => new Date(clock), timing }));

    const first = await call();
    expect(first.folded).toBe(false);
    expect(first.rows).toHaveLength(1);
    expect(summaryCalls).toBe(1);
    const second = await call();
    expect(second.folded).toBe(false);
    expect(summaryCalls).toBe(2);

    const started = Date.now();
    const skipped = await call();
    expect(skipped.folded).toBe(false);
    expect(skipped.rows).toHaveLength(1);
    expect(summaryCalls).toBe(2);
    expect(Date.now() - started).toBeLessThan(1_000);

    clock += 60_000 - 1;
    await call();
    expect(summaryCalls).toBe(2);
    clock += 1;
    fail = false;
    const recovered = await call();
    expect(recovered.folded).toBe(true);
    expect(summaryCalls).toBe(3);
    expect(summaryRow(db, conversationId)).toEqual({ context_summary: SUMMARY, summarized_through_seq: oldSeq });

    insertUser(db, conversationId, `later ${"h".repeat(4_000)}`);
    fail = true;
    const failedAgain = await call();
    expect(failedAgain.folded).toBe(false);
    expect(summaryCalls).toBe(4);
    fail = false;
    const retried = await call();
    expect(retried.folded).toBe(true);
    expect(summaryCalls).toBe(5);
  });

  it("compacts on too-long while a conversation is in near-window failure cooldown", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    insertWindow(db);
    const oldSeq = insertOld(db, conversationId);
    const timing: CompactTiming = { waitMs: 30_000, callMs: 5_000, backoffBaseMs: 60_000, backoffMaxMs: 900_000 };
    let fail = true;
    let summaryCalls = 0;
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        if (!isSummary(request)) return answer("pong");
        summaryCalls += 1;
        return fail ? events([done("error")]) : summaryAnswer();
      },
      classify: () => failure("network", "stop", "failed"),
    };
    const call = (reason: CompactRequest["reason"]) =>
      compactTurn(directRequest(db, conversationId, provider, { reason, timing }));

    await call("near-window");
    await call("near-window");
    expect(summaryCalls).toBe(2);
    const skipped = await call("near-window");
    expect(skipped.folded).toBe(false);
    expect(summaryCalls).toBe(2);

    fail = false;
    const emergency = await call("too-long");
    expect(emergency.folded).toBe(true);
    expect(summaryCalls).toBe(3);
    expect(summaryRow(db, conversationId)).toEqual({ context_summary: SUMMARY, summarized_through_seq: oldSeq });
  });

  it("caps concurrent summary calls per account across conversations", async () => {
    const db = open();
    insertAccount(db, "acct-1", "Work");
    createBot(db, { id: "bot-1", name: "Bot 1", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
    createBot(db, { id: "bot-2", name: "Bot 2", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
    updateSettings(db, { key: "budget-shared", historyTokens: 10_000 }, NOW);
    const rows = db
      .prepare("SELECT id, bot_id FROM conversations WHERE kind = 'main' ORDER BY bot_id")
      .all() as { readonly id: string; readonly bot_id: string }[];
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) insertLongHistory(db, row.id, `conv${String(index)}`);
    let running = 0;
    let most = 0;
    let total = 0;
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        if (!isSummary(request)) return answer("pong");
        total += 1;
        running += 1;
        most = Math.max(most, running);
        return delayed(40, summaryAnswer(), () => {
          running -= 1;
        });
      },
      classify: () => failure("network", "stop", "failed"),
    };
    const timing: CompactTiming = { waitMs: 30_000, callMs: 5_000 };
    const results = await Promise.all(
      rows.map((row) => compactTurn(directRequest(db, row.id, provider, { botId: row.bot_id, timing }))),
    );

    expect(total).toBeGreaterThan(6);
    expect(most).toBe(3);
    expect(results.map((result) => result.folded)).toEqual([true, true]);
    for (const row of rows) {
      expect((summaryRow(db, row.id) as { context_summary: string }).context_summary).toBe(SUMMARY);
    }
  });
});

function failingSummaries(): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => (isSummary(request) ? events([done("error")]) : answer("pong")),
    classify: () => failure("network", "stop", "failed"),
  };
}

function directRequest(
  db: DatabaseSync,
  conversationId: string,
  provider: Provider,
  options: {
    readonly now?: () => Date;
    readonly reason?: CompactRequest["reason"];
    readonly timing?: CompactTiming;
    readonly botId?: string;
  } = {},
): CompactRequest {
  return {
    conversationId,
    turnId: "turn-direct",
    botId: options.botId ?? "bot-1",
    now: options.now ?? (() => new Date(NOW)),
    account: "acct-1",
    model: "model-a",
    db,
    secrets: memorySecrets(),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    loadProvider: () => Promise.resolve({ provider, account: accountFor() }),
    signal: new AbortController().signal,
    reason: options.reason ?? "near-window",
    extraTokens: 0,
    ...(options.timing === undefined ? {} : { timing: options.timing }),
  };
}

function insertLongHistory(db: DatabaseSync, conversationId: string, tag: string): void {
  for (let index = 1; index <= 4; index += 1) {
    insertUser(db, conversationId, `${tag}-row-${String(index)} ${"h".repeat(100_000)}`);
  }
}

function insertFolds(db: DatabaseSync, conversationId: string): void {
  insertUser(db, conversationId, `first fact-early-harbour ${"h".repeat(100_000)}`);
  for (let index = 2; index <= 4; index += 1) insertUser(db, conversationId, `filler-${String(index)} ${"h".repeat(100_000)}`);
  insertUser(db, conversationId, `last fact-late-lantern ${"h".repeat(4_000)}`);
}

function summarizing(sources: string[], summary: (request: ModelRequest) => AsyncIterable<ModelEvent>): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      if (!isSummary(request)) return answer("pong");
      sources.push(request.messages.map((message) => message.text).join(""));
      return summary(request);
    },
    classify: () => failure("network", "stop", "failed"),
  };
}

function templateEvents(request: ModelRequest): AsyncIterable<ModelEvent> {
  const facts = [...new Set(JSON.stringify(request.messages).match(/fact-[a-z]+-[a-z]+/g) ?? [])];
  const text = SUMMARY_SECTIONS.map((section) =>
    section === "Names and ids" ? `## ${section}\n${facts.join(", ") || "None."}` : `## ${section}\nNone.`,
  ).join("\n");
  return events([{ type: "text", text }, done("end")]);
}

async function* delayed(ms: number, list: AsyncIterable<ModelEvent>, after: () => void): AsyncIterable<ModelEvent> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
  after();
  yield* list;
}

async function* delayedUntil(opened: Promise<void>, list: AsyncIterable<ModelEvent>): AsyncIterable<ModelEvent> {
  await opened;
  yield* list;
}

async function* never(): AsyncIterable<ModelEvent> {
  await new Promise<never>(() => undefined);
  yield done("end");
}

function gate(): { readonly open: () => void; readonly opened: Promise<void> } {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    open: () => {
      open();
    },
    opened,
  };
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition did not hold");
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
}

async function storedSummary(db: DatabaseSync, conversationId: string): Promise<string> {
  await until(() => (summaryRow(db, conversationId) as { context_summary: string | null }).context_summary !== null);
  return (summaryRow(db, conversationId) as { context_summary: string }).context_summary;
}

function turnState(db: DatabaseSync, conversationId: string, turnId: string): string | undefined {
  return readConversationPage(db, { conversation: conversationId }).turns.find((item) => item.id === turnId)?.state;
}

function fallingBack(requests: ModelRequest[], summaries: { n: number }): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      if (isSummary(request)) {
        summaries.n += 1;
        return summaryAnswer();
      }
      if (request.model === "model-a") throw new Error("denied");
      return answer("pong");
    },
    classify: () => failure("auth", "skip", "denied"),
  };
}

function tooLongThenPong(requests: ModelRequest[], summaries: { n: number }): Provider {
  let chats = 0;
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      if (isSummary(request)) {
        summaries.n += 1;
        return summaryAnswer();
      }
      chats += 1;
      if (chats === 1) return events([{ type: "text", text: "no" }, done("context_window")]);
      return answer("pong");
    },
    classify: (error) =>
      isPlainObject(error) && error.stop === "context_window"
        ? failure("context_too_long", "compact", "too long")
        : failure("network", "stop", "failed"),
  };
}

function alwaysTooLong(requests: ModelRequest[], summaries: { n: number }): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      if (isSummary(request)) {
        summaries.n += 1;
        return summaryAnswer();
      }
      return events([done("context_window")]);
    },
    classify: (error) =>
      isPlainObject(error) && error.stop === "context_window"
        ? failure("context_too_long", "compact", "too long")
        : failure("network", "stop", "failed"),
  };
}

function tooLongThenTemplate(requests: ModelRequest[], summaries: { n: number }): Provider {
  let chats = 0;
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      if (isSummary(request)) {
        summaries.n += 1;
        const facts = [...new Set(JSON.stringify(request.messages).match(/fact-[a-z]+-[a-z]+/g) ?? [])];
        const text = SUMMARY_SECTIONS.map((section) =>
          section === "Names and ids" ? `## ${section}\n${facts.join(", ") || "None."}` : `## ${section}\nNone.`,
        ).join("\n");
        return events([
          { type: "text", text },
          { type: "usage", input: 100, output: 10, cacheRead: null, cacheWrite: null },
          done("end"),
        ]);
      }
      chats += 1;
      if (chats === 1) return events([done("context_window")]);
      return answer("pong");
    },
    classify: (error) =>
      isPlainObject(error) && error.stop === "context_window"
        ? failure("context_too_long", "compact", "too long")
        : failure("network", "stop", "failed"),
  };
}

function headings(text: string): string[] {
  return text.split("\n").filter((line) => line.startsWith("## "));
}

function isSummary(request: ModelRequest): boolean {
  return (request.system ?? "").startsWith(SUMMARY_PREFACE);
}

function summaryAnswer(): AsyncIterable<ModelEvent> {
  return events([{ type: "text", text: SUMMARY }, done("end")]);
}

function answer(body: string): AsyncIterable<ModelEvent> {
  return events([{ type: "text", text: body }, done("end")]);
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          if (value === undefined) return Promise.resolve({ done: true, value: undefined });
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}

function failure(kind: FailureClass["failure"], action: FailureClass["action"], message: string): FailureClass {
  return { failure: kind, action, retryAfterSeconds: null, message };
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function insertAccount(db: DatabaseSync, id: string, label: string): void {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, 'anthropic', 'api-key', ?, NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run(id, label);
}

function seedPair(db: DatabaseSync): { conversationId: string } {
  insertAccount(db, "acct-1", "Work");
  insertAccount(db, "acct-2", "Backup");
  createBot(
    db,
    {
      id: "bot-1",
      name: "Bot",
      chain: [
        { account: "acct-1", model: "model-a" },
        { account: "acct-2", model: "model-b" },
      ],
    },
    NOW,
  );
  return conversationOf(db);
}

function seedOne(db: DatabaseSync): { conversationId: string } {
  insertAccount(db, "acct-1", "Work");
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  return conversationOf(db);
}

function conversationOf(db: DatabaseSync): { conversationId: string } {
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return { conversationId: conversation.id };
}

function insertWindow(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
     VALUES ('acct-1', 'model-a', 'Model A', '[]', 30, ?)`,
  ).run(NOW);
}

function insertOld(db: DatabaseSync, conversationId: string): number {
  const message = insertMessage(db, {
    id: "old-harbour",
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: `lighthouse-token ${"h".repeat(4_000)}`,
    data: {},
    createdAt: NOW,
    unread: false,
  });
  return message.seq;
}

function pongs(requests: ModelRequest[], summaries: { n: number }): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      if (!isSummary(request)) return answer("pong");
      summaries.n += 1;
      return summaryAnswer();
    },
    classify: () => failure("network", "stop", "failed"),
  };
}

function insertModelWindow(db: DatabaseSync, size: number): void {
  db.prepare(
    `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
     VALUES ('acct-1', 'model-a', 'Model A', '[]', ?, ?)`,
  ).run(size, NOW);
}

function insertUser(db: DatabaseSync, conversationId: string, text: string): void {
  insertMessage(db, {
    id: `old-${text.split(" ")[0] ?? ""}`,
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text,
    data: {},
    createdAt: NOW,
    unread: false,
  });
}

function makeHost(db: DatabaseSync, provider: Provider, account: ProviderAccount = accountFor()): LoopHost {
  return {
    db,
    hub: new Hub(db),
    secrets: memorySecrets(),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(NOW),
    loadProvider: () => Promise.resolve({ provider, account }),
    tools: [{ name: "search", description: "Look things up", parameters: { type: "object" } }],
  };
}

function accountFor(): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-key" };
}

function memorySecrets(): SecretStore {
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: () => Promise.resolve(),
    get: () => Promise.resolve(null),
    delete: () => Promise.resolve(),
    ids: () => Promise.resolve([]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function contentTokens(messages: readonly ModelContent[]): number {
  let total = 0;
  for (const message of messages) {
    total += estimateTokens(message.text);
    for (const call of message.role === "assistant" ? message.toolCalls ?? [] : []) {
      total += estimateTokens(`${call.name} ${call.arguments}`);
    }
  }
  return total;
}

function summaryRow(db: DatabaseSync, conversationId: string): unknown {
  return db.prepare("SELECT context_summary, summarized_through_seq FROM conversations WHERE id = ?").get(conversationId);
}

async function settle(db: DatabaseSync, turnId: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
    if (row === undefined) throw new Error(`missing turn ${turnId}`);
    const status = row.status;
    if (status !== "running" && status !== "queued") return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`turn ${turnId} did not finish`);
}
