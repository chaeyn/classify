import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { sdkHomeRoot, type SdkWarmQuery } from "../../engines/claude-sdk.js";
import { sameModelId } from "../../models/manifest.js";
import { CACHE_TTL_MS, type AgentToolCall, type AgentToolResult, type CacheTtl, type ModelContent, type ModelRequest } from "../types.js";
import { deltaFrom, digest, firstDifference, messagePrint, type HistoryChange } from "./delta.js";
import type { AgentConversation } from "./pool.js";

const TURN_SESSION_SUFFIX = "6d6172757475";

export type SdkParkedWork = {
  readonly run: ((call: AgentToolCall) => Promise<AgentToolResult>) | undefined;
  readonly take: () => string;
  readonly active: () => void;
  readonly limit: { limited: boolean; callsAfterLimit: number };
  readonly stop: () => void;
};

export type SdkParked = {
  readonly warm: SdkWarmQuery;
  readonly token: string;
  readonly closed: boolean;
  readonly bind: (work: SdkParkedWork | undefined) => void;
  readonly setBusy: (busy: boolean) => void;
  readonly close: (reason: string) => Promise<void>;
};

type SdkTurn = {
  readonly key: string;
  readonly account: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort: string;
  readonly system: string;
  readonly messages: readonly ModelContent[];
  readonly ttl: CacheTtl;
};

type SdkSession = {
  readonly id: string;
  readonly sent: readonly string[];
  readonly account: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort: string;
  readonly system: string;
  readonly cost: number;
  readonly ttl: CacheTtl;
  readonly lastUsedAt: number;
  readonly parked: SdkParked | undefined;
};

export type SessionPlan =
  | { readonly kind: "resume"; readonly session: SdkSession; readonly from: number }
  | { readonly kind: "fresh"; readonly id: string; readonly reason: string; readonly detail?: HistoryChange };

const sessions = new Map<string, SdkSession>();
const running = new Map<string, Promise<void>>();
const claims = new WeakMap<SdkTurn, () => void>();
const SETTLE_WAIT_MS = 10_000;

export function sdkSessionCount(): number {
  return sessions.size;
}

export function sdkTurn(conversation: AgentConversation, account: string, cwd: string, request: ModelRequest): SdkTurn {
  return {
    key: `${conversation.id}\0${conversation.bot}`,
    account,
    cwd,
    model: request.model,
    effort: request.effort ?? "",
    system: digest(request.system ?? ""),
    messages: request.messages,
    ttl: request.cacheTtl ?? "5m",
  };
}

export async function claimSession(turn: SdkTurn, now: number): Promise<SessionPlan> {
  await settledWithin(running.get(turn.key), SETTLE_WAIT_MS);
  let release: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  running.set(turn.key, done);
  claims.set(turn, () => {
    release();
    if (running.get(turn.key) === done) running.delete(turn.key);
  });
  const known = sessions.get(turn.key);
  sessions.delete(turn.key);
  await removeIdle(now);
  const decision = resumeFrom(known, turn, now);
  if (known !== undefined && decision.from !== null) return { kind: "resume", session: known, from: decision.from };
  if (known !== undefined) await disposeSession(known);
  const detail = decision.from === null ? decision.detail : undefined;
  return { kind: "fresh", id: newSessionId(), reason: decision.reason, ...(detail === undefined ? {} : { detail }) };
}

export function freshPlan(reason: string): SessionPlan {
  return { kind: "fresh", id: newSessionId(), reason };
}

export function planSessionId(plan: SessionPlan): string {
  return plan.kind === "resume" ? plan.session.id : plan.id;
}

export type TurnEnd = "answered" | "failed" | "broken";

