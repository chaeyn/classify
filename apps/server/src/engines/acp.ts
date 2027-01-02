import type { Readable } from "node:stream";
import type { PermissionMode } from "@chaeyn/classify-protocol";
import { field, list, Peer, RpcError, RpcTransportError, text } from "../providers/agent/jsonrpc.js";
import { openStepIds, type AcpEndSignal } from "./acp-end.js";
import {
  acpCurrentModelLabel,
  acpEffortLevel,
  acpMatchGroupedModel,
  acpModelEntries,
  acpReasoningOption,
  acpSessionModel,
  type AcpModelEntry,
} from "./acp-model.js";
import { localAcpTransport, type AcpTransport } from "./acp-transport.js";
import { redactStoredText } from "../tools/redact.js";
import { deriveStepMeta } from "../tools/step-meta.js";
import { bounded, clip } from "./transcript.js";
import type { TranscriptRow } from "./transcript.js";
import { notInstalledText, resolveEngine, withBinDir } from "./resolve.js";
import type { WorkerEngine } from "./worker.js";

const SUMMARY_MAX = 200;
const ARGUMENTS_MAX = 4000;
const CANCEL_GRACE_MS = 200;
const QUIET_MS = 50;
const HOLD_IDLE_MS = 2 * 60_000;
const FILE_TITLE = /^File\b/;
const READ_ONLY_KINDS: ReadonlySet<string> = new Set(["read", "search"]);
export const ACP_SIGN_IN_HOST = "accounts.google.com";
const DEFAULT_MODES = { guarded: [] } as const;
const RUNNING_TITLE = /^Run(?:ning)? (\S+?)\??$/;
const MCP_TITLE = /^mcp_([^_]+)_(.+)$/;

export type AcpEngineConfig = {
  readonly name: string;
  readonly label: string;
  readonly command: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly installDirs?: readonly string[];
  readonly versionBin?: string;
  readonly versionArgs?: readonly string[];
  readonly modes?: Readonly<Partial<Record<PermissionMode, readonly string[]>>>;
  readonly authMethod?: string;
  readonly authMethods?: readonly string[];
  readonly sessionModel?: boolean;
  readonly modelOption?: boolean;
  readonly detachedRequests?: boolean;
  readonly continueAfterSettle?: boolean;
  readonly deferWhileBackground?: boolean;
  readonly replyEndsWithUsage?: boolean;
  readonly usageOmitsCachedReads?: boolean;
  readonly runningToolTitles?: boolean;
  readonly continueOnStepLimit?: boolean;
  readonly holdIdleMs?: number;
};

const SIGN_IN_NEEDED = "AcpSignInNeeded";

export function isAcpSignInNeeded(error: unknown): boolean {
  return error instanceof Error && error.name === SIGN_IN_NEEDED;
}

function signInNeeded(message: string): Error {
  const error = new Error(message);
  error.name = SIGN_IN_NEEDED;
  return error;
}

type AcpWorkerOptions = {
  readonly folder: string;
  readonly prompt: string;
  readonly mode?: PermissionMode;
  readonly env?: NodeJS.ProcessEnv;
  readonly authMethod?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly modelProvider?: string;
  readonly args?: readonly string[];
  readonly transport?: AcpTransport;
};

type AcpUsage = {
  readonly input: number;
  readonly output: number;
  readonly cached: number;
  readonly thoughts: number;
};

export type AcpTurn = {
  readonly stopReason: string;
  readonly rows: readonly TranscriptRow[];
};

type AcpRowsListener = (rows: readonly TranscriptRow[]) => void;

export type AcpWorker = {
  readonly sessionId: string;
  readonly model: string | null;
  readonly rows: readonly TranscriptRow[];
  readonly first: Promise<AcpTurn>;
  readonly exited: Promise<number | null>;
  linkFailure(): string | null;
  endSignal(): AcpEndSignal | null;
  steer(prompt: string): Promise<AcpTurn>;
  stop(): Promise<void>;
  onRows(listener: AcpRowsListener): () => void;
};

