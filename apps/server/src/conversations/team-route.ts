import type { DatabaseSync } from "node:sqlite";
import { choice, noul, type Questions } from "@typesafe-ai/sdk";
import type { Params, Result, TeamPostRole, TeamRoute } from "@chaeyn/maru-protocol";
import { parse, teamRoute } from "@chaeyn/maru-protocol";
import { providerAccountFor } from "../accounts/accounts.js";
import { readTurnSources } from "../bots/files.js";
import { soulScope } from "../bots/soul.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { chainFor, entrySkipReason } from "../loop/fallback.js";
import { deliverTeamAnswer, launchHeld, sendConversation, type LoopHost, type TeamSendDecision } from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import type { AgentToolResult, ModelTool } from "../providers/index.js";
import { meteredStream, recordModelUsage } from "../usage/model-usage.js";
import { rulesRoles, seatOf, teamPostFacts, type TeamAssignment, type TeamPostFacts } from "./teams.js";
import {
  JEV_TIMEOUT_MS,
  jevClient,
  recordKeyCheck,
  refusedKey,
  setJevFactory,
  TYPESAFE_SECRET,
  type JevAnswer,
  type JevFactory,
  type JevResult,
  type JevState,
} from "./typesafe.js";

const LEADER_TIMEOUT_MS = 8000;
const ANSWER_THRESHOLD = 0.6;
const WORK_THRESHOLD = 0.7;
const READ_THRESHOLD = 0.7;
const READ_TURN_THRESHOLD = 0.85;
const TYPESAFE_ACCOUNT = "typesafe";
const TYPESAFE_WIRE = "typesafe";
const WORK_CAP = 3;
const READ_CAP = 2;
const RECENT_LIMIT = 12;
const LINE_LIMIT = 300;
const POST_LIMIT = 2000;
const SCOPE_LIMIT = 600;
const NONE = "none";

export interface RouteMember {
  readonly id: string;
  readonly name: string;
  readonly scope: string;
}

export interface RouteLine {
  readonly author: string;
  readonly text: string;
}

export interface TeamRouteInput {
  readonly post: string;
  readonly leader: string;
  readonly members: readonly RouteMember[];
  readonly named: readonly string[];
  readonly quotedAuthor: string | null;
  readonly recent: readonly RouteLine[];
}

interface PickedRoles {
  readonly answer: string | null;
  readonly work: readonly string[];
  readonly read: readonly string[];
  readonly alert?: readonly string[];
}

type LeaderRouter = (
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  signal: AbortSignal,
  postId?: string,
) => Promise<PickedRoles | null>;

let leaderRouter: LeaderRouter = askLeader;
const queues = new WeakMap<DatabaseSync, Map<string, Promise<unknown>>>();
const inflight = new WeakMap<DatabaseSync, Map<string, Promise<Result<"conversation.send">>>>();

export function setTeamRouters(next: { readonly jev?: JevFactory | null; readonly leader?: LeaderRouter | null }): void {
  if (next.jev !== undefined) setJevFactory(next.jev);
  if (next.leader !== undefined) leaderRouter = next.leader ?? askLeader;
}

export async function sendPost(host: LoopHost, params: Params<"conversation.send">): Promise<Result<"conversation.send">> {
  const row = host.db.prepare("SELECT kind FROM conversations WHERE id = ?").get(params.conversation);
  if (row === undefined || text(row, "kind") !== "team" || stored(host.db, params.id)) return sendConversation(host, params);
  const posts = mapFor(inflight, host.db);
  const running = posts.get(params.id);
  if (running !== undefined) return running;
  const work = inOrder(host.db, params.conversation, async () => {
    if (stored(host.db, params.id)) return sendConversation(host, params);
    const facts = teamPostFacts(host.db, params.conversation, params.text, params.replyTo);
    const decision = await decideTeamRoute(
      host,
      params.conversation,
      routeInput(host, params.conversation, facts, params.text),
      facts,
      params.id,
    );
    return sendConversation(host, params, decision);
  });
  posts.set(params.id, work);
  try {
    return await work;
  } finally {
    posts.delete(params.id);
  }
}

