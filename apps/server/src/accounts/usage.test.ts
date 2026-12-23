import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { account as accountSchema, parse, type AccountUsage, type EventFrame, type UsageWindow } from "@chaeyn/classify-protocol";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { sendConversation, type LoopHost } from "../loop/engine.js";
import type { Subscriber } from "../protocol/hub.js";
import { Hub } from "../protocol/hub.js";
import type { ModelEvent, Provider, ProviderAccount } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { listAccounts, readAccount, removeAccount } from "./accounts.js";
import { UNDATED_WINDOW_MS, clearAccountUsage, readAccountUsage, recordAccountUsage, usageChanged } from "./usage.js";

const NOW = "2026-01-02T03:04:05.000Z";
const AT = Date.parse(NOW);
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function iso(offsetMs: number): string {
  return new Date(AT + offsetMs).toISOString();
}

function window(id: string, usedPercent: number, resetsAt: string | null, label = "5-hour limit"): UsageWindow {
  return { id, label, usedPercent, resetsAt };
}

function snapshot(...windows: UsageWindow[]): AccountUsage {
  return { windows, updatedAt: NOW };
}

describe("usage change", () => {
  const hour = iso(3_600_000);
  const cases: readonly { name: string; before: AccountUsage | null; after: AccountUsage | null; changed: boolean }[] = [
    { name: "nothing before and nothing after", before: null, after: null, changed: false },
    { name: "a first snapshot", before: null, after: snapshot(window("primary", 10, hour)), changed: true },
    { name: "a snapshot that went away", before: snapshot(window("primary", 10, hour)), after: null, changed: true },
    { name: "the same window", before: snapshot(window("primary", 10, hour)), after: snapshot(window("primary", 10, hour)), changed: false },
    {
      name: "a percent that rounds to the same whole number",
      before: snapshot(window("primary", 41.6, hour)),
      after: snapshot(window("primary", 42.4, hour)),
      changed: false,
    },
    {
      name: "a percent that rounds to the next whole number",
      before: snapshot(window("primary", 42.4, hour)),
      after: snapshot(window("primary", 42.6, hour)),
      changed: true,
    },
    {
      name: "a reset that moved inside one minute",
      before: snapshot(window("primary", 10, "2026-01-02T04:04:05.000Z")),
      after: snapshot(window("primary", 10, "2026-01-02T04:04:50.000Z")),
      changed: false,
    },
    {
      name: "a reset that moved to another minute",
      before: snapshot(window("primary", 10, "2026-01-02T04:04:05.000Z")),
      after: snapshot(window("primary", 10, "2026-01-02T04:05:05.000Z")),
      changed: true,
    },
    { name: "a reset that appeared", before: snapshot(window("primary", 10, null)), after: snapshot(window("primary", 10, hour)), changed: true },
    {
      name: "a second window",
      before: snapshot(window("primary", 10, hour)),
      after: snapshot(window("primary", 10, hour), window("secondary", 5, null, "Weekly limit")),
      changed: true,
    },
    {
      name: "another window in the same place",
      before: snapshot(window("primary", 10, hour)),
      after: snapshot(window("secondary", 10, hour)),
      changed: true,
    },
    {
      name: "a new label",
      before: snapshot(window("primary", 10, hour)),
      after: snapshot(window("primary", 10, hour, "Daily limit")),
      changed: true,
    },
  ];

  it.each(cases)("$name", ({ before, after, changed }) => {
    expect(usageChanged(before, after)).toBe(changed);
  });
});

