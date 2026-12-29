import { spawn, type ChildProcess } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import type { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { now, scheduleTimer, type ClockTimer } from "../../clock.js";
import { acpPromptUsage } from "../../engines/acp.js";
import { acpEffortLevel } from "../../engines/acp-model.js";
import {
  CLAUDE_ENGINE,
  CLAUDE_SESSION_OPTIONS,
  readClaudeSignIn,
} from "../../engines/index.js";
import {
  notInstalledText,
  resolveEngine,
  withBinDir,
} from "../../engines/resolve.js";
import type { PermissionMode, UsageWindow } from "@chaeyn/classify-protocol";
import { MODEL_TOOLS } from "../../tools/catalog.js";
import { deriveStepMeta, stepToolName } from "../../tools/step-meta.js";
import { sameModelId } from "../../models/manifest.js";
import { bindSessionToken, issueSessionToken, TURN_TOKEN_ENV } from "../../approvals/token.js";
import { CACHE_TTL_MS, endedByBot, type AgentToolCall, type AgentToolResult, type ContentBlock, type ModelContent, type ModelRequest, type OwnToolApproval, type OwnToolRequest, type Usage } from "../types.js";
import { AUTH_REQUIRED, isAgentAuthError, isQuotaNotice } from "./classify.js";
import { deltaFrom, digest, firstDifference, messagePrint, type HistoryChange } from "./delta.js";
import { CHAT_ENGINES, type AfterReply, type ChatEngine } from "./engines.js";
import { AgentError, McpStartError, STEP_LIMIT_FAILURE, isStepLimitStop, isStepLimitText, lastOutputLine, stepLimitExceededError } from "./error.js";
import { field, list, Peer, RpcError, text } from "./jsonrpc.js";
import { mcpStdioScriptPath, mcpStdioServer } from "./mcp-config.js";
import { promptBlocks } from "./prompt.js";
import { changedSystemNote } from "./system-note.js";
import { STEP_LIMIT_NOTE } from "../../loop/step-limit.js";
import { nodeArgs } from "../../node-flags.js";
import { CLAUDE_RATE_LIMIT_META, claudeLimitFromRateLimit, claudeLimitMessage, claudeUsageFromRateLimit } from "./usage.js";

const SOCKET_MODE = 0o600;

const STATUS_TIMEOUT_MS = 15_000;

let statusTimeoutMs: number | null = null;

export function setAgentStatusTimeoutMs(next: number | null): void {
  statusTimeoutMs = next;
}

function statusTimeoutText(ms: number): string {
  const amount =
    ms >= 1_000 ? `${String(Math.round(ms / 1_000))}s` : `${String(ms)}ms`;
  return `the engine did not answer the status check in ${amount}`;
}
const WRITING_BEAT_MS = 20_000;
const WRITING_MAX_MS = 15 * 60_000;

let writingBeatMs: number | null = null;

export function setAgentWritingBeatMs(next: number | null): void {
  writingBeatMs = next;
}

export const MAX_LIVE = 6;

const CALLS_AFTER_LIMIT = 2;
export const STEP_LIMIT_CONTINUES = 3;
const STEP_LIMIT_CONTINUE_PROMPT = "Continue where you left off and finish your reply.";

const CANCEL_GRACE_MS = 200;
const STDERR_TAIL = 4096;
const STDERR_SETTLE_MS = 100;
const KILL_AFTER_MS = 1_000;
const QUIET_MS = 50;

type AgentLogFields = Readonly<Record<string, string | number>>;
type AgentLogLevel = "info" | "warn" | "error";
type AgentLog = (level: AgentLogLevel, event: string, fields: AgentLogFields) => void;

const quiet: AgentLog = () => undefined;
let log: AgentLog = quiet;

export function setAgentLog(next: AgentLog | null): void {
  log = next ?? quiet;
}

export function agentLog(level: AgentLogLevel, event: string, fields: AgentLogFields): void {
  log(level, event, fields);
}

type AgentTurn = {
  readonly stopReason: string;
  readonly text: string;
  readonly usage: Usage | null;
  readonly limited: boolean;
};

export type AgentConversation = { readonly id: string; readonly bot: string };

export type AgentCommand = {
  readonly accountId: string;
  readonly engine: ChatEngine;
  readonly authMethod?: string;
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly scratchDir?: string;
  readonly idleMs: number;
  readonly liveIdleMs?: number;
  readonly maxLive?: number;
  readonly conversation?: AgentConversation;
  readonly signal?: AbortSignal;
};

export type AgentSession = AgentCommand & {
  readonly request: ModelRequest;
  readonly turnId?: string;
  readonly runTool?: (call: AgentToolCall) => Promise<AgentToolResult>;
  readonly permissionMode?: PermissionMode;
  readonly approveOwnTool?: OwnToolApproval;
  readonly onActivity: () => void;
  readonly onText?: (text: string) => void;
  readonly onTextTaken?: () => void;
  readonly onUsage?: (windows: readonly UsageWindow[]) => void;
};

type ToolHandler = (call: AgentToolCall) => Promise<AgentToolResult>;

type Entry = {
  accountId: string;
  engine: ChatEngine;
  processKey: string;
  configKey: string;
  sessionToken: string;
  child: ChildProcess;
  peer: Peer;
  dir: string;
  stderr: { tail: string };
  imagesInPrompt: boolean;
  loadSession: boolean;
  idleMs: number;
  idle: ClockTimer | undefined;
  generation: number;
  stopped: boolean;
  retired: boolean;
  stopping: Promise<void> | undefined;
  lives: Set<Live>;
  busy: number;
};

type RestartDetail = HistoryChange;

type Settings = {
  readonly system: string;
  readonly tools: string;
  readonly mcp: string;
  readonly model: string;
  readonly effort: string;
  readonly cwd: string;
};

type Live = {
  entry: Entry;
  conversation: AgentConversation | null;
  key: string | null;
  settings: Settings;
  systemText: string;
  sessionId: string;
  raw: unknown;
  server: Server;
  socket: string;
  mcpStartFailure: string | null;
  startedAt: number;
  startMs: number;
  lastUsed: number;
  lastTurnAt: number;
  cacheTtlMs: number;
  resumed: boolean;
  busy: boolean;
  retire: string | null;
  failed: boolean;
  sent: readonly string[];
  idle: ClockTimer | undefined;
  closing: Promise<void> | undefined;
  pendingText: string;
  usage: Usage | null;
  replied: boolean;
  usageClosed: boolean;
  openCalls: Set<string>;
  callMeta: Map<string, { readonly acpKind?: string; readonly purpose?: string }>;
  toolsRunning: number;
  settle: (() => void) | undefined;
  runTool: ToolHandler | undefined;
  permissionMode: PermissionMode;
  approveOwnTool: OwnToolApproval | undefined;
  refusal: string | null;
  onActivity: () => void;
  onText: (text: string) => void;
  onTextTaken: () => void;
  onUsage: ((windows: readonly UsageWindow[]) => void) | undefined;
  writing: Set<string>;
  writingSince: number;
  writingBeat: ReturnType<typeof setInterval> | undefined;
  abortTimers: ReturnType<typeof setTimeout>[];
  abandon: (error: Error) => void;
  limited: boolean;
  callsAfterLimit: number;
};

type ClosedSession = {
  readonly sessionId: string;
  readonly conversation: AgentConversation;
  readonly accountId: string;
  readonly engineName: ChatEngine["name"];
  readonly settings: Settings;
  readonly systemText: string;
  readonly sent: readonly string[];
  readonly cacheTtlMs: number;
  readonly lastTurnAt: number;
  readonly reason: string;
};

type ResumeTarget = {
  readonly sessionId: string;
  readonly sent: readonly string[];
  readonly after: string;
};

const RESUMABLE_CLOSES = new Set(["idle", "process cap", "daemon stop", "agent command changed"]);

type ParkedAgentSlot = {
  readonly accountId: string;
  readonly conversation?: AgentConversation;
  readonly close: (reason: string) => Promise<void>;
  readonly busy: () => boolean;
  lastUsed: number;
  closing: Promise<void> | undefined;
};

type ParkedAgentProcess = {
  readonly accountId: string;
  readonly conversation?: AgentConversation;
  readonly close: (reason: string) => Promise<void>;
  readonly busy: () => boolean;
};

type ParkedAgentRegistration = {
  readonly close: (reason?: string) => Promise<void>;
};

const entries = new Map<string, Entry>();
const gates = new Map<string, Promise<void>>();
const lives = new Set<Live>();
const parked = new Set<ParkedAgentSlot>();
const bySession = new Map<string, Live>();
const byConversation = new Map<string, Live>();
const closedSessions = new Map<string, ClosedSession>();
const stoppedFor = new Map<string, string>();
const connections = new WeakMap<Server, Set<Socket>>();
let socketCount = 0;
let useCount = 0;

function nextUse(): number {
  useCount += 1;
  return useCount;
}

function enqueue<T>(
  key: string,
  body: () => Promise<T>,
): Promise<T> {
  const previous = gates.get(key) ?? Promise.resolve();
  const run = previous.then(body, body);
  const gate = run.then(
    () => undefined,
    () => undefined,
  );
  gates.set(key, gate);
  void gate.then(() => {
    if (gates.get(key) === gate) gates.delete(key);
  });
  return run;
}

export async function closeAgentProcess(accountId: string): Promise<void> {
  const owned = [...entries.values()].filter((entry) => entry.accountId === accountId);
  const parkedOwned = [...parked].filter((slot) => slot.accountId === accountId).map((slot) => closeParkedSlot(slot, "account changed"));
  await Promise.all([...owned.map((entry) => stopEntry(entry, "account changed")), ...parkedOwned]);
  for (const [key, closed] of closedSessions) {
    if (closed.accountId === accountId) closedSessions.delete(key);
  }
}

export async function closeAgentProcesses(reason = "closed"): Promise<void> {
  const pending = [...entries.values()].map((entry) => stopEntry(entry, reason));
  const parkedPending = [...parked].map((slot) => closeParkedSlot(slot, reason));
  await Promise.all([...pending, ...parkedPending]);
  if (!RESUMABLE_CLOSES.has(reason)) closedSessions.clear();
}

export async function reserveAgentProcess(cap: number): Promise<void> {
  await makeRoom(cap, 1);
}

export function trackParkedAgentProcess(process: ParkedAgentProcess): ParkedAgentRegistration {
  const slot: ParkedAgentSlot = { ...process, lastUsed: nextUse(), closing: undefined };
  parked.add(slot);
  return {
    close: (reason = "closed") => closeParkedSlot(slot, reason),
  };
}

function closeParkedSlot(slot: ParkedAgentSlot, reason: string): Promise<void> {
  if (slot.closing !== undefined) return slot.closing;
  parked.delete(slot);
  slot.closing = slot.close(reason);
  return slot.closing;
}

export async function closeAgentConversations(
  match: { readonly conversation?: string; readonly bot?: string },
  reason: string,
): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const live of [...lives]) {
    const conversation = live.conversation;
    if (conversation === null) continue;
    if (match.conversation !== undefined && conversation.id !== match.conversation) continue;
    if (match.bot !== undefined && conversation.bot !== match.bot) continue;
    if (live.busy) live.retire = reason;
    else pending.push(closeLive(live, reason));
  }
  for (const [key, closed] of closedSessions) {
    if (match.conversation !== undefined && closed.conversation.id !== match.conversation) continue;
    if (match.bot !== undefined && closed.conversation.bot !== match.bot) continue;
    closedSessions.delete(key);
  }
  await Promise.all(pending);
}

