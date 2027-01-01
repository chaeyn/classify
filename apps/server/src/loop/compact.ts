import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { historyTokens, parse } from "@chaeyn/classify-protocol";
import { providerAccountFor } from "../accounts/accounts.js";
import { scratchName, scratchPath } from "../daemon/paths.js";
import { benchMark } from "../bench-marks.js";
import { listStoredMessages, type StoredMessage } from "../conversations/messages.js";
import { withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { agentLog } from "../providers/agent/pool.js";
import {
  Cancelled,
  type FetchLike,
  type ModelContent,
  type Provider,
  type ProviderAccount,
  type Stop,
} from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { redactStoredText } from "../tools/redact.js";
import { meteredStream } from "../usage/model-usage.js";
import { accountKind } from "./fallback.js";
import { toContents } from "./context.js";
import { sentResult } from "./sent-result.js";
import { estimateTokens } from "./tokens.js";

const WINDOW_FRACTION = 0.85;
const KEEP_FRACTION = 0.5;
const HISTORY_KEY = "history.tokens";
const HISTORY_TOKENS_DEFAULT = 160_000;
const CHATGPT_HISTORY_TOKENS = 48_000;
const SUMMARY_RESERVE_TOKENS = 256;
const CHUNK_TOKENS = 30_000;
const SUMMARY_FRACTION = 0.2;
const SUMMARY_MIN_TOKENS = 1024;
const SUMMARY_MAX_TOKENS = 4096;
const EMPTY_RETRY_MAX_TOKENS = 16_384;
const PARALLEL_CALLS = 3;
const FAILURE_BACKOFF_BASE_MS = 60_000;
const FAILURE_BACKOFF_MAX_MS = 15 * 60_000;
const FAILURE_BACKOFF_THRESHOLD = 2;
const TAIL_CHARS = 12_000;
const OMITTED_LINE = "Older text was omitted and remains searchable with history.";
const NEVER = new AbortController().signal;

export interface CompactTiming {
  readonly waitMs: number;
  readonly callMs: number;
  readonly backoffBaseMs?: number;
  readonly backoffMaxMs?: number;
}

const FOLD_TIMING: CompactTiming = { waitMs: 30_000, callMs: 120_000 };

export const SUMMARY_SECTIONS = [
  "Goals",
  "Constraints and preferences",
  "Decisions",
  "Done",
  "Open work",
  "Errors and fixes",
  "Names and ids",
] as const;

const SUMMARY_SYSTEM = [
  "Summarize this conversation so a different model can continue it.",
  "The input is conversation text, earlier summaries in the template below, or both, oldest first.",
  "Merge everything into one summary. Keep every fact that is still true; when two parts disagree, the newer one wins.",
  "Keep exact names, ids, paths, numbers, and dates. Leave out greetings.",
  "Write these sections in this order, each under its heading. Write None. under a section with nothing to say.",
  "",
  ...SUMMARY_SECTIONS.map((section) => `## ${section}`),
].join("\n");

type LoadedAccount = { readonly provider: Provider; readonly account: ProviderAccount };

type AccountLoader = (
  db: DatabaseSync,
  secrets: SecretStore,
  accountId: string,
) => Promise<LoadedAccount>;

export interface CompactRequest {
  readonly conversationId: string;
  readonly turnId: string;
  readonly botId: string;
  readonly dataDir?: string;
  readonly now: () => Date;
  readonly account: string;
  readonly model: string;
  readonly foreground?: { readonly account: string; readonly model: string };
  readonly db: DatabaseSync;
  readonly secrets: SecretStore;
  readonly fetch: FetchLike;
  readonly loadProvider?: AccountLoader;
  readonly signal: AbortSignal;
  readonly reason: "near-window" | "too-long";
  readonly extraTokens: number;
  readonly effort?: string | null;
  readonly onFolded?: (fold: readonly StoredMessage[]) => void;
  readonly onFolding?: (folding: boolean) => void;
  readonly timing?: CompactTiming;
}

export function readCompaction(
  db: DatabaseSync,
  conversationId: string,
): { text: string; throughSeq: number | null } {
  const row = db
    .prepare("SELECT context_summary, summarized_through_seq FROM conversations WHERE id = ?")
    .get(conversationId);
  if (row === undefined) return { text: "", throughSeq: null };
  return {
    text: textOrNull(row, "context_summary") ?? "",
    throughSeq: integerOrNull(row, "summarized_through_seq"),
  };
}

export interface CompactResult {
  readonly notice?: string;
  readonly folded: boolean;
  readonly rows: readonly StoredMessage[] | null;
}

interface CompactionPlan {
  readonly quick: boolean;
  readonly stored: { readonly text: string; readonly throughSeq: number | null };
  readonly live: readonly StoredMessage[];
  readonly fold: StoredMessage[];
  readonly deferred?: boolean;
}

function planCompaction(request: CompactRequest): CompactionPlan {
  const stored = readCompaction(request.db, request.conversationId);
  if (isQuick(request.db, request.conversationId)) return { quick: true, stored, live: [], fold: [] };
  benchMark("history.start");
  const live = listStoredMessages(request.db, request.conversationId, stored.throughSeq);
  benchMark("history.end");
  const limit = historyLimit(request);
  if (request.reason === "near-window" && countedTokens(stored.text, live) < limit) {
    return { quick: false, stored, live, fold: [] };
  }
  const window = request.reason === "near-window" ? failureOf(request.db, request.conversationId)?.window : undefined;
  const deferred = window !== undefined && window.account === (request.foreground ?? request).account &&
    window.limit === limit && window.through === stored.throughSeq;
  if (deferred) {
    const index = live.findIndex((row) => row.message.seq === window.covered);
    if (index >= 0 && !sameTurn(live[index], live[index + 1]) &&
        countedTokens(stored.text, live.slice(index + 1)) < limit) {
      const held = live.slice(0, index + 1);
      if (held.every((row) => row.message.turn !== request.turnId)) {
        return { quick: false, stored, live, fold: held, deferred };
      }
    }
  }
  const fold = rowsToFold(request.reason, live, request.turnId, limit, estimateTokens(stored.text));
  return { quick: false, stored, live, fold, deferred };
}

interface NearWindowCheck {
  readonly quick: boolean;
  readonly rows: readonly StoredMessage[];
  readonly compaction: { readonly text: string; readonly throughSeq: number | null };
  readonly folds: boolean;
}

export function checkNearWindow(request: CompactRequest): NearWindowCheck {
  const plan = planCompaction(request);
  return { quick: plan.quick, rows: plan.live, compaction: plan.stored, folds: plan.fold.length > 0 };
}

export async function compactTurn(request: CompactRequest): Promise<CompactResult> {
  const plan = planCompaction(request);
  if (plan.quick) return { folded: false, rows: null };
  const { stored, live, fold } = plan;
  if (fold.length === 0) return { folded: false, rows: live };
  if (isAborted(request.signal)) throw new Cancelled();
  const timing = request.timing ?? FOLD_TIMING;
  if (coolingDown(request)) return interimHistory(request, plan);
  const job = runningFold(request) ?? startFold(request, stored.text, fold, timing);
  request.onFolding?.(true);
  try {
    const finished = await waitForFold(job, request.signal);
    if (finished === true) return { folded: true, rows: null };
    if (request.reason === "near-window") {
      return interimHistory(request, plan, finished === false ? undefined : job.covered);
    }
    const summary = await summarizeTail(request, stored.text, fold, timing.callMs);
    if (isAborted(request.signal)) throw new Cancelled();
    if (summary === null) return { folded: false, rows: withoutFold(live, job.covered) };
    const covered = newestSeq(fold);
    if (writeSummary(request.db, request.conversationId, summary, covered, false) === "advanced") {
      request.onFolded?.(fold);
      resetFailures(request.db, request.conversationId);
    }
    const folded = (readCompaction(request.db, request.conversationId).throughSeq ?? 0) >= covered;
    return { folded, rows: folded ? null : withoutFold(live, job.covered) };
  } finally {
    request.onFolding?.(false);
  }
}

function interimHistory(request: CompactRequest, plan: CompactionPlan, timedOutAt?: number): CompactResult {
  const { live, fold, stored, deferred } = plan;
  if (timedOutAt === undefined && !deferred) return { folded: false, rows: live };
  const covered = timedOutAt ?? newestSeq(fold);
  const { db, conversationId, turnId } = request;
  const account = (request.foreground ?? request).account;
  if (accountKind(db, account) !== "chatgpt") return { folded: false, rows: withoutFold(live, covered) };
  const failure = failureOf(db, conversationId) ?? { count: 0, nextAt: 0 };
  failuresOf(db).set(conversationId, {
    ...failure,
    window: { account, covered, through: stored.throughSeq, limit: historyLimit(request) },
  });
  const rows = live.filter((row) => row.message.seq > covered || row.message.turn === turnId);
  return { folded: false, rows, notice: OMITTED_LINE };
}

function withoutFold(live: readonly StoredMessage[], covered: number): readonly StoredMessage[] {
  return live.filter((row) => row.message.seq > covered);
}

interface FoldJob {
  readonly deadline: number;
  readonly done: Promise<boolean>;
  readonly covered: number;
}

const foldJobs = new WeakMap<DatabaseSync, Map<string, FoldJob>>();

interface FoldFailure {
  readonly window?: { readonly account: string; readonly covered: number; readonly through: number | null; readonly limit: number };
  readonly count: number;
  readonly nextAt: number;
}

const foldFailures = new WeakMap<DatabaseSync, Map<string, FoldFailure>>();

function jobsOf(db: DatabaseSync): Map<string, FoldJob> {
  let jobs = foldJobs.get(db);
  if (jobs === undefined) {
    jobs = new Map();
    foldJobs.set(db, jobs);
  }
  return jobs;
}

function failuresOf(db: DatabaseSync): Map<string, FoldFailure> {
  let failures = foldFailures.get(db);
  if (failures === undefined) {
    failures = new Map();
    foldFailures.set(db, failures);
  }
  return failures;
}

function failureOf(db: DatabaseSync, conversationId: string): FoldFailure | undefined {
  return foldFailures.get(db)?.get(conversationId);
}

function recordFailure(db: DatabaseSync, conversationId: string, nowMs: number, timing: CompactTiming): void {
  const previous = failureOf(db, conversationId);
  const count = (previous?.count ?? 0) + 1;
  let nextAt = 0;
  if (count >= FAILURE_BACKOFF_THRESHOLD) {
    const base = timing.backoffBaseMs ?? FAILURE_BACKOFF_BASE_MS;
    const max = timing.backoffMaxMs ?? FAILURE_BACKOFF_MAX_MS;
    nextAt = nowMs + Math.min(max, base * 2 ** (count - FAILURE_BACKOFF_THRESHOLD));
  }
  failuresOf(db).set(conversationId, { ...previous, count, nextAt });
}

function resetFailures(db: DatabaseSync, conversationId: string): void {
  foldFailures.get(db)?.delete(conversationId);
}

function coolingDown(request: CompactRequest): boolean {
  if (request.reason !== "near-window") return false;
  const failure = failureOf(request.db, request.conversationId);
  if (failure === undefined || failure.count < FAILURE_BACKOFF_THRESHOLD) return false;
  return request.now().getTime() < failure.nextAt;
}

function runningFold(request: CompactRequest): FoldJob | undefined {
  return jobsOf(request.db).get(request.conversationId);
}

function startFold(request: CompactRequest, previous: string, fold: readonly StoredMessage[], timing: CompactTiming): FoldJob {
  const jobs = jobsOf(request.db);
  const done = summarizeFold(request, sourceParts(previous, fold), timing.callMs)
    .then((summary) => {
      if (summary === null) {
        recordFailure(request.db, request.conversationId, request.now().getTime(), timing);
        return false;
      }
      const stored = storeFold(request, summary, fold);
      if (stored) resetFailures(request.db, request.conversationId);
      return stored;
    })
    .catch(() => {
      recordFailure(request.db, request.conversationId, request.now().getTime(), timing);
      return false;
    });
  const job: FoldJob = { deadline: Date.now() + timing.waitMs, done, covered: newestSeq(fold) };
  jobs.set(request.conversationId, job);
  void done.then(() => {
    if (jobs.get(request.conversationId) === job) jobs.delete(request.conversationId);
  });
  return job;
}

function waitForFold(job: FoldJob, signal: AbortSignal): Promise<boolean | null> {
  return new Promise((resolve, reject) => {
    const cancel = (): void => {
      finish();
      reject(new Cancelled());
    };
    const timer = setTimeout(
      () => {
        finish();
        resolve(null);
      },
      Math.max(0, job.deadline - Date.now()),
    );
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    };
    if (signal.aborted) {
      cancel();
      return;
    }
    signal.addEventListener("abort", cancel, { once: true });
    void job.done.then((written) => {
      finish();
      resolve(written);
    });
  });
}

