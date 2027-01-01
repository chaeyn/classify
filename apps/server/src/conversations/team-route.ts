import type { DatabaseSync } from "node:sqlite";
import { choice, noul, type JsonValue, type Questions } from "@typesafe-ai/sdk";
import type { Params, Result, TeamPostRole, TeamRoute, TeamRouteLogContext, TeamRouteLogRow, TeamRouteRouting } from "@chaeyn/classify-protocol";
import type { TeamPlanSeed, TeamPlanStepSeed } from "../loop/engine.js";
import { parse, teamRoute } from "@chaeyn/classify-protocol";
import { providerAccountFor, type AccountLog } from "../accounts/accounts.js";
import { readTurnSources } from "../bots/files.js";
import { readSoulSnapshot, soulScope } from "../bots/soul.js";
import { appendEvent, newestSeq, withTransaction } from "../db/database.js";
import { jsonOrNull, text, textOrNull } from "../db/rows.js";
import { chainFor, entrySkipReason } from "../loop/fallback.js";
import { deliverTeamAnswer, launchHeld, markTeamHandoff, markTurnBotContact, sendConversation, type LoopHost, type TeamSendDecision } from "../loop/engine.js";
import { bodyWithComments } from "./comments.js";
import { commentsOf } from "./messages.js";
import { contentWords, followsUp, patternKeywords, routingTerms, ruleMatchScore, similarity, stripped } from "../memory/routing-match.js";
import { learnFromCorrection, readRoutingForRouter } from "../memory/team-routing.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { redactStoredText } from "../tools/redact.js";
import { sendTodoPhrase } from "../todos/chat.js";
import type { AgentToolResult, ModelTool } from "../providers/index.js";
import { meteredStream, recordModelUsage } from "../usage/model-usage.js";
import {
  attachmentsOf,
  findActivePlan,
  planCommand,
  replacePlanBot,
  resumePlan,
  stopPlan,
  storePlanPost,
  TEAM_PLAN_PAUSED_TTL_MS,
  type ActivePlan,
  type PlanCommand,
} from "./team-plan.js";

import {
  clipHeadTail,
  quotePrefix,
  recentTeamLines,
  rulesRoles,
  seatOf,
  teamPostFacts,
  teamRoster,
  teamThreadBlock,
  TEAM_ROUTING_THREAD_LIMIT,
  TEAM_ROUTING_THREAD_LINE_LIMIT,
  type TeamAssignment,
  type TeamPostFacts,
  type TeamRosterMember,
} from "./teams.js";
import { onOutOfScopeAnswer, type OutOfScopeAnswer, type OutOfScopeOutcome } from "./team-recovery.js";
import { recordTeamRouteCorrection, recordTeamRouteLog, latestTeamRouteLogRow, readTeamRouteLogPost, type RouteLogAttempt } from "./team-route-log.js";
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
const ANSWER_FLOOR = 0.5;
const ANSWER_MARGIN = 0.2;
const ORDER_THRESHOLD = 0.6;
const WORK_THRESHOLD = 0.7;
const SCOPE_THRESHOLD = 0.7;
const READ_THRESHOLD = 0.7;
const READ_TURN_THRESHOLD = 0.85;
const TYPESAFE_ACCOUNT = "typesafe";
const TYPESAFE_WIRE = "typesafe";
const WORK_CAP = 3;
const READ_CAP = 2;
const RECENT_LIMIT = TEAM_ROUTING_THREAD_LIMIT;
const LINE_LIMIT = TEAM_ROUTING_THREAD_LINE_LIMIT;
const QUOTED_TEXT_LIMIT = 400;
const POST_LIMIT = 2000;
const SCOPE_LIMIT = 600;
const ONGOING_LIMIT = 200;
const RUN_TITLE_LIMIT = 60;
const RUN_STATUS_LIMIT = 100;
const RUN_LIMIT = 2;
const WORK_LIMIT = 480;
const LAST_MESSAGE_LIMIT = 200;
const NONE = "none";
const RE_MENTION_WINDOW_MS = 5 * 60 * 1000;
const RE_MENTION_REPLY_WINDOW_MS = 30 * 60 * 1000;
const REPEAT_SIMILARITY = 0.6;
const HANDOFF_KEY_LIMIT = 256;
const WORK_CONCEPT_RELEASE = "::release";
const WORK_CONCEPT_UI = "::ui";
const WORK_CONCEPT_APP = "::app";
const HANGUL_CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]/;

const WORK_SYNONYMS = new Map<string, string>();
for (const [canonical, forms] of [
  ["build", "build builds building built rebuild rebuilds rebuilt compile compiles compiling compiled bundle bundles bundling bundled"],
  ["release", "release releases released releasing deploy deploys deployed deploying deployment deployments ship ships shipped shipping publish publishes published publishing rollout rollouts tag tags tagging"],
  ["beta", "beta betas"],
  ["stable", "stable stables"],
  ["ui", "ui ux interface interfaces"],
  ["screen", "screen screens"],
  ["display", "display displays"],
  ["layout", "layout layouts"],
  ["visual", "visual visuals"],
  ["style", "style styles styling css"],
  ["theme", "theme themes"],
  ["color", "color colors colour colours"],
  ["button", "button buttons"],
  ["dialog", "dialog dialogs"],
  ["modal", "modal modals"],
  ["sidebar", "sidebar sidebars"],
  ["panel", "panel panels"],
  ["window", "window windows"],
  ["menu", "menu menus"],
  ["page", "page pages"],
  ["icon", "icon icons"],
  ["font", "font fonts"],
  ["typography", "typography"],
  ["spacing", "spacing"],
  ["padding", "padding"],
  ["margin", "margin"],
  ["responsive", "responsive"],
  ["polish", "polish polished"],
  ["bug", "bug bugs"],
  ["text", "text texts"],
  ["screenshot", "screenshot screenshots"],
  ["card", "card cards"],
  ["onboarding", "onboarding"],
  ["flow", "flow flows"],
  ["mobile", "mobile"],
  ["implement", "implement implements implemented implementing implementation implementations"],
  ["feature", "feature features"],
  ["app", "app apps application applications"],
  ["behavior", "behavior behaviors behaviour behaviours"],
  ["worker", "worker workers"],
  ["fix", "fix fixes fixed fixing"],
  ["change", "change changes changed changing"],
  ["update", "update updates updated updating"],
  ["add", "add adds added adding"],
  ["edit", "edit edits edited editing"],
  ["modify", "modify modifies modified modifying"],
  ["adjust", "adjust adjusts adjusted adjusting"],
  ["improve", "improve improves improved improving"],
  ["remove", "remove removes removed removing"],
  ["move", "move moves moved moving"],
  ["resize", "resize resizes resized resizing"],
  ["create", "create creates created creating"],
  ["make", "make makes made making"],
  ["design", "design designs designed designing"],
  ["write", "write writes writing wrote written"],
  ["run", "run runs running ran"],
  ["start", "start starts started starting"],
  ["hold", "hold holds held holding"],
  ["cut", "cut cuts cutting"],
  ["upload", "upload uploads uploaded uploading"],
  ["audit", "audit audits"],
  ["test", "test tests testing"],
] as const) {
  for (const form of forms.split(" ")) WORK_SYNONYMS.set(form, canonical);
}

const KOREAN_WORK_SYNONYMS: readonly (readonly [string, string])[] = [
  ["빌드", "build"],
  ["컴파일", "build"],
  ["릴리즈", "release"],
  ["릴리스", "release"],
  ["배포", "release"],
  ["출시", "release"],
  ["출고", "release"],
  ["베타", "beta"],
  ["스테이블", "stable"],
  ["화면", "screen"],
  ["디스플레이", "display"],
  ["레이아웃", "layout"],
  ["버튼", "button"],
  ["대화상자", "dialog"],
  ["모달", "modal"],
  ["사이드바", "sidebar"],
  ["패널", "panel"],
  ["메뉴", "menu"],
  ["페이지", "page"],
  ["아이콘", "icon"],
  ["폰트", "font"],
  ["테마", "theme"],
  ["색상", "color"],
  ["스타일", "style"],
  ["버그", "bug"],
  ["표시", "display"],
  ["글자", "text"],
  ["텍스트", "text"],
  ["스크린샷", "screenshot"],
  ["사진", "screenshot"],
  ["카드", "card"],
  ["온보딩", "onboarding"],
  ["흐름", "flow"],
  ["모바일", "mobile"],
  ["정렬", "layout"],
  ["배치", "layout"],
  ["여백", "spacing"],
  ["간격", "spacing"],
  ["앱", "app"],
  ["구현", "implement"],
  ["기능", "feature"],
  ["동작", "behavior"],
  ["행동", "behavior"],
  ["워커", "worker"],
  ["작업자", "worker"],
  ["수정", "fix"],
  ["고쳐", "fix"],
  ["고치", "fix"],
  ["변경", "change"],
  ["바꿔", "change"],
  ["바꾸", "change"],
  ["업데이트", "update"],
  ["추가", "add"],
  ["삭제", "remove"],
  ["제거", "remove"],
  ["개선", "improve"],
  ["조정", "adjust"],
];

const RELEASE_WORK_TOKENS = new Set(["build", "release", "beta", "stable"]);
const UI_WORK_TOKENS = new Set([
  "ui",
  "screen",
  "display",
  "layout",
  "text",
  "screenshot",
  "card",
  "onboarding",
  "flow",
  "visual",
  "style",
  "theme",
  "color",
  "button",
  "dialog",
  "modal",
  "sidebar",
  "panel",
  "window",
  "menu",
  "page",
  "icon",
  "font",
  "typography",
  "spacing",
  "padding",
  "margin",
  "responsive",
  "polish",
]);
const APP_WORK_TOKENS = new Set(["app", "mobile"]);
const WORK_DOMAIN_TOKENS = new Set([...RELEASE_WORK_TOKENS, ...UI_WORK_TOKENS, ...APP_WORK_TOKENS, "bug"]);
const WORK_HIGH_TOKENS = new Set([...WORK_DOMAIN_TOKENS, "mobile"]);
const WORK_EN_REQUEST =
  /(?:^|[\s,.!?])(?:please|can|could|would|will|should|let'?s|let us|need to|have to|must|go ahead|ready to|time to)\s+(?:you\s+)?(?:build|rebuild|compile|release|deploy|ship|publish|cut|hold|implement|change|update|fix|add|edit|modify|redesign|adjust|polish|improve|make|move|resize|remove|rewrite|support|start|run|create|upload|do|push)\b/i;
const WORK_IMPERATIVE =
  /^(?:please\s+)?(?:build|rebuild|compile|release|deploy|ship|publish|cut|hold|implement|change|update|fix|add|edit|modify|redesign|adjust|polish|improve|make|move|resize|remove|rewrite|support|start|run|create|upload)\b/i;
const WORK_KO_REQUEST =
  /(?:해줘|해줄래|해봐|하자|해보자|해라|해주세요|할래|해볼래|해도\s*돼|부탁|주세요|줘|넣자|추천|기준|올리|만들|고쳐|(?<!재발|이상|동작|가능|불안정|안\s|못\s)해(?=\s|[.!~]|$))/;

type RouteHost = LoopHost & { readonly log?: AccountLog };

interface RouteLastMessage {
  readonly text: string;
  readonly ago: string;
}

export interface RouteMember {
  readonly id: string;
  readonly name: string;
  readonly scope: string;
  readonly currentWork?: string;
  readonly lastMessage?: RouteLastMessage;
}

export interface RouteLine {
  readonly author: string;
  readonly text: string;
  readonly botId?: string | null;
}

interface RouteChoiceOption {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
}

interface RouteChoiceCard {
  readonly asker: string | null;
  readonly askerName?: string;
  readonly pending: boolean;
  readonly question: string;
  readonly options: readonly RouteChoiceOption[];
}

interface RouteComment {
  readonly author: string | null;
  readonly authorName: string | null;
  readonly quote: string;
  readonly comment: string;
}

export interface TeamRouteInput {
  readonly post: string;
  readonly leader: string;
  readonly members: readonly RouteMember[];
  readonly named: readonly string[];
  readonly quotedAuthor: string | null;
  readonly quotedAuthorName: string | null;
  readonly quotedText: string | null;
  readonly comments: readonly RouteComment[];
  readonly recent: readonly RouteLine[];
  readonly routing?: TeamRouteRouting;
  readonly choices?: readonly RouteChoiceCard[];
}

interface PickedRoles {
  readonly answer: string | null;
  readonly work: readonly string[];
  readonly read: readonly string[];
  readonly alert?: readonly string[];
  readonly inScope?: readonly string[];
  readonly after?: Readonly<Record<string, string | null>>;
  readonly afterSure?: Readonly<Record<string, boolean>>;
}

interface LeaderTry {
  readonly picked: PickedRoles | null;
  readonly model: string;
  readonly response: unknown;
}

interface JevTry {
  readonly status: "reply" | "failed" | "timedOut";
  readonly picked: PickedRoles | null;
  readonly model: string | null;
  readonly response: unknown;
  readonly latencyMs: number;
  readonly at: string;
}

type TimedResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "timedOut" };

