import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { parse, teamTag, type Result, type TeamTag } from "@chaeyn/classify-protocol";
import type { AccountLog } from "../accounts/accounts.js";
import { botMessageName } from "./bot-name.js";
import { readBot } from "../bots/bots.js";
import { exchangeForDelivery } from "../bots/exchange.js";
import {
  EXCHANGE_CAP,
  EXCHANGE_CAP_REASON,
  exchangeTurnCount,
  insertExchangeLimit,
  logSkippedExchange,
} from "../bots/exchange-cap.js";
import { insertMessage, queuePlace } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { onBotTurnEnded, onBotTurnFailed, startTurn, type LoopHost } from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";

type DeliveryHost = LoopHost & { readonly log?: AccountLog };

type BotMessageRequest = {
  readonly caller: Caller;
  readonly bot: string;
  readonly text: string;
  readonly key: string;
  readonly from?: string;
  readonly urgent?: boolean;
};

type HandoffDelivery = {
  readonly source: string;
};

type TeamOrigin = {
  readonly team: string;
  readonly post: string;
  readonly sender: string;
};

type ResolvedBotMessage = {
  readonly senderId: string;
  readonly bot: string;
  readonly text: string;
  readonly key: string;
  readonly handoff?: HandoffDelivery;
  readonly urgent?: boolean;
  readonly origin?: TeamOrigin;
};

type BotMessageInput = BotMessageRequest | ResolvedBotMessage;

type HandoffAnswer = (host: LoopHost, turnId: string, text: string) => boolean;

let handoffAnswer: HandoffAnswer | null = null;

export function onHandoffAnswer(next: HandoffAnswer): void {
  handoffAnswer = next;
}

type BotMessageResult = Result<"bot.message">;

export function deliverBotMessage(host: DeliveryHost, input: BotMessageInput): BotMessageResult {
  const outcome = withTransaction(host.db, () => deliverOnce(host, input));
  if (outcome.skippedExchange !== null) logSkippedExchange(host.log, outcome.skippedExchange);
  return outcome.result;
}

function deliverBotAnswer(host: LoopHost, turnId: string, text: string): void {
  if (handoffAnswer?.(host, turnId, text) === true) return;
  const inbound = botMessageOnTurn(host.db, turnId);
  if (inbound === null) return;
  if (inbound.origin === undefined && inbound.teamTagged) return;
  const senderId = botIdForTurn(host.db, turnId);
  if (senderId === null || readBot(host.db, senderId) === null || readBot(host.db, inbound.from) === null) return;
  deliverBotMessage(host, {
    senderId,
    bot: inbound.from,
    text,
    key: `reply:${turnId}`,
    ...(inbound.origin === undefined ? {} : { origin: inbound.origin }),
  });
}

function deliverBotFailure(host: LoopHost, turnId: string, message: string): void {
  const inbound = botMessageOnTurn(host.db, turnId);
  if (inbound === null || inbound.origin === undefined) return;
  const senderId = botIdForTurn(host.db, turnId);
  if (senderId === null || readBot(host.db, senderId) === null || readBot(host.db, inbound.from) === null) return;
  const row = host.db.prepare("SELECT error FROM turns WHERE id = ?").get(turnId);
  const detail = row === undefined ? message : (textOrNull(row, "error") ?? message);
  deliverBotMessage(host, {
    senderId,
    bot: inbound.from,
    text: `Could not answer: ${detail}`,
    key: `reply:${turnId}`,
    origin: inbound.origin,
  });
}

onBotTurnEnded(deliverBotAnswer);
onBotTurnFailed(deliverBotFailure);