function storeFold(request: CompactRequest, summary: string, fold: readonly StoredMessage[]): boolean {
  const covered = newestSeq(fold);
  if (covered <= 0) return false;
  const written = writeSummary(request.db, request.conversationId, summary, covered, true);
  if (written === "kept") return false;
  request.db.prepare("DELETE FROM summary_chunks WHERE conversation_id = ?").run(request.conversationId);
  if (written === "advanced") request.onFolded?.(fold);
  return true;
}

async function summarizeFold(request: CompactRequest, parts: readonly string[], callMs: number): Promise<string | null> {
  const loaded = await (request.loadProvider ?? providerAccountFor)(request.db, request.secrets, request.account);
  const maxTokens = summaryBudget(parts);
  let texts = parts;
  do {
    const chunks = packChunks(texts);
    if (texts !== parts && chunks.length >= texts.length) return null;
    const next = await inParallel(chunks, (chunk) => chunkSummary(loaded, request, chunk, maxTokens, callMs));
    if (next.some((summary) => summary === null)) return null;
    texts = next.filter((summary) => summary !== null);
  } while (texts.length > 1);
  return texts[0] ?? null;
}

async function chunkSummary(
  loaded: LoadedAccount,
  request: CompactRequest,
  source: string,
  maxTokens: number,
  callMs: number,
): Promise<string | null> {
  const hash = createHash("sha256").update(`${SUMMARY_SYSTEM}\n${String(maxTokens)}\n${source}`).digest("hex");
  const kept = request.db
    .prepare("SELECT summary FROM summary_chunks WHERE conversation_id = ? AND source_hash = ?")
    .get(request.conversationId, hash);
  if (kept !== undefined) return text(kept, "summary");
  const summary = await readSummary(loaded, request, source, maxTokens, NEVER, callMs);
  if (summary === null) return null;
  request.db
    .prepare(
      `INSERT INTO summary_chunks (conversation_id, source_hash, summary, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (conversation_id, source_hash) DO NOTHING`,
    )
    .run(request.conversationId, hash, summary, request.now().toISOString());
  return summary;
}