type LeaderRouter = (
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  signal: AbortSignal,
  postId?: string,
  onModel?: (model: string) => void,
) => Promise<LeaderTry | null>;

let leaderRouter: LeaderRouter = askLeader;
const queues = new WeakMap<DatabaseSync, Map<string, Promise<unknown>>>();
const inflight = new WeakMap<DatabaseSync, Map<string, Promise<Result<"conversation.send">>>>();
const handoffKeys = new WeakMap<DatabaseSync, Map<string, TeamRoute>>();

export function setTeamRouters(next: { readonly jev?: JevFactory | null; readonly leader?: LeaderRouter | null }): void {
  if (next.jev !== undefined) setJevFactory(next.jev);
  if (next.leader !== undefined) leaderRouter = next.leader ?? askLeader;
}

export async function sendPost(host: RouteHost, params: Params<"conversation.send">): Promise<Result<"conversation.send">> {
  const todo = sendTodoPhrase(host, params);
  if (todo !== null) return todo;
  const row = host.db.prepare("SELECT kind FROM conversations WHERE id = ?").get(params.conversation);
  if (row === undefined || text(row, "kind") !== "team" || stored(host.db, params.id)) return sendConversation(host, params);
  const posts = mapFor(inflight, host.db);
  const running = posts.get(params.id);
  if (running !== undefined) return running;
  const work = inOrder(host.db, params.conversation, async () => {
    if (stored(host.db, params.id)) return sendConversation(host, params);
    const facts = teamPostFacts(
      host.db,
      params.conversation,
      params.text,
      params.replyTo,
      params.comments,
      (params.attachments?.length ?? 0) > 0,
    );
    const active: ActivePlan | null = findActivePlan(host.db, params.conversation);
    if (active !== null) {
      const command: PlanCommand | null = planCommand(params.text);
      if (command?.kind === "stop") {
        storePlanPost(host, params, active.postId, facts.comments);
        const stopped = stopPlan(host, params.conversation, active.postId);
        host.hub.flush();
        return { message: params.id, turn: stopped.turn };
      }
      if (command?.kind === "replace") {
        const from = resolveMember(facts.roster, command.from);
        const to = resolveMember(facts.roster, command.to);
        if (from !== null && to !== null && from !== to) {
          const replaced = replacePlanBot(host, params.conversation, active.postId, from, to);
          if (replaced !== null) {
            storePlanPost(host, params, active.postId, facts.comments);
            host.hub.flush();
            return { message: params.id, turn: replaced.turn };
          }
        }
      }
      if (active.plan.state === "paused") {
        const action = pausedPlanAction(host, active, facts, params);
        if (action === "expire") {
          stopPlan(host, params.conversation, active.postId);
          host.hub.flush();
        } else if (action === "resume") {
          storePlanPost(host, params, active.postId, facts.comments);
          const resumed = resumePlan(
            host,
            params.conversation,
            active.postId,
            bodyWithComments(facts.comments, params.text),
            params.id,
          );
          host.hub.flush();
          return { message: params.id, turn: resumed.turn };
        }
      }
    }
    const classifying = { active: false };
    try {
      const decision = await decideTeamRoute(
        host,
        params.conversation,
        routeInput(host, params.conversation, facts, params.text),
        facts,
        params.id,
        () => {
          classifying.active = true;
          noteClassifying(host, params.conversation, params.id, facts.leader);
        },
      );
      const result = sendConversation(host, params, decision);
      try {
        recordReMention(host, params, facts);
      } catch (error) {
        host.log?.("error", "team re-mention", {
          team: params.conversation,
          error: error instanceof Error ? error.name : "Error",
        });
      }
      return result;
    } finally {
      if (classifying.active) noteClassifying(host, params.conversation, params.id, null);
    }
  });
  posts.set(params.id, work);
  try {
    return await work;
  } finally {
    posts.delete(params.id);
  }
}

type PausedPlanAction = "resume" | "route" | "expire";

function pausedPlanAction(
  host: RouteHost,
  active: ActivePlan,
  facts: TeamPostFacts,
  params: Params<"conversation.send">,
): PausedPlanAction {
  const pausedAt = active.plan.pausedAt;
  const at = pausedAt === undefined ? NaN : Date.parse(pausedAt);
  const expired = !Number.isFinite(at) || host.now().getTime() - at > TEAM_PLAN_PAUSED_TTL_MS;
  if (expired || (params.attachments?.length ?? 0) > 0) return "expire";
  if (facts.named.length > 0) return "route";
  if (params.replyTo !== undefined) {
    return repliesToPlanQuestion(host.db, active, params.replyTo) ? "resume" : "route";
  }
  return "resume";
}

function repliesToPlanQuestion(db: DatabaseSync, active: ActivePlan, replyTo: string): boolean {
  if (replyTo === active.postId) return true;
  const quoted = db.prepare("SELECT turn_id FROM messages WHERE id = ?").get(replyTo);
  const turnId = quoted === undefined ? null : textOrNull(quoted, "turn_id");
  if (turnId === null) return false;
  if (active.plan.askTurn !== undefined && turnId === active.plan.askTurn) return true;
  return active.plan.steps.some((step) => step.state === "blocked" && step.turn === turnId);
}

function noteClassifying(host: RouteHost, teamId: string, post: string, bot: string | null): void {
  host.hub.pass({
    event: "team.classifying",
    seq: newestSeq(host.db),
    data: { conversation: teamId, post, bot },
  });
}

export async function decideTeamRoute(
  host: RouteHost,
  teamId: string,
  input: TeamRouteInput,
  facts: TeamPostFacts,
  postId?: string,
  onLeaderStart?: () => void,
): Promise<TeamSendDecision> {
  const startedAt = host.now().toISOString();
  const attempts: RouteLogAttempt[] = [];
  const decision = (chosen: TeamSendDecision): TeamSendDecision => {
    if (postId !== undefined) {
      recordTeamRouteLog(host.db, {
        conversation: teamId,
        post: postId,
        context: logContext(input),
        attempts,
        backend: chosen.backend,
        roles: chosen.roles.map(({ bot, role }) => ({ bot, role })),
        createdAt: startedAt,
      });
    }
    return chosen;
  };

  const addressed =
    facts.author !== null ||
    facts.commentMembers.length > 0 ||
    facts.named.some((bot) => bot !== facts.author?.botId);
  const matched = addressed ? null : matchRouting(input);

  const jev = await askJev(host, teamId, input, postId);
  if (jev !== null) {
    const fromJev = jev.status === "reply" && jev.picked !== null ? finish(jev.picked, input) : null;
    attempts.push({
      backend: "jev",
      model: jev.model,
      response: jev.response,
      latencyMs: jev.latencyMs,
      outcome: jev.status === "failed" ? "failed" : jev.status === "timedOut" ? "timed out" : fromJev === null ? "unsure" : "used",
      at: jev.at,
    });
    if (fromJev !== null && jev.picked !== null) {
      const fixed = adjustRoute(input, jev.picked, fromJev, matched !== null);
      const plan = await planFor(host, teamId, input, fixed.picked, fixed.roles, "jev", postId);
      return decision({ backend: "jev", roles: fixed.roles, ...(plan === undefined ? {} : { plan }) });
    }
  }

  onLeaderStart?.();
  const leaderAt = host.now().toISOString();
  const leaderStarted = performance.now();
  let leaderModel: string | null = null;
  const leaderResult = await timed(LEADER_TIMEOUT_MS, (signal) =>
    leaderRouter(host, teamId, input, signal, postId, (model) => {
      leaderModel = model;
    }),
  );
  const leaderLatency = elapsed(leaderStarted);
  if (leaderResult.kind === "timedOut" || leaderResult.kind === "failed") {
    const outcome = leaderResult.kind === "timedOut" ? "timed out" : "failed";
    const reason =
      leaderResult.kind === "timedOut"
        ? `leader routing timed out after ${String(LEADER_TIMEOUT_MS)} ms`
        : `leader router failed: ${leaderResult.reason}`;
    attempts.push({
      backend: "leader",
      model: leaderModel,
      response: null,
      latencyMs: leaderLatency,
      outcome,
      at: leaderAt,
    });
    logLeaderFailure(host, teamId, postId, { outcome, reason, model: leaderModel, latencyMs: leaderLatency });
  } else if (leaderResult.value !== null) {
    const leader = leaderResult.value;
    const fromLeader = leader.picked === null ? null : finish(leader.picked, input);
    const outcome = leader.picked === null ? "failed" : fromLeader === null ? "unsure" : "used";
    attempts.push({
      backend: "leader",
      model: leader.model,
      response: leader.response,
      latencyMs: leaderLatency,
      outcome,
      at: leaderAt,
    });
    if (fromLeader !== null && leader.picked !== null) {
      const fixed = adjustRoute(input, leader.picked, fromLeader, matched !== null);
      const plan = await planFor(host, teamId, input, fixed.picked, fixed.roles, "leader", postId);
      return decision({ backend: "leader", roles: fixed.roles, ...(plan === undefined ? {} : { plan }) });
    }
    logLeaderFailure(host, teamId, postId, {
      outcome,
      reason: leader.picked === null ? "the leader made no valid team_route call" : "the leader route had no answer or work",
      model: leader.model,
      latencyMs: leaderLatency,
    });
  } else {
    logLeaderFailure(host, teamId, postId, {
      outcome: "failed",
      reason: "no usable leader model",
      model: leaderModel,
      latencyMs: leaderLatency,
    });
  }

  const rules = matched === null ? rulesRoles(facts) : [{ bot: matched.bot, role: "answer" as const }];
  const fixed = adjustRoute(input, null, rules, matched !== null);
  const plan = await planFor(host, teamId, input, fixed.picked, fixed.roles, "rules", postId);
  attempts.push({
    backend: "rules",
    model: null,
    response: matched === null ? null : matched,
    latencyMs: 0,
    outcome: "used",
    at: host.now().toISOString(),
  });
  return decision({ backend: "rules", roles: fixed.roles, ...(plan === undefined ? {} : { plan }) });
}

function logLeaderFailure(
  host: RouteHost,
  teamId: string,
  postId: string | undefined,
  failure: {
    readonly outcome: string;
    readonly reason: string;
    readonly model: string | null;
    readonly latencyMs: number;
  },
): void {
  host.log?.("error", "team route leader", {
    team: teamId,
    ...(postId === undefined ? {} : { post: postId }),
    outcome: failure.outcome,
    reason: failure.reason,
    latencyMs: String(failure.latencyMs),
    ...(failure.model === null ? {} : { model: failure.model }),
  });
}