describe("usage snapshots", () => {
  it("writes an account event for a change a person would see, and none for a repeat", () => {
    const db = open();
    insertPlan(db, "plan");
    const hour = iso(3_600_000);
    expect(readAccountUsage(db, "plan", new Date(AT))).toBeNull();
    expect(recordAccountUsage(db, "plan", [], NOW)).toBe(false);
    expect(accountEvents(db)).toBe(0);

    expect(recordAccountUsage(db, "plan", [window("primary", 41.6, hour)], NOW)).toBe(true);
    expect(accountEvents(db)).toBe(1);
    expect(recordAccountUsage(db, "plan", [window("primary", 42.4, hour)], iso(1_000))).toBe(false);
    expect(accountEvents(db)).toBe(1);
    expect(readAccountUsage(db, "plan", new Date(AT + 1_000))).toEqual({
      windows: [window("primary", 42.4, hour)],
      updatedAt: iso(1_000),
    });
    expect(recordAccountUsage(db, "plan", [window("primary", 43, hour)], iso(2_000))).toBe(true);
    expect(accountEvents(db)).toBe(2);
  });

  it("keeps a window the next report leaves out and puts the windows in a fixed order", () => {
    const db = open();
    insertPlan(db, "plan");
    const day = iso(24 * 3_600_000);
    recordAccountUsage(db, "plan", [window("seven-day", 30, day, "Weekly limit")], NOW);
    recordAccountUsage(db, "plan", [window("five-hour", 80, iso(3_600_000))], iso(60_000));
    expect(readAccountUsage(db, "plan", new Date(AT + 60_000))).toEqual({
      windows: [window("five-hour", 80, iso(3_600_000)), window("seven-day", 30, day, "Weekly limit")],
      updatedAt: iso(60_000),
    });
  });

  it("forgets a window when its reset passes, and an undated one after a day", () => {
    const db = open();
    insertPlan(db, "plan");
    recordAccountUsage(db, "plan", [window("primary", 90, iso(3_600_000)), window("secondary", 20, null, "Weekly limit")], NOW);
    expect(readAccountUsage(db, "plan", new Date(AT + 3_599_000))?.windows.map((item) => item.id)).toEqual(["primary", "secondary"]);
    expect(readAccountUsage(db, "plan", new Date(AT + 3_600_000))?.windows.map((item) => item.id)).toEqual(["secondary"]);
    expect(readAccountUsage(db, "plan", new Date(AT + UNDATED_WINDOW_MS))?.windows.map((item) => item.id)).toEqual(["secondary"]);
    expect(readAccountUsage(db, "plan", new Date(AT + UNDATED_WINDOW_MS + 1))).toBeNull();
  });

  it("starts again after the windows ran out, with an event", () => {
    const db = open();
    insertPlan(db, "plan");
    recordAccountUsage(db, "plan", [window("primary", 90, iso(3_600_000))], NOW);
    expect(recordAccountUsage(db, "plan", [window("primary", 2, iso(5 * 3_600_000))], iso(2 * 3_600_000))).toBe(true);
    expect(readAccountUsage(db, "plan", new Date(AT + 2 * 3_600_000))?.windows).toEqual([window("primary", 2, iso(5 * 3_600_000))]);
  });

  it("holds at most eight windows and nothing for an account that is gone", () => {
    const db = open();
    insertPlan(db, "plan");
    const many = Array.from({ length: 10 }, (_unused, index) => window(`w-${String(index)}`, index, null));
    recordAccountUsage(db, "plan", many, NOW);
    expect(readAccountUsage(db, "plan", new Date(AT))?.windows).toHaveLength(8);
    expect(recordAccountUsage(db, "missing", [window("primary", 1, null)], NOW)).toBe(false);
    expect(accountEvents(db)).toBe(1);
    clearAccountUsage(db, "plan");
    expect(readAccountUsage(db, "plan", new Date(AT))).toBeNull();
  });

  it("keeps one database's snapshots apart from another's", () => {
    const first = open();
    const second = open();
    insertPlan(first, "plan");
    insertPlan(second, "plan");
    recordAccountUsage(first, "plan", [window("primary", 50, null)], NOW);
    expect(readAccountUsage(second, "plan", new Date(AT))).toBeNull();
  });
});

