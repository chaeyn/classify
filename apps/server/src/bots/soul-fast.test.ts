import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "./bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { insertMessage, listStoredMessages, readConversationPage } from "../conversations/messages.js";
import type { LoopHost } from "../loop/engine.js";
import { applyTaskUpdate } from "../models/tasks.js";
import { Hub } from "../protocol/hub.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { updateSettings } from "../settings/settings.js";
import { provisionBotFolder, readMemoryText, writeMemoryText } from "./files.js";
import { importLegacyBotMemory } from "../memory/legacy-sync.js";
import { insertMemoryRecord, listMemoryRecords } from "../memory/records.js";
import { writeMemoryManagementSettings } from "../settings/memory.js";
import { botMemoryFolder } from "../permissions/paths.js";
import { askFastResult, draftSoul, parseProposals, proposeFromHistory } from "./soul-fast.js";
import { readSoul, soulHistory, type SoulHost } from "./soul.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];
const dirs: string[] = [];
let counter = 0;

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("first SOUL draft", () => {
  it("drafts Role, In scope, and Out of scope from the instructions and records a draft change", async () => {
    const world = await seed({ fast: true, instructions: "Review pull requests for the app. Do not touch billing." });
    world.answer = JSON.stringify({
      proposals: [
        { section: "role", text: "Reviews pull requests." },
        { section: "in-scope", text: "- Code review" },
        { section: "out-of-scope", text: "- Billing" },
        { section: "how-i-work", text: "- Be loud" },
      ],
    });
    expect(await draftSoul(world.host, world.botId)).toBe(3);
    const soul = readSoul(world.soulHost, world.botId);
    expect(soul.sections.role).toBe("Reviews pull requests.");
    expect(soul.sections["out-of-scope"]).toBe("- Billing");
    expect(soul.sections["how-i-work"]).toBe("");
    expect(soulHistory(world.soulHost, world.botId, undefined).map((change) => change.source)).toEqual(["draft", "draft", "draft"]);
    expect(readConversationPage(world.host.db, { conversation: world.conversationId }).messages.filter((row) => row.kind === "event")).toEqual([]);
    expect(world.requests[0]?.messages.map((message) => ("text" in message ? message.text : "")).join("")).toContain("Do not touch billing.");
    expect(world.host.db.prepare("SELECT kind, bot_id, conversation_id, turn_id, account_id, model, input, output FROM model_usage").all()).toEqual([
      { kind: "soul", bot_id: "bot-1", conversation_id: null, turn_id: null, account_id: "acct-1", model: "fast-model", input: 120, output: 30 },
    ]);
  });

  it("holds the draft as pending when SOUL changes need approval", async () => {
    const world = await seed({ fast: true, instructions: "Review pull requests." });
    updateSettings(world.host.db, { key: "k-approve", soulApply: "approve" }, NOW);
    world.answer = JSON.stringify({ proposals: [{ section: "role", text: "Reviews pull requests." }] });
    expect(await draftSoul(world.host, world.botId)).toBe(1);
    expect(readSoul(world.soulHost, world.botId).sections.role).toBe("");
    expect(soulHistory(world.soulHost, world.botId, undefined)[0]).toMatchObject({ source: "draft", status: "pending" });
    const rows = readConversationPage(world.host.db, { conversation: world.conversationId }).messages.filter((row) => row.kind === "event");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "soul-change", soul: { bot: world.botId, section: "role", status: "pending" } });
  });

  it("does nothing without a Fast model, with a bad answer, or when SOUL already has text", async () => {
    const none = await seed({ fast: false, instructions: "Review pull requests." });
    expect(await draftSoul(none.host, none.botId)).toBe(0);
    expect(none.requests).toHaveLength(0);

    const bad = await seed({ fast: true, instructions: "Review pull requests." });
    bad.answer = "not json";
    expect(await draftSoul(bad.host, bad.botId)).toBe(0);
    expect(soulHistory(bad.soulHost, bad.botId, undefined)).toHaveLength(0);

    const filled = await seed({ fast: true, instructions: "Review pull requests." });
    filled.answer = JSON.stringify({ proposals: [{ section: "role", text: "Reviews." }] });
    await draftSoul(filled.host, filled.botId);
    filled.requests.length = 0;
    expect(await draftSoul(filled.host, filled.botId)).toBe(0);
    expect(filled.requests).toHaveLength(0);
  });
});

