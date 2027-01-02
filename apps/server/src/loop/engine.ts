import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  Attempt,
  Attachment,
  ConcreteChainEntry,
  Conversation,
  Params,
  Result,
  TeamPlan,
  TeamPlanSource,
  TeamRoute,
  TeamRouteBackend,
  MessageComment,
  TeamTag,
} from "@chaeyn/classify-protocol";
import {
  CONVERSATION_KINDS,
  STEP_IMAGES_MAX,
  STEP_PURPOSE_MAX,
  WORK_STEP_KINDS,
  id,
  parse,
  stepImage,
  type StepImage,
} from "@chaeyn/classify-protocol";
import { providerAccountFor, renewRejectedChatGpt } from "../accounts/accounts.js";
import { recordAccountUsage } from "../accounts/usage.js";
import { denyAllPending, requestApproval } from "../approvals/store.js";
import { cancelPendingElicitations } from "../connectors/elicitation.js";
import { beginTurnToken, endTurnToken } from "../approvals/token.js";
import { approveToolCall } from "../approvals/tool.js";
import { readBot } from "../bots/bots.js";
import { exchangeOnTurn } from "../bots/exchange.js";
import { personNameSetting } from "../settings/person.js";
import { answerOpenChoices } from "../conversations/choice.js";
import { bodyWithComments, resolveComments } from "../conversations/comments.js";
import { editableMessage, editMessage } from "../conversations/edit.js";
import {
  clipText,
  DELIVERED_ELSEWHERE,
  insertMessage,
  listStoredMessages,
  placeQueuedMessage,
  QUEUE_ORDER,
  updateStep,
  type StepData,
  type StoredMessage,
} from "../conversations/messages.js";
import { cancelWaiting, isWaitingOnTerminal } from "../exec/registry.js";
import { applyOnce, clearTurnRead, listQueue, noteQueueMoved, noteTurnRead, requireQueued } from "../conversations/queue.js";
import { attachReactionLines, userReactionLines } from "../conversations/reactions.js";
import { teamMentionCheckCue, uncontactedActionableMentions } from "../conversations/team-mentions.js";
import { planAnswererInput, planStepInput } from "../conversations/team-plan-input.js";
import {
  planDeliveries,
  recentTeamLines,
  rulesRoles,
  seatOf,
  teamPostFacts,
  teamRoster,
  teamThreadBlock,
  type TeamAssignment,
  type TeamPostFacts,
} from "../conversations/teams.js";
import { flushRoutineConnectCards, writeConnectCard, type ConnectIntent } from "../connectors/card.js";
import { appendEvent, newestSeq, withTransaction } from "../db/database.js";
import { hookNameOf, hookTurnPrompt } from "../hooks/turn.js";
import { int, jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { mediaByMessage } from "../media/attach.js";
import { backgroundTarget, effortFor, type BackgroundTarget } from "../models/tasks.js";
import { bindAttachments, storeStepImages } from "../media/store.js";
import type { InterruptReason, TurnTrigger } from "../db/schema.js";
import { botFolder } from "../permissions/paths.js";
import { scratchPath, scratchName } from "../daemon/paths.js";
import { MethodError } from "../protocol/errors.js";
import type { Hub } from "../protocol/hub.js";
import {
  commitSendLatencyAnswer,
  dropSendLatencyTurn,
  noteSendLatencyContextReady,
  noteSendLatencyStreamCall,
  noteSendLatencyStreamEnd,
  noteSendLatencyText,
  resetSendLatencyCandidate,
  type SendLatencyHandle,
} from "../protocol/send-latency.js";
import type { QuietGc } from "../daemon/quiet-gc.js";
import { agentLog } from "../providers/agent/pool.js";
import { runAgentTool, type ToolBudget } from "../providers/agent/turn.js";
import {
  BotEndedTurn,
  Cancelled,
  endedByBot,
  isHttpAccount,
  type AgentToolCall,
  type AgentToolResult,
  type ContentBlock,
  type FailureClass,
  type FetchLike,
  type ModelContent,
  type ModelEvent,
  type ModelRequest,
  type ModelTool,
  type OwnToolRequest,
  type Provider,
  type ProviderAccount,
  type ToolCall,
} from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { meteredStream, recordModelUsage, turnCacheTtl, turnUsageKind, type WakeOrigin } from "../usage/model-usage.js";
import { MODEL_TOOLS } from "../tools/catalog.js";
import { deriveStepMeta } from "../tools/step-meta.js";
import { memoryDeltaNote, sessionNotePosition, sessionSources, teamMemoryNote } from "./facts-snapshot.js";
import { isQuickConversation, QUICK_COMMANDS_TEXT, quickSystemExtra, quickTools, quickTurnNote } from "../quick/context.js";
import { connectionLines } from "../tools/connector.js";
import { pstackGuidanceAvailable } from "../pstack/guidance.js";
import { recordCorrection, recordToolEvidence } from "../skills/evidence.js";
import { redactStoredText } from "../tools/redact.js";
import type { VaultHost } from "../vault/host.js";
import { inBackground, proposeFromHistory } from "../bots/soul-fast.js";
import { soulNoteText } from "../bots/soul.js";
import { benchMark } from "../bench-marks.js";
import { attachRecall, computeRecall, prefetchEligible, writeRecall, type RecallWrite } from "../memory/attach.js";
import { checkNearWindow, compactTurn, readCompaction, type CompactRequest, type CompactResult, type CompactTiming } from "./compact.js";
import {
  BOT_TURN_NOTE,
  composeSystem,
  contextFor,
  reactionSection,
  ROUTINE_DELIVERY_NOTE,
  teamAnswerLabels,
  TEAM_ANSWER_NOTE,
  TEAM_FLAG,
  TEAM_READ_NOTE,
  TEAM_WORK_NOTE,
  withSummary,
  workerWakeCue,
  WORKER_TURN_NOTE,
  type TurnSources,
} from "./context.js";
import { quietAnswer } from "./quiet-answer.js";
import { acknowledgesWorkerEnd, mentionsPr, parseWakeEvent, statesWorkerEnd, wakeEventSupersededBy, wakeEventSupersedes } from "./wake-events.js";
import { dropPartial, holdPartial, livePartial } from "./partials.js";
import { estimateTokens } from "./tokens.js";
import { STEP_LIMIT_NOTE } from "./step-limit.js";
import { RAW_TOOL_CALL_ERROR, hasRawToolCallMarkup } from "./tool-markup.js";
import { writeTurnNotice } from "./notice.js";
import {
  chainFor,
  delay,
  entrySkipReason,
  errorRowText,
  idleOrLimit,
  nextStreamEvent,
  trackStreamDrain,
  trackStreamWork,
  type StreamRead,
  type StreamWork,
  persistSkip,
  STREAM_IDLE_MS,
  switchRowText,
  walkChain,
  withTakeover,
  type CallResult,
} from "./fallback.js";

;

export const STEP_LIMIT = 300;

export interface StoredToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly botId: string;
  readonly conversationId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly signal: AbortSignal;
  readonly granted?: boolean;
  readonly complete?: (request: ModelRequest) => Promise<string>;
}

export interface ToolPreviewOutcome {
  readonly address: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly plan: unknown;
  readonly binding: string;
  readonly planMatches: boolean;
  readonly matchedPreviewId: string | null;
}

export interface ToolOutcome {
  readonly status: "done" | "failed" | "denied";
  readonly summary: string;
  readonly text: string;
  readonly arguments?: string;
  readonly connect?: ConnectIntent;
  readonly content?: readonly ContentBlock[];
  readonly suggestions?: string;
  readonly preview?: ToolPreviewOutcome;
}

export function unavailableTool(call: StoredToolCall): Promise<ToolOutcome> {
  return Promise.resolve({
    status: "failed",
    summary: `tools are not available yet (${call.name})`,
    text: "tools are not available yet",
  });
}

let toolRunner: (call: StoredToolCall) => Promise<ToolOutcome> = unavailableTool;

export function executeTool(call: StoredToolCall): Promise<ToolOutcome> {
  return toolRunner(call);
}

export function setToolRunner(
  next: (call: StoredToolCall) => Promise<ToolOutcome>,
): (call: StoredToolCall) => Promise<ToolOutcome> {
  const previous = toolRunner;
  toolRunner = next;
  return previous;
}

export function runnerIs(candidate: (call: StoredToolCall) => Promise<ToolOutcome>): boolean {
  return toolRunner === candidate;
}

export type ProviderSource = (
  db: DatabaseSync,
  secrets: SecretStore,
  accountId: string,
) => Promise<{ readonly provider: Provider; readonly account: ProviderAccount }>;

export interface LoopHost {
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly secrets: SecretStore;
  readonly fetch: FetchLike;
  readonly now: () => Date;
  readonly dataDir?: string;
  readonly vault?: VaultHost;
  readonly loadProvider?: ProviderSource;
  readonly tools?: readonly ModelTool[];
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly streamIdleMs?: number;
  readonly compact?: (request: CompactRequest) => Promise<boolean>;
  readonly compactTiming?: CompactTiming;
  readonly quiet?: QuietGc;
  readonly sendLatency?: SendLatencyHandle;
}

interface ActiveTurn {
  readonly id: string;
  readonly conversationId: string;
  readonly conversationKind: Conversation["kind"];
  readonly botId: string;
  readonly trigger: TurnTrigger;
  readonly wakeOrigin: WakeOrigin | undefined;
  readonly routineId: string | null;
  readonly prompt: string | null;
  readonly inputMessageId: string | null;
  readonly entry: ConcreteChainEntry | null;
  readonly accountLabel: string | null;
  readonly backgroundTarget: BackgroundTarget | null | undefined;
}

const carriedTargets = new WeakMap<DatabaseSync, Map<string, BackgroundTarget | null>>();
const preparedTurns = new WeakMap<DatabaseSync, Map<string, PreparedTurn>>();
const PREVIEW_SIGNAL = new AbortController().signal;

interface PreparedTurn {
  readonly entry: ConcreteChainEntry;
  readonly request: ModelRequest;
  readonly readIds: readonly string[];
  readonly recall: RecallWrite | null;
  readonly throughSeq: number | null;
}

interface Collected {
  text: string;
  messageId: string | null;
  calls: ToolCall[];
  done: Extract<ModelEvent, { type: "done" }> | null;
}

type CollectResult = { readonly kind: "ok"; readonly collected: Collected } | { readonly kind: "idle"; readonly failure: FailureClass };

class TurnEnded extends Error {
  constructor() {
    super("turn ended");
    this.name = "TurnEnded";
  }
}

type RoutineFinisher = (
  db: DatabaseSync,
  nowIso: string,
  end: {
    readonly turnId: string;
    readonly outcome: "done" | "error" | "quiet";
    readonly card: string | null;
    readonly answer?: string;
  },
) => void;

let routineFinisher: RoutineFinisher = () => undefined;

export function setRoutineFinisher(next: RoutineFinisher): void {
  routineFinisher = next;
}

type BotTurnEnded = (host: LoopHost, turnId: string, text: string) => void;

let botTurnEnded: BotTurnEnded | null = null;

export function onBotTurnEnded(next: BotTurnEnded): void {
  botTurnEnded = next;
}

type BotTurnFailed = (host: LoopHost, turnId: string, message: string) => void;

let botTurnFailed: BotTurnFailed | null = null;

export function onBotTurnFailed(next: BotTurnFailed): void {
  botTurnFailed = next;
}

type TurnSettled = (host: LoopHost, turnId: string) => void;

let turnSettled: TurnSettled | null = null;

export function onTurnSettled(next: TurnSettled): void {
  turnSettled = next;
}

export interface DirectPost {
  readonly conversationId: string;
  readonly messageId: string;
  readonly turnId: string;
  readonly text: string;
}

type DirectPostListener = (host: LoopHost, post: DirectPost) => void;

let directPostListener: DirectPostListener | null = null;

export function onDirectPost(next: DirectPostListener): void {
  directPostListener = next;
}

type RouteGate = (host: LoopHost, post: DirectPost) => boolean;

let routeGate: RouteGate | null = null;

export function onRouteGate(next: RouteGate): void {
  routeGate = next;
}

interface PartialNotice {
  text(host: LoopHost, turnId: string, full: string, piece: string, saved: boolean): void;
  clear(host: LoopHost, turnId: string): void;
  end(db: DatabaseSync, turnId: string): void;
}

let partialNotice: PartialNotice | null = null;

export function onPartial(next: PartialNotice): void {
  partialNotice = next;
}

type ContextExtra = (db: DatabaseSync, turnId: string) => string | null;

let contextExtra: ContextExtra | null = null;

export function onContextExtra(next: ContextExtra): void {
  contextExtra = next;
}

type TurnEndListener = (turnId: string, conversationId: string) => void;

const turnEndListeners = new WeakMap<DatabaseSync, TurnEndListener>();

export function onTurnEnded(db: DatabaseSync, listener: TurnEndListener): () => void {
  turnEndListeners.set(db, listener);
  return () => {
    if (turnEndListeners.get(db) === listener) turnEndListeners.delete(db);
  };
}

export interface FinishedTurn {
  readonly id: string;
  readonly conversationId: string;
  readonly state: "done" | "error" | "stopped" | "interrupted";
  readonly teamPostId: string | null;
  readonly planStep: string | null;
  readonly needsInput: boolean;
}

type TurnFinishedListener = (host: LoopHost, turn: FinishedTurn) => void;

let turnFinishedListener: TurnFinishedListener | null = null;

export function onTurnFinished(next: TurnFinishedListener): void {
  turnFinishedListener = next;
}

const controllers = new WeakMap<DatabaseSync, Map<string, AbortController>>();
const turnReads = new WeakMap<DatabaseSync, Map<string, Set<string>>>();
const handedOffTurns = new WeakMap<DatabaseSync, Set<string>>();
const finishedHandoffs = new WeakMap<DatabaseSync, Set<string>>();
const turnBotContacts = new WeakMap<DatabaseSync, Map<string, Set<string>>>();
const stopKeys = new WeakMap<DatabaseSync, Set<string>>();
const retryKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const editKeys = new WeakMap<DatabaseSync, Map<string, string>>();
export const FOLDING_STATUS = "Tidying older messages";
const KEY_LIMIT = 256;

export interface TeamPlanStepSeed {
  readonly id: string;
  readonly bot: string;
  readonly task: string;
  readonly after: readonly string[];
}

export interface TeamPlanSeed {
  readonly answerer: string;
  readonly source: TeamPlanSource;
  readonly steps: readonly TeamPlanStepSeed[];
}

export interface TeamSendDecision {
  readonly backend: TeamRouteBackend;
  readonly roles: readonly TeamAssignment[];
  readonly plan?: TeamPlanSeed;
}

type ConversationSend = Params<"conversation.send"> & { readonly runResult?: string };

export function sendConversation(
  host: LoopHost,
  params: ConversationSend,
  decision?: TeamSendDecision,
): Result<"conversation.send"> {
  benchMark("send");
  const created = withTransaction(host.db, () => {
    const conversation = requireConversation(host.db, params.conversation);
    const team = conversation.kind === "team";
    const existing = host.db.prepare("SELECT conversation_id, turn_id FROM messages WHERE id = ?").get(params.id);
    if (existing !== undefined) {
      if (text(existing, "conversation_id") !== params.conversation) {
        throw new MethodError("conflict", "that message id belongs to another conversation");
      }
      const turnId = textOrNull(existing, "turn_id") ?? (team ? existingTeamTurn(host.db, params.id) : null);
      if (turnId === null) throw new MethodError("conflict", "this message has no turn");
      return { messageId: params.id, turnId, launches: [] as string[], interrupted: [] as string[], answered: [] as string[], fresh: false, kind: conversation.kind };
    }
    const comments = resolveComments(host.db, params.conversation, params.comments ?? [], {
      text: params.text,
      hasAttachments: (params.attachments?.length ?? 0) > 0,
    });
    const deliveries: Delivery[] = team
      ? teamDeliveries(host, params, decision)
      : [
          {
            conversationId: params.conversation,
            text: params.text,
            replyTo: params.replyTo,
            messageId: params.id,
            team: null,
            turn: true,
            comments,
          },
        ];
    const interrupted: string[] = [];
    const launches: string[] = [];
    const answered: string[] = [];
    let first: { messageId: string; turnId: string } | undefined;
    for (const delivery of deliveries) {
      if (!delivery.turn) {
        storePassiveRead(host, params, delivery);
        continue;
      }
      const stored = storeUserSend(host, params, delivery);
      interrupted.push(...stored.interrupted);
      launches.push(...stored.launches);
      if (stored.answered) answered.push(delivery.conversationId);
      if (first === undefined) first = { messageId: team ? params.id : stored.messageId, turnId: stored.turnId };
    }
    if (first === undefined) throw new MethodError("not_found", "no conversation for the named bot");
    return { messageId: first.messageId, turnId: first.turnId, launches, interrupted, answered, fresh: true, kind: conversation.kind };
  });
  if (host.sendLatency !== undefined) {
    const latency = host.sendLatency;
    const eligible =
      created.fresh &&
      created.kind === "main" &&
      params.replyTo === undefined &&
      (params.comments?.length ?? 0) === 0 &&
      (params.attachments?.length ?? 0) === 0 &&
      created.launches.includes(created.turnId) &&
      created.answered.length === 0;
    if (eligible) latency.bindTurn(created.turnId);
    else latency.drop();
  }
  notifyInterrupted(host, created.interrupted);
  for (const id of created.interrupted) controllerFor(host.db, id)?.abort();
  for (const conversationId of created.answered) cancelWaiting(host.db, conversationId, params.text);
  if (created.fresh) {
    directPostListener?.(host, {
      conversationId: params.conversation,
      messageId: created.messageId,
      turnId: created.turnId,
      text: params.text,
    });
  }
  host.hub.flush();
  const held =
    created.fresh &&
    created.launches.includes(created.turnId) &&
    routeGate?.(host, {
      conversationId: params.conversation,
      messageId: created.messageId,
      turnId: created.turnId,
      text: params.text,
    }) === true;
  for (const turnId of created.launches) {
    if (!held || turnId !== created.turnId) launch(host, turnId);
  }
  return { message: created.messageId, turn: created.turnId };
}

