import type { DatabaseSync } from "node:sqlite";
import type { DeviceParams, DeviceResult } from "@chaeyn/classify-protocol";
import type { RowChange } from "../engines/rows.js";
import type { RunsSource, TmuxTarget } from "@chaeyn/classify-runner";
import { workerEngineName } from "../engines/followers.js";
import { ENGINES } from "../engines/worker.js";
import { parseWorkerTarget, readScreen, readSourceRunFact } from "../workers/launch.js";
import { openLocalSource } from "../runs/runs.js";
import { liveWorkerDeltas } from "../workers/stream-relay.js";
import type { DeviceRequestHandlers } from "./requests.js";

const WORKER_WATCH_MS = 5_000;

const EVENT_FRAME_BUDGET = 700_000;

export type WorkerWatchTimer = (run: () => void, intervalMs: number) => () => void;

export interface WorkerEventDeps {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
}

export interface WorkerEventRow {
  readonly id: number;
  readonly worker: string;
  readonly tmux: string;
  readonly time: string;
  readonly run: string;
  readonly turnEnded: boolean;
  readonly rows: readonly RowChange[];
  readonly progress: string | null;
  readonly screen?: string | null;
}

interface RecordedWorkerEvent {
  readonly worker: string;
  readonly tmux: string;
  readonly time: string;
  readonly run: string;
  readonly turnEnded: boolean;
  readonly rows: readonly RowChange[];
  readonly progress: string | null;
  readonly screen?: string | null;
}

interface DeviceWorkerRow {
  readonly worker: string;
  readonly tmux: string;
  readonly run: string;
  readonly turnEnded: boolean;
  readonly engine: string | null;
  readonly screen: string | null;
  readonly answered: number;
}

const SCREEN_CLEARED = "";

interface WorkerWatchOptions extends WorkerEventDeps {
  readonly fail?: (message: string) => void;
  readonly timer?: WorkerWatchTimer;
}

export interface WorkerWatch {
  readonly check: () => void;
  readonly stop: () => void;
}

export function watchWorker(db: DatabaseSync, worker: string, tmux: string, engine: string | null): void {
  db.prepare(
    "INSERT INTO device_workers (worker, tmux, run, turn_ended, engine, screen, answered) VALUES (?, ?, 'running', 0, ?, NULL, 0) ON CONFLICT (worker) DO UPDATE SET tmux = excluded.tmux, run = excluded.run, turn_ended = excluded.turn_ended, engine = excluded.engine, screen = NULL, answered = 0",
  ).run(worker, tmux, engine);
}

export function countDeviceWorkers(db: DatabaseSync): number {
  const row = db.prepare("SELECT COUNT(*) AS watched FROM device_workers").get();
  return row === undefined ? 0 : Number(row["watched"]);
}

export async function checkDeviceWorkers(deps: WorkerEventDeps, now: Date): Promise<void> {
  const rows = deviceWorkerRows(deps.db);
  if (rows.length === 0) return;
  const source = openLocalSource(deps.dataDir, deps.runEnv).source;
  for (const row of rows) {
    const parsed = parseWorkerTarget(row.tmux);
    if (parsed === null) continue;
    const next = await readSourceRunFact(source, parsed.id).catch(() => null);
    if (next === null) continue;
    if (next.run !== row.run || next.turnEnded !== row.turnEnded) {
      appendWorkerEvent(deps.db, row, next.run, next.turnEnded, now);
      if (next.run === "running") updateDeviceWorker(deps.db, row.worker, next.run, next.turnEnded);
      else forgetDeviceWorker(deps.db, row.worker);
    }
    if (next.run === "running") await checkScreen(deps.db, source, parsed.target, { ...row, turnEnded: next.turnEnded }, now);
  }
}

async function checkScreen(db: DatabaseSync, source: RunsSource, target: TmuxTarget, row: DeviceWorkerRow, now: Date): Promise<void> {
  const name = workerEngineName(row.engine);
  const engine = name === null ? undefined : ENGINES[name];
  if (engine?.prompts === undefined) return;
  const prompts = engine.prompts;
  const asked = row.screen !== null;
  const read = await readScreen(source, target, engine, prompts[row.answered - 1] ?? null, !asked).catch(() => null);
  if (read === null) return;
  const screen = read.reason !== null && asked && row.turnEnded ? null : read.reason;
  const answered = read.answered === null ? 0 : prompts.indexOf(read.answered) + 1;
  if (screen === row.screen && answered === row.answered) return;
  db.prepare("UPDATE device_workers SET screen = ?, answered = ? WHERE worker = ?").run(screen, answered, row.worker);
  if (screen === row.screen) return;
  recordWorkerEvent(db, {
    worker: row.worker,
    tmux: row.tmux,
    time: now.toISOString(),
    run: "running",
    turnEnded: row.turnEnded,
    rows: [],
    progress: null,
    screen,
  });
}