type RoutingMatch = { readonly matched: "rule" | "correction"; readonly about: string; readonly bot: string };

function matchRouting(input: TeamRouteInput): RoutingMatch | null {
  const live = new Set(input.members.map((member) => member.id));
  const pick = (
    candidates: readonly { readonly about: string; readonly bot: string }[],
    kind: "rule" | "correction",
  ): RoutingMatch | null => {
    let best: (RoutingMatch & { readonly ratio: number; readonly shared: number }) | null = null;
    for (const candidate of candidates) {
      if (!live.has(candidate.bot)) continue;
      const score = ruleMatchScore(candidate.about, askText(input), input.members);
      if (score === null) continue;
      if (
        best === null ||
        score.ratio > best.ratio ||
        (score.ratio === best.ratio && score.shared > best.shared)
      ) {
        best = { matched: kind, about: candidate.about, bot: candidate.bot, ratio: score.ratio, shared: score.shared };
      }
    }
    return best === null ? null : { matched: best.matched, about: best.about, bot: best.bot };
  };
  const fromRules = pick(input.routing?.rules ?? [], "rule");
  if (fromRules !== null) return fromRules;
  const corrections = (input.routing?.corrections ?? []).map((item) => ({ about: item.post, bot: item.bot }));
  return pick(corrections, "correction");
}

function logContext(input: TeamRouteInput): TeamRouteLogContext {
  return {
    post: input.post,
    leader: input.leader,
    members: input.members,
    named: input.named,
    quotedAuthor: input.quotedAuthor,
    quotedAuthorName: input.quotedAuthorName,
    quotedText: input.quotedText,
    ...(input.comments.length === 0
      ? {}
      : {
          comments: input.comments.map((entry) => ({
            author: entry.author,
            authorName: entry.authorName,
            quote: entry.quote,
            comment: entry.comment,
          })),
        }),
    recent: input.recent.map((line) => ({ author: line.author, text: line.text })),
    ...(input.routing === undefined ? {} : { routing: input.routing }),
  };
}

function askText(input: TeamRouteInput): string {
  if (input.post.trim().length > 0) return input.post;
  return input.comments
    .map((entry) => (entry.comment.trim().length > 0 ? entry.comment : entry.quote).trim())
    .filter((part) => part.length > 0)
    .join("\n");
}

interface ChoiceSelection {
  readonly card: RouteChoiceCard;
  readonly option: RouteChoiceOption;
}

interface ScopeProfile {
  readonly member: RouteMember;
  readonly inScope: ReadonlySet<string>;
  readonly outOfScope: ReadonlySet<string>;
}

interface RankedMember {
  readonly member: RouteMember;
  readonly score: number;
  readonly order: number;
}

function routingChoices(input: TeamRouteInput): RouteChoiceCard[] {
  if (input.choices !== undefined) return [...input.choices].filter((card) => card.pending).reverse();
  const cards: RouteChoiceCard[] = [];
  for (const line of input.recent) {
    if (!line.author.endsWith(" (choice)")) continue;
    const parsed = parseChoiceLine(line.author, line.text, input.members);
    if (parsed !== null) cards.push(parsed);
  }
  return cards.reverse();
}

function parseChoiceLine(author: string, text: string, members: readonly RouteMember[]): RouteChoiceCard | null {
  const askerName = author.slice(0, -" (choice)".length).trim();
  const options: RouteChoiceOption[] = [];
  for (const row of text.split("\n")) {
    const match = /^([A-F])\.\s+(.+)$/.exec(row.trim());
    if (match === null) continue;
    const key = match[1] ?? "";
    const body = match[2] ?? "";
    const dash = body.indexOf(" — ");
    const label = (dash < 0 ? body : body.slice(0, dash)).trim();
    const description = dash < 0 ? "" : body.slice(dash + 3).trim();
    if (label.length === 0) continue;
    options.push({ key, label, ...(description.length === 0 ? {} : { description }) });
  }
  if (options.length < 2) return null;
  return {
    asker: memberIdByName(members, askerName),
    askerName,
    pending: true,
    question: "",
    options,
  };
}

function memberIdByName(members: readonly { readonly id: string; readonly name: string }[], name: string): string | null {
  const wanted = name.trim().toLowerCase();
  if (wanted.length === 0) return null;
  return members.find((member) => member.name.trim().toLowerCase() === wanted)?.id ?? null;
}

function askerOf(card: RouteChoiceCard, input: TeamRouteInput): string | null {
  if (card.asker !== null && input.members.some((member) => member.id === card.asker)) return card.asker;
  if (card.askerName !== undefined) return memberIdByName(input.members, card.askerName);
  return null;
}

function selectChoice(input: TeamRouteInput): ChoiceSelection | null {
  for (const card of routingChoices(input)) {
    const option = matchChoiceOption(askText(input), card.options);
    if (option !== null) return { card, option };
  }
  return null;
}

function matchChoiceOption(post: string, options: readonly RouteChoiceOption[]): RouteChoiceOption | null {
  const byKey = firstChoiceKey(post);
  if (byKey !== null) {
    const option = options.find((item) => item.key.toUpperCase() === byKey);
    if (option !== undefined) return option;
  }
  const number = firstChoiceNumber(post);
  if (number !== null) {
    const option = options[number - 1];
    if (option !== undefined) return option;
  }
  return matchOptionLabel(post, options);
}

function firstChoiceKey(post: string): string | null {
  const patterns = [
    /\boption\s+([A-F])\b/i,
    /^\s*([A-F])(?:\s*번)?(?:\s*(?:으로|로))?(?=\s*(?:[,.:)-]|$))/,
    /\b([A-F])\s*번/,
    /\b(?:go with|choose|pick|select)\s+([A-F])\b/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(post);
    if (match !== null && match[1] !== undefined) return match[1].toUpperCase();
  }
  return null;
}

function firstChoiceNumber(post: string): number | null {
  const patterns = [
    /\boption\s+(\d{1,2})\b/i,
    /\b(\d{1,2})\s*번/,
    /^\s*(\d{1,2})(?:\s*(?:번(?:\s*(?:으로|로))?|으로|로))?(?:\s*(?:please|주세요|해줘|해줄래|할래|할게))?\s*[.!?~]*$/i,
    /^\s*(\d{1,2})\s*[,.:)-]/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(post);
    if (match === null || match[1] === undefined) continue;
    const value = Number(match[1]);
    if (Number.isInteger(value) && value >= 1 && value <= 6) return value;
  }
  return null;
}

function matchOptionLabel(post: string, options: readonly RouteChoiceOption[]): RouteChoiceOption | null {
  const normalized = normalizePhrase(post);
  const byLength = [...options].sort((left, right) => right.label.length - left.label.length);
  for (const option of byLength) {
    const label = normalizePhrase(option.label);
    if (label.length === 0) continue;
    if (normalized === label) return option;
    if (label.length >= 2 && containsPhrase(normalized, label)) return option;
  }
  return null;
}