export function startSpokenTurn(
  host: LoopHost,
  input: { readonly conversationId: string; readonly messageId: string },
): { readonly message: string; readonly turn: string } {
  const turnId = randomUUID();
  const started = withTransaction(host.db, () => {
    const conversation = requireConversation(host.db, input.conversationId);
    const row = host.db
      .prepare("SELECT conversation_id, kind, author_bot_id, turn_id, text, data FROM messages WHERE id = ?")
      .get(input.messageId);
    if (row === undefined || text(row, "conversation_id") !== input.conversationId) {
      throw new MethodError("not_found", `no message ${input.messageId}`);
    }
    if (text(row, "kind") !== "user" || textOrNull(row, "author_bot_id") !== null) {
      throw new MethodError("invalid_params", "a spoken turn needs a person message");
    }
    if (textOrNull(row, "turn_id") !== null) {
      throw new MethodError("conflict", "this message already belongs to a turn");
    }
    let teamPostId: string | null = null;
    if (conversation.kind === "team") {
      const raw = jsonOrNull(row, "data");
      const data: Record<string, unknown> =
        typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      if (data["teamRoute"] === undefined) {
        const teamRoute: TeamRoute = {
          backend: "rules",
          roles: [{ bot: conversation.botId, role: "answer" }],
          done: [],
        };
        host.db
          .prepare("UPDATE messages SET data = ? WHERE id = ?")
          .run(JSON.stringify({ ...data, teamRoute }), input.messageId);
        appendEvent(host.db, { type: "message", ref: input.messageId, createdAt: nowIso(host) });
      }
      teamPostId = input.messageId;
    }
    const queued = hasActiveWorkTurn(host.db, input.conversationId);
    insertTurn(host, turnId, input.conversationId, "user", queued, null, null, null, teamPostId);
    const updated = host.db
      .prepare("UPDATE messages SET turn_id = ? WHERE id = ? AND turn_id IS NULL")
      .run(turnId, input.messageId);
    if (Number(updated.changes) === 0) throw new MethodError("conflict", "this message already belongs to a turn");
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: nowIso(host) });
    if (queued) appendEvent(host.db, { type: "queue", ref: input.conversationId, createdAt: nowIso(host) });
    return { queued, text: text(row, "text") };
  });
  directPostListener?.(host, {
    conversationId: input.conversationId,
    messageId: input.messageId,
    turnId,
    text: started.text,
  });
  host.hub.flush();
  const held =
    !started.queued &&
    routeGate?.(host, {
      conversationId: input.conversationId,
      messageId: input.messageId,
      turnId,
      text: started.text,
    }) === true;
  if (!held) launch(host, turnId);
  return { message: input.messageId, turn: turnId };
}

export function resumeSpokenTranscripts(host: LoopHost): readonly string[] {
  const rows = host.db
    .prepare(
      `SELECT m.id AS id, m.conversation_id AS conversation_id
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE m.kind = 'user' AND m.author_bot_id IS NULL AND m.turn_id IS NULL AND m.replaced_by IS NULL
         AND c.kind IN ('main', 'team')
         AND json_extract(m.data, '$.voiceCall') = 1
         AND NOT EXISTS (
           SELECT 1 FROM messages reply
           WHERE reply.conversation_id = m.conversation_id AND reply.replaced_by IS NULL
             AND reply.kind = 'assistant' AND json_extract(reply.data, '$.voiceReplyTo') = m.id
         )
       ORDER BY m.seq ASC`,
    )
    .all();
  const turns: string[] = [];
  for (const row of rows) {
    try {
      const started = startSpokenTurn(host, { conversationId: text(row, "conversation_id"), messageId: text(row, "id") });
      turns.push(started.turn);
    } catch {
      continue;
    }
  }
  return turns;
}

export function launchHeld(
  host: LoopHost,
  turnId: string,
  target?: BackgroundTarget | null,
  prepared?: PreparedTurn | null,
): void {
  if (target !== undefined) {
    let map = carriedTargets.get(host.db);
    if (map === undefined) {
      map = new Map();
      carriedTargets.set(host.db, map);
    }
    map.set(turnId, target);
  }
  if (prepared !== undefined && prepared !== null) {
    let map = preparedTurns.get(host.db);
    if (map === undefined) {
      map = new Map();
      preparedTurns.set(host.db, map);
    }
    map.set(turnId, prepared);
  }
  launch(host, turnId);
}

export function withdrawTurn(host: LoopHost, turnId: string): void {
  const row = host.db.prepare("SELECT status, queued FROM turns WHERE id = ?").get(turnId);
  if (row === undefined || text(row, "status") !== "running") return;
  const controller = controllerFor(host.db, turnId);
  if (int(row, "queued") === 1 || controller === undefined) {
    endTurn(host, turnId, { state: "stopped" });
    return;
  }
  controller.abort();
}

interface Delivery {
  readonly conversationId: string;
  readonly messageId: string;
  readonly text: string;
  readonly replyTo: string | undefined;
  readonly team: TeamTag | null;
  readonly post?: TeamSendDecision;
  readonly turn: boolean;
  readonly planStep?: string;
  readonly attachments?: readonly Attachment[];
  readonly comments?: readonly MessageComment[];
  readonly thread?: string;
}

function storePassiveRead(host: LoopHost, params: Params<"conversation.send">, delivery: Delivery): void {
  const { conversationId, messageId } = delivery;
  if (delivery.replyTo !== undefined) requireReplyTarget(host.db, conversationId, delivery.replyTo);
  const now = nowIso(host);
  insertMessage(host.db, {
    id: messageId,
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: delivery.text,
    data: {
      attachments: bindAttachments(host.db, conversationId, params.attachments ?? []),
      ...(delivery.replyTo === undefined ? {} : { replyTo: delivery.replyTo }),
      ...(delivery.team === null ? {} : { team: delivery.team }),
      ...(delivery.team?.role === "read" ? { teamAuthor: personNameSetting(host.db) ?? "person" } : {}),
      ...(delivery.thread === undefined || delivery.thread.length === 0 ? {} : { teamThread: delivery.thread }),
    },
    createdAt: now,
    unread: false,
  });
  appendEvent(host.db, { type: "message", ref: messageId, createdAt: now });
}

function storeUserSend(
  host: LoopHost,
  params: ConversationSend,
  delivery: Delivery,
): { messageId: string; turnId: string; launches: string[]; interrupted: string[]; answered: boolean } {
  const { conversationId, messageId } = delivery;
  const { replyTo: _replyTo, comments: _comments, ...rest } = params;
  const sent = { ...rest, text: delivery.text, ...(delivery.replyTo === undefined ? {} : { replyTo: delivery.replyTo }) };
  if (sent.replyTo !== undefined) requireReplyTarget(host.db, conversationId, sent.replyTo);
  const teamPost = delivery.team?.post ?? (delivery.post === undefined ? null : params.id);
  const interrupted = params.interrupt === true ? interruptActive(host, conversationId, teamPost) : [];
  const turnId = randomUUID();
  const answered = hasActiveWorkTurn(host.db, conversationId) && isWaitingOnTerminal(host.db, conversationId);
  const queued = !answered && hasActiveWorkTurn(host.db, conversationId);
  const teamPostId = delivery.team?.post ?? (delivery.post === undefined ? null : params.id);
  insertTurn(
    host,
    turnId,
    conversationId,
    "user",
    queued,
    null,
    null,
    delivery.team === null ? null : JSON.stringify(delivery.team),
    teamPostId,
    delivery.planStep ?? null,
  );
  if (answered) {
    host.db.prepare("UPDATE turns SET status = 'done', ended_at = ? WHERE id = ?").run(nowIso(host), turnId);
  }
  insertMessage(host.db, {
    id: messageId,
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId,
    text: sent.text,
    data: {
      attachments: bindAttachments(host.db, conversationId, delivery.attachments ?? params.attachments ?? []),
      ...(sent.replyTo === undefined ? {} : { replyTo: sent.replyTo }),
      ...(delivery.comments === undefined || delivery.comments.length === 0 ? {} : { comments: delivery.comments }),
      ...(delivery.post === undefined ? {} : { teamRoute: teamRouteData(delivery.post) }),
      ...(params.runResult === undefined ? {} : { runResult: params.runResult }),
      ...(delivery.thread === undefined || delivery.thread.length === 0 ? {} : { teamThread: delivery.thread }),
    },
    createdAt: nowIso(host),
    unread: false,
  });
  appendEvent(host.db, { type: "message", ref: messageId, createdAt: nowIso(host) });
  answerOpenChoices(host.db, conversationId, sent, nowIso(host));
  appendEvent(host.db, { type: "turn", ref: turnId, createdAt: nowIso(host) });
  if (queued) appendEvent(host.db, { type: "queue", ref: conversationId, createdAt: nowIso(host) });
  recordCorrection(host.db, { conversationId, newTurnId: turnId, messageId, text: sent.text, now: nowIso(host) });
  return { messageId, turnId, launches: queued || answered ? [] : [turnId], interrupted, answered };
}

function teamDeliveries(host: LoopHost, params: Params<"conversation.send">, decision: TeamSendDecision | undefined): Delivery[] {
  const teamId = params.conversation;
  const now = nowIso(host);
  const facts = teamPostFacts(
    host.db,
    teamId,
    params.text,
    params.replyTo,
    params.comments,
    (params.attachments?.length ?? 0) > 0,
  );
  const recent = recentTeamLines(host.db, teamId, { excludePost: params.id });
  const chosen = decision ?? { backend: "rules" as const, roles: rulesRoles(facts) };
  const deliveryPlan = planDeliveries(host.db, teamId, facts, chosen.roles, params.text, params.replyTo, now);
  const postText = bodyWithComments(facts.comments, params.text);
  if (chosen.plan !== undefined) {
    const plan = materializePlan(chosen.plan);
    const stepBots = new Set(plan.steps.map((step) => step.bot));
    const leaderRead = deliveryPlan.deliveries.find(
      (item) => item.bot === facts.leader && item.role === "read" && !item.turn && !stepBots.has(item.bot),
    );
    storeTeamPost(host, params, teamId, facts.author !== null, chosen, leaderRead?.text, plan, facts.comments);
    const deliveries: Delivery[] = [];
    const workers = plan.steps.map((step) => ({
      name: nameIn(facts, step.bot),
      task: step.task,
    }));
    const answerThread = teamThreadBlock(recent, plan.answerer);
    deliveries.push({
      conversationId: seatOf(host.db, teamId, plan.answerer, now),
      text: planAnswererInput({ post: postText, workers }),
      replyTo: undefined,
      messageId: randomUUID(),
      team: { conversation: teamId, post: params.id },
      turn: false,
      ...(answerThread.length === 0 ? {} : { thread: answerThread }),
    });
    for (const step of plan.steps) {
      if (step.after.length > 0) continue;
      const own = deliveryPlan.deliveries.find((item) => item.bot === step.bot);
      deliveries.push(
        stepDelivery(host, teamId, params, step, own?.text ?? postText, teamThreadBlock(recent, step.bot)),
      );
    }
    for (const delivery of deliveryPlan.deliveries) {
      if (delivery.role !== "read" || stepBots.has(delivery.bot)) continue;
      const thread = delivery.turn ? teamThreadBlock(recent, delivery.bot) : "";
      deliveries.push({
        conversationId: delivery.conversationId,
        text: delivery.text,
        replyTo: delivery.replyTo,
        messageId: randomUUID(),
        team: { conversation: teamId, post: params.id, role: "read" },
        turn: delivery.turn,
        ...(thread.length === 0 ? {} : { thread }),
      });
    }
    return deliveries;
  }
  const deliveries: Delivery[] = [];
  if (deliveryPlan.leaderInTeam) {
    deliveries.push({
      conversationId: teamId,
      text: params.text,
      replyTo: params.replyTo,
      messageId: params.id,
      team: null,
      post: chosen,
      turn: true,
      comments: facts.comments,
    });
  } else {
    const leaderRead = deliveryPlan.deliveries.find((item) => item.bot === facts.leader && item.role === "read" && !item.turn);
    storeTeamPost(host, params, teamId, facts.author !== null, chosen, leaderRead?.text, undefined, facts.comments);
  }
  for (const delivery of deliveryPlan.deliveries) {
    const tag: TeamTag = { conversation: teamId, post: params.id, ...(delivery.role === "answer" ? {} : { role: delivery.role }) };
    const thread = delivery.turn ? teamThreadBlock(recent, delivery.bot) : "";
    deliveries.push({
      conversationId: delivery.conversationId,
      text: delivery.text,
      replyTo: delivery.replyTo,
      messageId: randomUUID(),
      team: tag,
      turn: delivery.turn,
      ...(thread.length === 0 ? {} : { thread }),
    });
  }
  return deliveries;
}

function nameIn(facts: TeamPostFacts, botId: string): string {
  return facts.roster.find((member) => member.id === botId)?.name ?? botId;
}

function materializePlan(seed: TeamPlanSeed): TeamPlan {
  return {
    answerer: seed.answerer,
    source: seed.source,
    state: "running",
    steps: seed.steps.map((step) => ({
      id: step.id,
      bot: step.bot,
      task: step.task,
      after: [...step.after],
      state: step.after.length === 0 ? "running" : "waiting",
    })),
  };
}

function stepDelivery(
  host: LoopHost,
  teamId: string,
  params: Params<"conversation.send">,
  step: TeamPlanSeed["steps"][number],
  postText: string,
  thread: string,
): Delivery {
  return {
    conversationId: seatOf(host.db, teamId, step.bot, nowIso(host)),
    text: planStepInput({ post: postText, task: step.task, results: [] }),
    replyTo: undefined,
    messageId: randomUUID(),
    team: { conversation: teamId, post: params.id, role: "work" },
    turn: true,
    planStep: step.id,
    attachments: params.attachments ?? [],
    ...(thread.length === 0 ? {} : { thread }),
  };
}

export function deliverTeamAnswer(
  host: LoopHost,
  input: {
    readonly conversationId: string;
    readonly team: TeamTag;
    readonly text: string;
    readonly thread?: string;
    readonly attachments?: readonly Attachment[];
  },
): string[] {
  const messageId = randomUUID();
  const params = {
    conversation: input.conversationId,
    id: messageId,
    text: input.text,
    ...(input.attachments === undefined || input.attachments.length === 0 ? {} : { attachments: input.attachments }),
  };
  return storeUserSend(host, params, {
    conversationId: input.conversationId,
    messageId,
    text: input.text,
    replyTo: undefined,
    team: input.team,
    turn: true,
    ...(input.attachments === undefined || input.attachments.length === 0 ? {} : { attachments: input.attachments }),
    ...(input.thread === undefined || input.thread.length === 0 ? {} : { thread: input.thread }),
  }).launches;
}

export function deliverTeamStep(
  host: LoopHost,
  input: {
    readonly teamId: string;
    readonly postId: string;
    readonly stepId: string;
    readonly conversationId: string;
    readonly text: string;
    readonly attachments: readonly Attachment[];
    readonly thread?: string;
  },
): { readonly messageId: string; readonly turnId: string; readonly launches: readonly string[] } {
  const messageId = randomUUID();
  const params = { conversation: input.conversationId, id: messageId, text: input.text, attachments: input.attachments };
  const stored = storeUserSend(host, params, {
    conversationId: input.conversationId,
    messageId,
    text: input.text,
    replyTo: undefined,
    team: { conversation: input.teamId, post: input.postId, role: "work" },
    turn: true,
    planStep: input.stepId,
    attachments: input.attachments,
    ...(input.thread === undefined || input.thread.length === 0 ? {} : { thread: input.thread }),
  });
  return { messageId, turnId: stored.turnId, launches: stored.launches };
}

function teamRouteData(decision: TeamSendDecision): TeamRoute {
  return { backend: decision.backend, roles: decision.roles.map((item) => ({ bot: item.bot, role: item.role })), done: [] };
}

function storeTeamPost(
  host: LoopHost,
  params: Params<"conversation.send">,
  teamId: string,
  replyToMember: boolean,
  decision: TeamSendDecision,
  leaderReadText?: string,
  plan?: TeamPlan,
  comments: readonly MessageComment[] = [],
): void {
  if (params.replyTo !== undefined && !replyToMember) requireReplyTarget(host.db, teamId, params.replyTo);
  insertMessage(host.db, {
    id: params.id,
    conversationId: teamId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: params.text,
    data: {
      attachments: bindAttachments(host.db, teamId, params.attachments ?? []),
      teamPost: true,
      teamRoute: teamRouteData(decision),
      ...(comments.length === 0 ? {} : { comments }),
      ...(plan === undefined ? {} : { teamPlan: plan }),
      ...(leaderReadText === undefined
        ? {}
        : { leaderRead: true, teamAuthor: personNameSetting(host.db) ?? "person", ...(leaderReadText === params.text ? {} : { leaderReadText }) }),
      ...(params.replyTo === undefined ? {} : { replyTo: params.replyTo }),
    },
    createdAt: nowIso(host),
    unread: false,
  });
  appendEvent(host.db, { type: "message", ref: params.id, createdAt: nowIso(host) });
}

function firstTeamTurn(db: DatabaseSync, postId: string): string | null {
  const row = db.prepare("SELECT id FROM turns WHERE json_extract(team, '$.post') = ? ORDER BY rowid ASC LIMIT 1").get(postId);
  return row === undefined ? null : text(row, "id");
}

function existingTeamTurn(db: DatabaseSync, postId: string): string | null {
  const direct = firstTeamTurn(db, postId);
  if (direct !== null) return direct;
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(postId);
  if (row === undefined) return null;
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text(row, "data")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    data = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const planPost = data["planResume"];
  if (typeof planPost !== "string") return null;
  const resumed = db.prepare("SELECT id FROM turns WHERE team_post_id = ? ORDER BY rowid DESC LIMIT 1").get(planPost);
  return resumed === undefined ? null : text(resumed, "id");
}

function interruptActive(host: LoopHost, conversationId: string, keepPostId: string | null = null): string[] {
  const rows = host.db
    .prepare(
      `SELECT id, team_post_id FROM turns
       WHERE conversation_id = ? AND status = 'running' AND queued = 0 AND trigger != 'routine'`,
    )
    .all(conversationId);
  const ended: string[] = [];
  for (const row of rows) {
    if (keepPostId !== null && textOrNull(row, "team_post_id") === keepPostId) continue;
    const id = text(row, "id");
    if (endTurnRow(host.db, id, { state: "interrupted", reason: "message" }, nowIso(host)) !== null) ended.push(id);
  }
  return ended;
}

