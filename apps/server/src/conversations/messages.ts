import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ARTIFACT_FILE_LIMIT,
  array,
  artifactFile,
  attempt,
  chainEntry,
  id as messageId,
  CONNECTION_STATES,
  message,
  messageComment,
  MESSAGE_COMMENTS_MAX,
  parse,
  turn,
  STEP_IMAGES_MAX,
  STEP_PURPOSE_MAX,
  WORK_STEP_KINDS,
  stepImage,
  type ArtifactFile,
  type Attempt,
  type Attachment,
  type ChainEntry,
  type Choice,
  type ConnectionState,
  designCard,
  type DesignCard,
  type RunCard,
  type SecretCard,
  type SoulEvent,
  type HandoffRoute,
  handoffRoute,
  secretCard,
  type StepImage,
  soulEvent,
  teamMemoryEvent,
  teamRoutingEvent,
  teamTag,
  teamPlan,
  teamRoute,
  voiceCallRecap,
  type VoiceCallRecap,
  type TeamMemoryEvent,
  type TeamRoutingEvent,
  type TeamPlan,
  type TeamRoute,
  type Message,
  type MessageComment,
  type Result,
  type Schema,
  type Turn,
  WEB_SEARCH_SUGGESTIONS_MAX,
  type WorkStepKind,
} from "@chaeyn/classify-protocol";
import { appendEvent, newestSeq, withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { readExchange } from "../bots/exchange.js";
import { choiceOf } from "./choice.js";
import { readHandoffBrief, readHandoffLink } from "./handoff-fields.js";
import { runOf } from "./run-card.js";
import { routedText, storedRoute } from "./route-state.js";
import { liveCardText, livePartial } from "../loop/partials.js";
import { recountUnread } from "./read.js";
import { readTurnUsage } from "../usage/model-usage.js";
import { redactTokenArgumentsJson, redactTokenText } from "../tools/token-args.js";
import { deriveOnBotAnswer, deriveOnPersonMessage } from "./reply-learning.js";

export const PAGE_LIMIT = 50;

const PARSED_CACHE_CONVERSATIONS = 8;
const PARSED_CACHE_ROWS = 2000;
const PARSED_CACHE_BYTES = 4 * 1024 * 1024;
const PARSED_ROW_BYTES_PER_CHAR = 3;
const PARSED_ROW_OVERHEAD_BYTES = 256;
const ROW_COLUMNS = [
  "id",
  "conversation_id",
  "seq",
  "kind",
  "author_bot_id",
  "text",
  "data",
  "turn_id",
  "replaced_by",
  "created_at",
  "team",
  "answer_post",
] as const;

interface CachedRow {
  readonly stamp: string;
  readonly stored: StoredMessage;
  readonly bytes: number;
}

interface ParsedCache {
  readonly conversations: Map<string, Map<string, CachedRow>>;
  rows: number;
  bytes: number;
}

const parsedRows = new WeakMap<DatabaseSync, ParsedCache>();

const MESSAGE_FIELDS = "id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, replaced_by, created_at";

const MESSAGE_COLUMNS = `${MESSAGE_FIELDS}, (SELECT team FROM turns WHERE turns.id = messages.turn_id) AS team`;

const TURN_COLUMNS = `id, conversation_id, trigger, status, queued, status_text, started_at, ended_at,
  attempts, error, partial_message_id, partial_text`;

export const DELIVERED_ELSEWHERE = `EXISTS (
  SELECT 1 FROM turns other
  WHERE other.id <> turns.id AND other.queued = 0
    AND (json_extract(other.team, '$.post') = COALESCE(json_extract(turns.team, '$.post'), messages.id)
      OR other.id = (SELECT post.turn_id FROM messages post WHERE post.id = COALESCE(json_extract(turns.team, '$.post'), messages.id))))`;
const QUEUED_HIDDEN = ` AND NOT EXISTS (SELECT 1 FROM turns WHERE turns.id = messages.turn_id AND turns.status = 'running' AND turns.queued = 1 AND turns.trigger = 'user' AND messages.kind = 'user' AND NOT ${DELIVERED_ELSEWHERE})`;

const STEP_STATUSES = ["running", "done", "failed", "denied"] as const;
type StepStatus = (typeof STEP_STATUSES)[number];

export interface StepData {
  readonly tool: string;
  readonly status: StepStatus;
  readonly summary: string;
  readonly narration: string | null;
  readonly callId: string;
  readonly arguments: string;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly batch: string;
  readonly output?: readonly unknown[];
  readonly result?: string;
  readonly worker?: string;
  readonly suggestions?: string;
  readonly kind?: WorkStepKind;
  readonly purpose?: string;
  readonly images?: readonly StepImage[];
}

export interface StoredMessage {
  readonly message: Message;
  readonly output: readonly unknown[] | null;
  readonly step: StepData | null;
  readonly recall?: string;
  readonly reactions?: string;
  readonly teamAuthor?: string;
  readonly teamThread?: string;
  readonly answerPost?: true;
  readonly turnPrompt?: boolean;
}

export interface NewMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly kind: "user" | "assistant" | "step" | "event" | "card" | "progress" | "file" | "connect";
  readonly authorBotId: string | null;
  readonly turnId: string | null;
  readonly text: string;
  readonly data: unknown;
  readonly createdAt: string;
  readonly unread: boolean;
}