type AcpState = {
  rows: readonly TranscriptRow[];
  openAssistant: number;
  sessionId: string;
  model: string | null;
  readonly mode: PermissionMode;
  readonly config: AcpEngineConfig;
  finished: boolean;
  dead: boolean;
  openRequests: number;
  usageClosed: boolean;
  holding: boolean;
  readonly background: Set<string>;
  readonly readOnly: Set<string>;
  usage: AcpUsage | null;
  attemptSettle: (() => void) | null;
  quiet: ReturnType<typeof setTimeout> | null;
  idle: ReturnType<typeof setTimeout> | null;
  readonly listeners: Set<AcpRowsListener>;
};

export function acpEngine(config: AcpEngineConfig): WorkerEngine {
  const bin = config.versionBin ?? config.command[0];
  if (bin === undefined || bin.length === 0) throw new Error("the acp engine needs a command");
  return {
    name: config.name,
    label: config.label,
    bin,
    installDirs: config.installDirs ?? [],
    versionArgs: config.versionArgs ?? ["--version"],
    signInArgs: null,
    transcript: "live",
    modes: config.modes ?? DEFAULT_MODES,
  };
}

export async function startAcpWorker(config: AcpEngineConfig, options: AcpWorkerOptions): Promise<AcpWorker> {
  const bin = config.command[0];
  if (bin === undefined || bin.length === 0) throw new Error("the acp engine needs a command");
  const transport = options.transport ?? (await localTransport(config, options, bin));
  const state: AcpState = {
    rows: [],
    openAssistant: -1,
    sessionId: "",
    model: null,
    mode: options.mode ?? "full",
    config,
    finished: false,
    dead: false,
    openRequests: 0,
    usageClosed: true,
    holding: false,
    background: new Set(),
    readOnly: new Set(),
    usage: null,
    attemptSettle: null,
    quiet: null,
    idle: null,
    listeners: new Set(),
  };
  let rejectStartup: ((error: Error) => void) | null = null;
  const startupFailed = new Promise<never>((_, reject) => {
    rejectStartup = reject;
  });
  startupFailed.catch(() => undefined);
  drainStderr(transport.stderr, state, () => {
    const reject = rejectStartup;
    rejectStartup = null;
    reject?.(signInNeeded("a Google sign-in is needed"));
  });
  const peer = new Peer(transport.stdout, transport.stdin, {
    notify: (method, params) => {
      onNotify(state, method, params);
    },
    request: (method, params) => {
      state.openRequests += 1;
      state.attemptSettle?.();
      return answerPermission(state, method, params).finally(() => {
        state.openRequests -= 1;
        state.attemptSettle?.();
      });
    },
  });
  let resolveExited: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>((resolve) => {
    resolveExited = resolve;
  });
  void transport.exited.then((code) => {
    state.dead = true;
    const reason = transport.failure();
    peer.fail(new RpcTransportError(reason === null ? "the acp agent exited" : reason));
    resolveExited(code);
    state.attemptSettle?.();
  });
  let chain: Promise<unknown> = Promise.resolve();
  const sequence = (prompt: string): Promise<AcpTurn> => {
    const turn = chain.then(() => sendPrompt(state, peer, prompt));
    chain = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  };
  const authMethod = options.authMethod ?? config.authMethod;
  const opening = openSession(peer, state, options.folder, authMethod, options.model, options.effort, options.modelProvider);
  opening.catch(() => undefined);
  try {
    await Promise.race([opening, startupFailed]);
  } catch (error) {
    rejectStartup = null;
    peer.fail(new Error("the acp worker did not start"));
    await transport.stop();
    if (isAcpSignInNeeded(error)) throw error;
    const reason = transport.failure();
    if (reason !== null) throw new Error(reason, { cause: error });
    throw error;
  }
  rejectStartup = null;
  const first = sequence(options.prompt);
  first.catch(() => undefined);
  const steer = (prompt: string): Promise<AcpTurn> => {
    cancel(state, peer);
    return sequence(prompt);
  };
  const stop = async (): Promise<void> => {
    if (state.finished) return;
    state.finished = true;
    cancel(state, peer);
    state.attemptSettle?.();
    await Promise.race([chain, delay(CANCEL_GRACE_MS)]);
    await transport.stop();
  };  return {
    get sessionId(): string {
      return state.sessionId;
    },
    get model(): string | null {
      return state.model;
    },
    get rows(): readonly TranscriptRow[] {
      return state.rows;
    },
    first,
    exited,
    linkFailure(): string | null {
      return transport.failure();
    },
    endSignal(): AcpEndSignal | null {
      return transport.endSignal();
    },
    steer,
    stop,
    onRows(listener: AcpRowsListener): () => void {
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
      };
    },
  };
}

