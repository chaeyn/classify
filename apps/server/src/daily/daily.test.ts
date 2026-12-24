import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { Hub } from "../protocol/hub.js";
import type { FetchLike } from "../providers/index.js";
import { openSecretStore, secretsFile, type SecretStore } from "../secrets/store.js";
import { nextDailyRun, runDailyJob, startDailyJob, type DailyHost, type DailyParts } from "./daily.js";
import { updateSettings } from "../settings/settings.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date("2026-05-20T12:00:00.000Z");

const dirs: string[] = [];
const databases: DatabaseSync[] = [];
const stores: SecretStore[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const db of databases.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly secrets: SecretStore;
}

async function open(): Promise<Fixture> {
  const dataDir = mkdtempSync(join(tmpdir(), "classify-daily-"));
  dirs.push(dataDir);
  const db = openDatabase(join(dataDir, "maru.db"));
  databases.push(db);
  migrate(db);
  db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run("bot-1", "Bot", at(400));
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, ?, ?)").run(
    "conversation-1",
    "bot-1",
    "main",
    at(400),
  );
  const secrets = await openSecretStore({ filePath: secretsFile(dataDir), env: {}, platform: "linux" });
  stores.push(secrets);
  return { db, dataDir, secrets };
}

function at(daysAgo: number): string {
  return new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString();
}

const fetch: FetchLike = () => Promise.reject(new Error("the daily job test makes no request"));

function host(fixture: Fixture, clock: () => Date = () => NOW): DailyHost {
  return {
    db: fixture.db,
    dataDir: fixture.dataDir,
    secrets: fixture.secrets,
    fetch,
    now: clock,
    hub: new Hub(fixture.db),
  };
}

function plantCacheFile(dataDir: string, name: string, daysAgo: number): string {
  const path = join(dataDir, "bots", "bot-1", "artifacts", "cache", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "bytes");
  const seconds = (NOW.getTime() - daysAgo * DAY_MS) / 1000;
  utimesSync(path, seconds, seconds);
  return path;
}

