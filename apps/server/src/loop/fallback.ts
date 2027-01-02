import type { DatabaseSync } from "node:sqlite";
import type { Attempt, ConcreteChainEntry } from "@chaeyn/classify-protocol";
import { clearExpiredUsageLimit, failureFlag, flagSkippedAccount } from "../accounts/accounts.js";
import { readAccountUsage } from "../accounts/usage.js";
import { strengthOf } from "../models/rank.js";
import { resolveTurn } from "../models/tasks.js";
import { claudeLimitFailure } from "../providers/agent/classify.js";
import { claudeLimitFromUsage, claudeLimitMessage } from "../providers/agent/usage.js";
import { clipText } from "../conversations/messages.js";
import { withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { Cancelled, endedByBot, type FailureClass, type ModelEvent } from "../providers/index.js";

const ATTEMPTS_PER_ENTRY = 3;
const BACKOFF_BASE_MS = 2_000;
const BACKOFF_CAP_MS = 30_000;
const RETRY_AFTER_CAP_S = 60;
const DEFAULT_SKIP_MS = 10 * 60 * 1000;
export const STREAM_IDLE_MS = 120_000;

const LABEL_MAX = 200;

type EntryDecision =
  | { readonly kind: "retry"; readonly waitMs: number; readonly status: string }
  | { readonly kind: "switch" }
  | { readonly kind: "stop" }
  | { readonly kind: "compact" };

export type CallResult =
  | { readonly kind: "continue" }
  | { readonly kind: "answered" }
  | { readonly kind: "failed"; readonly failure: FailureClass }
  | { readonly kind: "cancelled" }
  | { readonly kind: "ended" };

type WalkResult =
  | { readonly kind: "answered"; readonly entry: ConcreteChainEntry }
  | { readonly kind: "error" }
  | { readonly kind: "empty" }
  | { readonly kind: "ended" };

interface WalkHooks {
  readonly signal: AbortSignal;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly call: (entry: ConcreteChainEntry) => Promise<CallResult>;
  readonly onStatus: (status: string) => void;
  readonly onAttempt: (attempt: Attempt) => void;
  readonly onDiscard: () => void;
  readonly compact: (entry: ConcreteChainEntry) => Promise<boolean>;
  readonly noteSkip: (entry: ConcreteChainEntry, failure: FailureClass) => void;
  readonly skipped: (entry: ConcreteChainEntry) => string | null;
  readonly label: (entry: ConcreteChainEntry) => string;
}

export type StreamRead =
  | { readonly kind: "event"; readonly result: IteratorResult<ModelEvent> }
  | { readonly kind: "idle"; readonly failure: FailureClass };

export function idleFailure(idleMs: number): FailureClass {
  return { failure: "network", action: "retry", retryAfterSeconds: null, message: idleMessage(idleMs) };
}

export function idleOrLimit(db: DatabaseSync, accountId: string, failure: FailureClass, now: Date): FailureClass {
  if (accountKind(db, accountId) !== "agent") return failure;
  const limit = claudeLimitFromUsage(readAccountUsage(db, accountId, now), now);
  return limit === null ? failure : claudeLimitFailure(limit, now);
}

function retryDelayMs(failedTries: number, retryAfterSeconds: number | null): number {
  if (retryAfterSeconds !== null && Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
    return Math.min(retryAfterSeconds, RETRY_AFTER_CAP_S) * 1000;
  }
  const exponent = Math.max(0, failedTries - 1);
  return Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_CAP_MS);
}

function decideEntry(input: {
  readonly failure: FailureClass;
  readonly tries: number;
  readonly compacted: boolean;
}): EntryDecision {
  if (input.failure.failure === "cancelled" || input.failure.action === "stop") return { kind: "stop" };
  if (input.failure.action === "compact") {
    return input.compacted ? { kind: "switch" } : { kind: "compact" };
  }
  if (input.failure.action === "skip") return { kind: "switch" };
  if (input.tries < ATTEMPTS_PER_ENTRY) {
    return {
      kind: "retry",
      waitMs: retryDelayMs(input.tries, input.failure.retryAfterSeconds),
      status: retryStatus(input.tries + 1),
    };
  }
  return { kind: "switch" };
}