async function inParallel<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_CALLS, items.length) }, lane));
  return results;
}

async function summarizeTail(
  request: CompactRequest,
  previous: string,
  fold: readonly StoredMessage[],
  callMs: number,
): Promise<string | null> {
  try {
    const loaded = await (request.loadProvider ?? providerAccountFor)(request.db, request.secrets, request.account);
    const rendered = toContents(fold).map(renderContent).filter((part) => part.length > 0).join("\n");
    const body = rendered.length > TAIL_CHARS ? `${OMITTED_LINE}\n${rendered.slice(rendered.length - TAIL_CHARS)}` : rendered;
    const source = [previous, body].filter((part) => part.length > 0).join("\n\n");
    return await readSummary(loaded, request, source, SUMMARY_MIN_TOKENS, request.signal, callMs, false);
  } catch {
    return null;
  }
}

function summaryBudget(parts: readonly string[]): number {
  let tokens = 0;
  for (const part of parts) tokens += estimateTokens(part);
  return Math.min(SUMMARY_MAX_TOKENS, Math.max(SUMMARY_MIN_TOKENS, Math.ceil(tokens * SUMMARY_FRACTION)));
}

function packChunks(parts: readonly string[]): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let used = 0;
  for (const piece of parts.flatMap(splitPart)) {
    const tokens = estimateTokens(piece);
    if (current.length > 0 && used + tokens > CHUNK_TOKENS) {
      chunks.push(current.join("\n\n"));
      current = [];
      used = 0;
    }
    current.push(piece);
    used += tokens;
  }
  if (current.length > 0) chunks.push(current.join("\n\n"));
  return chunks;
}

