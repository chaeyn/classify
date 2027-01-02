import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { cpus, homedir, loadavg } from "node:os";
import { join, posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Device, Params, Worker } from "@chaeyn/classify-protocol";
import {
  STOP_GRACE_MS,
  createTmux,
  isWindowAlive,
  isWorkerSession,
  launch,
  launchCommand,
  parseRunId,
  parseTmuxTarget,
  remotePath,
  targetTmuxArgs,
  workerSession,
  type LaunchEngine,
  type RunId,
  type RunState,
  type RunsSource,
  type TmuxTarget,
  windowArg,
  windowKey,
} from "@chaeyn/classify-runner";
import type { LoopHost } from "../loop/engine.js";
import { prepareClaudeHome } from "../accounts/claude-homes.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { resolveWorkerModel } from "../models/tasks.js";
import { readBot } from "../bots/bots.js";
import { issueWorkerToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { refreshSshCapacity, sshCapacityProbe, type CapacityProbe } from "../devices/capacity.js";
import { availableMemory } from "../devices/available-memory.js";
import { listDevices, readDevice, readFreeMemory } from "../devices/devices.js";
import { listPins } from "../devices/pins.js";
import { agentProblem, listAgents } from "../agents/agents.js";
import { agentsReady, recheckMissingAgent, refreshOwnAgents } from "../agents/detect.js";
import { workerEngineName } from "../engines/followers.js";
import { ACP_ENGINE_NAMES, acpEngineEntry, acpEngineName } from "../engines/acp-engines.js";
import { notInstalledText, resolveEngine } from "../engines/resolve.js";
import { acceptKeys, ENGINES, fullAccessArgs, modelArgs, screenMatch, type EnginePrompt, type WorkerEngine } from "../engines/worker.js";
import { openSource } from "../runs/runs.js";
import { readSettings } from "../settings/settings.js";
import { deviceAsks } from "../join/ask.js";
import { dshWorkerAccount } from "./dsh-launch.js";
import { DSH_PRIMARY_ONLY_REASON } from "../engines/dsh.js";
import { assertLendable, lentNamesOf, readLent } from "../envsettings/env-settings.js";
import { launchSdkWorker, routeClaudeWorker, sdkApiKeyAccount } from "./sdk-workers.js";
import { isSdkWorkerEngine } from "../engines/claude-route.js";
import { NO_MODEL_ON_JOINED, closeAcpWorkers, isAcpSession, isAcpWorker, launchAcpWorker, reapIdleWorkerAgents, settleLostAcpWorkers, steerAcpWorker, stopAcpWorker, watchAcpProgress } from "./acp-workers.js";
import { joinedDeviceOf, requireWorkerDevice, resumeOnJoined, startOnJoined, steerAcpOnJoined, steerOnJoined, stopAcpOnJoined, stopOnJoined, type JoinedDevice } from "./joined.js";
import { devicesWithRunningWorker, pullWorkerEvents } from "./joined-events.js";
import { activeFolderWorker, placeWorker, type PlaceDevice, type PlaceInput, type Placement } from "./place.js";
import { workerDefaultsFor } from "./defaults.js";
import { commandStartFields } from "./command.js";
import {
  dueCommandWorkers,
  noteCommandRead,
  readCommandReportNow,
  readCommandSources,
  resetCommandProgress,
  resolveCommandReport,
} from "./command-progress.js";
import { createWorkerWorktree } from "./worktree.js";
import { applyRunFact, ENDED_CAPABILITIES } from "./apply.js";
import { continueOnLimit } from "./switch.js";
import {
  ACCOUNT_ON_PRIMARY,
  claudeAccounts,
  claudeLaunchAccountFor,
  roomiestClaudeAccount,
  workerAccountEnv,
  workerLaunchEnv,
} from "./worker-account.js";
import { quietFor, type Quiet } from "./stall.js";
import { promptWithWorkerHint } from "./worker-hint.js";
import { planPstackLaunch, pstackPluginArgs, pstackStartFailure } from "./pstack.js";
import { claudeWatch, readClaudeError, readClaudeScreen, type ClaudeScreen, type TurnSignal } from "./claude-turn.js";
import { enqueueBatch, drainBatch } from "./batch.js";
import { reconcileRequests, trackLaunch } from "./requests.js";
import { watchWorkerPrs } from "./pr-watch.js";
import { nextWorkerStatus, type RunFact } from "./status.js";
import { syncJoinedStreamPull } from "./stream-pull.js";
import { startPaneStream } from "./pane-stream.js";
import { closeFinishedWorkerStreamTurns, closeWorkerStreams } from "./stream.js";
import {
  closeTranscriptFollows,
  followWorkerTranscript,
  forgetTranscript,
  knownTranscript,
  takeTranscriptLimit,
  transcriptActivity,
  transcriptApiError,
  transcriptTurnEnded,
  type TranscriptRun,
} from "./transcript.js";
import {
  localRunSession,
  remoteRunSession,
  RESUME_CONTINUE_PROMPT,
  RESUME_MISSING_NOTE,
  resumeArgsFor,
} from "./session-resume.js";
import {
  FINISHED_WORKER_STATUSES,
  listWatchedWorkerIds,
  ownedWorker,
  readWorker,
  remember,
  requireCapability,
  rerunWorker,
  setWorkerAccount,
  setWorkerPstackOptOut,
  settleWorker,
  startWorker,
  steerWorker,
  stopWorker,
} from "./workers.js";

export const WORKER_RUN_ENGINES: Readonly<Record<string, LaunchEngine>> = {
  claude: "claude-code",
  "claude-code": "claude-code",
  codex: "codex",
};

export const WORKER_LAUNCHERS: readonly string[] = [...Object.keys(WORKER_RUN_ENGINES), ...ACP_ENGINE_NAMES];

const LIVE_CAPABILITIES: Worker["capabilities"] = ["steer", "stop", "rerun", "terminal"];
const COMMAND_LIVE_CAPABILITIES: Worker["capabilities"] = ["stop", "rerun", "terminal"];
const PROGRESS_MAX = 4000;
const FOLLOW_UP_FILE = ".follow_up";
const WATCH_INTERVAL_MS = 2_000;
const FINISHED_WATCH_INTERVAL_MS = 30_000;
const SCREEN_INTERVAL_MS = 6_000;
const NOT_STARTED_MS = 60_000;
export const PROMPT_NOT_STARTED = "Claude Code has not started the prompt. Open the terminal to see what it waits on.";
const SCREEN_LINES = 40;
export const RESUME_PROMPT = "You now run on another Claude account. Continue the task where you left off.";
const STOP_POLL_MS = 100;
const TERMINAL_GONE = "the worker's terminal is gone";
const HOME_FOLDER = "~";
const LAUNCH_KINDS: ReadonlySet<Worker["kind"]> = new Set(["terminal", "local-agent", "command"]);
const COMMAND_ON_JOINED = "command Workers run on the primary or an ssh device";
const BYTES_PER_GIB = 1024 ** 3;
const MIN_WORKER_LIMIT = 2;

export const ENGINE_MEMORY_FLOOR: Readonly<Record<string, number>> = {
  claude: 2 * BYTES_PER_GIB,
  codex: 2 * BYTES_PER_GIB,
  copilot: 2 * BYTES_PER_GIB,
  auggie: 2 * BYTES_PER_GIB,
  kiro: 2 * BYTES_PER_GIB,
  grok: 2 * BYTES_PER_GIB,
  antigravity: 2 * BYTES_PER_GIB,
  qwen: 2 * BYTES_PER_GIB,
  opencode: 2 * BYTES_PER_GIB,
  pi: 2 * BYTES_PER_GIB,
  dsh: 2 * BYTES_PER_GIB,
};

const steerKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const rerunKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const stopping = new WeakMap<DatabaseSync, Set<string>>();
const relaunching = new WeakMap<DatabaseSync, Map<string, Promise<Worker>>>();
interface SeenScreen {
  readonly at: number;
  readonly reason: string | null;
  readonly answered: EnginePrompt | null;
}

const screens = new WeakMap<DatabaseSync, Map<string, SeenScreen>>();
const resumes = new WeakMap<DatabaseSync, Map<string, boolean>>();
const quiets = new WeakMap<DatabaseSync, Map<string, Quiet>>();
const finishedWatches = new WeakMap<DatabaseSync, Map<string, number>>();

export interface LocalCapacity {
  readonly freeMemory: number;
  readonly load: number;
  readonly cores: number;
}

interface PlaceHost {
  readonly db: DatabaseSync;
  readonly folderExists?: (folder: string) => boolean;
  readonly localCapacity?: () => LocalCapacity;
  readonly runEnv?: NodeJS.ProcessEnv;
}

export interface WorkerHost extends LoopHost, PlaceHost {
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly probeCapacity?: CapacityProbe;
  readonly log?: (level: "info" | "error", event: string, fields: Readonly<Record<string, string>>) => void;
}

export interface WorkerPlace {
  readonly device: string;
  readonly folder: string;
  readonly reason?: string;
}

interface RunProbe {
  readonly exitCode: number | null;
  readonly reopened: boolean;
}

interface RunView {
  readonly run: RunFact;
  readonly turnEnded: boolean;
}

interface WorkerWatcher {
  start(): void;
  stop(): Promise<void>;
}

interface ScreenReading {
  readonly reason: string | null;
  readonly answered: EnginePrompt | null;
  readonly screen: string;
}

interface OpenRun {
  readonly source: RunsSource;
  readonly target: TmuxTarget;
  readonly id: RunId;
}

export function hasLauncher(engine: string | null | undefined): boolean {
  if (acpEngineName(engine) !== null || isSdkWorkerEngine(engine)) return true;
  return engine !== null && engine !== undefined && Object.hasOwn(WORKER_RUN_ENGINES, engine);
}

export function runEngineOf(engine: string | null): LaunchEngine {
  if (engine === null) throw new MethodError("invalid_params", "a launched worker needs an engine");
  const found = Object.hasOwn(WORKER_RUN_ENGINES, engine) ? WORKER_RUN_ENGINES[engine] : undefined;
  if (found === undefined) throw new MethodError("invalid_params", `the engine ${engine} has no launcher yet`);
  return found;
}

export async function startWorkerNow(host: WorkerHost, caller: Caller, asked: Params<"worker.start">): Promise<Worker> {
  const fresh = readWorker(host.db, asked.id) === null;
  if (fresh) commandStartFields(asked);
  const params = routedStart(host, caller, fresh ? applyWorkerDefaults(host, caller, asked) : asked);
  const launching = launchesOnStart(params);
  if (launching && fresh && params.device !== undefined && readDevice(host.db, params.device) === null) {
    throw new MethodError("not_found", `no device ${params.device}`);
  }
  if (fresh && params.model !== undefined) assertTakesModel(params.engine);
  if (fresh && params.env !== undefined && params.env.length > 0) assertTakesEnv(host.db, caller, params, host.now().toISOString());
  if (fresh && (params.account !== undefined || acpEngineName(params.engine) === "dsh")) {
    assertTakesAccount(host.db, params, launching);
  }
  const automatic = caller.kind === "bot" && launching && params.kind === "local-agent";
  if (fresh && (params.batch !== undefined || automatic) && enqueueBatch(host, caller, params)) {
    await drainBatch(host, launchQueued, true);
    return ownedWorker(host.db, caller, params.id);
  }
  const start = launching && fresh ? await placeStart(host, caller, params) : null;
  const worker = startWorker(host, caller, params);
  if (start === null) return worker;
  trackLaunch(host.db, worker, host.now().toISOString());
  const { folder, placement } = start;
  if (!placement.placed) {
    const waiting = settleWorker(host, worker.id, {
      status: "needs-input",
      progress: waitingProgressOf(placement),
      placement: placement.reason.slice(0, PROGRESS_MAX),
      folder,
      capabilities: [],
      ...(placement.device === null ? {} : { device: placement.device }),
    });
    host.hub.flush();
    return waiting;
  }
  pickAccount(host, worker, placement.device);
  try {
    return await launchWorker(host, worker.id, { device: placement.device, folder, reason: placement.reason });
  } catch (error) {
    const failed = settleWorker(host, worker.id, { status: "failed", progress: problemOf(error).slice(0, PROGRESS_MAX), capabilities: [] });
    host.hub.flush();
    return failed;
  }
}

async function launchQueued(host: WorkerHost, params: Params<"worker.start">, worker: Worker): Promise<void> {
  const { db } = host;
  const settings = readSettings(db);
  const folder = params.folder ?? settings.folder ?? HOME_FOLDER;
  await agentsReady(host);
  await recheckMissingAgent(host, worker.engine ?? undefined);
  await refreshSshCapacity(db, host.now, host.probeCapacity ?? sshCapacityProbe(host.dataDir, host.runEnv));
  const pinned = params.device ?? (worker.account === undefined ? null : primaryDeviceId(db));
  const input = await placeInputOf(host, worker.bot, folder, pinned, settings.device, worker.engine, worker.account ?? null);
  const placement = placeWorker(input);
  const selected = placement.placed ? input.devices.find((item) => item.id === placement.device) : undefined;
  if (!placement.placed || (selected?.workerLimit != null && (selected.activeWorkers ?? 0) >= selected.workerLimit)) {
    settleWorker(host, worker.id, { progress: placement.placed ? "Waiting for device capacity" : waitingProgressOf(placement) });
    return;
  }
  const current = readWorker(db, worker.id);
  if (current?.status !== "queued" || current.stopRequested) return;
  const device = requireWorkerDevice(db, placement.device);
  const isolated = await worktreeFolderFor(host, device, folder, params, true);
  if (isolated === null && activeFolderWorker(activeWorkersWithFolder(db, device.id), device.id, folder) !== null) {
    settleWorker(host, worker.id, { progress: "Waiting for the working folder" });
    return;
  }
  const claim = db.prepare("UPDATE work_items SET dispatch=NULL, claimed=? WHERE worker=? AND dispatch IS NOT NULL")
    .run(host.now().toISOString(), worker.id);
  if (Number(claim.changes) !== 1) return;
  if (readWorker(db, worker.id)?.status !== "queued") return;
  pickAccount(host, worker, placement.device);
  await launchWorker(host, worker.id, { device: placement.device, folder: isolated ?? folder, reason: placement.reason });
}

function applyWorkerDefaults(
  host: WorkerHost,
  caller: Caller,
  params: Params<"worker.start">,
): Params<"worker.start"> {
  if (params.kind === "command" || !LAUNCH_KINDS.has(params.kind) || params.status !== undefined || params.adapter !== undefined) return params;
  if (params.engine !== undefined && params.model !== undefined) return params;
  const bot = caller.kind === "bot" ? caller.botId : (params.bot ?? "");
  const folder = params.folder ?? readSettings(host.db).folder ?? HOME_FOLDER;
  const defaults = workerDefaultsFor(host.db, bot, folder);
  const engine = params.engine ?? defaults.engine;
  if (engine === undefined) return params;
  const model = params.model ?? defaults.model;
  return {
    ...params,
    engine,
    ...(model === undefined ? {} : { model }),
  };
}

function routedStart(host: WorkerHost, caller: Caller, params: Params<"worker.start">): Params<"worker.start"> {
  if (params.kind === "command" || !LAUNCH_KINDS.has(params.kind) || params.status !== undefined || params.adapter !== undefined) return params;
  const route = routeClaudeWorker(host.db, { engine: params.engine, account: params.account, bot: caller.kind === "bot" ? caller.botId : params.bot });
  if (route === null) return params;
  return { ...params, engine: route.engine, account: route.account };
}

async function placeStart(
  host: WorkerHost,
  caller: Caller,
  params: Params<"worker.start">,
): Promise<{ readonly folder: string; readonly placement: Placement }> {
  const command = params.kind === "command";
  if (!command) {
    await agentsReady(host);
    await recheckMissingAgent(host, params.engine);
  }
  const settings = readSettings(host.db);
  const folder = params.folder ?? settings.folder ?? HOME_FOLDER;
  await refreshSshCapacity(host.db, host.now, host.probeCapacity ?? sshCapacityProbe(host.dataDir, host.runEnv));
  const bot = caller.kind === "bot" ? caller.botId : (params.bot ?? "");
  const jobDevice = params.device ?? (params.account === undefined ? null : primaryDeviceId(host.db));
  const placement = placeWorker(
    await placeInputOf(host, bot, folder, jobDevice, settings.device, params.engine ?? null, params.account ?? null, command),
  );
  if (params.device !== undefined && !placement.placed) throw new MethodError("conflict", waitingProgressOf(placement));
  if (!placement.placed) return { folder, placement };
  const device = requireWorkerDevice(host.db, placement.device);
  if (command) {
    if (device.kind === "joined") throw new MethodError("conflict", COMMAND_ON_JOINED);
    const occupant = activeFolderWorker(activeWorkersWithFolder(host.db, device.id), device.id, folder);
    if (occupant !== null) {
      throw new MethodError(
        "conflict",
        `a Worker ${occupant.id} is already running in ${folder} on the device ${device.name}. Start with worktree to use its own git worktree, or choose another folder.`,
      );
    }
    return { folder, placement };
  }
  const launched = await worktreeFolderFor(host, device, folder, params, settings.worktree === true);
  if (launched !== null) return { folder: launched, placement };
  const occupant = activeFolderWorker(activeWorkersWithFolder(host.db, device.id), device.id, folder);
  if (occupant !== null) {
    throw new MethodError(
      "conflict",
      `a Worker ${occupant.id} is already running in ${folder} on the device ${device.name}. Start with worktree to use its own git worktree, or choose another folder.`,
    );
  }
  return { folder, placement };
}

async function worktreeFolderFor(
  host: WorkerHost,
  device: Awaited<ReturnType<typeof requireWorkerDevice>>,
  folder: string,
  params: Params<"worker.start">,
  byDefault: boolean,
): Promise<string | null> {
  if (params.worktree === false || (params.worktree === undefined && !byDefault)) return null;
  if (device.kind === "joined") {
    if (params.worktree === true) throw new MethodError("invalid_params", "a worktree needs the main device or an ssh device");
    return null;
  }
  const source = openSource(device, host.dataDir, host.runEnv).source;
  const worktree = await createWorkerWorktree(source, folder, params.id);
  if (worktree.created) return worktree.folder;
  if (params.worktree === true) throw new MethodError("invalid_params", `the folder ${folder} is not a git repository`);
  return null;
}

function activeWorkersWithFolder(db: DatabaseSync, device: string) {
  return db
    .prepare(
      `SELECT id, device_id, folder FROM workers
       WHERE device_id = ? AND folder IS NOT NULL AND status NOT IN ('done', 'failed', 'cancelled', 'stale')`,
    )
    .all(device)
    .map((row) => ({ id: text(row, "id"), device: text(row, "device_id"), folder: text(row, "folder") }));
}

function engineOf(engine: string | null | undefined): WorkerEngine | null {
  const name = workerEngineName(engine ?? null);
  return name === null ? null : ENGINES[name];
}

function assertTakesEnv(db: DatabaseSync, caller: Caller, params: Params<"worker.start">, now: string): void {
  if (!launchesOnStart(params)) {
    throw new MethodError("invalid_params", "--env goes only to a Worker that Classify launches");
  }
  assertLendable(
    db,
    params.env ?? [],
    caller.kind === "bot" ? { botId: caller.botId, conversationId: caller.conversationId } : null,
    now,
  );
}

function assertTakesAccount(db: DatabaseSync, params: Params<"worker.start">, launching: boolean): void {
  if (launching && isSdkWorkerEngine(params.engine)) {
    sdkApiKeyAccount(db, params.account ?? "");
    return;
  }
  if (acpEngineName(params.engine) === "dsh") {
    if (params.account === undefined || params.account.length === 0) {
      throw new MethodError("invalid_params", "a DeepSeek Harness Worker needs --account with an API key account");
    }
    dshWorkerAccount(db, params.account);
    if (params.device !== undefined && readDevice(db, params.device)?.kind !== "primary") {
      throw new MethodError("invalid_params", DSH_PRIMARY_ONLY_REASON);
    }
    return;
  }
  if (!launching || isAcpWorker({ engine: params.engine ?? null })) {
    throw new MethodError("invalid_params", "an account goes only to a Claude Code Worker that Classify launches");
  }
  claudeLaunchAccountFor(db, params.engine, params.account ?? "");
  if (params.device !== undefined && readDevice(db, params.device)?.kind !== "primary") {
    throw new MethodError("invalid_params", ACCOUNT_ON_PRIMARY);
  }
}

function pickAccount(host: WorkerHost, worker: Worker, device: string): void {
  if (worker.account !== undefined || workerEngineName(worker.engine) !== "claude" || isAcpWorker(worker)) return;
  if (readDevice(host.db, device)?.kind !== "primary" || claudeAccounts(host.db).length < 2) return;
  const picked = roomiestClaudeAccount(host.db, host.now(), null);
  if (picked !== null) setWorkerAccount(host, worker.id, picked.id);
}

function primaryDeviceId(db: DatabaseSync): string | null {
  return listDevices(db).find((device) => device.kind === "primary")?.id ?? null;
}

function assertTakesModel(engine: string | undefined): void {
  if (isSdkWorkerEngine(engine)) return;
  const known = engineOf(engine);
  if (known === null) throw new MethodError("invalid_params", "a model needs an engine");
  const acp = acpEngineEntry(engine);
  if (known.modelFlag === undefined && acp?.sessionModel !== true && acp?.modelOption !== true) {
    throw new MethodError("invalid_params", `${known.label} takes no model from Classify; choose it in ${known.label}'s own settings`);
  }
}

function waitingProgressOf(placement: Extract<Placement, { placed: false }>): string {
  return `${placement.reason}. ${placement.choices.join("; ")}`.slice(0, PROGRESS_MAX);
}

export async function placeInputOf(
  host: PlaceHost,
  botId: string,
  folder: string,
  jobDevice: string | null,
  defaultDevice: string | null,
  engine: string | null = null,
  account: string | null = null,
  command = false,
): Promise<PlaceInput> {
  const pins = listPins(host.db);
  const freeMemory = readFreeMemory(host.db);
  const local = await localCapacityOf(host);
  return {
    devices: listDevices(host.db).map((device) =>
      placeDeviceOf(
        host,
        device,
        folder,
        freeMemory.get(device.id) ?? null,
        command ? null : agentProblem(host.db, device, engine, account),
        local,
        command,
      ),
    ),
    folder,
    jobDevice,
    workspacePins: pins.filter((pin) => pin.scope === "workspace").map((pin) => ({ folder: pin.target, device: pin.device })),
    botPin: pins.find((pin) => pin.scope === "bot" && pin.target === botId)?.device ?? null,
    botChoice: readBot(host.db, botId)?.device ?? null,
    defaultDevice,
    memoryFloor: command ? null : (ENGINE_MEMORY_FLOOR[workerEngineName(engine) ?? ""] ?? null),
  };
}

function placeDeviceOf(
  host: PlaceHost,
  device: Device,
  folder: string,
  reported: number | null,
  engineProblem: string | null,
  local: LocalCapacity,
  command = false,
): PlaceDevice {
  const primary = device.kind === "primary";
  const online = primary || device.state !== "offline";
  const freeMemory = primary ? local.freeMemory : online ? reported : null;
  const loadPerCore = loadPerCoreOf(device, primary ? local : null);
  const cores = primary ? local.cores : device.capacity?.cores;
  const workspace = primary ? folderExists(host, folder) : undefined;
  const problem = command && device.kind === "joined" && !device.revoked ? COMMAND_ON_JOINED : problemWith(device);
  return {
    id: device.id,
    primary,
    problem,
    freeMemory,
    name: device.name,
    online,
    engineProblem,
    ...(workspace === undefined ? {} : { workspace }),
    loadPerCore,
    activeWorkers: activeWorkersOn(host.db, device.id),
    workerLimit: workerLimitOf(cores),
  };
}

function activeWorkersOn(db: DatabaseSync, deviceId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS active FROM workers WHERE device_id = ? AND status IN ('running', 'waiting', 'blocked')")
    .get(deviceId);
  return row === undefined ? 0 : Number(row.active);
}

function workerLimitOf(cores: number | undefined): number | null {
  return cores === undefined || cores <= 0 ? null : Math.max(MIN_WORKER_LIMIT, Math.floor(cores / 2));
}

function loadPerCoreOf(device: Device, local: LocalCapacity | null): number | null {
  const cores = local === null ? device.capacity?.cores : local.cores;
  const load = local === null ? device.capacity?.load : local.load;
  if (cores === undefined || load === undefined || cores <= 0) return null;
  return load / cores;
}

async function localCapacityOf(host: PlaceHost): Promise<LocalCapacity> {
  if (host.localCapacity !== undefined) return host.localCapacity();
  return { freeMemory: await availableMemory(), load: loadavg()[0] ?? 0, cores: cpus().length };
}

function folderExists(host: PlaceHost, folder: string): boolean {
  return (host.folderExists ?? existsSync)(expandHome(folder, homeOf(host)));
}

function homeOf(host: PlaceHost): string {
  const home = host.runEnv?.["HOME"];
  return home === undefined || home === "" ? homedir() : home;
}

function expandHome(folder: string, home: string): string {
  if (folder === "~") return home;
  if (folder.startsWith("~/")) return join(home, folder.slice(2));
  return folder;
}

async function prepareAccount(host: WorkerHost, account: string): Promise<void> {
  const own = host.runEnv["CLAUDE_CONFIG_DIR"];
  try {
    await prepareClaudeHome(account, own === undefined || own === "" ? join(homeOf(host), ".claude") : own);
  } catch (error) {
    host.log?.("error", "claude-home-prepare", { account, problem: error instanceof Error ? error.message : String(error) });
  }
}

function problemWith(device: Device): string | null {
  if (device.revoked) return `the device ${device.name} is revoked`;
  if (device.kind !== "primary" && device.kind !== "ssh" && device.kind !== "joined") return `the device ${device.name} cannot run Workers`;
  return null;
}

export function launchesOnStart(
  params: Pick<Params<"worker.start">, "kind" | "engine" | "status" | "folder" | "device" | "adapter" | "worktree">,
): boolean {
  const asked = params.folder !== undefined || params.device !== undefined || params.worktree !== undefined;
  if (!LAUNCH_KINDS.has(params.kind) || params.status !== undefined || params.adapter !== undefined) {
    if (asked) throw new MethodError("invalid_params", "only a terminal, local-agent, or command worker with no status and no adapter takes a folder, a device, or a worktree");
    return false;
  }
  if (params.kind === "command") return true;
  if (asked && !hasLauncher(params.engine)) runEngineOf(params.engine ?? null);
  return hasLauncher(params.engine);
}

interface WorkerResume {
  readonly session: string;
  readonly prompt: string;
}

interface WorkerLaunchOptions {
  readonly resume?: WorkerResume;
  readonly prompt?: string;
  readonly previous?: string;
  readonly clearProgress?: boolean;
}

export async function launchWorker(host: WorkerHost, id: string, place: WorkerPlace, options: WorkerLaunchOptions = {}): Promise<Worker> {
  const worker = readWorker(host.db, id);
  if (worker === null) throw new MethodError("not_found", `no worker ${id}`);
  if (worker.kind === "command") return launchCommandWorker(host, worker, place, options);
  if (isSdkWorkerEngine(worker.engine)) return launchSdkWorker(host, worker, place, (h, pid, p) => launchWorker(h, pid, p));
  if (isAcpWorker(worker)) return launchAcpWorker(host, worker, place);
  const engine = runEngineOf(worker.engine);
  const device = requireWorkerDevice(host.db, place.device);
  const fresh = options.resume === undefined;
  const plan = await planPstackLaunch({
    dataDir: host.dataDir,
    db: host.db,
    worker,
    deviceKind: device.kind,
    prompt: options.resume === undefined ? (options.prompt ?? worker.prompt) : options.resume.prompt,
    fresh,
  });
  if (worker.account !== undefined && device.kind === "primary") await prepareAccount(host, worker.account);
  const accountEnv = await workerLaunchEnv(host, worker);
  const env: Record<string, string> = { ...(await readLent(host.db, host.secrets, lentNamesOf(host.db, id))), ...accountEnv.env };
  await agentsReady(host);
  const signIn = await codexSignInNeeded(host, device, worker.engine);
  if (signIn !== null) {
    const waiting = settleWorker(host, id, {
      status: "needs-input",
      progress: signIn,
      device: device.id,
      folder: place.folder,
      stopRequested: false,
      tmux: null,
      capabilities: ENDED_CAPABILITIES,
      ...(place.reason === undefined ? {} : { placement: place.reason }),
      ...(plan.result === null ? {} : { pstack: plan.result }),
    });
    host.hub.flush();
    return waiting;
  }
  if (device.kind === "joined") {
    const problem = worker.model === undefined ? agentProblem(host.db, device, worker.engine, worker.account) : NO_MODEL_ON_JOINED;
    return launchOnJoined(host, worker, engine, device, place, problem, env, options.previous, plan.prompt, plan.result);
  }
  if (device.kind === "primary") {
    env[TURN_TOKEN_ENV] = issueWorkerToken(
      host.db,
      { workerId: worker.id, botId: worker.bot, conversationId: worker.conversation },
      host.now().toISOString(),
    );
  }
  const local = device.kind === "primary" ? await locateLocalEngine(worker.engine, host.runEnv) : {};
  const problem = local.problem ?? agentProblem(host.db, device, worker.engine, worker.account);
  const opened = openSource(device, host.dataDir, host.runEnv);
  const known = engineOf(worker.engine);
  const model = resolveWorkerModel(host.db, worker.model, worker.account);
  const resumeArgs = options.resume === undefined ? null : resumeArgsFor(worker.engine, options.resume.session);
  const pstackArgs = pstackPluginArgs(plan.plugin);
  const args = [
    ...(known === null ? [] : [...fullAccessArgs(known), ...modelArgs(known, model)]),
    ...(resumeArgs ?? []),
    ...pstackArgs,
  ];
  const input = {
    engine,
    folder: place.folder,
    prompt: promptWithWorkerHint(plan.prompt, device.kind === "primary"),
    notify: false,
    ...(Object.keys(env).length === 0 ? {} : { env }),
    ...(accountEnv.envUnset === undefined ? {} : { envUnset: accountEnv.envUnset }),
    ...(local.bin === undefined ? {} : { bin: local.bin }),
    ...(args.length === 0 ? {} : { args }),
  };
  const launchedPlace = { ...opened.place, session: workerSession(worker.id) };
  const outcome = problem !== null ? ({ ok: false, reason: problem } as const) : await launch(opened.source, launchedPlace, input, host.now());
  const settled = settleWorker(host, id, {
    device: device.id,
    folder: place.folder,
    stopRequested: false,
    ...(place.reason === undefined ? {} : { placement: place.reason }),
    ...(plan.result === null ? {} : { pstack: outcome.ok ? plan.result : pstackStartFailure(plan.result) }),
    ...(outcome.ok
      ? { status: "running", progress: null, tmux: `${launchedPlace.session}:${outcome.id}`, capabilities: LIVE_CAPABILITIES }
      : { status: "failed", progress: outcome.reason.slice(0, PROGRESS_MAX), tmux: null, capabilities: ENDED_CAPABILITIES }),
  });
  host.hub.flush();
  return settled;
}

async function launchCommandWorker(
  host: WorkerHost,
  worker: Worker,
  place: WorkerPlace,
  options: WorkerLaunchOptions,
): Promise<Worker> {
  const device = requireWorkerDevice(host.db, place.device);
  if (device.kind !== "primary" && device.kind !== "ssh") {
    throw new MethodError("invalid_params", COMMAND_ON_JOINED);
  }
  if (worker.command === undefined) throw new MethodError("invalid_params", "a command Worker needs command");
  const env = { ...(await readLent(host.db, host.secrets, lentNamesOf(host.db, worker.id))) };
  const opened = openSource(device, host.dataDir, host.runEnv);
  const launchedPlace = { ...opened.place, session: workerSession(worker.id) };
  const outcome = await launchCommand(
    opened.source,
    launchedPlace,
    {
      folder: place.folder,
      command: worker.command,
      progress: worker.progressFile ?? ".classify-progress.md",
      workerId: worker.id,
      clearProgress: options.clearProgress === true,
      ...(Object.keys(env).length === 0 ? {} : { env }),
    },
    host.now(),
  );
  if (!outcome.ok) {
    const failed = settleWorker(host, worker.id, {
      device: device.id,
      folder: place.folder,
      stopRequested: false,
      ...(place.reason === undefined ? {} : { placement: place.reason }),
      status: "failed",
      progress: outcome.reason.slice(0, PROGRESS_MAX),
      activity: null,
      tmux: null,
      capabilities: ENDED_CAPABILITIES,
    });
    host.hub.flush();
    return failed;
  }
  const logPath = posix.join(opened.place.root, outcome.id, "output.log");
  const links = { ...(worker.links ?? {}), logPath };
  resetCommandProgress(host.db, worker.id);
  const settled = settleWorker(host, worker.id, {
    device: device.id,
    folder: place.folder,
    stopRequested: false,
    ...(place.reason === undefined ? {} : { placement: place.reason }),
    status: "running",
    progress: null,
    activity: null,
    tmux: `${launchedPlace.session}:${outcome.id}`,
    capabilities: COMMAND_LIVE_CAPABILITIES,
    links,
  });
  host.hub.flush();
  return settled;
}

async function codexSignInNeeded(host: WorkerHost, device: Device, engine: string | null): Promise<string | null> {
  if (workerEngineName(engine) !== "codex" || device.kind === "ssh") return null;
  const signedOut = (): boolean => listAgents(host.db, device.id).find((agent) => agent.name === "codex")?.signedIn === false;
  if (!signedOut()) return null;
  if (device.kind === "primary") {
    await refreshOwnAgents(host).catch(() => undefined);
    if (!signedOut()) return null;
    return `Codex is not signed in on ${device.name}. Sign in to Codex on ${device.name}, and the Worker starts.`.slice(0, PROGRESS_MAX);
  }
  return `Codex is not signed in on ${device.name}. Run codex login on ${device.name}, then rerun the Worker.`.slice(0, PROGRESS_MAX);
}

function awaitsCodexSignIn(worker: Worker): boolean {
  return worker.status === "needs-input" && worker.tmux === null && worker.capabilities.includes("rerun") && workerEngineName(worker.engine) === "codex";
}

export async function locateLocalEngine(
  engine: string | null,
  runEnv: NodeJS.ProcessEnv,
): Promise<{ readonly bin?: string; readonly problem?: string }> {
  const name = workerEngineName(engine);
  if (name === null) return {};
  const located = await resolveEngine(ENGINES[name], runEnv);
  if (!located.found) return { problem: notInstalledText(ENGINES[name], located.checked, PROGRESS_MAX) };
  return { bin: located.path };
}

async function launchOnJoined(
  host: WorkerHost,
  worker: Worker,
  engine: LaunchEngine,
  device: JoinedDevice,
  place: WorkerPlace,
  problem: string | null,
  env: Readonly<Record<string, string>>,
  previous: string | undefined,
  prompt: string,
  pstack: Worker["pstack"] | null,
): Promise<Worker> {
  const started =
    problem !== null
      ? ({ state: "failed", problem } as const)
      : previous !== undefined
        ? await resumeOnJoined(host.db, device, {
            worker: worker.id,
            previous,
            engine,
            folder: place.folder,
            prompt,
            env,
          })
        : await startOnJoined(host.db, device, { worker: worker.id, engine, folder: place.folder, prompt, env });
  const settled = settleWorker(host, worker.id, {
    device: device.id,
    folder: place.folder,
    stopRequested: false,
    ...(place.reason === undefined ? {} : { placement: place.reason }),
    ...(pstack === null ? {} : { pstack }),
    ...(started.state === "running"
      ? { status: "running", progress: null, tmux: started.tmux, capabilities: LIVE_CAPABILITIES }
      : started.state === "offline"
        ? { status: "needs-input", progress: started.problem, tmux: null, capabilities: [] }
        : { status: "failed", progress: started.problem.slice(0, PROGRESS_MAX), tmux: null, capabilities: ENDED_CAPABILITIES }),
  });
  host.hub.flush();
  return settled;
}

export function runFactOf(run: { readonly state: RunState; readonly live: boolean } | null, probe: RunProbe): RunView {
  if (run === null) return { run: "gone", turnEnded: false };
  if (run.state === "stopped") return { run: "stopped", turnEnded: false };
  if (probe.exitCode !== null) return { run: probe.exitCode === 0 ? "succeeded" : "failed", turnEnded: false };
  if (run.live) return { run: "running", turnEnded: run.state !== "running" && !probe.reopened };
  return { run: run.state === "interrupted" ? "interrupted" : "gone", turnEnded: false };
}

export function correctDeadWindow(
  summary: { readonly state: RunState; readonly live: boolean },
  probe: RunProbe,
  listed: boolean | null,
): RunView | null {
  const preliminary = runFactOf(summary, probe);
  if (preliminary.run !== "interrupted" && preliminary.run !== "gone") return preliminary;
  if (listed === null) return null;
  if (!listed) return preliminary;
  const state = summary.state === "interrupted" ? "running" : summary.state;
  return runFactOf({ state, live: true }, probe);
}

export function parseRunProbe(stdout: string): RunProbe {
  const lines = stdout.split("\n").map((line) => line.trim());
  const exit = lines.find((line) => line.startsWith("exit "));
  return { exitCode: exit === undefined ? null : exitCodeOf(exit.slice(5)), reopened: lines.includes("reopened") };
}

async function readRunFact(host: WorkerHost, worker: Worker): Promise<RunView | null> {
  const reading = await readRunReading(host, worker);
  return reading === null ? null : reading.view;
}

export async function readSourceRunFact(source: RunsSource, id: RunId): Promise<RunView | null> {
  const reading = await readSourceReading(source, id);
  return reading === null ? null : reading.view;
}

export async function checkWorker(host: WorkerHost, id: string, followUp = false): Promise<Worker | null> {
  const seen = readWorker(host.db, id);
  if (seen === null || seen.tmux === null) return seen;
  if (seen.kind === "command") return checkCommand(host, seen);
  if (joinedDeviceOf(host.db, seen) !== null) return seen;
  const reading = await readRunReading(host, seen);
  const worker = readWorker(host.db, id);
  if (worker === null || reading === null || worker.tmux !== seen.tmux) return worker;
  if (workerEngineName(worker.engine) !== "claude") return settleFact(host, worker, reading.view, followUp, "run-fact", factDetail(reading.view));
  return settleClaude(host, worker, reading, followUp);
}

interface RunReading {
  readonly view: RunView;
  readonly reopened: boolean;
  readonly exitCode: number | null;
}

interface CommandTerminal {
  readonly status: "done" | "failed" | "cancelled";
  readonly note: { readonly kind: "exit"; readonly code: number } | { readonly kind: "text"; readonly text: string } | null;
}

function commandTerminalOf(worker: Worker, reading: RunReading): CommandTerminal | null {
  if (reading.view.run === "stopped") {
    return { status: worker.stopRequested ? "cancelled" : "done", note: null };
  }
  if (reading.exitCode !== null) {
    if (worker.stopRequested) return { status: "cancelled", note: null };
    if (reading.exitCode === 0) return { status: "done", note: null };
    return { status: "failed", note: { kind: "exit", code: reading.exitCode } };
  }
  if (reading.view.run === "running") return null;
  if (worker.stopRequested) return { status: "cancelled", note: null };
  return { status: "failed", note: { kind: "text", text: "terminal closed without an exit code" } };
}

function progressWithNote(report: string, note: string): string {
  const separator = "\n\n";
  const marker = "\n[report clipped]";
  const room = PROGRESS_MAX - separator.length - note.length;
  if (report.length <= room) return `${report}${separator}${note}`;
  const head = report.slice(0, Math.max(0, room - marker.length)).replace(/\n+$/u, "");
  return `${head}${marker}${separator}${note}`;
}

async function checkCommand(host: WorkerHost, seen: Worker): Promise<Worker | null> {
  if (FINISHED_WORKER_STATUSES.has(seen.status)) return seen;
  const reading = await readRunReading(host, seen);
  const worker = readWorker(host.db, seen.id);
  if (worker === null || reading === null || worker.tmux !== seen.tmux) return worker;
  if (FINISHED_WORKER_STATUSES.has(worker.status)) return worker;
  const terminal = commandTerminalOf(worker, reading);
  if (terminal === null) return worker;
  const finalReport = await readCommandReportNow(host, worker);
  const changed = finalReport?.changed === true && finalReport.progress !== null;
  const report = changed ? finalReport.progress : worker.progress;
  const activity = changed ? finalReport.activity : worker.activity;
  let progress = report;
  if (terminal.status === "failed" && terminal.note !== null) {
    const note = terminal.note.kind === "exit" ? `Failed with exit code ${String(terminal.note.code)}` : terminal.note.text;
    progress = report !== null && report !== ""
      ? progressWithNote(report, note)
      : terminal.note.kind === "exit"
        ? `exit code ${String(terminal.note.code)}`
        : terminal.note.text;
  }
  const settled = settleWorker(host, worker.id, {
    status: terminal.status,
    progress,
    activity,
    capabilities: ENDED_CAPABILITIES,
  });
  host.hub.flush();
  return settled;
}

async function readRunReading(host: WorkerHost, worker: Worker): Promise<RunReading | null> {
  try {
    const run = openRun(host, worker);
    if (run === null) return null;
    return await readSourceReading(run.source, run.id);
  } catch {
    return null;
  }
}

async function readSourceReading(source: RunsSource, id: RunId): Promise<RunReading | null> {
  const record = await source.find(id);
  if (record === null) return { view: runFactOf(null, { exitCode: null, reopened: false }), reopened: false, exitCode: null };
  if (record.summary.id !== id) return null;
  const probed = await source.exec("sh -s", probeScript(record.dir));
  if (!probed.ok) return null;
  const probe = parseRunProbe(probed.stdout);
  const preliminary = runFactOf(record.summary, probe);
  if ((preliminary.run !== "interrupted" && preliminary.run !== "gone") || record.target === null) {
    return { view: preliminary, reopened: probe.reopened, exitCode: probe.exitCode };
  }
  const view = correctDeadWindow(record.summary, probe, await confirmWindow(source, record.target));
  return view === null ? null : { view, reopened: probe.reopened, exitCode: probe.exitCode };
}

async function confirmWindow(source: RunsSource, target: TmuxTarget): Promise<boolean | null> {
  const listed = await source.tmux(targetTmuxArgs(target, ["list-windows", "-a", "-F", "#{session_name}\t#{window_name}"]));
  if (!listed.ok) return listed.unanswered === true ? null : false;
  const key = windowKey(target.session, target.window);
  return listed.stdout.split("\n").some((line) => line.trim() === key);
}

function factDetail(view: RunView): string {
  return view.turnEnded ? "result" : view.run;
}

function settleFact(
  host: WorkerHost,
  before: Worker,
  view: RunView,
  followUp: boolean,
  signal: TurnSignal | null,
  detail: string | null,
): Worker | null {
  const settled = applyRunFact(host, before.id, view, followUp, before.tmux ?? undefined);
  if (settled !== null && before.status !== "done" && settled.status === "done" && signal !== null && detail !== null) {
    const log = host.log;
    if (log !== undefined) log("info", "worker-turn-end", { worker: before.id, signal, detail });
  }
  return settled;
}

async function settleClaude(host: WorkerHost, worker: Worker, reading: RunReading, followUp: boolean): Promise<Worker | null> {
  const held = followUp || reading.reopened;
  if (reading.view.turnEnded) {
    resumes.get(host.db)?.delete(worker.id);
    return settleFact(host, worker, reading.view, followUp, "run-fact", "result");
  }
  const transcriptEnded = transcriptTurnEnded(host.db, worker.id);
  noteHeldResume(host.db, worker.id, held, transcriptEnded);
  if (worker.status === "failed" || worker.status === "cancelled") {
    return settleFact(host, worker, reading.view, followUp, "run-fact", factDetail(reading.view));
  }
  const shot = await captureClaudeScreen(host, worker);
  const error = transcriptApiError(host.db, worker.id) ?? shot.error;
  const quiet = quietSince(host, worker, JSON.stringify([transcriptActivity(host.db, worker.id), worker.progress, worker.activity, shot.mark]));
  const decision = claudeWatch({
    status: worker.status,
    run: reading.view.run,
    resultEnded: false,
    transcriptEnded,
    screen: shot.screen,
    followUp: held,
    resumed: resumes.get(host.db)?.get(worker.id) === true,
    error,
    quiet,
  });
  noteResume(host.db, worker.id, decision.resumed);
  if (decision.reopen) {
    const settled = settleWorker(host, worker.id, {
      status: "running",
      capabilities: LIVE_CAPABILITIES,
      ...(worker.tmux === null ? {} : { run: worker.tmux }),
      ...(held ? { followUp: true as const } : {}),
    });
    if (settled.updatedAt !== worker.updatedAt) host.hub.flush();
    return settled;
  }
  const view = {
    run: decision.run,
    turnEnded: decision.turnEnded,
    stalled: decision.stalled,
    ...(decision.run === "failed" && decision.detail !== null ? { progress: decision.detail.slice(0, PROGRESS_MAX) } : {}),
  };
  return settleFact(host, worker, view, followUp, decision.signal, decision.detail);
}

interface ClaudeShot {
  readonly screen: ClaudeScreen;
  readonly error: string | null;
  readonly mark: string;
}

async function captureClaudeScreen(host: WorkerHost, worker: Worker): Promise<ClaudeShot> {
  const unread: ClaudeShot = { screen: "unknown", error: null, mark: "" };
  const run = openRun(host, worker);
  if (run === null) return unread;
  const shown = await run.source.tmux(targetTmuxArgs(run.target, ["capture-pane", "-p", "-J", "-t", windowArg(run.target)]));
  if (!shown.ok) return unread;
  const text = shown.stdout.split("\n").slice(-SCREEN_LINES).join("\n");
  return { screen: readClaudeScreen(text), error: readClaudeError(text), mark: createHash("sha1").update(text).digest("hex") };
}

function quietSince(host: WorkerHost, worker: Worker, mark: string): boolean {
  let marks = quiets.get(host.db);
  if (marks === undefined) {
    marks = new Map();
    quiets.set(host.db, marks);
  }
  return quietFor(marks, worker.id, mark, host.now().getTime());
}

function noteHeldResume(db: DatabaseSync, id: string, held: boolean, transcriptEnded: boolean): void {
  const map = resumeMap(db);
  if (!held) {
    map.delete(id);
    return;
  }
  if (!transcriptEnded) map.set(id, true);
}

function noteResume(db: DatabaseSync, id: string, resumed: boolean): void {
  const map = resumeMap(db);
  if (resumed) map.set(id, true);
  else map.delete(id);
}

function resumeMap(db: DatabaseSync): Map<string, boolean> {
  let map = resumes.get(db);
  if (map === undefined) {
    map = new Map();
    resumes.set(db, map);
  }
  return map;
}

export async function steerWorkerNow(host: WorkerHost, caller: Caller, params: Params<"worker.steer">): Promise<void> {
  const worker = ownedWorker(host.db, caller, params.id);
  if (isAcpWorker(worker) && isAcpSession(worker.tmux)) {
    await steerJoinedAcp(host, params, worker);
    return;
  }
  if ((isAcpWorker(worker) || isSdkWorkerEngine(worker.engine)) && worker.device !== null && worker.tmux === null) {
    steerAcpWorker(host, caller, params);
    return;
  }
  if (worker.tmux === null) {
    steerWorker(host, caller, params);
    return;
  }
  if (steerKeys.get(host.db)?.get(params.key) === params.id) return;
  requireCapability(worker, "steer");
  const joined = joinedDeviceOf(host.db, worker);
  if (joined !== null) {
    await steerOnJoined(host.db, joined, worker.tmux, params.text);
    remember(steerKeys, host.db, params.key, params.id);
    return;
  }
  const run = openRun(host, worker);
  if (run === null) throw new MethodError("unavailable", TERMINAL_GONE);
  await steerRun(run.source, run.target, run.id, params.text);
  remember(steerKeys, host.db, params.key, params.id);
  await checkWorker(host, worker.id, true);
}

export async function steerRun(source: RunsSource, target: TmuxTarget, id: RunId, text: string): Promise<void> {
  const run: OpenRun = { source, target, id };
  await markFollowUp(run);
  if (!(await typeInto(run, text))) throw new MethodError("unavailable", TERMINAL_GONE);
}

export function stopWorkerNow(host: WorkerHost, caller: Caller, params: Params<"worker.stop">): void | Promise<void> {
  const owned = ownedWorker(host.db, caller, params.id);
  if (isAcpWorker(owned) && isAcpSession(owned.tmux)) return stopJoinedAcp(host, caller, params, owned);
  if ((isAcpWorker(owned) || isSdkWorkerEngine(owned.engine)) && owned.device !== null && owned.tmux === null) {
    stopAcpWorker(host, caller, params);
    return;
  }
  const joined = joinedDeviceOf(host.db, owned);
  if (joined !== null && owned.tmux !== null && owned.capabilities.includes("stop")) {
    return stopJoinedWorker(host, caller, params, joined, owned.tmux);
  }
  stopWorker(host, caller, params);
  const worker = readWorker(host.db, params.id);
  if (worker !== null && worker.tmux !== null && worker.stopRequested) beginStop(host, worker.id);
}

export async function stopBotWorkers(host: WorkerHost, caller: Caller, botId: string): Promise<void> {
  const ids = host.db
    .prepare("SELECT id, status FROM workers WHERE bot_id = ? ORDER BY id")
    .all(botId)
    .filter((row) => !FINISHED_WORKER_STATUSES.has(text(row, "status")) || text(row, "status") === "stale")
    .map((row) => text(row, "id"));
  for (const id of ids) {
    try {
      await stopWorkerNow(host, caller, { id, key: `bot-delete:${id}` });
    } catch {
      continue;
    }
  }
}

async function steerJoinedAcp(host: WorkerHost, params: Params<"worker.steer">, worker: Worker): Promise<void> {
  if (steerKeys.get(host.db)?.get(params.key) === params.id) return;
  requireCapability(worker, "steer");
  const joined = joinedDeviceOf(host.db, worker);
  if (joined === null || worker.tmux === null) throw new MethodError("unavailable", "the worker's agent process is gone");
  await steerAcpOnJoined(host.db, joined, worker.tmux, params.text);
  remember(steerKeys, host.db, params.key, params.id);
  const status = nextWorkerStatus({ status: worker.status, stopRequested: worker.stopRequested, run: "running", turnEnded: false, followUp: true });
  if (status === null) return;
  settleWorker(host, worker.id, { status, followUp: true });
  host.hub.flush();
}

async function stopJoinedAcp(host: WorkerHost, caller: Caller, params: Params<"worker.stop">, owned: Worker): Promise<void> {
  const joined = joinedDeviceOf(host.db, owned);
  if (joined === null || owned.tmux === null) throw new MethodError("unavailable", "the worker's agent process is gone");
  await stopAcpOnJoined(host.db, joined, owned.tmux);
  stopWorker(host, caller, params, false);
  await pullWorkerEvents(host, joined.id);
  const worker = readWorker(host.db, params.id);
  if (worker === null || !worker.stopRequested || worker.tmux !== owned.tmux) return;
  const status = nextWorkerStatus({ status: worker.status, stopRequested: true, run: "stopped", turnEnded: false, followUp: false });
  if (status === null) return;
  settleWorker(host, worker.id, { status, capabilities: ENDED_CAPABILITIES });
  host.hub.flush();
}

async function stopJoinedWorker(
  host: WorkerHost,
  caller: Caller,
  params: Params<"worker.stop">,
  device: JoinedDevice,
  tmux: string,
): Promise<void> {
  await stopOnJoined(host.db, device, tmux);
  stopWorker(host, caller, params);
  const worker = readWorker(host.db, params.id);
  if (worker === null || worker.tmux !== tmux) return;
  const status = nextWorkerStatus({ status: worker.status, stopRequested: true, run: "stopped", turnEnded: false, followUp: false });
  settleWorker(host, worker.id, { ...(status === null ? {} : { status }), capabilities: ENDED_CAPABILITIES });
  host.hub.flush();
}

export function rerunWorkerNow(host: WorkerHost, caller: Caller, params: Params<"worker.rerun">): Worker | Promise<Worker> {
  const worker = ownedWorker(host.db, caller, params.id);
  const place = placeOf(worker);
  if (place === null) return rerunWorker(host, caller, params);
  const remembered = rerunKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) return ownedWorker(host.db, caller, remembered);
  requireCapability(worker, "rerun");
  remember(rerunKeys, host.db, params.key, worker.id);
  if (!FINISHED_WORKER_STATUSES.has(worker.status) && !awaitsCodexSignIn(worker)) return worker;
  if (params.withoutPstack !== undefined) {
    withTransaction(host.db, () => {
      setWorkerPstackOptOut(host.db, worker.id, params.withoutPstack === true, host.now().toISOString());
    });
  }
  return relaunch(host, worker, place);
}