export function liveAgentProcesses(): number {
  return lives.size;
}

export function liveAgentConversations(): number {
  let count = 0;
  for (const live of lives) {
    if (live.conversation !== null) count += 1;
  }
  return count;
}

export function agentPoolEntries(): number {
  return entries.size;
}

type PermissionChoice =
  | { readonly outcome: "selected"; readonly optionId: string }
  | { readonly outcome: "cancelled" };

function pickPermission(
  options: readonly { readonly optionId: string; readonly kind: string }[],
  allow: boolean,
): PermissionChoice {
  const wanted = allow
    ? ["allow_once", "allow_always"]
    : ["reject_once", "reject_always"];
  const match = options.find((option) => wanted.includes(option.kind));
  if (match === undefined) return { outcome: "cancelled" };
  return { outcome: "selected", optionId: match.optionId };
}

export function permissionChoice(
  title: string,
  options: readonly { readonly optionId: string; readonly kind: string }[],
  engine: ChatEngine = CHAT_ENGINES.claude,
  mode: PermissionMode = "full",
): PermissionChoice {
  const allow = engine.classifyTool(title) || (engine.allowOwnTools && mode === "full");
  return pickPermission(options, allow);
}

export function listAgentModels(
  input: AgentCommand,
): Promise<readonly string[]> {
  return enqueue(input.accountId, async () => {
    const entry = await getEntry(input);
    entry.busy += 1;
    try {
      const live = await openLive(entry, input, null, settingsOf(input.cwd, null), "model list");
      try {
        return modelNames(live.raw);
      } finally {
        await closeLive(live, "model list");
      }
    } finally {
      entry.busy -= 1;
      await finish(entry);
    }
  });
}

export function readAgentSignIn(input: AgentCommand): Promise<boolean> {
  const ms = statusTimeoutMs ?? STATUS_TIMEOUT_MS;
  const expired = new AbortController();
  const timer = setTimeout(() => {
    expired.abort();
  }, ms);
  const timedOut = (): AgentError =>
    new AgentError(statusTimeoutText(ms), null, "timeout");
  const isExpired = (): boolean => expired.signal.aborted;
  const progress = { began: false };
  const work = enqueue(input.accountId, async () => {
    if (isExpired()) throw timedOut();
    progress.began = true;
    try {
      return await askSignIn(input, expired.signal);
    } catch (error) {
      if (isExpired()) throw timedOut();
      throw error;
    }
  });
  const queued = new Promise<never>((_resolve, reject) => {
    expired.signal.addEventListener(
      "abort",
      () => {
        if (!progress.began) reject(timedOut());
      },
      { once: true },
    );
  });
  work.catch(() => undefined);
  queued.catch(() => undefined);
  return Promise.race([work, queued]).finally(() => {
    clearTimeout(timer);
  });
}

async function askSignIn(
  input: AgentCommand,
  expired: AbortSignal,
): Promise<boolean> {
  if (input.engine.signIn === "session") {
    try {
      return await sessionOpens(input, expired);
    } catch (error) {
      if (isAgentAuthError(error)) return false;
      throw error;
    }
  }
  const entry = await getEntry(input, expired);
  const stop = (): void => {
    void stopEntry(entry, "status check timed out");
  };
  expired.addEventListener("abort", stop, { once: true });
  entry.busy += 1;
  try {
    return readClaudeSignIn(await entry.peer.request(CLAUDE_ENGINE.signInMethod, {})).signedIn;
  } finally {
    entry.busy -= 1;
    expired.removeEventListener("abort", stop);
    await finish(entry);
  }
}

async function sessionOpens(input: AgentCommand, expired: AbortSignal): Promise<boolean> {
  const entry = await getEntry(input, expired);
  const stop = (): void => {
    void stopEntry(entry, "status check timed out");
  };
  expired.addEventListener("abort", stop, { once: true });
  entry.busy += 1;
  try {
    const live = await openLive(entry, input, null, settingsOf(input.cwd, null), "sign-in check");
    await closeLive(live, "sign-in check");
    return true;
  } finally {
    entry.busy -= 1;
    expired.removeEventListener("abort", stop);
    await finish(entry);
  }
}

export function runAgentSession(input: AgentSession): Promise<AgentTurn> {
  const conversation = input.conversation;
  const gate = conversation === undefined ? input.accountId : conversationKey(conversation);
  return enqueue(gate, () => runTurn(input));
}

async function runTurn(input: AgentSession): Promise<AgentTurn> {
  if (input.signal?.aborted === true)
    throw new AgentError("cancelled", null, "cancelled");
  const entry = await getEntry(input);
  const release =
    input.turnId === undefined || input.conversation === undefined || !entry.engine.ownShell
      ? () => undefined
      : bindSessionToken(entry.sessionToken, {
          turnId: input.turnId,
          botId: input.conversation.bot,
          conversationId: input.conversation.id,
        });
  entry.busy += 1;
  try {
    let retried = false;
    for (;;) {
      try {
        return await runTurnAttempt(entry, input);
      } catch (error) {
        if (!retried && !isAborted(input.signal) && error instanceof McpStartError) {
          retried = true;
          log("info", `${entry.engine.name} mcp retry`, {
            ...(input.conversation === undefined ? {} : { conversation: input.conversation.id, bot: input.conversation.bot }),
            account: entry.accountId,
            reason: error.message,
          });
          continue;
        }
        throw error;
      }
    }
  } finally {
    release();
    entry.busy -= 1;
    await finish(entry);
  }
}

