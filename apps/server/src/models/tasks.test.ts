import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots, updateBot, updateConversationSettings } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { migrate, openDatabase } from "../db/database.js";
import { int } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { updateSettings } from "../settings/settings.js";
import { recordAccountUsage } from "../accounts/usage.js";
import { listModelAccounts } from "./store.js";
import {
  backgroundTarget,
  readTaskModels,
  resolveTurn,
  resolveWorkerModel,
  syncTaskModels,
  type ResolvedTurn,
} from "./tasks.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function insertAccount(db: DatabaseSync, id: string, provider: string): void {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, ?, 'api-key', ?, NULL, 'unknown', NULL, 'fresh', NULL, NULL)`,
  ).run(id, provider, id);
}

function insertClaudeAccount(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, 'claude', 'agent', ?, NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
  ).run(id, id);
}

function insertModel(db: DatabaseSync, account: string, model: string): void {
  db.prepare(
    `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
     VALUES (?, ?, ?, '[]', NULL, ?)`,
  ).run(account, model, model, NOW);
}

function insertImageTurn(db: DatabaseSync, conversationId: string): void {
  insertMessage(db, {
    id: "msg-1",
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: "What is this?",
    data: { attachments: [{ media: "media-1", name: "shot.png", type: "image/png", size: 4 }] },
    createdAt: NOW,
    unread: false,
  });
}

function gateway(db: DatabaseSync): void {
  insertAccount(db, "acct-gateway", "anthropic");
  insertModel(db, "acct-gateway", "deepseek/deepseek-v4.1-flash-santa");
  insertModel(db, "acct-gateway", "deepseek/deepseek-v4.1-flash-eco");
  insertModel(db, "acct-gateway", "gemini-4-neon");
  insertModel(db, "acct-gateway", "muse-glimmer-1.5");
}

function claude(db: DatabaseSync): void {
  insertAccount(db, "acct-claude", "anthropic");
  insertModel(db, "acct-claude", "claude-opus-4-6");
  insertModel(db, "acct-claude", "claude-sonnet-4-6");
  insertModel(db, "acct-claude", "claude-haiku-4-5");
}

function openai(db: DatabaseSync): void {
  insertAccount(db, "acct-openai", "openai");
  insertModel(db, "acct-openai", "gpt-5");
  insertModel(db, "acct-openai", "gpt-4o-mini");
}

function removeAccount(db: DatabaseSync, id: string): void {
  db.prepare("DELETE FROM models WHERE account_id = ?").run(id);
  db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
}

function modelOf(db: DatabaseSync, tier: "default" | "fast" | "standard" | "deep" | "visual"): string | null {
  return readTaskModels(db)[tier].model?.model ?? null;
}