export function createWorkerWatcher(host: WorkerHost, intervalMs = WATCH_INTERVAL_MS): WorkerWatcher {
  let timer: NodeJS.Timeout | null = null;
  let sweep: Promise<void> | null = null;
  let stopPull: (() => void) | null = null;
  let stopPanes: (() => Promise<void>) | null = null;
  let open = false;
  const logError = (event: string, error: unknown): void => {
    host.log?.("error", event, { problem: error instanceof Error ? error.message : String(error) });
  };
  const closeDrafts = (): void => {
    try {
      if (closeFinishedWorkerStreamTurns(host.db, host.now().toISOString()) > 0) host.hub.flush();
    } catch (error) {
      logError("worker-draft-close", error);
    }
  };
  const sweepOnce = async (): Promise<void> => {
    await watchAll(host).catch(() => undefined);
    closeDrafts();
    if (!open) return;
    try {
      stopPull = syncJoinedStreamPull(host, stopPull);
    } catch (error) {
      logError("worker-stream-pull", error);
    }
  };
  const tick = (): void => {
    if (sweep !== null) return;
    sweep = sweepOnce().finally(() => {
      sweep = null;
    });
  };
  return {
    start() {
      if (timer !== null) return;
      open = true;
      void reapStaleWorkerServers(host).catch(() => undefined);
      settleLostAcpWorkers(host);
      closeDrafts();
      tick();
      timer = setInterval(tick, intervalMs);
      timer.unref();
      stopPanes = startPaneStream(host, (worker) => openRun(host, worker));
    },
    async stop() {
      open = false;
      if (timer !== null) clearInterval(timer);
      timer = null;
      stopPull?.();
      stopPull = null;
      try {
        await stopPanes?.();
        stopPanes = null;
        await sweep;
        closeTranscriptFollows(host.db);
        await closeAcpWorkers(host.db);
      } finally {
        stopPanes = null;
        closeWorkerStreams(host.db);
      }
    },
  };
}