function splitPart(part: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  while (start < part.length) {
    let end = Math.min(part.length, start + CHUNK_TOKENS * 4);
    let tokens = estimateTokens(part.slice(start, end));
    while (tokens > CHUNK_TOKENS) {
      end = start + Math.max(1, Math.floor(((end - start) * CHUNK_TOKENS) / tokens));
      tokens = estimateTokens(part.slice(start, end));
    }
    pieces.push(part.slice(start, end));
    start = end;
  }
  return pieces;
}

type SlotWaiter = { readonly grant: (release: () => void) => void };
type AccountCalls = { active: number; readonly waiters: SlotWaiter[] };

const accountCalls = new WeakMap<DatabaseSync, Map<string, AccountCalls>>();

function slotsOf(db: DatabaseSync, account: string): AccountCalls {
  let calls = accountCalls.get(db);
  if (calls === undefined) {
    calls = new Map();
    accountCalls.set(db, calls);
  }
  let slots = calls.get(account);
  if (slots === undefined) {
    slots = { active: 0, waiters: [] };
    calls.set(account, slots);
  }
  return slots;
}

function releaseSlot(state: AccountCalls): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.active -= 1;
    wakeSlots(state);
  };
}

function wakeSlots(state: AccountCalls): void {
  while (state.active < PARALLEL_CALLS && state.waiters.length > 0) {
    const waiter = state.waiters.shift();
    if (waiter === undefined) return;
    state.active += 1;
    waiter.grant(releaseSlot(state));
  }
}