function requireReplyTarget(db: DatabaseSync, conversationId: string, messageId: string): void {
  const row = db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(messageId);
  if (row === undefined || text(row, "conversation_id") !== conversationId) {
    throw new MethodError("not_found", `no message ${messageId} in this conversation`);
  }
}

export function startTurn(
  host: LoopHost,
  input: {
    readonly conversationId: string;
    readonly trigger: "worker" | "bot" | "routine" | "retry" | "connect" | "wake";
    readonly routineId?: string;
    readonly prompt?: string;
    readonly interrupt?: boolean;
    readonly team?: TeamTag;
    readonly teamPostId?: string;
    readonly planStep?: string;
    readonly attachments?: readonly Attachment[];
    readonly inputNote?: string;
  },
): { readonly turn: string } {
  if ((input.trigger === "connect" || input.trigger === "wake") && (input.prompt === undefined || input.prompt.length === 0)) {
    throw new MethodError("invalid_params", `a ${input.trigger} turn needs a prompt`);
  }
  if (input.trigger === "routine") {
    if (input.prompt === undefined || input.prompt.length === 0) {
      throw new MethodError("invalid_params", "a routine turn needs a prompt");
    }
    if (input.routineId === undefined || !parse(id, input.routineId).ok) {
      throw new MethodError("invalid_params", "a routine turn needs a routine id");
    }
  }
  const turnId = randomUUID();
  const started = withTransaction(host.db, () => {
    const conversation = requireConversation(host.db, input.conversationId);
    if (input.trigger === "routine" && conversation.kind !== "main") {
      throw new MethodError("invalid_params", "a routine runs in the bot's main conversation");
    }
    const interrupted = input.interrupt === true ? interruptActive(host, input.conversationId) : [];
    if (
      input.trigger === "worker" &&
      input.prompt !== undefined &&
      input.prompt.length > 0 &&
      (input.attachments === undefined || input.attachments.length === 0)
    ) {
      const queuedId = queueWorkerEvent(host, turnId, input.conversationId, input.prompt);
      if (queuedId !== null) return { turnId: queuedId, launchNow: false, interrupted };
    }
    const queued = input.trigger !== "routine" && hasActiveWorkTurn(host.db, input.conversationId);
    insertTurn(
      host,
      turnId,
      input.conversationId,
      input.trigger,
      queued,
      input.routineId ?? null,
      input.prompt ?? null,
      input.team === undefined ? null : JSON.stringify(input.team),
      input.teamPostId ?? null,
      input.planStep ?? null,
    );
    if (input.attachments !== undefined && input.attachments.length > 0) {
      const messageId = randomUUID();
      insertMessage(host.db, {
        id: messageId,
        conversationId: input.conversationId,
        kind: "user",
        authorBotId: null,
        turnId,
        text: input.inputNote ?? "",
        data: {
          attachments: bindAttachments(host.db, input.conversationId, input.attachments),
          planInput: true,
        },
        createdAt: nowIso(host),
        unread: false,
      });
      appendEvent(host.db, { type: "message", ref: messageId, createdAt: nowIso(host) });
    }
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: nowIso(host) });
    return { turnId, launchNow: !queued, interrupted };
  });
  notifyInterrupted(host, started.interrupted);
  for (const id of started.interrupted) controllerFor(host.db, id)?.abort();
  host.hub.flush();
  if (started.launchNow) launch(host, started.turnId);
  return { turn: started.turnId };
}

function queueWorkerEvent(host: LoopHost, turnId: string, conversationId: string, prompt: string): string | null {
  const active = activeWorkTurnId(host.db, conversationId);
  if (active === null) return null;
  const existing = host.db
    .prepare(
      `SELECT id, prompt FROM turns
       WHERE conversation_id = ? AND status = 'running' AND queued = 1 AND trigger = 'worker'
       ORDER BY ${QUEUE_ORDER} LIMIT 1`,
    )
    .get(conversationId);
  if (existing === undefined) {
    if (wakeSupersededByTurn(host.db, active, prompt)) return active;
    insertTurn(host, turnId, conversationId, "worker", true, null, prompt);
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: nowIso(host) });
    return turnId;
  }
  const id = text(existing, "id");
  if (wakeSupersededByTurn(host.db, active, prompt)) return id;
  const current = textOrNull(existing, "prompt") ?? "";
  const lines = current.length === 0 ? [] : current.split("\n");
  if (lines.includes(prompt) || lines.some((line) => wakeEventSupersededBy(prompt, line))) return id;
  const kept = lines.filter((line) => !wakeEventSupersedes(prompt, line));
  const next = [...kept, prompt].join("\n");
  if (next !== current) {
    host.db
      .prepare("UPDATE turns SET prompt = ? WHERE id = ? AND status = 'running' AND queued = 1")
      .run(next, id);
    appendEvent(host.db, { type: "turn", ref: id, createdAt: nowIso(host) });
  }
  return id;
}

interface AckRow {
  readonly kind: string;
  readonly text: string;
  readonly data: string;
  readonly parsed: unknown;
}

function wakeSupersededByTurn(db: DatabaseSync, turnId: string, line: string): boolean {
  return wakeSupersededByRows(ackRows(db, turnId), line);
}

function wakeSupersededByRows(rows: readonly AckRow[], line: string): boolean {
  const event = parseWakeEvent(line);
  if (event === null) return false;
  for (const row of rows) {
    if (event.prNumber !== null) {
      if (row.kind === "step" && workerStartStep(row.parsed)) continue;
      if (mentionsPr(`${row.text}\n${row.data}`, event.prNumber)) return true;
      continue;
    }
    if (row.kind === "step") {
      const data = recordField(row.parsed);
      if (data !== null && acknowledgesWorkerEnd(data, event.workerId)) return true;
    } else if ((row.kind === "assistant" || row.kind === "progress") && statesWorkerEnd(row.text, event)) {
      return true;
    }
  }
  return false;
}

function ackRows(db: DatabaseSync, turnId: string): AckRow[] {
  const rows = db
    .prepare(
      `SELECT kind, text, data FROM messages
       WHERE turn_id = ? AND replaced_by IS NULL AND kind IN ('step', 'assistant', 'progress', 'file')`,
    )
    .all(turnId);
  return rows.map((row) => {
    const raw = textOrNull(row, "data");
    return {
      kind: text(row, "kind"),
      text: textOrNull(row, "text") ?? "",
      data: raw ?? "",
      parsed: parseJson(raw),
    };
  });
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function workerStartStep(parsed: unknown): boolean {
  const data = recordField(parsed);
  return data !== null && data["tool"] === "worker" && data["summary"] === "Started Worker";
}

function pendingWorkerWakeCue(host: LoopHost, active: ActiveTurn): string {
  const row = host.db
    .prepare(
      `SELECT prompt FROM turns
       WHERE conversation_id = ? AND status = 'running' AND queued = 1 AND trigger = 'worker'
       ORDER BY ${QUEUE_ORDER} LIMIT 1`,
    )
    .get(active.conversationId);
  const prompt = row === undefined ? null : textOrNull(row, "prompt");
  if (prompt === null || prompt.length === 0) return "";
  const remaining = prompt.split("\n").filter((line) => line.length > 0);
  if (remaining.length === 0) return "";
  const rows = ackRows(host.db, active.id);
  const lines = remaining.filter((line) => !wakeSupersededByRows(rows, line));
  return lines.length === 0 ? "" : workerWakeCue(lines);
}

export function stopConversation(host: LoopHost, params: Params<"conversation.stop">): Record<string, never> {
  requireConversation(host.db, params.conversation);
  if (alreadyStopped(host.db, params.key)) return {};
  const rows = host.db
    .prepare("SELECT id, queued FROM turns WHERE conversation_id = ? AND status = 'running'")
    .all(params.conversation);
  const waiting = listQueue(host.db, params.conversation).length;
  const active: string[] = [];
  for (const row of rows) {
    const id = text(row, "id");
    if (int(row, "queued") === 1) endTurn(host, id, { state: "stopped" }, false);
    else active.push(id);
  }
  if (waiting > 0) appendEvent(host.db, { type: "queue", ref: params.conversation, createdAt: nowIso(host) });
  for (const id of active) {
    const controller = controllerFor(host.db, id);
    if (controller === undefined) endTurn(host, id, { state: "stopped" }, false);
    else controller.abort();
  }
  host.hub.flush();
  return {};
}

export function retryConversation(host: LoopHost, params: Params<"conversation.retry">): Result<"conversation.retry"> {
  const remembered = retryKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) return { turn: remembered };
  const created = withTransaction(host.db, () => {
    requireConversation(host.db, params.conversation);
    const row = host.db
      .prepare(
        `SELECT id, trigger, status, prompt, routine_id, team, team_post_id, plan_step, input_message_id FROM turns
         WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1`,
      )
      .get(params.conversation);
    if (row === undefined || text(row, "id") !== params.turn) {
      throw new MethodError("conflict", "retry is offered on the newest turn only");
    }
    const status = text(row, "status");
    if (status !== "error" && status !== "interrupted") {
      throw new MethodError("conflict", "retry is offered on an error or interrupted turn");
    }
    const turnId = randomUUID();
    const queued = hasActiveWorkTurn(host.db, params.conversation);
    insertTurn(
      host,
      turnId,
      params.conversation,
      "retry",
      queued,
      textOrNull(row, "routine_id"),
      text(row, "trigger") === "resume" ? null : textOrNull(row, "prompt"),
      textOrNull(row, "team"),
      textOrNull(row, "team_post_id"),
      textOrNull(row, "plan_step"),
      textOrNull(row, "input_message_id"),
    );
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: nowIso(host) });
    return { turnId, launch: !queued };
  });
  rememberRetry(host.db, params.key, created.turnId);
  host.hub.flush();
  if (created.launch) launch(host, created.turnId);
  return { turn: created.turnId };
}

export function editConversation(host: LoopHost, params: Params<"conversation.edit">): Result<"conversation.edit"> {
  const remembered = editKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) return { turn: remembered };
  const created = withTransaction(host.db, () => {
    requireConversation(host.db, params.conversation);
    const now = nowIso(host);
    const waiting = listQueue(host.db, params.conversation).length;
    const edited = editableMessage(host.db, params.conversation, params.message);
    const hasAttachments =
      params.attachments !== undefined
        ? params.attachments.length > 0
        : Array.isArray(edited.data["attachments"]) && edited.data["attachments"].length > 0;
    const comments =
      params.comments === undefined
        ? undefined
        : resolveComments(host.db, params.conversation, params.comments, { text: params.text, hasAttachments });
    if (params.attachments !== undefined) bindAttachments(host.db, params.conversation, params.attachments);
    const active = host.db
      .prepare(
        `SELECT id FROM turns
         WHERE conversation_id = ? AND status = 'running' AND queued = 0 AND trigger != 'routine'`,
      )
      .all(params.conversation)
      .map((row) => text(row, "id"));
    for (const id of active) endTurnRow(host.db, id, { state: "stopped" }, now);
    editMessage(host.db, {
      conversationId: params.conversation,
      messageId: params.message,
      text: params.text,
      ...(params.attachments === undefined ? {} : { attachments: params.attachments }),
      ...(comments === undefined ? {} : { comments }),
      now,
    });
    const superseded = host.db
      .prepare(
        `SELECT DISTINCT turns.id FROM turns
         JOIN messages ON messages.turn_id = turns.id AND messages.kind = 'user'
         WHERE turns.conversation_id = ? AND turns.status = 'running' AND turns.queued = 1
           AND (messages.id = ? OR messages.seq > ?)`,
      )
      .all(params.conversation, params.message, edited.seq)
      .map((row) => text(row, "id"));
    for (const id of superseded) {
      host.db.prepare("UPDATE turns SET status = 'stopped', queued = 0, ended_at = ? WHERE id = ?").run(now, id);
      appendEvent(host.db, { type: "turn", ref: id, createdAt: now });
    }
    if (waiting > 0) appendEvent(host.db, { type: "queue", ref: params.conversation, createdAt: now });
    const turnId = randomUUID();
    const queued = hasActiveWorkTurn(host.db, params.conversation);
    const post = host.db.prepare("SELECT json_extract(data, '$.team.post') AS post FROM messages WHERE id = ?").get(params.message);
    insertTurn(
      host,
      turnId,
      params.conversation,
      "user",
      queued,
      null,
      null,
      null,
      post === undefined ? null : textOrNull(post, "post"),
      null,
      params.message,
    );
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: now });
    return { turnId, launch: !queued, active };
  });
  rememberKey(editKeys, host.db, params.key, created.turnId);
  for (const id of created.active) controllerFor(host.db, id)?.abort();
  host.hub.flush();
  if (created.launch) launch(host, created.turnId);
  return { turn: created.turnId };
}

export function sendQueuedNow(
  host: LoopHost,
  params: Params<"conversation.queue.sendNow">,
): Result<"conversation.queue.sendNow"> {
  return applyOnce(host.db, `sendNow:${params.key}`, () => {
    const interrupted = withTransaction(host.db, () => {
      requireQueued(host.db, params.conversation, params.turn);
      const ended = interruptActive(host, params.conversation);
      host.db.prepare("UPDATE turns SET queued = 0, started_at = ? WHERE id = ?").run(nowIso(host), params.turn);
      placeQueuedMessage(host.db, params.turn, nowIso(host));
      appendEvent(host.db, { type: "turn", ref: params.turn, createdAt: nowIso(host) });
      appendEvent(host.db, { type: "queue", ref: params.conversation, createdAt: nowIso(host) });
      noteQueueMoved(host.db, params.conversation, nowIso(host));
      return ended;
    });
    notifyInterrupted(host, interrupted);
    for (const id of interrupted) controllerFor(host.db, id)?.abort();
    host.hub.flush();
    launch(host, params.turn);
    return { turn: params.turn };
  });
}

export function interruptRunningTurns(db: DatabaseSync, now: string): number {
  return withTransaction(db, () => {
    denyAllPending(db, now);
    cancelPendingElicitations(db, now);
    const rows = db
      .prepare("SELECT id FROM turns WHERE status = 'running' AND queued = 0 AND trigger != 'worker-stream'")
      .all();
    for (const row of rows) endTurnRow(db, text(row, "id"), { state: "interrupted", reason: "restart" }, now);
    return rows.length;
  });
}

const RESUME_WINDOW_MS = 30 * 60 * 1000;
const RESUME_STEP_LIMIT = 40;
const RESUME_RESULT_CHARS = 300;

export function resumeAfterRestart(host: LoopHost, enabled: boolean): readonly string[] {
  const now = nowIso(host);
  const planned = withTransaction(host.db, () => {
    const resumed: string[] = [];
    const conversations = host.db
      .prepare(
        `SELECT conversation_id FROM turns WHERE status = 'interrupted' AND interrupt_reason = 'restart'
         UNION
         SELECT conversation_id FROM turns WHERE status = 'running' AND queued = 1`,
      )
      .all()
      .map((row) => text(row, "conversation_id"));
    for (const conversationId of conversations) {
      const source = enabled ? restartCutOff(host, conversationId) : null;
      if (source === null) continue;
      const turnId = randomUUID();
      const sourceTurn = host.db.prepare("SELECT team_post_id, plan_step, input_message_id FROM turns WHERE id = ?").get(source);
      insertTurn(
        host,
        turnId,
        conversationId,
        "resume",
        true,
        null,
        resumePrompt(host.db, source, now),
        null,
        sourceTurn === undefined ? null : textOrNull(sourceTurn, "team_post_id"),
        sourceTurn === undefined ? null : textOrNull(sourceTurn, "plan_step"),
        sourceTurn === undefined ? null : textOrNull(sourceTurn, "input_message_id"),
      );
      insertMessage(host.db, {
        id: randomUUID(),
        conversationId,
        kind: "event",
        authorBotId: null,
        turnId,
        text: "Resumed after a server restart.",
        data: { type: "turn-resumed" },
        createdAt: now,
        unread: false,
      });
      appendEvent(host.db, { type: "turn", ref: turnId, createdAt: now });
      resumed.push(turnId);
    }
    return { resumed, conversations };
  });
  host.hub.flush();
  for (const conversationId of planned.conversations) claimNext(host, conversationId);
  resumeSpokenTranscripts(host);
  return planned.resumed;
}