export function acpPermissionChoice(
  mode: PermissionMode,
  options: readonly { readonly optionId: string; readonly kind: string }[],
): { readonly outcome: "selected"; readonly optionId: string } | { readonly outcome: "cancelled" } {
  void mode;
  const wanted = ["allow_once", "allow_always"];
  const match = options.find((option) => wanted.includes(option.kind));
  if (match === undefined) return { outcome: "cancelled" };
  return { outcome: "selected", optionId: match.optionId };
}

async function openSession(
  peer: Peer,
  state: AcpState,
  folder: string,
  authMethod: string | undefined,
  model: string | undefined,
  effort: string | undefined,
  modelProvider: string | undefined,
): Promise<void> {
  const initialized = await peer.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "classify", version: "0.0.0" },
  });
  if (field(initialized, "protocolVersion") !== 1) throw new Error("the agent protocol is not version 1");
  if (authMethod !== undefined) await authenticate(peer, authMethod);
  const opened = await peer.request("session/new", { cwd: folder, mcpServers: [] }).catch((error: unknown) => {
    throw signInNeededOr(error);
  });
  const sessionId = text(field(opened, "sessionId"));
  if (sessionId === undefined) throw new Error("session/new returned no session");
  state.sessionId = sessionId;
  await chooseModel(peer, state, opened, model, effort, modelProvider);
}

async function chooseModel(
  peer: Peer,
  state: AcpState,
  opened: unknown,
  wanted: string | undefined,
  effort: string | undefined,
  modelProvider: string | undefined,
): Promise<void> {
  const { offered, current, configId, grouped, entries } = offeredModels(state.config, opened);
  if (grouped) {
    await chooseGroupedModel(peer, state, opened, { entries, current, configId: configId ?? "model" }, wanted, effort, modelProvider);
    return;
  }
  if (wanted === undefined) {
    state.model = current;
    return;
  }
  if (offered.length === 0) throw new Error(`${state.config.label} did not list its models, so Classify cannot set ${wanted}`);
  const modelId = acpSessionModel(offered, wanted, effort);
  if (modelId === null) {
    const now = current === null ? "" : ` Without a model it runs ${current}.`;
    throw new Error(`${state.config.label} has no model ${wanted}. It offers: ${offered.join(", ")}.${now}`);
  }
  if (configId === null) await peer.request("session/set_model", { sessionId: state.sessionId, modelId });
  else await peer.request("session/set_config_option", { sessionId: state.sessionId, configId, value: modelId });
  state.model = modelId;
}

async function chooseGroupedModel(
  peer: Peer,
  state: AcpState,
  opened: unknown,
  option: { readonly entries: readonly AcpModelEntry[]; readonly current: string | null; readonly configId: string },
  wanted: string | undefined,
  effort: string | undefined,
  modelProvider: string | undefined,
): Promise<void> {
  const offered = uniqueModels(option.entries);
  let selected = option.current;
  if (wanted !== undefined) {
    if (option.entries.length === 0) throw new Error(`${state.config.label} did not list its models, so Classify cannot set ${wanted}`);
    const match = acpMatchGroupedModel(option.entries, wanted, modelProvider);
    if (match === null) {
      const now = option.current === null ? "" : ` Without a model it runs ${option.current}.`;
      throw new Error(`${state.config.label} has no model ${wanted}. It offers: ${offered.join(", ")}.${now}`);
    }
    const updated = await peer.request("session/set_config_option", {
      sessionId: state.sessionId,
      configId: option.configId,
      value: match.value,
    });
    selected = match.model;
    await applyReasoningEffort(peer, state, configOptionsAfter(updated, opened), effort, match.model);
  } else {
    await applyReasoningEffort(peer, state, configOptionsAfter(undefined, opened), effort, selected ?? "this model");
  }
  state.model = selected;
}