function acquireSlot(db: DatabaseSync, account: string, signal: AbortSignal): Promise<(() => void) | null> {
  if (signal.aborted) return Promise.resolve(null);
  const state = slotsOf(db, account);
  if (state.active < PARALLEL_CALLS) {
    state.active += 1;
    return Promise.resolve(releaseSlot(state));
  }
  return new Promise<(() => void) | null>((resolve) => {
    let waiter: SlotWaiter = { grant: () => undefined };
    const onAbort = (): void => {
      const index = state.waiters.indexOf(waiter);
      if (index >= 0) state.waiters.splice(index, 1);
      resolve(null);
    };
    waiter = {
      grant: (release) => {
        signal.removeEventListener("abort", onAbort);
        resolve(release);
      },
    };
    signal.addEventListener("abort", onAbort, { once: true });
    state.waiters.push(waiter);
  });
}

type SummaryAttempt =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "empty"; readonly stop: Stop }
  | { readonly kind: "failed" };

async function readSummary(
  loaded: LoadedAccount,
  request: CompactRequest,
  source: string,
  maxTokens: number,
  parent: AbortSignal,
  callMs: number,
  gated = true,
): Promise<string | null> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(callMs)]);
  const release = gated ? await acquireSlot(request.db, request.account, signal) : () => undefined;
  if (release === null) return null;
  try {
    const timedOut = new Promise<null>((resolve) => {
      if (signal.aborted) {
        resolve(null);
        return;
      }
      signal.addEventListener(
        "abort",
        () => {
          resolve(null);
        },
        { once: true },
      );
    });
    return await Promise.race([summarizeWithRetry(loaded, request, source, maxTokens, signal), timedOut]);
  } finally {
    release();
  }
}

async function summarizeWithRetry(
  loaded: LoadedAccount,
  request: CompactRequest,
  source: string,
  maxTokens: number,
  signal: AbortSignal,
): Promise<string | null> {
  const first = await streamSummary(loaded, request, source, maxTokens, signal);
  if (first.kind === "text") return first.text;
  if (first.kind === "failed" || first.stop !== "max_tokens") return null;
  if (maxTokens >= EMPTY_RETRY_MAX_TOKENS) {
    warnEmptySummary(request, maxTokens);
    return null;
  }
  if (signal.aborted) return null;
  const second = await streamSummary(loaded, request, source, EMPTY_RETRY_MAX_TOKENS, signal);
  if (second.kind === "text") return second.text;
  if (second.kind === "empty") warnEmptySummary(request, EMPTY_RETRY_MAX_TOKENS);
  return null;
}

function warnEmptySummary(request: CompactRequest, maxTokens: number): void {
  agentLog("warn", "compaction summary empty", {
    conversation: request.conversationId,
    account: request.account,
    model: request.model,
    maxTokens,
  });
}