const WORKER_SOCKET_NAME = /^maru-w-[A-Za-z0-9._-]{1,120}$/;
const ENDED_WORKER_STATUSES = new Set(["done", "failed", "cancelled", "stale"]);

export async function reapStaleWorkerServers(host: { readonly db: DatabaseSync; readonly runEnv: NodeJS.ProcessEnv }): Promise<void> {
  const configured = host.runEnv["TMUX_TMPDIR"]?.trim();
  const base = configured === undefined || configured === "" ? "/tmp" : configured;
  const uid = process.getuid?.();
  const dir = join(base, uid === undefined ? "tmux-0" : `tmux-${String(uid)}`);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => isWorkerSession(name) && WORKER_SOCKET_NAME.test(name));
  } catch {
    return;
  }
  if (names.length === 0) return;
  // Only reap servers this home owns: a socket recorded for one of our Workers that has ended.
  // A socket we do not know may belong to another Classify home or a test on the same host
  // (they share /tmp/tmux-<uid>), so it is never touched.
  const active = new Set<string>();
  const ended = new Set<string>();
  const sessionOf = (target: unknown): string | null => {
    if (typeof target !== "string") return null;
    const parsed = parseWorkerTarget(target);
    return parsed !== null && isWorkerSession(parsed.target.session) ? parsed.target.session : null;
  };
  for (const row of host.db.prepare("SELECT tmux_target, status FROM workers WHERE tmux_target IS NOT NULL").all()) {
    const session = sessionOf(row["tmux_target"]);
    if (session === null) continue;
    if (ENDED_WORKER_STATUSES.has(String(row["status"]))) ended.add(session);
    else active.add(session);
  }
  for (const row of host.db.prepare("SELECT tmux FROM device_workers WHERE tmux IS NOT NULL").all()) {
    const session = sessionOf(row["tmux"]);
    if (session !== null) active.add(session);
  }
  const tmux = createTmux(host.runEnv);
  for (const name of names) {
    if (active.has(name) || !ended.has(name)) continue;
    await tmux(["-L", name, "kill-server"]);
  }
}

