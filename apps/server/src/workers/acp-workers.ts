import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Params, Worker } from "@chaeyn/classify-protocol";
import { engineAuthMethod, engineTokenEnv } from "../accounts/engine-token.js";
import { issueWorkerToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { agentProblem } from "../agents/agents.js";
import { agentsReady } from "../agents/detect.js";
import { text } from "../db/rows.js";
import { ensureScratchDir, scratchName } from "../daemon/paths.js";
import { acpEngine, isAcpSignInNeeded, startAcpWorker, type AcpTurn, type AcpWorker } from "../engines/acp.js";
import { DSH_PRIMARY_ONLY_REASON } from "../engines/dsh.js";
import { decideAcpEnd, openStepIds, type AcpEndSignal } from "../engines/acp-end.js";
import { CLAUDE_SDK_ENGINE } from "../engines/claude-route.js";
import { ACP_ENGINE_NAMES, acpEngineEntry, type AcpEngineEntry } from "../engines/acp-engines.js";
import { RECONNECTING_PREFIX, acpRelayWindow, openSshAcpTransport } from "../engines/acp-transport.js";
import { notInstalledText, resolveEngine } from "../engines/resolve.js";
import { rowChanges } from "../engines/rows.js";
import type { TranscriptRow } from "../engines/transcript.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { RpcTransportError } from "../providers/agent/jsonrpc.js";
import { planPstackLaunch, pstackPrecondition, pstackStartFailure, pstackNotStartedResult, dshPstackNeedsDisablePatch } from "./pstack.js";
import { writePstackDshDisablePatch } from "../pstack/dsh.js";
import { prepareDshWorker } from "./dsh-launch.js";
import { rememberDshSession } from "./dsh-session.js";
import { lentNamesOf, readLent } from "../envsettings/env-settings.js";
import { requireWorkerDevice, startAcpOnJoined, type WorkerDevice } from "./joined.js";
import { redactStoredText } from "../tools/redact.js";
import type { WorkerHost, WorkerPlace } from "./launch.js";
import { nextWorkerStatus, type RunFact } from "./status.js";
import { quietFor, type Quiet } from "./stall.js";
import { cancelWorkerStream, streamWorkerAssistant } from "./stream.js";
import { storeTranscriptRows, transcriptOffset } from "./transcript.js";
import { FINISHED_WORKER_STATUSES, ownedWorker, readWorker, remember, requireCapability, settleWorker, stopWorker, type WorkerPatch } from "./workers.js";
import { resolveWorkerRun } from "../models/tasks.js";
import { promptWithWorkerHint } from "./worker-hint.js";

const ACP_LIVE_CAPABILITIES: Worker["capabilities"] = ["steer", "stop", "rerun"];

const ENDED_CAPABILITIES: Worker["capabilities"] = ["rerun"];
const PROGRESS_MAX = 4000;
const PROCESS_GONE = "the worker's agent process is gone";
export const ACP_RESTART_PROGRESS = "Classify Server restarted, so the worker's agent process ended";

interface LiveAcp {
  readonly agent: AcpWorker;
  readonly label: string;
  readonly run: string;
  ids: readonly string[];
  stored: readonly TranscriptRow[];
  turns: number;
  lastUsedAt: number;
  stopping: boolean;
  closing: boolean;
  failure: string | null;
}

const WORKER_AGENT_IDLE_MS = 10 * 60_000;
let workerAgentIdleMs = WORKER_AGENT_IDLE_MS;

export function setWorkerAgentIdleMs(next: number | null): void {
  workerAgentIdleMs = next ?? WORKER_AGENT_IDLE_MS;
}

const lives = new WeakMap<DatabaseSync, Map<string, LiveAcp>>();
const steerKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const quiets = new WeakMap<DatabaseSync, Map<string, Quiet>>();

export function isAcpWorker(worker: Pick<Worker, "engine">): boolean {
  return acpEngineEntry(worker.engine) !== null;
}

export const NO_MODEL_ON_JOINED = "A model can be chosen only for a Worker on the main device or an ssh device.";

export function isAcpSession(tmux: string | null): boolean {
  return tmux !== null && tmux.startsWith("acp-");
}

export async function launchAcpWorker(host: WorkerHost, worker: Worker, place: WorkerPlace): Promise<Worker> {
  const entry = acpEngineEntry(worker.engine);
  if (entry === null) throw new MethodError("invalid_params", `the engine ${worker.engine ?? ""} is not an ACP engine`);
  const device = requireWorkerDevice(host.db, place.device);
  await agentsReady(host);
  await endLiveAgent(host.db, worker.id);
  const plan = entry.name === "dsh" ? null : await planPstackLaunch({
    dataDir: host.dataDir,
    db: host.db,
    worker,
    deviceKind: device.kind,
    prompt: worker.prompt,
    fresh: true,
  });
  const base: WorkerPatch = {
    device: device.id,
    folder: place.folder,
    stopRequested: false,
    tmux: null,
    ...(place.reason === undefined ? {} : { placement: place.reason }),
    ...(plan?.result === null || plan?.result === undefined ? {} : { pstack: plan.result }),
  };
  if (entry.name === "dsh") return launchDshAcpWorker(host, worker, place, device, entry, base);
  if (device.kind === "joined") return launchJoinedAcp(host, worker, place, device, entry, base);
  const primary = device.kind === "primary";
  const turnToken = primary
    ? issueWorkerToken(host.db, { workerId: worker.id, botId: worker.bot, conversationId: worker.conversation }, host.now().toISOString())
    : null;
  const lent = await readLent(host.db, host.secrets, lentNamesOf(host.db, worker.id));
  const env = await workerEnv(host, entry, lent, turnToken);
  const ssh = device.kind === "ssh";
  if (!ssh) env["TMPDIR"] = await ensureScratchDir(host.dataDir, "workers", scratchName(worker.id));
  const folder = ssh ? place.folder : expandHome(place.folder, homeOf(host));
  const missing = ssh ? null : await missingEngine(entry, env);
  const problem = missing ?? agentProblem(host.db, device, worker.engine, worker.account) ?? (ssh ? null : folderProblem(host, place.folder));
  if (problem !== null) return settleFailed(host, worker.id, base, problem);
  let agent: AcpWorker;
  const authMethod = engineAuthMethod(host.db, entry, device.id);
  try {
    const run = worker.model === undefined ? null : resolveWorkerRun(host.db, worker.model, worker.bot);
    const transport =
      device.kind === "ssh" ? await openSshAcpTransport(sshTarget(host, worker, device, entry, place.folder, env, lent)) : undefined;
    agent = await startAcpWorker(entry, {
      folder,
      prompt: promptWithWorkerHint(worker.prompt, primary),
      mode: "full",
      env,
      ...(authMethod === undefined ? {} : { authMethod }),
      ...(run === null ? {} : { model: run.model, ...(run.effort === null ? {} : { effort: run.effort }) }),
      ...(transport === undefined ? {} : { transport }),
    });
  } catch (error) {
    return settleFailed(host, worker.id, base, startProblem(entry, device.name, error));
  }
  return adoptLiveAgent(host, worker, base, agent, entry.label, `acp-${randomUUID()}`);
}

async function launchDshAcpWorker(
  host: WorkerHost,
  worker: Worker,
  place: WorkerPlace,
  device: WorkerDevice,
  entry: AcpEngineEntry,
  base: WorkerPatch,
): Promise<Worker> {
  const planInput = {
    dataDir: host.dataDir,
    db: host.db,
    worker,
    deviceKind: device.kind,
    prompt: worker.prompt,
    fresh: true,
  };
  if (device.kind !== "primary") {
    const plan = await planPstackLaunch(planInput);
    return settleFailed(host, worker.id, { ...base, ...(plan.result === null ? {} : { pstack: plan.result }) }, DSH_PRIMARY_ONLY_REASON);
  }
  const turnToken = issueWorkerToken(
    host.db,
    { workerId: worker.id, botId: worker.bot, conversationId: worker.conversation },
    host.now().toISOString(),
  );
  const lent = await readLent(host.db, host.secrets, lentNamesOf(host.db, worker.id));
  const env = await workerEnv(host, entry, lent, turnToken);
  env["TMPDIR"] = await ensureScratchDir(host.dataDir, "workers", scratchName(worker.id));
  const folder = expandHome(place.folder, homeOf(host));
  const problem = agentProblem(host.db, device, worker.engine, worker.account) ?? folderProblem(host, place.folder);
  if (problem !== null) {
    const blocked = pstackPrecondition({ db: host.db, worker, deviceKind: device.kind });
    const result = blocked ?? pstackNotStartedResult(problem);
    return settleFailed(host, worker.id, { ...base, pstack: result }, problem);
  }
  const runId = `acp-${randomUUID()}`;
  let prepared;
  try {
    prepared = await prepareDshWorker(host, worker, { entry, runId, env });
  } catch (error) {
    const detail = problemOf(error);
    const blocked = pstackPrecondition({ db: host.db, worker, deviceKind: device.kind });
    const result = blocked ?? pstackNotStartedResult(detail);
    return settleFailed(host, worker.id, { ...base, pstack: result }, detail);
  }
  const plan = await planPstackLaunch({ ...planInput, dsh: { home: prepared.home } });
  const baseWithPstack: WorkerPatch = { ...base, ...(plan.result === null ? {} : { pstack: plan.result }) };
  let args = prepared.args;
  if (plan.result?.state === "disabled" && dshPstackNeedsDisablePatch(prepared.home)) {
    const disablePath = await writePstackDshDisablePatch(join(host.dataDir, "runs", runId));
    args = [...args, "--patch", disablePath];
  }
  let agent: AcpWorker;
  try {
    agent = await startAcpWorker(entry, {
      folder,
      prompt: promptWithWorkerHint(plan.prompt, true),
      mode: "full",
      env: { ...env, ...prepared.env },
      model: prepared.model,
      ...(prepared.effort === null ? {} : { effort: prepared.effort }),
      modelProvider: prepared.providerId,
      args,
    });
  } catch (error) {
    const failedBase: WorkerPatch = plan.result === null ? baseWithPstack : { ...baseWithPstack, pstack: pstackStartFailure(plan.result) };
    return settleFailed(host, worker.id, failedBase, startProblem(entry, device.name, error));
  }
  rememberDshSession(host.db, worker.id, agent.sessionId);
  return adoptLiveAgent(host, worker, baseWithPstack, agent, entry.label, runId);
}

export function adoptLiveAgent(host: WorkerHost, worker: Worker, base: WorkerPatch, agent: AcpWorker, label: string, run: string): Worker {
  const live: LiveAcp = { agent, label, run, ids: [], stored: [], turns: 0, lastUsedAt: host.now().getTime(), stopping: false, closing: false, failure: null };
  liveMap(host.db).set(worker.id, live);
  host.db.prepare("UPDATE work_items SET run=?,evidence=NULL,alert=NULL WHERE worker=?").run(run, worker.id);
  const ran = agent.model ?? worker.model;
  const settled = settleWorker(host, worker.id, {
    ...base,
    ...(ran === undefined ? {} : { model: ran }),
    status: "running",
    progress: null,
    capabilities: ACP_LIVE_CAPABILITIES,
  });
  host.hub.flush();
  agent.onRows((rows) => {
    storeLive(host, worker.id, live, rows, false);
  });
  track(host, worker.id, live, agent.first);
  storeLive(host, worker.id, live, agent.rows, false);
  void agent.exited.then((code) => {
    onExit(host, worker.id, live, code);
  });
  return settled;
}

export function steerAcpWorker(host: WorkerHost, caller: Caller, params: Params<"worker.steer">): void {
  const worker = ownedWorker(host.db, caller, params.id);
  if (steerKeys.get(host.db)?.get(params.key) === params.id) return;
  requireCapability(worker, "steer");
  const live = liveMap(host.db).get(worker.id);
  if (live === undefined || live.stopping) throw new MethodError("unavailable", PROCESS_GONE);
  remember(steerKeys, host.db, params.key, params.id);
  live.lastUsedAt = host.now().getTime();
  track(host, worker.id, live, live.agent.steer(params.text));
  const status = nextWorkerStatus({ status: worker.status, stopRequested: worker.stopRequested, run: "running", turnEnded: false, followUp: true });
  if (status === null) return;
  settleWorker(host, worker.id, { status, followUp: true });
  host.hub.flush();
}

export function stopAcpWorker(host: WorkerHost, caller: Caller, params: Params<"worker.stop">): void {
  stopWorker(host, caller, params, false);
  const worker = readWorker(host.db, params.id);
  if (worker === null || !worker.stopRequested) return;
  const live = liveMap(host.db).get(worker.id);
  if (live === undefined) {
    settleExit(host, worker, "stopped", null, "agent-exit", "stopped");
    return;
  }
  if (live.stopping) return;
  live.stopping = true;
  void live.agent.stop().catch(() => undefined);
}

export function settleLostAcpWorkers(host: WorkerHost): void {
  try {
    const live = liveMap(host.db);
    for (const id of acpWorkerIds(host.db)) {
      if (live.has(id)) continue;
      const worker = readWorker(host.db, id);
      if (worker === null) continue;
      settleExit(host, worker, "interrupted", ACP_RESTART_PROGRESS, "agent-exit", "restart");
    }
  } catch {
    return;
  }
}

export function watchAcpProgress(host: WorkerHost): void {
  try {
    const marks = quietMarks(host.db);
    const now = host.now().getTime();
    const names = ACP_ENGINE_NAMES.map(() => "?").join(", ");
    const ids = host.db
      .prepare(`SELECT id FROM workers WHERE engine IN (${names}) AND status IN ('running', 'stale') ORDER BY started_at, id`)
      .all(...ACP_ENGINE_NAMES)
      .map((row) => text(row, "id"));
    for (const id of marks.keys()) if (!ids.includes(id)) marks.delete(id);
    for (const id of ids) noteProgress(host, marks, id, now);
  } catch {
    return;
  }
}

function noteProgress(host: WorkerHost, marks: Map<string, Quiet>, id: string, now: number): void {
  const worker = readWorker(host.db, id);
  if (worker === null || worker.stopRequested) return;
  const stalled = quietFor(marks, id, JSON.stringify([transcriptOffset(host.db, id), worker.progress, worker.activity]), now);
  const status = nextWorkerStatus({ status: worker.status, stopRequested: false, run: "running", turnEnded: false, followUp: false, stalled });
  if (status === null) return;
  settleWorker(host, id, { status, ...(status === "stale" ? { stalled: true as const } : {}) });
  host.hub.flush();
}

function quietMarks(db: DatabaseSync): Map<string, Quiet> {
  const known = quiets.get(db) ?? new Map<string, Quiet>();
  quiets.set(db, known);
  return known;
}

export function reapIdleWorkerAgents(host: WorkerHost): void {
  const now = host.now().getTime();
  for (const [id, live] of [...liveMap(host.db)]) {
    if (live.closing || live.stopping || live.turns > 0) continue;
    if (now - live.lastUsedAt < workerAgentIdleMs) continue;
    let worker: Worker | null;
    try {
      worker = readWorker(host.db, id);
    } catch {
      continue;
    }
    if (worker !== null && !FINISHED_WORKER_STATUSES.has(worker.status)) continue;
    void endLiveAgent(host.db, id).catch(() => undefined);
  }
}

export async function closeAcpWorkers(db: DatabaseSync): Promise<void> {
  const live = lives.get(db);
  if (live === undefined) return;
  await Promise.all([...live.keys()].map((id) => endLiveAgent(db, id)));
}

async function launchJoinedAcp(
  host: WorkerHost,
  worker: Worker,
  place: WorkerPlace,
  device: Extract<WorkerDevice, { kind: "joined" }>,
  entry: AcpEngineEntry,
  base: WorkerPatch,
): Promise<Worker> {
  const problem = worker.model === undefined ? agentProblem(host.db, device, worker.engine) : NO_MODEL_ON_JOINED;
  if (problem !== null) return settleFailed(host, worker.id, base, problem);
  const lent = await readLent(host.db, host.secrets, lentNamesOf(host.db, worker.id));
  const env = await workerEnv(host, entry, lent);
  const authMethod = engineAuthMethod(host.db, entry, device.id);
  const started = await startAcpOnJoined(host.db, device, {
    worker: worker.id,
    engine: entry.name,
    folder: place.folder,
    prompt: worker.prompt,
    mode: "full",
    env: remoteEnvOf(entry, env, lent),
    ...(authMethod === undefined ? {} : { authMethod }),
  });
  if (started.state === "running") {
    const settled = settleWorker(host, worker.id, {
      ...base,
      status: "running",
      progress: null,
      tmux: started.tmux,
      capabilities: ACP_LIVE_CAPABILITIES,
    });
    host.hub.flush();
    return settled;
  }
  if (started.state === "offline") {
    const settled = settleWorker(host, worker.id, { ...base, status: "needs-input", progress: started.problem, tmux: null, capabilities: [] });
    host.hub.flush();
    return settled;
  }
  return settleFailed(host, worker.id, base, started.problem);
}

function acpWorkerIds(db: DatabaseSync): string[] {
  const engines = [...ACP_ENGINE_NAMES, CLAUDE_SDK_ENGINE];
  const names = engines.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT workers.id FROM workers
       LEFT JOIN devices ON devices.id = workers.device_id
       WHERE workers.tmux_target IS NULL AND workers.device_id IS NOT NULL AND workers.engine IN (${names})
         AND (devices.kind IS NULL OR devices.kind != 'joined')
         AND (
           workers.status IN ('running', 'stale', 'needs-input')
           OR EXISTS (SELECT 1 FROM json_each(workers.capabilities) WHERE value = 'stop')
         )
       ORDER BY workers.started_at, workers.id`,
    )
    .all(...engines);
  return rows.map((row) => text(row, "id"));
}

export async function endLiveAgent(db: DatabaseSync, id: string): Promise<void> {
  const live = liveMap(db).get(id);
  if (live === undefined) return;
  liveMap(db).delete(id);
  live.closing = true;
  cancelWorkerStream(db, id, new Date().toISOString());
  await live.agent.stop().catch(() => undefined);
}

function track(host: WorkerHost, id: string, live: LiveAcp, turn: Promise<AcpTurn>): void {
  live.turns += 1;
  turn.then(
    () => {
      live.lastUsedAt = host.now().getTime();
      turnEnded(host, id, live);
    },
    (error: unknown) => {
      live.lastUsedAt = host.now().getTime();
      turnFailed(live, error);
    },
  );
}

function turnEnded(host: WorkerHost, id: string, live: LiveAcp): void {
  live.turns -= 1;
  if (live.closing) return;
  const current = liveMap(host.db).get(id);
  if (current !== undefined && current !== live) return;
  storeLive(host, id, live, live.agent.rows, false);
  if (live.turns > 0 || live.stopping) return;
  try {
    const worker = readWorker(host.db, id);
    if (worker === null) return;
    const status = nextWorkerStatus({ status: worker.status, stopRequested: worker.stopRequested, run: "running", turnEnded: true, followUp: false });
    if (status === null) return;
    const ended = FINISHED_WORKER_STATUSES.has(status) && !FINISHED_WORKER_STATUSES.has(worker.status);
    settleWorker(host, id, { status });
    if (ended) logWorkerEnd(host, id, "turn-end", "prompt");
    host.hub.flush();
  } catch {
    return;
  }
}

function turnFailed(live: LiveAcp, error: unknown): void {
  live.turns -= 1;
  if (live.closing || live.stopping) return;
  if (!(error instanceof RpcTransportError)) live.failure ??= problemOf(error);
  void live.agent.stop().catch(() => undefined);
}

function onExit(host: WorkerHost, id: string, live: LiveAcp, code: number | null): void {
  if (live.closing) return;
  const current = liveMap(host.db).get(id);
  if (current === live) liveMap(host.db).delete(id);
  storeLive(host, id, live, live.agent.rows, true);
  if (current !== undefined && current !== live) {
    host.hub.flush();
    return;
  }
  cancelWorkerStream(host.db, id, host.now().toISOString());
  host.hub.flush();
  try {
    const worker = readWorker(host.db, id);
    if (worker === null) return;
    if (live.stopping) {
      settleExit(host, worker, "stopped", null, "agent-exit", "stopped");
      return;
    }
    if (FINISHED_WORKER_STATUSES.has(worker.status)) return;
    const decision = decideAcpEnd({
      code,
      turnOpen: live.turns > 0,
      stepOpen: openStepIds(live.agent.rows).length > 0,
      failure: live.failure,
      link: live.agent.linkFailure(),
      endSignal: live.agent.endSignal(),
      stopping: false,
      exitText: exitText(live.label, code),
    });
    settleExit(host, worker, decision.run, decision.progress, decision.signal, decision.detail);
  } catch {
    return;
  }
}

function settleExit(
  host: WorkerHost,
  worker: Worker,
  run: RunFact,
  progress: string | null,
  signal: AcpEndSignal,
  detail: string,
): void {
  const status = nextWorkerStatus({ status: worker.status, stopRequested: worker.stopRequested, run, turnEnded: false, followUp: false });
  const ended = status !== null && FINISHED_WORKER_STATUSES.has(status) && !FINISHED_WORKER_STATUSES.has(worker.status);
  settleWorker(host, worker.id, {
    ...(status === null ? {} : { status }),
    ...(progress === null ? {} : { progress: redactStoredText(progress).slice(0, PROGRESS_MAX) }),
    capabilities: ENDED_CAPABILITIES,
  });
  if (ended) logWorkerEnd(host, worker.id, signal, detail);
  host.hub.flush();
}

function settleFailed(host: WorkerHost, id: string, base: WorkerPatch, problem: string): Worker {
  const before = readWorker(host.db, id);
  const settled = settleWorker(host, id, {
    ...base,
    status: "failed",
    progress: redactStoredText(problem).slice(0, PROGRESS_MAX),
    capabilities: ENDED_CAPABILITIES,
  });
  if (before === null || !FINISHED_WORKER_STATUSES.has(before.status)) logWorkerEnd(host, id, startSignal(problem), "start");
  host.hub.flush();
  return settled;
}

function logWorkerEnd(host: WorkerHost, id: string, signal: AcpEndSignal, detail: string): void {
  const log = host.log;
  if (log === undefined) return;
  log("info", "worker-end", { worker: id, signal, detail });
}

function startSignal(problem: string): AcpEndSignal {
  if (problem.startsWith("ssh ") || problem.startsWith("the ssh ") || problem.startsWith("Could not start ssh")) return "transport-close";
  return "agent-exit";
}

function storeLive(host: WorkerHost, id: string, live: LiveAcp, rows: readonly TranscriptRow[], all: boolean): void {
  live.lastUsedAt = host.now().getTime();
  if (live.closing) {
    cancelWorkerStream(host.db, id, host.now().toISOString());
    return;
  }
  const growing = !all && live.turns > 0 && rows.at(-1)?.kind === "assistant";
  const settled = rows.slice(0, growing ? rows.length - 1 : rows.length);
  try {
    live.ids = storeTranscriptRows(host, id, live.run, live.ids, rowChanges(live.stored, settled, live.ids.length), true);
    live.stored = settled;
  } catch {
    return;
  }
  const trailing = rows.at(-1);
  if (growing && trailing?.kind === "assistant") streamWorkerAssistant(host, id, trailing.text);
}

async function missingEngine(entry: AcpEngineEntry, env: NodeJS.ProcessEnv): Promise<string | null> {
  const engine = acpEngine(entry);
  const located = await resolveEngine(engine, env);
  return located.found ? null : notInstalledText(engine, located.checked, PROGRESS_MAX);
}

async function workerEnv(
  host: WorkerHost,
  entry: AcpEngineEntry,
  lent: Readonly<Record<string, string>>,
  turnToken: string | null = null,
): Promise<NodeJS.ProcessEnv> {
  return {
    ...host.runEnv,
    ...lent,
    ...(await engineTokenEnv(host.secrets, entry)),
    ...(turnToken === null ? {} : { [TURN_TOKEN_ENV]: turnToken }),
  };
}

function folderProblem(host: WorkerHost, folder: string): string | null {
  return existsSync(expandHome(folder, homeOf(host))) ? null : `the folder ${folder} does not exist`;
}

function homeOf(host: WorkerHost): string {
  const home = host.runEnv["HOME"];
  return home === undefined || home === "" ? homedir() : home;
}

function expandHome(folder: string, home: string): string {
  if (folder === "~") return home;
  if (folder.startsWith("~/")) return join(home, folder.slice(2));
  return folder;
}

function noteAcpLink(host: WorkerHost, id: string, progress: string | null): void {
  try {
    const worker = readWorker(host.db, id);
    if (worker === null || FINISHED_WORKER_STATUSES.has(worker.status)) return;
    const next = progress === null ? null : redactStoredText(progress).slice(0, PROGRESS_MAX);
    if (next === null) {
      if (worker.progress === null || !worker.progress.startsWith(RECONNECTING_PREFIX)) return;
    } else if (worker.progress === next) {
      return;
    }
    settleWorker(host, id, { progress: next });
    host.hub.flush();
  } catch {
    return;
  }
}

function sshTarget(
  host: WorkerHost,
  worker: Worker,
  device: Extract<WorkerDevice, { kind: "ssh" }>,
  entry: AcpEngineEntry,
  folder: string,
  env: NodeJS.ProcessEnv,
  lent: Readonly<Record<string, string>>,
): Parameters<typeof openSshAcpTransport>[0] {
  return {
    host: device.sshAlias,
    deviceName: device.name,
    socketDir: join(host.dataDir, "ssh"),
    folder,
    command: entry.command,
    remoteEnv: remoteEnvOf(entry, env, lent),
    localEnv: host.runEnv,
    label: entry.label,
    window: acpRelayWindow(worker.id),
    onLink: (progress) => {
      noteAcpLink(host, worker.id, progress);
    },
  };
}

function remoteEnvOf(entry: AcpEngineEntry, env: NodeJS.ProcessEnv, lent: Readonly<Record<string, string>>): Record<string, string> {
  const remote: Record<string, string> = { ...lent };
  for (const [name, value] of Object.entries(entry.env ?? {})) remote[name] = value;
  const token = entry.signIn.tokenEnv;
  if (token === null) return remote;
  const value = env[token];
  if (value !== undefined) remote[token] = value;
  return remote;
}

function startProblem(entry: AcpEngineEntry, deviceName: string, error: unknown): string {
  if (isAcpSignInNeeded(error)) {
    const advice = entry.signIn.onDevice === undefined ? `sign in with classify account signin ${deviceName} --engine ${entry.name}` : `run ${entry.signIn.onDevice} there`;
    return `${entry.label} is not signed in on the device ${deviceName}; ${advice}`;
  }
  const message = problemOf(error);
  if (remoteStart(message)) return message;
  return `${entry.label} did not start: ${message}`;
}

function remoteStart(message: string): boolean {
  return (
    message.startsWith("ssh ") ||
    message.startsWith("the folder ") ||
    message.startsWith("the ssh ") ||
    message.startsWith("Could not start ssh") ||
    message.includes(" is not installed on the device ")
  );
}

function exitText(label: string, code: number | null): string {
  return code === null ? `${label} ended on a signal` : `${label} exited with code ${String(code)}`;
}

function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : "the agent did not answer";
}

function liveMap(db: DatabaseSync): Map<string, LiveAcp> {
  const known = lives.get(db) ?? new Map<string, LiveAcp>();
  lives.set(db, known);
  return known;
}