export async function decideTeamRoute(
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  facts: TeamPostFacts,
  postId?: string,
): Promise<TeamSendDecision> {
  const jev = await askJev(host, teamId, input, postId);
  const fromJev = jev === null ? null : finish(jev, input);
  if (fromJev !== null) return { backend: "jev", roles: fromJev };
  const leader = await withTimeout(LEADER_TIMEOUT_MS, (signal) => leaderRouter(host, teamId, input, signal, postId));
  const fromLeader = leader === null ? null : finish(leader, input);
  if (fromLeader !== null) return { backend: "leader", roles: fromLeader };
  return { backend: "rules", roles: rulesRoles(facts) };
}

export function finish(picked: PickedRoles, input: TeamRouteInput): TeamAssignment[] | null {
  const ids = input.members.map((member) => member.id);
  const live = new Set(ids);
  const roles = new Map<string, TeamPostRole>();
  const named = input.named.filter((bot) => live.has(bot));
  const quoted = input.quotedAuthor !== null && live.has(input.quotedAuthor) ? [input.quotedAuthor] : [];
  const addressed = named.length > 0 ? named : quoted;
  if (addressed.length > 0) {
    for (const bot of addressed) roles.set(bot, "answer");
  } else if (picked.answer !== null && live.has(picked.answer)) {
    roles.set(picked.answer, "answer");
  }
  const directed = addressed.length > 0;
  const workers = directed ? [] : ids.filter((bot) => picked.work.includes(bot) && !roles.has(bot)).slice(0, WORK_CAP);
  for (const bot of workers) roles.set(bot, "work");
  const alertSet = new Set(directed ? [] : (picked.alert ?? []).filter((bot) => live.has(bot)));
  const readOrder: string[] = [];
  for (const bot of [...picked.read, ...(picked.alert ?? [])]) {
    if (live.has(bot) && !roles.has(bot) && !readOrder.includes(bot)) readOrder.push(bot);
  }
  const readers = readOrder.slice(0, READ_CAP);
  for (const bot of readers) roles.set(bot, "read");
  const answers = ids.filter((bot) => roles.get(bot) === "answer").map((bot): TeamAssignment => ({ bot, role: "answer" }));
  const workList = workers.map((bot): TeamAssignment => ({ bot, role: "work" }));
  if (answers.length === 0 && workList.length === 0) return null;
  const readList = readers.map((bot): TeamAssignment => ({ bot, role: "read", turn: alertSet.has(bot) }));
  return [...answers, ...workList, ...readList];
}

async function askJev(
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  postId: string | undefined,
): Promise<PickedRoles | null> {
  const key = await host.secrets.get(TYPESAFE_SECRET).catch(() => null);
  if (key === null || key.length === 0) return null;
  return withTimeout(JEV_TIMEOUT_MS, async (signal) => {
    let result: JevResult;
    try {
      result = await jevClient(key, host.fetch).ask(jevState(input), jevQuestions(input), signal);
    } catch (error) {
      if (refusedKey(error)) recordKeyCheck(host.db, key, "invalid", host.now());
      throw error;
    }
    recordKeyCheck(host.db, key, "ok", host.now());
    recordJevUsage(host, teamId, input, postId, result);
    return readJev(result.answers, input);
  });
}

function recordJevUsage(
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  postId: string | undefined,
  result: JevResult,
): void {
  if (result.usage.input === null && result.usage.output === null) return;
  recordModelUsage(
    host.db,
    {
      kind: "routing",
      bot: input.leader,
      conversation: teamId,
      ...(postId === undefined ? {} : { teamPost: postId }),
      account: TYPESAFE_ACCOUNT,
      model: result.model.length === 0 ? "jev" : result.model,
      wire: TYPESAFE_WIRE,
      at: host.now().toISOString(),
    },
    {
      input: result.usage.input ?? 0,
      output: result.usage.output ?? 0,
      cacheRead: null,
      cacheWrite: null,
    },
  );
}