function normalizePhrase(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function containsPhrase(text: string, phrase: string): boolean {
  if (HANGUL_CJK.test(phrase)) return text.includes(phrase);
  const escaped = escapeRegExp(phrase);
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, "u").test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function optionText(option: RouteChoiceOption): string {
  const description = option.description?.trim() ?? "";
  return description.length === 0 ? option.label : `${option.label} ${description}`;
}

function resolveChoiceTarget(selection: ChoiceSelection, input: TeamRouteInput): string | null {
  const asker = askerOf(selection.card, input);
  const candidates = input.members.filter((member) => member.id !== asker);
  if (candidates.length === 0) return null;
  const text = optionText(selection.option);
  const named = candidates
    .map((member) => ({ member, at: memberMentionIndex(text, member) }))
    .filter((entry) => entry.at >= 0)
    .sort((left, right) => left.at - right.at || right.member.name.length - left.member.name.length);
  const first = named[0];
  if (first !== undefined) return first.member.id;
  const action = workTokens(`${text} ${askText(input)}`);
  const specialists = rankScopeMembers(candidates.filter((member) => member.id !== input.leader), action, input.leader);
  const top = specialists[0];
  if (top !== undefined) return top.member.id;
  const leader = rankScopeMembers(candidates.filter((member) => member.id === input.leader), action, input.leader)[0];
  return leader?.member.id ?? null;
}

function memberMentionIndex(text: string, member: RouteMember): number {
  const lower = text.toLowerCase();
  let best = -1;
  for (const raw of [member.name, member.id]) {
    const needle = raw.trim().toLowerCase();
    if (needle.length === 0) continue;
    const at = memberNeedleIndex(lower, needle);
    if (at >= 0 && (best < 0 || at < best)) best = at;
  }
  return best;
}

function memberNeedleIndex(lower: string, needle: string): number {
  if (needle.length < 2) return lower.trim() === needle ? 0 : -1;
  if (HANGUL_CJK.test(needle)) return lower.indexOf(needle);
  const match = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?=$|[^\\p{L}\\p{N}])`, "u").exec(lower);
  if (match === null) return -1;
  return match.index + (match[1]?.length ?? 0);
}

function adjustRoute(
  input: TeamRouteInput,
  picked: PickedRoles | null,
  roles: readonly TeamAssignment[],
  routingMatched: boolean,
): { readonly picked: PickedRoles | null; readonly roles: readonly TeamAssignment[] } {
  const live = new Set(input.members.map((member) => member.id));
  const liveNamed = input.named.filter((bot) => live.has(bot));
  const selection = selectChoice(input);
  if (selection !== null) {
    if (liveNamed.length === 0) {
      const target = resolveChoiceTarget(selection, input);
      if (target !== null) {
        return { picked: pickedWithAnswer(picked, target), roles: withAnswerer(roles, target) };
      }
    }
    return { picked, roles: [...roles] };
  }
  const commentAddressed = input.comments.some((entry) => entry.author !== null && live.has(entry.author));
  if (input.quotedAuthor !== null || commentAddressed || liveNamed.length > 0 || routingMatched) {
    return { picked, roles: [...roles] };
  }
  if (picked === null) {
    const followUp = followUpOf(input);
    if (followUp !== null) {
      const keptPicked = pickedWithAnswer(picked, followUp);
      const keptRoles = withAnswerer(roles, followUp);
      const specialist = workSpecialistFor(input);
      const worker = specialist === null ? null : specialistForAnswerer(input, specialist, followUp);
      if (worker === null) return { picked: keptPicked, roles: keptRoles };
      if (keptRoles.some((item) => item.bot === worker && item.role === "work")) return { picked: keptPicked, roles: keptRoles };
      return { picked: pickedWithWorker(keptPicked, worker), roles: withWorker(keptRoles, worker) };
    }
  }
  const specialist = workSpecialistFor(input);
  if (specialist === null) return { picked, roles: [...roles] };
  const specialistId = specialist.member.id;
  const answers = roles.filter((item) => item.role === "answer").map((item) => item.bot);
  if (answers.length === 0 || answers.every((bot) => bot === input.leader || bot === specialistId)) {
    if (answers.length === 1 && answers[0] === specialistId) return { picked, roles: [...roles] };
    return { picked: pickedWithAnswer(picked, specialistId), roles: withAnswerer(roles, specialistId) };
  }
  if (answers.includes(specialistId)) return { picked, roles: [...roles] };
  if (answers.some((bot) => specialistForAnswerer(input, specialist, bot) === null)) return { picked, roles: [...roles] };
  if (roles.some((item) => item.bot === specialistId && item.role === "work")) return { picked, roles: [...roles] };
  return { picked: pickedWithWorker(picked, specialistId), roles: withWorker(roles, specialistId) };
}

function followUpOf(input: TeamRouteInput): string | null {
  const answer = lastThreadAnswer(input);
  if (answer === null) return null;
  const target = answer.id !== null && input.members.some((member) => member.id === answer.id) ? answer.id : input.leader;
  if (target === input.leader || followsUp(askText(input))) return target;
  return null;
}

function lastThreadAnswer(input: TeamRouteInput): { readonly id: string | null; readonly name: string } | null {
  for (let index = input.recent.length - 1; index >= 0; index -= 1) {
    const line = input.recent[index];
    if (line === undefined) continue;
    if (lineMarker(line.author) !== null) continue;
    const author = lineAuthor(line.author);
    if (line.botId === null) return null;
    if (line.botId !== undefined) {
      const member = input.members.find((item) => item.id === line.botId);
      return { id: line.botId, name: member?.name ?? author };
    }
    if (author === "person" || author === "a bot") return null;
    const member = input.members.find((item) => item.name.trim().toLowerCase() === author.toLowerCase());
    return { id: member?.id ?? null, name: member?.name ?? author };
  }
  return null;
}

function lineMarker(author: string): string | null {
  for (const marker of [" (progress)", " (choice)"]) {
    if (author.endsWith(marker)) return marker;
  }
  return null;
}

function lineAuthor(author: string): string {
  const marker = lineMarker(author);
  return marker === null ? author : author.slice(0, -marker.length);
}

function pickedWithAnswer(picked: PickedRoles | null, target: string): PickedRoles {
  if (picked === null) return { answer: target, work: [], read: [], alert: [], inScope: [target] };
  return {
    ...picked,
    answer: target,
    work: picked.work.filter((bot) => bot !== target),
    inScope: unique([...(picked.inScope ?? []), target]),
  };
}

function pickedWithWorker(picked: PickedRoles | null, bot: string): PickedRoles {
  if (picked === null) return { answer: null, work: [bot], read: [], alert: [] };
  return { ...picked, work: unique([bot, ...picked.work]) };
}

function withAnswerer(roles: readonly TeamAssignment[], target: string): TeamAssignment[] {
  const rest = roles.filter((item) => item.bot !== target && item.role !== "answer");
  return [{ bot: target, role: "answer" }, ...rest];
}

function withWorker(roles: readonly TeamAssignment[], bot: string): TeamAssignment[] {
  const answers = roles.filter((item) => item.role === "answer");
  const others = roles.filter((item) => item.role !== "answer" && item.bot !== bot);
  const works = others.filter((item) => item.role === "work").slice(0, WORK_CAP - 1);
  const reads = others.filter((item) => item.role !== "work");
  return [...answers, ...works, { bot, role: "work" }, ...reads];
}

function workSpecialistFor(input: TeamRouteInput): RankedMember | null {
  if (!isWorkRequest(askText(input))) return null;
  const tokens = workTokens(askText(input));
  if (!hasWorkDomain(tokens)) return null;
  const candidates = input.members.filter((member) => member.id !== input.leader);
  const ranked = rankScopeMembers(candidates, tokens, input.leader);
  const top = ranked[0];
  if (top === undefined) return null;
  const second = ranked[1];
  if (second !== undefined && second.score === top.score) return null;
  return top;
}

function specialistForAnswerer(input: TeamRouteInput, specialist: RankedMember, answerer: string): string | null {
  if (specialist.member.id === answerer) return null;
  const target = input.members.find((member) => member.id === answerer);
  if (target === undefined) return specialist.member.id;
  const score = memberScopeScore(scopeProfile(target), workTokens(askText(input)));
  return specialist.score > score ? specialist.member.id : null;
}

function isWorkRequest(text: string): boolean {
  const trimmed = text.trim();
  return WORK_KO_REQUEST.test(trimmed) || WORK_EN_REQUEST.test(trimmed) || WORK_IMPERATIVE.test(trimmed);
}

function hasWorkDomain(tokens: ReadonlySet<string>): boolean {
  for (const token of tokens) if (WORK_DOMAIN_TOKENS.has(token)) return true;
  return false;
}

function workTokens(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const [korean, canonical] of KOREAN_WORK_SYNONYMS) {
    if (lower.includes(korean)) out.add(canonical);
  }
  for (const word of contentWords(text)) {
    if (HANGUL_CJK.test(word)) continue;
    const canonical = WORK_SYNONYMS.get(word) ?? stemWord(word);
    if (canonical.length > 0) out.add(canonical);
  }
  addWorkConcept(out, RELEASE_WORK_TOKENS, WORK_CONCEPT_RELEASE);
  addWorkConcept(out, UI_WORK_TOKENS, WORK_CONCEPT_UI);
  addWorkConcept(out, APP_WORK_TOKENS, WORK_CONCEPT_APP);
  return out;
}

function addWorkConcept(tokens: Set<string>, family: ReadonlySet<string>, concept: string): void {
  for (const token of tokens) {
    if (!family.has(token)) continue;
    tokens.add(concept);
    return;
  }
}

function stemWord(word: string): string {
  if (word.length <= 2) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(?:ss|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("ing") && word.length > 4) return word.slice(0, -3);
  if (word.endsWith("ed") && word.length > 3) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function scopeParts(scope: string): { readonly inScope: Set<string>; readonly outOfScope: Set<string> } {
  const inLines: string[] = [];
  const outLines: string[] = [];
  let current: "in" | "out" | null = null;
  let sawHeading = false;
  for (const raw of scope.split("\n")) {
    const line = raw.trim();
    const heading = /^(Role|In scope|Out of scope|Ongoing work|How I work|Where my outputs live)\s*:\s*(.*)$/i.exec(line);
    if (heading !== null) {
      sawHeading = true;
      const label = (heading[1] ?? "").toLowerCase();
      current = label === "in scope" ? "in" : label === "out of scope" ? "out" : null;
      const body = (heading[2] ?? "").trim();
      if (current === "in" && body.length > 0) inLines.push(body);
      if (current === "out" && body.length > 0) outLines.push(body);
      continue;
    }
    if (current === "in") inLines.push(line);
    else if (current === "out") outLines.push(line);
  }
  if (!sawHeading) return { inScope: workTokens(scope), outOfScope: new Set() };
  return { inScope: workTokens(inLines.join("\n")), outOfScope: workTokens(outLines.join("\n")) };
}

function scopeProfile(member: RouteMember): ScopeProfile {
  const parts = scopeParts(member.scope);
  return { member, inScope: parts.inScope, outOfScope: parts.outOfScope };
}

function familyCount(tokens: ReadonlySet<string>, family: ReadonlySet<string>): number {
  let count = 0;
  for (const token of tokens) if (family.has(token)) count += 1;
  return count;
}

function tokenWeight(token: string, scopeTokens: ReadonlySet<string>): number {
  if (token === WORK_CONCEPT_RELEASE) return Math.min(4, familyCount(scopeTokens, RELEASE_WORK_TOKENS));
  if (token === WORK_CONCEPT_UI) return Math.min(4, familyCount(scopeTokens, UI_WORK_TOKENS));
  if (token === WORK_CONCEPT_APP) return Math.min(4, familyCount(scopeTokens, APP_WORK_TOKENS));
  return WORK_HIGH_TOKENS.has(token) ? 2 : 1;
}

function memberScopeScore(profile: ScopeProfile, tokens: ReadonlySet<string>): number {
  let score = 0;
  for (const token of tokens) {
    if (profile.inScope.has(token)) score += tokenWeight(token, profile.inScope);
    if (profile.outOfScope.has(token)) score -= tokenWeight(token, profile.outOfScope);
  }
  return score;
}

function rankScopeMembers(
  members: readonly RouteMember[],
  tokens: ReadonlySet<string>,
  leader: string,
): RankedMember[] {
  return members
    .map((member, order) => ({ member, score: memberScopeScore(scopeProfile(member), tokens), order }))
    .filter((entry) => entry.score > 0)
    .sort(
      (left, right) =>
        right.score - left.score ||
        Number(left.member.id === leader) - Number(right.member.id === leader) ||
        left.order - right.order,
    );
}

async function planFor(
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  picked: PickedRoles | null,
  roles: readonly TeamAssignment[],
  backend: "jev" | "leader" | "rules",
  postId: string | undefined,
): Promise<TeamPlanSeed | undefined> {
  const live = new Set(input.members.map((member) => member.id));
  const answers = roles.filter((item) => item.role === "answer").map((item) => item.bot);
  const named = input.named.filter((bot) => live.has(bot));
  const quoted = unique([
    ...(input.quotedAuthor !== null && live.has(input.quotedAuthor) ? [input.quotedAuthor] : []),
    ...input.comments.flatMap((entry) => (entry.author !== null && live.has(entry.author) ? [entry.author] : [])),
  ]);
  const addressed = named.length > 0 ? named : quoted;
  const allowedWork = addressed.length > 0 ? new Set(addressed) : null;
  const roleWorkers = roles.filter((item) => item.role === "work").map((item) => item.bot);
  const rawWorkers =
    roleWorkers.length === 0
      ? []
      : unique(
          (picked?.work ?? []).filter(
            (bot) =>
              live.has(bot) &&
              (allowedWork === null || allowedWork.has(bot)) &&
              !answers.includes(bot),
          ),
        );
  const workers = rawWorkers.slice(0, WORK_CAP);
  if (workers.length === 0) return undefined;
  const stepBots = workers;
  const tooMany = rawWorkers.length > WORK_CAP;
  const planBots = tooMany ? rawWorkers.slice(0, 6) : stepBots;
  const answerer = answers.length === 1 ? (answers[0] ?? input.leader) : input.leader;
  if (backend === "jev" && picked !== null && !tooMany) {
    const ordered = jevOrder(stepBots, picked);
    if (ordered !== null) return { answerer, source: "jev", steps: ordered };
  }
  if (backend !== "rules") {
    const planned = await withTimeout(LEADER_TIMEOUT_MS, (signal) =>
      askLeaderPlan(host, teamId, input, planBots, signal, postId),
    );
    if (planned !== null) return { answerer, source: "leader", steps: planned };
  }
  return { answerer, source: "fallback", steps: parallelSteps(stepBots) };
}

function unique(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function parallelSteps(bots: readonly string[]): TeamPlanStepSeed[] {
  return bots.map((bot, index) => ({ id: `s${String(index)}`, bot, task: "", after: [] }));
}

function jevOrder(bots: readonly string[], picked: PickedRoles): TeamPlanStepSeed[] | null {
  const steps = parallelSteps(bots);
  const index = new Map(bots.map((bot, at) => [bot, at] as const));
  for (const [at, bot] of bots.entries()) {
    if (picked.afterSure?.[bot] === false) return null;
    const after = picked.after?.[bot] ?? null;
    if (after === null) continue;
    const dependency = index.get(after);
    const current = steps[at];
    const needed = dependency === undefined ? undefined : steps[dependency];
    if (dependency === undefined || dependency === at || current === undefined || needed === undefined) return null;
    steps[at] = { ...current, after: [needed.id] };
  }
  return acyclic(steps) ? steps : null;
}

function acyclic(steps: readonly TeamPlanStepSeed[]): boolean {
  const byId = new Map(steps.map((step) => [step.id, step] as const));
  const done = new Set<string>();
  const open = new Set<string>();
  const visit = (id: string): boolean => {
    if (done.has(id)) return true;
    if (open.has(id)) return false;
    open.add(id);
    const step = byId.get(id);
    if (step === undefined) return false;
    for (const dependency of step.after) {
      if (!visit(dependency)) return false;
    }
    open.delete(id);
    done.add(id);
    return true;
  };
  return steps.every((step) => visit(step.id));
}

export function finish(picked: PickedRoles, input: TeamRouteInput): TeamAssignment[] | null {
  const ids = input.members.map((member) => member.id);
  const live = new Set(ids);
  const roles = new Map<string, TeamPostRole>();
  const named = input.named.filter((bot) => live.has(bot));
  const quoted = unique([
    ...(input.quotedAuthor !== null && live.has(input.quotedAuthor) ? [input.quotedAuthor] : []),
    ...input.comments.flatMap((entry) => (entry.author !== null && live.has(entry.author) ? [entry.author] : [])),
  ]);
  const addressed = named.length > 0 ? named : quoted;
  if (addressed.length > 0) {
    for (const bot of addressed) roles.set(bot, "answer");
  } else if (picked.answer !== null && live.has(picked.answer)) {
    roles.set(picked.answer, "answer");
  }
  const directed = addressed.length > 0;
  const answerer = picked.answer !== null && live.has(picked.answer) && roles.get(picked.answer) === "answer" ? picked.answer : null;
  const answerInScope = answerer !== null && (picked.inScope ?? []).includes(answerer);
  const workers =
    directed || answerInScope
      ? []
      : ids.filter((bot) => picked.work.includes(bot) && !roles.has(bot)).slice(0, WORK_CAP);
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
): Promise<JevTry | null> {
  const key = await host.secrets.get(TYPESAFE_SECRET).catch(() => null);
  if (key === null || key.length === 0) return null;
  const at = host.now().toISOString();
  const started = performance.now();
  const outcome = await timed(JEV_TIMEOUT_MS, async (signal) => {
    let result: JevResult;
    try {
      result = await jevClient(key, host.fetch).ask(jevState(input), jevQuestions(input), signal);
    } catch (error) {
      if (refusedKey(error)) recordKeyCheck(host.db, key, "invalid", host.now());
      throw error;
    }
    recordKeyCheck(host.db, key, "ok", host.now());
    recordJevUsage(host, teamId, input, postId, result);
    return { result, picked: readJev(result.answers, input) };
  });
  const latencyMs = elapsed(started);
  if (outcome.kind === "timedOut") {
    return { status: "timedOut", picked: null, model: null, response: null, latencyMs, at };
  }
  if (outcome.kind === "failed") {
    return { status: "failed", picked: null, model: null, response: null, latencyMs, at };
  }
  const { result, picked } = outcome.value;
  return {
    status: "reply",
    picked,
    model: result.model.length === 0 ? "typesafe/jev" : `typesafe/${result.model}`,
    response: result.answers,
    latencyMs,
    at,
  };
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
  const lastAnswer = lastThreadAnswer(input);
  const comments = input.comments.map((entry) => {
    const author = entry.authorName ?? (entry.author === null ? "person" : nameOf(input, entry.author));
    return { author, quote: entry.quote, ...(entry.comment.length === 0 ? {} : { comment: entry.comment }) };
  });
  const base: JevState = {
    post: askText(input),
    thread: input.recent.map((line) => ({ author: line.author, text: line.text })),
    named: input.named.map((bot) => nameOf(input, bot)),
    quoted: quotedState(input),
    ...(comments.length === 0 ? {} : { comments }),
    ...(lastAnswer === null ? {} : { lastAnswerer: lastAnswer.name }),
    members: input.members.map((member, index) => ({
      key: `m${String(index)}`,
      name: member.name,
      scope: member.scope,
      ...(member.currentWork === undefined ? {} : { currentWork: member.currentWork }),
      ...(member.lastMessage === undefined
        ? {}
        : { lastMessage: { text: member.lastMessage.text, ago: member.lastMessage.ago } }),
    })),
  };
  if (input.routing === undefined) return base;
  return {
    ...base,
    routingRules: input.routing.rules.map((rule) => ({
      postsLike: rule.about,
      answeredBy: nameOf(input, rule.bot),
    })),
    corrections: input.routing.corrections.map((correction) => ({
      post: correction.post,
      ...(correction.from === undefined || correction.from.length === 0
        ? {}
        : { routedTo: correction.from.map((bot) => nameOf(input, bot)).join(", ") }),
      shouldBe: nameOf(input, correction.bot),
    })),
  };
}

function quotedState(input: TeamRouteInput): JsonValue {
  if (input.quotedAuthor === null && input.quotedAuthorName === null && input.quotedText === null) return null;
  const author = input.quotedAuthorName ?? (input.quotedAuthor === null ? "person" : nameOf(input, input.quotedAuthor));
  return { author, ...(input.quotedText === null ? {} : { text: input.quotedText }) };
}

const JEV_RULES_TEXT =
  " routingRules are this team's rules: a post like postsLike goes to answeredBy, even when another member's scope fits or another member spoke last, unless the post only continues the current exchange.";
const JEV_CORRECTIONS_TEXT =
  " corrections are recent posts that went to the wrong member, routedTo, and should have gone to shouldBe. Treat a similar post the same way.";
const JEV_ACTIVITY_TEXT =
  " Use currentWork and lastMessage to pick the member whose work or last message a post continues; named members, a quoted reply and routing rules win in that order.";

function jevQuestions(input: TeamRouteInput): Questions {
  const leader = nameOf(input, input.leader);
  const options: Record<string, string> = {};
  input.members.forEach((member, index) => {
    options[`m${String(index)}`] = member.name;
  });
  options[NONE] = "No member should answer";
  const rules = input.routing?.rules ?? [];
  const corrections = input.routing?.corrections ?? [];
  const routingText =
    (rules.length === 0 ? "" : JEV_RULES_TEXT) + (corrections.length === 0 ? "" : JEV_CORRECTIONS_TEXT);
  const activityText = input.members.some((member) => member.currentWork !== undefined || member.lastMessage !== undefined)
    ? JEV_ACTIVITY_TEXT
    : "";
  const commentsText =
    input.comments.length === 0
      ? ""
      : " The post also marks comments on earlier messages. When those messages were written by member bots and the post names nobody, those member bots answer; a single marked member bot answers alone, and several marked member bots all answer. Explicitly named members still decide first.";
  const questions: Questions = {
    answerer: choice(
      `Which member should answer this post in the thread? A follow-up goes to the member the person has been talking to. A post about one member's area goes to that member. Small talk, greetings and general questions go to the leader, ${leader}. When the post chooses an option from a pending choice card (a thread line marked (choice)), choose the member named in that option or whose SOUL In scope covers the option's action, never the member who posted the choice card. When the post asks to build, release, deploy, or implement or change UI or app behavior, choose the specialist whose SOUL In scope covers that work, not the leader; the leader's overlapping scope does not make it the specialist. The member who answers also does the work when the task is inside its SOUL In scope; only split work to another member when the task is outside the answerer's scope.${routingText}${activityText}${commentsText}`,
      options,
    ),
  };
  input.members.forEach((member, index) => {
    questions[`read_${String(index)}`] = noul(
      `Does the latest post change, contradict, or block a task ${member.name} is working on right now?`,
    );
    questions[`own_${String(index)}`] = noul(
      `Does the latest post ask only for work that is inside ${member.name}'s own SOUL In scope, including build, release, deploy, or UI work named in its In scope?`,
    );
    questions[`work_${String(index)}`] = noul(
      `Does this post give ${member.name} a task to do that another member should do, outside the answering member's own scope? For build, release, deploy, or UI and app changes, say yes for the specialist whose SOUL In scope covers that work, not for the leader.`,
    );
    const afterOptions: Record<string, string> = {};
    input.members.forEach((other, otherIndex) => {
      if (other.id !== member.id) afterOptions[`m${String(otherIndex)}`] = other.name;
    });
    afterOptions[NONE] = "No, start right away";
    questions[`after_${String(index)}`] = choice(
      `Must ${member.name} wait for another member's result before starting?`,
      afterOptions,
    );
  });
  return questions;
}

