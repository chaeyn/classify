import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runEnvOf } from "../daemon/run-env.js";
import { migrate, openDatabase } from "../db/database.js";
import type { Worker } from "@chaeyn/classify-protocol";
import { readWorker } from "./workers.js";
import { watchCommandReports, type WorkerHost } from "./launch.js";

const BASE = Date.parse("2026-02-01T00:00:00.000Z");
const PAIRED_AT = "2026-01-02T03:04:05.000Z";
const dirs: string[] = [];
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  readonly host: WorkerHost;
  readonly db: DatabaseSync;
  readonly dir: string;
  readonly flushes: () => number;
  setNow(at: number): void;
  addWorker(id: string, options?: { readonly progressEverySeconds?: number; readonly folder?: string; readonly runId?: string }): {
    readonly work: string;
    readonly runId: string;
    readonly runDir: string;
  };
}

function fixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "cmd-progress-"));
  dirs.push(dir);
  const db = openDatabase(join(dir, "maru.db"));
  closers.push(() => {
    db.close();
  });
  migrate(db);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-1', 'test-box', 'primary', ?)").run(PAIRED_AT);
  db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Ada', ?)").run(PAIRED_AT);
  db.prepare(
    "INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('conv-1', 'bot-1', 'main', 'Main', ?)",
  ).run(PAIRED_AT);
  mkdirSync(join(dir, "runs"), { recursive: true });
  const tmuxDir = join(dir, "tmux");
  mkdirSync(tmuxDir, { recursive: true });
  const runEnv = runEnvOf({ ...process.env, TMUX_TMPDIR: tmuxDir });
  let at = BASE;
  let flushed = 0;
  const host = {
    db,
    dataDir: dir,
    runEnv,
    now: () => new Date(at),
    hub: {
      flush: () => {
        flushed += 1;
      },
    },
    log: () => undefined,
  } as unknown as WorkerHost;
  return {
    host,
    db,
    dir,
    flushes: () => flushed,
    setNow: (value) => {
      at = value;
    },
    addWorker: (id, options = {}) => {
      const work = options.folder ?? join(dir, `work-${id}`);
      mkdirSync(work, { recursive: true });
      const runId = options.runId ?? `20260102-0304-${id}`;
      const runDir = join(dir, "runs", runId);
      mkdirSync(runDir, { recursive: true });
      db.prepare(
        `INSERT INTO workers (
          id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, progress, activity,
          stop_requested, seen, device_id, folder, placement_reason, tmux_target, transcript_conversation_id,
          capabilities, links, inbox, started_at, updated_at, model, account, command, progress_file, progress_every_seconds
        ) VALUES (?, 'bot-1', 'conv-1', NULL, 'command', NULL, ?, 'running', 'Report', NULL, NULL,
          0, 1, 'dev-1', ?, NULL, ?, NULL, '["stop","rerun","terminal"]', NULL, '[]', ?, ?, NULL, NULL, 'echo hi', '.classify-progress.md', ?)`,
      ).run(id, `Run command: echo hi`, work, `maru-w-${id}:${runId}`, PAIRED_AT, PAIRED_AT, options.progressEverySeconds ?? 1);
      return { work, runId, runDir };
    },
  };
}

function workerOf(db: DatabaseSync, id: string): Worker {
  const worker = readWorker(db, id);
  if (worker === null) throw new Error(`no worker ${id}`);
  return worker;
}

function eventsFor(db: DatabaseSync, id: string): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'worker' AND ref = ?").get(id);
  return row === undefined ? 0 : Number(row["n"]);
}