export function parseWorkerTarget(tmux: string): { readonly target: TmuxTarget; readonly id: RunId } | null {
  const [session = "", window = "", ...rest] = tmux.split(":");
  const id = parseRunId(window);
  if (id === null || rest.length > 0) return null;
  const target = parseTmuxTarget(tmux, id, session);
  return target === null ? null : { target, id };
}

export function openRun(host: WorkerHost, worker: Worker): OpenRun | null {
  if (worker.tmux === null || worker.device === null) return null;
  const parsed = parseWorkerTarget(worker.tmux);
  if (parsed === null) return null;
  const device = requireWorkerDevice(host.db, worker.device);
  if (device.kind === "joined") return null;
  return { source: openSource(device, host.dataDir, host.runEnv).source, target: parsed.target, id: parsed.id };
}

function probeScript(dir: string): string {
  return `cd ${remotePath(dir)} 2>/dev/null || exit 0
[ -f exit_code ] && printf 'exit %s\\n' "$(cat exit_code)"
[ -f ${FOLLOW_UP_FILE} ] && ! [ result.md -nt ${FOLLOW_UP_FILE} ] && ! [ .done -nt ${FOLLOW_UP_FILE} ] && echo reopened
exit 0
`;
}

function exitCodeOf(raw: string): number {
  const code = Number(raw.trim());
  return Number.isInteger(code) ? code : 1;
}

