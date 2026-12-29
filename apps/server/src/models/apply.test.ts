import type { DatabaseSync } from "node:sqlite";
import {
  METHODS,
  parse,
  parseRequestFrame,
  type ChainEntry,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, readBot, readConversation, updateBot } from "../bots/bots.js";
import { createTeam } from "../conversations/teams.js";
import { eventsAfter, migrate, newestSeq, openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { applyTaskUpdate, readTaskModels } from "./tasks.js";
import { applyModels } from "./apply.js";

const NOW = "2026-01-02T03:04:05.000Z";
const NEW_MODEL: ChainEntry = { account: "acct-1", model: "claude-haiku-4-5" };
const OTHER_MODEL: ChainEntry = { account: "acct-1", model: "claude-sonnet-4-6" };
const MODEL_ONLY: ChainEntry = { model: "claude-haiku-4-5" };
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

function insertModel(db: DatabaseSync, account: string, model: string): void {
  db.prepare(
    `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
     VALUES (?, ?, ?, ?, NULL, ?)`,
  ).run(account, model, model, '["low","medium","high"]', NOW);
}

function seedAccounts(db: DatabaseSync): void {
  insertAccount(db, "acct-1", "anthropic");
  insertAccount(db, "acct-2", "openai");
  insertModel(db, "acct-1", "claude-sonnet-4-6");
  insertModel(db, "acct-1", "claude-haiku-4-5");
  insertModel(db, "acct-2", "gpt-5");
}

function apply(db: DatabaseSync, params: Params<"model.apply">, now = NOW): Result<"model.apply"> {
  const result = applyModels(db, params, now);
  const parsed = parse(METHODS["model.apply"].result, result);
  if (!parsed.ok) throw new Error(`model.apply result failed: ${JSON.stringify(parsed.issues)}`);
  return result;
}

function failure(run: () => unknown): MethodError {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected a MethodError");
}

function mainConversationId(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new Error(`missing main conversation for ${botId}`);
  return text(row, "id");
}

function seatId(db: DatabaseSync, team: string, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ? AND bot_id = ?")
    .get(team, botId);
  if (row === undefined) throw new Error(`missing seat for ${botId}`);
  return text(row, "id");
}

function rowCount(db: DatabaseSync, sql: string, ...args: readonly (string | number)[]): number {
  const row = db.prepare(sql).get(...args);
  return typeof row?.n === "number" ? row.n : 0;
}

function eventCount(db: DatabaseSync): number {
  return rowCount(db, "SELECT count(*) AS n FROM events");
}

function keyCount(db: DatabaseSync): number {
  return rowCount(db, "SELECT count(*) AS n FROM model_apply_keys");
}

function names(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_unused, index) => `${prefix}-${String(index + 1)}`);
}

function fakeServices(db: DatabaseSync): Services {
  return {
    db,
    now: () => new Date(NOW),
    move: { assertAllows() {} },
  } as unknown as Services;
}