describe("command Worker progress", () => {
  it("stores a changed report and plain activity, sends one event, and ignores unchanged reads", async () => {
    const fx = fixture();
    const worker = fx.addWorker("wrk-1", { progressEverySeconds: 1 });
    const report = join(worker.work, ".classify-progress.md");
    writeFileSync(report, "# **Training** `step 1`\n- [ ] finish\n");
    await watchCommandReports(fx.host);
    const first = workerOf(fx.db, "wrk-1");
    expect(first).toMatchObject({
      progress: "# **Training** `step 1`\n- [ ] finish",
      activity: "Training step 1",
      updatedAt: new Date(BASE).toISOString(),
    });
    expect(eventsFor(fx.db, "wrk-1")).toBe(1);
    expect(fx.flushes()).toBe(1);

    fx.setNow(BASE + 500);
    const snapshot = workerOf(fx.db, "wrk-1");
    await watchCommandReports(fx.host);
    expect(workerOf(fx.db, "wrk-1")).toEqual(snapshot);
    fx.setNow(BASE + 1_000);
    await watchCommandReports(fx.host);
    expect(workerOf(fx.db, "wrk-1")).toEqual(snapshot);
    expect(eventsFor(fx.db, "wrk-1")).toBe(1);
    expect(fx.flushes()).toBe(1);

    writeFileSync(report, "## Epoch 2\n- [x] done\n");
    fx.setNow(BASE + 2_000);
    await watchCommandReports(fx.host);
    const second = workerOf(fx.db, "wrk-1");
    expect(second).toMatchObject({ progress: "## Epoch 2\n- [x] done", activity: "Epoch 2" });
    expect(second.updatedAt).toBe(new Date(BASE + 2_000).toISOString());
    expect(eventsFor(fx.db, "wrk-1")).toBe(2);
    expect(fx.flushes()).toBe(2);

    writeFileSync(report, "# Big\n" + "x".repeat(5000));
    fx.setNow(BASE + 3_000);
    await watchCommandReports(fx.host);
    const clipped = workerOf(fx.db, "wrk-1");
    expect(clipped.progress?.length).toBeLessThanOrEqual(4000);
    expect(clipped.progress?.endsWith("\n[report clipped]")).toBe(true);
    expect(clipped.activity).toBe("Big");

    writeFileSync(report, "# Report\nAPI_KEY=supersecret\n");
    fx.setNow(BASE + 4_000);
    await watchCommandReports(fx.host);
    const redacted = workerOf(fx.db, "wrk-1");
    expect(redacted.progress).toBe("# Report\n[redacted]");
    expect(redacted.progress).not.toContain("supersecret");
    expect(redacted.activity).toBe("Report");

    writeFileSync(report, "");
    fx.setNow(BASE + 5_000);
    await watchCommandReports(fx.host);
    expect(workerOf(fx.db, "wrk-1").progress).toBe("# Report\n[redacted]");
    expect(eventsFor(fx.db, "wrk-1")).toBe(4);
  });

  it("falls back to the last 12 meaningful output lines, and the file wins once it has content", async () => {
    const fx = fixture();
    const worker = fx.addWorker("wrk-out");
    const report = join(worker.work, ".classify-progress.md");
    const lines = Array.from({ length: 15 }, (_, index) => `\u001b[32mline ${String(index + 1)}\u001b[0m\r`);
    lines[5] = "   ";
    writeFileSync(join(worker.runDir, "output.log"), `${lines.join("\n")}\n`);
    await watchCommandReports(fx.host);
    const fallback = workerOf(fx.db, "wrk-out");
    expect(fallback.progress?.startsWith("```\n")).toBe(true);
    expect(fallback.progress?.endsWith("\n```")).toBe(true);
    expect(fallback.progress).not.toContain("line 2\\n");
    expect(fallback.progress).toContain("line 3\n");
    expect(fallback.progress).toContain("line 15");
    expect(fallback.progress).not.toContain("\u001b");
    expect(fallback.progress).not.toContain("\r");
    expect(fallback.activity).toBe("line 3");

    writeFileSync(join(worker.runDir, "output.log"), `${lines.join("\n")}\nline 16\n`);
    fx.setNow(BASE + 1_000);
    await watchCommandReports(fx.host);
    const updated = workerOf(fx.db, "wrk-out");
    expect(updated.progress).toContain("line 16");
    expect(updated.progress).not.toContain("line 3\n");

    writeFileSync(report, "# File wins\n- [x] one\n");
    fx.setNow(BASE + 2_000);
    await watchCommandReports(fx.host);
    const file = workerOf(fx.db, "wrk-out");
    expect(file.progress).toBe("# File wins\n- [x] one");
    expect(file.activity).toBe("File wins");

    writeFileSync(report, "");
    fx.setNow(BASE + 3_000);
    await watchCommandReports(fx.host);
    expect(workerOf(fx.db, "wrk-out").progress).toBe("# File wins\n- [x] one");
  });

  it("waits for progressEverySeconds before reading again", async () => {
    const fx = fixture();
    const worker = fx.addWorker("wrk-slow", { progressEverySeconds: 10 });
    const report = join(worker.work, ".classify-progress.md");
    writeFileSync(report, "# One");
    await watchCommandReports(fx.host);
    expect(workerOf(fx.db, "wrk-slow").progress).toBe("# One");
    writeFileSync(report, "# Two");
    fx.setNow(BASE + 5_000);
    await watchCommandReports(fx.host);
    expect(workerOf(fx.db, "wrk-slow").progress).toBe("# One");
    fx.setNow(BASE + 10_000);
    await watchCommandReports(fx.host);
    expect(workerOf(fx.db, "wrk-slow").progress).toBe("# Two");
  });

  it("reads two Workers on one device in one batch and clips long output lines", async () => {
    const fx = fixture();
    const first = fx.addWorker("wrk-a", { runId: "20260102-0304-a" });
    const second = fx.addWorker("wrk-b", { runId: "20260102-0304-b" });
    writeFileSync(join(first.work, ".classify-progress.md"), "# A");
    writeFileSync(join(second.runDir, "output.log"), `${"y".repeat(300)}\n`);
    await watchCommandReports(fx.host);
    expect(workerOf(fx.db, "wrk-a")).toMatchObject({ progress: "# A", activity: "A" });
    const b = workerOf(fx.db, "wrk-b");
    expect(b.progress).toContain("```\n");
    expect(b.progress).toContain("y".repeat(200));
    expect(b.progress).not.toContain("y".repeat(201));
    expect(b.activity).toBe("y".repeat(200));
    expect(eventsFor(fx.db, "wrk-a")).toBe(1);
    expect(eventsFor(fx.db, "wrk-b")).toBe(1);
    expect(fx.flushes()).toBe(1);
    expect(second.runDir).not.toBe(first.runDir);
  });
});