function readJev(answers: Readonly<Record<string, JevAnswer>>, input: TeamRouteInput): PickedRoles | null {
  const picked = answers["answerer"];
  const label = picked?.choice;
  if (label === undefined) return null;
  const sure = surePick(picked, label);
  if (!sure && input.named.length === 0) return null;
  const answer = !sure || label === NONE ? null : (input.members[Number(label.slice(1))]?.id ?? null);
  if (sure && label !== NONE && answer === null) return null;
  const score = (name: string): number => answers[name]?.noul ?? 0;
  const work = input.members
    .filter((_, index) => score(`work_${String(index)}`) >= WORK_THRESHOLD)
    .map((member) => member.id);
  const inScope = input.members
    .filter((_, index) => score(`own_${String(index)}`) >= SCOPE_THRESHOLD)
    .map((member) => member.id);
  const rankedReads = input.members
    .map((member, index) => ({ id: member.id, score: score(`read_${String(index)}`) }))
    .filter((entry) => entry.score >= READ_THRESHOLD)
    .sort((left, right) => right.score - left.score);
  const read = rankedReads.map((entry) => entry.id);
  const alert = rankedReads.filter((entry) => entry.score >= READ_TURN_THRESHOLD).map((entry) => entry.id);
  const after: Record<string, string | null> = {};
  const afterSure: Record<string, boolean> = {};
  input.members.forEach((member, index) => {
    const answer = answers[`after_${String(index)}`];
    const label = answer?.choice;
    if (label === undefined) {
      after[member.id] = null;
      afterSure[member.id] = true;
      return;
    }
    const probability = answer?.probabilities?.[label] ?? 0;
    if (label === NONE) {
      after[member.id] = null;
      afterSure[member.id] = probability >= ORDER_THRESHOLD;
      return;
    }
    const target = input.members[Number(label.slice(1))]?.id ?? null;
    after[member.id] = target;
    afterSure[member.id] = target !== null && probability >= ORDER_THRESHOLD;
  });
  return { answer, work, read, alert, inScope, after, afterSure };
}

function surePick(picked: JevAnswer | undefined, label: string): boolean {
  const probabilities = picked?.probabilities ?? {};
  const top = probabilities[label] ?? 0;
  if (top >= ANSWER_THRESHOLD) return true;
  if (top < ANSWER_FLOOR) return false;
  let second = 0;
  for (const [key, value] of Object.entries(probabilities)) {
    if (key === label || !Number.isFinite(value)) continue;
    if (value > second) second = value;
  }
  return top - second >= ANSWER_MARGIN;
}

const TEAM_PLAN_TOOL: ModelTool = {
  name: "team_plan",
  description: "Split the person's latest post into ordered steps for the team. Each step is one bot and one task.",
  parameters: {
    type: "object",
    properties: {
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            bot: { type: "string", description: "The id of the member who does this step." },
            task: { type: "string", description: "What this step must do." },
            after: {
              type: "array",
              items: { type: "integer" },
              description: "Zero-based indices of earlier steps that must finish before this one starts.",
            },
          },
          required: ["bot", "task", "after"],
          additionalProperties: false,
        },
      },
    },
    required: ["steps"],
    additionalProperties: false,
  },
};

