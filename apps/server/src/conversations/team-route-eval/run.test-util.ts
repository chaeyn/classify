import { migrate, openDatabase } from "../../db/database.js";
import type { LoopHost } from "../../loop/engine.js";
import { teamReadLine } from "../../loop/context.js";
import { estimateTokens } from "../../loop/tokens.js";
import { decideTeamRoute, setTeamRouters, type TeamRouteInput } from "../team-route.js";
import type { JevAnswer } from "../typesafe.js";
import { namedMembers, type TeamAssignment, type TeamPostFacts } from "../teams.js";
import { TEAMS, type RouteCase } from "./cases.test-util.js";

export interface CaseResult {
  readonly item: RouteCase;
  readonly backend: string;
  readonly roles: readonly TeamAssignment[];
  readonly ms: number;
  readonly calls: number;
  readonly answers: Readonly<Record<string, JevAnswer>> | null;
  readonly usage: { readonly input: number; readonly output: number } | null;
}

export function inputOf(item: RouteCase, scope: (text: string) => string = (text) => text): TeamRouteInput {
  const team = TEAMS[item.team];
  return {
    post: item.post,
    leader: team.leader,
    members: team.members.map((member) => ({ ...member, scope: scope(member.scope) })),
    named: namedMembers(item.post, team.members),
    quotedAuthor: item.quoted ?? null,
    quotedAuthorName:
      item.quoted === undefined ? null : (team.members.find((member) => member.id === item.quoted)?.name ?? item.quoted),
    quotedText: item.quotedText ?? null,
    comments: [],
    recent: item.recent,
    ...(item.routing === undefined
      ? {}
      : { routing: { rules: item.routing.map((rule) => ({ ...rule })), corrections: [] } }),
  };
}

export async function runCase(item: RouteCase, key: string, scope?: (text: string) => string): Promise<CaseResult> {
  const input = inputOf(item, scope);
  const db = openDatabase(":memory:");
  migrate(db);
  let calls = 0;
  let answers: CaseResult["answers"] = null;
  let usage: CaseResult["usage"] = null;
  const host = {
    db,
    secrets: { get: (name: string) => Promise.resolve(name === "typesafe" ? key : null) },
    fetch: async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      calls += 1;
      const response = await fetch(url, init);
      const body = (await response.clone().json().catch(() => null)) as {
        answers?: Record<string, JevAnswer>;
        usage?: { input_tokens?: number | null; output_tokens?: number | null };
      } | null;
      answers = body?.answers ?? null;
      if (body?.usage !== undefined) {
        usage = { input: body.usage.input_tokens ?? 0, output: body.usage.output_tokens ?? 0 };
      }
      return response;
    },
    now: () => new Date(),
  } as unknown as LoopHost;
  const facts: TeamPostFacts = {
    roster: input.members,
    leader: input.leader,
    named: input.named,
    quoted: null,
    author: item.quoted === undefined ? null : { botId: item.quoted, inSeat: true },
    comments: [],
    commentBotIds: [],
    commentMembers: [],
  };
  setTeamRouters({ leader: () => Promise.resolve(null) });
  const started = performance.now();
  try {
    const decision = await decideTeamRoute(host, "team-eval", input, facts);
    return { item, backend: decision.backend, roles: decision.roles, ms: performance.now() - started, calls, answers, usage };
  } finally {
    setTeamRouters({ leader: null });
    db.close();
  }
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((bot) => right.includes(bot));

export function grade(result: CaseResult): {
  readonly answerOk: boolean;
  readonly readers: readonly string[];
  readonly readHits: number;
  readonly readWrong: number;
  readonly workHits: number;
  readonly workWrong: number;
  readonly readerTurns: number;
  readonly turns: number;
  readonly readTokens: number;
  readonly fullReadTokens: number;
} {
  const { item, roles } = result;
  const having = (role: string): string[] => roles.filter((entry) => entry.role === role).map((entry) => entry.bot);
  const answer = having("answer");
  const work = having("work");
  const readers = having("read");
  const acting = [...answer, ...work];
  const readerTurns = roles.filter((entry) => entry.role === "read" && (entry as { turn?: boolean }).turn !== false).length;
  return {
    answerOk: sameSet(answer, item.answer) || (item.orAnswer !== undefined && sameSet(answer, item.orAnswer)),
    readers,
    readHits: item.readers.filter((bot) => readers.includes(bot) || acting.includes(bot)).length,
    readWrong: readers.filter((bot) => !item.readers.includes(bot) && !item.workers.includes(bot)).length,
    workHits: item.workers.filter((bot) => acting.includes(bot)).length,
    workWrong: work.filter((bot) => !item.workers.includes(bot)).length,
    readerTurns,
    turns: acting.length + readerTurns,
    readTokens: readers.reduce((total) => total + estimateTokens(teamReadLine("person", item.post)), 0),
    fullReadTokens: readers.reduce((total) => total + estimateTokens(item.post), 0),
  };
}