function jevState(input: TeamRouteInput): JevState {
  return {
    post: input.post,
    thread: input.recent.map((line) => ({ author: line.author, text: line.text })),
    named: input.named.map((bot) => nameOf(input, bot)),
    quoted: input.quotedAuthor === null ? null : nameOf(input, input.quotedAuthor),
    members: input.members.map((member, index) => ({ key: `m${String(index)}`, name: member.name, scope: member.scope })),
  };
}

function jevQuestions(input: TeamRouteInput): Questions {
  const leader = nameOf(input, input.leader);
  const options: Record<string, string> = {};
  input.members.forEach((member, index) => {
    options[`m${String(index)}`] = member.name;
  });
  options[NONE] = "No member should answer";
  const questions: Questions = {
    answerer: choice(
      `Which member should answer this post in the thread? A follow-up goes to the member the person has been talking to. A post about one member's area goes to that member. Small talk, greetings and general questions go to the leader, ${leader}.`,
      options,
    ),
  };
  input.members.forEach((member, index) => {
    questions[`read_${String(index)}`] = noul(
      `Does the latest post change, contradict, or block a task ${member.name} is working on right now?`,
    );
    questions[`work_${String(index)}`] = noul(`Does this post give ${member.name} a task to do?`);
  });
  return questions;
}

function readJev(answers: Readonly<Record<string, JevAnswer>>, input: TeamRouteInput): PickedRoles | null {
  const picked = answers["answerer"];
  const label = picked?.choice;
  if (label === undefined) return null;
  const sure = (picked?.probabilities?.[label] ?? 0) >= ANSWER_THRESHOLD;
  if (!sure && input.named.length === 0) return null;
  const answer = !sure || label === NONE ? null : (input.members[Number(label.slice(1))]?.id ?? null);
  if (sure && label !== NONE && answer === null) return null;
  const score = (name: string): number => answers[name]?.noul ?? 0;
  const work = input.members
    .filter((_, index) => score(`work_${String(index)}`) >= WORK_THRESHOLD)
    .map((member) => member.id);
  const rankedReads = input.members
    .map((member, index) => ({ id: member.id, score: score(`read_${String(index)}`) }))
    .filter((entry) => entry.score >= READ_THRESHOLD)
    .sort((left, right) => right.score - left.score);
  const read = rankedReads.map((entry) => entry.id);
  const alert = rankedReads.filter((entry) => entry.score >= READ_TURN_THRESHOLD).map((entry) => entry.id);
  return { answer, work, read, alert };
}

const TEAM_ROUTE_TOOL: ModelTool = {
  name: "team_route",
  description: "Say which team members answer, work on, or only read the person's latest post.",
  parameters: {
    type: "object",
    properties: {
      answer: { type: ["string", "null"], description: "The id of the one member who replies in the thread, or null for none." },
      work: { type: "array", items: { type: "string" }, description: "Ids of members given a task to do by the post." },
      read: {
        type: "array",
        items: { type: "string" },
        description: "Ids of members whose own ongoing work the post changes, most affected first. Empty for most posts.",
      },
      alert: {
        type: "array",
        items: { type: "string" },
        description: "Readers whose work in progress the post contradicts or blocks and who need a turn now.",
      },
    },
    required: ["answer", "work", "read", "alert"],
    additionalProperties: false,
  },
};

const LEADER_SYSTEM = [
  "You lead a team of bots in a group chat with one person. Decide who handles the person's latest post.",
  "A follow-up goes to the member the person has been talking to, even when the post names nobody. A post about one member's area goes to that member. Small talk, greetings, and general questions go to the leader.",
  "When the post names members, only the named members answer. Else, when it replies to a member's message, only that member answers. In both cases no other member works or gets an alert; others may only read if the post affects their ongoing work.",
  "Usually one member answers. Add a member to work only when the post gives that member a task to do.",
  "Most posts have no reader. Small talk has no reader and no worker. Add a member to read only when the post changes, contradicts, or blocks a task that member is working on right now, most affected first, at most two.",
  "Add a reader to alert only when the post clearly contradicts or blocks its work in progress so it must check now.",
  "Call the team_route tool once with member ids. Do not write anything else.",
].join("\n");