export function insertMessage(db: DatabaseSync, input: NewMessage): Message {
  const seq = nextSeq(db, input.conversationId);
  db.prepare(
    `INSERT INTO messages (
      id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, replaced_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    input.id,
    input.conversationId,
    seq,
    input.kind,
    input.authorBotId,
    input.text,
    JSON.stringify(input.data),
    input.turnId,
    input.createdAt,
  );
  if (input.kind === "user" && input.authorBotId === null) {
    deriveOnPersonMessage(db, { id: input.id, conversationId: input.conversationId, seq, text: input.text });
  } else if (input.kind === "assistant") {
    deriveOnBotAnswer(db, { conversationId: input.conversationId, seq });
  }
  if (input.unread) recountUnread(db, input.conversationId);
  if (input.kind !== "step") appendEvent(db, { type: "conversation", ref: input.conversationId, createdAt: input.createdAt });
  const stored = readProtocolMessage(db, input.id);
  if (stored === null) throw new Error("message insert did not return a row");
  return stored;
}

export function placeQueuedMessage(db: DatabaseSync, turnId: string, now: string): void {
  const row = db
    .prepare(
      `SELECT messages.id, messages.conversation_id, messages.created_at, ${DELIVERED_ELSEWHERE} AS shared
       FROM messages JOIN turns ON turns.id = messages.turn_id
       WHERE messages.turn_id = ? AND messages.kind = 'user' AND messages.replaced_by IS NULL
       ORDER BY messages.seq ASC LIMIT 1`,
    )
    .get(turnId);
  if (row === undefined) return;
  const conversationId = text(row, "conversation_id");
  const id = text(row, "id");
  const sentAt = text(row, "created_at");
  const placedAt = int(row, "shared") === 1 ? sentAt : now;
  db.prepare("UPDATE messages SET seq = ?, created_at = ?, data = json_set(COALESCE(data, '{}'), '$.sentAt', COALESCE(json_extract(data, '$.sentAt'), ?)) WHERE id = ?").run(
    nextSeq(db, conversationId),
    placedAt,
    sentAt,
    id,
  );
  appendEvent(db, { type: "message", ref: id, createdAt: now });
  appendEvent(db, { type: "conversation", ref: conversationId, createdAt: now });
}

export function updateStep(db: DatabaseSync, id: string, step: StepData): void {
  const summary = clipText(step.summary);
  db.prepare("UPDATE messages SET text = ?, data = ? WHERE id = ?").run(summary, JSON.stringify({ ...step, summary }), id);
}

export function readProtocolMessage(db: DatabaseSync, id: string): Message | null {
  const row = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`).get(id);
  return row === undefined ? null : toMessage(row);
}

export const QUEUE_ORDER = "COALESCE(turns.queue_order, turns.rowid) ASC, turns.rowid ASC";

export function readProtocolTurn(db: DatabaseSync, id: string): Turn | null {
  const row = db.prepare(`SELECT ${TURN_COLUMNS} FROM turns WHERE id = ?`).get(id);
  if (row === undefined) return null;
  const value = withLivePartial(toTurn(row));
  const place = value.state === "queued" ? queuePlace(db, id) : null;
  return place === null ? value : { ...value, position: place.position };
}

function withLivePartial(value: Turn): Turn {
  if (value.state !== "running" || value.partial === null) return value;
  const held = livePartial(value.id);
  return held === null ? value : { ...value, partial: held };
}