function configOptionsAfter(updated: unknown, opened: unknown): unknown {
  const next = field(updated, "configOptions");
  if (Array.isArray(next) && next.length > 0) return next;
  return field(opened, "configOptions");
}

async function applyReasoningEffort(
  peer: Peer,
  state: AcpState,
  configOptions: unknown,
  effort: string | undefined,
  model: string,
): Promise<void> {
  if (effort === undefined) return;
  const option = acpReasoningOption(configOptions);
  if (option === null || option.levels.length === 0) {
    throw new Error(`${state.config.label} has no reasoning effort ${effort} for ${model}. It offers: none.`);
  }
  const level = acpEffortLevel(option.levels, effort);
  if (level === null) {
    throw new Error(`${state.config.label} has no reasoning effort ${effort} for ${model}. It offers: ${option.levels.join(", ")}.`);
  }
  await peer.request("session/set_config_option", { sessionId: state.sessionId, configId: option.id, value: level });
}

function uniqueModels(entries: readonly AcpModelEntry[]): string[] {
  const models: string[] = [];
  for (const entry of entries) {
    if (!models.includes(entry.model)) models.push(entry.model);
  }
  return models;
}

type OfferedModels = {
  readonly offered: readonly string[];
  readonly current: string | null;
  readonly configId: string | null;
  readonly grouped: boolean;
  readonly entries: readonly AcpModelEntry[];
};

function offeredModels(config: AcpEngineConfig, opened: unknown): OfferedModels {
  if (config.modelOption === true) {
    const option = list(field(opened, "configOptions")).find((item) => text(field(item, "category")) === "model");
    const configId = text(field(option, "id")) ?? "model";
    const raw = field(option, "options");
    const parsed = acpModelEntries(raw);
    if (parsed.grouped) {
      const currentRaw = text(field(option, "currentValue")) ?? null;
      return {
        offered: uniqueModels(parsed.entries),
        current: acpCurrentModelLabel(parsed.entries, currentRaw),
        configId,
        grouped: true,
        entries: parsed.entries,
      };
    }
    const values = list(raw).map((item) => text(field(item, "value")));
    return {
      offered: present(values),
      current: text(field(option, "currentValue")) ?? null,
      configId,
      grouped: false,
      entries: [],
    };
  }
  const models = field(opened, "models");
  const ids = list(field(models, "availableModels")).map((item) => text(field(item, "modelId")));
  return {
    offered: present(ids),
    current: text(field(models, "currentModelId")) ?? null,
    configId: null,
    grouped: false,
    entries: [],
  };
}

function present(values: readonly (string | undefined)[]): string[] {
  return values.filter((value): value is string => value !== undefined && value.length > 0);
}

async function authenticate(peer: Peer, methodId: string): Promise<void> {
  try {
    await peer.request("authenticate", { methodId });
  } catch (error) {
    throw signInNeeded(error instanceof Error ? error.message : "authenticate failed");
  }
}

function signInNeededOr(error: unknown): unknown {
  if (error instanceof RpcError && /authenticat/i.test(error.message)) return signInNeeded(error.message);
  return error;
}

function cancel(state: AcpState, peer: Peer): void {
  if (state.sessionId.length === 0) return;
  peer.notify("session/cancel", { sessionId: state.sessionId });
}

function stopped(state: AcpState): boolean {
  return state.finished;
}