async function runTurnAttempt(entry: Entry, input: AgentSession): Promise<AgentTurn> {
  let live: Live | undefined;
  let clean = false;
  let agentFailed = false;
  try {
    const picked = await pickLive(entry, input);
    live = picked.live;
    const current = live;
    beginTurn(current, input);
    const abandoned = new Promise<never>((_resolve, reject) => {
      current.abandon = reject;
    });
    abandoned.catch(() => undefined);
    const unlisten = watchAbort(current, input.signal);
    const hitLimit = (): boolean => current.limited;
    try {
      let prompt = promptBlocks(withSystemNote(input.request, picked.systemNote), entry.imagesInPrompt, picked.from, entry.engine.promptMaxBytes);
      let totalUsage: Usage | null = null;
      let continues = 0;
      let limitWrapUp = false;
      for (;;) {
        if (isAborted(input.signal))
          throw new AgentError("cancelled", null, "cancelled");
        let result: unknown;
        try {
          result = await Promise.race([
            entry.peer.request("session/prompt", {
              sessionId: current.sessionId,
              prompt,
            }),
            abandoned,
          ]);
        } catch (error) {
          if (
            entry.engine.continueOnStepLimit &&
            !hitLimit() &&
            !isAborted(input.signal) &&
            isStepLimitRpcError(error)
          ) {
            totalUsage = mergeUsage(totalUsage, current.usage);
            if (continues < STEP_LIMIT_CONTINUES && canContinue(entry, current)) {
              await settleRunningTools(current, abandoned);
              continues += 1;
              prepareContinuation(entry, current, input, continues);
              prompt = [{ type: "text", text: STEP_LIMIT_CONTINUE_PROMPT }];
              continue;
            }
            throw stepLimitExceededError(entry.engine);
          }
          throw error;
        }
        const replied = usageOf(entry.engine, field(result, "usage") ?? field(result, "_meta", "usage"));
        if (replied !== null) current.usage = replied;
        const stopReason = text(field(result, "stopReason")) ?? "end_turn";
        if ((stopReason === "cancelled" || stopReason === "canceled") && current.refusal !== null) {
          throw new AgentError(current.refusal, -32602, null);
        }
        if (isStepLimitStop(stopReason) && !isAborted(input.signal)) {
          totalUsage = mergeUsage(totalUsage, current.usage);
          if (entry.engine.continueOnStepLimit && continues < STEP_LIMIT_CONTINUES && canContinue(entry, current)) {
            await settleRunningTools(current, abandoned);
            continues += 1;
            prepareContinuation(entry, current, input, continues);
            prompt = [{ type: "text", text: STEP_LIMIT_CONTINUE_PROMPT }];
            continue;
          }
          throw stepLimitExceededError(entry.engine);
        }
        if (
          hitLimit() &&
          (stopReason === "cancelled" || stopReason === "canceled") &&
          !isAborted(input.signal) &&
          entry.engine.continueOnStepLimit
        ) {
          clearAbortTimers(current);
          totalUsage = mergeUsage(totalUsage, current.usage);
          if (!limitWrapUp && canContinue(entry, current)) {
            await settleRunningTools(current, abandoned);
            limitWrapUp = true;
            current.callsAfterLimit = 0;
            prepareContinuation(entry, current, input, continues + 1);
            prompt = [{ type: "text", text: STEP_LIMIT_NOTE }];
            continue;
          }
          throw stepLimitExceededError(entry.engine);
        }
        current.replied = true;
        const rule = entry.engine.afterReply;
        if (rule !== null && stopReason !== "cancelled" && stopReason !== "canceled") {
          await Promise.race([afterReply(current, rule), abandoned]);
        }
        const usage = mergeUsage(totalUsage, current.usage);
        const reply = current.pendingText;
        current.pendingText = "";
        current.sent = input.request.messages.map(messagePrint);
        current.settings = picked.settings;
        current.systemText = input.request.system ?? "";
        if (entry.engine.name === "antigravity" && isQuotaNotice(reply)) throw new AgentError(reply.trim(), null, null);
        clean = !hitLimit() && !isAborted(input.signal) && stopReason !== "cancelled" && stopReason !== "canceled";
        return { stopReason, text: reply, usage, limited: hitLimit() };
      }
    } catch (error) {
      if (hitLimit()) {
        if (entry.engine.continueOnStepLimit) throw stepLimitExceededError(entry.engine);
        throw new AgentError(STEP_LIMIT_FAILURE, null, null);
      }
      if (error instanceof McpStartError) {
        await closeLive(current, "mcp failed to start");
        throw error;
      }
      if (error instanceof RpcError) {
        agentFailed = true;
        reportRateLimit(current, field(error.data, "rateLimit"));
      }
      throw toAgentError(error);
    } finally {
      unlisten();
      endTurn(current);
    }
  } finally {
    if (live !== undefined) await afterTurn(live, clean, agentFailed, input);
  }
}

function isStepLimitRpcError(error: unknown): boolean {
  if (!(error instanceof RpcError)) return false;
  if (isStepLimitText(error.message)) return true;
  const dataMessage = text(field(error.data, "message")) ?? "";
  if (dataMessage.length > 0 && isStepLimitText(dataMessage)) return true;
  const dataReason = text(field(error.data, "reason")) ?? "";
  return dataReason.length > 0 && isStepLimitText(dataReason);
}

function canContinue(entry: Entry, live: Live): boolean {
  return alive(entry) && !entry.stopped && live.closing === undefined && bySession.get(live.sessionId) === live;
}

async function settleRunningTools(live: Live, abandoned: Promise<never>): Promise<void> {
  if (live.toolsRunning <= 0) return;
  await Promise.race([afterReply(live, { usage: false, background: false, quiet: false }), abandoned]);
}

function prepareContinuation(entry: Entry, live: Live, input: AgentSession, attempt: number): void {
  stopWriting(live);
  live.usage = null;
  live.replied = false;
  live.usageClosed = false;
  live.openCalls.clear();
  live.callMeta.clear();
  input.onActivity();
  log("info", `${entry.engine.name} step limit continue`, {
    ...(live.conversation === null ? {} : { conversation: live.conversation.id, bot: live.conversation.bot }),
    account: entry.accountId,
    session: live.sessionId,
    attempt,
  });
}

function mergeUsage(total: Usage | null, next: Usage | null): Usage | null {
  if (next === null) return total;
  if (total === null) return next;
  return {
    input: total.input + next.input,
    output: total.output + next.output,
    cacheRead: sumOptional(total.cacheRead, next.cacheRead),
    cacheWrite: sumOptional(total.cacheWrite, next.cacheWrite),
  };
}

function sumOptional(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return left + right;
}

function beginTurn(live: Live, input: AgentSession): void {
  clearLiveIdle(live);
  live.busy = true;
  live.lastUsed = nextUse();
  live.runTool = input.runTool;
  live.permissionMode = input.permissionMode ?? "full";
  live.approveOwnTool = input.approveOwnTool;
  live.refusal = null;
  live.mcpStartFailure = null;
  live.onActivity = input.onActivity;
  live.onText = input.onText ?? (() => undefined);
  live.onTextTaken = input.onTextTaken ?? (() => undefined);
  live.onUsage = input.onUsage;
  live.limited = false;
  live.callsAfterLimit = 0;
  live.pendingText = "";
  live.usage = null;
  live.replied = false;
  live.usageClosed = false;
  live.openCalls.clear();
  live.callMeta.clear();
}

function endTurn(live: Live): void {
  clearAbortTimers(live);
  stopWriting(live);
  live.callMeta.clear();
  live.runTool = undefined;
  live.approveOwnTool = undefined;
  live.refusal = null;
  live.onActivity = () => undefined;
  live.onText = () => undefined;
  live.onTextTaken = () => undefined;
  live.onUsage = undefined;
  live.abandon = () => undefined;
  live.settle = undefined;
}

function afterReply(live: Live, rule: AfterReply): Promise<void> {
  return new Promise((resolve, reject) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const end = (error?: Error): void => {
      clearTimeout(quiet);
      live.settle = undefined;
      if (error === undefined) resolve();
      else reject(error);
    };
    const check = (fromTimer: boolean): void => {
      if (live.entry.stopped) {
        end(new AgentError("the agent stopped", null, null));
        return;
      }
      if (held(live, rule)) {
        clearTimeout(quiet);
        quiet = undefined;
        return;
      }
      if (!rule.quiet || fromTimer) {
        end();
        return;
      }
      if (quiet !== undefined) return;
      quiet = setTimeout(() => {
        quiet = undefined;
        check(true);
      }, QUIET_MS);
    };
    live.settle = () => {
      check(false);
    };
    check(false);
  });
}