describe("model.apply bots scope", () => {
  it("applies the model to multiple bots, keeps filtered fallbacks, clears tiers, and counts changes", () => {
    const db = open();
    seedAccounts(db);
    createBot(
      db,
      {
        id: "bot-a",
        name: "A",
        chain: [
          { account: "acct-1", model: "claude-sonnet-4-6" },
          { account: "acct-2", model: "gpt-5" },
          { account: "acct-1", model: "claude-haiku-4-5" },
        ],
        effort: "low",
      },
      NOW,
    );
    createBot(db, { id: "bot-b", name: "B", tier: "fast", effort: "high" }, NOW);
    createBot(
      db,
      {
        id: "bot-c",
        name: "C",
        chain: [
          { account: "acct-2", model: "gpt-4o-mini" },
          { account: "acct-1", model: "claude-haiku-4-5" },
          { account: "acct-1", model: "claude-sonnet-4-6" },
          { account: "acct-2", model: "gpt-5" },
        ],
      },
      NOW,
    );
    createBot(
      db,
      {
        id: "bot-d",
        name: "D",
        chain: [{ account: "acct-1", model: "claude-haiku-4-5" }, { account: "acct-2", model: "gpt-5" }],
        effort: "high",
      },
      NOW,
    );
    const tasksBefore = readTaskModels(db);
    const beforeSeq = newestSeq(db);

    const result = apply(db, {
      scope: "bots",
      key: "k-bots-1",
      ids: ["bot-a", "bot-b", "bot-c", "bot-d"],
      model: NEW_MODEL,
      effort: "high",
      keepFallbacks: true,
      includesNewBotDefault: false,
    });

    expect(result).toMatchObject({ scope: "bots", changed: 3, tierCleared: 1 });
    if (result.scope !== "bots") return;
    expect(result.bots.map((bot) => bot.id)).toEqual(["bot-a", "bot-b", "bot-c", "bot-d"]);
    expect(readBot(db, "bot-a")).toMatchObject({
      chain: [NEW_MODEL, { account: "acct-2", model: "gpt-5" }],
      effort: "high",
    });
    expect(readBot(db, "bot-b")).toMatchObject({ chain: [NEW_MODEL], effort: "high" });
    expect(readBot(db, "bot-b")?.tier).toBeUndefined();
    expect(db.prepare("SELECT model_tier FROM bots WHERE id = 'bot-b'").get()).toEqual({ model_tier: null });
    expect(readBot(db, "bot-c")).toMatchObject({
      chain: [NEW_MODEL, { account: "acct-1", model: "claude-sonnet-4-6" }, { account: "acct-2", model: "gpt-5" }],
      effort: "high",
    });
    expect(readBot(db, "bot-d")).toMatchObject({
      chain: [{ account: "acct-1", model: "claude-haiku-4-5" }, { account: "acct-2", model: "gpt-5" }],
      effort: "high",
    });
    expect(readTaskModels(db)).toEqual(tasksBefore);
    const events = eventsAfter(db, beforeSeq);
    expect(events.map((event) => [event.type, event.ref])).toEqual([
      ["bot", "bot-a"],
      ["bot", "bot-b"],
      ["bot", "bot-c"],
    ]);
  });

  it("drops the fallback tail when keepFallbacks is false", () => {
    const db = open();
    seedAccounts(db);
    createBot(
      db,
      {
        id: "bot-a",
        name: "A",
        chain: [{ model: "old-model" }, { model: "fallback-one" }, { model: "fallback-two" }],
        effort: "low",
      },
      NOW,
    );
    const beforeSeq = newestSeq(db);

    const result = apply(db, {
      scope: "bots",
      key: "k-drop",
      ids: ["bot-a"],
      model: NEW_MODEL,
      effort: "low",
      keepFallbacks: false,
      includesNewBotDefault: false,
    });

    expect(result).toMatchObject({ scope: "bots", changed: 1, tierCleared: 0 });
    expect(readBot(db, "bot-a")?.chain).toEqual([NEW_MODEL]);
    expect(eventsAfter(db, beforeSeq).map((event) => [event.type, event.ref])).toEqual([["bot", "bot-a"]]);
  });

  it("preserves, clears, and updates effort and skips bots that did not change", () => {
    const db = open();
    seedAccounts(db);
    createBot(db, { id: "bot-keep", name: "Keep", chain: [MODEL_ONLY], effort: "low" }, NOW);
    createBot(db, { id: "bot-clear", name: "Clear", chain: [MODEL_ONLY], effort: "high" }, NOW);
    createBot(db, { id: "bot-null", name: "Null", chain: [MODEL_ONLY] }, NOW);

    const beforeKeep = newestSeq(db);
    const keep = apply(db, {
      scope: "bots",
      key: "k-preserve",
      ids: ["bot-keep", "bot-clear"],
      model: MODEL_ONLY,
      keepFallbacks: true,
      includesNewBotDefault: false,
    });
    expect(keep).toMatchObject({ scope: "bots", changed: 0, tierCleared: 0 });
    expect(readBot(db, "bot-keep")?.effort).toBe("low");
    expect(readBot(db, "bot-clear")?.effort).toBe("high");
    expect(eventsAfter(db, beforeKeep)).toEqual([]);

    const beforeClear = newestSeq(db);
    const cleared = apply(db, {
      scope: "bots",
      key: "k-clear",
      ids: ["bot-keep"],
      model: MODEL_ONLY,
      effort: null,
      keepFallbacks: true,
      includesNewBotDefault: false,
    });
    expect(cleared).toMatchObject({ scope: "bots", changed: 1 });
    expect(readBot(db, "bot-keep")?.effort).toBeNull();
    expect(eventsAfter(db, beforeClear).map((event) => [event.type, event.ref])).toEqual([["bot", "bot-keep"]]);

    const beforeSet = newestSeq(db);
    const set = apply(db, {
      scope: "bots",
      key: "k-set",
      ids: ["bot-clear", "bot-null"],
      model: MODEL_ONLY,
      effort: "medium",
      keepFallbacks: true,
      includesNewBotDefault: false,
    });
    expect(set).toMatchObject({ scope: "bots", changed: 2 });
    expect(readBot(db, "bot-clear")?.effort).toBe("medium");
    expect(readBot(db, "bot-null")?.effort).toBe("medium");
    expect(eventsAfter(db, beforeSet).map((event) => [event.type, event.ref])).toEqual([
      ["bot", "bot-clear"],
      ["bot", "bot-null"],
    ]);
  });

  it("updates the Default task tier when includesNewBotDefault is true and leaves it alone when false", () => {
    const db = open();
    seedAccounts(db);
    createBot(db, { id: "bot-a", name: "A", chain: [OTHER_MODEL] }, NOW);
    createBot(db, { id: "bot-b", name: "B", chain: [OTHER_MODEL] }, NOW);
    const tasksBefore = readTaskModels(db);

    const beforeDefault = newestSeq(db);
    const withDefault = apply(db, {
      scope: "bots",
      key: "k-default-on",
      ids: ["bot-a"],
      model: NEW_MODEL,
      effort: "high",
      keepFallbacks: true,
      includesNewBotDefault: true,
    });
    expect(withDefault).toMatchObject({ scope: "bots", changed: 1, tierCleared: 0 });
    expect(readTaskModels(db).default).toMatchObject({
      model: NEW_MODEL,
      effort: "high",
      source: "manual",
      change: null,
      followChat: true,
    });
    expect(readTaskModels(db).fast).toEqual(tasksBefore.fast);
    expect(eventsAfter(db, beforeDefault).map((event) => [event.type, event.ref])).toEqual([
      ["bot", "bot-a"],
      ["settings", "defaults"],
    ]);

    const defaultAfterOn = readTaskModels(db);
    const beforeOff = newestSeq(db);
    apply(db, {
      scope: "bots",
      key: "k-default-off",
      ids: ["bot-b"],
      model: OTHER_MODEL,
      effort: "low",
      keepFallbacks: true,
      includesNewBotDefault: false,
    });
    expect(readTaskModels(db)).toEqual(defaultAfterOn);
    expect(eventsAfter(db, beforeOff).map((event) => [event.type, event.ref])).toEqual([["bot", "bot-b"]]);

    const beforeNull = newestSeq(db);
    apply(db, {
      scope: "bots",
      key: "k-default-null",
      ids: ["bot-a"],
      model: NEW_MODEL,
      effort: null,
      keepFallbacks: true,
      includesNewBotDefault: true,
    });
    expect(readTaskModels(db).default).toMatchObject({
      model: NEW_MODEL,
      effort: null,
      source: "manual",
    });
    expect(eventsAfter(db, beforeNull).map((event) => [event.type, event.ref])).toEqual([
      ["bot", "bot-a"],
      ["settings", "defaults"],
    ]);
  });

  it("rolls back every bot, event, Default tier change, and idempotency key on invalid input", () => {
    const db = open();
    seedAccounts(db);
    createBot(db, { id: "bot-a", name: "A", chain: [OTHER_MODEL], effort: "low" }, NOW);
    createBot(db, { id: "bot-archived", name: "Archived", chain: [OTHER_MODEL] }, NOW);
    db.prepare("UPDATE bots SET archived_at = ? WHERE id = 'bot-archived'").run(NOW);
    const snapshot = {
      bot: readBot(db, "bot-a"),
      tasks: readTaskModels(db),
      events: eventCount(db),
      keys: keyCount(db),
    };
    const unchanged = (): void => {
      expect(readBot(db, "bot-a")).toEqual(snapshot.bot);
      expect(readTaskModels(db)).toEqual(snapshot.tasks);
      expect(eventCount(db)).toBe(snapshot.events);
      expect(keyCount(db)).toBe(snapshot.keys);
    };

    const missing = failure(() =>
      apply(db, {
        scope: "bots",
        key: "k-missing",
        ids: ["bot-a", "missing-bot"],
        model: NEW_MODEL,
        effort: "high",
        keepFallbacks: true,
        includesNewBotDefault: true,
      }),
    );
    expect(missing).toMatchObject({ code: "not_found", message: "no bot missing-bot" });
    unchanged();

    const archived = failure(() =>
      apply(db, {
        scope: "bots",
        key: "k-archived",
        ids: ["bot-a", "bot-archived"],
        model: NEW_MODEL,
        effort: "high",
        keepFallbacks: true,
        includesNewBotDefault: true,
      }),
    );
    expect(archived).toMatchObject({ code: "not_found", message: "no bot bot-archived" });
    unchanged();

    const duplicate = failure(() =>
      apply(db, {
        scope: "bots",
        key: "k-duplicate",
        ids: ["bot-a", "bot-a"],
        model: NEW_MODEL,
        effort: "high",
        keepFallbacks: true,
        includesNewBotDefault: false,
      }),
    );
    expect(duplicate).toMatchObject({ code: "invalid_params", message: "the batch lists the same bot twice" });
    unchanged();

    const badAccount = failure(() =>
      apply(db, {
        scope: "bots",
        key: "k-account",
        ids: ["bot-a"],
        model: { account: "missing-account", model: "claude-haiku-4-5" },
        effort: "high",
        keepFallbacks: true,
        includesNewBotDefault: false,
      }),
    );
    expect(badAccount).toMatchObject({ code: "not_found", message: "no account missing-account" });
    unchanged();

    const badDefault = failure(() =>
      apply(db, {
        scope: "bots",
        key: "k-default-bad",
        ids: ["bot-a"],
        model: { model: "model-not-in-any-list" },
        effort: "high",
        keepFallbacks: true,
        includesNewBotDefault: true,
      }),
    );
    expect(badDefault).toMatchObject({ code: "invalid_params" });
    unchanged();
  });

  it("returns the stored result on an idempotent retry without changing state or events", () => {
    const db = open();
    seedAccounts(db);
    createBot(db, { id: "bot-a", name: "A", chain: [OTHER_MODEL], effort: "low" }, NOW);
    const params: Params<"model.apply"> = {
      scope: "bots",
      key: "k-idem",
      ids: ["bot-a"],
      model: NEW_MODEL,
      effort: "high",
      keepFallbacks: true,
      includesNewBotDefault: false,
    };
    const first = apply(db, params);
    const stored = db.prepare("SELECT result_json, created_at FROM model_apply_keys WHERE key = 'k-idem'").get();
    expect(stored).toEqual({ result_json: JSON.stringify(first), created_at: NOW });
    const afterFirst = {
      bot: readBot(db, "bot-a"),
      events: eventCount(db),
      keys: keyCount(db),
    };

    const retry = apply(db, {
      scope: "bots",
      key: "k-idem",
      ids: ["bot-a"],
      model: OTHER_MODEL,
      effort: "low",
      keepFallbacks: false,
      includesNewBotDefault: true,
    });
    expect(retry).toEqual(first);
    expect(readBot(db, "bot-a")).toEqual(afterFirst.bot);
    expect(eventCount(db)).toBe(afterFirst.events);
    expect(keyCount(db)).toBe(afterFirst.keys);
  });

  it("does not mutate a bot through updateBot idempotency state when a bulk apply is retried", () => {
    const db = open();
    seedAccounts(db);
    createBot(db, { id: "bot-a", name: "A", chain: [OTHER_MODEL] }, NOW);
    updateBot(
      db,
      { id: "bot-a", key: "k-single", name: "Renamed", chain: [OTHER_MODEL], effort: "low" },
      NOW,
    );
    updateBot(
      db,
      { id: "bot-a", key: "k-single", name: "Ignored", chain: [OTHER_MODEL], effort: "low" },
      NOW,
    );
    const result = apply(db, {
      scope: "bots",
      key: "k-single",
      ids: ["bot-a"],
      model: NEW_MODEL,
      effort: "high",
      keepFallbacks: true,
      includesNewBotDefault: false,
    });
    expect(result).toMatchObject({ scope: "bots", changed: 1 });
    expect(readBot(db, "bot-a")).toMatchObject({ chain: [NEW_MODEL], effort: "high" });
  });
});