async function sendPrompt(state: AcpState, peer: Peer, prompt: string): Promise<AcpTurn> {
  if (stopped(state)) throw new Error("the acp worker has stopped");
  beginTurn(state);
  state.rows = [...state.rows, { kind: "user", text: prompt }];
  publish(state);
  const result = await peer.request("session/prompt", {
    sessionId: state.sessionId,
    prompt: [{ type: "text", text: prompt }],
  });
  if (stopped(state)) throw new Error("the acp worker has stopped");
  if (state.dead) throw new Error("the acp agent exited");
  noteUsage(state, field(result, "usage"));
  if (state.config.deferWhileBackground === true) closeSteps(state, (id) => state.readOnly.has(id));
  const open = openStepIds(state.rows);
  for (const id of open) state.background.add(id);
  if (!turnMayWait(state.config) && open.length === 0) return finishTurn(state, result);
  state.holding = true;
  armBackground(state);
  publish(state);
  await waitForSettle(state);
  return finishTurn(state, result);
}

function onNotify(state: AcpState, method: string, params: unknown): void {
  if (method !== "session/update") return;
  const sessionId = text(field(params, "sessionId"));
  if (sessionId === undefined || sessionId !== state.sessionId) return;
  const update = field(params, "update");
  const kind = text(field(update, "sessionUpdate"));
  if (kind === undefined) return;
  if (kind === "usage_update") {
    state.usageClosed = true;
    const detailed = field(update, "usage") ?? update;
    if (field(detailed, "inputTokens") !== undefined) noteUsage(state, detailed);
    state.attemptSettle?.();
    return;
  }
  if (state.holding && (kind === "agent_message_chunk" || kind === "tool_call" || kind === "tool_call_update")) state.usageClosed = false;
  let changed = false;
  if (kind === "agent_message_chunk") {
    const content = field(update, "content");
    if (text(field(content, "type")) === "text") changed = appendAssistant(state, text(field(content, "text")) ?? "");
  } else if (kind === "tool_call") {
    changed = addStep(state, update);
    if (state.holding) rememberBackground(state, update);
  } else if (kind === "tool_call_update") {
    changed = settleStep(state, update);
  }
  if (changed) publish(state);
  state.attemptSettle?.();
}

function appendAssistant(state: AcpState, value: string): boolean {
  if (value.length === 0) return false;
  const open = state.rows[state.openAssistant];
  if (open !== undefined && open.kind === "assistant") {
    const index = state.openAssistant;
    state.rows = state.rows.map((row, at): TranscriptRow => (at === index ? { kind: "assistant", text: open.text + value } : row));
    return true;
  }
  state.openAssistant = state.rows.length;
  state.rows = [...state.rows, { kind: "assistant", text: value }];
  return true;
}

function addStep(state: AcpState, update: unknown): boolean {
  const id = text(field(update, "toolCallId"));
  if (id === undefined) return false;
  const title = text(field(update, "title")) ?? text(field(update, "kind")) ?? "tool";
  const tool = acpToolTitle(title, state.config.runningToolTitles === true);
  const rawInput = field(update, "rawInput") ?? field(update, "args") ?? {};
  const rawJson = JSON.stringify(rawInput);
  const summary = clip(JSON.stringify(field(update, "rawInput") ?? {}), SUMMARY_MAX);
  const acpKind = text(field(update, "kind"));
  const meta = deriveStepMeta({
    tool: title,
    rawInput,
    ...(acpKind === undefined ? {} : { acpKind }),
  });
  state.openAssistant = -1;
  if (isReadOnlyStep(update, title)) state.readOnly.add(id);
  state.rows = [
    ...state.rows,
    {
      kind: "step",
      id,
      tool,
      summary,
      state: "running",
      ...(rawJson.length === 0 || rawJson === "{}"
        ? {}
        : { arguments: bounded(redactStoredText(rawJson), ARGUMENTS_MAX) }),
      stepKind: meta.kind,
      ...(meta.purpose === undefined ? {} : { purpose: meta.purpose }),
    },
  ];
  return true;
}

function settleStep(state: AcpState, update: unknown): boolean {
  const id = text(field(update, "toolCallId"));
  const status = text(field(update, "status"));
  if (id === undefined || status === undefined) return false;
  const next = stepState(status);
  if (next === null) return false;
  const index = state.rows.findIndex((row) => row.kind === "step" && row.id === id);
  const target = state.rows[index];
  if (target === undefined || target.kind !== "step") return false;
  state.rows = state.rows.map((row, at): TranscriptRow => (at === index ? { ...target, state: next } : row));
  return true;
}