describe("account.list after a turn", () => {
  it("carries the snapshot, sends one account event per visible change, and drops it on sign-out", async () => {
    const db = open();
    insertPlan(db, "plan");
    insertKey(db, "backup");
    createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "plan", model: "model-a" }] }, NOW);
    const conversation = listBots(db).conversations[0]?.id ?? "";
    const reset = new Date(Date.now() + 3_600_000).toISOString();
    const reports: UsageWindow[][] = [
      [window("primary", 41.6, reset), window("secondary", 12, null, "Weekly limit")],
      [window("primary", 42.2, reset), window("secondary", 12, null, "Weekly limit")],
      [window("primary", 58, reset), window("secondary", 13, null, "Weekly limit")],
    ];
    const host = makeHost(db, reporting(reports));
    const sink = recorder();
    host.hub.add(sink);

    expect(listAccounts(db).accounts.find((item) => item.id === "plan")).not.toHaveProperty("usage");
    await turn(host, db, conversation, "msg-1");
    const listed = listAccounts(db).accounts;
    const plan = listed.find((item) => item.id === "plan");
    expect(plan?.usage?.windows).toEqual(reports[0]);
    expect(Date.parse(plan?.usage?.updatedAt ?? "")).toBeGreaterThan(Date.now() - 60_000);
    for (const item of listed) expect(parse(accountSchema, item).ok).toBe(true);
    expect(listed.find((item) => item.id === "backup")).not.toHaveProperty("usage");
    expect(usageEvents(sink.frames)).toHaveLength(1);
    expect(usageEvents(sink.frames)[0]).toEqual(reports[0]);

    await turn(host, db, conversation, "msg-2");
    expect(readAccount(db, "plan")?.usage?.windows).toEqual(reports[1]);
    expect(usageEvents(sink.frames)).toHaveLength(1);

    await turn(host, db, conversation, "msg-3");
    expect(usageEvents(sink.frames)).toHaveLength(2);
    expect(usageEvents(sink.frames)[1]).toEqual(reports[2]);

    await removeAccount(db, memorySecrets(), "plan", new Date().toISOString());
    const signedOut = readAccount(db, "plan");
    expect(signedOut).toMatchObject({ kind: "chatgpt", status: "signed-out" });
    expect(signedOut).not.toHaveProperty("usage");
  });
});

function reporting(reports: readonly UsageWindow[][]): Provider {
  let call = 0;
  return {
    wire: "responses",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (_request, _account, options) => {
      const windows = reports[call];
      call += 1;
      if (windows !== undefined) options?.onUsage?.(windows);
      return events([
        { type: "text", text: "ok" },
        { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
      ]);
    },
    classify: () => ({ failure: "network", action: "stop", retryAfterSeconds: null, message: "unused" }),
  };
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

async function turn(host: LoopHost, db: DatabaseSync, conversation: string, id: string): Promise<void> {
  const sent = sendConversation(host, { conversation, id, text: "hi" });
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(sent.turn);
    if (row !== undefined && text(row, "status") === "done") return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`turn ${sent.turn} did not finish`);
}

function usageEvents(frames: readonly EventFrame[]): (readonly UsageWindow[])[] {
  const seen: (readonly UsageWindow[])[] = [];
  for (const frame of frames) {
    if (frame.event !== "account" || frame.data.change !== "upsert") continue;
    const usage = frame.data.account.usage;
    if (frame.data.account.id === "plan" && usage !== undefined && usage !== null) seen.push(usage.windows);
  }
  return seen;
}

function makeHost(db: DatabaseSync, provider: Provider): LoopHost {
  const planAccount: ProviderAccount = {
    id: "plan",
    provider: "openai",
    wire: "responses",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "scripted",
    plan: true,
  };
  return {
    db,
    hub: new Hub(db),
    secrets: memorySecrets(),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(),
    loadProvider: () => Promise.resolve({ provider, account: planAccount }),
  };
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

function recorder(): Subscriber & { frames: EventFrame[] } {
  const frames: EventFrame[] = [];
  return {
    device: "device-1",
    sentSeq: 0,
    frames,
    send(frame) {
      frames.push(frame);
    },
    close() {
      return undefined;
    },
  };
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function insertPlan(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error, client_id, subject
    ) VALUES (?, 'openai', 'chatgpt', 'Test plan', NULL, 'signed-in', NULL, 'stale', NULL, NULL, 'oaiapp_testclient0001', 'subject-synthetic-0001')`,
  ).run(id);
}

function insertKey(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, 'anthropic', 'api-key', 'Backup', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run(id);
}

function accountEvents(db: DatabaseSync): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'account'").get();
  return Number(row?.n ?? 0);
}