export async function settleSession(
  turn: SdkTurn,
  plan: SessionPlan,
  end: TurnEnd,
  cost: number,
  now: number,
  park?: (sessionId: string) => Promise<SdkParked | undefined>,
): Promise<void> {
  try {
    if (end === "answered") {
      const id = planSessionId(plan);
      const parked = park === undefined ? undefined : await park(id);
      await keepSession(turn, id, turn.messages.map(messagePrint), cost, now, parked);
    } else if (end === "failed" && plan.kind === "resume") {
      await keepSession(turn, plan.session.id, plan.session.sent, cost, now, undefined);
    } else {
      await dropSession(planSessionId(plan));
    }
  } finally {
    claims.get(turn)?.();
    claims.delete(turn);
  }
}

async function keepSession(
  turn: SdkTurn,
  id: string,
  sent: readonly string[],
  cost: number,
  now: number,
  parked: SdkParked | undefined,
): Promise<void> {
  const replaced = sessions.get(turn.key);
  sessions.set(turn.key, {
    id,
    sent,
    account: turn.account,
    cwd: turn.cwd,
    model: turn.model,
    effort: turn.effort,
    system: turn.system,
    cost,
    ttl: turn.ttl,
    lastUsedAt: now,
    parked,
  });
  if (replaced !== undefined) {
    if (replaced.parked !== undefined) await replaced.parked.close("session replaced");
    if (replaced.id !== id) await dropSession(replaced.id);
  }
}

async function disposeSession(session: SdkSession): Promise<void> {
  if (session.parked !== undefined) await session.parked.close("session dropped");
  await dropSession(session.id);
}

function dropSession(id: string): Promise<void> {
  return removeFiles((name) => name === id || name === `${id}.jsonl`);
}

export async function forgetSdkSessions(match: { readonly conversation?: string; readonly bot?: string }): Promise<void> {
  for (const [key, session] of [...sessions]) {
    const [conversation, bot] = key.split("\0");
    if (match.conversation !== undefined && conversation !== match.conversation) continue;
    if (match.bot !== undefined && bot !== match.bot) continue;
    sessions.delete(key);
    await disposeSession(session);
  }
}

export async function removeStaleSdkSessions(): Promise<void> {
  await removeFiles((name) => name.endsWith(TURN_SESSION_SUFFIX) || name.endsWith(`${TURN_SESSION_SUFFIX}.jsonl`));
}

function resumeFrom(
  known: SdkSession | undefined,
  turn: SdkTurn,
  now: number,
): { readonly from: number; readonly reason: "" } | { readonly from: null; readonly reason: string; readonly detail?: HistoryChange } {
  if (known === undefined) return { from: null, reason: "first turn" };
  if (known.account !== turn.account) return { from: null, reason: "account changed" };
  if (known.cwd !== turn.cwd) return { from: null, reason: "folder changed" };
  if (!sameModelId(known.model, turn.model)) return { from: null, reason: "model changed" };
  if (known.effort !== turn.effort) return { from: null, reason: "effort changed" };
  if (known.system !== turn.system) return { from: null, reason: "system prompt changed" };
  if (now - known.lastUsedAt > CACHE_TTL_MS[known.ttl]) return { from: null, reason: "idle" };
  const from = deltaFrom(known.sent, turn.messages);
  if (from === null) return { from: null, reason: "history changed", detail: firstDifference(known.sent, turn.messages) };
  return { from, reason: "" };
}

async function removeIdle(now: number): Promise<void> {
  for (const [key, session] of [...sessions]) {
    if (now - session.lastUsedAt <= CACHE_TTL_MS[session.ttl]) continue;
    sessions.delete(key);
    await disposeSession(session);
  }
}

export async function settledWithin(work: Promise<void> | undefined, ms: number): Promise<void> {
  if (work === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

function newSessionId(): string {
  return `${randomUUID().slice(0, 24)}${TURN_SESSION_SUFFIX}`;
}

async function removeFiles(match: (name: string) => boolean): Promise<void> {
  const root = sdkHomeRoot();
  if (root === null) return;
  for (const account of await names(root)) {
    const projects = join(root, account, "projects");
    for (const project of await names(projects)) {
      const folder = join(projects, project);
      for (const name of (await names(folder)).filter(match)) await rm(join(folder, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

function names(folder: string): Promise<string[]> {
  return readdir(folder).catch(() => []);
}