function isReadOnlyStep(update: unknown, title: string): boolean {
  const kind = text(field(update, "kind"));
  return (kind !== undefined && READ_ONLY_KINDS.has(kind)) || FILE_TITLE.test(title);
}

function closeSteps(state: AcpState, pick: (id: string) => boolean): void {
  const open = (row: TranscriptRow): boolean => row.kind === "step" && row.state === "running" && pick(row.id);
  if (!state.rows.some(open)) return;
  state.rows = state.rows.map((row): TranscriptRow => (row.kind === "step" && open(row) ? { ...row, state: "done" } : row));
  publish(state);
}

function stepState(status: string): "running" | "done" | "error" | null {
  if (status === "completed") return "done";
  if (status === "failed") return "error";
  if (status === "pending" || status === "in_progress") return "running";
  return null;
}

function answerPermission(state: AcpState, method: string, params: unknown): Promise<unknown> {
  if (method !== "session/request_permission") {
    return Promise.reject(new RpcError(-32601, `no handler for ${method}`));
  }
  const options = list(field(params, "options")).flatMap((option) => {
    const optionId = text(field(option, "optionId"));
    const kind = text(field(option, "kind"));
    if (optionId === undefined || kind === undefined) return [];
    return [{ optionId, kind }];
  });
  const choice = acpPermissionChoice(state.mode, options);
  if (choice.outcome === "cancelled") return Promise.resolve({ outcome: { outcome: "cancelled" } });
  return Promise.resolve({ outcome: { outcome: "selected", optionId: choice.optionId } });
}

function publish(state: AcpState): void {
  for (const listener of state.listeners) listener(state.rows);
}