function held(live: Live, rule: AfterReply): boolean {
  if (live.toolsRunning > 0) return true;
  if (rule.background && live.openCalls.size > 0) return true;
  return rule.usage && !live.usageClosed;
}

async function afterTurn(live: Live, clean: boolean, agentFailed: boolean, input: AgentSession): Promise<void> {
  live.busy = false;
  live.lastUsed = nextUse();
  if (live.conversation !== null) live.lastTurnAt = now();
  if (live.conversation === null) {
    await closeLive(live, "one-off turn");
    return;
  }
  if (live.retire !== null) {
    await closeLive(live, live.retire);
    return;
  }
  if (!clean && !(endedByBot(input.signal) && live.closing === undefined)) {
    const broken = brokenAfterFailure(live, agentFailed, input.signal);
    if (broken !== null) {
      await closeLive(live, broken);
      return;
    }
    live.failed = true;
    log("info", `${live.entry.engine.name} process keep`, {
      conversation: live.conversation.id,
      bot: live.conversation.bot,
      session: live.sessionId,
      reason: "turn failed",
    });
  } else {
    live.failed = false;
  }
  armLiveIdle(live, input.liveIdleMs ?? live.cacheTtlMs);
}

function brokenAfterFailure(live: Live, agentFailed: boolean, signal: AbortSignal | undefined): string | null {
  if (signal?.aborted === true) return "turn stopped";
  if (!canContinue(live.entry, live)) return "turn failed, agent stopped";
  if (!agentFailed) return "turn failed";
  if (live.failed) return "turn failed twice";
  return null;
}

async function pickLive(
  entry: Entry,
  input: AgentSession,
): Promise<{ readonly live: Live; readonly from: number; readonly settings: Settings; readonly systemNote: string | null }> {
  const conversation = input.conversation ?? null;
  const settings = settingsOf(input.cwd, input.request);
  if (conversation === null) {
    await makeRoom(input.maxLive ?? MAX_LIVE);
    return { live: await openLive(entry, input, null, settings, "one-off turn"), from: 0, settings, systemNote: null };
  }
  const key = conversationKey(conversation);
  const existing = byConversation.get(key);
  let reason = stoppedFor.get(key) ?? "first turn";
  let detail: RestartDetail | undefined;
  if (existing !== undefined) {
    const changed = whyRestart(existing, entry, settings, input.request.system ?? "", input.request.messages);
    if (changed.from !== null) {
      log("info", `${entry.engine.name} process reuse`, {
        conversation: conversation.id,
        bot: conversation.bot,
        session: existing.sessionId,
        savedMs: existing.startMs,
        ageMs: now() - existing.startedAt,
      });
      return { live: existing, from: changed.from, settings, systemNote: changed.note };
    }
    reason = changed.reason;
    detail = changed.detail;
    await closeLive(existing, reason);
  }
  let from = 0;
  let systemNote: string | null = null;
  let resume: ResumeTarget | undefined;
  const closed = existing === undefined ? closedSessions.get(key) : undefined;
  if (existing === undefined && closed !== undefined) {
    closedSessions.delete(key);
    const check = resumeFromClosed(closed, entry, settings, input.request.system ?? "", input.request.messages);
    if (check.from !== null) {
      from = check.from;
      systemNote = check.note;
      resume = { sessionId: closed.sessionId, sent: closed.sent, after: closed.reason };
    } else {
      if (check.reason !== null) reason = check.reason;
      detail = check.detail;
    }
  }
  await makeRoom(input.maxLive ?? MAX_LIVE);
  const live = await openLive(entry, input, conversation, settings, reason, detail, resume);
  stoppedFor.delete(key);
  byConversation.set(key, live);
  if (!live.resumed) return { live, from: 0, settings, systemNote: null };
  return { live, from, settings, systemNote };
}

function resumeFromClosed(
  closed: ClosedSession,
  entry: Entry,
  settings: Settings,
  system: string,
  messages: readonly ModelContent[],
):
  | { readonly from: number; readonly note: string | null }
  | { readonly from: null; readonly reason: string | null; readonly detail?: RestartDetail } {
  if (closed.accountId !== entry.accountId) return { from: null, reason: "account changed" };
  if (closed.engineName !== entry.engine.name) return { from: null, reason: "agent restarted" };
  for (const name of Object.keys(settings) as (keyof Settings)[]) {
    if (name === "system") continue;
    if (name === "model") {
      if (!sameModelId(closed.settings.model, settings.model)) return { from: null, reason: "model changed" };
      continue;
    }
    if (closed.settings[name] !== settings[name]) return { from: null, reason: `${settingName(name)} changed` };
  }
  if (now() - closed.lastTurnAt > closed.cacheTtlMs) return { from: null, reason: null };
  const from = deltaFrom(closed.sent, messages);
  if (from === null) return { from: null, reason: "history changed", detail: firstDifference(closed.sent, messages) };
  if (closed.settings.system !== settings.system) {
    const note = changedSystemNote(closed.systemText, system);
    if (note === null) return { from: null, reason: "system prompt changed" };
    return { from, note };
  }
  return { from, note: null };
}

function whyRestart(
  live: Live,
  entry: Entry,
  settings: Settings,
  system: string,
  messages: readonly ModelContent[],
): { readonly from: number; readonly note: string | null } | { readonly from: null; readonly reason: string; readonly detail?: RestartDetail } {
  if (live.entry.accountId !== entry.accountId) return { from: null, reason: "account changed" };
  if (live.entry !== entry) return { from: null, reason: "agent restarted" };
  if (live.closing !== undefined || !bySession.has(live.sessionId)) return { from: null, reason: "process stopped" };
  for (const name of Object.keys(settings) as (keyof Settings)[]) {
    if (name === "system") continue;
    if (name === "model") {
      if (!sameModelId(live.settings.model, settings.model)) return { from: null, reason: "model changed" };
      continue;
    }
    if (live.settings[name] !== settings[name]) return { from: null, reason: `${settingName(name)} changed` };
  }
  const from = deltaFrom(live.sent, messages);
  if (from === null) return { from: null, reason: "history changed", detail: firstDifference(live.sent, messages) };
  if (live.settings.system !== settings.system) {
    const note = changedSystemNote(live.systemText, system);
    if (note === null) return { from: null, reason: "system prompt changed" };
    return { from, note };
  }
  return { from, note: null };
}

function withSystemNote(request: ModelRequest, systemNote: string | null): ModelRequest {
  if (systemNote === null) return request;
  const note = request.note === undefined || request.note.length === 0 ? systemNote : `${systemNote}\n\n${request.note}`;
  return { ...request, note };
}

function settingName(name: keyof Settings): string {
  if (name === "system") return "system prompt";
  if (name === "tools") return "tool list";
  if (name === "mcp") return "mcp config";
  if (name === "cwd") return "folder";
  return name;
}

function settingsOf(cwd: string, request: ModelRequest | null): Settings {
  return {
    system: digest(request?.system ?? ""),
    tools: digest(JSON.stringify((request?.tools ?? []).map((tool) => [tool.name, tool.description, tool.parameters]))),
    mcp: digest(JSON.stringify([mcpStdioScriptPath(), CLAUDE_SESSION_OPTIONS, MODEL_TOOLS.map((tool) => tool.name)])),
    model: request?.model ?? "",
    effort: request?.effort ?? "",
    cwd,
  };
}

function conversationKey(conversation: AgentConversation): string {
  return `conversation\0${conversation.id}\0${conversation.bot}`;
}

async function makeRoom(cap: number, adding = 1): Promise<void> {
  const limit = Math.max(1, cap);
  while (lives.size + parked.size + adding > limit) {
    let oldestLive: Live | undefined;
    for (const live of lives) {
      if (live.busy || live.closing !== undefined) continue;
      if (oldestLive === undefined || live.lastUsed < oldestLive.lastUsed) oldestLive = live;
    }
    let oldestParked: ParkedAgentSlot | undefined;
    for (const slot of parked) {
      if (slot.busy() || slot.closing !== undefined) continue;
      if (oldestParked === undefined || slot.lastUsed < oldestParked.lastUsed) oldestParked = slot;
    }
    if (oldestLive === undefined && oldestParked === undefined) return;
    const liveIsOlder = oldestLive !== undefined && (oldestParked === undefined || oldestLive.lastUsed < oldestParked.lastUsed);
    if (liveIsOlder && oldestLive !== undefined) await closeLive(oldestLive, "process cap");
    else if (oldestParked !== undefined) await closeParkedSlot(oldestParked, "process cap");
  }
}