export function queuePlace(db: DatabaseSync, turnId: string): { readonly position: number; readonly behind?: string } | null {
  const rows = db
    .prepare(
      `SELECT id, queued FROM turns
       WHERE conversation_id = (SELECT conversation_id FROM turns WHERE id = ?)
         AND status = 'running' AND trigger != 'routine'
       ORDER BY queued ASC, ${QUEUE_ORDER}`,
    )
    .all(turnId);
  const index = rows.findIndex((row) => text(row, "id") === turnId);
  const target = rows[index];
  if (target === undefined || int(target, "queued") === 0) return null;
  const running = rows.filter((row) => int(row, "queued") === 0).length;
  const ahead = rows[index - 1];
  return { position: index - running + 1, ...(ahead === undefined ? {} : { behind: text(ahead, "id") }) };
}

export function listStoredMessages(db: DatabaseSync, conversationId: string, afterSeq: number | null = null): StoredMessage[] {
  const rows = db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS},
         CASE WHEN kind = 'user' THEN EXISTS (
           SELECT 1 FROM turns t WHERE t.id = messages.turn_id AND t.trigger = 'user'
             AND t.team_post_id IS NOT NULL AND t.plan_step IS NULL
             AND coalesce(json_extract(t.team, '$.role'), 'answer') = 'answer'
         ) END AS answer_post
       FROM messages
       WHERE conversation_id = ? AND seq > ? AND replaced_by IS NULL${QUEUED_HIDDEN}
         AND (json_extract(data, '$.teamPost') IS NULL OR json_extract(data, '$.leaderRead') = 1)
       ORDER BY seq ASC`,
    )
    .all(conversationId, afterSeq ?? 0);
  const state = parsedCache(db);
  const cache = conversationCache(state, conversationId);
  const uncached = Math.max(0, rows.length - PARSED_CACHE_ROWS);
  return rows.map((row, index) => (index < uncached ? toStored(row) : cachedStored(state, cache, row)));
}

function parsedCache(db: DatabaseSync): ParsedCache {
  let state = parsedRows.get(db);
  if (state === undefined) {
    state = { conversations: new Map(), rows: 0, bytes: 0 };
    parsedRows.set(db, state);
  }
  return state;
}

function conversationCache(state: ParsedCache, conversationId: string): Map<string, CachedRow> {
  const conversations = state.conversations;
  let cache = conversations.get(conversationId);
  if (cache === undefined) cache = new Map<string, CachedRow>();
  conversations.delete(conversationId);
  conversations.set(conversationId, cache);
  while (conversations.size > PARSED_CACHE_CONVERSATIONS) {
    const oldest = conversations.keys().next().value;
    if (oldest === undefined) break;
    const dropped = conversations.get(oldest);
    conversations.delete(oldest);
    if (dropped === undefined) continue;
    for (const entry of dropped.values()) {
      state.rows -= 1;
      state.bytes -= entry.bytes;
    }
  }
  return cache;
}

function cachedRowBytes(raw: readonly unknown[]): number {
  let chars = 0;
  for (const value of raw) {
    if (typeof value === "string") chars += value.length;
  }
  return PARSED_ROW_OVERHEAD_BYTES + chars * PARSED_ROW_BYTES_PER_CHAR;
}

function cachedStored(state: ParsedCache, cache: Map<string, CachedRow>, row: Row): StoredMessage {
  const id = text(row, "id");
  const raw = ROW_COLUMNS.map((column) => row[column]);
  const cached = cache.get(id);
  const stamp = rawStamp(raw);
  if (cached !== undefined && cached.stamp === stamp) return cached.stored;
  if (cached !== undefined) {
    cache.delete(id);
    state.rows -= 1;
    state.bytes -= cached.bytes;
  }
  const stored = toStored(row);
  const bytes = cachedRowBytes(raw);
  if (bytes > PARSED_CACHE_BYTES) {
    if (cache.size === 0) state.conversations.delete(text(row, "conversation_id"));
    return stored;
  }
  cache.set(id, { stamp, stored, bytes });
  state.rows += 1;
  state.bytes += bytes;
  trimRows(state);
  return stored;
}

function rawStamp(raw: readonly unknown[]): string {
  const hash = createHash("sha256");
  for (const value of raw) {
    if (typeof value === "string") {
      hash.update(`s${String(value.length)}:`);
      hash.update(value);
    } else {
      hash.update(`o${String(value)};`);
    }
  }
  return hash.digest("hex");
}

function trimRows(state: ParsedCache): void {
  while (state.rows > PARSED_CACHE_ROWS || state.bytes > PARSED_CACHE_BYTES) {
    const oldest = state.conversations.keys().next().value;
    if (oldest === undefined) break;
    const cache = state.conversations.get(oldest);
    const id = cache?.keys().next().value;
    if (cache === undefined || id === undefined) {
      state.conversations.delete(oldest);
      continue;
    }
    const entry = cache.get(id);
    cache.delete(id);
    state.rows -= 1;
    state.bytes -= entry?.bytes ?? 0;
    if (cache.size === 0) state.conversations.delete(oldest);
  }
}

export interface ReadPage {
  readonly eventSeq: number;
  readonly messages: Message[];
  readonly reactions?: NonNullable<Result<"conversation.read">["reactions"]>;
  readonly turns: Turn[];
  readonly more: boolean;
}

export const CONVERSATION_PAGE_NEWEST_SQL = `SELECT ${MESSAGE_FIELDS}, team FROM (
  SELECT ${MESSAGE_COLUMNS} FROM messages
  WHERE conversation_id = ? AND COALESCE(json_extract(data, '$.turnPrompt'), 0) = 0${QUEUED_HIDDEN}
  ORDER BY seq DESC
  LIMIT ?
) ORDER BY seq ASC`;

export const CONVERSATION_PAGE_BEFORE_SQL = `SELECT ${MESSAGE_FIELDS}, team FROM (
  SELECT ${MESSAGE_COLUMNS} FROM messages
  WHERE conversation_id = ? AND seq < ? AND COALESCE(json_extract(data, '$.turnPrompt'), 0) = 0${QUEUED_HIDDEN}
  ORDER BY seq DESC
  LIMIT ?
) ORDER BY seq ASC`;

export function readConversationPage(
  db: DatabaseSync,
  params: { readonly conversation: string; readonly before?: number; readonly limit?: number },
  forBot = false,
): ReadPage {
  return withTransaction(db, () => {
    const exists = db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(params.conversation);
    if (exists === undefined) throw new MethodError("not_found", `no conversation ${params.conversation}`);
    const eventSeq = newestSeq(db);
    const limit = pageLimit(params.limit);
    const before = params.before;
    const rows =
      before === undefined
        ? db.prepare(CONVERSATION_PAGE_NEWEST_SQL).all(params.conversation, limit)
        : db.prepare(CONVERSATION_PAGE_BEFORE_SQL).all(params.conversation, before, limit);
    const messages = rows.map((row) => (forBot ? toModelMessage(row) : toMessage(row)));
    const oldest = messages[0]?.seq;
    const more =
      oldest === undefined
        ? false
        : db.prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND seq < ? LIMIT 1").get(params.conversation, oldest) !==
          undefined;
    const page = { eventSeq, messages, turns: turnsFor(db, params.conversation, messages), more };
    if (forBot) return page;
    const reactions = db
      .prepare(
        `SELECT message_id, actor, emoji FROM reactions
         WHERE removed_at IS NULL AND message_id IN (SELECT value FROM json_each(?))
         ORDER BY created_at, id`,
      )
      .all(JSON.stringify(messages.map((item) => item.id)))
      .map((row) => ({
        message: text(row, "message_id"),
        bot: text(row, "actor") === "user" ? null : text(row, "actor"),
        emoji: text(row, "emoji"),
      }));
    return { ...page, reactions };
  });
}

function turnsFor(db: DatabaseSync, conversationId: string, messages: readonly Message[]): Turn[] {
  const ids = new Set<string>();
  for (const item of messages) {
    if (item.turn !== null) ids.add(item.turn);
  }
  const running = db
    .prepare(
      `SELECT id FROM turns
       WHERE conversation_id = ? AND status = 'running'
         AND (partial_text IS NOT NULL OR EXISTS (
           SELECT 1 FROM messages WHERE messages.turn_id = turns.id
         ))`,
    )
    .all(conversationId);
  for (const row of running) ids.add(text(row, "id"));
  const turns: Turn[] = [];
  for (const id of ids) {
    const item = readProtocolTurn(db, id);
    if (item !== null) turns.push({ ...item, usage: readTurnUsage(db, id) });
  }
  turns.sort((left, right) => {
    if (left.startedAt !== right.startedAt) return left.startedAt < right.startedAt ? -1 : 1;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return turns;
}

function nextSeq(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT coalesce(max(seq), 0) AS seq FROM messages WHERE conversation_id = ?").get(conversationId);
  const seq = row?.seq;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) throw new Error("message seq is not an integer");
  return seq + 1;
}

function pageLimit(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value) || value < 1) return PAGE_LIMIT;
  if (value > 500) return 500;
  return value;
}

function toStored(row: Row): StoredMessage {
  const protocol = toModelMessage(row);
  const data = parseData(row);
  if (protocol.kind === "step") {
    return { message: protocol, output: null, step: stepData(data) };
  }
  const output = protocol.kind === "assistant" ? arrayOrNull(data["output"]) : null;
  if (protocol.kind !== "user") {
    const recall = data["recall"];
    return {
      message: protocol,
      output,
      step: null,
      ...(data["turnPrompt"] === true ? { turnPrompt: true } : {}),
      ...(typeof recall === "string" && recall.length > 0 ? { recall } : {}),
    };
  }
  const storedMessage =
    data["leaderRead"] === true
      ? {
          ...protocol,
          text: typeof data["leaderReadText"] === "string" ? data["leaderReadText"] : protocol.text,
          team: { conversation: protocol.conversation, post: protocol.id, role: "read" as const },
        }
      : protocol;
  const recall = data["recall"];
  const reactions = data["reactions"];
  const teamAuthor = data["teamAuthor"];
  const teamThread = data["teamThread"];
  return {
    message: storedMessage,
    output,
    step: null,
    ...(row["answer_post"] === 1 && data["leaderRead"] !== true ? { answerPost: true as const } : {}),
    ...(typeof recall === "string" && recall.length > 0 ? { recall } : {}),
    ...(typeof reactions === "string" && reactions.length > 0 ? { reactions } : {}),
    ...(typeof teamAuthor === "string" && teamAuthor.length > 0 ? { teamAuthor } : {}),
    ...(typeof teamThread === "string" && teamThread.length > 0 ? { teamThread } : {}),
  };
}

function toModelMessage(row: Row): Message {
  const message = toMessage(row);
  if (message.kind !== "user") return message;
  const route = storedRoute(parseData(row)["route"]);
  return route === null ? message : { ...message, text: routedText(message.text, route) };
}

function toMessage(row: Row): Message {
  const kind = text(row, "kind");
  const common = {
    id: text(row, "id"),
    conversation: text(row, "conversation_id"),
    seq: int(row, "seq"),
    turn: textOrNull(row, "turn_id"),
    createdAt: text(row, "created_at"),
    replaced: textOrNull(row, "replaced_by") !== null,
  };
  const body = textOrNull(row, "text") ?? "";
  const data = parseData(row);
  let value: Message;
  switch (kind) {
    case "user": {
      const replyTo = stringOrNull(data["replyTo"]);
      const comments = commentsOf(data["comments"]);
      value = {
        ...common,
        kind: "user",
        text: body,
        attachments: attachmentsOf(data["attachments"]),
        ...(replyTo === null ? {} : { replyTo }),
        ...(comments.length === 0 ? {} : { comments }),
        ...(parse(teamRoute, data["teamRoute"]).ok ? { teamRoute: data["teamRoute"] as TeamRoute } : {}),
        ...(parse(teamPlan, data["teamPlan"]).ok ? { teamPlan: data["teamPlan"] as TeamPlan } : {}),
        ...(data["planInput"] === true ? { planInput: true } : {}),
        ...withRunResult(data["runResult"]),
      };
      break;
    }
    case "assistant":
    case "progress":
    case "file":
      value = {
        ...common,
        kind: "assistant",
        text: body,
        post: postOf(kind === "assistant" ? data["post"] : kind),
        attachments: attachmentsOf(data["attachments"]),
        model: modelOf(data["model"]),
        ...(kind === "assistant" && data["forUser"] === true ? { forUser: true } : {}),
        ...withChoice(kind === "assistant" ? choiceOf(data["choice"]) : null),
        ...withDesign(kind === "assistant" ? designOf(data["design"]) : null),
        ...withRun(kind === "assistant" ? runOf(data["run"]) : null),
        ...withSecret(kind === "assistant" ? secretOf(data["secret"]) : null),
        ...withRoutine(kind === "assistant" ? data : {}),
        ...(typeof data["planStep"] === "string" ? { planStep: data["planStep"] } : {}),
        ...withVoiceCall(kind === "assistant" ? voiceCallRecapOf(data["voiceCall"]) : null),
      };
      break;
    case "step": {
      const step = stepData(data);
      value = {
        ...common,
        kind: "step",
        tool: clipLabel(step.tool),
        status: step.status,
        summary: step.summary,
        narration: step.narration,
        ...(step.worker === undefined ? {} : { worker: step.worker }),
        ...stepFields(step),
        ...(step.suggestions === undefined ? {} : { suggestions: { html: step.suggestions } }),
      };
      break;
    }
    case "event": {
      const brief = readHandoffBrief(data["handoff"]);
      const forUser = data["forUser"] === true;
      const from = idOrNull(data["from"]);
      const to = idOrNull(data["to"]);
      const soul = readSoulEvent(data["soul"]);
      const route = readRouteEvent(data["route"]);
      const teamMemory = readTeamMemoryEvent(data["teamMemory"]);
      const teamRouting = readTeamRoutingEvent(data["teamRouting"]);
      value = {
        ...common,
        kind: "event",
        type: clipLabel(stringField(data, "type", "event")),
        text: body,
        ...(from === null ? {} : { from }),
        ...(to === null ? {} : { to }),
        ...(brief === null ? {} : { handoff: brief }),
        ...(forUser ? { forUser: true } : {}),
        ...(soul === null ? {} : { soul }),
        ...(route === null ? {} : { route }),
        ...(teamMemory === null ? {} : { teamMemory }),
        ...(teamRouting === null ? {} : { teamRouting }),
        ...withRoutine(data),
      };
      break;
    }
    case "card": {
      const routineName = stringOrNull(data["routineName"]);
      const error = cardError(data["error"]);
      const link = readHandoffLink(data["link"]);
      value = {
        ...common,
        kind: "card",
        text: liveCardText(common.id) ?? body,
        routine: stringOrNull(data["routine"]),
        ...(routineName === null ? {} : { routineName }),
        ...(error === null ? {} : { error }),
        ...(link === null ? {} : { link }),
      };
      break;
    }
    case "connect":
      value = {
        ...common,
        kind: "connect",
        text: body,
        plugin: stringOrNull(data["plugin"]),
        connector: stringOrNull(data["connector"]),
        label: stringOrNull(data["label"]),
        reason: connectReason(data["reason"]),
        state: connectState(data["state"]),
      };
      break;
    default:
      throw new Error(`unknown message kind ${kind}`);
  }
  return check(message, withTeam(withExchange(value, data), row, data), "message");
}

function withTeam(value: Message, row: Row, data: Readonly<Record<string, unknown>>): Message {
  if (data["teamPost"] === true) return { ...value, team: { conversation: value.conversation, post: value.id } };
  const stored = textOrNull(row, "team");
  if (stored !== null) return { ...value, team: check(teamTag, JSON.parse(stored), "team") };
  return data["team"] === undefined ? value : { ...value, team: check(teamTag, data["team"], "team") };
}

function stepFields(step: StepData): {
  arguments?: string;
  result?: string;
  stepKind?: WorkStepKind;
  purpose?: string;
  images?: readonly StepImage[];
} {
  const raw = step.arguments.trim();
  const connector = isConnectorCall(step.tool);
  const args = connector ? redactTokenArgumentsJson(raw).trim() : raw;
  const stored = step.result?.trim() ?? "";
  const result = connector ? redactTokenText(stored).trim() : stored;
  const purpose = step.purpose?.trim() ?? "";
  return {
    ...(args.length > 0 && args !== "{}" ? { arguments: clipText(args) } : {}),
    ...(result.length > 0 ? { result: clipText(result) } : {}),
    ...(step.kind === undefined ? {} : { stepKind: step.kind }),
    ...(purpose.length > 0 ? { purpose: purpose.slice(0, STEP_PURPOSE_MAX) } : {}),
    ...(step.images === undefined || step.images.length === 0 ? {} : { images: step.images.slice(0, STEP_IMAGES_MAX) }),
  };
}

function isConnectorCall(tool: string): boolean {
  return tool === "connector_call" || tool === "mcp__maru__connector_call" || tool === "mcp.maru.connector_call";
}

function withExchange(value: Message, data: Readonly<Record<string, unknown>>): Message {
  const found = readExchange(data["exchange"]);
  return found === null ? value : { ...value, exchange: found };
}

function toTurn(row: Row): Turn {
  const status = text(row, "status");
  const queued = int(row, "queued") === 1;
  const state = queued && status === "running" ? "queued" : status;
  const partialId = textOrNull(row, "partial_message_id");
  const partialText = textOrNull(row, "partial_text");
  const attempts = attemptsOf(json(row, "attempts"));
  const value: Turn = {
    id: text(row, "id"),
    conversation: text(row, "conversation_id"),
    trigger: triggerOf(text(row, "trigger")),
    state: stateOf(state),
    status: textOrNull(row, "status_text"),
    attempts,
    partial: partialId !== null && partialText !== null ? { message: partialId, text: partialText } : null,
    startedAt: text(row, "started_at"),
    endedAt: textOrNull(row, "ended_at"),
  };
  return check(turn, value, "turn");
}

function attemptsOf(value: unknown): Attempt[] {
  if (!Array.isArray(value)) throw new Error("stored attempts are not an array");
  return value.map((item) => check(attempt, item, "attempt"));
}

function stepData(data: Readonly<Record<string, unknown>>): StepData {
  const status = data["status"];
  const stepStatus: StepStatus = STEP_STATUSES.find((item) => item === status) ?? "failed";
  const extra = recordOrNull(data["extra"]);
  const output = arrayOrNull(data["output"]);
  const result = data["result"];
  const worker = stringOrNull(data["worker"]);
  const suggestions = stringOrNull(data["suggestions"]);
  const kind = workStepKindOf(data["kind"]);
  const purpose = purposeOf(data["purpose"]);
  const images = stepImagesOf(data["images"]);
  return {
    tool: stringField(data, "tool", "tool"),
    status: stepStatus,
    summary: typeof data["summary"] === "string" ? data["summary"] : "",
    narration: typeof data["narration"] === "string" && data["narration"].length > 0 ? data["narration"] : null,
    callId: stringField(data, "callId", "call"),
    arguments: typeof data["arguments"] === "string" && data["arguments"].length > 0 ? data["arguments"] : "{}",
    ...(extra === null ? {} : { extra }),
    batch: stringField(data, "batch", "batch"),
    ...(output === null ? {} : { output }),
    ...(typeof result === "string" ? { result } : {}),
    ...(worker === null ? {} : { worker }),
    ...(suggestions === null || suggestions.length === 0 || suggestions.length > WEB_SEARCH_SUGGESTIONS_MAX ? {} : { suggestions }),
    ...(kind === undefined ? {} : { kind }),
    ...(purpose === undefined ? {} : { purpose }),
    ...(images === undefined ? {} : { images }),
  };
}

function workStepKindOf(value: unknown): WorkStepKind | undefined {
  return WORK_STEP_KINDS.find((kind) => kind === value);
}

function purposeOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, STEP_PURPOSE_MAX);
}

function stepImagesOf(value: unknown): readonly StepImage[] | undefined {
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

function parseData(row: Row): Record<string, unknown> {
  const raw = textOrNull(row, "data");
  if (raw === null) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new Error(`stored message ${text(row, "id")} data is not JSON`);
  }
  return recordOrNull(value) ?? {};
}

function attachmentsOf(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];
  const attachments: Attachment[] = [];
  for (const item of value) {
    const record = recordOrNull(item);
    if (record === null) continue;
    const media = record["media"];
    const name = record["name"];
    const type = record["type"];
    const size = record["size"];
    if (typeof media !== "string" || typeof name !== "string" || typeof type !== "string" || typeof size !== "number") continue;
    const files = filesOf(record);
    const document = record["document"];
    const base = files === undefined ? { media, name, type, size } : { media, name, type, size, files };
    attachments.push(typeof document === "string" ? { ...base, document } : base);
  }
  return attachments;
}

export function commentsOf(value: unknown): MessageComment[] {
  if (!Array.isArray(value)) return [];
  const comments: MessageComment[] = [];
  for (const item of value) {
    const parsed = parse(messageComment, item);
    if (!parsed.ok) continue;
    comments.push(parsed.value);
    if (comments.length >= MESSAGE_COMMENTS_MAX) break;
  }
  return comments;
}

function filesOf(record: Readonly<Record<string, unknown>>): readonly ArtifactFile[] | undefined {
  if (!Object.hasOwn(record, "files")) return undefined;
  return check(array(artifactFile, { min: 1, max: ARTIFACT_FILE_LIMIT }), record["files"], "attachment files");
}

function modelOf(value: unknown): ChainEntry | null {
  if (value === null || value === undefined) return null;
  return check(chainEntry, value, "model");
}

function designOf(value: unknown): DesignCard | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(designCard, value);
  return parsed.ok ? parsed.value : null;
}

function withDesign(design: DesignCard | null): { readonly design?: DesignCard } {
  return design === null ? {} : { design };
}

function withChoice(card: Choice | null): { readonly choice?: Choice } {
  return card === null ? {} : { choice: card };
}

function withRun(card: RunCard | null): { readonly run?: RunCard } {
  return card === null ? {} : { run: card };
}

function withRunResult(value: unknown): { readonly runResult?: string } {
  return parse(messageId, value).ok ? { runResult: value as string } : {};
}

function voiceCallRecapOf(value: unknown): VoiceCallRecap | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(voiceCallRecap, value);
  return parsed.ok ? parsed.value : null;
}

function withVoiceCall(recap: VoiceCallRecap | null): { readonly voiceCall?: VoiceCallRecap } {
  return recap === null ? {} : { voiceCall: recap };
}

export function secretOf(value: unknown): SecretCard | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(secretCard, value);
  return parsed.ok ? parsed.value : null;
}

function withSecret(card: SecretCard | null): { readonly secret?: SecretCard } {
  return card === null ? {} : { secret: card };
}

function withRoutine(data: Readonly<Record<string, unknown>>): { routine?: string; routineName?: string } {
  const routine = stringOrNull(data["routine"]);
  if (routine === null) return {};
  const routineName = stringOrNull(data["routineName"]);
  return routineName === null ? { routine } : { routine, routineName };
}

function postOf(value: unknown): "reply" | "progress" | "file" {
  if (value === "progress" || value === "file") return value;
  return "reply";
}

function triggerOf(value: string): Turn["trigger"] {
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

function connectReason(value: unknown): "install" | "sign-in" | "permission" {
  if (value === "install" || value === "sign-in" || value === "permission") return value;
  throw new Error(`unknown connect reason`);
}

function connectState(value: unknown): ConnectionState {
  const found = CONNECTION_STATES.find((state) => state === value);
  if (found === undefined) throw new Error(`unknown connect state`);
  return found;
}

function stateOf(value: string): Turn["state"] {
  if (
    value === "queued" ||
    value === "running" ||
    value === "done" ||
    value === "error" ||
    value === "stopped" ||
    value === "interrupted"
  ) {
    return value;
  }
  throw new Error(`unknown turn state ${value}`);
}

function stringField(data: Readonly<Record<string, unknown>>, key: string, fallback: string): string {
  const value = data[key];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function idOrNull(value: unknown): string | null {
  return parse(messageId, value).ok ? (value as string) : null;
}

function arrayOrNull(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) && value.length > 0 ? value : null;
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function cardError(value: unknown): { readonly code: string; readonly message: string } | null {
  const record = recordOrNull(value);
  if (record === null) return null;
  const code = stringOrNull(record["code"]);
  const message = stringOrNull(record["message"]);
  if (code === null || message === null) return null;
  return { code, message };
}

function check<T>(schema: Schema<T>, value: unknown, label: string): T {
  const parsed = parse(schema, value);
  if (!parsed.ok) {
    const issue = parsed.issues[0];
    throw new Error(
      `stored ${label} does not match the protocol${issue === undefined ? "" : `: ${issue.path} ${issue.message}`}`,
    );
  }
  return parsed.value;
}

export function clipText(value: string): string {
  if (value.length <= 1_000_000) return value;
  return `${value.slice(0, 999_999)}…`;
}

function clipLabel(value: string): string {
  const clipped = value.length <= 200 ? value : value.slice(0, 200);
  return clipped.length > 0 ? clipped : "tool";
}

function readRouteEvent(value: unknown): HandoffRoute | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(handoffRoute, value);
  return parsed.ok ? parsed.value : null;
}

function readSoulEvent(value: unknown): SoulEvent | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(soulEvent, value);
  return parsed.ok ? parsed.value : null;
}

function readTeamMemoryEvent(value: unknown): TeamMemoryEvent | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(teamMemoryEvent, value);
  return parsed.ok ? parsed.value : null;
}

function readTeamRoutingEvent(value: unknown): TeamRoutingEvent | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(teamRoutingEvent, value);
  return parsed.ok ? parsed.value : null;
}

export function storedMessageCacheCount(db: DatabaseSync): number {
  return parsedRows.get(db)?.rows ?? 0;
}

export function storedMessageCacheBytes(db: DatabaseSync): number {
  return parsedRows.get(db)?.bytes ?? 0;
}