function retryStatus(nextTry: number): string {
  return clipStatus(`Retrying ${String(nextTry)}/${String(ATTEMPTS_PER_ENTRY)}`);
}

function switchStatus(model: string): string {
  return clipStatus(`Switching to ${model}`);
}

export function errorRowText(attempts: readonly Attempt[]): string {
  const listed = attempts.filter((attempt) => attempt.outcome !== "answered");
  const only = listed[0];
  if (listed.length === 0 || only === undefined) return "the turn failed";
  if (listed.length === 1 && attempts.length === 1 && only.outcome === "failed") {
    return only.error !== null && only.error.length > 0 ? only.error : "the turn failed";
  }
  return listed
    .map((attempt) => `${attempt.accountLabel} / ${attempt.model}: ${attempt.error ?? "the turn failed"}`)
    .join("\n");
}

export function switchRowText(model: string, prior: readonly Attempt[]): string {
  const why = prior.map((attempt) => attempt.error ?? "it failed").join("; ");
  return clipText(`Switched to ${model} because ${why}`);
}

function skipUntilIso(now: Date, retryAfterSeconds: number | null): string {
  const waitMs =
    retryAfterSeconds !== null && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? retryAfterSeconds * 1000
      : DEFAULT_SKIP_MS;
  return new Date(now.getTime() + waitMs).toISOString();
}

export function chainFor(db: DatabaseSync, conversationId: string): ConcreteChainEntry[] {
  return resolveTurn(db, conversationId).chain;
}

export function withTakeover(db: DatabaseSync, chain: readonly ConcreteChainEntry[]): ConcreteChainEntry[] {
  if (chain.length === 0) return [];
  const inChain = new Set(chain.map((entry) => entry.account));
  const accounts = db
    .prepare("SELECT id FROM accounts WHERE kind = 'agent' AND provider <> 'claude' AND status IN ('signed-in', 'usage-limit-reached') ORDER BY id")
    .all()
    .map((row) => text(row, "id"))
    .filter((id) => !inChain.has(id));
  const listed = db.prepare("SELECT model_id FROM models WHERE account_id = ?");
  const takeover = accounts.flatMap((account) => {
    const models = listed.all(account).map((row) => text(row, "model_id"));
    const model = chain.find((entry) => models.includes(entry.model))?.model ?? strongest(models);
    return model === null ? [] : [{ account, model }];
  });
  return [...chain, ...takeover];
}

function strongest(models: readonly string[]): string | null {
  return [...models].sort((left, right) => strengthOf(right) - strengthOf(left) || left.localeCompare(right))[0] ?? null;
}

export function entrySkipReason(db: DatabaseSync, entry: ConcreteChainEntry, now: Date): string | null {
  const row = db.prepare("SELECT kind, status, skip_until, error FROM accounts WHERE id = ?").get(entry.account);
  if (row === undefined) return "no account";
  const status = text(row, "status");
  if (text(row, "kind") === "agent" && status !== "usage-limit-reached") {
    const limit = claudeLimitFromUsage(readAccountUsage(db, entry.account, now), now);
    if (limit !== null) {
      persistSkip(db, entry, claudeLimitFailure(limit, now), now);
      return claudeLimitMessage(limit);
    }
  }
  const error = textOrNull(row, "error");
  if (status === "usage-limit-reached") {
    const until = textOrNull(row, "skip_until");
    if (until !== null && Date.parse(until) > now.getTime()) return error ?? "usage limit reached";
    clearExpiredUsageLimit(db, entry.account, now.toISOString());
  } else if (status === "needs-sign-in") {
    return error ?? "needs sign-in";
  } else if (status === "unusable") {
    return error ?? "unusable";
  } else if (status === "plan-sharing-not-granted") {
    return error ?? "plan sharing not granted";
  } else if (status === "signed-out") {
    return error ?? "signed out";
  } else {
    const accountUntil = textOrNull(row, "skip_until");
    if (accountUntil !== null && Date.parse(accountUntil) > now.getTime()) return error ?? "skipped";
  }
  const modelSkip = db
    .prepare("SELECT skip_until, error FROM entry_skips WHERE account_id = ? AND model_id = ?")
    .get(entry.account, entry.model);
  if (modelSkip === undefined) return null;
  const until = text(modelSkip, "skip_until");
  if (Date.parse(until) > now.getTime()) return textOrNull(modelSkip, "error") ?? "model not found";
  return null;
}