async function getEntry(
  input: AgentCommand,
  starting?: AbortSignal,
): Promise<Entry> {
  return enqueue(`start\0${input.accountId}`, async () => {
    const key = processKey(input);
    await retireOthers(input.accountId, commandKey(input), key);
    const current = entries.get(key);
    if (current !== undefined && alive(current) && !current.stopped) {
      clearIdle(current);
      current.idleMs = input.idleMs;
      current.retired = false;
      return current;
    }
    if (current !== undefined) await stopEntry(current, "agent exited");
    return startEntry(input, starting);
  });
}

async function retireOthers(accountId: string, configKey: string, keep: string): Promise<void> {
  const stale: Promise<void>[] = [];
  for (const [key, entry] of entries) {
    if (key === keep || entry.accountId !== accountId) continue;
    if (entry.configKey === configKey) continue;
    if (entry.busy > 0) entry.retired = true;
    else stale.push(stopEntry(entry, "agent command changed"));
  }
  await Promise.all(stale);
}

async function scratchDirectory(base: string | undefined): Promise<string> {
  if (base === undefined) return mkdtemp(join(tmpdir(), "agent-"));
  await mkdir(base, { recursive: true, mode: 0o700 });
  return mkdtemp(join(base, "agent-"));
}

async function startEntry(
  input: AgentCommand,
  starting?: AbortSignal,
): Promise<Entry> {
  const { accountId, command, engine, idleMs } = input;
  const bin = command[0];
  if (bin === undefined)
    throw new AgentError("empty agent command", null, null);
  const sessionToken = issueSessionToken();
  const env = childEnv(input.env);
  if (input.scratchDir !== undefined) env["TMPDIR"] = input.scratchDir;
  if (engine.ownShell) env[TURN_TOKEN_ENV] = sessionToken;
  const launch = await agentLaunch(engine, bin, env);
  const dir = await scratchDirectory(input.scratchDir);
  const child = spawn(launch.path, nodeArgs(launch.path, command.slice(1)), {
    env: launch.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  const stderr = { tail: "" };
  const signInAsked: { reject: (error: Error) => void } = { reject: () => undefined };
  const asksSignIn = new Promise<never>((_resolve, reject) => {
    signInAsked.reject = reject;
  });
  asksSignIn.catch(() => undefined);
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.tail = `${stderr.tail}${chunk.toString("utf8")}`.slice(-STDERR_TAIL);
    if (engine.signInHost !== null && stderr.tail.includes(engine.signInHost)) {
      signInAsked.reject(new AgentError(`${engine.label} is not signed in: it asks for a browser sign-in`, AUTH_REQUIRED, null));
    }
  });
  const stdin = child.stdin;
  const stdout = child.stdout;
  const peer = new Peer(stdout, stdin, {
    notify: (method, params) => {
      onNotify(method, params);
    },
    request: (method, params) => answerPermission(engine, method, params),
  });
  const entry: Entry = {
    accountId,
    engine,
    processKey: processKey(input),
    configKey: commandKey(input),
    sessionToken,
    child,
    peer,
    dir,
    stderr,
    imagesInPrompt: false,
    loadSession: false,
    idleMs,
    idle: undefined,
    generation: 1,
    stopped: false,
    retired: false,
    stopping: undefined,
    lives: new Set(),
    busy: 0,
  };
  child.on("error", (error) => {
    peer.fail(error);
  });
  const exited: { code: number | null; signal: string | null } = { code: null, signal: null };
  const gone = new Promise<void>((resolve) => {
    child.once("exit", () => {
      resolve();
    });
    child.once("error", () => {
      resolve();
    });
  });
  child.on("exit", (code, signal) => {
    exited.code = code;
    exited.signal = signal;
    void settled(child.stderr, STDERR_SETTLE_MS).then(() => {
      peer.fail(new Error(exitText(code, signal, stderr.tail)));
      if (!entry.stopped) void stopEntry(entry, "agent exited");
    });
  });
  const abandon = (): void => {
    void stopEntry(entry, "start abandoned");
  };
  starting?.addEventListener("abort", abandon, { once: true });
  try {
    if (starting?.aborted === true)
      throw new AgentError("the agent start was abandoned", null, null);
    const initialized = await Promise.race([
      peer.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "classify", version: "0.0.0" },
      }),
      asksSignIn,
    ]);
    if (field(initialized, "protocolVersion") !== 1) {
      throw new AgentError("the agent protocol is not version 1", null, null);
    }
    if (input.authMethod !== undefined) await Promise.race([authenticate(engine, peer, input.authMethod), asksSignIn]);
    entry.imagesInPrompt =
      field(initialized, "agentCapabilities", "promptCapabilities", "image") === true;
    entry.loadSession = field(initialized, "agentCapabilities", "loadSession") === true;
    if (entry.stopped)
      throw new AgentError("the agent start was abandoned", null, null);
    entries.set(entry.processKey, entry);
    return entry;
  } catch (error) {
    await stopEntry(entry, "start failed");
    await gone;
    await settled(child.stderr, STDERR_SETTLE_MS);
    const crashed = exited.code !== null && !(error instanceof AgentError) && !(error instanceof RpcError);
    const failed = crashed ? new AgentError(exitText(exited.code, exited.signal, stderr.tail), null, null) : toAgentError(error);
    if (!(starting?.aborted ?? false)) log("error", `${engine.name} process start failed`, { account: accountId, reason: failed.message });
    throw failed;
  } finally {
    starting?.removeEventListener("abort", abandon);
  }
}

async function authenticate(engine: ChatEngine, peer: Peer, methodId: string): Promise<void> {
  try {
    await peer.request("authenticate", { methodId });
  } catch (error) {
    const detail = error instanceof Error && error.message.length > 0 ? error.message : "authenticate failed";
    throw new AgentError(`${engine.label} is not signed in: ${detail}`, AUTH_REQUIRED, null);
  }
}

async function openLive(
  entry: Entry,
  input: AgentCommand & { readonly request?: ModelRequest },
  conversation: AgentConversation | null,
  settings: Settings,
  reason: string,
  detail?: RestartDetail,
  resume?: ResumeTarget,
): Promise<Live> {
  clearIdle(entry);
  const holder: { live: Live | undefined } = { live: undefined };
  socketCount += 1;
  const socket = join(entry.dir, `mcp-${String(socketCount)}.sock`);
  const open = new Set<Socket>();
  const server = createServer((connection) => {
    open.add(connection);
    connection.on("error", () => {
      connection.destroy();
    });
    const mcp = new Peer(connection, connection, {
      request: (method, params) => mcpRequest(holder.live, method, params),
    });
    connection.on("close", () => {
      open.delete(connection);
      mcp.fail(new Error("the mcp socket closed"));
    });
  });
  connections.set(server, open);
  await listen(server, socket);
  const began = Date.now();
  let opened: { readonly sessionId: string; readonly raw: unknown } | undefined;
  let resumed = false;
  try {
    await chmod(socket, SOCKET_MODE);
    const fields = entry.engine.sessionFields(input.request?.cacheTtl, conversation !== null);
    const mcpServers = [mcpStdioServer(socket)];
    if (resume !== undefined) {
      if (entry.loadSession) {
        try {
          const raw = await entry.peer.request("session/load", {
            sessionId: resume.sessionId,
            cwd: input.cwd,
            mcpServers,
            ...fields,
          });
          opened = { sessionId: text(field(raw, "sessionId")) ?? resume.sessionId, raw };
          resumed = true;
        } catch (error) {
          logResumeFailed(entry, conversation, resume.sessionId, "load failed", error);
        }
      } else {
        logResumeFailed(entry, conversation, resume.sessionId, "adapter cannot load sessions");
      }
    }
    if (!resumed) {
      const raw = await entry.peer.request("session/new", {
        cwd: input.cwd,
        mcpServers,
        ...fields,
      });
      const sessionId = text(field(raw, "sessionId"));
      if (sessionId === undefined)
        throw new AgentError("session/new returned no session", null, null);
      opened = { sessionId, raw };
    }
    if (opened === undefined) throw new AgentError("session/new returned no session", null, null);
  } catch (error) {
    await closeServer(server);
    throw toAgentError(error);
  }
  const live: Live = {
    entry,
    conversation,
    key: conversation === null ? null : conversationKey(conversation),
    settings,
    systemText: input.request?.system ?? "",
    sessionId: opened.sessionId,
    raw: opened.raw,
    server,
    socket,
    mcpStartFailure: null,
    startedAt: now(),
    startMs: 0,
    lastUsed: nextUse(),
    lastTurnAt: 0,
    cacheTtlMs: CACHE_TTL_MS[input.request?.cacheTtl ?? "5m"],
    resumed,
    busy: false,
    retire: null,
    failed: false,
    sent: resumed && resume !== undefined ? resume.sent : [],
    idle: undefined,
    closing: undefined,
    pendingText: "",
    usage: null,
    replied: false,
    usageClosed: false,
    openCalls: new Set(),
    callMeta: new Map(),
    toolsRunning: 0,
    settle: undefined,
    runTool: undefined,
    permissionMode: "full",
    approveOwnTool: undefined,
    refusal: null,
    onActivity: () => undefined,
    onText: () => undefined,
    onTextTaken: () => undefined,
    onUsage: undefined,
    writing: new Set(),
    writingSince: 0,
    writingBeat: undefined,
    abortTimers: [],
    abandon: () => undefined,
    limited: false,
    callsAfterLimit: 0,
  };
  holder.live = live;
  lives.add(live);
  entry.lives.add(live);
  bySession.set(live.sessionId, live);
  try {
    await selectModel(live, input.request?.model ?? "", input.request?.effort ?? "");
  } catch (error) {
    await closeLive(live, "model select failed");
    throw toAgentError(error);
  }
  live.startMs = Date.now() - began;
  if (conversation !== null) {
    log("info", `${entry.engine.name} process start`, {
      conversation: conversation.id,
      bot: conversation.bot,
      account: entry.accountId,
      session: live.sessionId,
      reason: resumed && resume !== undefined ? `resume after ${resume.after}` : reason,
      ...(detail === undefined ? {} : { changedAt: detail.changedAt, of: detail.of, role: detail.role }),
      startMs: live.startMs,
      live: lives.size,
    });
  }
  return live;
}