function placeOf(worker: Worker): WorkerPlace | null {
  if (worker.kind !== "command" && !hasLauncher(worker.engine)) return null;
  if (worker.device === null || worker.folder === null) return null;
  return { device: worker.device, folder: worker.folder };
}

interface RerunDecision {
  readonly resume?: WorkerResume;
  readonly prompt?: string;
  readonly previous?: string;
}

function fallbackRerun(host: WorkerHost, worker: Worker, reason: string): RerunDecision {
  host.log?.("info", "worker-rerun", { worker: worker.id, reason });
  return { prompt: `${worker.prompt}${RESUME_MISSING_NOTE}` };
}

async function rerunDecision(host: WorkerHost, worker: Worker): Promise<RerunDecision> {
  if (worker.kind === "command") return {};
  const previous = worker.tmux;
  if (previous === null) return {};
  if (worker.device === null || isSdkWorkerEngine(worker.engine) || isAcpWorker(worker)) return {};
  if (workerEngineName(worker.engine) !== "claude" && workerEngineName(worker.engine) !== "codex") return {};
  if (joinedDeviceOf(host.db, worker) !== null) return { previous };
  try {
    const parsed = parseWorkerTarget(previous);
    if (parsed === null) return fallbackRerun(host, worker, "previous tmux target is invalid");
    const device = requireWorkerDevice(host.db, worker.device);
    if (device.kind !== "primary" && device.kind !== "ssh") return fallbackRerun(host, worker, "the device cannot read the previous run");
    const source = openSource(device, host.dataDir, host.runEnv).source;
    const record = await source.find(parsed.id);
    if (record === null) return fallbackRerun(host, worker, "previous run is gone");
    const reading = await readSourceReading(source, parsed.id);
    if (reading === null) return fallbackRerun(host, worker, "previous run could not be read");
    if (reading.view.run !== "interrupted") return {};
    const run = { id: parsed.id, startedAt: record.summary.startedAt, dir: record.dir };
    const session =
      device.kind === "ssh"
        ? await remoteRunSession(worker.engine, source.exec, run)
        : await localRunSession(worker.engine, { ...host.runEnv, ...workerAccountEnv(worker) }, run);
    if (session !== null) return { resume: { session, prompt: RESUME_CONTINUE_PROMPT } };
    return fallbackRerun(host, worker, "session not found");
  } catch (error) {
    const reason = error instanceof Error ? error.message : "could not read the previous run";
    return fallbackRerun(host, worker, reason);
  }
}