function deliverOnce(host: DeliveryHost, input: BotMessageInput): {
  readonly result: BotMessageResult;
  readonly skippedExchange: string | null;
} {
  const senderId = senderOf(input);
  if (!("senderId" in input) && input.caller.kind === "bot" && !input.key.startsWith("reply:")) {
    const inboundFrom = handoffSender(host.db, input.caller.turnId);
    if (inboundFrom !== null && inboundFrom === input.bot) {
      throw new MethodError("invalid_params", "A handoff cannot mention the sender back.");
    }
  }
  if (input.text.trim().length === 0) throw new MethodError("invalid_params", "a message needs text");
  const sender = readBot(host.db, senderId);
  if (sender === null) throw new MethodError("not_found", `no bot ${senderId}`);
  const recipient = readBot(host.db, input.bot);
  if (recipient === null) throw new MethodError("not_found", `no bot ${input.bot}`);
  if (recipient.id === sender.id) throw new MethodError("invalid_params", "a bot cannot message itself");
  const existing = messageForKey(host.db, input.key);
  if (existing !== null) return { result: existing, skippedExchange: null };
  const origin = "senderId" in input ? input.origin : originForCaller(host.db, input);
  const reply = input.key.startsWith("reply:");
  const team = origin === undefined ? undefined : { conversation: origin.team, post: origin.post };
  const conversationId = reply && origin !== undefined ? origin.sender : mainConversation(host.db, recipient.id);
  const target = host.db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(conversationId);
  if (target === undefined) throw new MethodError("not_found", `no conversation ${conversationId}`);
  const messageId = randomUUID();
  const relay = "handoff" in input ? input.handoff : undefined;
  const body = messageText(sender.name, relay === undefined ? input.text : `For the user\n${input.text}`);
  const createdAt = host.now().toISOString();
  const marked = exchangeForDelivery(host.db, input.key, sender.id, recipient.id);
  const count = exchangeTurnCount(host.db, marked.id);
  insertMessage(host.db, {
    id: messageId,
    conversationId,
    kind: "event",
    authorBotId: sender.id,
    turnId: null,
    text: body,
    data: {
      type: "bot-message",
      from: sender.id,
      key: input.key,
      exchange: marked,
      ...(team === undefined ? {} : { team }),
      ...(origin === undefined || reply ? {} : { teamOrigin: origin }),
      ...(relay === undefined ? {} : { forUser: true, handoff: { source: relay.source, reply: null } }),
      ...(input.urgent === true ? { urgent: true } : {}),
    },
    createdAt,
    unread: false,
  });
  let turn: string | null = null;
  if (count < EXCHANGE_CAP) {
    turn = startTurn(host, {
      conversationId,
      trigger: "bot",
      prompt: body,
      interrupt: input.urgent === true,
      ...(team === undefined || origin === undefined ? {} : { team, teamPostId: origin.post }),
    }).turn;
    host.db.prepare("UPDATE messages SET turn_id = ? WHERE id = ?").run(turn, messageId);
  } else {
    insertExchangeLimit(host.db, conversationId, createdAt);
  }
  appendEvent(host.db, { type: "message", ref: messageId, createdAt });
  return { result: deliveryState(host.db, messageId, turn), skippedExchange: turn === null ? marked.id : null };
}

function deliveryState(db: DatabaseSync, message: string, turn: string | null): BotMessageResult {
  if (turn === null) return { message, turn, state: "refused", reason: EXCHANGE_CAP_REASON };
  const place = queuePlace(db, turn);
  if (place === null) return { message, turn, state: "started" };
  return { message, turn, state: "queued", ...place };
}

function senderOf(input: BotMessageInput): string {
  if ("senderId" in input) return input.senderId;
  if (input.caller.kind === "bot") {
    if (input.from !== undefined && input.from !== input.caller.botId) {
      throw new MethodError("forbidden", "a bot cannot post as another");
    }
    return input.caller.botId;
  }
  if (input.from === undefined) throw new MethodError("invalid_params", "a message needs a sending bot");
  return input.from;
}

function messageText(name: string, body: string): string {
  return `Message from ${botMessageName(name)}\n${body}`;
}

