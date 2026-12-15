import type { DatabaseSync } from "node:sqlite";
import type { DeviceParams, DeviceResult } from "@chaeyn/maru-protocol";
import { isEnvName, launch, workerSession, type RunId, type RunsSource, type TmuxTarget } from "@chaeyn/maru-runner";
import { MethodError } from "../protocol/errors.js";
import { openLocalSource } from "../runs/runs.js";
import { workerEngineName } from "../engines/followers.js";
import { ENGINES, fullAccessArgs } from "../engines/worker.js";
import { locateLocalEngine, parseWorkerTarget, readSourceRunFact, runEngineOf, steerRun, stopRun } from "../workers/launch.js";
import { localRunSession, RESUME_CONTINUE_PROMPT, RESUME_MISSING_NOTE, resumeArgsFor } from "../workers/session-resume.js";
import type { DeviceRequestHandlers } from "./requests.js";
import { watchWorker } from "./worker-events.js";

interface WorkerRequestDeps {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly now?: () => Date;
}

interface OpenWorkerRun {
  readonly source: RunsSource;
  readonly target: TmuxTarget;
  readonly id: RunId;
}

const PROBLEM_MAX = 2000;

export function workerRequestHandlers(deps: WorkerRequestDeps): DeviceRequestHandlers {
  const now = deps.now ?? (() => new Date());
  return {
    "worker.start": (params) => startWorker(deps, params, now()),
    "worker.resume": (params) => resumeWorker(deps, params, now()),
    "worker.steer": (params) => steerWorker(deps, params),
    "worker.stop": (params) => stopWorker(deps, params),
  };
}

interface LaunchRequest {
  readonly worker: string;
  readonly engine: string;
  readonly folder: string;
  readonly prompt: string;
  readonly env: Readonly<Record<string, string>>;
}

interface LaunchChoice {
  readonly resume?: { readonly session: string; readonly prompt: string };
  readonly prompt?: string;
}

async function startWorker(
  deps: WorkerRequestDeps,
  params: DeviceParams<"worker.start">,
  now: Date,
): Promise<DeviceResult<"worker.start">> {
  if (!Object.keys(params.env).every(isEnvName)) {
    throw new MethodError("invalid_params", "env has a name that is not an environment variable name");
  }
  return launchRequest(deps, params, now, {});
}

async function resumeWorker(
  deps: WorkerRequestDeps,
  params: DeviceParams<"worker.resume">,
  now: Date,
): Promise<DeviceResult<"worker.resume">> {
  if (!Object.keys(params.env).every(isEnvName)) {
    throw new MethodError("invalid_params", "env has a name that is not an environment variable name");
  }
  const parsed = parseWorkerTarget(params.previous);
  if (parsed === null) throw new MethodError("invalid_params", "the tmux target does not name a run");
  let choice: LaunchChoice = {};
  try {
    const source = openLocalSource(deps.dataDir, deps.runEnv).source;
    const fact = await readSourceRunFact(source, parsed.id);
    if (fact?.run === "interrupted") {
      const record = await source.find(parsed.id);
      const session =
        record === null
          ? null
          : await localRunSession(params.engine, deps.runEnv, {
              id: parsed.id,
              startedAt: record.summary.startedAt,
              dir: record.dir,
            });
      choice =
        session === null
          ? { prompt: `${params.prompt}${RESUME_MISSING_NOTE}` }
          : { resume: { session, prompt: RESUME_CONTINUE_PROMPT } };
    }
  } catch {
    choice = {};
  }
  return launchRequest(deps, params, now, choice);
}

async function launchRequest(
  deps: WorkerRequestDeps,
  params: LaunchRequest,
  now: Date,
  choice: LaunchChoice,
): Promise<DeviceResult<"worker.start">> {
  const local = await locateLocalEngine(params.engine, deps.runEnv);
  if (local.problem !== undefined) return { tmux: null, problem: local.problem.slice(0, PROBLEM_MAX) };
  const opened = openLocalSource(deps.dataDir, deps.runEnv);
  const place = { ...opened.place, session: workerSession(params.worker) };
  const flags = fullAccessFlags(params.engine);
  const resumeArgs = choice.resume === undefined ? null : resumeArgsFor(params.engine, choice.resume.session);
  const args = [...flags, ...(resumeArgs ?? [])];
  const outcome = await launch(
    opened.source,
    place,
    {
      engine: runEngineOf(params.engine),
      folder: params.folder,
      prompt: choice.resume !== undefined ? choice.resume.prompt : (choice.prompt ?? params.prompt),
      notify: false,
      env: params.env,
      ...(local.bin === undefined ? {} : { bin: local.bin }),
      ...(args.length === 0 ? {} : { args }),
    },
    now,
  );
  if (!outcome.ok) return { tmux: null, problem: outcome.reason.slice(0, PROBLEM_MAX) };
  const tmux = `${place.session}:${outcome.id}`;
  watchWorker(deps.db, params.worker, tmux, params.engine);
  return { tmux, problem: null };
}

function fullAccessFlags(engine: string): readonly string[] {
  const name = workerEngineName(engine);
  return name === null ? [] : fullAccessArgs(ENGINES[name]);
}

async function steerWorker(
  deps: WorkerRequestDeps,
  params: DeviceParams<"worker.steer">,
): Promise<Record<string, never>> {
  const run = openWorkerRun(deps, params.tmux);
  await steerRun(run.source, run.target, run.id, params.text);
  return {};
}

async function stopWorker(
  deps: WorkerRequestDeps,
  params: DeviceParams<"worker.stop">,
): Promise<Record<string, never>> {
  const run = openWorkerRun(deps, params.tmux);
  const problem = await stopRun(run.source, run.target, run.id);
  if (problem !== null) throw new MethodError("unavailable", problem);
  return {};
}

function openWorkerRun(deps: WorkerRequestDeps, tmux: string): OpenWorkerRun {
  const parsed = parseWorkerTarget(tmux);
  if (parsed === null) throw new MethodError("invalid_params", "the tmux target does not name a run");
  return { source: openLocalSource(deps.dataDir, deps.runEnv).source, target: parsed.target, id: parsed.id };
}