function logResumeFailed(
  entry: Entry,
  conversation: AgentConversation | null,
  session: string,
  reason: string,
  error?: unknown,
): void {
  if (conversation === null) return;
  log("info", `${entry.engine.name} resume failed`, {
    conversation: conversation.id,
    bot: conversation.bot,
    account: entry.accountId,
    session,
    reason,
    ...(error instanceof RpcError ? { code: error.code } : {}),
  });
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (run: () => void): void => {
      if (settled) return;
      settled = true;
      run();
    };
    server.once("error", (error) => {
      done(() => {
        reject(error);
      });
    });
    server.listen(path, () => {
      done(() => {
        resolve();
      });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    for (const connection of connections.get(server) ?? []) connection.destroy();
  });
}

async function selectModel(live: Live, model: string, effort: string): Promise<void> {
  if (model.length === 0) return;
  const options = list(field(live.raw, "configOptions"));
  const option = options.find((item) => text(field(item, "category")) === "model");
  if (!(await setConfigOption(live, text(field(option, "id")), model))) return;
  if (effort.length === 0 || live.entry.engine.acp === null) return;
  const thinking = options.find((item) => text(field(item, "category")) === "thought_level");
  const levels = list(field(thinking, "options")).flatMap((choice) => text(field(choice, "value")) ?? []);
  const level = acpEffortLevel(levels, effort);
  if (level === null || level === text(field(thinking, "currentValue"))) return;
  await setConfigOption(live, text(field(thinking, "id")), level);
}

async function setConfigOption(live: Live, configId: string | undefined, value: string): Promise<boolean> {
  if (configId === undefined) return false;
  try {
    await live.entry.peer.request("session/set_config_option", { sessionId: live.sessionId, configId, value });
    return true;
  } catch (error) {
    if (error instanceof RpcError && error.code === -32601) return false;
    throw error;
  }
}

function closeLive(live: Live, reason: string): Promise<void> {
  if (live.closing !== undefined) return live.closing;
  dropLive(live, reason);
  const entry = live.entry;
  live.closing = (async () => {
    if (alive(entry) && !entry.stopped) {
      await withTimeout(
        entry.peer.request("session/close", { sessionId: live.sessionId }).catch(() => undefined),
        KILL_AFTER_MS,
      );
    }
    await closeServer(live.server);
  })();
  return live.closing;
}

function dropLive(live: Live, reason: string): void {
  clearLiveIdle(live);
  lives.delete(live);
  live.entry.lives.delete(live);
  if (bySession.get(live.sessionId) === live) bySession.delete(live.sessionId);
  if (live.key !== null && byConversation.get(live.key) === live) {
    byConversation.delete(live.key);
    stoppedFor.set(live.key, `restart after ${reason}`);
    if (live.conversation !== null && RESUMABLE_CLOSES.has(reason) && live.lastTurnAt > 0) {
      closedSessions.set(live.key, {
        sessionId: live.sessionId,
        conversation: live.conversation,
        accountId: live.entry.accountId,
        engineName: live.entry.engine.name,
        settings: live.settings,
        systemText: live.systemText,
        sent: live.sent,
        cacheTtlMs: live.cacheTtlMs,
        lastTurnAt: live.lastTurnAt,
        reason,
      });
    } else {
      closedSessions.delete(live.key);
    }
  }
  if (live.conversation === null) return;
  log("info", `${live.entry.engine.name} process stop`, {
    conversation: live.conversation.id,
    bot: live.conversation.bot,
    session: live.sessionId,
    reason,
    ageMs: now() - live.startedAt,
    live: lives.size,
  });
}