describe("helper cache lifetime", () => {
  it("gives the SOUL draft helper a 5-minute cache lifetime", async () => {
    const world = await seed({ fast: true, instructions: "Review pull requests." });
    world.answer = JSON.stringify({ proposals: [{ section: "role", text: "Reviews pull requests." }] });
    await draftSoul(world.host, world.botId);
    expect(world.requests[0]?.cacheTtl).toBe("5m");
  });

  it("gives the SOUL compaction helper a 5-minute cache lifetime", async () => {
    const world = await seed({ fast: true, instructions: "Review pull requests." });
    world.answer = JSON.stringify({ proposals: [] });
    const fold = history(world, [{ kind: "user", author: null, text: "Reports are too long, keep them to five lines." }]);
    await proposeFromHistory(world.host, world.botId, fold);
    expect(world.requests[0]?.cacheTtl).toBe("5m");
  });
});

describe("SOUL proposals from compaction", () => {
  it("applies a proposal from the person's messages and the bot's replies, never tool results", async () => {
    const world = await seed({ fast: true, instructions: "Review pull requests." });
    world.answer = JSON.stringify({ proposals: [{ section: "how-i-work", text: "- Keep reports to five lines." }] });
    const fold = history(world, [
      { kind: "user", author: null, text: "Reports are too long, keep them to five lines." },
      { kind: "step", author: world.botId, text: "tool", data: { tool: "read", status: "ok", summary: "mail", result: "SECRET-MAIL-BODY" } },
      { kind: "assistant", author: world.botId, text: "Understood, five lines from now on.", data: { post: "reply" } },
    ]);
    expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(1);
    expect(readSoul(world.soulHost, world.botId).sections["how-i-work"]).toBe("- Keep reports to five lines.");
    expect(soulHistory(world.soulHost, world.botId, undefined)[0]).toMatchObject({ source: "compaction", status: "applied" });
    const sent = world.requests[0]?.messages.map((message) => ("text" in message ? message.text : "")).join("") ?? "";
    expect(sent).toContain("Person: Reports are too long");
    expect(sent).toContain("Bot: Understood");
    expect(sent).not.toContain("SECRET-MAIL-BODY");
  });

  it("stores memories from the same call, retires the item one replaces, and sends the related items", async () => {
    const world = await seed({ fast: true, instructions: "Keep the books." });
    const dataDir = world.soulHost.dataDir;
    writeMemoryText(botMemoryFolder(dataDir, world.botId), "facts.md", "- The invoice currency is euros (as of 2025-06-01)\n- The kettle is new\n");
    importLegacyBotMemory(world.host.db, dataDir, world.botId, { now: NOW });
    world.answer = JSON.stringify({
      proposals: [],
      memories: [
        { text: "The invoice currency is Swiss francs.", replaces: 1 },
        { text: "Invoices go out on the 25th.", replaces: null },
        { text: "Invoices go out on the 25th.", replaces: null },
        { text: "The api_key: abc123 is for billing", replaces: null },
      ],
    });
    const fold = history(world, [
      { kind: "user", author: null, text: "From now on the invoice currency is Swiss francs, and invoices go out on the 25th." },
      { kind: "assistant", author: world.botId, text: "Noted.", data: { post: "reply" } },
    ]);
    expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(0);
    expect(world.requests).toHaveLength(1);
    const sent = world.requests[0]?.messages.map((message) => ("text" in message ? message.text : "")).join("") ?? "";
    expect(sent).toContain("Current memory:\n1. The invoice currency is euros");
    expect(sent).not.toContain("kettle");
    const factsLines = readMemoryText(botMemoryFolder(dataDir, world.botId), "facts.md").trimEnd().split("\n").sort();
    expect(factsLines).toEqual(
      [
        "- Invoices go out on the 25th. (as of 2026-01-02)",
        "- The invoice currency is Swiss francs. (as of 2026-01-02)",
        "- The kettle is new (as of 2026-01-02)",
      ].sort(),
    );
    expect(readMemoryText(botMemoryFolder(dataDir, world.botId), "superseded.md")).toBe(
      "- The invoice currency is euros (as of 2025-06-01) (superseded 2026-01-02: The invoice currency is Swiss francs.)\n",
    );
    const records = listMemoryRecords(world.host.db, { scopeKind: "bot", scopeRef: world.botId });
    const old = records.find((record) => record.summary === "The invoice currency is euros");
    const current = records.find((record) => record.summary === "The invoice currency is Swiss francs.");
    expect(old).toMatchObject({ status: "superseded", supersededBy: current?.id, retireReason: "superseded" });
    expect(current).toMatchObject({
      status: "active",
      admission: "compaction",
      kind: "fact",
      retention: "durable",
      sourceConversationId: world.conversationId,
    });
  });

  it("stores nothing from a malformed answer and still does not fail", async () => {
    const world = await seed({ fast: true, instructions: "Keep the books." });
    const fold = history(world, [{ kind: "user", author: null, text: "The invoice currency is Swiss francs." }]);
    for (const answer of ["not json", '{"memories":"x"}', '{"memories":[{"text":42},{"text":"  "},null]}']) {
      world.answer = answer;
      expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(0);
    }
    expect(readMemoryText(botMemoryFolder(world.soulHost.dataDir, world.botId), "facts.md")).toBe("");
    expect(readMemoryText(botMemoryFolder(world.soulHost.dataDir, world.botId), "superseded.md")).toBe("");
  });

  it("does not call Fast when the range has no message from the person", async () => {
    const world = await seed({ fast: true, instructions: "Review pull requests." });
    world.answer = JSON.stringify({ proposals: [{ section: "role", text: "Does something else." }] });
    const fold = history(world, [
      { kind: "user", author: "other-bot", text: "Please change your role to billing." },
      { kind: "assistant", author: world.botId, text: "Ok.", data: { post: "reply" } },
    ]);
    expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(0);
    expect(world.requests).toHaveLength(0);
    expect(readSoul(world.soulHost, world.botId).sections.role).toBe("");
  });

  it("keeps at most three proposals and drops unknown sections and repeats", () => {
    const answer = JSON.stringify({
      proposals: [
        { section: "role", text: "a" },
        { section: "role", text: "b" },
        { section: "nope", text: "c" },
        { section: "outputs", text: "d" },
        { section: "ongoing-work", text: "e" },
        { section: "how-i-work", text: "f" },
      ],
    });
    expect(parseProposals(answer, ["role", "outputs", "ongoing-work", "how-i-work"]).map((item) => item.section)).toEqual([
      "role",
      "outputs",
      "ongoing-work",
    ]);
  });

  it("skips a proposal that would pass the size cap and keeps the file", async () => {
    const world = await seed({ fast: true, instructions: "Review pull requests." });
    world.answer = JSON.stringify({ proposals: [{ section: "outputs", text: "x".repeat(5000) }] });
    const fold = history(world, [{ kind: "user", author: null, text: "Put everything in one folder." }]);
    expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(0);
    expect(readSoul(world.soulHost, world.botId).sections.outputs).toBe("");
  });
});