function leaderPrompt(input: TeamRouteInput): string {
  const members = input.members.map((member) => `- ${member.name} (id ${member.id})${member.id === input.leader ? " — leader" : ""}\n${indent(member.scope)}`);
  const thread = input.recent.map((line) => `${line.author}: ${line.text}`);
  return [
    "Members:",
    ...members,
    "",
    "Recent thread, oldest first:",
    ...(thread.length === 0 ? ["(empty)"] : thread),
    "",
    `Named in the post: ${input.named.length === 0 ? "nobody" : input.named.map((bot) => nameOf(input, bot)).join(", ")}`,
    `Replying to a message by: ${input.quotedAuthor === null ? "nobody" : nameOf(input, input.quotedAuthor)}`,
    "",
    "Latest post:",
    input.post,
  ].join("\n");
}

async function askLeader(
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  signal: AbortSignal,
  postId?: string,
): Promise<PickedRoles | null> {
  const now = host.now();
  const entry = chainFor(host.db, teamId).find((item) => entrySkipReason(host.db, item, now) === null);
  if (entry === undefined) return null;
  const load = host.loadProvider ?? ((db, secrets, account) => providerAccountFor(db, secrets, account, { fetch: host.fetch, now }));
  const loaded = await load(host.db, host.secrets, entry.account);
  let called: string | null = null;
  const runTool = (call: { readonly name: string; readonly arguments: unknown }): Promise<AgentToolResult> => {
    if (call.name === TEAM_ROUTE_TOOL.name && called === null) called = JSON.stringify(call.arguments);
    return Promise.resolve({ text: "routed", isError: false });
  };
  for await (const event of meteredStream(
    {
      db: host.db,
      now: host.now,
      kind: "routing",
      bot: input.leader,
      conversation: teamId,
      ...(postId === undefined ? {} : { teamPost: postId }),
    },
    loaded,
    {
      model: entry.model,
      system: LEADER_SYSTEM,
      messages: [{ role: "user", text: leaderPrompt(input) }],
      tools: [TEAM_ROUTE_TOOL],
      maxTokens: 400,
      signal,
    },
    { fetch: host.fetch, runTool },
  )) {
    if (signal.aborted) return null;
    if (event.type === "tool_call" && event.call.name === TEAM_ROUTE_TOOL.name && called === null) called = event.call.arguments;
  }
  if (called === null) return null;
  const parsed = parsePicked(called);
  if (parsed === null || hasUnknownMember(parsed, input)) return null;
  return parsed;
}

function hasUnknownMember(picked: PickedRoles, input: TeamRouteInput): boolean {
  const live = new Set(input.members.map((member) => member.id));
  if (picked.answer !== null && !live.has(picked.answer)) return true;
  return [...picked.work, ...picked.read, ...(picked.alert ?? [])].some((bot) => !live.has(bot));
}

function parsePicked(raw: string): PickedRoles | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const ids = (list: unknown): string[] | null =>
    Array.isArray(list) && list.every((item) => typeof item === "string") ? list : null;
  const answer = record["answer"];
  const work = ids(record["work"] ?? []);
  const read = ids(record["read"] ?? []);
  const alert = ids(record["alert"] ?? []);
  if ((answer !== null && typeof answer !== "string") || work === null || read === null || alert === null) return null;
  return { answer: answer ?? null, work, read, alert };
}

function routeInput(host: LoopHost, teamId: string, facts: TeamPostFacts, post: string): TeamRouteInput {
  return {
    post: clip(post, POST_LIMIT),
    leader: facts.leader,
    members: facts.roster.map((member) => ({ id: member.id, name: member.name, scope: scopeOf(host, member.id, member.name) })),
    named: facts.named,
    quotedAuthor: facts.author?.botId ?? null,
    recent: recentLines(host.db, teamId),
  };
}

function scopeOf(host: LoopHost, botId: string, name: string): string {
  if (host.dataDir === undefined) return name;
  const instructions = readTurnSources(host.dataDir, botId).instructions;
  return clip(soulScope(host.dataDir, botId, name, instructions), SCOPE_LIMIT);
}

