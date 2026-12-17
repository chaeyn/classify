import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { createWorkerWatcher, type WorkerHost } from "./launch.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dirs: string[] = [];
const closers: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createHost(timeoutMs = 0): { file: string; db: DatabaseSync; host: WorkerHost; logs: LogEntry[] } {
  const dir = mkdtempSync(join(tmpdir(), "test-box-"));
  dirs.push(dir);
  const file = join(dir, "maru.db");
  const db = openDatabase(file, { timeoutMs });
  migrate(db);
  closers.push(() => {
    db.close();
  });
  const logs: LogEntry[] = [];
  const host = {
    db,
    hub: { flush: () => undefined },
    now: () => new Date(NOW),
    dataDir: dir,
    runEnv: {},
    log: (level: string, event: string, fields: Readonly<Record<string, string>>) => {
      logs.push({ level, event, fields });
    },
  } as unknown as WorkerHost;
  return { file, db, host, logs };
}

interface LogEntry {
  readonly level: string;
  readonly event: string;
  readonly fields: Readonly<Record<string, string>>;
}

async function waitFor(check: () => boolean, what: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

describe("worker watcher", () => {
  it("logs a locked database in closeDrafts and closes the turn on a later tick", async () => {
    const { file, db, host, logs } = createHost();
    const watcher = createWorkerWatcher(host, 5);
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    const blocker = new DatabaseSync(file, { timeout: 0 });
    try {
      watcher.start();
      blocker.exec("BEGIN IMMEDIATE");
      await waitFor(() => logs.length > 0 || rejections.length > 0, "the watcher to hit the locked database");
      expect(rejections).toEqual([]);
      expect(logs[0]).toMatchObject({ level: "error", event: "worker-draft-close" });
      expect(logs[0]?.fields.problem).toContain("database is locked");
      blocker.exec("ROLLBACK");
      db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run("bot-1", "Bot", NOW);
      db.prepare("INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES (?, ?, 'worker', ?, ?)").run(
        "conv-worker",
        "bot-1",
        "Draft",
        NOW,
      );
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued) VALUES (?, ?, 'worker-stream', 'running', ?, NULL, '[]', NULL, 0)",
      ).run("turn-1", "conv-worker", NOW);
      await waitFor(() => db.prepare("SELECT status FROM turns WHERE id = ?").get("turn-1")?.["status"] === "done", "the next tick to close the turn");
    } finally {
      process.off("unhandledRejection", onRejection);
      if (blocker.isTransaction) blocker.exec("ROLLBACK");
      blocker.close();
      await watcher.stop();
    }
  });

  it("clears the timers it started when stopped", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { host } = createHost();
      const watcher = createWorkerWatcher(host, 60_000);
      watcher.start();
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      await watcher.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