async function localTransport(config: AcpEngineConfig, options: AcpWorkerOptions, bin: string): Promise<AcpTransport> {
  const env = childEnv(options.env ?? process.env, config.env ?? {});
  const located = await resolveEngine({ label: config.label, bin, installDirs: config.installDirs ?? [] }, env);
  if (!located.found) throw new Error(notInstalledText(config, located.checked));
  return localAcpTransport({
    command: located.path,
    args: [...config.command.slice(1), ...(options.args ?? [])],
    cwd: options.folder,
    env: withBinDir(env, located.path),
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function acpToolTitle(title: string, runningTitles: boolean): string {
  if (!runningTitles) return title;
  const name = RUNNING_TITLE.exec(title)?.[1];
  if (name === undefined) return title;
  return MCP_TITLE.exec(name)?.[2] ?? name;
}

export function acpPromptUsage(usage: unknown, omitCachedReads: boolean): AcpUsage | null {
  const inputTokens = whole(field(usage, "inputTokens"));
  const outputTokens = whole(field(usage, "outputTokens"));
  if (inputTokens === null || outputTokens === null) return null;
  const cachedRead = whole(field(usage, "cachedReadTokens")) ?? 0;
  const thoughtTokens = whole(field(usage, "thoughtTokens")) ?? 0;
  const input = omitCachedReads ? inputTokens + cachedRead : inputTokens;
  return {
    input,
    output: outputTokens,
    cached: Math.min(cachedRead, input),
    thoughts: Math.min(thoughtTokens, outputTokens),
  };
}

function whole(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return value;
}

function drainStderr(stderr: Readable | null, state: AcpState, onSignIn: () => void): void {
  if (stderr === null) return;
  let tail = "";
  stderr.setEncoding("utf8");
  stderr.on("data", (chunk: string | Buffer) => {
    const textChunk = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const seen = tail + textChunk;
    tail = seen.slice(-ACP_SIGN_IN_HOST.length);
    if (state.sessionId.length > 0 || !seen.includes(ACP_SIGN_IN_HOST)) return;
    onSignIn();
  });
}

function beginTurn(state: AcpState): void {
  if (state.quiet !== null) clearTimeout(state.quiet);
  state.quiet = null;
  if (state.idle !== null) clearTimeout(state.idle);
  state.idle = null;
  state.attemptSettle = null;
  state.background.clear();
  state.readOnly.clear();
  state.usage = null;
  state.holding = false;
  state.usageClosed = state.config.replyEndsWithUsage !== true;
  state.openAssistant = -1;
}

function finishTurn(state: AcpState, result: unknown): AcpTurn {
  closeSteps(state, () => true);
  recordUsage(state);
  state.openAssistant = -1;
  publish(state);
  return { stopReason: text(field(result, "stopReason")) ?? "end_turn", rows: state.rows };
}

function noteUsage(state: AcpState, usage: unknown): void {
  if (state.config.usageOmitsCachedReads !== true) return;
  const parsed = acpPromptUsage(usage, true);
  if (parsed !== null) state.usage = parsed;
}

function recordUsage(state: AcpState): void {
  const usage = state.usage;
  if (usage === null || state.config.usageOmitsCachedReads !== true) return;
  state.usage = null;
  state.openAssistant = -1;
  state.rows = [
    ...state.rows,
    {
      kind: "step",
      id: "usage",
      tool: "usage",
      summary: JSON.stringify({ input: usage.input, output: usage.output, cached: usage.cached, thoughts: usage.thoughts }),
      state: "done",
    },
  ];
}

function turnMayWait(config: AcpEngineConfig): boolean {
  return (
    config.detachedRequests === true ||
    config.continueAfterSettle === true ||
    config.deferWhileBackground === true ||
    config.replyEndsWithUsage === true
  );
}

function turnHeld(state: AcpState): boolean {
  if (state.config.detachedRequests === true && state.openRequests > 0) return true;
  if (backgroundRunning(state)) return true;
  return state.config.replyEndsWithUsage === true && !state.usageClosed;
}

function armBackground(state: AcpState): void {
  if (state.config.deferWhileBackground !== true) return;
  for (const row of state.rows) {
    if (row.kind === "step" && row.state === "running" && !state.readOnly.has(row.id)) state.background.add(row.id);
  }
}

function rememberBackground(state: AcpState, update: unknown): void {
  if (state.config.deferWhileBackground !== true) return;
  const id = text(field(update, "toolCallId"));
  if (id !== undefined && !state.readOnly.has(id)) state.background.add(id);
}

function backgroundRunning(state: AcpState): boolean {
  for (const id of state.background) {
    const row = state.rows.find((item) => item.kind === "step" && item.id === id);
    if (row !== undefined && row.kind === "step" && row.state === "running") return true;
  }
  return false;
}

function waitForSettle(state: AcpState): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (state.quiet !== null) clearTimeout(state.quiet);
      state.quiet = null;
      if (state.idle !== null) clearTimeout(state.idle);
      state.idle = null;
      state.attemptSettle = null;
      if (error === undefined) resolve();
      else reject(error);
    };
    const tick = (fromTimer: boolean): void => {
      if (settled) return;
      if (state.finished) {
        finish(new Error("the acp worker has stopped"));
        return;
      }
      if (state.dead) {
        finish(new Error("the acp agent exited"));
        return;
      }
      if (turnHeld(state)) {
        if (state.quiet !== null) clearTimeout(state.quiet);
        state.quiet = null;
        if (state.idle !== null) clearTimeout(state.idle);
        const idle = setTimeout(() => {
          state.idle = null;
          finish();
        }, state.config.holdIdleMs ?? HOLD_IDLE_MS);
        idle.unref();
        state.idle = idle;
        return;
      }
      if (state.idle !== null) clearTimeout(state.idle);
      state.idle = null;
      if (state.config.continueAfterSettle !== true || fromTimer) {
        finish();
        return;
      }
      if (state.quiet !== null) return;
      const timer = setTimeout(() => {
        state.quiet = null;
        tick(true);
      }, QUIET_MS);
      timer.unref();
      state.quiet = timer;
    };
    state.attemptSettle = () => {
      tick(false);
    };
    tick(false);
  });
}

function childEnv(base: NodeJS.ProcessEnv, extra: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (typeof value === "string") env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}