function withTimeout(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function armLiveIdle(live: Live, ms: number): void {
  clearLiveIdle(live);
  live.idle = scheduleTimer(() => {
    live.idle = undefined;
    if (!live.busy) void closeLive(live, "idle");
  }, ms);
}

function clearLiveIdle(live: Live): void {
  if (live.idle === undefined) return;
  live.idle.clear();
  live.idle = undefined;
}

function onNotify(method: string, params: unknown): void {
  if (method !== "session/update") return;
  const sessionId = text(field(params, "sessionId"));
  if (sessionId === undefined) return;
  const live = bySession.get(sessionId);
  if (live === undefined || !live.busy || live.mcpStartFailure !== null) return;
  const update = field(params, "update");
  const kind = text(field(update, "sessionUpdate"));
  if (!elapsedToolHeartbeat(kind, update)) live.onActivity();
  noteUpdate(live, kind, update);
  live.settle?.();
}

function elapsedToolHeartbeat(kind: string | undefined, update: unknown): boolean {
  return kind === "tool_call_update" && typeof field(update, "_meta", "claudeCode", "toolResponse", "elapsedTimeSeconds") === "number";
}

function noteUpdate(live: Live, kind: string | undefined, update: unknown): void {
  if (live.replied && (kind === "agent_message_chunk" || kind === "tool_call" || kind === "tool_call_update")) live.usageClosed = false;
  const mcpFailure = mcpStartFailure(kind, update);
  if (mcpFailure !== null) {
    failMcpServerStart(live, mcpFailure);
    return;
  }
  if (kind === "agent_message_chunk") {
    const content = field(update, "content");
    const piece = text(field(content, "type")) === "text" ? (text(field(content, "text")) ?? "") : "";
    if (piece.length > 0) {
      live.pendingText += piece;
      live.onText(piece);
    }
    return;
  }
  if (kind === "usage_update") {
    live.usageClosed = true;
    const usage = usageOf(live.entry.engine, field(update, "usage") ?? update);
    if (usage !== null) live.usage = usage;
    const info = field(update, "_meta", CLAUDE_RATE_LIMIT_META);
    reportRateLimit(live, info);
    stopAtLimit(live, info);
    return;
  }
  if (kind === "tool_call" || kind === "tool_call_update")
    noteToolCall(live, kind, update);
}

function mcpStartFailure(kind: string | undefined, update: unknown): string | null {
  const name = CLAUDE_ENGINE.mcpServerName;
  const prefix = `MCP server "${name}" failed to start`;
  if (kind === "notice") {
    const title = text(field(update, "title")) ?? "";
    if (!title.startsWith(prefix)) return null;
    const description = text(field(update, "description"))?.trim() ?? "";
    return description.length > 0 ? description : "the MCP server did not start";
  }
  if (kind !== "agent_message_chunk") return null;
  const meta = field(update, "_meta", "claudeCode");
  if (text(field(meta, "kind")) === "mcpServerStatus") {
    if (text(field(meta, "server")) !== name || text(field(meta, "status")) !== "failed") return null;
    const piece = text(field(update, "content", "text")) ?? "";
    return noticeReason(piece, prefix) ?? "the MCP server did not start";
  }
  return noticeReason(text(field(update, "content", "text")) ?? "", prefix);
}

function noticeReason(value: string, prefix: string): string | null {
  const plain = value
    .split(/\r?\n/)
    .map((line) => line.replace(/^>\s?/, "").replace(/\*\*/g, "").trim())
    .filter((line) => line.length > 0)
    .join(" ")
    .trim();
  if (!plain.startsWith(prefix)) return null;
  const rest = plain.slice(prefix.length).replace(/^\s*:\s*/, "").trim();
  return rest.length > 0 ? rest : null;
}

function failMcpServerStart(live: Live, reason: string): void {
  if (live.mcpStartFailure !== null) return;
  live.mcpStartFailure = reason;
  live.pendingText = "";
  log("error", "mcp server failed to start", {
    ...(live.conversation === null ? {} : { conversation: live.conversation.id, bot: live.conversation.bot }),
    account: live.entry.accountId,
    engine: live.entry.engine.name,
    server: CLAUDE_ENGINE.mcpServerName,
    reason,
    stderr: live.entry.stderr.tail.trim(),
  });
  live.abandon(new McpStartError(reason, live.entry.engine.name));
}

function noteToolCall(live: Live, kind: string, update: unknown): void {
  const id = text(field(update, "toolCallId"));
  if (id === undefined) return;
  if (kind === "tool_call") rememberToolCall(live, update);
  const status = text(field(update, "status"));
  if (status === "completed" || status === "failed") {
    live.openCalls.delete(id);
    live.writing.delete(id);
    if (live.writing.size === 0) stopWriting(live);
    return;
  }
  if (kind === "tool_call_update") {
    live.writing.delete(id);
    if (live.writing.size === 0) stopWriting(live);
    return;
  }
  if (kind !== "tool_call") return;
  live.openCalls.add(id);
  startWriting(live, id);
}

function rememberToolCall(live: Live, update: unknown): void {
  const title = text(field(update, "title")) ?? "";
  if (title.length === 0 || !live.entry.engine.classifyTool(title)) return;
  const acpKind = text(field(update, "kind"));
  const rawInput = field(update, "rawInput") ?? field(update, "args");
  const meta = deriveStepMeta({ tool: title, ...(acpKind === undefined ? {} : { acpKind }), rawInput });
  if (acpKind === undefined && meta.purpose === undefined) return;
  live.callMeta.set(stepToolName(title).toLowerCase(), {
    ...(acpKind === undefined ? {} : { acpKind }),
    ...(meta.purpose === undefined ? {} : { purpose: meta.purpose }),
  });
}

function startWriting(live: Live, id: string): void {
  live.writing.add(id);
  if (live.writingBeat !== undefined) return;
  live.writingSince = Date.now();
  const beat = setInterval(() => {
    if (Date.now() - live.writingSince > WRITING_MAX_MS) {
      stopWriting(live);
      return;
    }
    live.onActivity();
  }, writingBeatMs ?? WRITING_BEAT_MS);
  beat.unref();
  live.writingBeat = beat;
}

function stopWriting(live: Live): void {
  live.writing.clear();
  if (live.writingBeat === undefined) return;
  clearInterval(live.writingBeat);
  live.writingBeat = undefined;
}

function stopAtLimit(live: Live, info: unknown): void {
  const type = text(field(info, "rateLimitType"));
  if (type === "seven_day_opus" || type === "seven_day_sonnet") return;
  const limit = claudeLimitFromRateLimit(info, new Date());
  if (limit === null) return;
  live.abandon(new AgentError(claudeLimitMessage(limit), null, null, { errorKind: "rate_limit", rateLimit: info }));
  cancelSession(live);
}

function reportRateLimit(live: Live, info: unknown): void {
  if (info === undefined || live.onUsage === undefined) return;
  const windows = claudeUsageFromRateLimit(info, new Date());
  if (windows.length > 0) live.onUsage(windows);
}

function modeName(mode: PermissionMode): string {
  if (mode === "read-only") return "Read-only";
  if (mode === "guarded") return "Guarded";
  if (mode === "workspace") return "Workspace";
  return "Full access";
}

function ownToolRefusal(mode: PermissionMode, title: string, approval: boolean): string {
  const tool = title.length === 0 ? "its own tool" : `its own tool "${title}"`;
  if (approval) return `Antigravity asked to use ${tool}, but the request was not approved.`;
  if (mode === "guarded") {
    return `Antigravity asked to use ${tool}, but this bot is in Guarded mode. Switch the bot to Full access to allow it.`;
  }
  return `Antigravity asked to use ${tool}, but this bot is in ${modeName(mode)} mode. Only Full access lets Antigravity use its own tools.`;
}

function permissionAnswer(
  engine: ChatEngine,
  title: string,
  options: readonly { readonly optionId: string; readonly kind: string }[],
  choice: PermissionChoice,
):
  | { readonly outcome: { readonly outcome: "selected"; readonly optionId: string } }
  | { readonly outcome: { readonly outcome: "cancelled" } } {
  if (choice.outcome === "cancelled") {
    agentLog("error", "permission_cancelled", { engine: engine.name, title, options: JSON.stringify(options) });
    return { outcome: { outcome: "cancelled" } };
  }
  return { outcome: { outcome: "selected", optionId: choice.optionId } };
}

function answerPermission(engine: ChatEngine, method: string, params: unknown): Promise<unknown> {
  if (method !== "session/request_permission") {
    return Promise.reject(new RpcError(-32601, `no handler for ${method}`));
  }
  const title = text(field(params, "toolCall", "title")) ?? "";
  const options = list(field(params, "options")).flatMap((option) => {
    const optionId = text(field(option, "optionId"));
    const kind = text(field(option, "kind"));
    if (optionId === undefined || kind === undefined) return [];
    return [{ optionId, kind }];
  });
  const sessionId = text(field(params, "sessionId"));
  const live = sessionId === undefined ? undefined : bySession.get(sessionId);
  const mode = live?.permissionMode ?? "full";
  const own = engine.allowOwnTools && !engine.classifyTool(title);
  if (own && mode !== "full") {
    const approve = live?.approveOwnTool;
    if (mode === "guarded" && live !== undefined && approve !== undefined) {
      const request: OwnToolRequest = {
        toolCallId: text(field(params, "toolCall", "toolCallId")) ?? "",
        title,
        kind: text(field(params, "toolCall", "kind")) ?? "",
        arguments: field(params, "toolCall", "rawInput") ?? field(params, "toolCall", "args"),
      };
      return approve(request).then(
        (allowed) => {
          if (!allowed) {
            live.refusal = ownToolRefusal(mode, title, true);
            return permissionAnswer(engine, title, options, pickPermission(options, false));
          }
          const choice = pickPermission(options, true);
          if (choice.outcome === "cancelled") live.refusal = ownToolRefusal(mode, title, true);
          return permissionAnswer(engine, title, options, choice);
        },
        () => {
          live.refusal = ownToolRefusal(mode, title, true);
          return permissionAnswer(engine, title, options, pickPermission(options, false));
        },
      );
    }
    if (live !== undefined) live.refusal = ownToolRefusal(mode, title, false);
    return Promise.resolve(permissionAnswer(engine, title, options, pickPermission(options, false)));
  }
  return Promise.resolve(permissionAnswer(engine, title, options, permissionChoice(title, options, engine, mode)));
}

function mcpRequest(
  live: Live | undefined,
  method: string,
  params: unknown,
): Promise<unknown> {
  if (method === "initialize") {
    const version = text(field(params, "protocolVersion")) ?? "2025-06-18";
    return Promise.resolve({
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: { name: "classify", version: "0.0.0" },
    });
  }
  if (method === "tools/list") {
    return Promise.resolve({
      tools: MODEL_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.parameters,
      })),
    });
  }
  if (method === "ping") return Promise.resolve({});
  if (method === "tools/call") {
    if (live === undefined) return Promise.reject(new RpcError(-32603, "the agent is not ready"));
    return runningTool(live, () => callTool(live, params));
  }
  return Promise.reject(new RpcError(-32601, `no handler for ${method}`));
}

async function runningTool(live: Live, work: () => Promise<unknown>): Promise<unknown> {
  live.toolsRunning += 1;
  try {
    return await work();
  } finally {
    live.toolsRunning -= 1;
    live.settle?.();
  }
}