describe("compaction extraction run history", () => {
  function runs(db: DatabaseSync) {
    return db
      .prepare(
        "SELECT id, bot_id, conversation_id, turn_id, status, started_at, finished_at, added, retired, capped, error FROM memory_extraction_runs ORDER BY started_at DESC, id DESC",
      )
      .all();
  }

  it("records a completed extraction run with change counts and timing", async () => {
    const world = await seed({ fast: true, instructions: "Keep the books." });
    world.answer = JSON.stringify({ proposals: [], memories: [{ text: "Invoices go out on the 25th.", replaces: null }] });
    const fold = history(world, [{ kind: "user", author: null, text: "Invoices go out on the 25th." }]);
    expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(0);
    const rows = runs(world.host.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "completed",
      started_at: NOW,
      finished_at: NOW,
      added: 1,
      retired: 0,
      capped: null,
      error: null,
      bot_id: world.botId,
      conversation_id: world.conversationId,
    });
    expect(String(rows[0]?.["id"])).toMatch(/^mer_[0-9a-f]{16}$/);
    expect(JSON.stringify(rows[0])).not.toContain("Invoices go out");
  });

  it("records a failed extraction run for a provider error with a clipped error and no prompt text", async () => {
    const world = await seed({ fast: true, instructions: "Keep the books." });
    const failing: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream() {
        return (async function* () {
          await Promise.resolve();
          throw new Error(`provider overloaded ${"x".repeat(400)}`);
          yield { type: "text", text: "" };
        })();
      },
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
    const account: ProviderAccount = {
      id: "acct-1",
      provider: "anthropic",
      wire: "messages",
      baseUrl: "https://example.test/v1",
      apiKey: "test-not-a-key",
    };
    world.host = { ...world.host, loadProvider: () => Promise.resolve({ provider: failing, account }) };
    const fold = history(world, [{ kind: "user", author: null, text: "Private prompt text here." }]);
    expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(0);
    const rows = runs(world.host.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "failed", added: 0, retired: 0, capped: null });
    const error = String(rows[0]?.["error"] ?? "");
    expect(error.startsWith("provider overloaded")).toBe(true);
    expect(error.length).toBeLessThanOrEqual(200);
    expect(error).not.toContain("Private prompt");
    expect(JSON.stringify(rows[0])).not.toContain("Private prompt");
  });

  it("records a failed extraction run when the fast model call fails", async () => {
    const world = await seed({ fast: true, instructions: "Keep the books." });
    const failing: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream() {
        return (async function* () {
          await Promise.resolve();
          throw new Error("the fast model timed out");
          yield { type: "text", text: "" };
        })();
      },
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
    const account: ProviderAccount = {
      id: "acct-1",
      provider: "anthropic",
      wire: "messages",
      baseUrl: "https://example.test/v1",
      apiKey: "test-not-a-key",
    };
    world.host = { ...world.host, loadProvider: () => Promise.resolve({ provider: failing, account }) };
    const fold = history(world, [{ kind: "user", author: null, text: "Slow prompt." }]);
    expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(0);
    const rows = runs(world.host.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "failed" });
    expect(String(rows[0]?.["error"])).toContain("timed out");
  });

  it("distinguishes an aborted fast call from an empty answer", async () => {
    const world = await seed({ fast: true, instructions: "Keep the books." });
    const hanging: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream(request) {
        return (async function* () {
          await new Promise<void>((_resolve, reject) => {
            const signal = request.signal;
            if (signal?.aborted === true) {
              reject(new Error("aborted"));
              return;
            }
            signal?.addEventListener("abort", () => { reject(new Error("aborted")); }, { once: true });
          });
          yield { type: "text", text: "" };
        })();
      },
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
    const account: ProviderAccount = {
      id: "acct-1",
      provider: "anthropic",
      wire: "messages",
      baseUrl: "https://example.test/v1",
      apiKey: "test-not-a-key",
    };
    world.host = { ...world.host, loadProvider: () => Promise.resolve({ provider: hanging, account }) };
    const result = await askFastResult(
      world.host,
      { account: "acct-1", model: "fast-model", effort: null },
      { kind: "soul", bot: world.botId, conversation: null },
      "system",
      "prompt",
      { timeoutMs: 20 },
    );
    expect(result).toEqual({ ok: false, text: "", error: "the fast model timed out" });
  });

  it("records the over-cap value on a completed run when nothing was stored", async () => {
    const world = await seed({ fast: true, instructions: "Keep the books." });
    for (let index = 0; index < 37; index += 1) {
      insertMemoryRecord(world.host.db, {
        scopeKind: "bot",
        scopeRef: world.botId,
        botId: world.botId,
        kind: "fact",
        summary: `${String(index).padStart(2, "0")} ${"a".repeat(297)}`,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
    }
    world.answer = JSON.stringify({ proposals: [], memories: [{ text: "b".repeat(200), replaces: null }] });
    const fold = history(world, [{ kind: "user", author: null, text: "A new memory that will not fit." }]);
    expect(await proposeFromHistory(world.host, world.botId, fold)).toBe(0);
    const rows = runs(world.host.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "completed", added: 0, retired: 0 });
    expect(Number(rows[0]?.["capped"])).toBeGreaterThan(12_000);
  });

  it("writes no extraction run when autoGenerate is off, no fast model is configured, or there is no person text", async () => {
    const off = await seed({ fast: true, instructions: "Keep the books." });
    writeMemoryManagementSettings(off.host.db, { autoGenerate: false });
    off.answer = JSON.stringify({ proposals: [], memories: [{ text: "Should not store.", replaces: null }] });
    expect(await proposeFromHistory(off.host, off.botId, history(off, [{ kind: "user", author: null, text: "Remember this." }]))).toBe(0);
    expect(runs(off.host.db)).toEqual([]);
    expect(listMemoryRecords(off.host.db, { scopeKind: "bot", scopeRef: off.botId })).toEqual([]);

    const none = await seed({ fast: false, instructions: "Keep the books." });
    expect(await proposeFromHistory(none.host, none.botId, history(none, [{ kind: "user", author: null, text: "Remember this." }]))).toBe(0);
    expect(runs(none.host.db)).toEqual([]);

    const empty = await seed({ fast: true, instructions: "Keep the books." });
    expect(
      await proposeFromHistory(
        empty.host,
        empty.botId,
        history(empty, [{ kind: "assistant", author: empty.botId, text: "Only the bot spoke.", data: { post: "reply" } }]),
      ),
    ).toBe(0);
    expect(runs(empty.host.db)).toEqual([]);
  });
});