function relaunch(host: WorkerHost, worker: Worker, place: WorkerPlace): Promise<Worker> {
  const active = relaunching.get(host.db) ?? new Map<string, Promise<Worker>>();
  relaunching.set(host.db, active);
  const pending = active.get(worker.id);
  if (pending !== undefined) return pending;
  const next = (async () => {
    const decision = await rerunDecision(host, worker);
    await dropWindow(host, worker);
    return launchWorker(host, worker.id, place, {
      ...(decision.resume === undefined ? {} : { resume: decision.resume }),
      ...(decision.prompt === undefined ? {} : { prompt: decision.prompt }),
      ...(decision.previous === undefined ? {} : { previous: decision.previous }),
      ...(worker.kind === "command" ? { clearProgress: true } : {}),
    });
  })().finally(() => active.delete(worker.id));
  active.set(worker.id, next);
  return next;
}

async function dropWindow(host: WorkerHost, worker: Worker): Promise<void> {
  try {
    const joined = joinedDeviceOf(host.db, worker);
    if (joined !== null && worker.tmux !== null) {
      if (isAcpSession(worker.tmux)) await stopAcpOnJoined(host.db, joined, worker.tmux);
      else await stopOnJoined(host.db, joined, worker.tmux);
    }
    const run = openRun(host, worker);
    if (run !== null) await run.source.tmux(targetTmuxArgs(run.target, ["kill-window", "-t", windowArg(run.target)]));
  } catch {
    return;
  }
}