describe("model.apply overrides scope", () => {
  function seedConversations(db: DatabaseSync): {
    readonly main: string;
    readonly team: string;
    readonly seat: string;
    readonly ids: string[];
  } {
    seedAccounts(db);
    createBot(db, { id: "lead", name: "Lead", chain: [OTHER_MODEL] }, NOW);
    createBot(db, { id: "scout", name: "Scout", chain: [NEW_MODEL] }, NOW);
    createTeam(db, { id: "team-1", title: "Launch", coordinator: "lead", members: ["lead", "scout"] }, NOW);
    const main = mainConversationId(db, "lead");
    const seat = seatId(db, "team-1", "lead");
    db.prepare("UPDATE conversations SET reply_suggest = 0 WHERE id IN (?, ?)").run(main, seat);
    return { main, team: "team-1", seat, ids: [main, "team-1", seat] };
  }

  it("sets and clears overrides across main, team, and seat conversations while preserving reply_suggest", () => {
    const db = open();
    const { main, seat, ids } = seedConversations(db);
    const beforeSeq = newestSeq(db);

    const first = apply(db, {
      scope: "overrides",
      key: "k-overrides-1",
      conversations: ids,
      model: NEW_MODEL,
      effort: "high",
    });
    expect(first).toMatchObject({ scope: "overrides", changed: 3 });
    if (first.scope !== "overrides") return;
    expect(first.conversations.map((conversation) => conversation.id)).toEqual(ids);
    for (const id of ids) {
      expect(readConversation(db, id)).toMatchObject({ model: NEW_MODEL, effort: "high" });
    }
    expect(readConversation(db, main)?.replySuggest).toBe(false);
    expect(readConversation(db, seat)?.replySuggest).toBe(false);
    expect(db.prepare("SELECT reply_suggest FROM conversations WHERE id = 'team-1'").get()).toEqual({
      reply_suggest: null,
    });
    expect(readTaskModels(db).default).toMatchObject({ model: NEW_MODEL, source: "auto" });
    const firstEvents = eventsAfter(db, beforeSeq);
    expect(firstEvents.filter((event) => event.type === "conversation").map((event) => event.ref)).toEqual(ids);
    expect(firstEvents.filter((event) => event.type === "settings").map((event) => event.ref)).toEqual(["defaults"]);
    expect(firstEvents).toHaveLength(4);

    const tasksAfterFirst = readTaskModels(db);
    const beforeClearModel = newestSeq(db);
    const clearedModel = apply(db, {
      scope: "overrides",
      key: "k-overrides-2",
      conversations: ids,
      model: null,
    });
    expect(clearedModel).toMatchObject({ scope: "overrides", changed: 3 });
    for (const id of ids) {
      expect(readConversation(db, id)).toMatchObject({ model: null, effort: "high" });
    }
    expect(readConversation(db, main)?.replySuggest).toBe(false);
    expect(readConversation(db, seat)?.replySuggest).toBe(false);
    expect(readTaskModels(db)).toEqual(tasksAfterFirst);
    const clearModelEvents = eventsAfter(db, beforeClearModel);
    expect(clearModelEvents.map((event) => [event.type, event.ref])).toEqual(ids.map((id) => ["conversation", id]));

    const beforeClearEffort = newestSeq(db);
    const clearedBoth = apply(db, {
      scope: "overrides",
      key: "k-overrides-3",
      conversations: ids,
      model: null,
      effort: null,
    });
    expect(clearedBoth).toMatchObject({ scope: "overrides", changed: 3 });
    for (const id of ids) {
      expect(readConversation(db, id)).toMatchObject({ model: null, effort: null });
    }
    expect(readConversation(db, main)?.replySuggest).toBe(false);
    expect(readConversation(db, seat)?.replySuggest).toBe(false);
    expect(readTaskModels(db)).toEqual(tasksAfterFirst);
    expect(eventsAfter(db, beforeClearEffort).map((event) => [event.type, event.ref])).toEqual(
      ids.map((id) => ["conversation", id]),
    );

    const beforeSame = newestSeq(db);
    const same = apply(db, {
      scope: "overrides",
      key: "k-overrides-4",
      conversations: [main],
      model: null,
      effort: null,
    });
    expect(same).toMatchObject({ scope: "overrides", changed: 0 });
    expect(eventsAfter(db, beforeSame)).toEqual([]);
    expect(keyCount(db)).toBe(4);

    const retry = apply(db, {
      scope: "overrides",
      key: "k-overrides-1",
      conversations: [main],
      model: OTHER_MODEL,
      effort: "low",
    });
    expect(retry).toEqual(first);
    for (const id of ids) {
      expect(readConversation(db, id)).toMatchObject({ model: null, effort: null });
    }
    expect(readTaskModels(db)).toEqual(tasksAfterFirst);
    expect(eventsAfter(db, beforeSame)).toEqual([]);
    expect(keyCount(db)).toBe(4);
  });

  it("leaves a manual Default task tier untouched by remember-chat-model", () => {
    const db = open();
    const { main } = seedConversations(db);
    applyTaskUpdate(db, { tier: "default", model: OTHER_MODEL, effort: "low" });
    const tasksBefore = readTaskModels(db);
    const beforeSeq = newestSeq(db);
    const result = apply(db, {
      scope: "overrides",
      key: "k-manual-default",
      conversations: [main],
      model: NEW_MODEL,
      effort: "high",
    });
    expect(result).toMatchObject({ scope: "overrides", changed: 1 });
    expect(readTaskModels(db)).toEqual(tasksBefore);
    const events = eventsAfter(db, beforeSeq);
    expect(events.map((event) => [event.type, event.ref])).toEqual([["conversation", main]]);
  });

  it("rolls back every conversation, event, Default tier change, and idempotency key when any id or account is invalid", () => {
    const db = open();
    const { main, ids } = seedConversations(db);
    const snapshot = {
      conversations: ids.map((id) => readConversation(db, id)),
      tasks: readTaskModels(db),
      events: eventCount(db),
      keys: keyCount(db),
    };
    const unchanged = (): void => {
      expect(ids.map((id) => readConversation(db, id))).toEqual(snapshot.conversations);
      expect(readTaskModels(db)).toEqual(snapshot.tasks);
      expect(eventCount(db)).toBe(snapshot.events);
      expect(keyCount(db)).toBe(snapshot.keys);
    };

    const badAccount = failure(() =>
      apply(db, {
        scope: "overrides",
        key: "k-ov-account",
        conversations: ids,
        model: { account: "missing-account", model: "claude-haiku-4-5" },
        effort: "high",
      }),
    );
    expect(badAccount).toMatchObject({ code: "not_found", message: "no account missing-account" });
    unchanged();

    const missing = failure(() =>
      apply(db, {
        scope: "overrides",
        key: "k-ov-missing",
        conversations: [main, "missing-conversation"],
        model: NEW_MODEL,
        effort: "high",
      }),
    );
    expect(missing).toMatchObject({ code: "not_found", message: "no conversation missing-conversation" });
    unchanged();

    const duplicate = failure(() =>
      apply(db, {
        scope: "overrides",
        key: "k-ov-duplicate",
        conversations: [main, main],
        model: NEW_MODEL,
      }),
    );
    expect(duplicate).toMatchObject({ code: "invalid_params", message: "the batch lists the same conversation twice" });
    unchanged();
  });
});