export function readWorkerEvents(db: DatabaseSync, after: number | null, limit: number): WorkerEventRow[] {
  const rows = db
    .prepare("SELECT id, worker, tmux, time, run, turn_ended, rows, progress, screen FROM worker_outbox WHERE id > ? ORDER BY id LIMIT ?")
    .all(after ?? 0, limit);
  return rows.map((row) => ({
    id: Number(row["id"]),
    worker: String(row["worker"]),
    tmux: String(row["tmux"]),
    time: String(row["time"]),
    run: String(row["run"]),
    turnEnded: Number(row["turn_ended"]) !== 0,
    rows: rowsOf(row["rows"]),
    progress: typeof row["progress"] === "string" ? row["progress"] : null,
    ...screenOf(row["screen"]),
  }));
}

function screenOf(value: unknown): { readonly screen?: string | null } {
  if (typeof value !== "string") return {};
  return { screen: value === SCREEN_CLEARED ? null : value };
}

export function recordWorkerEvent(db: DatabaseSync, event: RecordedWorkerEvent): void {
  db.prepare("INSERT INTO worker_outbox (worker, tmux, time, run, turn_ended, rows, progress, screen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    event.worker,
    event.tmux,
    event.time,
    event.run,
    event.turnEnded ? 1 : 0,
    event.rows.length === 0 ? null : JSON.stringify(event.rows),
    event.progress,
    event.screen === undefined ? null : (event.screen ?? SCREEN_CLEARED),
  );
}

export function forgetWatchedWorker(db: DatabaseSync, worker: string): void {
  forgetDeviceWorker(db, worker);
}

export function limitWorkerEvents<T>(events: readonly T[]): T[] {
  const kept: T[] = [];
  let size = 2;
  for (const event of events) {
    const next = Buffer.byteLength(JSON.stringify(event));
    const extra = kept.length === 0 ? next : next + 1;
    if (kept.length > 0 && size + extra > EVENT_FRAME_BUDGET) break;
    kept.push(event);
    size += extra;
  }
  return kept;
}

export function ackWorkerEvents(db: DatabaseSync, through: number): void {
  db.prepare("DELETE FROM worker_outbox WHERE id <= ?").run(through);
}

export function workerEventHandlers(deps: WorkerEventDeps): DeviceRequestHandlers {
  return {
    "worker.events": (params: DeviceParams<"worker.events">): DeviceResult<"worker.events"> => {
      const events = limitWorkerEvents(readWorkerEvents(deps.db, params.after, params.limit));
      const deltas = liveWorkerDeltas().slice(0, 20);
      return deltas.length === 0 ? { events } : { events, deltas };
    },
    "worker.events.ack": (params: DeviceParams<"worker.events.ack">): Record<string, never> => {
      ackWorkerEvents(deps.db, params.through);
      return {};
    },
  };
}

export function startWorkerWatch(options: WorkerWatchOptions): WorkerWatch {
  const check = (): void => {
    checkDeviceWorkers(options, new Date()).catch((error: unknown) => {
      options.fail?.(error instanceof Error ? error.message : "worker watch failed");
    });
  };
  return { check, stop: (options.timer ?? everyInterval)(check, WORKER_WATCH_MS) };
}

function deviceWorkerRows(db: DatabaseSync): DeviceWorkerRow[] {
  const rows = db.prepare("SELECT worker, tmux, run, turn_ended, engine, screen, answered FROM device_workers ORDER BY worker").all();
  return rows.map((row) => ({
    worker: String(row["worker"]),
    tmux: String(row["tmux"]),
    run: String(row["run"]),
    turnEnded: Number(row["turn_ended"]) !== 0,
    engine: typeof row["engine"] === "string" ? row["engine"] : null,
    screen: typeof row["screen"] === "string" ? row["screen"] : null,
    answered: Number(row["answered"]),
  }));
}

function appendWorkerEvent(
  db: DatabaseSync,
  row: DeviceWorkerRow,
  run: string,
  turnEnded: boolean,
  now: Date,
): void {
  recordWorkerEvent(db, { worker: row.worker, tmux: row.tmux, time: now.toISOString(), run, turnEnded, rows: [], progress: null });
}

function rowsOf(value: unknown): readonly RowChange[] {
  if (typeof value !== "string" || value.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as readonly RowChange[]) : [];
  } catch {
    return [];
  }
}

function updateDeviceWorker(db: DatabaseSync, worker: string, run: string, turnEnded: boolean): void {
  db.prepare("UPDATE device_workers SET run = ?, turn_ended = ? WHERE worker = ?").run(run, turnEnded ? 1 : 0, worker);
}

function forgetDeviceWorker(db: DatabaseSync, worker: string): void {
  db.prepare("DELETE FROM device_workers WHERE worker = ?").run(worker);
}

function everyInterval(run: () => void, intervalMs: number): () => void {
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
