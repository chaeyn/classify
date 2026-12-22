import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { readBot } from "../bots/bots.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { workerGrantForToken } from "./worker-tokens.js";

export {   TURN_TOKEN_ENV, TURN_TOKEN_HEADER } from "./constants.js";
export { hashWorkerToken, issueWorkerToken, revokeWorkerToken, workerGrantForToken } from "./worker-tokens.js";

interface TurnGrant {
  readonly token: string;
  readonly turnId: string;
  readonly botId: string;
  readonly conversationId: string;
}

const byToken = new Map<string, TurnGrant>();
const byTurn = new Map<string, string>();
const turnEnds = new Map<string, Set<() => void>>();
type SessionBinding = { readonly grant: TurnGrant; count: number };
const sessionTokens = new Map<string, SessionBinding>();
const sessionTokensByTurn = new Map<string, Set<string>>();

export function beginTurnToken(input: {
  readonly turnId: string;
  readonly botId: string;
  readonly conversationId: string;
}): string {
  const previous = byTurn.get(input.turnId);
  if (previous !== undefined) byToken.delete(previous);
  const token = randomBytes(32).toString("base64url");
  const grant: TurnGrant = {
    token,
    turnId: input.turnId,
    botId: input.botId,
    conversationId: input.conversationId,
  };
  byToken.set(token, grant);
  byTurn.set(input.turnId, token);
  return token;
}

export function endTurnToken(turnId: string): void {
  const token = byTurn.get(turnId);
  if (token !== undefined) {
    byTurn.delete(turnId);
    byToken.delete(token);
  }
  const bound = sessionTokensByTurn.get(turnId);
  if (bound !== undefined) {
    sessionTokensByTurn.delete(turnId);
    for (const sessionToken of bound) {
      const binding = sessionTokens.get(sessionToken);
      if (binding !== undefined && binding.grant.turnId === turnId) sessionTokens.delete(sessionToken);
    }
  }
  const hooks = turnEnds.get(turnId);
  turnEnds.delete(turnId);
  if (hooks === undefined) return;
  for (const hook of hooks) hook();
}

export function tokenForTurn(turnId: string): string | null {
  return byTurn.get(turnId) ?? null;
}

export function issueSessionToken(): string {
  for (;;) {
    const token = randomBytes(32).toString("base64url");
    if (!byToken.has(token) && !sessionTokens.has(token)) return token;
  }
}

export function bindSessionToken(
  token: string,
  input: { readonly turnId: string; readonly botId: string; readonly conversationId: string },
): () => void {
  const existing = sessionTokens.get(token);
  if (existing !== undefined && existing.grant.turnId !== input.turnId) {
    throw new Error("the engine session token is already bound to another turn");
  }
  if (existing === undefined) sessionTokens.set(token, { grant: { token, ...input }, count: 1 });
  else existing.count += 1;
  let tokens = sessionTokensByTurn.get(input.turnId);
  if (tokens === undefined) {
    tokens = new Set();
    sessionTokensByTurn.set(input.turnId, tokens);
  }
  tokens.add(token);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = sessionTokens.get(token);
    if (current === undefined || current.grant.turnId !== input.turnId) return;
    current.count -= 1;
    if (current.count > 0) return;
    sessionTokens.delete(token);
    const set = sessionTokensByTurn.get(input.turnId);
    if (set !== undefined) {
      set.delete(token);
      if (set.size === 0) sessionTokensByTurn.delete(input.turnId);
    }
  };
}

export function sessionTokensForTurn(turnId: string): readonly string[] {
  return [...(sessionTokensByTurn.get(turnId) ?? [])];
}

function grantForToken(token: string): TurnGrant | null {
  return byToken.get(token) ?? sessionTokens.get(token)?.grant ?? null;
}

export function listenTurnEnd(turnId: string, fn: () => void): () => void {
  let hooks = turnEnds.get(turnId);
  if (hooks === undefined) {
    hooks = new Set();
    turnEnds.set(turnId, hooks);
  }
  hooks.add(fn);
  return () => {
    hooks.delete(fn);
  };
}

export function assertTurnConversation(expectedConversationId: string, conversationId: string): void {
  if (conversationId !== expectedConversationId) {
    throw new MethodError("forbidden", "the turn token is for a different conversation");
  }
}

export function callerFromToken(db: DatabaseSync, header: string | null): Caller {
  if (header === null) return { kind: "local" };
  if (header.length === 0) throw new MethodError("unauthorized", "the turn token is not valid");
  const grant = grantForToken(header);
  if (grant !== null) {
    const bot = readBot(db, grant.botId);
    if (bot === null) throw new MethodError("unauthorized", "the turn token is not valid");
    return {
      kind: "bot",
      botId: grant.botId,
      conversationId: grant.conversationId,
      turnId: grant.turnId,
      orchestrator: bot.orchestrator,
    };
  }
  const worker = workerGrantForToken(db, header);
  if (worker === null) throw new MethodError("unauthorized", "the turn token is not valid");
  const bot = readBot(db, worker.botId);
  if (bot === null) throw new MethodError("unauthorized", "the turn token is not valid");
  return {
    kind: "bot",
    botId: worker.botId,
    conversationId: worker.conversationId,
    turnId: `worker-${worker.workerId}`,
    orchestrator: bot.orchestrator,
    workerId: worker.workerId,
  };
}