function restartCutOff(host: LoopHost, conversationId: string): string | null {
  const row = host.db
    .prepare(
      `SELECT id, trigger, status, interrupt_reason, started_at FROM turns
       WHERE conversation_id = ? AND trigger != 'routine' AND NOT (status = 'running' AND queued = 1)
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(conversationId);
  if (row === undefined) return null;
  if (text(row, "status") !== "interrupted" || textOrNull(row, "interrupt_reason") !== "restart") return null;
  if (text(row, "trigger") === "resume") return null;
  const turnId = text(row, "id");
  const step = host.db
    .prepare("SELECT MAX(created_at) AS at FROM messages WHERE turn_id = ? AND kind = 'step'")
    .get(turnId);
  const stepAt = step === undefined ? null : textOrNull(step, "at");
  const lastActive = stepAt === null ? text(row, "started_at") : stepAt;
  if (host.now().getTime() - Date.parse(lastActive) > RESUME_WINDOW_MS) return null;
  return canRun(host.db, conversationId) ? turnId : null;
}

function canRun(db: DatabaseSync, conversationId: string): boolean {
  const bot = db
    .prepare(
      `SELECT 1 FROM conversations JOIN bots ON bots.id = conversations.bot_id
       WHERE conversations.id = ? AND bots.archived_at IS NULL`,
    )
    .get(conversationId);
  if (bot === undefined) return false;
  const account = db.prepare("SELECT 1 FROM accounts WHERE id = ?");
  return chainFor(db, conversationId).some((entry) => account.get(entry.account) !== undefined);
}

function resumePrompt(db: DatabaseSync, turnId: string, at: string): string {
  const steps = db
    .prepare("SELECT data FROM messages WHERE turn_id = ? AND kind = 'step' ORDER BY seq")
    .all(turnId)
    .map(readStep)
    .filter((step): step is StepData => step !== null);
  const shown = steps.slice(-RESUME_STEP_LIMIT).map((step) => {
    const summary = oneLine(step.summary);
    const result = oneLine(step.result ?? "");
    const clipped = result.length > RESUME_RESULT_CHARS ? `${result.slice(0, RESUME_RESULT_CHARS)}...` : result;
    return `- ${step.tool}${summary.length > 0 ? ` (${summary})` : ""}: ${step.status}${clipped.length > 0 ? `. ${clipped}` : ""}`;
  });
  const skipped = steps.length - shown.length;
  const done =
    steps.length === 0
      ? "It had not run any tools yet."
      : [
          "These are the tool steps it had already taken, oldest first:",
          ...(skipped > 0 ? [`- (${String(skipped)} earlier steps not shown)`] : []),
          ...shown,
        ].join("\n");
  return [
    `A server restart at ${at} cut off your previous turn in this conversation.`,
    done,
    "Check the current state before you act, then continue the work from where it stopped.",
    "Do not repeat actions that already took effect, such as merges, pushes, sent messages, deletions, or worker starts.",
  ].join("\n\n");
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const PROMPT_TURN_TRIGGERS = new Set(["connect", "worker", "bot", "wake", "resume"]);

function recordTurnPrompt(host: LoopHost, active: ActiveTurn): void {
  if (active.prompt === null || active.prompt.length === 0 || !PROMPT_TURN_TRIGGERS.has(active.trigger)) return;
  const existing = host.db
    .prepare("SELECT 1 FROM messages WHERE turn_id = ? AND json_extract(data, '$.turnPrompt') = 1 LIMIT 1")
    .get(active.id);
  if (existing !== undefined) return;
  insertMessage(host.db, {
    id: randomUUID(),
    conversationId: active.conversationId,
    kind: "event",
    authorBotId: null,
    turnId: active.id,
    text: active.prompt,
    data: { type: "turn-prompt", turnPrompt: true },
    createdAt: nowIso(host),
    unread: false,
  });
}

function launch(host: LoopHost, turnId: string): void {
  const existing = controllerMap(host.db).get(turnId);
  if (existing !== undefined) return;
  const controller = new AbortController();
  controllerMap(host.db).set(turnId, controller);
  setImmediate(() => {
    void runTurn(host, turnId, controller.signal).catch(() => {
    });
  });
}

async function runTurn(host: LoopHost, turnId: string, signal: AbortSignal): Promise<void> {
  benchMark("turn");
  host.quiet?.stream(true);
  try {
    if (isAborted(signal)) throw new Cancelled();
    const active = loadActive(host, turnId);
    if (active === null) return;
    recordTurnPrompt(host, active);
    const prepared = preparedTurns.get(host.db)?.get(turnId);
    if (prepared !== undefined) {
      if (prepared.recall !== null) writeRecall(host.db, prepared.recall);
      if (prepared.readIds.length > 0) {
        noteTurnRead(host.db, active.conversationId, prepared.readIds);
        noteReadIds(host.db, active.id, prepared.readIds);
      }
    }
    beginTurnToken({ turnId: active.id, botId: active.botId, conversationId: active.conversationId });
    const noted = reactionLines(host, active);
    const lines = attachReactionLines(host.db, active.id, noted) ? [] : noted;
    if (active.trigger === "routine" && (active.prompt === null || active.prompt.length === 0)) {
      endTurn(host, turnId, { state: "error", message: "this routine has no prompt", entry: null, label: null });
      return;
    }
    const entries = withTakeover(host.db, chainFor(host.db, active.conversationId));
    if (entries.length === 0) {
      endTurn(host, turnId, { state: "error", message: "this bot has no model", entry: null, label: null });
      return;
    }
    const steps: TurnSteps = { n: 0, renewed: new Set(), mentionChecked: false, pendingMentionCheck: null };
    const outcome = await walkChain(entries, {
      signal,
      wait: (ms, waitSignal) => (host.wait ?? delay)(ms, waitSignal),
      call: (entry) => pursue(host, active, entry, signal, steps, lines),
      onStatus: (status) => {
        setStatus(host, turnId, status);
      },
      onAttempt: (attempt) => {
        pushAttempt(host, turnId, attempt);
      },
      onDiscard: () => {
        discardPartial(host, turnId);
        resetSendLatencyCandidate(host.db, turnId);
      },
      compact: async (entry) => {
        const request = compactionRequest(host, active, entry.account, entry.model, signal, "too-long");
        if (host.compact !== undefined) return host.compact(request);
        return (await compactTurn(request)).folded;
      },
      noteSkip: (entry, failure) => {
        persistSkip(host.db, entry, failure, host.now());
      },
      skipped: (entry) => entrySkipReason(host.db, entry, host.now()),
      label: (entry) => accountLabel(host.db, entry.account),
    });
    if (outcome.kind === "answered") replyToSender(host, turnId);
    if (outcome.kind === "answered" || outcome.kind === "ended") {
      turnSettled?.(host, turnId);
      return;
    }
    const row = host.db.prepare("SELECT attempts FROM turns WHERE id = ?").get(turnId);
    const attempts = row === undefined ? [] : attemptsFrom(row);
    endTurn(host, turnId, { state: "error", message: errorRowText(attempts), entry: null, label: null });
  } catch (error) {
    if (error instanceof TurnEnded) return;
    if (error instanceof Cancelled) {
      endQuiet(host, turnId, { state: "stopped" });
      return;
    }
    endQuiet(host, turnId, { state: "error", message: plainFailure(error).message, entry: null, label: null });
  } finally {
    dropSendLatencyTurn(host.db, turnId);
    host.quiet?.stream(false);
    endTurnToken(turnId);
    controllerMap(host.db).delete(turnId);
    carriedTargets.get(host.db)?.delete(turnId);
    preparedTurns.get(host.db)?.delete(turnId);
    clearTurnBotContacts(host.db, turnId);
  }
}

async function pursue(
  host: LoopHost,
  active: ActiveTurn,
  entry: ConcreteChainEntry,
  turnSignal: AbortSignal,
  steps: TurnSteps,
  lines: readonly string[],
): Promise<CallResult> {
  const result = await pursueOnce(host, active, entry, turnSignal, steps, lines);
  if (result.kind !== "failed" || result.failure.failure !== "auth" || result.rejected === undefined) return result;
  if (steps.renewed.has(entry.account)) return result;
  steps.renewed.add(entry.account);
  const renewed = await renewRejectedChatGpt(host.db, host.secrets, entry.account, result.rejected, { fetch: host.fetch, now: host.now() });
  if (!renewed) return result;
  return { kind: "failed", failure: { ...result.failure, action: "retry", retryAfterSeconds: 0 } };
}

type PendingMentionCheck = {
  readonly draft: string;
  readonly cue: string;
};

type TurnSteps = {
  n: number;
  readonly renewed: Set<string>;
  mentionChecked: boolean;
  pendingMentionCheck: PendingMentionCheck | null;
  workerCue?: { readonly text: string; readonly callId: string; readonly index: number };
};

type PursueResult =
  | Exclude<CallResult, { readonly kind: "failed" }>
  | { readonly kind: "failed"; readonly failure: FailureClass; readonly rejected?: string };

async function pursueOnce(
  host: LoopHost,
  active: ActiveTurn,
  entry: ConcreteChainEntry,
  turnSignal: AbortSignal,
  steps: TurnSteps,
  lines: readonly string[],
): Promise<PursueResult> {
  if (steps.n >= STEP_LIMIT) {
    return {
      kind: "failed",
      failure: {
        failure: "invalid_request",
        action: "stop",
        retryAfterSeconds: null,
        message: "the step limit was reached",
      },
    };
  }
  const last = steps.n === STEP_LIMIT - 1;
  steps.n += 1;
  const bound: ActiveTurn = { ...active, entry, accountLabel: accountLabel(host.db, entry.account) };
  const attempt = new AbortController();
  const onAbort = (): void => {
    attempt.abort(turnSignal.reason);
  };
  turnSignal.addEventListener("abort", onAbort);
  let provider: Provider | undefined;
  let planToken: string | undefined;
  try {
    if (isAborted(turnSignal)) return { kind: "cancelled" };
    const loaded = await (host.loadProvider ?? defaultLoader(host))(host.db, host.secrets, entry.account);
    provider = loaded.provider;
    planToken = isHttpAccount(loaded.account) && loaded.account.plan === true ? loaded.account.apiKey : undefined;
    if (isAborted(turnSignal)) return { kind: "cancelled" };
    if (!stillRunning(host.db, active.id)) return { kind: "ended" };
    const read = await collect(
      host,
      bound,
      loaded.provider,
      loaded.account,
      turnSignal,
      attempt,
      last,
      lines,
      steps,
    );
    if (read.kind === "idle") return { kind: "failed", failure: idleOrLimit(host.db, entry.account, read.failure, host.now()) };
    const collected = read.collected;
    if (isAborted(turnSignal)) return { kind: "cancelled" };
    if (!stillRunning(host.db, active.id)) return { kind: "ended" };
    if (collected.done === null) {
      return { kind: "failed", failure: loaded.provider.classify(new Error("the stream ended before done")) };
    }
    if (isFailureStop(collected.done.stop)) {
      const failure = loaded.provider.classify(collected.done);
      if (failure.failure === "cancelled") return { kind: "cancelled" };
      return planFailure(failure, planToken);
    }
    if (hasRawToolCallMarkup(collected.text)) {
      return {
        kind: "failed",
        failure: {
          failure: "invalid_request",
          action: "stop",
          retryAfterSeconds: null,
          message: RAW_TOOL_CALL_ERROR,
          skip: "none",
        },
      };
    }
    steps.pendingMentionCheck = null;
    if (!last && collected.calls.length > 0) {
      resetSendLatencyCandidate(host.db, bound.id);
      await runTools(host, bound, collected, turnSignal, loaded.account.wire, (request) =>
        reviewCompletion(host, loaded, bound, request, turnSignal),
      );
      return { kind: "continue" };
    }
    if (!last && !steps.mentionChecked) {
      const check = teamMentionGuard(host.db, bound, collected.text);
      if (check !== null) {
        steps.mentionChecked = true;
        steps.pendingMentionCheck = { draft: check.draft, cue: check.cue };
        if (!check.alreadyPosted) discardPartial(host, bound.id);
        resetSendLatencyCandidate(host.db, bound.id);
        return { kind: "continue" };
      }
    }
    finishAnswer(host, bound, collected, loaded.account.wire);
    return { kind: "answered" };
  } catch (error) {
    if (error instanceof TurnEnded) return { kind: "ended" };
    if (error instanceof Cancelled || isAborted(turnSignal)) return { kind: "cancelled" };
    if (error instanceof MethodError) {
      return {
        kind: "failed",
        failure: { failure: "auth", action: "skip", retryAfterSeconds: null, message: clipText(error.message) },
      };
    }
    const failure = provider === undefined ? plainFailure(error) : provider.classify(error);
    if (failure.failure === "cancelled") return { kind: "cancelled" };
    return planFailure(failure, planToken);
  } finally {
    turnSignal.removeEventListener("abort", onAbort);
  }
}

function planFailure(failure: FailureClass, planToken: string | undefined): PursueResult {
  if (planToken === undefined || failure.failure !== "auth") return { kind: "failed", failure };
  return { kind: "failed", failure, rejected: planToken };
}

function defaultLoader(host: LoopHost): ProviderSource {
  return (db, secrets, accountId) => providerAccountFor(db, secrets, accountId, { fetch: host.fetch, now: host.now(), turn: true });
}

function claimPrepared(db: DatabaseSync, turnId: string): PreparedTurn | null {
  const map = preparedTurns.get(db);
  if (map === undefined) return null;
  const prepared = map.get(turnId) ?? null;
  map.delete(turnId);
  return prepared;
}

export async function prepareTurn(host: LoopHost, turnId: string, target: BackgroundTarget): Promise<PreparedTurn | null> {
  const active = loadActive(host, turnId);
  if (active === null || active.trigger !== "user") return null;
  if (isQuickConversation(host.db, active.conversationId)) return null;
  const entries = withTakeover(host.db, chainFor(host.db, active.conversationId));
  const entry = entries[0];
  if (entry === undefined) return null;
  const bound: ActiveTurn = { ...active, entry, accountLabel: null, backgroundTarget: target };
  const sources =
    host.dataDir === undefined
      ? null
      : sessionSources(host.db, host.dataDir, bound.botId, bound.conversationId, personNameSetting(host.db));
  const baseSystem = systemFrom(host, sources, undefined, pstackForTurn(host, active, false));
  const recall = prefetchEligible(host.db, active, false) ? computeRecall(host.db, host.dataDir, bound, host.now().toISOString()) : null;
  const reactions = pendingReactions(host, bound);
  const plan = checkNearWindow(
    compactionRequest(host, bound, entry.account, entry.model, PREVIEW_SIGNAL, "near-window", baseSystem),
  );
  if (plan.quick || plan.folds) return null;
  const composed = await composeRequest(
    host,
    bound,
    entry.model,
    false,
    false,
    reactions.lines,
    applyPending(plan.rows, recall, reactions.write),
    plan.compaction.text,
    baseSystem,
  );
  return {
    entry,
    request: composed.request,
    readIds: composed.readIds,
    recall,
    throughSeq: plan.compaction.throughSeq,
  };
}

interface PendingReactions {
  readonly lines: readonly string[];
  readonly write: { readonly messageId: string; readonly text: string } | null;
}

function pendingReactions(host: LoopHost, active: ActiveTurn): PendingReactions {
  const noted = reactionLines(host, active);
  if (noted.length === 0) return { lines: [], write: null };
  const row = host.db
    .prepare("SELECT id, json_type(data, '$.reactions') AS noted FROM messages WHERE turn_id = ? AND kind = 'user' ORDER BY seq DESC LIMIT 1")
    .get(active.id);
  if (row === undefined || row["noted"] !== null) return { lines: [], write: null };
  return { lines: noted, write: { messageId: text(row, "id"), text: noted.join("\n") } };
}

function applyPending(
  rows: readonly StoredMessage[],
  recall: RecallWrite | null,
  reactions: { readonly messageId: string; readonly text: string } | null,
): readonly StoredMessage[] {
  const recalled = recall !== null && recall.note.length > 0 ? recall : null;
  if (recalled === null && reactions === null) return rows;
  return rows.map((row) => {
    if (row.message.kind !== "user") return row;
    let next = row;
    if (recalled !== null && row.message.id === recalled.messageId) next = { ...next, recall: recalled.note };
    if (reactions !== null && row.message.id === reactions.messageId) next = { ...next, reactions: reactions.text };
    return next;
  });
}

function positionWorkerCue(steps: TurnSteps, history: readonly ModelContent[], cue: ModelContent | undefined): ModelRequest["workerCue"] {
  const last = history.at(-1);
  if (cue?.role !== "user" || last?.role !== "tool") {
    delete steps.workerCue;
    return undefined;
  }
  const held = steps.workerCue;
  if (held?.text === cue.text) {
    const after = history[held.index];
    if (
      after?.role === "tool" && after.callId === held.callId && history[held.index + 1]?.role === "assistant" &&
      history.slice(held.index + 1).every((m) => m.role === "tool" || (m.role === "assistant" && (m.toolCalls?.length ?? 0) > 0))
    ) {
      return { after, cue };
    }
  }
  steps.workerCue = { text: cue.text, callId: last.callId, index: history.length - 1 };
  return undefined;
}

async function composeRequest(
  host: LoopHost,
  active: ActiveTurn,
  model: string,
  quick: boolean,
  last: boolean,
  lines: readonly string[],
  rows: readonly StoredMessage[],
  summary: string,
  baseSystem: string | undefined,
  steps?: TurnSteps,
): Promise<{ readonly request: ModelRequest; readonly readIds: readonly string[] }> {
  const mentionCheck = steps?.pendingMentionCheck ?? null;
  const tools = toolsFor(host, last, quick);
  const system = withSummary(baseSystem ?? "", summary);
  const replayPrompt =
    active.trigger === "routine" || (active.trigger === "retry" && active.prompt !== null && active.prompt.length > 0);
  const work = host.dataDir === undefined ? "" : soulNoteText(host.dataDir, active.botId);
  const delivery = active.trigger === "bot" ? botDeliveryNote(host.db, active.id) : "";
  const role = teamRoleNote(host.db, active.id);
  const reminder = [
    host.dataDir === undefined ? "" : teamMemoryNote(host.db, host.dataDir, active.conversationId),
    memoryDeltaNote(host.db, active.conversationId),
    quick ? quickTurnNote(host.db, host.dataDir, active.conversationId) : "",
    replayPrompt ? ROUTINE_DELIVERY_NOTE : "",
    delivery,
    active.trigger === "worker" ? WORKER_TURN_NOTE : "",
    role,
    reactionSection(lines).text,
    last ? STEP_LIMIT_NOTE : "",
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
  const note = [work, reminder].filter((part) => part.length > 0).join("\n\n");
  const contextRows = replayPrompt ? rows.filter((row) => row.message.turn === active.id) : rows;
  const readIds = replayPrompt
    ? []
    : rows.filter((row) => row.message.kind === "user").map((row) => row.message.id);
  const effort = effortFor(host.db, active.conversationId);
  const media = await mediaByMessage({ rows: contextRows, model, dataDir: host.dataDir });
  const answerPosts = new Map<ModelContent, string>();
  const contents = contextFor(rows, active, active.prompt, media, answerPosts);
  const extra = contextExtra?.(host.db, active.id) ?? "";
  const wake = pendingWorkerWakeCue(host, active);
  const cue = [extra, wake].filter((text) => text.length > 0).join("\n\n");
  const basePrompted = cue.length === 0 ? contents : [...contents, { role: "user" as const, text: cue }];
  const prompted =
    mentionCheck === null
      ? basePrompted
      : mentionCheck.draft.trim().length > 0
        ? [...basePrompted, { role: "assistant" as const, text: mentionCheck.draft }, { role: "user" as const, text: mentionCheck.cue }]
        : [...basePrompted, { role: "user" as const, text: mentionCheck.cue }];
  const position = !replayPrompt && !quick && !last
    ? sessionNotePosition(host.db, active.conversationId, "work", work, contents)
    : undefined;
  const plain = !quick && !last && prompted === contents;
  const botReply = plain && delivery.length > 0 && reminder === delivery;
  const botNotePosition = sessionNotePosition(host.db, active.conversationId, "botReply", botReply ? note : "", contents);
  const answer = !quick && !last && mentionCheck === null && extra.length === 0 &&
    role === TEAM_ANSWER_NOTE && reminder === role && (work.length === 0 || position !== undefined);
  const teamAnswers = teamAnswerLabels(answerPosts, active.id, answer);
  const pending = wake.length > 0 && teamAnswers?.replace !== undefined ? prompted.at(-1) : undefined;
  const workerCue = steps === undefined ? undefined : positionWorkerCue(steps, contents, pending);
  const request: ModelRequest = {
    model,
    ...(workerCue === undefined ? {} : { workerCue }),
    ...(position === undefined ? {} : { workNote: { position, text: work } }),
    ...(botNotePosition === undefined ? {} : { botNotePosition }),
    ...(teamAnswers === undefined ? {} : { teamAnswers }),
    messages: prompted,
    historyLength: contents.length,
    cacheKey: promptCacheKey(active.conversationId, active.botId),
    cacheTtl: turnCacheTtl(active.trigger, active.conversationKind, active.wakeOrigin),
    ...(system.length === 0 ? {} : { system }),
    ...(note.length === 0 ? {} : { note }),
    ...(tools === undefined ? {} : { tools }),
    ...(effort === null ? {} : { effort }),
  };
  return { request, readIds };
}

async function collect(
  host: LoopHost,
  active: ActiveTurn,
  provider: Provider,
  account: ProviderAccount,
  turnSignal: AbortSignal,
  attempt: AbortController,
  last: boolean,
  lines: readonly string[],
  steps: TurnSteps,
): Promise<CollectResult> {
  const collected: Collected = { text: "", messageId: null, calls: [], done: null };
  const quick = isQuickConversation(host.db, active.conversationId);
  const chain = active.entry;
  const prepared = claimPrepared(host.db, active.id);
  let request: ModelRequest;
  if (
    steps.pendingMentionCheck === null &&
    prepared !== null &&
    !quick &&
    !last &&
    chain !== null &&
    prepared.entry.account === chain.account &&
    prepared.entry.model === chain.model &&
    readCompaction(host.db, active.conversationId).throughSeq === prepared.throughSeq
  ) {
    request = { ...prepared.request, signal: attempt.signal };
  } else {
    if (prefetchEligible(host.db, active, quick)) attachRecall(host.db, host.dataDir, active, host.now().toISOString());
    const baseSystem = systemFor(host, active, quick ? active.conversationId : undefined);
    benchMark("compact.start");
    let compacted: CompactResult = { folded: false, rows: null };
    if (chain !== null) {
      compacted = await compactTurn(
        compactionRequest(host, active, chain.account, chain.model, turnSignal, "near-window", baseSystem),
      );
    }
    benchMark("compact.end");
    const compaction = readCompaction(host.db, active.conversationId);
    benchMark("history.start");
    const rows =
      !compacted.folded && compacted.rows !== null
        ? compacted.rows
        : listStoredMessages(host.db, active.conversationId, compaction.throughSeq);
    benchMark("history.end");
    const composed = await composeRequest(
      host,
      active,
      chain?.model ?? "",
      quick,
      last,
      lines,
      rows,
      [compaction.text, compacted.notice].filter(Boolean).join("\n\n"),
      baseSystem,
      steps,
    );
    if (composed.readIds.length > 0) {
      noteTurnRead(host.db, active.conversationId, composed.readIds);
      noteReadIds(host.db, active.id, composed.readIds);
    }
    request = { ...composed.request, signal: attempt.signal };
  }
  noteSendLatencyContextReady(host.db, active.id);
  let iterator: AsyncIterator<ModelEvent> | undefined;
  let finished = false;
  const asked = performance.now();
  let answered = false;
  try {
    const agent = account.wire === "agent" && host.dataDir !== undefined ? agentCall(host, active, attempt.signal) : undefined;
    const permissionMode = readBot(host.db, active.botId)?.permission ?? "full";
    benchMark("request");
    noteSendLatencyStreamCall(host.db, active.id);
    iterator = provider.stream(request, account, {
      fetch: host.fetch,
      turnId: active.id,
      ...(agent === undefined
        ? {}
        : {
            cwd: agent.cwd,
            scratchDir: agent.scratchDir,
            runTool: agent.runTool,
            conversation: { id: active.conversationId, bot: active.botId },
            permissionMode,
            approveOwnTool: agent.approveOwnTool,
          }),
      onUsage: (windows) => {
        if (recordAccountUsage(host.db, account.id, windows, host.now().toISOString())) host.hub.flush();
      },
    })[Symbol.asyncIterator]();
    let ended = false;
    const idleMs = host.streamIdleMs ?? STREAM_IDLE_MS;
    const drain = trackStreamDrain();
    const recordUsage = (event: Extract<ModelEvent, { type: "usage" }>): void => {
      recordModelUsage(
        host.db,
        {
          kind: turnUsageKind(active.trigger),
          bot: active.botId,
          conversation: active.conversationId,
          turn: active.id,
          account: account.id,
          model: request.model,
          wire: account.wire,
          at: host.now().toISOString(),
        },
        event,
      );
    };
    for (;;) {
      if (isAborted(turnSignal)) {
        if (!endedByBot(turnSignal)) throw new Cancelled();
        ended = true;
      }
      let read: StreamRead;
      try {
        read = await nextStreamEvent(iterator, turnSignal, attempt, idleMs, agent?.work, drain);
      } catch (error) {
        if (ended || endedByBot(turnSignal)) return { kind: "ok", collected };
        throw error;
      }
      if (isAborted(turnSignal)) {
        if (!endedByBot(turnSignal)) throw new Cancelled();
        ended = true;
      }
      if (read.kind === "idle") {
        if (ended) return { kind: "ok", collected };
        return read;
      }
      const next = read.result;
      if (next.done === true) {
        finished = true;
        return { kind: "ok", collected };
      }
      const event = next.value;
      if (ended) {
        if (event.type === "usage") recordUsage(event);
        else if (event.type === "done" && collected.done === null) collected.done = event;
        continue;
      }
      if (!answered && (event.type === "text" || event.type === "tool_call")) {
        answered = true;
        agentLog("info", "first token", { conversation: active.conversationId, account: account.id, engine: engineOf(account), ms: Math.round(performance.now() - asked) });
      }
      if (event.type === "text") {
        noteSendLatencyText(host.db, active.id, event.text);
        const piece = appendText(host, active, collected, event.text);
        if (piece === null) continue;
        host.hub.pass({
          event: "message.delta",
          seq: newestSeq(host.db),
          data: { conversation: active.conversationId, turn: active.id, message: collected.messageId ?? "", text: piece },
        });
      } else if (event.type === "text_taken") {
        resetSendLatencyCandidate(host.db, active.id);
        const draft = collected.text.length > 0 ? collected.messageId : null;
        if (draft !== null) {
          collected.text = "";
          collected.messageId = null;
          discardPartial(host, active.id);
        }
        agent?.textTaken(draft);
      } else if (event.type === "tool_call") {
        collected.calls.push(event.call);
      } else if (event.type === "usage") {
        recordUsage(event);
      } else if (event.type === "done" && collected.done === null) {
        noteSendLatencyStreamEnd(host.db, active.id);
        collected.done = event;
      }
    }
  } finally {
    if (iterator !== undefined && !finished) {
      const returned = iterator.return?.();
      if (returned !== undefined) {
        void returned.then(
          () => undefined,
          () => undefined,
        );
      }
    }
  }
}

function engineOf(account: ProviderAccount): string {
  if (account.wire !== "agent") return `${account.provider} ${account.wire}`;
  return account.sdk === undefined ? account.provider : `${account.provider} sdk`;
}

function agentCall(
  host: LoopHost,
  active: ActiveTurn,
  signal: AbortSignal,
): AgentCall {
  const dataDir = host.dataDir;
  if (dataDir === undefined) throw new Error("an agent turn needs a data directory");
  const cwd = botFolder(dataDir, active.botId);
  const scratchDir = scratchPath(dataDir, "bots", scratchName(active.botId));
  const batch = randomUUID();
  const budget: ToolBudget = { n: 0 };
  const work = trackStreamWork();
  const drafts = draftHandoff(signal);
  const approveOwnTool = async (request: OwnToolRequest): Promise<boolean> => {
    const answer = await requestApproval({
      db: host.db,
      hub: host.hub,
      now: host.now().toISOString(),
      botId: active.botId,
      conversationId: active.conversationId,
      turnId: active.id,
      tool: "Antigravity",
      summary: request.title.length > 0 ? request.title : "own tool",
      detail: ownToolDetail(request),
      actor: `bot:${active.botId}`,
      signal,
    });
    return answer === "allow";
  };
  return {
    cwd,
    scratchDir,
    work,
    textTaken: drafts.give,
    approveOwnTool,
    runTool: (call) =>
      work.run(async () =>
        runAgentTool({
          messageId: call.narration.length > 0 ? await drafts.take() : null,
          host,
          botId: active.botId,
          conversationId: active.conversationId,
          turnId: active.id,
          batch,
          signal,
          limit: STEP_LIMIT,
          budget,
          call,
          execute: executeTool,
        }),
      ),
  };
}

function ownToolDetail(request: OwnToolRequest): string {
  const encoded = typeof request.arguments === "string" ? request.arguments : JSON.stringify(request.arguments ?? {});
  const head = `Antigravity wants to use its own ${request.kind.length > 0 ? request.kind : "tool"}: ${request.title}`;
  return encoded.length === 0 ? head : `${head}\n${encoded}`;
}

type AgentCall = {
  readonly cwd: string;
  readonly scratchDir: string;
  readonly work: StreamWork;
  readonly textTaken: (draft: string | null) => void;
  readonly approveOwnTool: (request: OwnToolRequest) => Promise<boolean>;
  readonly runTool: (call: AgentToolCall) => Promise<AgentToolResult>;
};

const DRAFT_WAIT_MS = 5_000;

function draftHandoff(signal: AbortSignal): { readonly give: (draft: string | null) => void; readonly take: () => Promise<string | null> } {
  const given: (string | null)[] = [];
  const waiting: ((draft: string | null) => void)[] = [];
  return {
    give: (draft) => {
      const next = waiting.shift();
      if (next === undefined) given.push(draft);
      else next(draft);
    },
    take: () => {
      if (given.length > 0) return Promise.resolve(given.shift() ?? null);
      return new Promise((resolve) => {
        const done = (draft: string | null): void => {
          clearTimeout(timer);
          signal.removeEventListener("abort", gone);
          resolve(draft);
        };
        const gone = (): void => {
          const at = waiting.indexOf(done);
          if (at !== -1) waiting.splice(at, 1);
          done(null);
        };
        const timer = setTimeout(gone, DRAFT_WAIT_MS);
        signal.addEventListener("abort", gone, { once: true });
        waiting.push(done);
      });
    },
  };
}

function appendText(host: LoopHost, active: ActiveTurn, collected: Collected, delta: string): string | null {
  const next = clipText(collected.text + delta);
  const piece = next.slice(collected.text.length);
  if (piece.length === 0) return null;
  collected.text = next;
  if (collected.messageId === null) collected.messageId = randomUUID();
  if (active.trigger === "bot" || privateFinal(host.db, active.id, active.trigger)) return null;
  const held = heldBySend(host.db, active.id, active.trigger) !== null;
  if (held) dropPartial(active.id);
  const due = held || holdPartial(active.id, { message: collected.messageId, text: collected.text }, host.now().getTime());
  if (due) {
    const updated = host.db
      .prepare("UPDATE turns SET partial_message_id = ?, partial_text = ? WHERE id = ? AND status = 'running'")
      .run(held ? null : collected.messageId, held ? null : collected.text, active.id);
    if (Number(updated.changes) === 0) {
      dropPartial(active.id);
      throw new TurnEnded();
    }
  }
  if (held) return null;
  partialNotice?.text(host, active.id, collected.text, piece, due);
  return piece;
}

function promptCacheKey(conversationId: string, botId: string): string {
  return createHash("sha256").update(`${conversationId}\0${botId}`).digest("hex").slice(0, 32);
}

async function reviewCompletion(
  host: LoopHost,
  loaded: { readonly provider: Provider; readonly account: ProviderAccount },
  active: ActiveTurn,
  request: ModelRequest,
  signal: AbortSignal,
): Promise<string> {
  let text = "";
  try {
    const stream = meteredStream(
      { db: host.db, now: host.now, kind: "permission-review", bot: active.botId, conversation: active.conversationId },
      loaded,
      { ...request, model: active.entry?.model ?? "", maxTokens: 128, signal },
      { fetch: host.fetch },
    );
    for await (const event of stream) {
      if (event.type === "text") text += event.text;
      if (event.type === "done" && event.stop !== "end" && event.stop !== "max_tokens") return "";
    }
    return text;
  } catch {
    return "";
  }
}

async function runTools(
  host: LoopHost,
  active: ActiveTurn,
  collected: Collected,
  signal: AbortSignal,
  wire: ProviderAccount["wire"],
  complete: (request: ModelRequest) => Promise<string>,
): Promise<void> {
  const batch = randomUUID();
  const output = wire === "responses" ? collected.done?.output : undefined;
  const stored: { id: string; data: StepData }[] = [];
  withTransaction(host.db, () => {
    clearPartial(host.db, active.id);
    partialNotice?.clear(host, active.id);
    collected.calls.forEach((call, index) => {
      const id = index === 0 && collected.messageId !== null ? collected.messageId : randomUUID();
      const tool = call.name.length > 0 ? call.name : "tool";
      const args = call.arguments.length > 0 ? call.arguments : "{}";
      const data: StepData = {
        tool,
        status: "running",
        summary: "",
        narration: index === 0 && collected.text.length > 0 ? clipText(collected.text) : null,
        callId: call.id.length > 0 ? call.id : `call-${String(index)}`,
        arguments: args,
        ...deriveStepMeta({ tool, arguments: args }),
        ...(call.extra === undefined ? {} : { extra: call.extra }),
        batch,
        ...(index === 0 && output !== undefined && output.length > 0 ? { output } : {}),
      };
      insertMessage(host.db, {
        id,
        conversationId: active.conversationId,
        kind: "step",
        authorBotId: active.botId,
        turnId: active.id,
        text: "",
        data,
        createdAt: nowIso(host),
        unread: false,
      });
      appendEvent(host.db, { type: "message", ref: id, createdAt: nowIso(host) });
      stored.push({ id, data });
    });
  });
  host.hub.flush();

  for (const step of stored) {
    if (isAborted(signal)) throw new Cancelled();
    const outcome = await approveToolCall(
      host,
      {
        id: step.data.callId,
        name: step.data.tool,
        arguments: step.data.arguments,
        ...(step.data.extra === undefined ? {} : { extra: step.data.extra }),
        botId: active.botId,
        conversationId: active.conversationId,
        turnId: active.id,
        messageId: step.id,
        signal,
        complete,
      },
      executeTool,
    );
    if (isAborted(signal)) throw new Cancelled();
    const connect = outcome.connect;
    const extra =
      connect !== undefined && active.trigger === "routine"
        ? { ...(step.data.extra ?? {}), connect }
        : step.data.extra;
    const finalArguments = outcome.arguments ?? step.data.arguments;
    const meta = deriveStepMeta({ tool: step.data.tool, arguments: finalArguments });
    const images = await storeStepImages({
      db: host.db,
      dataDir: host.dataDir,
      conversationId: active.conversationId,
      kind: meta.kind,
      content: outcome.content,
      now: nowIso(host),
    });
    const next: StepData = {
      ...step.data,
      ...meta,
      arguments: finalArguments,
      status: outcome.status,
      summary: clipText(redactStoredText(outcome.summary)),
      result: clipText(redactStoredText(outcome.text)),
      ...(extra === undefined ? {} : { extra }),
      ...(outcome.suggestions === undefined ? {} : { suggestions: outcome.suggestions }),
      ...(images.length === 0 ? {} : { images }),
    };
    withTransaction(host.db, () => {
      updateStep(host.db, step.id, next);
      appendEvent(host.db, { type: "message", ref: step.id, createdAt: nowIso(host) });
      recordToolEvidence(host.db, {
        turnId: active.id,
        conversationId: active.conversationId,
        botId: active.botId,
        messageId: step.id,
        tool: step.data.tool,
        arguments: finalArguments,
        status: outcome.status,
        summary: next.summary,
        now: nowIso(host),
      });
      if (connect !== undefined && active.trigger !== "routine") {
        writeConnectCard(
          host.db,
          {
            conversationId: active.conversationId,
            turnId: active.id,
            botId: active.botId,
            plugin: connect.plugin,
            connector: connect.connector,
            label: connect.label,
            connectionId: connect.connectionId,
            reason: connect.reason,
            title: connect.title,
            source: "call",
          },
          nowIso(host),
        );
      }
    });
    host.hub.flush();
  }
}

function finishAnswer(host: LoopHost, active: ActiveTurn, collected: Collected, wire: ProviderAccount["wire"]): void {
  const output = wire === "responses" ? collected.done?.output ?? null : null;
  const messageId = collected.messageId ?? randomUUID();
  const textBody = clipText(collected.text);
  const entry = active.entry;
  const prior = entry === null ? [] : attemptsFromRow(host.db, active.id).filter((attempt) => attempt.outcome !== "answered");
  const switchText = entry === null || prior.length === 0 ? undefined : switchRowText(entry.model, prior);
  endTurn(host, active.id, {
    state: "done",
    entry,
    label: active.accountLabel,
    answer: { messageId, text: textBody, output },
    ...(switchText === undefined ? {} : { switchText }),
  });
  commitSendLatencyAnswer(host.db, active.id, textBody);
}

interface EndOptions {
  readonly state: "done" | "error" | "stopped" | "interrupted";
  readonly reason?: InterruptReason;
  readonly hush?: boolean;
  readonly asked?: string;
  readonly needsInput?: boolean;
  readonly message?: string;
  readonly entry?: ConcreteChainEntry | null;
  readonly label?: string | null;
  readonly switchText?: string;
  readonly answer?: {
    readonly messageId: string;
    readonly text: string;
    readonly output: readonly unknown[] | null;
  };
}

function endQuiet(host: LoopHost, turnId: string, options: EndOptions): void {
  try {
    endTurn(host, turnId, options);
  } catch {} // oxlint-disable-line no-empty
}

function endTurn(host: LoopHost, turnId: string, options: EndOptions, claim = true): void {
  const ended = withTransaction(host.db, () => endTurnRow(host.db, turnId, options, nowIso(host)));
  if (ended === null) return;
  host.hub.flush();
  if (claim) claimNext(host, ended.conversationId, turnId);
  try {
    turnEndListeners.get(host.db)?.(turnId, ended.conversationId);
  } catch {} // oxlint-disable-line no-empty
  notifyTurnFinished(host, turnId, ended.conversationId, options.state);
  for (const foldedId of ended.folded) notifyTurnFinished(host, foldedId, ended.conversationId, "done");
  if (options.state === "error" && ended.trigger === "bot") {
    try {
      botTurnFailed?.(host, turnId, options.message ?? "the turn failed");
    } catch {} // oxlint-disable-line no-empty
  }
}

function notifyInterrupted(host: LoopHost, ids: readonly string[]): void {
  for (const id of ids) {
    const row = host.db.prepare("SELECT conversation_id, status FROM turns WHERE id = ?").get(id);
    if (row === undefined || text(row, "status") !== "interrupted") continue;
    notifyTurnFinished(host, id, text(row, "conversation_id"), "interrupted");
  }
}

function notifyTurnFinished(host: LoopHost, turnId: string, conversationId: string, state: FinishedTurn["state"]): void {
  const finished = host.db.prepare("SELECT team_post_id, plan_step, needs_input FROM turns WHERE id = ?").get(turnId);
  if (finished === undefined) return;
  try {
    turnFinishedListener?.(host, {
      id: turnId,
      conversationId,
      state,
      teamPostId: textOrNull(finished, "team_post_id"),
      planStep: textOrNull(finished, "plan_step"),
      needsInput: int(finished, "needs_input") === 1,
    });
  } catch {} // oxlint-disable-line no-empty
}

function replyToSender(host: LoopHost, turnId: string): void {
  if (botTurnEnded === null) return;
  const row = host.db.prepare("SELECT trigger, status, answer FROM turns WHERE id = ?").get(turnId);
  if (row === undefined || text(row, "status") !== "done" || text(row, "trigger") !== "bot") return;
  const shown = host.db
    .prepare("SELECT text FROM messages WHERE turn_id = ? AND kind = 'assistant' ORDER BY rowid DESC LIMIT 1")
    .get(turnId);
  const body = shown === undefined ? (textOrNull(row, "answer") ?? "") : text(shown, "text");
  if (body.trim().length === 0 || silentBotAnswer(host.db, turnId, "bot", body)) return;
  botTurnEnded(host, turnId, body);
}

export function endTurnWithChoice(host: LoopHost, turnId: string, messageId: string): void {
  endTurn(host, turnId, { state: "done", asked: messageId, needsInput: true });
  controllerFor(host.db, turnId)?.abort(new BotEndedTurn());
}

export function hushRoutineTurn(host: LoopHost, turnId: string): void {
  endTurn(host, turnId, { state: "done", hush: true });
  controllerFor(host.db, turnId)?.abort(new BotEndedTurn());
}

function endTurnRow(
  db: DatabaseSync,
  turnId: string,
  options: EndOptions,
  now: string,
): { readonly conversationId: string; readonly trigger: TurnTrigger; readonly folded: readonly string[] } | null {
  const row = db
    .prepare(
      "SELECT conversation_id, trigger, status, queued, attempts, routine_id, partial_message_id, partial_text, team_post_id FROM turns WHERE id = ?",
    )
    .get(turnId);
  const held = livePartial(turnId);
  dropPartial(turnId);
  partialNotice?.end(db, turnId);
  if (row === undefined || text(row, "status") !== "running") return null;
  const conversationId = text(row, "conversation_id");
  const trigger = triggerFrom(text(row, "trigger"));
  const routineId = textOrNull(row, "routine_id");
  const kept = keptPartial(
    options.state,
    held?.message ?? textOrNull(row, "partial_message_id"),
    held?.text ?? textOrNull(row, "partial_text"),
  );
  failOpenSteps(db, turnId, options.state === "interrupted" ? "interrupted" : "stopped", now);
  const attempts = options.state === "done" || options.state === "error" ? attemptsFor(options, row) : attemptsFrom(row);
  const error = options.state === "error" ? clipText(options.message ?? "the turn failed") : null;
  db.prepare(
    `UPDATE turns
     SET status = ?, queued = 0, ended_at = ?, attempts = ?, error = ?, status_text = NULL,
         partial_message_id = NULL, partial_text = NULL, interrupt_reason = ?, needs_input = ?
     WHERE id = ? AND status = 'running'`,
  ).run(
    options.state,
    now,
    JSON.stringify(attempts),
    error,
    options.state === "interrupted" ? (options.reason ?? null) : null,
    options.needsInput === true ? 1 : 0,
    turnId,
  );
  writeEndRow(db, conversationId, turnId, trigger, routineId, options, kept, now);
  clearHandedOff(db, turnId);
  if (
    options.state === "done" &&
    planStepOf(db, turnId) === null &&
    !(teamAnswerTurn(db, turnId) && outOfScopeAnswer(options.answer?.text ?? ""))
  ) {
    noteTeamDone(db, turnId, conversationId, now);
  }
  appendEvent(db, { type: "turn", ref: turnId, createdAt: now });
  const readIds = turnReadIds(db, turnId);
  const answer = options.state === "done" ? turnAnswerText(db, turnId) : null;
  const folded =
    options.state === "done" &&
    options.hush !== true &&
    options.needsInput !== true &&
    planStepOf(db, turnId) === null &&
    !(trigger === "wake" && textOrNull(row, "team_post_id") !== null) &&
    foldsQueuedTurns(teamRoleOf(db, turnId)) &&
    readIds !== null &&
    answer !== null &&
    answer.length > 0
      ? closeFoldedQueuedTurns(db, turnId, conversationId, readIds, answer, now)
      : [];
  if (int(row, "queued") === 0 && trigger !== "routine") clearTurnRead(db, conversationId);
  clearTurnReadIds(db, turnId);
  if (int(row, "queued") === 1 && folded.length === 0) noteQueueMoved(db, conversationId, now);
  return { conversationId, trigger, folded };
}

function foldsQueuedTurns(role: string | null): boolean {
  return role === null || role === "answer";
}

function noteReadIds(db: DatabaseSync, turnId: string, ids: readonly string[]): void {
  let reads = turnReads.get(db);
  if (reads === undefined) {
    reads = new Map();
    turnReads.set(db, reads);
  }
  let set = reads.get(turnId);
  if (set === undefined) {
    set = new Set();
    reads.set(turnId, set);
  }
  for (const id of ids) set.add(id);
}

function turnReadIds(db: DatabaseSync, turnId: string): ReadonlySet<string> | null {
  return turnReads.get(db)?.get(turnId) ?? null;
}

function clearTurnReadIds(db: DatabaseSync, turnId: string): void {
  turnReads.get(db)?.delete(turnId);
}

function turnAnswerText(db: DatabaseSync, turnId: string): string | null {
  const row = db.prepare("SELECT answer FROM turns WHERE id = ?").get(turnId);
  const answer = row === undefined ? null : textOrNull(row, "answer");
  if (answer !== null && answer.length > 0) return answer;
  const message = db
    .prepare("SELECT text FROM messages WHERE turn_id = ? AND kind = 'assistant' ORDER BY rowid DESC LIMIT 1")
    .get(turnId);
  if (message !== undefined) return textOrNull(message, "text");
  return answer;
}

function userMessageIds(db: DatabaseSync, turnId: string): string[] {
  return db
    .prepare("SELECT id FROM messages WHERE turn_id = ? AND kind = 'user' AND replaced_by IS NULL ORDER BY seq ASC")
    .all(turnId)
    .map((row) => text(row, "id"));
}

function closeQueuedTurnAsAnswered(
  db: DatabaseSync,
  turnId: string,
  messageIds: readonly string[],
  answer: string | null,
  now: string,
): boolean {
  const updated = db
    .prepare(
      `UPDATE turns
       SET status = 'done', queued = 0, ended_at = ?, status_text = NULL,
           partial_message_id = NULL, partial_text = NULL, interrupt_reason = NULL, answer = COALESCE(answer, ?)
       WHERE id = ? AND status = 'running' AND queued = 1`,
    )
    .run(now, answer, turnId);
  if (Number(updated.changes) === 0) return false;
  for (const messageId of messageIds) appendEvent(db, { type: "message", ref: messageId, createdAt: now });
  appendEvent(db, { type: "turn", ref: turnId, createdAt: now });
  return true;
}

function closeFoldedQueuedTurns(
  db: DatabaseSync,
  turnId: string,
  conversationId: string,
  readIds: ReadonlySet<string>,
  answer: string | null,
  now: string,
): string[] {
  const rows = db
    .prepare(
      `SELECT turns.id AS id FROM turns
       WHERE turns.conversation_id = ? AND turns.id <> ? AND turns.status = 'running' AND turns.queued = 1
         AND turns.trigger = 'user' AND turns.plan_step IS NULL
         AND (json_extract(turns.team, '$.role') IS NULL OR json_extract(turns.team, '$.role') = 'answer')
         AND EXISTS (SELECT 1 FROM messages m WHERE m.turn_id = turns.id AND m.kind = 'user' AND m.replaced_by IS NULL)
       ORDER BY ${QUEUE_ORDER}`,
    )
    .all(conversationId, turnId);
  const closed: string[] = [];
  for (const row of rows) {
    const id = text(row, "id");
    const messageIds = userMessageIds(db, id);
    if (!messageIds.every((messageId) => readIds.has(messageId))) continue;
    if (closeQueuedTurnAsAnswered(db, id, messageIds, answer, now)) closed.push(id);
  }
  if (closed.length > 0) {
    appendEvent(db, { type: "queue", ref: conversationId, createdAt: now });
    noteQueueMoved(db, conversationId, now);
  }
  return closed;
}

export function sweepAnsweredQueuedTurns(host: LoopHost, now: string): number {
  const closed: { readonly id: string; readonly conversationId: string }[] = [];
  withTransaction(host.db, () => {
    const queued = host.db
      .prepare(
        `SELECT turns.id AS id, turns.conversation_id AS conversation_id,
                max(messages.created_at) AS newest
         FROM turns
         JOIN messages ON messages.turn_id = turns.id AND messages.kind = 'user' AND messages.replaced_by IS NULL
         WHERE turns.status = 'running' AND turns.queued = 1 AND turns.trigger = 'user'
           AND turns.plan_step IS NULL
           AND (json_extract(turns.team, '$.role') IS NULL OR json_extract(turns.team, '$.role') = 'answer')
           AND ${DELIVERED_ELSEWHERE}
         GROUP BY turns.id
         ORDER BY turns.rowid`,
      )
      .all();
    const touched = new Set<string>();
    for (const row of queued) {
      const id = text(row, "id");
      const conversationId = text(row, "conversation_id");
      const newest = text(row, "newest");
      const candidates = host.db
        .prepare(
          `SELECT t.id AS id FROM turns t
           WHERE t.conversation_id = ? AND t.id <> ? AND t.status = 'done' AND t.ended_at IS NOT NULL
             AND t.ended_at >= ?
             AND t.trigger <> 'routine'
             AND NOT (t.trigger = 'retry' AND t.prompt IS NOT NULL AND length(t.prompt) > 0)
             AND NOT (t.trigger = 'wake' AND t.team_post_id IS NOT NULL)
             AND t.plan_step IS NULL
             AND (json_extract(t.team, '$.role') IS NULL OR json_extract(t.team, '$.role') = 'answer')
             AND (
               t.started_at >= ?
               OR EXISTS (SELECT 1 FROM messages step WHERE step.turn_id = t.id AND step.kind = 'step' AND step.created_at >= ?)
             )
           ORDER BY t.ended_at DESC`,
        )
        .all(conversationId, id, newest, newest, newest);
      let answer: string | null = null;
      for (const candidate of candidates) {
        const textValue = turnAnswerText(host.db, text(candidate, "id"));
        if (textValue !== null && textValue.length > 0) {
          answer = textValue;
          break;
        }
      }
      if (answer === null) continue;
      if (!closeQueuedTurnAsAnswered(host.db, id, userMessageIds(host.db, id), answer, now)) continue;
      closed.push({ id, conversationId });
      touched.add(conversationId);
    }
    for (const conversationId of touched) {
      appendEvent(host.db, { type: "queue", ref: conversationId, createdAt: now });
      noteQueueMoved(host.db, conversationId, now);
    }
  });
  if (closed.length === 0) return 0;
  host.hub.flush();
  for (const item of closed) notifyTurnFinished(host, item.id, item.conversationId, "done");
  return closed.length;
}

interface KeptPartial {
  readonly messageId: string;
  readonly text: string;
}

function keptPartial(state: EndOptions["state"], messageId: string | null, partialText: string | null): KeptPartial | null {
  if (state !== "stopped" && state !== "interrupted") return null;
  if (partialText === null || partialText.length === 0) return null;
  return { messageId: messageId ?? randomUUID(), text: partialText };
}

function writeEndRow(
  db: DatabaseSync,
  conversationId: string,
  turnId: string,
  trigger: TurnTrigger,
  routineId: string | null,
  options: EndOptions,
  kept: KeptPartial | null,
  now: string,
): void {
  const botId = botOf(db, conversationId);
  if (trigger === "routine" && options.hush === true) {
    endQuietRoutine(db, conversationId, turnId, routineId, now);
    return;
  }
  if ((trigger === "wake" || trigger === "bot" || trigger === "worker") && options.hush === true) return;
  if (options.asked !== undefined) {
    if (trigger === "routine") routineFinisher(db, now, { turnId, outcome: "done", card: options.asked });
    return;
  }
  if (options.state === "done") writeSwitch(db, conversationId, turnId, botId, options.switchText, now);
  if (options.state === "done" && trigger === "routine") {
    const answer = options.answer?.text ?? "";
    const delivered = heldBySend(db, turnId, trigger);
    if (delivered !== null) {
      writeTurnNotice(db, conversationId, delivered, now);
      flushRoutineConnectCards(db, { conversationId, turnId, botId, now });
      routineFinisher(db, now, { turnId, outcome: "done", card: delivered, answer });
      return;
    }
    if (answer.trim().length === 0) {
      endQuietRoutine(db, conversationId, turnId, routineId, now);
      return;
    }
    const messageId = options.answer?.messageId ?? randomUUID();
    const routineName = routineNameOf(db, routineId);
    const stored = insertMessage(db, {
      id: messageId,
      conversationId,
      kind: "assistant",
      authorBotId: botId,
      turnId,
      text: answer,
      data: {
        post: "reply",
        attachments: [],
        model: options.entry ?? null,
        ...(routineId === null ? {} : { routine: routineId }),
        ...(routineName === null ? {} : { routineName }),
      },
      createdAt: now,
      unread: true,
    });
    appendEvent(db, { type: "message", ref: messageId, createdAt: now });
    writeTurnNotice(db, conversationId, stored.id, now);
    flushRoutineConnectCards(db, { conversationId, turnId, botId, now });
    routineFinisher(db, now, { turnId, outcome: "done", card: stored.id, answer });
    return;
  }
  if (options.state === "done") {
    const answer = options.answer?.text ?? "";
    const planStep = planStepOf(db, turnId);
    if (planStep !== null) {
      db.prepare("UPDATE turns SET answer = ? WHERE id = ?").run(answer, turnId);
      const messageId = options.answer?.messageId ?? randomUUID();
      insertMessage(db, {
        id: messageId,
        conversationId,
        kind: "assistant",
        authorBotId: botId,
        turnId,
        text: answer,
        data: { post: "reply", attachments: [], model: options.entry ?? null, planStep },
        createdAt: now,
        unread: false,
      });
      appendEvent(db, { type: "message", ref: messageId, createdAt: now });
      return;
    }
    const held = heldBySend(db, turnId, trigger);
    if (held !== null || silentBotAnswer(db, turnId, trigger, answer)) {
      db.prepare("UPDATE turns SET answer = ? WHERE id = ?").run(answer, turnId);
      const delivered = held ?? lastSentRow(db, turnId);
      if (delivered !== null) writeTurnNotice(db, conversationId, delivered, now);
      return;
    }
    const messageId = options.answer?.messageId ?? randomUUID();
    const output = options.answer?.output;
    const exchange = trigger === "bot" ? exchangeOnTurn(db, turnId) : null;
    const stored = insertMessage(db, {
      id: messageId,
      conversationId,
      kind: "assistant",
      authorBotId: botId,
      turnId,
      text: answer,
      data: {
        post: "reply",
        attachments: [],
        model: options.entry ?? null,
        ...(output !== undefined && output !== null && output.length > 0 ? { output } : {}),
        ...(trigger === "wake" && wakeOriginOf(db, turnId, null) === "greeting" ? { forUser: true } : {}),
        ...(exchange === null ? {} : { exchange }),
      },
      createdAt: now,
      unread: exchange === null,
    });
    appendEvent(db, { type: "message", ref: messageId, createdAt: now });
    if (exchange === null) writeTurnNotice(db, conversationId, stored.id, now);
    return;
  }
  if (options.state === "error" && trigger === "routine") {
    const messageId = randomUUID();
    const routineName = routineNameOf(db, routineId);
    const cardText = clipText(options.message ?? "the turn failed");
    const stored = insertMessage(db, {
      id: messageId,
      conversationId,
      kind: "card",
      authorBotId: botId,
      turnId,
      text: cardText,
      data: {
        routine: routineId,
        ...(routineName === null ? {} : { routineName }),
        error: { code: "run_failed", message: cardText },
      },
      createdAt: now,
      unread: true,
    });
    appendEvent(db, { type: "message", ref: messageId, createdAt: now });
    writeTurnNotice(db, conversationId, stored.id, now);
    flushRoutineConnectCards(db, { conversationId, turnId, botId, now });
    routineFinisher(db, now, { turnId, outcome: "error", card: stored.id });
    return;
  }
  if (kept !== null) {
    if (handedOffTurn(db, turnId)) {
      db.prepare("UPDATE turns SET answer = ? WHERE id = ?").run(kept.text, turnId);
    } else {
      const planStep = planStepOf(db, turnId);
      insertMessage(db, {
        id: kept.messageId,
        conversationId,
        kind: "assistant",
        authorBotId: botId,
        turnId,
        text: kept.text,
        data: { post: "reply", attachments: [], model: options.entry ?? null, ...(planStep === null ? {} : { planStep }) },
        createdAt: now,
        unread: planStep === null,
      });
      appendEvent(db, { type: "message", ref: kept.messageId, createdAt: now });
    }
  }
  const messageId = randomUUID();
  const eventType = options.state === "error" ? "turn-failed" : options.state === "stopped" ? "turn-stopped" : "turn-interrupted";
  const eventText =
    options.state === "error"
      ? clipText(options.message ?? "the turn failed")
      : options.state === "stopped"
        ? "Stopped."
        : options.reason === "message"
          ? "Interrupted by a new message."
          : "Interrupted. Retry to run this turn again.";
  const stored = insertMessage(db, {
    id: messageId,
    conversationId,
    kind: "event",
    authorBotId: null,
    turnId,
    text: eventText,
    data: { type: eventType },
    createdAt: now,
    unread: false,
  });
  appendEvent(db, { type: "message", ref: messageId, createdAt: now });
  if (options.state === "error" && planStepOf(db, turnId) === null) writeTurnNotice(db, conversationId, stored.id, now);
  if (trigger === "routine") {
    flushRoutineConnectCards(db, { conversationId, turnId, botId, now });
    routineFinisher(db, now, { turnId, outcome: "error", card: null });
  }
}

function failOpenSteps(db: DatabaseSync, turnId: string, reason: string, now: string): void {
  const rows = db.prepare("SELECT id, data FROM messages WHERE turn_id = ? AND kind = 'step'").all(turnId);
  for (const row of rows) {
    const id = text(row, "id");
    const current = readStep(row);
    if (current !== null && typeof current.result === "string" && current.status !== "running") continue;
    const next: StepData = {
      tool: current?.tool ?? "tool",
      status: "failed",
      summary: current !== null && current.summary.length > 0 ? current.summary : reason,
      narration: current?.narration ?? null,
      callId: current?.callId ?? "call-stopped",
      arguments: current?.arguments ?? "{}",
      ...(current?.extra === undefined ? {} : { extra: current.extra }),
      batch: current?.batch ?? "batch-stopped",
      ...(current?.output === undefined ? {} : { output: current.output }),
      ...(current?.kind === undefined ? {} : { kind: current.kind }),
      ...(current?.purpose === undefined ? {} : { purpose: current.purpose }),
      ...(current?.images === undefined ? {} : { images: current.images }),
      result: current?.result ?? reason,
    };
    updateStep(db, id, next);
    appendEvent(db, { type: "message", ref: id, createdAt: now });
  }
}

function claimNext(host: LoopHost, conversationId: string, finishedTurnId?: string): void {
  const claimed = withTransaction(host.db, () => {
    let changed = false;
    for (;;) {
      if (hasActiveWorkTurn(host.db, conversationId)) return { next: null, changed };
      const row = host.db
        .prepare(
          `SELECT id, trigger, prompt FROM turns
           WHERE conversation_id = ? AND status = 'running' AND queued = 1
           ORDER BY ${QUEUE_ORDER} LIMIT 1`,
        )
        .get(conversationId);
      if (row === undefined) return { next: null, changed };
      const id = text(row, "id");
      const trigger = text(row, "trigger");
      if (trigger === "worker" && finishedTurnId !== undefined) {
        const prompt = textOrNull(row, "prompt") ?? "";
        const kept = prompt.split("\n").filter((line) => !wakeSupersededByTurn(host.db, finishedTurnId, line));
        if (kept.length === 0) {
          host.db
            .prepare(
              "UPDATE turns SET status = 'done', queued = 0, ended_at = ?, prompt = NULL WHERE id = ? AND status = 'running' AND queued = 1",
            )
            .run(nowIso(host), id);
          appendEvent(host.db, { type: "turn", ref: id, createdAt: nowIso(host) });
          noteQueueMoved(host.db, conversationId, nowIso(host));
          changed = true;
          continue;
        }
        const nextPrompt = kept.join("\n");
        if (nextPrompt !== prompt) {
          host.db.prepare("UPDATE turns SET prompt = ? WHERE id = ?").run(nextPrompt, id);
          changed = true;
        }
      }
      const updated = host.db
        .prepare("UPDATE turns SET queued = 0, started_at = ? WHERE id = ? AND status = 'running' AND queued = 1")
        .run(nowIso(host), id);
      if (Number(updated.changes) === 0) return { next: null, changed };
      placeQueuedMessage(host.db, id, nowIso(host));
      appendEvent(host.db, { type: "turn", ref: id, createdAt: nowIso(host) });
      noteQueueMoved(host.db, conversationId, nowIso(host));
      if (trigger === "user") {
        appendEvent(host.db, { type: "queue", ref: conversationId, createdAt: nowIso(host) });
      }
      return { next: id, changed: true };
    }
  });
  if (claimed.next === null && !claimed.changed) return;
  host.hub.flush();
  if (claimed.next !== null) launch(host, claimed.next);
}

function loadActive(host: LoopHost, turnId: string): ActiveTurn | null {
  const row = host.db
    .prepare("SELECT conversation_id, trigger, status, queued, routine_id, prompt, input_message_id, team_post_id FROM turns WHERE id = ?")
    .get(turnId);
  if (row === undefined || text(row, "status") !== "running" || int(row, "queued") === 1) return null;
  const conversationId = text(row, "conversation_id");
  const conversation = requireConversation(host.db, conversationId);
  const trigger = triggerFrom(text(row, "trigger"));
  return {
    id: turnId,
    conversationId,
    conversationKind: conversation.kind,
    botId: conversation.botId,
    trigger,
    wakeOrigin: trigger === "wake" ? wakeOriginOf(host.db, turnId, textOrNull(row, "team_post_id")) : undefined,
    routineId: textOrNull(row, "routine_id"),
    prompt: hookTurnPrompt(host.db, turnId, textOrNull(row, "prompt")),
    inputMessageId: textOrNull(row, "input_message_id"),
    entry: null,
    accountLabel: null,
    backgroundTarget: carriedTargets.get(host.db)?.get(turnId),
  };
}

function wakeOriginOf(db: DatabaseSync, turnId: string, teamPostId: string | null): WakeOrigin {
  if (teamPostId !== null) return "team-report";
  const wake = db.prepare("SELECT kind FROM wakes WHERE turn_id = ?").get(turnId);
  return wake !== undefined && text(wake, "kind") === "greeting" ? "greeting" : "check-in";
}

function insertTurn(
  host: LoopHost,
  turnId: string,
  conversationId: string,
  trigger: TurnTrigger,
  queued: boolean,
  routineId: string | null,
  prompt: string | null,
  team: string | null = null,
  teamPostId: string | null = null,
  planStep: string | null = null,
  inputMessageId: string | null = null,
): void {
  host.db
    .prepare(
      `INSERT INTO turns (
        id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued, routine_id, prompt, team, team_post_id, plan_step, input_message_id
      ) VALUES (?, ?, ?, 'running', ?, NULL, '[]', NULL, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      turnId,
      conversationId,
      trigger,
      nowIso(host),
      queued ? 1 : 0,
      routineId,
      prompt,
      team,
      teamPostId,
      planStep,
      inputMessageId,
    );
}

function activeWorkTurnId(db: DatabaseSync, conversationId: string): string | null {
  const row = db
    .prepare(
      `SELECT id FROM turns
       WHERE conversation_id = ? AND status = 'running' AND queued = 0 AND trigger != 'routine'
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(conversationId);
  return row === undefined ? null : text(row, "id");
}

function hasActiveWorkTurn(db: DatabaseSync, conversationId: string): boolean {
  return activeWorkTurnId(db, conversationId) !== null;
}

function stillRunning(db: DatabaseSync, turnId: string): boolean {
  const row = db.prepare("SELECT status, queued FROM turns WHERE id = ?").get(turnId);
  return row !== undefined && text(row, "status") === "running" && int(row, "queued") === 0;
}

function clearPartial(db: DatabaseSync, turnId: string): void {
  dropPartial(turnId);
  db.prepare("UPDATE turns SET partial_message_id = NULL, partial_text = NULL WHERE id = ?").run(turnId);
}

function setStatus(host: LoopHost, turnId: string, status: string, shown = true): void {
  const wrote = withTransaction(host.db, () => {
    const updated = shown
      ? host.db.prepare("UPDATE turns SET status_text = ? WHERE id = ? AND status = 'running'").run(status, turnId)
      : host.db
          .prepare("UPDATE turns SET status_text = NULL WHERE id = ? AND status = 'running' AND status_text = ?")
          .run(turnId, status);
    if (Number(updated.changes) === 0) return false;
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: nowIso(host) });
    return true;
  });
  if (wrote) host.hub.flush();
}

function pushAttempt(host: LoopHost, turnId: string, attempt: Attempt): void {
  const wrote = withTransaction(host.db, () => {
    const row = host.db.prepare("SELECT attempts, status FROM turns WHERE id = ?").get(turnId);
    if (row === undefined || text(row, "status") !== "running") return false;
    const attempts = attemptsFrom(row);
    attempts.push(attempt);
    host.db.prepare("UPDATE turns SET attempts = ? WHERE id = ? AND status = 'running'").run(JSON.stringify(attempts), turnId);
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: nowIso(host) });
    return true;
  });
  if (wrote) host.hub.flush();
}

function discardPartial(host: LoopHost, turnId: string): void {
  const wrote = withTransaction(host.db, () => {
    const row = host.db.prepare("SELECT partial_text, status FROM turns WHERE id = ?").get(turnId);
    if (row === undefined || text(row, "status") !== "running") return false;
    if (livePartial(turnId) === null && textOrNull(row, "partial_text") === null) return false;
    clearPartial(host.db, turnId);
    partialNotice?.clear(host, turnId);
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: nowIso(host) });
    return true;
  });
  if (wrote) host.hub.flush();
}

function writeSwitch(
  db: DatabaseSync,
  conversationId: string,
  turnId: string,
  botId: string | null,
  switchText: string | undefined,
  now: string,
): void {
  if (switchText === undefined || switchText.length === 0) return;
  if (repeatsLastSwitch(db, conversationId, turnId, switchText)) return;
  const messageId = randomUUID();
  insertMessage(db, {
    id: messageId,
    conversationId,
    kind: "event",
    authorBotId: botId,
    turnId,
    text: switchText,
    data: { type: "model-switched" },
    createdAt: now,
    unread: false,
  });
  appendEvent(db, { type: "message", ref: messageId, createdAt: now });
}

function switchTarget(text: string): string {
  return text.split(" because ", 1)[0] ?? text;
}

function repeatsLastSwitch(db: DatabaseSync, conversationId: string, turnId: string, switchText: string): boolean {
  const previous = db
    .prepare(
      `SELECT id FROM turns
       WHERE conversation_id = ? AND status = 'done' AND id <> ?
         AND rowid < (SELECT rowid FROM turns WHERE id = ?)
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(conversationId, turnId, turnId);
  if (previous === undefined) return false;
  const row = db
    .prepare("SELECT text FROM messages WHERE turn_id = ? AND kind = 'event' AND json_extract(data, '$.type') = 'model-switched'")
    .get(text(previous, "id"));
  return row !== undefined && switchTarget(text(row, "text")) === switchTarget(switchText);
}

function attemptsFromRow(db: DatabaseSync, turnId: string): Attempt[] {
  const row = db.prepare("SELECT attempts FROM turns WHERE id = ?").get(turnId);
  return row === undefined ? [] : attemptsFrom(row);
}

function rememberRetry(db: DatabaseSync, key: string, turnId: string): void {
  rememberKey(retryKeys, db, key, turnId);
}

function rememberKey(map: WeakMap<DatabaseSync, Map<string, string>>, db: DatabaseSync, key: string, value: string): void {
  const keys = map.get(db) ?? new Map<string, string>();
  if (!map.has(db)) map.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, value);
}

function accountLabel(db: DatabaseSync, accountId: string): string {
  const row = db.prepare("SELECT label FROM accounts WHERE id = ?").get(accountId);
  const raw = row === undefined ? accountId : text(row, "label");
  const clipped = raw.length <= 200 ? raw : raw.slice(0, 200);
  return clipped.length > 0 ? clipped : "account";
}

function requireConversation(db: DatabaseSync, id: string): { readonly botId: string; readonly kind: Conversation["kind"] } {
  const row = db.prepare("SELECT bot_id, kind FROM conversations WHERE id = ?").get(id);
  if (row === undefined) throw new MethodError("not_found", `no conversation ${id}`);
  const kind = text(row, "kind");
  const known = CONVERSATION_KINDS.find((item) => item === kind);
  if (known === undefined) throw new MethodError("internal", `unknown conversation kind ${kind}`);
  return { botId: text(row, "bot_id"), kind: known };
}

function botOf(db: DatabaseSync, conversationId: string): string | null {
  const row = db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(conversationId);
  return row === undefined ? null : text(row, "bot_id");
}

function heldBySend(db: DatabaseSync, turnId: string, trigger: TurnTrigger): string | null {
  if (trigger === "routine") return lastSentRow(db, turnId);
  const row = db
    .prepare(
      `SELECT id FROM messages
       WHERE turn_id = ? AND replaced_by IS NULL AND kind = 'progress' AND json_extract(data, '$.send') = 1
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(turnId);
  return row === undefined ? null : text(row, "id");
}

function lastSentRow(db: DatabaseSync, turnId: string): string | null {
  const row = db
    .prepare(
      `SELECT id FROM messages
       WHERE turn_id = ? AND replaced_by IS NULL
         AND (kind = 'file' OR (kind = 'progress' AND json_extract(data, '$.send') = 1))
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(turnId);
  return row === undefined ? null : text(row, "id");
}

function outOfScopeAnswer(answer: string): boolean {
  return /^\s*\[out-of-scope\]/i.test(answer);
}

function teamAnswerTurn(db: DatabaseSync, turnId: string): boolean {
  const row = db
    .prepare(
      `SELECT trigger, team_post_id, plan_step, json_extract(team, '$.role') AS role
       FROM turns WHERE id = ?`,
    )
    .get(turnId);
  if (row === undefined) return false;
  const role = textOrNull(row, "role");
  return (
    (role === null || role === "answer") &&
    text(row, "trigger") === "user" &&
    textOrNull(row, "team_post_id") !== null &&
    textOrNull(row, "plan_step") === null
  );
}

function teamRoleOf(db: DatabaseSync, turnId: string): string | null {
  const row = db.prepare("SELECT json_extract(team, '$.role') AS role FROM turns WHERE id = ?").get(turnId);
  return row === undefined ? null : textOrNull(row, "role");
}

function planStepOf(db: DatabaseSync, turnId: string): string | null {
  const row = db.prepare("SELECT plan_step FROM turns WHERE id = ?").get(turnId);
  return row === undefined ? null : textOrNull(row, "plan_step");
}

function teamRoleNote(db: DatabaseSync, turnId: string): string {
  const row = db
    .prepare(
      `SELECT trigger, team_post_id, plan_step, json_extract(team, '$.role') AS role
       FROM turns WHERE id = ?`,
    )
    .get(turnId);
  if (row === undefined) return "";
  const role = textOrNull(row, "role");
  if (role === "read") return TEAM_READ_NOTE;
  if (role === "work") return TEAM_WORK_NOTE;
  if (
    (role === null || role === "answer") &&
    text(row, "trigger") === "user" &&
    textOrNull(row, "team_post_id") !== null &&
    textOrNull(row, "plan_step") === null
  ) {
    return TEAM_ANSWER_NOTE;
  }
  return "";
}

function noteTeamDone(db: DatabaseSync, turnId: string, conversationId: string, now: string): void {
  const conversation = db.prepare("SELECT bot_id, kind FROM conversations WHERE id = ?").get(conversationId);
  if (conversation === undefined) return;
  const bot = text(conversation, "bot_id");
  const kind = text(conversation, "kind");
  const postIds = new Set<string>();
  const direct = db
    .prepare(
      `SELECT id FROM messages
       WHERE kind = 'user' AND json_extract(data, '$.teamRoute') IS NOT NULL
         AND (id = (SELECT json_extract(team, '$.post') FROM turns WHERE id = ?) OR turn_id = ?)
       LIMIT 1`,
    )
    .get(turnId, turnId);
  if (direct !== undefined) postIds.add(text(direct, "id"));
  if (kind === "seat" || kind === "team") {
    const turnUser = db
      .prepare("SELECT seq FROM messages WHERE turn_id = ? AND kind = 'user' AND replaced_by IS NULL ORDER BY seq ASC LIMIT 1")
      .get(turnId);
    const turnSeq = turnUser === undefined ? null : int(turnUser, "seq");
    const turnRow = db.prepare("SELECT started_at FROM turns WHERE id = ?").get(turnId);
    const startedAt = turnRow === undefined ? null : text(turnRow, "started_at");
    const rows =
      kind === "seat"
        ? turnSeq !== null
          ? db
              .prepare(
                `SELECT json_extract(data, '$.team.post') AS post FROM messages
                 WHERE conversation_id = ? AND kind = 'user' AND turn_id IS NULL AND replaced_by IS NULL
                   AND json_extract(data, '$.team.role') = 'read' AND seq < ?`,
              )
              .all(conversationId, turnSeq)
          : startedAt === null
            ? []
            : db
                .prepare(
                  `SELECT json_extract(data, '$.team.post') AS post FROM messages
                   WHERE conversation_id = ? AND kind = 'user' AND turn_id IS NULL AND replaced_by IS NULL
                     AND json_extract(data, '$.team.role') = 'read' AND created_at <= ?`,
                )
                .all(conversationId, startedAt)
        : turnSeq !== null
          ? db
              .prepare(
                `SELECT id AS post FROM messages
                 WHERE conversation_id = ? AND kind = 'user' AND turn_id IS NULL AND replaced_by IS NULL
                   AND json_extract(data, '$.leaderRead') = 1 AND seq < ?`,
              )
              .all(conversationId, turnSeq)
          : startedAt === null
            ? []
            : db
                .prepare(
                  `SELECT id AS post FROM messages
                   WHERE conversation_id = ? AND kind = 'user' AND turn_id IS NULL AND replaced_by IS NULL
                     AND json_extract(data, '$.leaderRead') = 1 AND created_at <= ?`,
                )
                .all(conversationId, startedAt);
    for (const row of rows) {
      const postId = textOrNull(row, "post");
      if (postId !== null) postIds.add(postId);
    }
  }
  for (const postId of postIds) markTeamPostDone(db, postId, bot, now);
}

function markTeamPostDone(db: DatabaseSync, postId: string, bot: string, now: string): void {
  const post = db
    .prepare("SELECT id, data FROM messages WHERE id = ? AND kind = 'user' AND json_extract(data, '$.teamRoute') IS NOT NULL")
    .get(postId);
  if (post === undefined) return;
  const data = JSON.parse(text(post, "data")) as Record<string, unknown>;
  const route = data["teamRoute"] as TeamRoute;
  if (route.done.includes(bot) || !route.roles.some((item) => item.bot === bot)) return;
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(
    JSON.stringify({ ...data, teamRoute: { ...route, done: [...route.done, bot] } }),
    text(post, "id"),
  );
  appendEvent(db, { type: "message", ref: text(post, "id"), createdAt: now });
}

function endQuietRoutine(db: DatabaseSync, conversationId: string, turnId: string, routineId: string | null, now: string): void {
  routineFinisher(db, now, { turnId, outcome: "quiet", card: null });
  const routine = routineId === null ? undefined : db.prepare("SELECT name FROM routines WHERE id = ?").get(routineId);
  if (routineId === null || routine === undefined) return;
  const id = randomUUID();
  insertMessage(db, {
    id,
    conversationId,
    kind: "event",
    authorBotId: null,
    turnId,
    text: "Routine: nothing new",
    data: { type: "routine-quiet", routine: routineId, routineName: text(routine, "name") },
    createdAt: now,
    unread: false,
  });
  appendEvent(db, { type: "message", ref: id, createdAt: now });
}

export function markTurnBotContact(db: DatabaseSync, turnId: string, botId: string): void {
  let byTurn = turnBotContacts.get(db);
  if (byTurn === undefined) {
    byTurn = new Map();
    turnBotContacts.set(db, byTurn);
  }
  let bots = byTurn.get(turnId);
  if (bots === undefined) {
    bots = new Set();
    byTurn.set(turnId, bots);
  }
  bots.add(botId);
}

function clearTurnBotContacts(db: DatabaseSync, turnId: string): void {
  const byTurn = turnBotContacts.get(db);
  if (byTurn === undefined) return;
  byTurn.delete(turnId);
  if (byTurn.size === 0) turnBotContacts.delete(db);
}

function turnContactedBots(db: DatabaseSync, turnId: string, trigger: TurnTrigger): Set<string> {
  const contacted = new Set<string>(turnBotContacts.get(db)?.get(turnId) ?? []);
  const sent = db
    .prepare(
      `SELECT json_extract(data, '$.to') AS bot FROM messages
       WHERE kind = 'event'
         AND json_extract(data, '$.type') = 'bot-message'
         AND json_extract(data, '$.callerTurn') = ?`,
    )
    .all(turnId);
  for (const row of sent) {
    const bot = textOrNull(row, "bot");
    if (bot !== null && bot.length > 0) contacted.add(bot);
  }
  if (trigger === "bot") {
    const inbound = db
      .prepare(
        `SELECT json_extract(data, '$.from') AS bot FROM messages
         WHERE turn_id = ?
           AND kind = 'event'
           AND json_extract(data, '$.type') = 'bot-message'`,
      )
      .all(turnId);
    for (const row of inbound) {
      const bot = textOrNull(row, "bot");
      if (bot !== null && bot.length > 0) contacted.add(bot);
    }
  }
  return contacted;
}

function teamIdOfConversation(db: DatabaseSync, conversationId: string, kind: Conversation["kind"]): string | null {
  if (kind === "team") return conversationId;
  if (kind !== "seat") return null;
  const row = db.prepare("SELECT team_id FROM conversations WHERE id = ?").get(conversationId);
  return row === undefined ? null : textOrNull(row, "team_id");
}

function teamMentionGuard(
  db: DatabaseSync,
  active: ActiveTurn,
  draftText: string,
): { readonly draft: string; readonly cue: string; readonly alreadyPosted: boolean } | null {
  const teamId = teamIdOfConversation(db, active.conversationId, active.conversationKind);
  if (teamId === null) return null;
  if (active.trigger === "routine") return null;
  const role = teamRoleOf(db, active.id);
  if (role === "read" || role === "work") return null;
  if (planStepOf(db, active.id) !== null) return null;
  if (turnHandedOff(db, active.id)) return null;
  if (outOfScopeAnswer(draftText)) return null;
  const held = heldBySend(db, active.id, active.trigger) !== null;
  const sentRows = db
    .prepare(
      `SELECT text FROM messages
       WHERE turn_id = ? AND replaced_by IS NULL
         AND ((kind = 'progress' AND json_extract(data, '$.send') = 1) OR kind = 'file')
       ORDER BY seq`,
    )
    .all(active.id);
  const sentTexts = sentRows
    .map((row) => textOrNull(row, "text") ?? "")
    .filter((item) => item.trim().length > 0);
  const draftVisible =
    !held && draftText.trim().length > 0 && !silentBotAnswer(db, active.id, active.trigger, draftText);
  const combined = [...sentTexts, ...(draftVisible ? [draftText] : [])].join("\n\n");
  if (combined.trim().length === 0) return null;
  const roster = teamRoster(db, teamId);
  const contacted = turnContactedBots(db, active.id, active.trigger);
  const targets = uncontactedActionableMentions({
    text: combined,
    roster,
    selfBotId: active.botId,
    contacted,
  });
  if (targets.length === 0) return null;
  const alreadyPosted = held || (!draftVisible && sentTexts.length > 0);
  return {
    draft: draftVisible ? clipText(draftText) : "",
    cue: teamMentionCheckCue(targets, alreadyPosted),
    alreadyPosted,
  };
}

export function markTeamHandoff(db: DatabaseSync, turnId: string): void {
  let set = handedOffTurns.get(db);
  if (set === undefined) {
    set = new Set<string>();
    handedOffTurns.set(db, set);
  }
  set.add(turnId);
  let finished = finishedHandoffs.get(db);
  if (finished === undefined) {
    finished = new Set<string>();
    finishedHandoffs.set(db, finished);
  }
  if (finished.size >= KEY_LIMIT && !finished.has(turnId)) {
    const oldest = finished.values().next().value;
    if (oldest !== undefined) finished.delete(oldest);
  }
  finished.add(turnId);
}

export function turnHandedOff(db: DatabaseSync, turnId: string): boolean {
  return handedOffTurn(db, turnId) || finishedHandoffs.get(db)?.has(turnId) === true;
}

export function clearTurnHandoff(db: DatabaseSync, turnId: string): void {
  const set = finishedHandoffs.get(db);
  if (set === undefined) return;
  set.delete(turnId);
  if (set.size === 0) finishedHandoffs.delete(db);
}

function handedOffTurn(db: DatabaseSync, turnId: string): boolean {
  return handedOffTurns.get(db)?.has(turnId) === true;
}

function clearHandedOff(db: DatabaseSync, turnId: string): void {
  const set = handedOffTurns.get(db);
  if (set === undefined) return;
  set.delete(turnId);
  if (set.size === 0) handedOffTurns.delete(db);
}

function privateFinal(db: DatabaseSync, turnId: string, trigger: TurnTrigger): boolean {
  if (trigger === "worker") return true;
  if (trigger === "wake") {
    return db.prepare("SELECT 1 FROM wakes WHERE turn_id = ? AND kind = 'check-in'").get(turnId) !== undefined;
  }
  if (trigger !== "bot") return false;
  return db.prepare(
    `SELECT 1 FROM messages m LEFT JOIN turns source ON source.id = json_extract(m.data, '$.callerTurn')
     WHERE m.turn_id = ? AND m.kind = 'event' AND json_extract(m.data, '$.type') = 'bot-message'
       AND json_extract(m.data, '$.handoff') IS NULL AND (
         (json_extract(m.data, '$.team') IS NOT NULL AND json_extract(m.data, '$.key') LIKE 'reply:%')
         OR source.trigger = 'worker'
         OR EXISTS (SELECT 1 FROM wakes WHERE turn_id = source.id AND kind = 'check-in')
       ) LIMIT 1`,
  ).get(turnId) !== undefined;
}

function botDeliveryNote(db: DatabaseSync, turnId: string): string {
  return privateFinal(db, turnId, "bot")
    ? "This is a background update from another bot. Your final text stays private. Use classify send for a new result, blocker or question, or classify send --quiet for no change."
    : BOT_TURN_NOTE;
}

function silentBotAnswer(db: DatabaseSync, turnId: string, trigger: TurnTrigger, answer: string): boolean {
  if (turnHandedOff(db, turnId) || privateFinal(db, turnId, trigger)) return true;
  if (teamAnswerTurn(db, turnId) && outOfScopeAnswer(answer)) return true;
  const role = teamRoleOf(db, turnId);
  if (role === "read") return !TEAM_FLAG.test(answer);
  if (role === "work") return quietAnswer(answer);
  if (trigger !== "bot" || !quietAnswer(answer)) return false;
  const relayed = db
    .prepare(
      `SELECT 1 FROM messages
       WHERE turn_id = ? AND kind = 'event' AND json_extract(data, '$.handoff.source') IS NOT NULL
       LIMIT 1`,
    )
    .get(turnId);
  return relayed === undefined;
}

function routineNameOf(db: DatabaseSync, routineId: string | null): string | null {
  if (routineId === null) return null;
  const row = db.prepare("SELECT name FROM routines WHERE id = ?").get(routineId);
  return row === undefined ? hookNameOf(db, routineId) : text(row, "name");
}

function attemptsFor(options: EndOptions, row: Row): Attempt[] {
  const stored = attemptsFrom(row);
  if (options.state === "done" && options.entry !== undefined && options.entry !== null && options.label !== undefined && options.label !== null) {
    const answered: Attempt = {
      account: options.entry.account,
      accountLabel: options.label,
      model: options.entry.model,
      outcome: "answered",
      error: null,
    };
    return [...stored, answered];
  }
  if (stored.length > 0) return stored;
  if (options.entry === undefined || options.entry === null || options.label === undefined || options.label === null) return stored;
  const attempt: Attempt = {
    account: options.entry.account,
    accountLabel: options.label,
    model: options.entry.model,
    outcome: "failed",
    error: clipText(options.message ?? "the turn failed"),
  };
  return [attempt];
}

function attemptsFrom(row: Row): Attempt[] {
  const raw = textOrNull(row, "attempts");
  if (raw === null) return [];
  const parsed = JSON.parse(raw) as unknown;
  return Array.isArray(parsed) ? (parsed as Attempt[]) : [];
}

function stepImagesField(value: unknown): readonly StepImage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const images: StepImage[] = [];
  for (const item of value) {
    const parsed = parse(stepImage, item);
    if (!parsed.ok) continue;
    images.push(parsed.value);
    if (images.length >= STEP_IMAGES_MAX) break;
  }
  return images.length === 0 ? undefined : images;
}

function readStep(row: Row): StepData | null {
  const raw = textOrNull(row, "data");
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const data = value as Record<string, unknown>;
    const status = data["status"];
    const stepStatus = status === "running" || status === "done" || status === "failed" || status === "denied" ? status : "failed";
    const extra = recordField(data["extra"]);
    const output = Array.isArray(data["output"]) ? data["output"] : undefined;
    const result = data["result"];
    const kind =
      typeof data["kind"] === "string" && WORK_STEP_KINDS.find((item) => item === data["kind"]) !== undefined
        ? (data["kind"] as StepData["kind"])
        : undefined;
    const purpose =
      typeof data["purpose"] === "string" && data["purpose"].trim().length > 0
        ? data["purpose"].trim().slice(0, STEP_PURPOSE_MAX)
        : undefined;
    const images = stepImagesField(data["images"]);
    return {
      tool: typeof data["tool"] === "string" && data["tool"].length > 0 ? data["tool"] : "tool",
      status: stepStatus,
      summary: typeof data["summary"] === "string" ? data["summary"] : "",
      narration: typeof data["narration"] === "string" && data["narration"].length > 0 ? data["narration"] : null,
      callId: typeof data["callId"] === "string" && data["callId"].length > 0 ? data["callId"] : "call",
      arguments: typeof data["arguments"] === "string" && data["arguments"].length > 0 ? data["arguments"] : "{}",
      ...(extra === null ? {} : { extra }),
      batch: typeof data["batch"] === "string" && data["batch"].length > 0 ? data["batch"] : "batch",
      ...(output === undefined ? {} : { output }),
      ...(typeof result === "string" ? { result } : {}),
      ...(kind === undefined ? {} : { kind }),
      ...(purpose === undefined ? {} : { purpose }),
      ...(images === undefined ? {} : { images }),
    };
  } catch {
    return null;
  }
}