function recentLines(db: DatabaseSync, teamId: string): RouteLine[] {
  return db
    .prepare(
      `SELECT messages.text AS text, messages.kind AS kind, bots.name AS author FROM messages
       JOIN conversations ON conversations.id = messages.conversation_id
       LEFT JOIN bots ON bots.id = messages.author_bot_id
       WHERE messages.replaced_by IS NULL
         AND ((messages.conversation_id = ? AND messages.kind IN ('user', 'assistant'))
           OR (conversations.kind = 'seat' AND conversations.team_id = ? AND messages.kind = 'assistant'))
       ORDER BY messages.created_at DESC, messages.seq DESC
       LIMIT ?`,
    )
    .all(teamId, teamId, RECENT_LIMIT)
    .reverse()
    .map((row) => ({
      author: text(row, "kind") === "user" ? "person" : (textOrNull(row, "author") ?? "a bot"),
      text: clip(textOrNull(row, "text") ?? "", LINE_LIMIT),
    }));
}

export function rerouteTeamPost(host: LoopHost, params: Params<"team.reroute">): TeamRoute {
  const result = withTransaction(host.db, () => {
    const row = host.db
      .prepare("SELECT conversation_id, text, data FROM messages WHERE id = ? AND kind = 'user'")
      .get(params.post);
    if (row === undefined) throw new MethodError("not_found", `no team post ${params.post}`);
    const data = JSON.parse(text(row, "data")) as Record<string, unknown>;
    const parsed = parse(teamRoute, data["teamRoute"]);
    if (!parsed.ok) throw new MethodError("not_found", `message ${params.post} is not a routed team post`);
    const route = parsed.value;
    const teamId = text(row, "conversation_id");
    const facts = teamPostFacts(host.db, teamId, text(row, "text"), undefined);
    if (!facts.roster.some((member) => member.id === params.bot)) {
      throw new MethodError("invalid_params", `${params.bot} is not a member of this team`);
    }
    if (route.roles.some((item) => item.bot === params.bot && item.role === "answer")) return { route, launches: [] as string[] };
    const now = host.now().toISOString();
    const roles = [
      { bot: params.bot, role: "answer" as const },
      ...route.roles.filter((item) => item.bot !== params.bot).map((item) => (item.role === "answer" ? { ...item, role: "read" as const } : item)),
    ];
    const next: TeamRoute = { ...route, roles, corrections: [...(route.corrections ?? []), { bot: params.bot, at: now }] };
    host.db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify({ ...data, teamRoute: next }), params.post);
    appendEvent(host.db, { type: "message", ref: params.post, createdAt: now });
    const seat = seatOf(host.db, teamId, params.bot, now);
    return { route: next, launches: deliverTeamAnswer(host, { conversationId: seat, team: { conversation: teamId, post: params.post }, text: text(row, "text") }) };
  });
  for (const turnId of result.launches) launchHeld(host, turnId);
  host.hub.flush();
  return result.route;
}

function stored(db: DatabaseSync, messageId: string): boolean {
  return db.prepare("SELECT 1 FROM messages WHERE id = ?").get(messageId) !== undefined;
}

function inOrder<T>(db: DatabaseSync, key: string, work: () => Promise<T>): Promise<T> {
  const chains = mapFor(queues, db);
  const previous = chains.get(key) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.catch(() => undefined);
  chains.set(key, settled);
  void settled.then(() => {
    if (chains.get(key) === settled) chains.delete(key);
  });
  return next;
}

function mapFor<V>(map: WeakMap<DatabaseSync, Map<string, V>>, db: DatabaseSync): Map<string, V> {
  const found = map.get(db);
  if (found !== undefined) return found;
  const created = new Map<string, V>();
  map.set(db, created);
  return created;
}

async function withTimeout<T>(ms: number, work: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ms);
    timer.unref();
  });
  try {
    return await Promise.race([work(controller.signal).catch(() => null), expired]);
  } finally {
    clearTimeout(timer);
  }
}

function nameOf(input: TeamRouteInput, botId: string): string {
  return input.members.find((member) => member.id === botId)?.name ?? botId;
}

function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}

function indent(value: string): string {
  return value
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}
