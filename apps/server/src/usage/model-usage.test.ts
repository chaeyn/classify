import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { readAccountUsage } from "../accounts/usage.js";
import type { ModelEvent, Provider, ProviderAccount, ProviderCallOptions } from "../providers/types.js";
import { meteredStream, recordModelUsage, turnCacheTtl, turnUsageKind } from "./model-usage.js";

const NOW = "2026-03-10T09:00:00.000Z";
const SOURCE = join(import.meta.dirname, "..");
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

describe("metered model calls", () => {
  it("passes every event through and stores one row per usage report with the call's kind", async () => {
    const db = open();
    const reported: ModelEvent[] = [
      { type: "text", text: "summary" },
      { type: "usage", input: 1_200, output: 80, cacheRead: 1_000, cacheWrite: 150 },
      { type: "usage", input: 300, output: 5, cacheRead: null, cacheWrite: null, costUsd: 0.0042 },
      { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
    ];
    const seen: ModelEvent[] = [];
    const meter = { db, now: () => new Date(NOW), kind: "compaction" as const, bot: "bot-1", conversation: "conv-1" };
    for await (const event of meteredStream(meter, loaded(reported), { model: "model-a", messages: [] }, {})) seen.push(event);

    expect(seen).toEqual(reported);
    expect(rows(db)).toEqual([
      { kind: "compaction", turn_id: null, bot_id: "bot-1", conversation_id: "conv-1", account_id: "acct-1", model: "model-a", wire: "messages", input: 1_200, cache_read: 1_000, cache_write: 150, output: 80, cost_usd: null, created_at: NOW },
      { kind: "compaction", turn_id: null, bot_id: "bot-1", conversation_id: "conv-1", account_id: "acct-1", model: "model-a", wire: "messages", input: 300, cache_read: null, cache_write: null, output: 5, cost_usd: 0.0042, created_at: NOW },
    ]);
  });

  it("gives background calls a stable cache key by call kind and system prefix", async () => {
    const db = open();
    const seen: { system?: string; cacheKey?: string }[] = [];
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      async *stream(request) {
        await Promise.resolve();
        seen.push(request);
        yield { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined } satisfies ModelEvent;
      },
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
    const account: ProviderAccount = { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
    const meter = { db, now: () => new Date(NOW), kind: "skill-loop" as const, bot: "bot-1", conversation: null };
    for (const system of ["same prefix", "same prefix", "other prefix"]) {
      for await (const event of meteredStream(meter, { provider, account }, { model: "model-a", system, messages: [] }, {})) void event;
    }
    expect(seen[0]?.system).toBe("same prefix");
    expect(seen[1]?.system).toBe(seen[0]?.system);
    expect(seen[0]?.cacheKey).toMatch(/^[0-9a-f]{32}$/);
    expect(seen[1]?.cacheKey).toBe(seen[0]?.cacheKey);
    expect(seen[2]?.cacheKey).not.toBe(seen[0]?.cacheKey);
  });

  it("records quota windows reported on a background call", async () => {
    const db = open();
    db.prepare(
      "INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error) VALUES ('acct-1', 'openai', 'chatgpt', 'Plan', NULL, 'signed-in', NULL, 'stale', NULL, NULL)",
    ).run();
    const resetsAt = "2026-03-10T12:00:00.000Z";
    const provider: Provider = {
      wire: "responses",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      async *stream(_request: unknown, _account: unknown, options?: ProviderCallOptions) {
        await Promise.resolve();
        options?.onUsage?.([{ id: "primary", label: "5-hour limit", usedPercent: 42, resetsAt }]);
        yield { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined } satisfies ModelEvent;
      },
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
    const account: ProviderAccount = { id: "acct-1", provider: "openai", wire: "responses", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key", plan: true };
    const meter = { db, now: () => new Date(NOW), kind: "routing" as const, bot: "bot-1", conversation: "conv-1" };
    for await (const event of meteredStream(meter, { provider, account }, { model: "model-a", messages: [] }, {})) void event;
    expect(readAccountUsage(db, "acct-1", new Date(NOW))).toEqual({
      windows: [{ id: "primary", label: "5-hour limit", usedPercent: 42, resetsAt }],
      updatedAt: NOW,
    });
  });

  it("keeps the counts of a turn that is already gone, without the link", () => {
    const db = open();
    const report = { kind: "chat" as const, bot: "bot-1", conversation: "conv-1", turn: "turn-gone", account: "acct-1", model: "model-a", wire: "messages", at: NOW };
    recordModelUsage(db, report, { input: 10.4, output: -3, cacheRead: 2, cacheWrite: null, costUsd: Number.NaN });
    expect(rows(db)).toEqual([
      { kind: "chat", turn_id: null, bot_id: "bot-1", conversation_id: "conv-1", account_id: "acct-1", model: "model-a", wire: "messages", input: 10, cache_read: 2, cache_write: null, output: 0, cost_usd: null, created_at: NOW },
    ]);
  });

  it("names a turn's kind by what started it", () => {
    expect(turnUsageKind("user")).toBe("chat");
    expect(turnUsageKind("retry")).toBe("chat");
    expect(turnUsageKind("bot")).toBe("chat");
    expect(turnUsageKind("routine")).toBe("routine");
    expect(turnUsageKind("wake")).toBe("check-in");
  });

  it("keeps the cache 1 hour by conversation kind and 5 minutes for a routine, a worker transcript or a one-shot wake", () => {
    for (const kind of ["main", "team", "seat"] as const) {
      for (const trigger of ["user", "retry", "bot", "worker", "connect", "resume"] as const) {
        expect(turnCacheTtl(trigger, kind)).toBe("1h");
      }
      expect(turnCacheTtl("routine", kind)).toBe("5m");
      expect(turnCacheTtl("wake", kind, "check-in")).toBe("1h");
      expect(turnCacheTtl("wake", kind, "greeting")).toBe("5m");
      expect(turnCacheTtl("wake", kind, "team-report")).toBe("5m");
    }
    for (const kind of ["worker", "quick", "briefing"] as const) {
      for (const trigger of ["user", "retry", "bot", "worker", "connect", "resume", "wake"] as const) {
        expect(turnCacheTtl(trigger, kind, "check-in")).toBe("5m");
      }
    }
  });

  it("is the only way the server calls a model outside a turn", () => {
    const callers = serverSources()
      .filter((file) => /\bprovider\.stream\(/.test(readFileSync(join(SOURCE, file), "utf8")))
      .sort();
    expect(callers).toEqual(["eval/runner.ts", "loop/engine.ts", "usage/model-usage.ts"]);
  });
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  createBot(db, { id: "bot-1", name: "Bot" }, NOW);
  return db;
}

function rows(db: DatabaseSync): unknown[] {
  return db
    .prepare(
      "SELECT kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, created_at FROM model_usage ORDER BY id",
    )
    .all();
}

function loaded(events: readonly ModelEvent[]): { provider: Provider; account: ProviderAccount } {
  return {
    provider: {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      async *stream() {
        await Promise.resolve();
        yield* events;
      },
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    },
    account: { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" },
  };
}

function serverSources(dir = SOURCE): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return serverSources(path);
    if (!entry.name.endsWith(".ts") || /\.test(-util)?\.ts$/.test(entry.name)) return [];
    return [relative(SOURCE, path)];
  });
}