const TEAM_ROUTE_TOOL: ModelTool = {
  name: "team_route",
  description: "Say which team members answer, work on, or only read the person's latest post.",
  parameters: {
    type: "object",
    properties: {
      answer: { type: ["string", "null"], description: "The id of the one member who replies in the thread, or null for none." },
      answererInScope: {
        type: "boolean",
        description: "True when the answerer's own SOUL In scope covers the requested work, so the answerer does it and work is empty.",
      },
      work: { type: "array", items: { type: "string" }, description: "Ids of members given a task to do by the post, only when the task is outside the answerer's scope." },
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
  "A follow-up goes to the member whose current work or last message it continues, even when the post names nobody. A post about one member's area goes to that member. Small talk, greetings, and general questions go to the leader.",
  "When routing rules are listed, a post like a rule goes to that rule's member, even when another member's scope fits or another member spoke last, unless the post only continues the current exchange. Treat a post like a past correction the same way.",
  "A post that chooses an option from a pending (choice) card goes to the member named in that option, or whose SOUL In scope covers the option's action, never to the member who posted the card.",
  "A post that asks to build, release, deploy, or implement or change UI or app behavior goes to the specialist whose SOUL In scope covers that work, not the leader, even when the leader's scope overlaps. Set answererInScope true for that specialist when the work is inside its scope.",
  "Named members and a quoted reply decide first, then routing rules, then current work and last message.",
  "When the post names members, only the named members answer. Else, when it replies to a member's message, only that member answers. In both cases no other member works or gets an alert; others may only read if the post affects their ongoing work.",
  "When the post names nobody and replies to nobody and the thread has a last answerer, the last answerer answers the follow-up, even when another member's scope fits; when that member has left the team, the leader answers.",
  "Usually one member answers. If the answerer's own SOUL In scope covers the requested task, the answerer also does the work: set answererInScope true and leave work empty. Add a member to work only when the task is outside the answerer's scope (or the post names that member) and that member has the scope for it.",
  "Most posts have no reader. Small talk has no reader and no worker. Add a member to read only when the post changes, contradicts, or blocks a task that member is working on right now, most affected first, at most two.",
  "Add a reader to alert only when the post clearly contradicts or blocks its work in progress so it must check now.",
  "Call the team_route tool once with member ids. Do not write anything else.",
].join("\n");

function markedCommentsLines(input: TeamRouteInput): string[] {
  if (input.comments.length === 0) return [];
  const lines = ["Marked comments in earlier messages:"];
  input.comments.forEach((entry, index) => {
    const author = entry.authorName ?? (entry.author === null ? "the person" : nameOf(input, entry.author));
    const label = entry.author === null ? author : `${author} (id ${entry.author})`;
    lines.push(`${String(index + 1)}. From ${label}:`);
    for (const line of entry.quote.split("\n")) lines.push(line.length > 0 ? `   > ${line}` : "   >");
    if (entry.comment.length > 0) lines.push(`   Comment: ${entry.comment}`);
  });
  return lines;
}

function leaderPrompt(input: TeamRouteInput): string {
  const members = input.members.map((member) => {
    const head = `- ${member.name} (id ${member.id})${member.id === input.leader ? " — leader" : ""}\n${indent(member.scope)}`;
    const activity = [
      ...(member.currentWork === undefined ? [] : [`  Current work: ${member.currentWork}`]),
      ...(member.lastMessage === undefined ? [] : [`  Last message (${member.lastMessage.ago}): ${member.lastMessage.text}`]),
    ];
    return [head, ...activity].join("\n");
  });
  const thread = input.recent.map((line) => `${line.author}: ${line.text}`);
  const quotedAuthor =
    input.quotedAuthorName ?? (input.quotedAuthor === null ? null : nameOf(input, input.quotedAuthor));
  const lastAnswer = lastThreadAnswer(input);
  const lastAnswerLine =
    lastAnswer === null
      ? []
      : [
          `Last answerer in the thread: ${lastAnswer.name}${
            lastAnswer.id !== null && input.members.some((member) => member.id === lastAnswer.id) ? "" : " (left the team)"
          }`,
        ];
  const commentLines = markedCommentsLines(input);
  const routingBlocks: string[] = [];
  const rules = input.routing?.rules ?? [];
  if (rules.length > 0) {
    routingBlocks.push(
      "Routing rules of this team:",
      ...rules.map(
        (rule) =>
          `- ${
            patternKeywords(rule.about) === null ? "Posts like" : "Posts matching keywords"
          } "${rule.about}" are answered by ${nameOf(input, rule.bot)} (id ${rule.bot})`,
      ),
      "",
    );
  }
  const corrections = input.routing?.corrections ?? [];
  if (corrections.length > 0) {
    routingBlocks.push(
      "Recent corrections, newest first:",
      ...corrections.map((correction) => leaderCorrectionLine(input, correction)),
      "",
    );
  }
  return [
    "Members:",
    ...members,
    "",
    ...routingBlocks,
    "Recent thread, oldest first:",
    ...(thread.length === 0 ? ["(empty)"] : thread),
    "",
    `Named in the post: ${input.named.length === 0 ? "nobody" : input.named.map((bot) => nameOf(input, bot)).join(", ")}`,
    `Replying to a message by: ${quotedAuthor ?? "nobody"}`,
    ...lastAnswerLine,
    ...(input.quotedText === null ? [] : [`Quoted message: ${input.quotedText}`]),
    ...(commentLines.length === 0 ? [] : ["", ...commentLines]),
    "",
    "Rules:",
    "- If the answerer's own SOUL In scope covers the requested task, the answerer also does the work: set answererInScope true and leave work empty.",
    "- Add a member to work only when the task is outside the answerer's scope (or the post names that member) and that member has the scope for it.",
    "- A post that chooses an option from a pending (choice) card goes to the member named in that option, or whose SOUL In scope covers the option's action, never the member who posted the card.",
    "- A post that asks to build, release, deploy, or implement or change UI or app behavior goes to the specialist whose SOUL In scope covers that work, not the leader; set answererInScope true for that specialist.",
    ...(input.comments.length === 0
      ? []
      : [
          "- When the person marks comments on member bots' earlier messages, those members answer; explicitly named members still decide first.",
        ]),
    "- Small talk has no reader and no worker.",
    "",
    "Latest post:",
    askText(input),
  ].join("\n");
}

function leaderCorrectionLine(
  input: TeamRouteInput,
  correction: NonNullable<TeamRouteInput["routing"]>["corrections"][number],
): string {
  const target = `should have gone to ${nameOf(input, correction.bot)} (id ${correction.bot})`;
  if (correction.from === undefined || correction.from.length === 0) return `- "${correction.post}" ${target}`;
  const from = correction.from.map((bot) => nameOf(input, bot)).join(", ");
  return `- "${correction.post}" went to ${from} and ${target}`;
}

async function askLeader(
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  signal: AbortSignal,
  postId?: string,
  onModel?: (model: string) => void,
): Promise<LeaderTry | null> {
  const now = host.now();
  const entry = chainFor(host.db, teamId).find((item) => entrySkipReason(host.db, item, now) === null);
  if (entry === undefined) return null;
  const load = host.loadProvider ?? ((db, secrets, account) => providerAccountFor(db, secrets, account, { fetch: host.fetch, now }));
  const loaded = await load(host.db, host.secrets, entry.account);
  const model = `${loaded.account.provider}/${entry.model}`;
  onModel?.(model);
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
      cacheTtl: "5m",
      signal,
    },
    { fetch: host.fetch, runTool },
  )) {
    if (signal.aborted) return { picked: null, model, response: null };
    if (event.type === "tool_call" && event.call.name === TEAM_ROUTE_TOOL.name && called === null) called = event.call.arguments;
  }
  if (signal.aborted) return { picked: null, model, response: null };
  if (called === null) return { picked: null, model, response: null };
  const response = parseResponse(called);
  const parsed = parsePicked(called);
  if (parsed === null || hasUnknownMember(parsed, input)) return { picked: null, model, response };
  return { picked: parsed, model, response };
}

function parseResponse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

const LEADER_PLAN_SYSTEM = [
  "You lead a team of bots in a group chat with one person. Split the person's latest post into steps the team can run.",
  "Each step is one bot and one task. A step's after lists the zero-based indices of earlier steps whose results it needs.",
  "Steps with no unmet after run in parallel. Use at most 6 steps. The same bot may appear in more than one step.",
  "Use only the member ids you are given. Call the team_plan tool once. Do not write anything else.",
].join("\n");

function leaderPlanPrompt(input: TeamRouteInput, bots: readonly string[]): string {
  const members = input.members
    .filter((member) => bots.includes(member.id))
    .map((member) => `- ${member.name} (id ${member.id})`);
  const thread = input.recent.map((line) => `${line.author}: ${line.text}`);
  const commentLines = markedCommentsLines(input);
  return [
    "Members you may assign:",
    ...members,
    "",
    "Recent thread, oldest first:",
    ...(thread.length === 0 ? ["(empty)"] : thread),
    ...(commentLines.length === 0 ? [] : ["", ...commentLines]),
    "",
    "Plan rules:",
    "- Use one step per task. A step has one bot and one task.",
    "- after lists zero-based indices of earlier steps that must finish first. Use [] when the step can start right away.",
    "- Steps with no unmet after run in parallel. Use at most 6 steps. The same bot may appear in more than one step.",
    "- Use only the member ids listed above.",
    "",
    "Latest post:",
    askText(input),
  ].join("\n");
}

async function askLeaderPlan(
  host: LoopHost,
  teamId: string,
  input: TeamRouteInput,
  bots: readonly string[],
  signal: AbortSignal,
  postId: string | undefined,
): Promise<TeamPlanStepSeed[] | null> {
  const now = host.now();
  const entry = chainFor(host.db, teamId).find((item) => entrySkipReason(host.db, item, now) === null);
  if (entry === undefined) return null;
  const load = host.loadProvider ?? ((db, secrets, account) => providerAccountFor(db, secrets, account, { fetch: host.fetch, now }));
  const loaded = await load(host.db, host.secrets, entry.account);
  let called: string | null = null;
  const runTool = (call: { readonly name: string; readonly arguments: unknown }): Promise<AgentToolResult> => {
    if (call.name === TEAM_PLAN_TOOL.name && called === null) called = JSON.stringify(call.arguments);
    return Promise.resolve({ text: "planned", isError: false });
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
      system: LEADER_PLAN_SYSTEM,
      messages: [{ role: "user", text: leaderPlanPrompt(input, bots) }],
      tools: [TEAM_PLAN_TOOL],
      maxTokens: 800,
      cacheTtl: "5m",
      signal,
    },
    { fetch: host.fetch, runTool },
  )) {
    if (signal.aborted) return null;
    if (event.type === "tool_call" && event.call.name === TEAM_PLAN_TOOL.name && called === null) called = event.call.arguments;
  }
  if (called === null) return null;
  return parsePlanSteps(called, new Set(bots));
}

function parsePlanSteps(raw: string, allowed: ReadonlySet<string>): TeamPlanStepSeed[] | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const steps = (value as Record<string, unknown>)["steps"];
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 6) return null;
  const ids = steps.map((_, index) => `s${String(index)}`);
  const result: TeamPlanStepSeed[] = [];
  for (const [index, rawStep] of steps.entries()) {
    if (typeof rawStep !== "object" || rawStep === null || Array.isArray(rawStep)) return null;
    const record = rawStep as Record<string, unknown>;
    const bot = record["bot"];
    const task = record["task"];
    const after = record["after"];
    if (typeof bot !== "string" || !allowed.has(bot) || typeof task !== "string" || !Array.isArray(after)) return null;
    const dependencies: string[] = [];
    for (const item of after) {
      const at = stepIndex(item, steps.length);
      if (at === null || at === index) return null;
      const dependency = ids[at];
      if (dependency !== undefined && !dependencies.includes(dependency)) dependencies.push(dependency);
    }
    const id = ids[index];
    if (id === undefined) return null;
    result.push({ id, bot, task, after: dependencies });
  }
  return acyclic(result) ? result : null;
}

function stepIndex(value: unknown, count: number): number | null {
  const at =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^(?:s)?\d+$/i.test(value)
        ? Number(value.replace(/^s/i, ""))
        : NaN;
  return Number.isInteger(at) && at >= 0 && at < count ? at : null;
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
  const scope = record["answererInScope"];
  if (scope !== undefined && typeof scope !== "boolean") return null;
  const inScope = answer !== null && scope === true ? [answer] : [];
  return { answer: answer ?? null, work, read, alert, inScope };
}