function messageForKey(db: DatabaseSync, key: string): BotMessageResult | null {
  const row = db
    .prepare(
      `SELECT id, turn_id FROM messages
       WHERE kind = 'event' AND json_extract(data, '$.type') = 'bot-message' AND json_extract(data, '$.key') = ?
       ORDER BY rowid ASC
       LIMIT 1`,
    )
    .get(key);
  if (row === undefined) return null;
  return deliveryState(db, text(row, "id"), textOrNull(row, "turn_id"));
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new MethodError("not_found", `no main conversation for ${botId}`);
  return text(row, "id");
}

function botIdForTurn(db: DatabaseSync, turnId: string): string | null {
  const row = db
    .prepare(
      `SELECT c.bot_id AS bot_id FROM turns t
       JOIN conversations c ON c.id = t.conversation_id
       WHERE t.id = ?`,
    )
    .get(turnId);
  if (row === undefined) return null;
  return text(row, "bot_id");
}

function handoffSender(db: DatabaseSync, turnId: string): string | null {
  const rows = db.prepare("SELECT data FROM messages WHERE turn_id = ? AND kind = 'event'").all(turnId);
  for (const row of rows) {
    const data = recordOf(text(row, "data"));
    if (data["type"] !== "bot-message") continue;
    const relay = recordOrNull(data["handoff"]);
    if (relay === null || typeof relay["source"] !== "string") continue;
    const from = data["from"];
    if (typeof from === "string" && from.length > 0) return from;
  }
  return null;
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function botMessageOnTurn(
  db: DatabaseSync,
  turnId: string,
): { readonly from: string; readonly origin: TeamOrigin | undefined; readonly teamTagged: boolean } | null {
  const rows = db.prepare("SELECT data FROM messages WHERE turn_id = ? AND kind = 'event'").all(turnId);
  for (const row of rows) {
    const data = recordOf(text(row, "data"));
    if (data["type"] !== "bot-message") continue;
    const from = data["from"];
    if (typeof from !== "string" || from.length === 0) continue;
    return { from, origin: readTeamOrigin(data["teamOrigin"]), teamTagged: data["team"] !== undefined };
  }
  return null;
}

function originForCaller(db: DatabaseSync, input: BotMessageInput): TeamOrigin | undefined {
  if ("senderId" in input || input.caller.kind !== "bot") return undefined;
  const row = db
    .prepare(
      `SELECT turns.conversation_id AS conversation_id, turns.team AS team, turns.team_post_id AS team_post_id,
              conversations.kind AS kind, conversations.team_id AS team_id
       FROM turns JOIN conversations ON conversations.id = turns.conversation_id
       WHERE turns.id = ?`,
    )
    .get(input.caller.turnId);
  if (row === undefined) return undefined;
  const kind = text(row, "kind");
  const sender = text(row, "conversation_id");
  const tag = parseTeamTag(textOrNull(row, "team"));
  const team = kind === "seat" ? textOrNull(row, "team_id") : (tag?.conversation ?? (kind === "team" ? sender : null));
  const post = textOrNull(row, "team_post_id") ?? tag?.post ?? null;
  if (team === null || post === null) return undefined;
  return { team, post, sender };
}

function parseTeamTag(value: string | null): TeamTag | null {
  if (value === null) return null;
  const parsed = parse(teamTag, JSON.parse(value));
  return parsed.ok ? parsed.value : null;
}

function readTeamOrigin(value: unknown): TeamOrigin | undefined {
  const record = recordOrNull(value);
  if (record === null) return undefined;
  const team = record["team"];
  const post = record["post"];
  const sender = record["sender"];
  if (typeof team !== "string" || team.length === 0) return undefined;
  if (typeof post !== "string" || post.length === 0) return undefined;
  if (typeof sender !== "string" || sender.length === 0) return undefined;
  return { team, post, sender };
}

function recordOf(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("stored bot message data is not an object");
  }
  return parsed as Record<string, unknown>;
}
