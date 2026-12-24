import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { runEnvOf } from "../daemon/run-env.js";
import { killTestTmux, registerTestTmuxDir, tmuxWindows as windows, until } from "../workers/tmux-world.test-util.js";
import { workerRequestHandlers } from "./worker-requests.js";
import {
  ackWorkerEvents,
  checkDeviceWorkers,
  countDeviceWorkers,
  limitWorkerEvents,
  readWorkerEvents,
  workerEventHandlers,
  type WorkerEventDeps,
  type WorkerEventRow,
} from "./worker-events.js";
import { systemPath } from "../test/system-path.test-util.js";

const AGENT_SCRIPT = `#!/bin/sh
prompt=""
for prompt in "$@"; do :; done
dir=$(printf '%s\\n' "$prompt" | sed -n 's/^Classify run folder: //p')
printf 'ready\\n'
while IFS= read -r line; do
  printf '%s\\n' "$line" >> "$dir/input.log"
done
`;

const boxes: string[] = [];

function box(): { readonly home: string; readonly dataDir: string; readonly work: string; readonly runEnv: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), "classify-home-"));
  boxes.push(home);
  const work = join(home, "work");
  const bin = join(home, "bin");
  const tmuxDir = join(home, "tmux");
  for (const dir of [work, bin, tmuxDir]) mkdirSync(dir, { recursive: true });
  registerTestTmuxDir(tmuxDir);
  writeFileSync(join(bin, "claude"), AGENT_SCRIPT);
  chmodSync(join(bin, "claude"), 0o755);
  const runEnv = runEnvOf({
    ...process.env,
    HOME: home,
    PATH: `${bin}${delimiter}${systemPath()}`,
    TMUX_TMPDIR: tmuxDir,
  });
  return { home, dataDir: join(home, "maru"), work, runEnv };
}

function store(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, "maru.db"));
  migrate(db);
  return db;
}

afterEach(() => {
  for (const home of boxes.splice(0)) {
    killTestTmux(runEnvOf({ ...process.env, HOME: home, TMUX_TMPDIR: join(home, "tmux") }));
    rmSync(home, { recursive: true, force: true });
  }
});

const context = { signal: new AbortController().signal, part: () => undefined };

const EVENT_DEADLINE_MS = 20_000;

async function storedEvents(deps: WorkerEventDeps, count: number): Promise<WorkerEventRow[]> {
  const deadline = Date.now() + EVENT_DEADLINE_MS;
  for (;;) {
    await checkDeviceWorkers(deps, new Date("2026-01-02T03:05:05.000Z"));
    const events = readWorkerEvents(deps.db, null, 50);
    if (events.length >= count) return events;
    if (Date.now() > deadline) throw new Error(`timed out waiting for a stored event; watched ${String(countDeviceWorkers(deps.db))}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function startWorker(world: ReturnType<typeof box>, db: DatabaseSync, worker: string): Promise<string> {
  const handlers = workerRequestHandlers({ db, dataDir: world.dataDir, runEnv: world.runEnv });
  const started = await handlers["worker.start"]?.(
    { worker, engine: "claude-code", folder: world.work, prompt: "say hello", env: {} },
    context,
  );
  const tmux = started?.tmux ?? "";
  await until(() => windows(world.runEnv), (list) => list.includes(tmux), "the run window");
  return tmux;
}

describe("worker event batches", () => {
  it("returns a short batch once the frame budget is reached, and always one event", () => {
    const huge = { id: 1, text: "x".repeat(800_000) };
    const next = { id: 2, text: "y" };
    expect(limitWorkerEvents([huge, next])).toEqual([huge]);
    expect(limitWorkerEvents([next, { id: 3, text: "z" }])).toEqual([next, { id: 3, text: "z" }]);
    expect(limitWorkerEvents([])).toEqual([]);
  });
});

describe("worker events on a joined device", () => {
  it("stores one event when the run ends, drops the watched row, and hands the events out in id order", async () => {
    const world = box();
    const db = store(world.dataDir);
    const deps = { db, dataDir: world.dataDir, runEnv: world.runEnv };
    try {
      const tmux = await startWorker(world, db, "wrk-1");
      expect(countDeviceWorkers(db)).toBe(1);

      await checkDeviceWorkers(deps, new Date("2026-01-02T03:04:05.000Z"));
      expect(readWorkerEvents(db, null, 50)).toEqual([]);
      expect(countDeviceWorkers(db)).toBe(1);

      const handlers = workerRequestHandlers({ db, dataDir: world.dataDir, runEnv: world.runEnv });
      await handlers["worker.stop"]?.({ tmux }, context);
      await until(() => windows(world.runEnv), (list) => !list.includes(tmux), "the run window to close");

      const first = await storedEvents(deps, 1);
      expect(first).toHaveLength(1);
      expect(first[0]).toMatchObject({ worker: "wrk-1", tmux, run: "stopped", turnEnded: false });
      expect(countDeviceWorkers(db)).toBe(0);

      const secondTmux = await startWorker(world, db, "wrk-2");
      expect(countDeviceWorkers(db)).toBe(1);
      await handlers["worker.stop"]?.({ tmux: secondTmux }, context);
      await until(() => windows(world.runEnv), (list) => !list.includes(secondTmux), "the second run window to close");
      const events = await storedEvents(deps, 2);
      expect(events.map((event) => event.worker)).toEqual(["wrk-1", "wrk-2"]);
      expect(events.map((event) => event.id)).toEqual([...events.map((event) => event.id)].sort((a, b) => a - b));

      const asked = workerEventHandlers(deps)["worker.events"]?.({ after: null, limit: 50 }, context);
      expect(asked).toEqual({ events });
      expect(workerEventHandlers(deps)["worker.events"]?.({ after: events[0]?.id ?? 0, limit: 50 }, context)).toEqual({
        events: [events[1]],
      });

      expect(workerEventHandlers(deps)["worker.events.ack"]?.({ through: events[1]?.id ?? 0 }, context)).toEqual({});
      expect(readWorkerEvents(db, null, 50)).toEqual([]);
      ackWorkerEvents(db, 0);
      expect(readWorkerEvents(db, 0, 50)).toEqual([]);
    } finally {
      db.close();
    }
  }, 60_000);
});