function compactionRequest(
  host: LoopHost,
  active: ActiveTurn,
  account: string,
  model: string,
  signal: AbortSignal,
  reason: CompactRequest["reason"],
  baseSystem?: string,
): CompactRequest {
  const fast = active.backgroundTarget === undefined ? backgroundTarget(host.db) : active.backgroundTarget;
  const system = baseSystem === undefined ? systemFor(host, active) : baseSystem;
  return {
    conversationId: active.conversationId,
    turnId: active.id,
    botId: active.botId,
    ...(host.dataDir === undefined ? {} : { dataDir: host.dataDir }),
    now: host.now,
    account: fast?.account ?? account,
    model: fast?.model ?? model,
    foreground: { account, model },
    db: host.db,
    secrets: host.secrets,
    fetch: host.fetch,
    ...(host.loadProvider === undefined ? {} : { loadProvider: host.loadProvider }),
    signal,
    reason,
    extraTokens: estimateTokens(system ?? ""),
    onFolded: (fold) => {
      inBackground(proposeFromHistory(host, active.botId, fold));
    },
    onFolding: (folding) => {
      setStatus(host, active.id, FOLDING_STATUS, folding);
    },
    ...(host.compactTiming === undefined ? {} : { timing: host.compactTiming }),
  };
}

function systemFor(host: LoopHost, active: ActiveTurn, quickId?: string): string | undefined {
  if (host.dataDir === undefined) return undefined;
  const sources = sessionSources(host.db, host.dataDir, active.botId, active.conversationId, personNameSetting(host.db));
  return systemFrom(host, sources, quickId, pstackForTurn(host, active, quickId !== undefined));
}