describe("model.apply protocol boundary and permissions", () => {
  it("rejects over-limit and empty arrays", () => {
    const caps: readonly Params<"model.apply">[] = [
      { scope: "bots", key: "k", ids: [], model: NEW_MODEL, keepFallbacks: true, includesNewBotDefault: false },
      {
        scope: "bots",
        key: "k",
        ids: names("bot", 101),
        model: NEW_MODEL,
        keepFallbacks: true,
        includesNewBotDefault: false,
      },
      { scope: "overrides", key: "k", conversations: [], model: null },
      { scope: "overrides", key: "k", conversations: names("conv", 501), model: null },
    ];
    for (const params of caps) {
      expect(parseRequestFrame({ id: 1, method: "model.apply", params }).ok).toBe(false);
    }
    expect(
      parseRequestFrame({
        id: 1,
        method: "model.apply",
        params: {
          scope: "bots",
          key: "k",
          ids: names("bot", 100),
          model: NEW_MODEL,
          keepFallbacks: true,
          includesNewBotDefault: false,
        },
      }).ok,
    ).toBe(true);
    expect(
      parseRequestFrame({
        id: 1,
        method: "model.apply",
        params: { scope: "overrides", key: "k", conversations: names("conv", 500), model: null },
      }).ok,
    ).toBe(true);
  });

  it("refuses bots, Workers, and joined devices, and accepts the person and a paired app", async () => {
    const db = open();
    seedAccounts(db);
    createBot(db, { id: "bot-a", name: "A", chain: [OTHER_MODEL], effort: "low" }, NOW);
    db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-client', 'App', 'client', ?)").run(NOW);
    db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-joined', 'Joined', 'joined', ?)").run(NOW);
    const services = fakeServices(db);
    const main = mainConversationId(db, "bot-a");
    const body = {
      scope: "bots",
      ids: ["bot-a"],
      model: NEW_MODEL,
      effort: "high",
      keepFallbacks: true,
      includesNewBotDefault: false,
    } as const;

    const botCaller: Caller = {
      kind: "bot",
      botId: "bot-a",
      conversationId: main,
      turnId: "turn-1",
      orchestrator: true,
    };
    const workerCaller: Caller = { ...botCaller, workerId: "worker-1" };
    const before = {
      bot: readBot(db, "bot-a"),
      events: eventCount(db),
      keys: keyCount(db),
    };
    for (const caller of [botCaller, workerCaller, { kind: "device", id: "dev-joined" } satisfies Caller]) {
      const parsed = parseRequestFrame({
        id: 1,
        method: "model.apply",
        params: { ...body, key: `k-refused-${caller.kind}` },
      });
      if (!parsed.ok) throw new Error("model.apply params should parse");
      const response = await dispatch(services, caller, parsed.value);
      expect(response).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(readBot(db, "bot-a")).toEqual(before.bot);
    expect(eventCount(db)).toBe(before.events);
    expect(keyCount(db)).toBe(before.keys);

    const ownerParsed = parseRequestFrame({
      id: 1,
      method: "model.apply",
      params: { ...body, key: "k-owner" },
    });
    if (!ownerParsed.ok) throw new Error("model.apply params should parse");
    const owner = await dispatch(services, { kind: "local" }, ownerParsed.value);
    expect(owner).toMatchObject({ ok: true });
    if (!owner.ok) return;
    expect(parse(METHODS["model.apply"].result, owner.result).ok).toBe(true);
    expect(readBot(db, "bot-a")).toMatchObject({ chain: [NEW_MODEL], effort: "high" });

    const clientParsed = parseRequestFrame({
      id: 1,
      method: "model.apply",
      params: { ...body, key: "k-client", ids: ["bot-a"], model: OTHER_MODEL, effort: "low" },
    });
    if (!clientParsed.ok) throw new Error("model.apply params should parse");
    const client = await dispatch(services, { kind: "device", id: "dev-client" }, clientParsed.value);
    expect(client).toMatchObject({ ok: true });
    expect(readBot(db, "bot-a")).toMatchObject({ chain: [OTHER_MODEL], effort: "low" });
  });
});
