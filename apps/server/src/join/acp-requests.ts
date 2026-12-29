import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DeviceParams, DeviceResult } from "@chaeyn/classify-protocol";
import { isEnvName } from "@chaeyn/classify-runner";
import { acpEngine, isAcpSignInNeeded, startAcpWorker, type AcpTurn, type AcpWorker } from "../engines/acp.js";
import { acpEngineEntry, type AcpEngineEntry } from "../engines/acp-engines.js";
import { notInstalledText, resolveEngine } from "../engines/resolve.js";
import { rowChanges, type RowChange, type StoredRow } from "../engines/rows.js";
import type { TranscriptRow } from "../engines/transcript.js";
import { ensureScratchDir, scratchName } from "../daemon/paths.js";
import { MethodError } from "../protocol/errors.js";
import { ACP_RESTART_PROGRESS } from "../workers/acp-workers.js";
import { clearWorkerDelta, noteWorkerDelta } from "../workers/stream-relay.js";
import type { DeviceRequestHandlers } from "./requests.js";
import { forgetWatchedWorker, recordWorkerEvent, watchWorker } from "./worker-events.js";

const PROBLEM_MAX = 2000;
const TEXT_MAX = 100_000;
const NAME_MAX = 200;
const ARGUMENTS_MAX = 4000;
const RESULT_MAX = 8000;
const PURPOSE_MAX = 160;
const PROCESS_GONE = "the worker's agent process is gone";

interface AcpDeps {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
}

interface JoinedAcp {
  readonly worker: string;
  readonly session: string;
  readonly agent: AcpWorker;
  readonly entry: AcpEngineEntry;
  readonly deps: AcpDeps;
  stored: readonly TranscriptRow[];
  sent: number;
  turns: number;
  stopping: boolean;
  closing: boolean;
  settled: boolean;
  failure: string | null;
  readonly done: Promise<void>;
  resolve: () => void;
}

const bySession = new Map<string, JoinedAcp>();
const byWorker = new Map<string, JoinedAcp>();

export function acpRequestHandlers(deps: AcpDeps): DeviceRequestHandlers {
  return {
    "worker.acp.start": (params) => startJoined(deps, params),
    "worker.acp.steer": (params) => steerJoined(params),
    "worker.acp.stop": (params) => stopJoined(params),
  };
}

export async function closeJoinedAcp(): Promise<void> {
  const lives = [...bySession.values()];
  for (const live of lives) {
    live.closing = true;
    clearWorkerDelta(live.worker);
  }
  await Promise.all(lives.map((live) => live.agent.stop().catch(() => undefined)));
  bySession.clear();
  byWorker.clear();
}

export function settleRestartedAcpWorkers(db: DatabaseSync, now = new Date()): void {
  const rows = db.prepare("SELECT worker, tmux FROM device_workers WHERE tmux LIKE 'acp-%' ORDER BY worker").all();
  for (const row of rows) {
    const worker = String(row["worker"]);
    const tmux = String(row["tmux"]);
    recordWorkerEvent(db, {
      worker,
      tmux,
      time: now.toISOString(),
      run: "interrupted",
      turnEnded: false,
      rows: [],
      progress: ACP_RESTART_PROGRESS,
    });
    forgetWatchedWorker(db, worker);
  }
}

async function startJoined(deps: AcpDeps, params: DeviceParams<"worker.acp.start">): Promise<DeviceResult<"worker.acp.start">> {
  if (!Object.keys(params.env).every(isEnvName)) {
    throw new MethodError("invalid_params", "env has a name that is not an environment variable name");
  }
  const entry = acpEngineEntry(params.engine);
  if (entry === null) return { session: null, problem: `the engine ${params.engine} is not an ACP engine`.slice(0, PROBLEM_MAX) };
  const existing = byWorker.get(params.worker);
  if (existing !== undefined && !existing.settled) return { session: existing.session, problem: null };
  const engine = acpEngine(entry);
  const located = await resolveEngine(engine, deps.runEnv);
  if (!located.found) return { session: null, problem: notInstalledText(engine, located.checked, PROBLEM_MAX) };
  const folder = expandHome(params.folder, homeOf(deps.runEnv));
  if (!existsSync(folder)) return { session: null, problem: `the folder ${params.folder} does not exist`.slice(0, PROBLEM_MAX) };
  let agent: AcpWorker;
  try {
    const scratch = await ensureScratchDir(deps.dataDir, "workers", scratchName(params.worker));
    agent = await startAcpWorker(entry, {
      folder,
      prompt: params.prompt,
      mode: params.mode,
      env: { ...deps.runEnv, ...params.env, TMPDIR: scratch },
      ...(params.authMethod === undefined ? {} : { authMethod: params.authMethod }),
    });
  } catch (error) {
    return { session: null, problem: startProblem(entry, error) };
  }
  const session = `acp-${randomUUID()}`;
  let resolve: () => void = () => undefined;
  const done = new Promise<void>((settle) => {
    resolve = settle;
  });
  const live: JoinedAcp = {
    worker: params.worker,
    session,
    agent,
    entry,
    deps,
    stored: [],
    sent: 0,
    turns: 1,
    stopping: false,
    closing: false,
    settled: false,
    failure: null,
    done,
    resolve,
  };
  bySession.set(session, live);
  byWorker.set(params.worker, live);
  watchWorker(deps.db, params.worker, session, null);
  agent.onRows((rows) => {
    noteRows(live, rows, false, false);
  });
  noteRows(live, agent.rows, false, false);
  void agent.first.then(
    () => {
      onTurnEnded(live);
    },
    (error: unknown) => {
      onTurnFailed(live, error);
    },
  );
  void agent.exited.then((code) => {
    finish(live, code);
  });
  return { session, problem: null };
}