describe("task model auto-fill", () => {
  it("fills every tier from one Claude account at effort medium", () => {
    const db = open();
    claude(db);
    expect(syncTaskModels(db, NOW)).toBe(true);
    const tasks = readTaskModels(db);
    expect(tasks.imageTool).toBe(false);
    expect(tasks.deep.model).toEqual({ model: "claude-opus-4-6" });
    expect(tasks.visual.model).toEqual({ model: "claude-opus-4-6" });
    expect(tasks.standard.model).toEqual({ model: "claude-sonnet-4-6" });
    expect(tasks.default.model).toEqual({ model: "claude-sonnet-4-6" });
    expect(tasks.fast.model).toEqual({ model: "claude-haiku-4-5" });
    for (const tier of ["default", "fast", "standard", "deep", "visual"] as const) {
      expect(tasks[tier].effort).toBe("medium");
      expect(tasks[tier].chain).toEqual([]);
      expect(tasks[tier].source).toBe("auto");
      expect(tasks[tier].change).toBeNull();
    }
    expect(tasks.default.followChat).toBe(true);
    expect(syncTaskModels(db, NOW)).toBe(false);
  });

  it("adds another provider to the fallback chain and keeps a usable primary", () => {
    const db = open();
    claude(db);
    syncTaskModels(db, NOW);
    openai(db);
    syncTaskModels(db, NOW);
    const tasks = readTaskModels(db);
    expect(modelOf(db, "fast")).toBe("claude-haiku-4-5");
    expect(tasks.fast.chain).toEqual([{ model: "gpt-4o-mini" }]);
    expect(tasks.deep.chain).toEqual([{ model: "gpt-5" }]);
    expect(tasks.standard.chain).toEqual([{ model: "gpt-5" }]);
    expect(tasks.default.change).toBeNull();
  });

  it("picks the lightest model when both accounts are present on the first fill", () => {
    const db = open();
    claude(db);
    openai(db);
    syncTaskModels(db, NOW);
    expect(modelOf(db, "fast")).toBe("gpt-4o-mini");
    expect(readTaskModels(db).fast.chain).toEqual([{ model: "claude-haiku-4-5" }]);
    expect(modelOf(db, "deep")).toBe("claude-opus-4-6");
  });

  it("re-picks only the tiers that used a removed account", () => {
    const db = open();
    claude(db);
    syncTaskModels(db, NOW);
    openai(db);
    syncTaskModels(db, NOW);
    removeAccount(db, "acct-openai");
    syncTaskModels(db, NOW);
    const tasks = readTaskModels(db);
    expect(modelOf(db, "fast")).toBe("claude-haiku-4-5");
    expect(modelOf(db, "deep")).toBe("claude-opus-4-6");
    expect(tasks.fast.chain).toEqual([]);
    expect(tasks.deep.change).toBeNull();
    removeAccount(db, "acct-claude");
    syncTaskModels(db, NOW);
    expect(readTaskModels(db).deep.model).toBeNull();
    expect(readTaskModels(db).deep.change).toContain("Switched from claude-opus-4-6");
  });

  it("keeps a hand-set tier and does not add fallbacks", () => {
    const db = open();
    claude(db);
    syncTaskModels(db, NOW);
    updateSettings(
      db,
      { key: "hand", task: { tier: "deep", model: { account: "acct-claude", model: "claude-haiku-4-5" } } },
      NOW,
    );
    openai(db);
    syncTaskModels(db, NOW);
    const deep = readTaskModels(db).deep;
    expect(deep.model).toEqual({ account: "acct-claude", model: "claude-haiku-4-5" });
    expect(deep.source).toBe("manual");
    expect(deep.chain).toEqual([]);
    expect(deep.change).toBeNull();
  });

  it("re-picks a hand-set model that is no longer usable", () => {
    const db = open();
    claude(db);
    openai(db);
    syncTaskModels(db, NOW);
    updateSettings(
      db,
      { key: "hand", task: { tier: "deep", model: { account: "acct-claude", model: "claude-opus-4-6" } } },
      NOW,
    );
    removeAccount(db, "acct-claude");
    syncTaskModels(db, NOW);
    const deep = readTaskModels(db).deep;
    expect(deep.model).toEqual({ model: "gpt-5" });
    expect(deep.source).toBe("auto");
    expect(deep.change).toBe("Switched from claude-opus-4-6 to gpt-5 because the previous model is unavailable.");
  });

  it("resets one tier to the automatic pick", () => {
    const db = open();
    claude(db);
    syncTaskModels(db, NOW);
    updateSettings(
      db,
      { key: "hand", task: { tier: "fast", model: { account: "acct-claude", model: "claude-opus-4-6" } } },
      NOW,
    );
    updateSettings(db, { key: "reset", task: { tier: "fast", reset: true } }, NOW);
    const fast = readTaskModels(db).fast;
    expect(fast.model?.model).toBe("claude-haiku-4-5");
    expect(fast.source).toBe("auto");
    expect(fast.change).toBeNull();
  });
});