function routeInput(host: LoopHost, teamId: string, facts: TeamPostFacts, post: string): TeamRouteInput {
  const routing = readRoutingForRouter(host, teamId);
  const now = host.now();
  const quoted = facts.quoted === null ? null : facts.quoted.text.trim();
  const lines = recentTeamLines(host.db, teamId, { routing: true, limit: RECENT_LIMIT, lineLimit: LINE_LIMIT });
  const choices: RouteChoiceCard[] = [];
  for (const line of lines) {
    if (line.kind !== "choice" || line.choice === undefined) continue;
    const asker =
      line.botId !== null && facts.roster.some((member) => member.id === line.botId)
        ? line.botId
        : memberIdByName(facts.roster, line.author);
    choices.push({
      asker,
      ...(asker === null ? { askerName: line.author } : {}),
      pending: line.choice.answer === undefined,
      question: line.choice.question,
      options: line.choice.options.map((option) => ({
        key: option.key,
        label: option.label,
        ...(option.description === undefined ? {} : { description: option.description }),
      })),
    });
  }
  return {
    post: clip(post, POST_LIMIT),
    leader: facts.leader,
    members: facts.roster.map((member) => ({
      id: member.id,
      name: member.name,
      scope: scopeOf(host, member.id, member.name),
      ...memberActivity(host, teamId, member.id, now),
    })),
    named: facts.named,
    quotedAuthor: facts.author?.botId ?? null,
    quotedAuthorName: facts.quoted === null ? null : (facts.quoted.author ?? "person"),
    quotedText: quoted === null || quoted.length === 0 ? null : clipHeadTail(quoted, QUOTED_TEXT_LIMIT),
    comments: facts.comments.map((comment, index) => ({
      author: facts.commentBotIds[index] ?? null,
      authorName: comment.author ?? null,
      quote: clipHeadTail(comment.quote, QUOTED_TEXT_LIMIT),
      comment: comment.comment === undefined ? "" : clipHeadTail(comment.comment, QUOTED_TEXT_LIMIT),
    })),
    recent: lines.map((line) => ({
      author: line.kind === undefined ? line.author : `${line.author} (${line.kind})`,
      text: line.text,
      botId: line.botId,
    })),
    choices,
    ...(routing === undefined ? {} : { routing }),
  };
}

function scopeOf(host: LoopHost, botId: string, name: string): string {
  if (host.dataDir === undefined) return name;
  const instructions = readTurnSources(host.dataDir, botId).instructions;
  return clip(soulScope(host.dataDir, botId, name, instructions, false), SCOPE_LIMIT);
}

function memberActivity(
  host: LoopHost,
  teamId: string,
  botId: string,
  now: Date,
): Pick<RouteMember, "currentWork" | "lastMessage"> {
  const activity: { currentWork?: string; lastMessage?: RouteLastMessage } = {};
  const currentWork = currentWorkOf(host, botId);
  if (currentWork !== null) activity.currentWork = currentWork;
  const lastMessage = lastMessageOf(host.db, teamId, botId, now);
  if (lastMessage !== null) activity.lastMessage = lastMessage;
  return activity;
}

function currentWorkOf(host: LoopHost, botId: string): string | null {
  const lines: string[] = [];
  if (host.dataDir !== undefined) {
    const ongoing = oneLine(redactStoredText(readSoulSnapshot(host.dataDir, botId)["ongoing-work"]));
    if (ongoing.length > 0) lines.push(`Ongoing work: ${clipCap(ongoing, ONGOING_LIMIT)}`);
  }
  for (const run of activeRuns(host.db, botId).slice(0, RUN_LIMIT)) lines.push(run);
  return lines.length === 0 ? null : clipCap(lines.join("; "), WORK_LIMIT);
}

function activeRuns(db: DatabaseSync, botId: string): string[] {
  const workers = db
    .prepare(
      `SELECT title, status, progress, activity FROM workers
       WHERE bot_id = ? AND status IN ('queued', 'running', 'waiting', 'blocked', 'needs-input')
       ORDER BY updated_at DESC, id ASC LIMIT ?`,
    )
    .all(botId, RUN_LIMIT);
  const turns = db
    .prepare(
      `SELECT turns.trigger AS trigger, turns.status_text AS status_text
       FROM turns JOIN conversations ON conversations.id = turns.conversation_id
       WHERE conversations.bot_id = ? AND turns.status = 'running' AND turns.queued = 0
       ORDER BY turns.started_at DESC, turns.rowid DESC LIMIT ?`,
    )
    .all(botId, RUN_LIMIT);
  const runs: string[] = [];
  for (const row of workers) {
    const title = clipCap(oneLine(redactStoredText(text(row, "title"))), RUN_TITLE_LIMIT);
    const detail = oneLine(redactStoredText(textOrNull(row, "activity") ?? textOrNull(row, "progress") ?? ""));
    const status = clipCap(`${text(row, "status")}${detail.length === 0 ? "" : `: ${detail}`}`, RUN_STATUS_LIMIT);
    runs.push(`Worker "${title}" (${status})`);
  }
  for (const row of turns) {
    const trigger = text(row, "trigger");
    const statusText = oneLine(redactStoredText(textOrNull(row, "status_text") ?? "running"));
    runs.push(`Running ${trigger} turn: ${clipCap(statusText, RUN_STATUS_LIMIT)}`);
  }
  return runs;
}

function lastMessageOf(
  db: DatabaseSync,
  teamId: string,
  botId: string,
  now: Date,
): RouteLastMessage | null {
  const row = db
    .prepare(
      `SELECT messages.text AS text, messages.created_at AS created_at
       FROM messages JOIN conversations ON conversations.id = messages.conversation_id
       WHERE messages.author_bot_id = ?
         AND messages.kind = 'assistant'
         AND messages.replaced_by IS NULL
         AND messages.text IS NOT NULL
         AND (messages.conversation_id = ? OR (conversations.kind = 'seat' AND conversations.team_id = ?))
       ORDER BY messages.created_at DESC, messages.seq DESC
       LIMIT 1`,
    )
    .get(botId, teamId, teamId);
  if (row === undefined) return null;
  const clean = oneLine(redactStoredText(text(row, "text")));
  if (clean.length === 0) return null;
  return { text: tailCap(clean, LAST_MESSAGE_LIMIT), ago: agoOf(now, text(row, "created_at")) };
}