function pstackForTurn(host: LoopHost, active: Pick<ActiveTurn, "conversationKind">, quick: boolean): boolean {
  if (host.dataDir === undefined || quick) return false;
  if (active.conversationKind === "worker" || active.conversationKind === "quick") return false;
  return pstackGuidanceAvailable(host.dataDir);
}

function systemFrom(
  host: LoopHost,
  sources: TurnSources | null,
  quickId?: string,
  pstack = false,
): string | undefined {
  if (host.dataDir === undefined || sources === null) return undefined;
  const composed = composeSystem({
    ...sources,
    ...(pstack ? { pstackGuidance: true } : {}),
    ...(quickId === undefined ? {} : { commands: QUICK_COMMANDS_TEXT, notes: false }),
    connections: connectionLines(host.db),
  });
  if (quickId === undefined) return composed.length === 0 ? undefined : composed;
  return [composed, quickSystemExtra(host.db, host.dataDir, quickId)].filter((part) => part.length > 0).join("\n\n");
}

function reactionLines(host: LoopHost, active: ActiveTurn): readonly string[] {
  const row = host.db.prepare("SELECT started_at FROM turns WHERE id = ?").get(active.id);
  if (row === undefined) return [];
  return userReactionLines(host.db, active.conversationId, text(row, "started_at"));
}