function percentile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0;
}

const ratio = (hits: number, total: number): string => (total === 0 ? "n/a" : `${(hits / total).toFixed(2)} (${String(hits)}/${String(total)})`);

interface Totals {
  readonly posts: number;
  readonly answerOk: number;
  readonly byJev: number;
  readonly smallTalkReaders: number;
  readonly maxReaders: number;
  readonly routerTokens: number;
  readonly readTokens: number;
  readonly line: string;
}

export function totals(results: readonly CaseResult[]): Totals {
  const graded = results.map((result) => ({ result, ...grade(result) }));
  const sum = (pick: (entry: (typeof graded)[number]) => number): number => graded.reduce((total, entry) => total + pick(entry), 0);
  const posts = results.length;
  const answerOk = sum((entry) => (entry.answerOk ? 1 : 0));
  const readHits = sum((entry) => entry.readHits);
  const readWrong = sum((entry) => entry.readWrong);
  const readGiven = sum((entry) => entry.readers.length);
  const workGiven = sum((entry) => entry.result.roles.filter((role) => role.role === "work").length);
  const byJev = results.filter((result) => result.backend === "jev").length;
  const routerTokens = results.reduce((total, result) => total + (result.usage === null ? 0 : result.usage.input + result.usage.output), 0);
  const reported = results.filter((result) => result.usage !== null).length;
  const readTokens = sum((entry) => entry.readTokens);
  const fullReadTokens = sum((entry) => entry.fullReadTokens);
  const ms = results.map((result) => result.ms);
  const line = [
    `posts ${String(posts)}`,
    `routed by Jev ${ratio(byJev, posts)}`,
    `answer accuracy ${ratio(answerOk, posts)}`,
    `read precision ${ratio(readGiven - readWrong, readGiven)}`,
    `read recall ${ratio(readHits, sum((entry) => entry.result.item.readers.length))}`,
    `work precision ${ratio(workGiven - sum((entry) => entry.workWrong), workGiven)}`,
    `work recall ${ratio(sum((entry) => entry.workHits), sum((entry) => entry.result.item.workers.length))}`,
    `readers/post ${(readGiven / posts).toFixed(2)}`,
    `reader turns/post ${(sum((entry) => entry.readerTurns) / posts).toFixed(2)}`,
    `model turns/post ${(sum((entry) => entry.turns) / posts).toFixed(2)}`,
    `router tokens/post ${reported === 0 ? "n/a" : (routerTokens / posts).toFixed(0)}`,
    `read tokens/post ${(readTokens / posts).toFixed(1)} (full ${(fullReadTokens / posts).toFixed(1)})`,
    `systemOne calls/post ${(results.reduce((total, result) => total + result.calls, 0) / posts).toFixed(2)}`,
    `latency p50 ${percentile(ms, 0.5).toFixed(0)} ms, p95 ${percentile(ms, 0.95).toFixed(0)} ms`,
  ].join("\n");
  return {
    posts,
    answerOk,
    byJev,
    smallTalkReaders: sum((entry) => (entry.result.item.tags.includes("small-talk") ? entry.readers.length : 0)),
    maxReaders: Math.max(0, ...graded.map((entry) => entry.readers.length)),
    routerTokens,
    readTokens,
    line,
  };
}

export function report(results: readonly CaseResult[]): string {
  const rows = results.map((result) => {
    const graded = grade(result);
    const roles = result.roles.map((entry) => `${entry.bot}:${entry.role}${entry.role === "read" && (entry as { turn?: boolean }).turn !== false ? "+turn" : ""}`).join(" ");
    return `${graded.answerOk ? "ok  " : "MISS"} ${result.item.id.padEnd(36)} ${result.backend.padEnd(6)} ${String(Math.round(result.ms)).padStart(5)} ms  ${roles}`;
  });
  const part = (name: string, split: readonly CaseResult[]): string => `== ${name} ==\n${totals(split).line}`;
  return [
    ...rows,
    "",
    part("all", results),
    "",
    part("tune", results.filter((result) => result.item.split === "tune")),
    "",
    part("holdout", results.filter((result) => result.item.split === "holdout")),
  ].join("\n");
}