async function watchAll(host: WorkerHost): Promise<void> {
  try {
    await Promise.all(dueWorkerIds(host).map((id) => watchOne(host, id)));
    await watchCommandReports(host);
  } catch {
    return;
  }
  await pullJoinedWorkerEvents(host);
  watchAcpProgress(host);
  reapIdleWorkerAgents(host);
  await drainBatch(host, launchQueued);
  reconcileRequests(host);
  void watchWorkerPrs(host);
}

function runningCommandWorkers(host: WorkerHost): Worker[] {
  const rows = host.db
    .prepare("SELECT id FROM workers WHERE kind = 'command' AND status = 'running' AND tmux_target IS NOT NULL")
    .all();
  const workers: Worker[] = [];
  for (const row of rows) {
    const worker = readWorker(host.db, text(row, "id"));
    if (worker !== null && worker.kind === "command" && worker.status === "running") workers.push(worker);
  }
  return workers;
}

export async function watchCommandReports(host: WorkerHost): Promise<void> {
  const nowMs = host.now().getTime();
  const due = dueCommandWorkers(host, runningCommandWorkers(host), nowMs);
  if (due.length === 0) return;
  const reads = await readCommandSources(host, due);
  let changed = false;
  for (const candidate of due) {
    const raw = reads.get(candidate.id);
    if (raw === undefined) continue;
    noteCommandRead(host.db, candidate.id, nowMs);
    const current = readWorker(host.db, candidate.id);
    if (current === null || current.kind !== "command" || current.status !== "running") continue;
    const resolved = resolveCommandReport(host.db, current, raw);
    if (!resolved.changed || resolved.progress === null) continue;
    settleWorker(host, current.id, { progress: resolved.progress, activity: resolved.activity });
    changed = true;
  }
  if (changed) host.hub.flush();
}

