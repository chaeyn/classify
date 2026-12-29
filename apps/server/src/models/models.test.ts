import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelList } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run, type CliResult } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import type { FetchLike } from "../providers/index.js";
import { shippedModels } from "./catalog.js";
import {
  EMPTY_LIST_ERROR,
  INTERRUPTED_REASON,
  NO_ENDPOINT_ERROR,
  NOT_FETCHED_REASON,
  commitModelList,
  listModelAccounts,
} from "./store.js";

const CANARY = "sk-test-model-list-0001";
const PASSPHRASE = "passphrase-model-list-11";

const SONNET = { id: "claude-sonnet-4-6", display_name: "Sonnet" };
const SONNET_INFO = {
  id: "claude-sonnet-4-6",
  label: "Sonnet",
  name: "Claude Sonnet 4.6",
  status: "legacy" as const,
  isNew: false,
  efforts: ["low", "medium", "high", "xhigh", "max"],
  contextWindow: 1_000_000,
  images: true,
  pricing: { input: 3, output: 15 },
  tools: true,
  family: "claude",
  description: "Claude Sonnet 4.6 for coding and long-context analysis.",
};

type Answer =
  | { readonly kind: "hang" }
  | { readonly kind: "empty" }
  | { readonly kind: "auth"; readonly message: string }
  | { readonly kind: "models"; readonly models: readonly { readonly id: string; readonly display_name?: string }[] };

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
  removeTempDirs();
});

function httpUrl(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function modelResponse(models: readonly { readonly id: string; readonly display_name?: string }[]): Response {
  const data = models.map((model) =>
    model.display_name === undefined ? { id: model.id } : { id: model.id, display_name: model.display_name },
  );
  return new Response(JSON.stringify({ data }), { status: 200 });
}

function responseFor(answer: Answer): Response {
  if (answer.kind === "empty") return modelResponse([]);
  if (answer.kind === "auth") {
    return new Response(
      JSON.stringify({ type: "error", error: { type: "authentication_error", message: answer.message } }),
      { status: 401 },
    );
  }
  const models = answer.kind === "models" ? answer.models : [SONNET];
  return modelResponse(models);
}

function scriptedFetch(): { fetch: FetchLike; calls: string[]; set(next: Answer): void; release(): void } {
  const calls: string[] = [];
  let answer: Answer = { kind: "models", models: [SONNET] };
  let releaseHang: (() => void) | undefined;
  const fetch: FetchLike = (input) => {
    calls.push(httpUrl(input));
    if (answer.kind !== "hang") return Promise.resolve(responseFor(answer));
    return new Promise((resolve) => {
      releaseHang = () => {
        resolve(responseFor(answer));
      };
    });
  };
  return {
    calls,
    fetch,
    set(next: Answer) {
      answer = next;
    },
    release() {
      const done = releaseHang;
      releaseHang = undefined;
      if (done !== undefined) done();
    },
  };
}

async function within<T>(work: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(label));
    }, 1_000);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function waitFor(label: string, check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 4_000;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => {
      setTimeout(resolve, 15);
    });
  }
}

interface Fixture {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly cli: (argv: string[], stdinText?: string) => Promise<CliResult>;
}

async function freshBoot(fetchImpl: FetchLike): Promise<Fixture> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    fetch: fetchImpl,
    stderr: () => undefined,
  });
  running.push(daemon);
  const env = { MARU_HOME: dataDir };
  return {
    daemon,
    home,
    dataDir,
    cli: (argv, stdinText) => run(argv, { env, home, ...(stdinText === undefined ? {} : { stdinText }) }),
  };
}

function storedModelEvents(dataDir: string, account = "work"): number {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'model' AND ref = ?").get(account);
    const count = row?.n;
    return typeof count === "number" ? count : 0;
  } finally {
    db.close();
  }
}

async function unlockAndAdd(fixture: Fixture): Promise<void> {
  expect((await fixture.cli(["unlock"], PASSPHRASE)).exitCode).toBe(0);
  const added = await fixture.cli(["account", "add", "work", "--provider", "anthropic", "--label", "Work"], CANARY);
  expect(added.exitCode).toBe(0);
  expect(added.stdout).not.toContain(CANARY);
}

async function oneList(socketPath: string, account = "work"): Promise<ModelList> {
  const result = await callMethod(socketPath, "model.list", { account });
  if (result.accounts.length !== 1) throw new Error(`expected one list, got ${String(result.accounts.length)}`);
  const entry = result.accounts[0];
  if (entry === undefined) throw new Error("missing list");
  return entry;
}

function modelStates(client: TestClient): string[] {
  const states: string[] = [];
  for (const event of client.events) {
    if (event.event === "model" && event.data.account === "work") states.push(event.data.state);
  }
  return states;
}