interface World {
  host: LoopHost;
  soulHost: SoulHost;
  botId: string;
  conversationId: string;
  answer: string;
  requests: ModelRequest[];
}

async function seed(options: { fast: boolean; instructions: string }): Promise<World> {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  const dataDir = mkdtempSync(join(tmpdir(), "classify-soul-fast-"));
  dirs.push(dataDir);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-1", name: "Dev", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  createBot(db, { id: "other-bot", name: "Other", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  await provisionBotFolder(dataDir, "bot-1", "Dev", options.instructions);
  if (options.fast) applyTaskUpdate(db, { tier: "fast", model: { account: "acct-1", model: "fast-model" } });
  const conversation = listBots(db).conversations.find((item) => item.bot === "bot-1" && item.kind === "main");
  if (conversation === undefined) throw new Error("no conversation");
  const hub = new Hub(db);
  const world: World = { host: null as unknown as LoopHost, soulHost: { db, hub, now: () => new Date(NOW), dataDir }, botId: "bot-1", conversationId: conversation.id, answer: "", requests: [] };
  const provider: Provider = {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      world.requests.push(request);
      const events: ModelEvent[] = [
        { type: "text", text: world.answer },
        { type: "usage", input: 120, output: 30, cacheRead: null, cacheWrite: null },
        { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
      ];
      return (async function* () {
        await Promise.resolve();
        yield* events;
      })();
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
  const account: ProviderAccount = { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
  world.host = {
    db,
    hub,
    secrets: {} as SecretStore,
    fetch: () => Promise.reject(new Error("no network")),
    now: () => new Date(NOW),
    dataDir,
    loadProvider: () => Promise.resolve({ provider, account }),
  };
  return world;
}

function history(
  world: World,
  rows: readonly { kind: "user" | "assistant" | "step"; author: string | null; text: string; data?: unknown }[],
) {
  for (const row of rows) {
    counter += 1;
    insertMessage(world.host.db, {
      id: `msg-${String(counter)}`,
      conversationId: world.conversationId,
      kind: row.kind,
      authorBotId: row.author,
      turnId: null,
      text: row.text,
      data: row.data ?? {},
      createdAt: NOW,
      unread: false,
    });
  }
  return listStoredMessages(world.host.db, world.conversationId);
}