function toolsFor(host: LoopHost, last: boolean, quick: boolean): readonly ModelTool[] | undefined {
  if (last) return undefined;
  const all = host.tools ?? MODEL_TOOLS;
  const tools = quick ? quickTools(all) : all;
  return tools.length > 0 ? tools : undefined;
}

function isFailureStop(stop: Extract<ModelEvent, { type: "done" }>["stop"]): boolean {
  return stop === "refusal" || stop === "content_filter" || stop === "context_window" || stop === "error";
}

function plainFailure(error: unknown): FailureClass {
  const message = error instanceof MethodError ? error.message : error instanceof Error ? error.message : "the turn failed";
  return { failure: "network", action: "retry", retryAfterSeconds: null, message: clipText(message) };
}

function triggerFrom(value: string): TurnTrigger {
  if (
    value === "user" ||
    value === "worker" ||
    value === "bot" ||
    value === "routine" ||
    value === "retry" ||
    value === "connect" ||
    value === "wake" ||
    value === "resume" ||
    value === "worker-stream"
  ) {
    return value;
  }
  throw new Error(`unknown turn trigger ${value}`);
}

function recordField(value: unknown): Readonly<Record<string, unknown>> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function controllerMap(db: DatabaseSync): Map<string, AbortController> {
  const map = controllers.get(db) ?? new Map<string, AbortController>();
  if (!controllers.has(db)) controllers.set(db, map);
  return map;
}

function controllerFor(db: DatabaseSync, turnId: string): AbortController | undefined {
  return controllers.get(db)?.get(turnId);
}

function alreadyStopped(db: DatabaseSync, key: string): boolean {
  const keys = stopKeys.get(db) ?? new Set<string>();
  if (!stopKeys.has(db)) stopKeys.set(db, keys);
  if (keys.has(key)) return true;
  keys.add(key);
  return false;
}

function nowIso(host: LoopHost): string {
  return host.now().toISOString();
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}