function insertOldWorker(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO workers (
      id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, progress, activity,
      stop_requested, seen, device_id, folder, placement_reason, tmux_target, transcript_conversation_id,
      capabilities, links, inbox, started_at, updated_at
    ) VALUES (?, 'bot-1', 'conversation-1', NULL, 'terminal', NULL, 'prompt', 'done', 'Title', NULL, NULL,
      0, 0, NULL, NULL, NULL, NULL, NULL, '{}', NULL, '[]', ?, ?)`,
  ).run(id, at(45), at(45));
}

function workerCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM workers").get();
  const count = row?.n;
  return typeof count === "number" ? count : -1;
}

function fakeParts(memoryFails: boolean, calls: string[]): DailyParts {
  const record = (name: string) => (): void => {
    calls.push(name);
    if (name === "memory" && memoryFails) throw new Error("memory part failed");
  };
  return {
    memory: record("memory"),
    workers: record("workers"),
    media: record("media"),
    models: record("models"),
    documents: record("documents"),
    workspace: record("workspace"),
    suggestions: record("suggestions"),
  };
}

describe("nextDailyRun", () => {
  it("picks 04:00 today before four and the next day at or after four", () => {
    expect(nextDailyRun(new Date(2026, 4, 20, 3, 59, 0, 0))).toEqual(new Date(2026, 4, 20, 4, 0, 0, 0));
    expect(nextDailyRun(new Date(2026, 4, 20, 4, 0, 0, 0))).toEqual(new Date(2026, 4, 21, 4, 0, 0, 0));
    expect(nextDailyRun(new Date(2026, 4, 20, 4, 1, 0, 0))).toEqual(new Date(2026, 4, 21, 4, 0, 0, 0));
  });
});

describe("runDailyJob", () => {
  it("runs all six parts once in order and reports them ok", async () => {
    const fixture = await open();
    const calls: string[] = [];
    const report = await runDailyJob(host(fixture), fakeParts(false, calls));

    expect(report).toEqual({ memory: "ok", workers: "ok", media: "ok", models: "ok", documents: "ok", workspace: "ok", suggestions: "ok" });
    expect(calls).toEqual(["memory", "workers", "media", "models", "documents", "workspace", "suggestions"]);
  });

  it("cleans the bot folder, prunes old Workers and collects old media", async () => {
    const fixture = await open();
    const old = plantCacheFile(fixture.dataDir, "old.bin", 30);
    const fresh = plantCacheFile(fixture.dataDir, "fresh.bin", 1);
    insertOldWorker(fixture.db, "worker-1");

    const report = await runDailyJob(host(fixture));

    expect(report).toEqual({ memory: "ok", workers: "ok", media: "ok", models: "ok", documents: "ok", workspace: "ok", suggestions: "ok" });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(workerCount(fixture.db)).toBe(0);
  });

  it("uses the cleanup policy stored by maru settings", async () => {
    const fixture = await open();
    updateSettings(
      fixture.db,
      { key: "cleanup-policy", cleanup: { cacheMaxAgeDays: 2, episodicRetentionDays: 30 } },
      NOW.toISOString(),
    );
    const twoDays = plantCacheFile(fixture.dataDir, "two-days.bin", 2);
    const fiveDays = plantCacheFile(fixture.dataDir, "five-days.bin", 5);
    const oldJournal = join(fixture.dataDir, "bots", "bot-1", "memory", "episodic", "2026-01-01.md");
    mkdirSync(dirname(oldJournal), { recursive: true });
    writeFileSync(oldJournal, "journal");

    await runDailyJob(host(fixture));

    expect(existsSync(twoDays)).toBe(true);
    expect(existsSync(fiveDays)).toBe(false);
    expect(existsSync(oldJournal)).toBe(false);
  });

  it("clears old reply suggestion text and keeps the row counts", async () => {
    const fixture = await open();
    const insert = fixture.db.prepare(
      `INSERT INTO reply_suggestions (
        id, conversation_id, after_seq, text, cuts, kind, confidence, outcome, created_at
      ) VALUES (?, 'conversation-1', ?, ?, '[4]', 'go', 0.9, 'accepted', ?)`,
    );
    insert.run("old-suggestion", 1, "Old text", at(31));
    insert.run("young-suggestion", 2, "New text", at(5));

    await runDailyJob(host(fixture));

    expect(fixture.db.prepare("SELECT id, text, cuts, kind, outcome FROM reply_suggestions ORDER BY id").all()).toEqual([
      { id: "old-suggestion", text: null, cuts: null, kind: "go", outcome: "accepted" },
      { id: "young-suggestion", text: "New text", cuts: "[4]", kind: "go", outcome: "accepted" },
    ]);
  });

  it("keeps the other parts running when memory fails", async () => {
    const fixture = await open();
    const calls: string[] = [];
    const warnings: string[] = [];
    const report = await runDailyJob(
      { ...host(fixture), logger: { warn: (message) => warnings.push(message) } },
      fakeParts(true, calls),
    );

    expect(report).toEqual({ memory: "failed", workers: "ok", media: "ok", models: "ok", documents: "ok", workspace: "ok", suggestions: "ok" });
    expect(calls).toEqual(["memory", "workers", "media", "models", "documents", "workspace", "suggestions"]);
    expect(warnings).toHaveLength(1);
  });

  it("reports a failed part without a logger and still returns", async () => {
    const fixture = await open();
    const report = await runDailyJob(host(fixture), fakeParts(true, []));

    expect(report.memory).toBe("failed");
    expect(report.models).toBe("ok");
  });
});

describe("startDailyJob", () => {
  it("arms one 04:00 timer, runs once, arms the next day, and stops", async () => {
    const fixture = await open();
    const cache = plantCacheFile(fixture.dataDir, "old.bin", 30);
    let clock = new Date(2026, 4, 20, 3, 0, 0, 0);
    let armedAgain: (() => void) | undefined;
    const second = new Promise<void>((resolve) => {
      armedAgain = resolve;
    });
    const armed: { readonly ms: number; readonly run: () => void; canceled: boolean }[] = [];
    const later = (ms: number, run: () => void) => {
      const entry = { ms, run, canceled: false };
      armed.push(entry);
      if (armed.length === 2) armedAgain?.();
      return {
        unref() {
          return undefined;
        },
        cancel() {
          entry.canceled = true;
        },
      };
    };
    const stop = startDailyJob(host(fixture, () => clock), later);

    expect(armed).toHaveLength(1);
    expect(armed[0]?.ms).toBe(HOUR_MS);
    expect(existsSync(cache)).toBe(true);

    clock = new Date(2026, 4, 20, 4, 0, 0, 0);
    armed[0]?.run();
    await second;

    expect(armed).toHaveLength(2);
    expect(armed[1]?.ms).toBe(DAY_MS);
    expect(existsSync(cache)).toBe(false);

    stop();
    armed[1]?.run();

    expect(armed).toHaveLength(2);
    expect(armed[1]?.canceled).toBe(true);
  });
});