export function persistSkip(db: DatabaseSync, entry: ConcreteChainEntry, failure: FailureClass, now: Date): void {
  const iso = now.toISOString();
  const decision = failureFlag(accountKind(db, entry.account), failure);
  if (decision.kind === "none") return;
  if (decision.kind === "usage-limit") {
    const until = failure.until ?? skipUntilIso(now, null);
    flagSkippedAccount(db, entry.account, { kind: "usage-limit", skipUntil: until, error: failure.message }, iso);
    writeEntrySkip(db, entry, until, failure.message);
    return;
  }
  if (decision.kind === "status") {
    flagSkippedAccount(db, entry.account, { kind: "status", status: decision.status, error: failure.message }, iso);
    return;
  }
  if (decision.kind === "clock") {
    flagSkippedAccount(
      db,
      entry.account,
      { kind: "quota", skipUntil: skipUntilIso(now, failure.retryAfterSeconds), error: failure.message },
      iso,
    );
    return;
  }
  writeEntrySkip(db, entry, skipUntilIso(now, failure.retryAfterSeconds), failure.message);
}

export function accountKind(db: DatabaseSync, id: string): string {
  const row = db.prepare("SELECT kind FROM accounts WHERE id = ?").get(id);
  if (row === undefined) return "api-key";
  return text(row, "kind");
}