function steerJoined(params: DeviceParams<"worker.acp.steer">): Record<string, never> {
  const live = bySession.get(params.session);
  if (live === undefined || live.settled || live.stopping) throw new MethodError("unavailable", PROCESS_GONE);
  track(live, live.agent.steer(params.text));
  return {};
}

async function stopJoined(params: DeviceParams<"worker.acp.stop">): Promise<Record<string, never>> {
  const live = bySession.get(params.session);
  if (live === undefined || live.settled) return {};
  if (!live.stopping) {
    live.stopping = true;
    await live.agent.stop().catch(() => undefined);
  }
  await live.done;
  return {};
}

function track(live: JoinedAcp, turn: Promise<AcpTurn>): void {
  live.turns += 1;
  turn.then(
    () => {
      onTurnEnded(live);
    },
    (error: unknown) => {
      onTurnFailed(live, error);
    },
  );
}

function onTurnEnded(live: JoinedAcp): void {
  live.turns -= 1;
  if (live.closing || live.settled) return;
  const ended = live.turns === 0;
  noteRows(live, live.agent.rows, ended, ended);
}

function onTurnFailed(live: JoinedAcp, error: unknown): void {
  live.turns -= 1;
  if (live.closing || live.settled || live.stopping) return;
  live.failure ??= error instanceof Error ? error.message : "the agent did not answer";
  void live.agent.stop().catch(() => undefined);
}

function finish(live: JoinedAcp, code: number | null): void {
  if (live.settled) return;
  live.settled = true;
  clearWorkerDelta(live.worker);
  bySession.delete(live.session);
  if (byWorker.get(live.worker) === live) byWorker.delete(live.worker);
  if (!live.closing) {
    const changes = clipChanges(rowChanges(live.stored, live.agent.rows, live.sent));
    live.stored = live.agent.rows;
    live.sent = live.agent.rows.length;
    const link = live.agent.linkFailure();
    const run = live.stopping ? "stopped" : link !== null || live.failure !== null || code !== 0 ? "failed" : "succeeded";
    recordWorkerEvent(live.deps.db, {
      worker: live.worker,
      tmux: live.session,
      time: new Date().toISOString(),
      run,
      turnEnded: false,
      rows: changes,
      progress: run === "failed" ? failProgress(live, link, code) : null,
    });
    forgetWatchedWorker(live.deps.db, live.worker);
  }
  live.resolve();
}

function noteRows(live: JoinedAcp, rows: readonly TranscriptRow[], all: boolean, turnEnded: boolean): void {
  if (live.settled || live.closing) return;
  const trailing = rows.at(-1);
  if (!all && live.turns > 0 && trailing?.kind === "assistant") noteWorkerDelta(live.worker, live.session, trailing.text);
  else clearWorkerDelta(live.worker);
  const settled = rows.slice(0, all || live.turns === 0 ? rows.length : settledCount(rows));
  const changes = clipChanges(rowChanges(live.stored, settled, live.sent));
  live.stored = settled;
  live.sent = settled.length;
  if (changes.length === 0 && !turnEnded) return;
  recordWorkerEvent(live.deps.db, {
    worker: live.worker,
    tmux: live.session,
    time: new Date().toISOString(),
    run: "running",
    turnEnded,
    rows: changes,
    progress: null,
  });
}

function settledCount(rows: readonly TranscriptRow[]): number {
  return rows.at(-1)?.kind === "assistant" ? rows.length - 1 : rows.length;
}

function clipChanges(changes: readonly RowChange[]): RowChange[] {
  return changes.map((change) => ({ type: change.type, index: change.index, row: clipStored(change.row) }));
}

function clipStored(row: StoredRow): StoredRow {
  if (row.kind === "step") {
    return {
      ...row,
      callId: row.callId.slice(0, NAME_MAX),
      tool: row.tool.slice(0, NAME_MAX),
      summary: row.summary.slice(0, TEXT_MAX),
      ...(row.arguments === undefined ? {} : { arguments: row.arguments.slice(0, ARGUMENTS_MAX) }),
      ...(row.result === undefined ? {} : { result: row.result.slice(0, RESULT_MAX) }),
      ...(row.purpose === undefined ? {} : { purpose: row.purpose.slice(0, PURPOSE_MAX) }),
    };
  }
  return { ...row, text: row.text.slice(0, TEXT_MAX) };
}

function failProgress(live: JoinedAcp, link: string | null, code: number | null): string {
  if (live.failure !== null) return live.failure.slice(0, PROBLEM_MAX);
  if (link !== null) return link.slice(0, PROBLEM_MAX);
  if (code === null) return `${live.entry.label} ended on a signal`;
  return `${live.entry.label} exited with code ${String(code)}`;
}

function startProblem(entry: AcpEngineEntry, error: unknown): string {
  if (isAcpSignInNeeded(error)) return `${entry.label} is not signed in on this device`.slice(0, PROBLEM_MAX);
  const message = error instanceof Error ? error.message : "the agent did not answer";
  return `${entry.label} did not start: ${message}`.slice(0, PROBLEM_MAX);
}

function homeOf(env: NodeJS.ProcessEnv): string {
  const home = env["HOME"];
  return home === undefined || home === "" ? homedir() : home;
}

function expandHome(folder: string, home: string): string {
  if (folder === "~") return home;
  if (folder.startsWith("~/")) return join(home, folder.slice(2));
  return folder;
}