async function streamSummary(
  loaded: LoadedAccount,
  request: CompactRequest,
  source: string,
  maxTokens: number,
  signal: AbortSignal,
): Promise<SummaryAttempt> {
  let text = "";
  let stop: Stop | null = null;
  for await (const event of meteredStream(
    { db: request.db, now: request.now, kind: "compaction", bot: request.botId, conversation: request.conversationId, turn: request.turnId },
    loaded,
    {
      model: request.model,
      system: SUMMARY_SYSTEM,
      messages: [{ role: "user", text: source }],
      maxTokens,
      cacheTtl: "5m",
      signal,
      ...(request.effort === undefined || request.effort === null || request.effort.length === 0
        ? {}
        : { effort: request.effort }),
    },
    {
      fetch: request.fetch,
      ...(request.dataDir === undefined ? {} : { scratchDir: scratchPath(request.dataDir, "bots", scratchName(request.botId)) }),
    },
  )) {
    if (signal.aborted) return { kind: "failed" };
    switch (event.type) {
      case "text":
        text += event.text;
        break;
      case "done":
        if (stop === null) stop = event.stop;
        break;
      case "text_taken":
        text = "";
        break;
      case "usage":
      case "tool_call":
      case "activity":
        break;
      default: {
        const unreachable: never = event;
        throw new Error(`unhandled model event ${JSON.stringify(unreachable)}`);
      }
    }
  }
  if (stop === null || failedStop(stop)) return { kind: "failed" };
  const summary = redactStoredText(text).trim();
  return summary.length === 0 ? { kind: "empty", stop } : { kind: "text", text: summary };
}

function writeSummary(
  db: DatabaseSync,
  conversationId: string,
  summary: string,
  throughSeq: number,
  replace: boolean,
): "advanced" | "replaced" | "kept" {
  return withTransaction(db, () => {
    const current = readCompaction(db, conversationId).throughSeq ?? 0;
    if (current > throughSeq || (current === throughSeq && !replace)) return "kept";
    db.prepare("UPDATE conversations SET context_summary = ?, summarized_through_seq = ? WHERE id = ?").run(
      summary,
      throughSeq,
      conversationId,
    );
    return current < throughSeq ? "advanced" : "replaced";
  });
}

function configuredHistoryTokens(db: DatabaseSync): number | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(HISTORY_KEY);
  if (row === undefined) return null;
  const parsed = parse(historyTokens, JSON.parse(text(row, "value")) as unknown);
  return parsed.ok ? parsed.value : null;
}

export function historyTokensSetting(db: DatabaseSync): number {
  return configuredHistoryTokens(db) ?? HISTORY_TOKENS_DEFAULT;
}

export function writeHistoryTokens(db: DatabaseSync, tokens: number): boolean {
  if (configuredHistoryTokens(db) === tokens) return false;
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(HISTORY_KEY, JSON.stringify(tokens));
  return true;
}

function historyLimit(request: CompactRequest): number {
  const { account, model } = request.foreground ?? request;
  const budget = configuredHistoryTokens(request.db) ??
    (accountKind(request.db, account) === "chatgpt" ? CHATGPT_HISTORY_TOKENS : HISTORY_TOKENS_DEFAULT);
  const window = contextWindow(request.db, account, model);
  if (window === null) return budget;
  return Math.min(budget, Math.floor(window * WINDOW_FRACTION) - request.extraTokens);
}

function rowsToFold(
  reason: CompactRequest["reason"],
  live: readonly StoredMessage[],
  turnId: string,
  limit: number,
  summaryTokens: number,
): StoredMessage[] {
  const open = live.filter((row) => row.message.turn !== turnId);
  if (reason === "too-long") return open;
  const forms = sentForms(live);
  let protectedTokens = 0;
  for (const row of live) {
    if (row.message.turn === turnId) protectedTokens += rowTokens(row, forms);
  }
  const budget = Math.floor(limit * KEEP_FRACTION) - SUMMARY_RESERVE_TOKENS - summaryTokens - protectedTokens;
  let used = 0;
  let start = open.length;
  while (start > 0) {
    const row = open[start - 1];
    if (row === undefined) break;
    const next = used + rowTokens(row, forms);
    if (next > budget) break;
    used = next;
    start -= 1;
  }
  while (start > 0 && start < open.length && sameTurn(open[start - 1], open[start])) start += 1;
  return open.slice(0, start);
}