async function callTool(live: Live, params: unknown): Promise<unknown> {
  const name = text(field(params, "name")) ?? "";
  const narration = live.pendingText;
  live.pendingText = "";
  if (narration.length > 0) live.onTextTaken();
  if (live.limited) {
    live.callsAfterLimit += 1;
    if (live.callsAfterLimit <= CALLS_AFTER_LIMIT) return toolContent(STEP_LIMIT_NOTE, true);
    cancelSession(live);
    scheduleKill(live);
    return toolContent(STEP_LIMIT_NOTE, true);
  }
  stopWriting(live);
  live.onActivity();
  const run = live.runTool;
  if (run === undefined) return toolContent("tools are not available", true);
  const remembered = live.callMeta.get(name.toLowerCase());
  live.callMeta.delete(name.toLowerCase());
  try {
    const result = await run({
      name,
      arguments: field(params, "arguments") ?? {},
      callId: text(field(params, "callId")) ?? "",
      narration,
      ...(remembered?.acpKind === undefined ? {} : { acpKind: remembered.acpKind }),
      ...(remembered?.purpose === undefined ? {} : { purpose: remembered.purpose }),
    });
    if (result.isError && result.text === STEP_LIMIT_NOTE) live.limited = true;
    return toolContent(result.text, result.isError, result.content);
  } catch (error) {
    const message =
      error instanceof Error && error.message.length > 0
        ? error.message
        : "the tool failed";
    return toolContent(message, true);
  }
}

function toolContent(
  body: string,
  isError: boolean,
  extra: readonly ContentBlock[] = [],
): {
  readonly content: readonly ContentBlock[];
  readonly isError: boolean;
} {
  return { content: [{ type: "text", text: body }, ...extra], isError };
}

function watchAbort(live: Live, signal: AbortSignal | undefined): () => void {
  if (signal === undefined) return () => undefined;
  const onAbort = (): void => {
    cancelSession(live);
    scheduleKill(live);
  };
  if (signal.aborted) {
    onAbort();
    return () => undefined;
  }
  signal.addEventListener("abort", onAbort);
  return () => {
    signal.removeEventListener("abort", onAbort);
  };
}

function scheduleKill(live: Live): void {
  if (live.abortTimers.length > 0) return;
  const entry = live.entry;
  const generation = entry.generation;
  const close = setTimeout(() => {
    void closeLive(live, "turn stopped");
  }, CANCEL_GRACE_MS);
  const kill = setTimeout(() => {
    const others = [...entry.lives].some((other) => other !== live && other.busy);
    if (!others && entry.generation === generation && alive(entry))
      void stopEntry(entry, "turn did not stop");
    live.abandon(new AgentError("cancelled", null, "cancelled"));
  }, CANCEL_GRACE_MS + KILL_AFTER_MS);
  live.abortTimers.push(close, kill);
}

function cancelSession(live: Live): void {
  live.entry.peer.notify("session/cancel", { sessionId: live.sessionId });
}

async function finish(entry: Entry): Promise<void> {
  if (entry.stopped || !alive(entry)) {
    await stopEntry(entry, "agent exited");
    return;
  }
  if (entry.busy > 0) return;
  if (entry.retired) await stopEntry(entry, "agent command changed");
  else armIdle(entry);
}

function armIdle(entry: Entry): void {
  clearIdle(entry);
  const generation = entry.generation;
  entry.idle = scheduleTimer(() => {
    if (entry.generation !== generation || entry.stopped || entry.busy > 0) return;
    void stopEntry(entry, "idle");
  }, entry.idleMs);
}

function clearIdle(entry: Entry): void {
  if (entry.idle === undefined) return;
  entry.idle.clear();
  entry.idle = undefined;
}

function clearAbortTimers(live: Live): void {
  for (const timer of live.abortTimers) clearTimeout(timer);
  live.abortTimers = [];
}

async function stopEntry(entry: Entry, reason: string): Promise<void> {
  if (entry.stopping !== undefined) return entry.stopping;
  entry.stopped = true;
  entry.generation += 1;
  clearIdle(entry);
  if (entries.get(entry.processKey) === entry) entries.delete(entry.processKey);
  const owned = [...entry.lives];
  for (const live of owned) {
    clearAbortTimers(live);
    live.settle?.();
    if (live.closing !== undefined) continue;
    dropLive(live, reason);
    live.closing = closeServer(live.server);
  }
  entry.stopping = killAndRemove(entry, owned);
  await entry.stopping;
}

async function killAndRemove(entry: Entry, owned: readonly Live[]): Promise<void> {
  await killChild(entry.child);
  entry.peer.fail(new Error("the agent stopped"));
  await Promise.all(owned.map((live) => live.closing ?? Promise.resolve()));
  await rm(entry.dir, { recursive: true, force: true });
}

function killChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null)
        signalGroup(child, "SIGKILL");
    }, KILL_AFTER_MS);
    child.once("exit", () => {
      clearTimeout(kill);
      signalGroup(child, "SIGKILL");
      resolve();
    });
    signalGroup(child, "SIGTERM");
  });
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  try {
    if (pid !== undefined) {
      process.kill(-pid, signal);
      return;
    }
  } catch {
    if (child.exitCode !== null || child.signalCode !== null) return;
  }
  child.kill(signal);
}

function alive(entry: Entry): boolean {
  return entry.child.exitCode === null && entry.child.signalCode === null;
}

async function agentLaunch(
  engine: ChatEngine,
  bin: string,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly path: string; readonly env: NodeJS.ProcessEnv }> {
  const binary = engine.binary !== null && engine.binary.bin === bin ? engine.binary : { label: bin, bin };
  const adapter = await resolveEngine(binary, env);
  if (!adapter.found)
    throw new AgentError(
      notInstalledText(binary, adapter.checked),
      null,
      null,
    );
  const cli = engine.beside === null ? null : await resolveEngine(engine.beside, env);
  const withCli = cli?.found === true ? withBinDir(env, cli.path) : env;
  return { path: adapter.path, env: withBinDir(withCli, adapter.path) };
}

function commandKey(input: AgentCommand): string {
  return `${input.accountId}\0${input.engine.name}\0${input.authMethod ?? ""}\0${input.command.join("\0")}\0${JSON.stringify(input.env)}`;
}

function processKey(input: AgentCommand): string {
  const base = commandKey(input);
  if (!input.engine.ownShell) return base;
  const conversation = input.conversation;
  return conversation === undefined ? `${base}\0one-off` : `${base}\0${conversationKey(conversation)}`;
}

function childEnv(extra: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === TURN_TOKEN_ENV) continue;
    if (typeof value === "string") env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}

function modelNames(raw: unknown): string[] {
  const names: string[] = [];
  for (const option of list(field(raw, "configOptions"))) {
    if (text(field(option, "category")) !== "model") continue;
    for (const choice of list(field(option, "options"))) {
      const value = text(field(choice, "value"));
      if (value !== undefined && value.length > 0 && value.length <= 200)
        names.push(value);
    }
  }
  return names;
}

function usageOf(engine: ChatEngine, value: unknown): Usage | null {
  const cacheRead = tokens(field(value, "cachedReadTokens"));
  const cacheWrite = tokens(field(value, "cachedWriteTokens"));
  if (engine.acp !== null) {
    const counted = acpPromptUsage(value, engine.omitsCachedReads);
    return counted === null ? null : { input: counted.input, output: counted.output, cacheRead, cacheWrite };
  }
  const input = field(value, "inputTokens") ?? field(value, "input");
  const output = field(value, "outputTokens") ?? field(value, "output");
  if (typeof input !== "number" || typeof output !== "number") return null;
  return { input: input + (cacheRead ?? 0) + (cacheWrite ?? 0), output, cacheRead, cacheWrite };
}

function tokens(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function settled(stream: Readable, ms: number): Promise<void> {
  if (stream.readableEnded || stream.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    stream.once("end", done);
    stream.once("close", done);
  });
}

function exitText(code: number | null, signal: string | null, stderr: string): string {
  const how = code !== null ? ` with code ${String(code)}` : signal !== null ? ` on ${signal}` : "";
  const line = lastOutputLine(stderr);
  return line === undefined ? `the agent exited${how}` : `the agent exited${how}: ${line}`;
}

function toAgentError(error: unknown): Error {
  if (error instanceof AgentError) return error;
  if (error instanceof RpcError)
    return new AgentError(error.message, error.code, null, error.data);
  if (error instanceof Error) return error;
  return new AgentError("the agent request failed", null, null);
}
