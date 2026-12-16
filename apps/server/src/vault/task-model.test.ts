import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { applyTaskUpdate } from "../models/tasks.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { SEARCH_LIMITS, vaultTaskModel } from "./task-model.js";

const NOW = new Date("2026-12-12T03:00:00.000Z");
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function seed(fast: boolean, events: readonly ModelEvent[], limits?: Parameters<typeof vaultTaskModel>[1]) {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
     VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  if (fast) applyTaskUpdate(db, { tier: "fast", model: { account: "acct-1", model: "fast-model" } });
  const requests: ModelRequest[] = [];
  const provider: Provider = {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      requests.push(request);
      return (async function* () {
        await Promise.resolve();
        if (events.length === 0) {
          await new Promise((resolve) => request.signal?.addEventListener("abort", resolve));
          yield { type: "done", stop: "error", rawStop: undefined, refusal: "", output: [], error: { type: "aborted", message: "aborted" } } satisfies ModelEvent;
        }
        yield* events;
      })();
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
  const account: ProviderAccount = { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
  const model = vaultTaskModel({
    db,
    secrets: {} as SecretStore,
    fetch: () => Promise.reject(new Error("no network")),
    now: () => NOW,
    loadProvider: () => Promise.resolve({ provider, account }),
  }, limits);
  return { db, model, requests };
}

const USAGE: ModelEvent = { type: "usage", input: 120, output: 30, cacheRead: null, cacheWrite: null };

describe("vaultTaskModel", () => {
  it("is null without a fast model", () => {
    expect(seed(false, []).model).toBeNull();
  });

  it("calls the fast model, returns its text and tokens, and meters the call", async () => {
    const { db, model, requests } = seed(true, [{ type: "text", text: '{"title":' }, { type: "text", text: '"x"}' }, USAGE, { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined }]);
    expect(await model?.("system text", "prompt text", "bot-1")).toEqual({ text: '{"title":"x"}', inputTokens: 120, outputTokens: 30 });
    expect(requests[0]).toMatchObject({ model: "fast-model", system: "system text", messages: [{ role: "user", text: "prompt text" }] });
    expect(db.prepare("SELECT kind, bot_id, input, output FROM model_usage").all()).toEqual([{ kind: "vault-tidy", bot_id: "bot-1", input: 120, output: 30 }]);
  });

  it("gives the vault helper call a 5-minute cache lifetime", async () => {
    const { model, requests } = seed(true, [
      { type: "text", text: "answer" },
      { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
    ]);
    await model?.("system", "prompt", "bot-1");
    expect(requests[0]?.cacheTtl).toBe("5m");
  });

  it("sends a stable cache key and system prefix for the same background prompt", async () => {
    const done: ModelEvent = { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined };
    const { model, requests } = seed(true, [{ type: "text", text: "answer" }, done, { type: "text", text: "answer" }, done, { type: "text", text: "answer" }, done]);
    await model?.("same system", "first prompt", "bot-1");
    await model?.("same system", "second prompt", "bot-1");
    await model?.("other system", "third prompt", "bot-1");
    expect(requests).toHaveLength(3);
    expect(requests[0]?.system).toBe("same system");
    expect(requests[1]?.system).toBe("same system");
    expect(requests[0]?.cacheKey).toMatch(/^[0-9a-f]{32}$/);
    expect(requests[1]?.cacheKey).toBe(requests[0]?.cacheKey);
    expect(requests[2]?.cacheKey).not.toBe(requests[0]?.cacheKey);
  });

  it("throws when the model stops with an error, so the work stays for the next run", async () => {
    const { model } = seed(true, [{ type: "done", stop: "error", rawStop: undefined, refusal: "", output: [], error: { type: "overloaded", message: "overloaded" } }]);
    await expect(model?.("system", "prompt", null)).rejects.toThrow("overloaded");
  });

  it("caps a search rewrite at a few hundred tokens and gives up at its timeout", async () => {
    const answered = seed(true, [{ type: "text", text: "preflight checklist" }, USAGE, { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined }], SEARCH_LIMITS);
    expect((await answered.model?.("system", "what to check", "bot-1"))?.text).toBe("preflight checklist");
    expect(answered.requests[0]?.maxTokens).toBe(SEARCH_LIMITS.maxTokens);
    expect(answered.db.prepare("SELECT kind, bot_id FROM model_usage").all()).toEqual([{ kind: "vault-tidy", bot_id: "bot-1" }]);
    const stuck = seed(true, [], { ...SEARCH_LIMITS, timeoutMs: 20 });
    await expect(stuck.model?.("system", "what to check", null)).rejects.toThrow();
  });
});