function sameTurn(left: StoredMessage | undefined, right: StoredMessage | undefined): boolean {
  const turn = left?.message.turn ?? null;
  return turn !== null && turn === (right?.message.turn ?? null);
}

function sourceParts(previous: string, fold: readonly StoredMessage[]): string[] {
  return [previous, ...toContents(fold).map(renderContent)].filter((part) => part.length > 0);
}

function renderContent(content: ModelContent): string {
  switch (content.role) {
    case "user":
    case "tool":
      return content.text;
    case "assistant": {
      const calls = (content.toolCalls ?? []).map((call) => `${call.name} ${call.arguments}`);
      return [content.text, ...calls].filter((part) => part.length > 0).join("\n");
    }
    default: {
      const unreachable: never = content;
      throw new Error(`unhandled content ${JSON.stringify(unreachable)}`);
    }
  }
}

function contextWindow(db: DatabaseSync, account: string, model: string): number | null {
  const row = db.prepare("SELECT context_size FROM models WHERE account_id = ? AND model_id = ?").get(account, model);
  if (row === undefined) return null;
  return integerOrNull(row, "context_size");
}

function countedTokens(summary: string, rows: readonly StoredMessage[]): number {
  let total = estimateTokens(summary);
  for (const content of toContents(rows)) total += estimateTokens(renderContent(content));
  return total;
}

function sentForms(rows: readonly StoredMessage[]): Map<string, string> {
  const seen = new Map<string, string>();
  const forms = new Map<string, string>();
  for (const row of rows) {
    if (row.message.kind !== "step") continue;
    forms.set(row.message.id, sentResult(row.step?.result ?? "", row.message.id, seen));
  }
  return forms;
}

interface TokenEntry {
  readonly form: string;
  readonly tokens: number;
}

const tokenMemo = new WeakMap<StoredMessage, TokenEntry>();

function rowTokens(row: StoredMessage, forms: ReadonlyMap<string, string>): number {
  const form =
    row.message.kind === "step"
      ? (forms.get(row.message.id) ?? sentResult(row.step?.result ?? "", row.message.id))
      : "";
  const cached = tokenMemo.get(row);
  if (cached !== undefined && cached.form === form) return cached.tokens;
  const tokens = countRowTokens(row, form);
  tokenMemo.set(row, { form, tokens });
  return tokens;
}

function countRowTokens(row: StoredMessage, form: string): number {
  const message = row.message;
  switch (message.kind) {
    case "user":
      return estimateTokens(message.text) + estimateTokens(row.recall ?? "") + estimateTokens(row.reactions ?? "");
    case "assistant":
      return message.post === "reply" ? estimateTokens(message.text) : 0;
    case "event":
      return row.turnPrompt === true ? estimateTokens(message.text) : 0;
    case "card":
      return estimateTokens(message.text);
    case "connect":
      return 0;
    case "step": {
      const step = row.step;
      if (step === null) return 0;
      return estimateTokens(`${step.tool} ${step.arguments}`) + estimateTokens(step.narration ?? "") + estimateTokens(form);
    }
    default: {
      const unreachable: never = message;
      throw new Error(`unhandled message ${JSON.stringify(unreachable)}`);
    }
  }
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function newestSeq(rows: readonly StoredMessage[]): number {
  let seq = 0;
  for (const row of rows) {
    if (row.message.seq > seq) seq = row.message.seq;
  }
  return seq;
}

function failedStop(stop: Stop): boolean {
  switch (stop) {
    case "refusal":
    case "content_filter":
    case "context_window":
    case "error":
      return true;
    case "end":
    case "tool_use":
    case "max_tokens":
      return false;
    default: {
      const unreachable: never = stop;
      return unreachable;
    }
  }
}

function isQuick(db: DatabaseSync, conversationId: string): boolean {
  const row = db.prepare("SELECT kind FROM conversations WHERE id = ?").get(conversationId);
  return row !== undefined && row.kind === "quick";
}

function integerOrNull(row: Row, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}