function agoOf(now: Date, at: string): string {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return "recently";
  const seconds = Math.max(0, Math.floor((now.getTime() - time) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}h ago`;
  return `${String(Math.floor(hours / 24))}d ago`;
}

export function rerouteTeamPost(host: LoopHost, params: Params<"team.reroute">, caller?: Caller): TeamRoute {
  const route = moveTeamPost(host, { post: params.post, bot: params.bot, source: "reroute" });
  if (caller?.kind === "bot") markTurnBotContact(host.db, caller.turnId, params.bot);
  return route;
}

export function handoffTeamPost(host: LoopHost, caller: Caller, params: Params<"team.handoff">): TeamRoute {
  const remembered = handoffKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) return remembered;
  if (caller.kind !== "bot") throw new MethodError("forbidden", "Use classify team reroute.");
  const turn = host.db
    .prepare(
      `SELECT turns.trigger AS trigger, turns.team_post_id AS team_post_id, turns.plan_step AS plan_step,
              json_extract(turns.team, '$.role') AS role, turns.conversation_id AS conversation_id,
              conversations.kind AS kind, conversations.team_id AS team_id
       FROM turns JOIN conversations ON conversations.id = turns.conversation_id
       WHERE turns.id = ?`,
    )
    .get(caller.turnId);
  const role = turn === undefined ? "invalid" : textOrNull(turn, "role");
  const teamId =
    turn === undefined
      ? null
      : text(turn, "kind") === "team"
        ? text(turn, "conversation_id")
        : text(turn, "kind") === "seat"
          ? textOrNull(turn, "team_id")
          : null;
  if (
    turn === undefined ||
    text(turn, "trigger") !== "user" ||
    textOrNull(turn, "team_post_id") === null ||
    textOrNull(turn, "plan_step") !== null ||
    (role !== null && role !== "answer") ||
    teamId === null
  ) {
    throw new MethodError("forbidden", "Only the bot that answers a team post can hand it over.");
  }
  const post = textOrNull(turn, "team_post_id");
  if (post === null) throw new MethodError("forbidden", "Only the bot that answers a team post can hand it over.");
  const roster = teamRoster(host.db, teamId);
  const target = resolveMember(roster, params.bot);
  if (target === null) throw new MethodError("invalid_params", `${params.bot} is not a member of this team`);
  if (target === caller.botId) throw new MethodError("invalid_params", "you cannot hand this post to yourself");
  if (botHadPost(host.db, post, target)) {
    const name = roster.find((member) => member.id === target)?.name ?? target;
    throw new MethodError("conflict", `${name} already had this post.`);
  }
  const route = moveTeamPost(host, { post, bot: target, source: "handoff" });
  markTeamHandoff(host.db, caller.turnId);
  markTurnBotContact(host.db, caller.turnId, target);
  rememberHandoff(host.db, params.key, route);
  return route;
}

interface MoveTeamPostInput {
  readonly post: string;
  readonly bot: string;
  readonly source: "handoff" | "reroute";
  readonly guard?: { readonly expectAnswerer: string; readonly forbidHadPost?: boolean };
  readonly autoTurn?: string;
}

interface MoveTeamPostResult {
  readonly route: TeamRoute;
  readonly launches: readonly string[];
  readonly recorded: boolean;
  readonly teamId: string;
  readonly moved: boolean;
}

interface AutoTransfer {
  readonly from: string;
  readonly to: string;
  readonly turn: string;
  readonly at: string;
}

function moveTeamPost(host: LoopHost, input: MoveTeamPostInput): TeamRoute {
  return runMoveTeamPost(host, input).route;
}

function runMoveTeamPost(host: LoopHost, input: MoveTeamPostInput): { readonly route: TeamRoute; readonly moved: boolean } {
  const result = withTransaction<MoveTeamPostResult>(host.db, () => {
    const row = host.db
      .prepare("SELECT conversation_id, text, data FROM messages WHERE id = ? AND kind = 'user'")
      .get(input.post);
    if (row === undefined) throw new MethodError("not_found", `no team post ${input.post}`);
    const data = JSON.parse(text(row, "data")) as Record<string, unknown>;
    const parsed = parse(teamRoute, data["teamRoute"]);
    if (!parsed.ok) throw new MethodError("not_found", `message ${input.post} is not a routed team post`);
    const route = parsed.value;
    const teamId = text(row, "conversation_id");
    const skip = (): MoveTeamPostResult => ({ route, launches: [], recorded: false, teamId, moved: false });
    if (input.guard !== undefined) {
      const answers = route.roles.filter((item) => item.role === "answer").map((item) => item.bot);
      if (answers.length !== 1 || answers[0] !== input.guard.expectAnswerer) return skip();
      if (
        input.guard.forbidHadPost === true &&
        (input.bot === input.guard.expectAnswerer || botHadPost(host.db, input.post, input.bot))
      ) {
        return skip();
      }
    }
    const postComments = commentsOf(data["comments"]);
    const postAttachments = attachmentsOf(data["attachments"]);
    const facts = teamPostFacts(
      host.db,
      teamId,
      text(row, "text"),
      undefined,
      postComments,
      postAttachments.length > 0,
    );
    if (!facts.roster.some((member) => member.id === input.bot)) {
      throw new MethodError("invalid_params", `${input.bot} is not a member of this team`);
    }
    if (route.roles.some((item) => item.bot === input.bot && item.role === "answer")) return skip();
    const from = route.roles
      .filter((item) => item.role === "answer")
      .map((item) => item.bot)
      .slice(0, 6);
    const now = host.now().toISOString();
    const roles = [
      { bot: input.bot, role: "answer" as const },
      ...route.roles.filter((item) => item.bot !== input.bot).map((item) => (item.role === "answer" ? { ...item, role: "read" as const } : item)),
    ];
    const next: TeamRoute = { ...route, roles, corrections: [...(route.corrections ?? []), { bot: input.bot, at: now }] };
    const replyTo = typeof data["replyTo"] === "string" ? data["replyTo"] : undefined;
    const nextData: Record<string, unknown> = { ...data, teamRoute: next };
    if (input.autoTurn !== undefined) {
      nextData["teamAutoTransfer"] = {
        from: input.guard?.expectAnswerer ?? from[0] ?? "",
        to: input.bot,
        turn: input.autoTurn,
        at: now,
      };
    }
    host.db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(nextData), input.post);
    const recorded = recordTeamRouteCorrection(host.db, input.post, { bot: input.bot, at: now, source: input.source, from });
    appendEvent(host.db, { type: "message", ref: input.post, createdAt: now });
    const seat = seatOf(host.db, teamId, input.bot, now);
    const thread = teamThreadBlock(recentTeamLines(host.db, teamId, { excludePost: input.post }), input.bot);
    return {
      route: next,
      launches: deliverTeamAnswer(host, {
        conversationId: seat,
        team: { conversation: teamId, post: input.post },
        text: `${quotePrefix(host.db, replyTo)}${bodyWithComments(postComments, text(row, "text"))}`,
        ...(postAttachments.length === 0 ? {} : { attachments: postAttachments }),
        ...(thread.length === 0 ? {} : { thread }),
      }),
      recorded,
      teamId,
      moved: true,
    };
  });
  if (result.moved) {
    for (const turnId of result.launches) launchHeld(host, turnId);
    host.hub.flush();
    if (result.recorded) void learnFromCorrection(host, result.teamId, input.post);
  }
  return { route: result.route, moved: result.moved };
}

function tryOutOfScopeHandoff(host: LoopHost, input: OutOfScopeAnswer): OutOfScopeOutcome {
  const row = host.db
    .prepare("SELECT conversation_id, data FROM messages WHERE id = ? AND kind = 'user'")
    .get(input.postId);
  if (row === undefined) return "skip";
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text(row, "data")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "skip";
    data = parsed as Record<string, unknown>;
  } catch {
    return "skip";
  }
  const teamId = text(row, "conversation_id");
  const conversation = host.db.prepare("SELECT kind FROM conversations WHERE id = ?").get(teamId);
  if (conversation === undefined || text(conversation, "kind") !== "team") return "skip";
  const parsedRoute = parse(teamRoute, data["teamRoute"]);
  if (!parsedRoute.ok) return "skip";
  const route = parsedRoute.value;
  const answers = route.roles.filter((item) => item.role === "answer").map((item) => item.bot);
  if (answers.length !== 1 || answers[0] !== input.botId) return "skip";
  if (!automaticTeamPost(host.db, input.postId, input.botId, data)) return "fallback";
  const roster = teamRoster(host.db, teamId);
  const named = ownersInLine(input.line, roster, input.botId);
  const eligible = named.filter(
    (member) =>
      member !== input.botId &&
      !route.roles.some((item) => item.bot === member && item.role !== "read") &&
      !botHadPost(host.db, input.postId, member),
  );
  if (eligible.length !== 1) return "fallback";
  const target = eligible[0];
  if (target === undefined) return "fallback";
  const moved = runMoveTeamPost(host, {
    post: input.postId,
    bot: target,
    source: "handoff",
    guard: { expectAnswerer: input.botId, forbidHadPost: true },
    autoTurn: input.turnId,
  });
  return moved.moved ? "transferred" : "skip";
}

function automaticTeamPost(
  db: DatabaseSync,
  post: string,
  from: string,
  data: Record<string, unknown>,
): boolean {
  const log = readTeamRouteLogPost(db, post);
  if (log === null) return false;
  if (log.context.named.length > 0 || log.context.quotedAuthor !== null) return false;
  if ((log.context.comments ?? []).some((entry) => entry.author !== null)) return false;
  const last = log.corrections[log.corrections.length - 1];
  if (last === undefined) return true;
  if (last.source !== "handoff") return false;
  const auto = storedAutoTransfer(data);
  return auto !== null && auto.to === from && auto.to === last.bot && auto.at === last.at;
}

function storedAutoTransfer(data: Record<string, unknown>): AutoTransfer | null {
  const value = data["teamAutoTransfer"];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const from = record["from"];
  const to = record["to"];
  const turn = record["turn"];
  const at = record["at"];
  if (typeof from !== "string" || typeof to !== "string" || typeof turn !== "string" || typeof at !== "string") {
    return null;
  }
  return { from, to, turn, at };
}

function ownersInLine(line: string, roster: readonly TeamRosterMember[], selfId: string): string[] {
  const lower = line.toLowerCase();
  const found: string[] = [];
  for (const member of roster) {
    if (member.id === selfId) continue;
    const labels = [member.name.trim().toLowerCase(), member.id.trim().toLowerCase()];
    if (!labels.some((label) => label.length > 0 && containsLabel(lower, label))) continue;
    if (!found.includes(member.id)) found.push(member.id);
  }
  return found;
}

function containsLabel(text: string, label: string): boolean {
  let index = 0;
  while (index < text.length) {
    const at = text.indexOf(label, index);
    if (at < 0) return false;
    const before = at === 0 ? undefined : text[at - 1];
    const after = text[at + label.length];
    if (!labelBoundary(before) && !labelBoundary(after)) return true;
    index = at + 1;
  }
  return false;
}

function labelBoundary(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char) && !/\p{Script=Hangul}/u.test(char);
}

onOutOfScopeAnswer(tryOutOfScopeHandoff);

function botHadPost(db: DatabaseSync, post: string, bot: string): boolean {
  const seat = db
    .prepare(
      `SELECT 1 FROM turns JOIN conversations ON conversations.id = turns.conversation_id
       WHERE turns.team_post_id = ? AND conversations.kind = 'seat' AND conversations.bot_id = ? LIMIT 1`,
    )
    .get(post, bot);
  if (seat !== undefined) return true;
  const author = db
    .prepare(
      `SELECT 1 FROM messages JOIN turns ON turns.id = messages.turn_id
       WHERE turns.team_post_id = ? AND messages.author_bot_id = ? LIMIT 1`,
    )
    .get(post, bot);
  if (author !== undefined) return true;
  const teamTurn = db
    .prepare(
      `SELECT conversations.bot_id AS bot FROM turns
       JOIN conversations ON conversations.id = turns.conversation_id
       WHERE turns.team_post_id = ? AND conversations.kind = 'team' AND turns.team IS NULL LIMIT 1`,
    )
    .get(post);
  if (teamTurn === undefined) return false;
  const log = readTeamRouteLogPost(db, post);
  if (log === null) return text(teamTurn, "bot") === bot;
  return log.roles.some((item) => item.bot === bot && item.role === "answer");
}

function rememberHandoff(db: DatabaseSync, key: string, route: TeamRoute): void {
  let keys = handoffKeys.get(db);
  if (keys === undefined) {
    keys = new Map<string, TeamRoute>();
    handoffKeys.set(db, keys);
  }
  if (keys.size >= HANDOFF_KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, route);
}

function recordReMention(host: LoopHost, params: Params<"conversation.send">, facts: TeamPostFacts): void {
  if (facts.named.length !== 1) return;
  const bot = facts.named[0];
  if (bot === undefined) return;
  const teamId = params.conversation;
  const row = previousRouteLog(host.db, teamId, params);
  if (row === null || row.conversation !== teamId) return;
  if (row.context.named.length !== 0 || row.context.quotedAuthor !== null) return;
  const p1Route = messageRoute(host.db, teamId, row.post);
  if (p1Route === null) return;
  if (p1Route.roles.some((item) => item.bot === bot && (item.role === "answer" || item.role === "work"))) return;
  const now = host.now();
  const age = now.getTime() - Date.parse(row.createdAt);
  const reply = params.replyTo !== undefined;
  if (!Number.isFinite(age) || age > (reply ? RE_MENTION_REPLY_WINDOW_MS : RE_MENTION_WINDOW_MS)) return;
  if (!refersToPost(row.context.post, row.context.members, params, facts.roster)) return;
  const from = p1Route.roles
    .filter((item) => item.role === "answer")
    .map((item) => item.bot)
    .slice(0, 6);
  const recorded = recordTeamRouteCorrection(host.db, row.post, {
    bot,
    at: now.toISOString(),
    source: "re-mention",
    from,
    post: params.id,
  });
  if (recorded) void learnFromCorrection(host, row.conversation, row.post);
}

function previousRouteLog(
  db: DatabaseSync,
  teamId: string,
  params: Params<"conversation.send">,
): TeamRouteLogRow | null {
  if (params.replyTo === undefined) return latestTeamRouteLogRow(db, teamId, params.id);
  const target = db
    .prepare(
      `SELECT messages.kind AS kind, messages.conversation_id AS conversation_id, messages.data AS data,
              turns.team_post_id AS team_post_id
       FROM messages LEFT JOIN turns ON turns.id = messages.turn_id
       WHERE messages.id = ?`,
    )
    .get(params.replyTo);
  if (target === undefined) return null;
  if (text(target, "kind") === "user" && text(target, "conversation_id") === teamId) {
    const data = jsonOrNull(target, "data");
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      const parsed = parse(teamRoute, (data as Record<string, unknown>)["teamRoute"]);
      if (parsed.ok) {
        const row = readTeamRouteLogPost(db, params.replyTo);
        return row !== null && row.conversation === teamId ? row : null;
      }
    }
  }
  if (text(target, "kind") === "assistant") {
    const post = textOrNull(target, "team_post_id");
    if (post !== null) {
      const row = readTeamRouteLogPost(db, post);
      return row !== null && row.conversation === teamId ? row : null;
    }
  }
  return null;
}

function messageRoute(db: DatabaseSync, teamId: string, post: string): TeamRoute | null {
  const row = db.prepare("SELECT conversation_id, kind, data FROM messages WHERE id = ?").get(post);
  if (row === undefined || text(row, "conversation_id") !== teamId || text(row, "kind") !== "user") return null;
  const data = jsonOrNull(row, "data");
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const parsed = parse(teamRoute, (data as Record<string, unknown>)["teamRoute"]);
  return parsed.ok ? parsed.value : null;
}

function refersToPost(
  p1: string,
  p1Roster: readonly TeamRosterMember[],
  p2: Params<"conversation.send">,
  p2Roster: readonly TeamRosterMember[],
): boolean {
  const p1Text = stripped(p1, p1Roster);
  const p2Text = stripped(clip(p2.text, POST_LIMIT), p2Roster);
  if (p1Text.length > 0 && p2Text.length > 0 && p1Text.toLowerCase() === p2Text.toLowerCase()) return true;
  const p1Terms = routingTerms(p1Text);
  const p2Terms = routingTerms(p2Text);
  const p2Set = new Set(p2Terms);
  let shared = 0;
  for (const term of p1Terms) {
    if (p2Set.has(term)) shared += 1;
  }
  if (shared >= 2 && similarity(p1Terms, p2Terms) >= REPEAT_SIMILARITY) return true;
  const reply = p2.replyTo !== undefined;
  if (!reply && (p2.attachments?.length ?? 0) === 0 && !/[\p{L}\p{N}]/u.test(p2Text)) return true;
  if (reply && contentWords(p2Text).length === 0) return true;
  return false;
}

function resolveMember(roster: readonly TeamRosterMember[], name: string): string | null {
  const lower = name.toLowerCase();
  const found = roster.find((member) => member.id.toLowerCase() === lower || member.name.toLowerCase() === lower);
  return found?.id ?? null;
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

async function timed<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<TimedResult<T>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<TimedResult<T>>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ kind: "timedOut" });
    }, ms);
    timer.unref();
  });
  try {
    return await Promise.race([
      work(controller.signal).then(
        (value): TimedResult<T> => ({ kind: "ok", value }),
        (error: unknown): TimedResult<T> => ({ kind: "failed", reason: error instanceof Error ? error.name : "Error" }),
      ),
      expired,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function elapsed(started: number): number {
  return Math.max(0, Math.round(performance.now() - started));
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

function clipCap(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, Math.max(0, limit - 1))}…`;
}

function tailCap(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `…${value.slice(-Math.max(0, limit - 1))}`;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function indent(value: string): string {
  return value
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}