function dueWorkerIds(host: WorkerHost): string[] {
  const now = host.now().getTime();
  const before = finishedWatches.get(host.db) ?? new Map<string, number>();
  const after = new Map<string, number>();
  finishedWatches.set(host.db, after);
  return listWatchedWorkerIds(host.db).filter((id) => {
    const worker = readWorker(host.db, id);
    if (worker === null || worker.stopRequested || !FINISHED_WORKER_STATUSES.has(worker.status)) return true;
    const last = before.get(id);
    if (last !== undefined && now - last < FINISHED_WATCH_INTERVAL_MS) {
      after.set(id, last);
      return false;
    }
    after.set(id, now);
    return true;
  });
}

async function pullJoinedWorkerEvents(host: WorkerHost): Promise<void> {
  const asks = deviceAsks(host.db);
  for (const device of devicesWithRunningWorker(host.db)) {
    if (!asks.online(device)) continue;
    try {
      await pullWorkerEvents(host, device);
    } catch {
      continue;
    }
  }
}

async function watchOne(host: WorkerHost, id: string): Promise<void> {
  try {
    const seen = readWorker(host.db, id);
    if (seen?.kind === "command") {
      const worker = await checkWorker(host, id);
      if (worker === null) return;
      if (worker.stopRequested && worker.capabilities.includes("stop")) beginStop(host, id);
      forgetTranscript(host.db, id);
      resumes.get(host.db)?.delete(id);
      return;
    }
    await followClaudeTurn(host, id);
    const limit = takeTranscriptLimit(host.db, id);
    if (limit !== null && (await continueOnLimit(host, id, limit))) return;
    const worker = await checkWorker(host, id);
    if (worker === null) return;
    if (worker.stopRequested && worker.capabilities.includes("stop")) beginStop(host, id);
    await watchScreen(host, worker);
    if (workerEngineName(worker.engine) !== "claude") await followWorkerTranscript(host, worker, () => workerRun(host, worker));
    if (!worker.capabilities.includes("terminal")) {
      forgetTranscript(host.db, id);
      resumes.get(host.db)?.delete(id);
    }
  } catch {
    return;
  }
}

async function followClaudeTurn(host: WorkerHost, id: string): Promise<void> {
  const worker = readWorker(host.db, id);
  if (worker === null || workerEngineName(worker.engine) !== "claude") return;
  try {
    await followWorkerTranscript(host, worker, () => workerRun(host, worker));
  } catch {
    return;
  }
}

async function watchScreen(host: WorkerHost, worker: Worker): Promise<void> {
  const engine = engineOf(worker.engine);
  if (engine?.prompts === undefined || worker.tmux === null) return;
  const seen = screensOf(host.db);
  const last = seen.get(worker.id);
  const asked = worker.status === "needs-input" && last?.reason !== null && last?.reason === worker.progress;
  if (worker.status !== "running" && !asked) {
    seen.delete(worker.id);
    return;
  }
  const now = host.now().getTime();
  if (last !== undefined && now - last.at < SCREEN_INTERVAL_MS) return;
  const run = openRun(host, worker);
  if (run === null) return;
  const read = await readScreen(run.source, run.target, engine, last?.answered ?? null, worker.status === "running");
  if (read === null) return;
  const shown = read.reason ?? (await promptNotStarted(host, worker, read.screen));
  const reason = shown !== null && asked && (await readRunFact(host, worker))?.turnEnded === true ? null : shown;
  seen.set(worker.id, { at: now, reason, answered: read.answered });
  if (reason !== null && worker.status === "running") settleWorker(host, worker.id, { status: "needs-input", progress: reason });
  if (reason === null && asked) settleWorker(host, worker.id, { status: "running", progress: null });
}

async function promptNotStarted(host: WorkerHost, worker: Worker, screen: string): Promise<string | null> {
  if (workerEngineName(worker.engine) !== "claude" || worker.tmux === null) return null;
  if (knownTranscript(host.db, worker.id, worker.tmux) !== null || readClaudeScreen(screen) === "working") return null;
  const run = await workerRun(host, worker);
  if (run === null || host.now().getTime() - run.startedAt < NOT_STARTED_MS) return null;
  return PROMPT_NOT_STARTED;
}

export async function readScreen(
  source: RunsSource,
  target: TmuxTarget,
  engine: WorkerEngine,
  answered: EnginePrompt | null,
  mayAnswer: boolean,
): Promise<ScreenReading | null> {
  const window = windowArg(target);
  const shown = await source.tmux(targetTmuxArgs(target, ["capture-pane", "-p", "-J", "-t", window]));
  if (!shown.ok) return null;
  const screen = shown.stdout.split("\n").slice(-SCREEN_LINES).join("\n");
  const match = screenMatch(engine, screen);
  if (match === null) return { reason: null, answered: null, screen };
  if (answered === match || !mayAnswer) return { reason: match.reason, answered, screen };
  const keys = acceptKeys(match, screen);
  if (keys !== null && (await source.tmux(targetTmuxArgs(target, ["send-keys", "-t", window, ...keys]))).ok) return { reason: null, answered: match, screen };
  return { reason: match.reason, answered: null, screen };
}

function screensOf(db: DatabaseSync): Map<string, SeenScreen> {
  let map = screens.get(db);
  if (map === undefined) {
    map = new Map();
    screens.set(db, map);
  }
  return map;
}

export async function workerRun(host: WorkerHost, worker: Worker): Promise<TranscriptRun | null> {
  const kind = worker.device === null ? null : readDevice(host.db, worker.device)?.kind;
  if (kind !== "primary" && kind !== "ssh") return null;
  const run = openRun(host, worker);
  if (run === null) return null;
  const record = await run.source.find(run.id);
  return record === null ? null : { id: run.id, startedAt: record.summary.startedAt, dir: record.dir };
}

function beginStop(host: WorkerHost, id: string): void {
  const active = stopping.get(host.db) ?? new Set<string>();
  stopping.set(host.db, active);
  if (active.has(id)) return;
  active.add(id);
  void endRun(host, id).finally(() => active.delete(id));
}

async function endRun(host: WorkerHost, id: string): Promise<void> {
  try {
    const worker = readWorker(host.db, id);
    if (worker === null) return;
    const problem = await closeRun(host, worker).catch((error: unknown) => problemOf(error));
    if (problem !== null) {
      settleWorker(host, id, { progress: problem.slice(0, PROGRESS_MAX) });
      host.hub.flush();
    }
    await checkWorker(host, id);
  } catch {
    return;
  }
}

async function closeRun(host: WorkerHost, worker: Worker): Promise<string | null> {
  const run = openRun(host, worker);
  if (run === null) return null;
  return stopRun(run.source, run.target, run.id);
}

export async function stopRun(source: RunsSource, target: TmuxTarget, id: RunId): Promise<string | null> {
  const record = await source.find(id);
  if (record === null || !record.summary.live) return null;
  await source.markStopped(record);
  await source.tmux(targetTmuxArgs(target, ["send-keys", "-t", windowArg(target), "C-c"]));
  if (await windowClosed(source, target, STOP_GRACE_MS)) return null;
  await source.tmux(targetTmuxArgs(target, ["kill-window", "-t", windowArg(target)]));
  return (await isWindowAlive(source.tmux, target)) ? "Classify could not close the worker's terminal." : null;
}

async function windowClosed(source: RunsSource, target: TmuxTarget, graceMs: number): Promise<boolean> {
  const deadline = Date.now() + graceMs;
  for (;;) {
    if (!(await isWindowAlive(source.tmux, target))) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS));
  }
}

function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : "Classify could not reach the worker's device.";
}

async function markFollowUp(run: OpenRun): Promise<void> {
  try {
    const record = await run.source.find(run.id);
    if (record !== null) await run.source.exec(`date > ${remotePath(posix.join(record.dir, FOLLOW_UP_FILE))}`);
  } catch {
    return;
  }
}

async function typeInto(run: OpenRun, text: string): Promise<boolean> {
  const window = windowArg(run.target);
  const typed = await run.source.tmux(targetTmuxArgs(run.target, ["send-keys", "-t", window, "-l", "--", tmuxLiteral(text)]));
  if (!typed.ok) return false;
  return (await run.source.tmux(targetTmuxArgs(run.target, ["send-keys", "-t", window, "Enter"]))).ok;
}

export function tmuxLiteral(text: string): string {
  return text.endsWith(";") ? `${text.slice(0, -1)}\\;` : text;
}