describe("task model resolution", () => {
  function bot(db: DatabaseSync, chain: { account: string; model: string }[] = []): string {
    createBot(db, { id: "bot-1", name: "Bot", ...(chain.length === 0 ? {} : { chain }) }, NOW);
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    return conversation.id;
  }

  it.each([
    ["sonnet", "claude-sonnet-5-6"],
    ["opus", "claude-opus-5-6"],
    ["haiku", "claude-haiku-5-5"],
    ["fable", "claude-fable-5-2"],
    ["claude-sonnet-4-5-20250929", "claude-sonnet-4-5"],
  ])("saves the listed model for %s and uses its reported id at runtime", (reported, displayed) => {
    const db = open();
    const account = "acct-claude";
    insertAccount(db, account, "claude");
    insertModel(db, account, reported);
    insertModel(db, account, "claude-sonnet-5");
    const { accounts } = listModelAccounts(db, new Date(NOW), account);
    expect(accounts[0]?.models.find((model) => model.id === displayed)?.efforts).toContain("medium");
    updateSettings(db, { key: "pick", task: { tier: "default", model: { account, model: displayed } } }, NOW);
    syncTaskModels(db, NOW);
    expect(readTaskModels(db).default).toMatchObject({ model: { account, model: displayed }, effort: "medium", source: "manual" });
    expect(resolveTurn(db, bot(db))).toEqual({ chain: [{ account, model: reported }], effort: "medium" });
    expect(resolveWorkerModel(db, "default")).toBe(reported);
    expect(resolveWorkerModel(db, displayed, account)).toBe(reported);
  });

  it("keeps manifest fallbacks through a refresh and rejects unlisted models", () => {
    const db = open();
    const account = "acct-claude";
    insertAccount(db, account, "claude");
    insertModel(db, account, "opus");
    insertModel(db, account, "sonnet");
    insertModel(db, account, "claude-opus-5-6");
    const primary = { account, model: "claude-opus-5-6" };
    const fallback = { account, model: "claude-sonnet-5-6" };
    updateSettings(db, { key: "pick", task: { tier: "default", model: primary, chain: [fallback] } }, NOW);
    syncTaskModels(db, NOW);
    expect(readTaskModels(db).default.chain).toEqual([fallback]);
    expect(resolveTurn(db, bot(db)).chain).toEqual([primary, { account, model: "sonnet" }]);
    expect(() => updateSettings(db, {
      key: "bad", task: { tier: "default", chain: [{ account, model: "claude-unlisted-9-9" }] },
    }, NOW)).toThrow("is not in the model list");
    expect(readTaskModels(db).default.chain).toEqual([fallback]);
  });

  it("uses Deep for a bot that names it, and a concrete chain wins", () => {
    const db = open();
    claude(db);
    syncTaskModels(db, NOW);
    const conversationId = bot(db);
    updateBot(db, { id: "bot-1", key: "tier", tier: "deep" }, NOW);
    const resolved = resolveTurn(db, conversationId);
    expect(resolved.chain[0]).toEqual({ account: "acct-claude", model: "claude-opus-4-6" });
    expect(resolved.effort).toBe("medium");
    updateBot(
      db,
      { id: "bot-1", key: "chain", chain: [{ account: "acct-claude", model: "claude-haiku-4-5" }] },
      NOW,
    );
    const concrete = resolveTurn(db, conversationId);
    expect(concrete.chain).toEqual([{ account: "acct-claude", model: "claude-haiku-4-5" }]);
    expect(concrete.effort).toBeNull();
  });

  it("lets a routine tier win over the bot chain and keeps a conversation override as the head", () => {
    const db = open();
    claude(db);
    syncTaskModels(db, NOW);
    const conversationId = bot(db, [{ account: "acct-claude", model: "claude-haiku-4-5" }]);
    db.prepare(
      `INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, last_run_at, next_run_at, created_at, model_tier)
       VALUES ('routine-1', 'bot-1', 'Daily', 'Go', '{"kind":"every","minutes":60}', 1, NULL, NULL, ?, 'deep')`,
    ).run(NOW);
    db.prepare(
      "INSERT INTO turns (id, conversation_id, trigger, status, started_at, routine_id) VALUES ('turn-1', ?, 'routine', 'running', ?, 'routine-1')",
    ).run(conversationId, NOW);
    expect(resolveTurn(db, conversationId).chain[0]?.model).toBe("claude-opus-4-6");
    updateConversationSettings(
      db,
      { conversation: conversationId, key: "model", model: { account: "acct-claude", model: "claude-sonnet-4-6" } },
      NOW,
    );
    const resolved = resolveTurn(db, conversationId);
    expect(resolved.chain[0]?.model).toBe("claude-sonnet-4-6");
    expect(resolved.chain.map((entry) => entry.model)).toContain("claude-opus-4-6");
  });

  it("falls back to the default model when the head account is gone", () => {
    const db = open();
    claude(db);
    openai(db);
    syncTaskModels(db, NOW);
    const conversationId = bot(db, [{ account: "acct-openai", model: "gpt-5" }]);
    removeAccount(db, "acct-openai");
    expect(resolveTurn(db, conversationId).chain[0]).toEqual({ account: "acct-claude", model: "claude-sonnet-4-6" });
  });

  it("answers an image turn with Visual when the current model cannot see images", () => {
    const db = open();
    insertAccount(db, "acct-claude", "anthropic");
    insertModel(db, "acct-claude", "claude-opus-4-6");
    insertModel(db, "acct-claude", "o1");
    syncTaskModels(db, NOW);
    const conversationId = bot(db, [{ account: "acct-claude", model: "o1" }]);
    insertImageTurn(db, conversationId);
    const resolved: ResolvedTurn = resolveTurn(db, conversationId);
    expect(resolved.chain[0]).toEqual({ account: "acct-claude", model: "claude-opus-4-6" });
    expect(resolved.effort).toBe("medium");
  });

  it("routes an image turn to the vision entries of the Visual chain and keeps the vision-capable Eco head", () => {
    const db = open();
    gateway(db);
    updateSettings(
      db,
      {
        key: "visual",
        task: {
          tier: "visual",
          model: { account: "acct-gateway", model: "deepseek/deepseek-v4.1-flash-eco" },
          chain: [
            { account: "acct-gateway", model: "gemini-4-neon" },
            { account: "acct-gateway", model: "muse-glimmer-1.5" },
          ],
          effort: "high",
        },
      },
      NOW,
    );
    const conversationId = bot(db, [{ account: "acct-gateway", model: "deepseek/deepseek-v4.1-flash-santa" }]);
    insertImageTurn(db, conversationId);
    expect(resolveTurn(db, conversationId)).toEqual({
      chain: [
        { account: "acct-gateway", model: "deepseek/deepseek-v4.1-flash-eco" },
        { account: "acct-gateway", model: "gemini-4-neon" },
      ],
      effort: "high",
    });
  });

  it("routes an image turn to the vision entries of the turn chain when Visual has none", () => {
    const db = open();
    gateway(db);
    updateSettings(
      db,
      {
        key: "visual",
        task: {
          tier: "visual",
          model: { account: "acct-gateway", model: "deepseek/deepseek-v4.1-flash-santa" },
          effort: "high",
        },
      },
      NOW,
    );
    const conversationId = bot(db, [
      { account: "acct-gateway", model: "deepseek/deepseek-v4.1-flash-santa" },
      { account: "acct-gateway", model: "gemini-4-neon" },
      { account: "acct-gateway", model: "muse-glimmer-1.5" },
    ]);
    insertImageTurn(db, conversationId);
    const resolved: ResolvedTurn = resolveTurn(db, conversationId);
    expect(resolved.chain).toEqual([{ account: "acct-gateway", model: "gemini-4-neon" }]);
    expect(resolved.effort).toBeNull();
  });

  it("keeps the chain when neither Visual nor the turn chain can see images", () => {
    const db = open();
    gateway(db);
    updateSettings(
      db,
      {
        key: "visual",
        task: {
          tier: "visual",
          model: { account: "acct-gateway", model: "muse-glimmer-1.5" },
        },
      },
      NOW,
    );
    const conversationId = bot(db, [
      { account: "acct-gateway", model: "deepseek/deepseek-v4.1-flash-santa" },
      { account: "acct-gateway", model: "muse-glimmer-1.5" },
    ]);
    insertImageTurn(db, conversationId);
    expect(resolveTurn(db, conversationId).chain).toEqual([
      { account: "acct-gateway", model: "deepseek/deepseek-v4.1-flash-santa" },
      { account: "acct-gateway", model: "muse-glimmer-1.5" },
    ]);
  });

  it("routes an image turn after the missing head falls back to Default", () => {
    const db = open();
    gateway(db);
    insertAccount(db, "acct-gone", "anthropic");
    insertModel(db, "acct-gone", "deepseek/deepseek-v4.1-flash-eco");
    updateSettings(
      db,
      {
        key: "default",
        task: {
          tier: "default",
          model: { account: "acct-gateway", model: "deepseek/deepseek-v4.1-flash-santa" },
          chain: [{ account: "acct-gateway", model: "gemini-4-neon" }],
          effort: "medium",
        },
      },
      NOW,
    );
    const conversationId = bot(db, [{ account: "acct-gone", model: "deepseek/deepseek-v4.1-flash-eco" }]);
    removeAccount(db, "acct-gone");
    insertImageTurn(db, conversationId);
    expect(resolveTurn(db, conversationId)).toEqual({
      chain: [{ account: "acct-gateway", model: "gemini-4-neon" }],
      effort: "medium",
    });
  });

  it("uses Fast for compaction, a check-in, and the last chat model as the default", () => {
    const db = open();
    claude(db);
    syncTaskModels(db, NOW);
    const conversationId = bot(db, [{ account: "acct-claude", model: "claude-opus-4-6" }]);
    expect(backgroundTarget(db)).toEqual({ account: "acct-claude", model: "claude-haiku-4-5", effort: "medium" });
    expect(resolveWorkerModel(db, "fast")).toBe("claude-haiku-4-5");
    expect(resolveWorkerModel(db, "claude-opus-4-6")).toBe("claude-opus-4-6");
    db.prepare(
      "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('turn-1', ?, 'wake', 'running', ?)",
    ).run(conversationId, NOW);
    db.prepare(
      `INSERT INTO wakes (id, bot_id, conversation_id, kind, due_at, created_at, state, turn_id)
       VALUES ('wake-1', 'bot-1', ?, 'check-in', ?, ?, 'fired', 'turn-1')`,
    ).run(conversationId, NOW, NOW);
    expect(resolveTurn(db, conversationId).chain[0]?.model).toBe("claude-haiku-4-5");
    db.prepare("UPDATE wakes SET kind = 'greeting' WHERE id = 'wake-1'").run();
    expect(resolveTurn(db, conversationId).chain[0]?.model).toBe("claude-opus-4-6");
    updateConversationSettings(
      db,
      { conversation: conversationId, key: "picked", model: { account: "acct-claude", model: "claude-haiku-4-5" } },
      NOW,
    );
    const tasks = readTaskModels(db);
    expect(tasks.default.model).toEqual({ account: "acct-claude", model: "claude-haiku-4-5" });
    expect(tasks.default.source).toBe("auto");
    const events = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'settings'").get();
    expect(int(events ?? {}, "n")).toBeGreaterThan(0);
  });

  it("builds a chain for a model-only pick from the accounts with room", () => {
    const db = open();
    const resetsAt = new Date(Date.parse(NOW) + 3_600_000).toISOString();
    for (const id of ["claude-full", "claude-room", "claude-empty"]) {
      insertClaudeAccount(db, id);
      insertModel(db, id, "claude-opus-5-5");
    }
    recordAccountUsage(
      db,
      "claude-full",
      [{ id: "five-hour", label: "5-hour limit", usedPercent: 100, resetsAt }],
      NOW,
    );
    recordAccountUsage(
      db,
      "claude-room",
      [{ id: "five-hour", label: "5-hour limit", usedPercent: 20, resetsAt }],
      NOW,
    );
    updateSettings(
      db,
      { key: "pick", task: { tier: "default", model: { model: "claude-opus-5-5" } } },
      NOW,
    );
    const conversationId = bot(db);
    expect(resolveTurn(db, conversationId, new Date(NOW)).chain).toEqual([
      { account: "claude-room", model: "claude-opus-5-5" },
      { account: "claude-empty", model: "claude-opus-5-5" },
      { account: "claude-full", model: "claude-opus-5-5" },
    ]);
  });

  it("keeps an explicitly pinned account chain unchanged", () => {
    const db = open();
    insertClaudeAccount(db, "claude-1");
    insertClaudeAccount(db, "claude-2");
    for (const id of ["claude-1", "claude-2"]) insertModel(db, id, "claude-opus-5-5");
    const conversationId = bot(db, [{ account: "claude-2", model: "claude-opus-5-5" }]);
    expect(resolveTurn(db, conversationId, new Date(NOW)).chain).toEqual([
      { account: "claude-2", model: "claude-opus-5-5" },
    ]);
  });

  it("leaves an empty chain when nothing is configured", () => {
    const db = open();
    insertAccount(db, "acct-claude", "anthropic");
    const conversationId = bot(db);
    expect(resolveTurn(db, conversationId).chain).toEqual([]);
  });
});
