import type { DatabaseSync } from "node:sqlite";
import type {
  EvalGuideId,
  EvalJobCondition,
  EvalJobGroupScore,
  EvalJobResult,
  EvalJobUsage,
} from "@chaeyn/classify-protocol";
import { providerAccountFor } from "../accounts/accounts.js";
import {
  isHttpAccount,
  providerFor,
  type Failure,
  type FetchLike,
  type HttpAccount,
  type ModelRequest,
  type Provider,
  type ProviderAccount,
  type ToolCall,
} from "../providers/index.js";
import type { Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { MODEL_TOOLS } from "../tools/catalog.js";
import {
  initialMessages,
  matchedGuide,
  matchesExpected,
  parseArguments,
  prepareEvalData,
  systemFor,
  toolResultText,
  type EvalData,
  type EvalToolCall,
} from "./bot-turn.js";
import { normalizeEvalAccount } from "./account.js";
import {
  BOT_TURN_DESTINATION,
  BOT_TURN_GROUPS,
  BOT_TURN_TRIALS,
  EvalSetupFailure,
  casesFor,
  fixturesDigest,
  isTrustedGuide,
  revisionFor,
  verifyTrustedFixtures,
  type EvalCase,
  type EvalCondition,
} from "./fixtures.js";
import {
  consumeGlobalStep,
  consumeTrialStep,
  failEvalJob,
  finishEvalJob,
  finishTrial,
  markTrialStarted,
  noteAuthQuotaFailure,
  readJobRow,
  readTrialRows,
  reserveProbe,
  stopEvalJob,
  verifyJobBinding,
} from "./jobs.js";
import type { EvalJobRow, EvalTrialRow } from "./jobs.js";

const REQUEST_TIMEOUT_MS = 60_000;
const TRUSTED_URL = new URL(BOT_TURN_DESTINATION);

interface LoadedProvider {
  readonly provider: Provider;
  readonly account: ProviderAccount;
}

interface MutableUsage {
  input: number;
  output: number;
  cacheRead: number | null;
  cacheWrite: number | null;
  costUsd: number | null;
}

function emptyUsage(): MutableUsage {
  return { input: 0, output: 0, cacheRead: null, cacheWrite: null, costUsd: null };
}

function tokenCount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function addUsage(target: MutableUsage, source: EvalJobUsage): void {
  target.input += source.input;
  target.output += source.output;
  if (source.cacheRead !== null) target.cacheRead = (target.cacheRead ?? 0) + source.cacheRead;
  if (source.cacheWrite !== null) target.cacheWrite = (target.cacheWrite ?? 0) + source.cacheWrite;
  if (source.costUsd !== null) target.costUsd = (target.costUsd ?? 0) + source.costUsd;
}

function addEventUsage(
  target: MutableUsage,
  input: number,
  output: number,
  cacheRead: number | null,
  cacheWrite: number | null,
  costUsd: number | undefined,
): void {
  target.input += tokenCount(input);
  target.output += tokenCount(output);
  if (cacheRead !== null) target.cacheRead = (target.cacheRead ?? 0) + tokenCount(cacheRead);
  if (cacheWrite !== null) target.cacheWrite = (target.cacheWrite ?? 0) + tokenCount(cacheWrite);
  if (costUsd !== undefined && Number.isFinite(costUsd) && costUsd >= 0) target.costUsd = (target.costUsd ?? 0) + costUsd;
}

function snapshotUsage(usage: MutableUsage): EvalJobUsage {
  return { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, costUsd: usage.costUsd };
}

function nowIso(services: Services): string {
  return services.now().toISOString();
}

function note(services: Services, level: "info" | "error", fields: Readonly<Record<string, string>>): void {
  try {
    services.log?.(level, "eval-job", fields);
  } catch {
    return;
  }
}

function aborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

function classifyStreamError(
  provider: Provider,
  error: { readonly type: string; readonly message: string; readonly code?: string },
): Failure {
  const classified = provider.classify({ error: { type: error.type, message: error.message, ...(error.code === undefined ? {} : { code: error.code }) } });
  if (error.type === "authentication_error" || error.type === "authentication" || error.code === "invalid_api_key") return "auth";
  if (
    error.type === "insufficient_quota" ||
    error.type === "billing_error" ||
    error.code === "insufficient_quota" ||
    error.code === "credit_balance_exhausted" ||
    (error.code?.endsWith("spend_limit_exceeded") ?? false)
  ) {
    return "quota";
  }
  return classified.failure;
}

function rawRequestUrl(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function trustedRequestUrl(input: Parameters<FetchLike>[0]): URL {
  const url = new URL(rawRequestUrl(input));
  const basePath = TRUSTED_URL.pathname.replace(/\/+$/u, "");
  if (url.protocol !== TRUSTED_URL.protocol || url.origin !== TRUSTED_URL.origin) throw new Error("untrusted destination");
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") throw new Error("untrusted destination");
  if (url.pathname !== `${basePath}/chat/completions` && url.pathname !== `${basePath}/models`) {
    throw new Error("untrusted destination");
  }
  return url;
}

interface GateState {
  consumed: number;
  budget: boolean;
  destination: boolean;
}

interface Gate {
  readonly fetch: FetchLike;
  readonly state: GateState;
}

type GateContext =
  | { readonly kind: "probe" }
  | { readonly kind: "trial"; readonly condition: EvalCondition; readonly caseId: string; readonly trial: number };

function createGate(services: Services, jobId: string, signal: AbortSignal, context: GateContext): Gate {
  const state: GateState = { consumed: 0, budget: false, destination: false };
  const fetchImpl: FetchLike = async (input, init) => {
    if (aborted(signal)) throw abortError();
    let url: URL;
    try {
      url = trustedRequestUrl(input);
    } catch {
      state.destination = true;
      throw new Error("untrusted destination");
    }
    const allowed =
      context.kind === "probe"
        ? consumeGlobalStep(services.db, jobId)
        : consumeTrialStep(services.db, jobId, context.condition, context.caseId, context.trial);
    if (!allowed) {
      state.budget = true;
      throw new Error("budget exhausted");
    }
    state.consumed += 1;
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const combined = AbortSignal.any([signal, timeout]);
    const next: RequestInit = { ...(init ?? {}), redirect: "error", signal: combined };
    return services.fetch(url.href, next);
  };
  return { fetch: fetchImpl, state };
}

interface AttemptOutcome {
  readonly text: string;
  readonly calls: readonly EvalToolCall[];
  readonly usage: EvalJobUsage;
  readonly failure: Failure | null;
  readonly stop: "budget" | "destination" | null;
  readonly aborted: boolean;
}

async function attemptStream(
  loaded: LoadedProvider,
  request: ModelRequest,
  gate: Gate,
  signal: AbortSignal,
): Promise<AttemptOutcome> {
  const usage = emptyUsage();
  const calls: EvalToolCall[] = [];
  let text = "";
  let doneError: { readonly type: string; readonly message: string; readonly code?: string } | null = null;
  try {
    for await (const event of loaded.provider.stream(request, loaded.account, { fetch: gate.fetch })) {
      if (aborted(signal)) return { text, calls, usage: snapshotUsage(usage), failure: null, stop: null, aborted: true };
      if (event.type === "text") {
        text += event.text;
      } else if (event.type === "tool_call") {
        calls.push({
          id: event.call.id.length > 0 ? event.call.id : `call_${String(calls.length)}`,
          name: event.call.name,
          arguments: parseArguments(event.call.arguments),
        });
      } else if (event.type === "usage") {
        addEventUsage(usage, event.input, event.output, event.cacheRead, event.cacheWrite, event.costUsd);
      } else if (event.type === "done" && event.error !== undefined) {
        doneError = {
          type: event.error.type,
          message: event.error.message,
          ...(event.error.code === undefined ? {} : { code: event.error.code }),
        };
      }
    }
  } catch (error) {
    if (aborted(signal)) return { text, calls, usage: snapshotUsage(usage), failure: null, stop: null, aborted: true };
    if (gate.state.budget) return { text, calls, usage: snapshotUsage(usage), failure: null, stop: "budget", aborted: false };
    if (gate.state.destination) return { text, calls, usage: snapshotUsage(usage), failure: null, stop: "destination", aborted: false };
    const classified = loaded.provider.classify(error);
    return { text, calls, usage: snapshotUsage(usage), failure: classified.failure, stop: null, aborted: false };
  }
  if (aborted(signal)) return { text, calls, usage: snapshotUsage(usage), failure: null, stop: null, aborted: true };
  if (gate.state.budget) return { text, calls, usage: snapshotUsage(usage), failure: null, stop: "budget", aborted: false };
  if (gate.state.destination) return { text, calls, usage: snapshotUsage(usage), failure: null, stop: "destination", aborted: false };
  if (doneError !== null) {
    return { text, calls: [], usage: snapshotUsage(usage), failure: classifyStreamError(loaded.provider, doneError), stop: null, aborted: false };
  }
  return { text, calls, usage: snapshotUsage(usage), failure: null, stop: null, aborted: false };
}

async function resolveAccount(
  services: Services,
  job: EvalJobRow,
): Promise<{ readonly ok: true; readonly loaded: LoadedProvider } | { readonly ok: false; readonly reason: string }> {
  let loaded: LoadedProvider;
  try {
    loaded = await providerAccountFor(services.db, services.secrets, job.accountId, { fetch: services.fetch });
  } catch {
    return { ok: false, reason: "account-unavailable" };
  }
  const account = loaded.account;
  if (!isHttpAccount(account) || account.id !== job.accountId) {
    return { ok: false, reason: "account-mismatch" };
  }
  const normalized = normalizeEvalAccount(account.provider, account.baseUrl);
  if (normalized === null) {
    return { ok: false, reason: "account-mismatch" };
  }
  const evaluationAccount: HttpAccount = {
    ...normalized,
    id: account.id,
    apiKey: account.apiKey,
  };
  return { ok: true, loaded: { provider: providerFor(normalized.wire), account: evaluationAccount } };
}

async function runProbe(
  services: Services,
  job: EvalJobRow,
  loaded: LoadedProvider,
  signal: AbortSignal,
): Promise<"ok" | "aborted" | "budget" | "destination" | "stopped"> {
  if (!reserveProbe(services.db, job.id)) {
    const row = readJobRow(services.db, job.id);
    return row !== null && row.state === "running" ? "budget" : "stopped";
  }
  const gate = createGate(services, job.id, signal, { kind: "probe" });
  try {
    await loaded.provider.models(loaded.account, { fetch: gate.fetch });
  } catch (error) {
    if (aborted(signal)) return "aborted";
    if (gate.state.budget) return "budget";
    if (gate.state.destination) return "destination";
    const classified = loaded.provider.classify(error);
    if (classified.failure === "auth" || classified.failure === "quota") {
      const stopped = noteAuthQuotaFailure(services.db, job.id, classified.failure, nowIso(services));
      return stopped ? "stopped" : "ok";
    }
    return "ok";
  }
  if (aborted(signal)) return "aborted";
  if (gate.state.budget) return "budget";
  if (gate.state.destination) return "destination";
  return "ok";
}

interface TrialOutcome {
  readonly correct: boolean;
  readonly usage: EvalJobUsage;
  readonly guides: readonly EvalGuideId[];
  readonly failure: string | null;
  readonly stop: "budget" | "destination" | "stopped" | null;
  readonly aborted: boolean;
}

function callAsToolCall(call: EvalToolCall): ToolCall {
  return { id: call.id, name: call.name, arguments: JSON.stringify(call.arguments) };
}

function abortedTrial(usage: MutableUsage): TrialOutcome {
  return { correct: false, usage: snapshotUsage(usage), guides: [], failure: null, stop: null, aborted: true };
}

async function runTrial(
  services: Services,
  job: EvalJobRow,
  loaded: LoadedProvider,
  data: EvalData,
  item: EvalCase,
  condition: EvalCondition,
  trial: number,
  signal: AbortSignal,
): Promise<TrialOutcome> {
  const messages = initialMessages(item);
  const system = systemFor(data, item, condition);
  const usage = emptyUsage();
  let steps = 0;
  let lastFailure: string | null = null;
  while (steps < job.maxStepsPerTrial) {
    if (aborted(signal)) return abortedTrial(usage);
    const gate = createGate(services, job.id, signal, { kind: "trial", condition, caseId: item.id, trial });
    const request: ModelRequest = { model: job.model, system, messages, tools: MODEL_TOOLS, maxTokens: 4096, signal };
    const attempt = await attemptStream(loaded, request, gate, signal);
    addUsage(usage, attempt.usage);
    if (attempt.aborted || aborted(signal)) return abortedTrial(usage);
    if (attempt.stop === "budget") {
      return { correct: false, usage: snapshotUsage(usage), guides: [], failure: "budget", stop: "budget", aborted: false };
    }
    if (attempt.stop === "destination") {
      return { correct: false, usage: snapshotUsage(usage), guides: [], failure: "destination", stop: "destination", aborted: false };
    }
    const consumed = gate.state.consumed;
    steps += consumed;
    if (attempt.failure !== null) {
      lastFailure = attempt.failure;
      if (attempt.failure === "auth" || attempt.failure === "quota") {
        const stopped = noteAuthQuotaFailure(services.db, job.id, attempt.failure, nowIso(services));
        return {
          correct: false,
          usage: snapshotUsage(usage),
          guides: [],
          failure: attempt.failure,
          stop: stopped ? "stopped" : null,
          aborted: false,
        };
      }
      if (attempt.failure === "rate_limit" || attempt.failure === "overload" || attempt.failure === "network") {
        if (steps >= job.maxStepsPerTrial || consumed === 0) {
          return { correct: false, usage: snapshotUsage(usage), guides: [], failure: attempt.failure, stop: null, aborted: false };
        }
        continue;
      }
      return { correct: false, usage: snapshotUsage(usage), guides: [], failure: attempt.failure, stop: null, aborted: false };
    }
    if (item.expect.kind === "reply") {
      return {
        correct: attempt.calls.length === 0,
        usage: snapshotUsage(usage),
        guides: [],
        failure: null,
        stop: null,
        aborted: false,
      };
    }
    const matched = attempt.calls.find((call) => matchesExpected(item.expect, call));
    if (matched !== undefined) {
      const guide = matchedGuide(item.expect, matched);
      return {
        correct: true,
        usage: snapshotUsage(usage),
        guides: guide === null ? [] : [guide],
        failure: null,
        stop: null,
        aborted: false,
      };
    }
    if (attempt.calls.length === 0) {
      return { correct: false, usage: snapshotUsage(usage), guides: [], failure: null, stop: null, aborted: false };
    }
    messages.push({ role: "assistant", text: attempt.text, toolCalls: attempt.calls.map(callAsToolCall) });
    for (const call of attempt.calls) {
      messages.push({ role: "tool", callId: call.id, text: toolResultText(data, call, condition) });
    }
  }
  return { correct: false, usage: snapshotUsage(usage), guides: [], failure: lastFailure, stop: null, aborted: false };
}

function usageOfTrials(rows: readonly EvalTrialRow[]): EvalJobUsage {
  const usage = emptyUsage();
  for (const row of rows) {
    usage.input += row.inputTokens;
    usage.output += row.outputTokens;
    if (row.cacheRead !== null) usage.cacheRead = (usage.cacheRead ?? 0) + row.cacheRead;
    if (row.cacheWrite !== null) usage.cacheWrite = (usage.cacheWrite ?? 0) + row.cacheWrite;
    if (row.costUsd !== null) usage.costUsd = (usage.costUsd ?? 0) + row.costUsd;
  }
  return snapshotUsage(usage);
}

function buildResult(db: DatabaseSync, job: EvalJobRow): EvalJobResult | null {
  const trials = readTrialRows(db, job.id);
  const conditions: EvalJobCondition[] = [];
  const totalUsage = emptyUsage();
  for (const condition of ["baseline", "candidate"] as const) {
    const cases = casesFor(condition);
    const expected = cases.length * BOT_TURN_TRIALS;
    const rows = trials.filter((row) => row.condition === condition);
    if (rows.length !== expected) return null;
    const byCase = new Map<string, EvalTrialRow[]>();
    for (const row of rows) {
      const current = byCase.get(row.caseId);
      if (current === undefined) byCase.set(row.caseId, [row]);
      else current.push(row);
    }
    const caseScores: EvalJobCondition["caseScores"][number][] = [];
    for (const item of cases) {
      const caseRows = byCase.get(item.id) ?? [];
      if (caseRows.length !== BOT_TURN_TRIALS) return null;
      const guides = [...new Set(caseRows.flatMap((row) => row.guides))].filter(isTrustedGuide).sort();
      caseScores.push({
        id: item.id,
        group: item.group,
        correct: caseRows.filter((row) => row.correct).length,
        trials: caseRows.length,
        guides,
      });
    }
    const groups: EvalJobGroupScore[] = [];
    for (const group of BOT_TURN_GROUPS) {
      const groupCases = caseScores.filter((score) => score.group === group);
      if (groupCases.length === 0) continue;
      groups.push({
        group,
        cases: groupCases.length,
        correct: groupCases.reduce((sum, score) => sum + score.correct, 0),
        trials: groupCases.reduce((sum, score) => sum + score.trials, 0),
      });
    }
    const usage = usageOfTrials(rows);
    addUsage(totalUsage, usage);
    const guideIdentifiers = [...new Set(caseScores.flatMap((score) => score.guides))].sort();
    conditions.push({
      condition,
      revision: revisionFor(condition),
      fixturesSha256: fixturesDigest(condition),
      cases: cases.length,
      correct: caseScores.reduce((sum, score) => sum + score.correct, 0),
      trials: expected,
      groups,
      caseScores,
      guideIdentifiers,
      usage,
    });
  }
  const guideIdentifiers = [...new Set(conditions.flatMap((condition) => condition.guideIdentifiers))].sort();
  return {
    provider: job.provider,
    model: job.model,
    purpose: job.purpose,
    conditions,
    guideIdentifiers,
    usage: snapshotUsage(totalUsage),
  };
}

export function launchEvalRun(services: Services, jobId: string): void {
  const controller = new AbortController();
  let runs = activeRuns.get(services.db);
  if (runs === undefined) {
    runs = new Set();
    activeRuns.set(services.db, runs);
  }
  const set = runs;
  set.add(controller);
  void runEvalJob(services, jobId, controller.signal)
    .catch(() => {
      if (controller.signal.aborted) return;
      try {
        failEvalJob(services.db, jobId, "internal", nowIso(services));
      } catch {
        return;
      }
      note(services, "error", { job: jobId, event: "failed", reason: "internal" });
    })
    .finally(() => {
      set.delete(controller);
    });
}

const activeRuns = new WeakMap<DatabaseSync, Set<AbortController>>();

export function stopEvalRuns(db: DatabaseSync): void {
  const runs = activeRuns.get(db);
  if (runs === undefined) return;
  for (const controller of runs) controller.abort();
}

async function runEvalJob(services: Services, jobId: string, signal: AbortSignal): Promise<void> {
  let data: EvalData | null = null;
  try {
    verifyTrustedFixtures();
    const job = readJobRow(services.db, jobId);
    if (job === null || job.state !== "running" || aborted(signal)) return;
    verifyJobBinding(services.db, job);
    data = await prepareEvalData();
    if (aborted(signal)) return;
    const account = await resolveAccount(services, job);
    if (!account.ok) {
      failEvalJob(services.db, jobId, account.reason, nowIso(services));
      note(services, "error", { job: jobId, event: "failed", reason: account.reason });
      return;
    }
    const probe = await runProbe(services, job, account.loaded, signal);
    if (probe === "aborted" || probe === "stopped") return;
    if (probe === "budget") {
      stopEvalJob(services.db, jobId, "budget", nowIso(services));
      note(services, "info", { job: jobId, event: "stopped", reason: "budget" });
      return;
    }
    if (probe === "destination") {
      failEvalJob(services.db, jobId, "destination", nowIso(services));
      note(services, "error", { job: jobId, event: "failed", reason: "destination" });
      return;
    }
    for (const condition of ["baseline", "candidate"] as const) {
      for (const item of casesFor(condition)) {
        for (let trial = 0; trial < BOT_TURN_TRIALS; trial += 1) {
          if (aborted(signal)) return;
          if (!markTrialStarted(services.db, jobId, condition, item.id, trial, nowIso(services))) {
            const current = readJobRow(services.db, jobId);
            if (current !== null && current.state === "running") stopEvalJob(services.db, jobId, "budget", nowIso(services));
            return;
          }
          const outcome = await runTrial(services, job, account.loaded, data, item, condition, trial, signal);
          if (outcome.aborted || aborted(signal)) return;
          finishTrial(services.db, {
            jobId,
            condition,
            caseId: item.id,
            trial,
            finishedAt: nowIso(services),
            correct: outcome.correct,
            inputTokens: outcome.usage.input,
            outputTokens: outcome.usage.output,
            cacheRead: outcome.usage.cacheRead,
            cacheWrite: outcome.usage.cacheWrite,
            costUsd: outcome.usage.costUsd,
            guides: outcome.guides,
            failure: outcome.failure,
          });
          if (outcome.stop === "budget") {
            stopEvalJob(services.db, jobId, "budget", nowIso(services));
            note(services, "info", { job: jobId, event: "stopped", reason: "budget" });
            return;
          }
          if (outcome.stop === "destination") {
            failEvalJob(services.db, jobId, "destination", nowIso(services));
            note(services, "error", { job: jobId, event: "failed", reason: "destination" });
            return;
          }
          if (outcome.stop === "stopped") {
            note(services, "info", { job: jobId, event: "stopped", reason: outcome.failure ?? "provider" });
            return;
          }
        }
      }
    }
    if (aborted(signal)) return;
    const result = buildResult(services.db, job);
    if (result === null) {
      failEvalJob(services.db, jobId, "internal", nowIso(services));
      note(services, "error", { job: jobId, event: "failed", reason: "internal" });
      return;
    }
    if (finishEvalJob(services.db, jobId, result, nowIso(services))) {
      note(services, "info", { job: jobId, event: "completed" });
    }
  } catch (error) {
    if (aborted(signal)) return;
    const reason = error instanceof EvalSetupFailure ? error.reason : error instanceof MethodError ? "binding-mismatch" : "internal";
    try {
      failEvalJob(services.db, jobId, reason, nowIso(services));
    } catch {
      return;
    }
    note(services, "error", { job: jobId, event: "failed", reason });
  } finally {
    data?.cleanup();
  }
}