function writeEntrySkip(db: DatabaseSync, entry: ConcreteChainEntry, until: string, message: string): void {
  const error = clipStored(message);
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO entry_skips (account_id, model_id, skip_until, error)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (account_id, model_id) DO UPDATE SET skip_until = excluded.skip_until, error = excluded.error`,
    ).run(entry.account, entry.model, until, error);
  });
}

export async function walkChain(entries: readonly ConcreteChainEntry[], hooks: WalkHooks): Promise<WalkResult> {
  if (entries.length === 0) return { kind: "empty" };
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const reason = hooks.skipped(entry);
    if (reason !== null) {
      hooks.onAttempt(attemptFor(entry, hooks.label(entry), "skipped", reason));
      continue;
    }
    if (hooks.signal.aborted) throw new Cancelled();
    if (index > 0) hooks.onStatus(switchStatus(entry.model));
    const outcome = await runEntry(entry, hooks);
    if (outcome === "next") continue;
    if (outcome === "stop") return { kind: "error" };
    return outcome;
  }
  return { kind: "error" };
}

export function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Cancelled());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Cancelled());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface StreamWork {
  readonly remaining: (idleMs: number) => number;
}

export function trackStreamWork(now: () => number = Date.now): StreamWork & { readonly run: <T>(work: () => Promise<T>) => Promise<T> } {
  let running = 0;
  let endedAt: number | null = null;
  return {
    remaining: (idleMs) => {
      if (running > 0) return idleMs;
      return endedAt === null ? 0 : Math.max(0, endedAt + idleMs - now());
    },
    run: async (work) => {
      running += 1;
      try {
        return await work();
      } finally {
        running -= 1;
        endedAt = now();
      }
    },
  };
}

const BOT_END_DRAIN_MS = 5_000;

export interface StreamDrain {
  readonly remaining: (idleMs: number) => number;
}

export function trackStreamDrain(now: () => number = Date.now): StreamDrain {
  let until: number | null = null;
  return {
    remaining: (idleMs) => {
      until ??= now() + Math.min(idleMs, BOT_END_DRAIN_MS);
      return Math.max(0, until - now());
    },
  };
}

export async function nextStreamEvent(
  iterator: AsyncIterator<ModelEvent>,
  turnSignal: AbortSignal,
  attempt: AbortController,
  idleMs: number,
  work: StreamWork | undefined,
  drain: StreamDrain,
): Promise<StreamRead> {
  if (turnSignal.aborted && !endedByBot(turnSignal)) throw new Cancelled();
  const drainLeft = (): number => drain.remaining(idleMs);
  if (endedByBot(turnSignal) && drainLeft() <= 0) {
    attempt.abort();
    return { kind: "idle", failure: idleFailure(idleMs) };
  }
  const pending = iterator.next();
  void pending.then(
    () => undefined,
    () => undefined,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  try {
    return await new Promise((resolve, reject) => {
      const finish = (run: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        turnSignal.removeEventListener("abort", onAbort);
        run();
      };
      const arm = (ms: number): void => {
        timer = setTimeout(() => {
          const remaining = endedByBot(turnSignal) ? 0 : (work?.remaining(idleMs) ?? 0);
          if (remaining > 0) {
            arm(remaining);
            return;
          }
          attempt.abort();
          finish(() => {
            resolve({ kind: "idle", failure: idleFailure(idleMs) });
          });
        }, ms);
      };
      const onAbort = (): void => {
        if (endedByBot(turnSignal)) {
          if (timer !== undefined) clearTimeout(timer);
          arm(drainLeft());
          return;
        }
        finish(() => {
          reject(new Cancelled());
        });
      };
      turnSignal.addEventListener("abort", onAbort, { once: true });
      if (turnSignal.aborted && !endedByBot(turnSignal)) {
        finish(() => {
          reject(new Cancelled());
        });
        return;
      }
      arm(endedByBot(turnSignal) ? drainLeft() : idleMs);
      void pending.then(
        (value) => {
          finish(() => {
            resolve({ kind: "event", result: value });
          });
        },
        (error: unknown) => {
          finish(() => {
            if (turnSignal.aborted || error instanceof Cancelled) reject(new Cancelled());
            else reject(error instanceof Error ? error : new Error("the stream failed"));
          });
        },
      );
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function runEntry(entry: ConcreteChainEntry, hooks: WalkHooks): Promise<WalkResult | "next" | "stop"> {
  let compacted = false;
  let tries = 0;
  for (;;) {
    if (hooks.signal.aborted) throw new Cancelled();
    const result = await hooks.call(entry);
    if (result.kind === "continue") continue;
    if (result.kind === "answered") return { kind: "answered", entry };
    if (result.kind === "cancelled") throw new Cancelled();
    if (result.kind === "ended") return { kind: "ended" };
    tries += 1;
    const decision = decideEntry({ failure: result.failure, tries, compacted });
    if (decision.kind === "retry") {
      hooks.onDiscard();
      hooks.onStatus(decision.status);
      await hooks.wait(decision.waitMs, hooks.signal);
      continue;
    }
    if (decision.kind === "compact") {
      compacted = true;
      hooks.onDiscard();
      if (await hooks.compact(entry)) continue;
    } else if (result.failure.action === "skip") {
      hooks.noteSkip(entry, result.failure);
      hooks.onDiscard();
    } else {
      hooks.onDiscard();
    }
    hooks.onAttempt(attemptFor(entry, hooks.label(entry), "failed", result.failure.message));
    if (decision.kind === "stop" || result.failure.action === "stop") return "stop";
    return "next";
  }
}

function attemptFor(entry: ConcreteChainEntry, label: string, outcome: Attempt["outcome"], error: string): Attempt {
  const message = clipText(error);
  return {
    account: entry.account,
    accountLabel: clipStatus(label),
    model: entry.model,
    outcome,
    error: message.length > 0 ? message : "the turn failed",
  };
}

function clipStatus(value: string): string {
  const clipped = value.length <= LABEL_MAX ? value : value.slice(0, LABEL_MAX);
  return clipped.length > 0 ? clipped : "account";
}

function clipStored(value: string): string {
  return value.length > 2000 ? value.slice(0, 2000) : value;
}

function idleMessage(idleMs: number): string {
  if (idleMs > 0 && idleMs % 1000 === 0) {
    const seconds = idleMs / 1000;
    const unit = seconds === 1 ? "second" : "seconds";
    return `no event for ${String(seconds)} ${unit}`;
  }
  const ms = Math.max(0, Math.round(idleMs));
  return `no event for ${String(ms)} ms`;
}