async function connect(fixture: Fixture): Promise<TestClient> {
  const key = newKey();
  const paired = await fixture.cli(["device", "pair", "Test laptop"]);
  expect(paired.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(paired.stdout)?.[1];
  if (code === undefined) throw new Error("no pairing code");
  const response = await pairOver(fixture.daemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  const client = await TestClient.connect(fixture.daemon.port);
  clients.push(client);
  const hello = await client.hello(body.device, key, null);
  expect(hello.ok).toBe(true);
  return client;
}

describe("model list store", () => {
  it("never presents a missing fetch as a plain empty list, and writes one event per change", () => {
    expect(shippedModels("anthropic")).toBeNull();
    expect(shippedModels("google")).toBeNull();
    const db = openDatabase(tempDatabaseFile());
    migrate(db);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('work', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run();
    const initial = listModelAccounts(db, new Date("2026-11-19T00:00:00.000Z"), "work").accounts[0];
    expect(initial).toMatchObject({
      state: "stale",
      models: [],
      fetchedAt: null,
      reason: NOT_FETCHED_REASON,
      builtIn: false,
    });

    const now = "2026-11-19T00:00:00.000Z";
    expect(commitModelList(db, "work", { state: "failed", error: EMPTY_LIST_ERROR, models: [] }, now)).toBe(true);
    expect(commitModelList(db, "work", { state: "failed", error: EMPTY_LIST_ERROR, models: [] }, now)).toBe(false);
    const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'model' AND ref = 'work'").get();
    expect(row?.n).toBe(1);
    const failed = listModelAccounts(db, new Date(now), "work").accounts[0];
    expect(failed).toMatchObject({ state: "failed", error: EMPTY_LIST_ERROR, models: [] });

    db.prepare("UPDATE accounts SET model_list_state = 'refreshing' WHERE id = 'work'").run();
    const interrupted = listModelAccounts(db, new Date(now), "work").accounts[0];
    expect(interrupted?.state).toBe("stale");
    if (interrupted?.state === "stale") expect(interrupted.reason).toContain(INTERRUPTED_REASON);
    db.close();
  });
});

describe("model.list and model.refresh", () => {
  it("answers from the store while the provider hangs", async () => {
    const script = scriptedFetch();
    script.set({ kind: "hang" });
    const fixture = await freshBoot(script.fetch);
    const none = await callMethod(fixture.daemon.socketPath, "model.list", {});
    expect(none).toMatchObject({ accounts: [] });
    expect((await fixture.cli(["model", "ls"])).stdout).toBe("no accounts\n");

    await unlockAndAdd(fixture);
    await waitFor("the provider request", () => script.calls.length > 0);
    const hanging = await within(
      callMethod(fixture.daemon.socketPath, "model.list", { account: "work" }),
      "model.list waited for the provider",
    );
    const duringAdd = hanging.accounts[0];
    expect(duringAdd?.state).toBe("refreshing");
    expect(duringAdd?.models).toEqual([]);

    script.set({ kind: "models", models: [SONNET] });
    script.release();
    await waitFor("the first list", async () => (await oneList(fixture.daemon.socketPath)).state === "fresh");

    script.set({ kind: "hang" });
    const calls = script.calls.length;
    const refresh = callMethod(
      fixture.daemon.socketPath,
      "model.refresh",
      { key: "k-hang", account: "work" },
      10_000,
    );
    await waitFor("the second provider request", () => script.calls.length > calls);
    const kept = await within(oneList(fixture.daemon.socketPath), "model.list waited for the provider");
    expect(kept.state).toBe("refreshing");
    expect(kept.models).toEqual([SONNET_INFO]);

    script.set({ kind: "models", models: [{ id: "o1" }, SONNET] });
    script.release();
    await refresh;
    const fresh = await oneList(fixture.daemon.socketPath);
    expect(fresh.state).toBe("fresh");
    if (fresh.state !== "fresh") return;
    expect(fresh.builtIn).toBe(false);
    expect(fresh.models).toEqual([
      {
        id: "o1",
        label: null,
        name: "O1",
        status: "current",
        isNew: true,
        efforts: ["low", "medium", "high"],
        contextWindow: 200_000,
        images: false,
      },
      SONNET_INFO,
    ]);
    expect(JSON.stringify(fresh)).not.toContain(CANARY);
  });

  it("returns an unknown provider-listed model as text-only, keeps DeepSeek Eco and Claude vision", async () => {
    const script = scriptedFetch();
    script.set({
      kind: "models",
      models: [
        { id: "deepseek/deepseek-v4.1-flash-santa" },
        { id: "deepseek/deepseek-v4.1-flash-eco" },
        SONNET,
      ],
    });
    const fixture = await freshBoot(script.fetch);
    await unlockAndAdd(fixture);
    await waitFor("the list", async () => (await oneList(fixture.daemon.socketPath)).state === "fresh");
    const list = await oneList(fixture.daemon.socketPath);
    expect(list.models.find((model) => model.id === "deepseek/deepseek-v4.1-flash-santa")).toMatchObject({
      images: false,
    });
    expect(list.models.find((model) => model.id === "deepseek/deepseek-v4.1-flash-santa")).not.toHaveProperty("pricing");
    expect(list.models.find((model) => model.id === "deepseek/deepseek-v4.1-flash-santa")).not.toHaveProperty("tools");
    expect(list.models.find((model) => model.id === "deepseek/deepseek-v4.1-flash-santa")).not.toHaveProperty("family");
    expect(list.models.find((model) => model.id === "deepseek/deepseek-v4.1-flash-eco")).toMatchObject({
      images: true,
      family: "deepseek",
      tools: true,
      pricing: { input: 0.28, output: 0.42 },
    });
    expect(list.models.find((model) => model.id === "claude-sonnet-4-6")).toEqual(SONNET_INFO);
  });

  it("records a failed fetch with the error, recovers on refresh, and emits one event per change", async () => {
    const script = scriptedFetch();
    const fixture = await freshBoot(script.fetch);
    const client = await connect(fixture);
    await unlockAndAdd(fixture);
    await client.waitFor((event) => event.event === "model" && event.data.state === "fresh");
    expect(modelStates(client)).toEqual(["refreshing", "fresh"]);
    expect(storedModelEvents(fixture.dataDir)).toBe(2);

    const afterList = storedModelEvents(fixture.dataDir);
    await callMethod(fixture.daemon.socketPath, "model.list", { account: "work" });
    expect(storedModelEvents(fixture.dataDir)).toBe(afterList);

    const calls = script.calls.length;
    await callMethod(fixture.daemon.socketPath, "model.refresh", { key: "once", account: "work" });
    expect(storedModelEvents(fixture.dataDir)).toBe(afterList + 2);
    await client.waitFor(() => modelStates(client).length >= afterList + 2);
    expect(modelStates(client).slice(afterList)).toEqual(["refreshing", "fresh"]);
    expect(script.calls.length).toBe(calls + 1);
    await callMethod(fixture.daemon.socketPath, "model.refresh", { key: "once", account: "work" });
    expect(storedModelEvents(fixture.dataDir)).toBe(afterList + 2);
    expect(script.calls.length).toBe(calls + 1);

    script.set({ kind: "auth", message: "key rejected" });
    await callMethod(fixture.daemon.socketPath, "model.refresh", { key: "fail", account: "work" });
    const failed = await oneList(fixture.daemon.socketPath);
    expect(failed.state).toBe("failed");
    if (failed.state !== "failed") return;
    expect(failed.error).toBe("key rejected");
    expect(failed.models).toEqual([SONNET_INFO]);
    expect(storedModelEvents(fixture.dataDir)).toBe(afterList + 4);
    await client.waitFor(() => modelStates(client).length >= afterList + 4);
    expect(modelStates(client).slice(afterList + 2, afterList + 4)).toEqual(["refreshing", "failed"]);

    await callMethod(fixture.daemon.socketPath, "model.refresh", { key: "fail-again", account: "work" });
    expect(storedModelEvents(fixture.dataDir)).toBe(afterList + 6);
    await client.waitFor(() => modelStates(client).length >= afterList + 6);
    expect(modelStates(client).slice(afterList + 4, afterList + 6)).toEqual(["refreshing", "failed"]);

    script.set({ kind: "empty" });
    await callMethod(fixture.daemon.socketPath, "model.refresh", { key: "empty", account: "work" });
    const empty = await oneList(fixture.daemon.socketPath);
    expect(empty.state).toBe("failed");
    if (empty.state !== "failed") return;
    expect(empty.error).toBe(EMPTY_LIST_ERROR);
    expect(empty.models).toEqual([]);
    expect(storedModelEvents(fixture.dataDir)).toBe(afterList + 8);

    script.set({ kind: "models", models: [{ id: "claude-haiku-4-5", display_name: "Haiku" }] });
    const recoveredCli = await fixture.cli(["model", "refresh", "work"]);
    expect(recoveredCli.exitCode).toBe(0);
    expect(recoveredCli.stdout).toContain("work  fresh");
    expect(recoveredCli.stdout).toContain("claude-haiku-4-5  Claude Haiku 4.5");
    expect(recoveredCli.stdout).not.toContain(CANARY);
    const recovered = await oneList(fixture.daemon.socketPath);
    expect(recovered.state).toBe("fresh");
    if (recovered.state !== "fresh") return;
    expect(recovered.models[0]).toMatchObject({
      id: "claude-haiku-4-5",
      label: "Haiku",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      contextWindow: 200_000,
      images: true,
    });

    const missing = await callMethod(fixture.daemon.socketPath, "model.list", { account: "missing" }).then(
      () => "listed",
      (error: unknown) => (error instanceof Error ? error.message : "failed"),
    );
    expect(missing).toMatch(/no account missing/);
    const refreshMissing = await fixture.cli(["model", "refresh", "missing"]);
    expect(refreshMissing.exitCode).toBe(1);
    expect(refreshMissing.stderr).toMatch(/no account missing/);
  });

  it("refreshes a day-old list once the key is available, and a provider with no endpoint fails visibly", async () => {
    const script = scriptedFetch();
    const first = await freshBoot(script.fetch);
    await unlockAndAdd(first);
    await waitFor("the stored list", async () => (await oneList(first.daemon.socketPath)).state === "fresh");

    const side = openDatabase(join(first.dataDir, DATABASE_FILENAME));
    side.prepare("UPDATE models SET fetched_at = ? WHERE account_id = 'work'").run("2020-01-01T00:00:00.000Z");
    side.close();
    const aged = await oneList(first.daemon.socketPath);
    expect(aged.state).toBe("stale");
    if (aged.state === "stale") expect(aged.reason).toMatch(/days old/);
    expect(aged.models).toEqual([SONNET_INFO]);

    const marked = openDatabase(join(first.dataDir, DATABASE_FILENAME));
    marked.prepare("UPDATE accounts SET model_list_state = 'refreshing' WHERE id = 'work'").run();
    marked.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('goog', 'other', 'api-key', 'Other', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run();
    marked.close();
    const interrupted = await oneList(first.daemon.socketPath);
    expect(interrupted.state).toBe("stale");
    if (interrupted.state === "stale") expect(interrupted.reason).toContain(INTERRUPTED_REASON);

    const calls = script.calls.length;
    await callMethod(first.daemon.socketPath, "model.refresh", { key: "goog", account: "goog" });
    expect(script.calls.length).toBe(calls);
    const other = await oneList(first.daemon.socketPath, "goog");
    expect(other).toMatchObject({ state: "failed", error: NO_ENDPOINT_ERROR, models: [], builtIn: false });

    const dataDir = first.dataDir;
    await first.daemon.close();
    const nextScript = scriptedFetch();
    const second = await startDaemon({
      dataDir,
      home: first.home,
      port: 0,
      env: {},
      fetch: nextScript.fetch,
      stderr: () => undefined,
    });
    running.push(second);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(nextScript.calls.length).toBe(0);
    const env = { MARU_HOME: dataDir };
    expect((await run(["unlock"], { env, home: first.home, stdinText: PASSPHRASE })).exitCode).toBe(0);
    await waitFor("the day-old list", async () => {
      const entry = await oneList(second.socketPath);
      return entry.state === "fresh" && entry.fetchedAt !== "2020-01-01T00:00:00.000Z";
    });
    expect(nextScript.calls.length).toBe(1);
    const otherAfter = await oneList(second.socketPath, "goog");
    expect(otherAfter.state).toBe("failed");
  });

  it("retries a failed signed-out model list automatically once the account becomes signed in", async () => {
    const script = scriptedFetch();
    const first = await freshBoot(script.fetch);
    await unlockAndAdd(first);
    await waitFor("initial fetch", async () => (await oneList(first.daemon.socketPath)).state === "fresh");
    const dataDir = first.dataDir;
    await first.daemon.close();

    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    db.prepare("DELETE FROM models WHERE account_id = 'work'").run();
    db.prepare("UPDATE accounts SET status = 'ok', model_list_state = 'failed', model_list_error = 'signed out' WHERE id = 'work'").run();
    db.prepare("INSERT INTO events (type, ref, created_at) VALUES ('model', 'work', ?)").run(new Date().toISOString());
    db.close();

    const nextScript = scriptedFetch();
    const second = await startDaemon({
      dataDir,
      home: first.home,
      port: 0,
      env: {},
      fetch: nextScript.fetch,
      stderr: () => undefined,
    });
    running.push(second);
    expect((await run(["unlock"], { env: { MARU_HOME: dataDir }, home: first.home, stdinText: PASSPHRASE })).exitCode).toBe(0);
    await waitFor("retried signed-out list", async () => (await oneList(second.socketPath)).state === "fresh");
    expect(nextScript.calls.length).toBe(1);
  });
});
