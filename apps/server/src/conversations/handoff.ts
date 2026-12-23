import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Result } from "@chaeyn/classify-protocol";
import { deliverBotMessage, onHandoffAnswer } from "../bots/message.js";
import { appendEvent, newestSeq, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import {
  onContextExtra,
  onDirectPost,
  onPartial,
  onTurnSettled,
  type DirectPost,
  type LoopHost,
} from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { namedMembers } from "./teams.js";
import { noteRouteReply, pauseOfferedCards, registerRouting } from "./route.js";
import { clipText, insertMessage } from "./messages.js";
import { handoffCue, readMentioned, skippedText, type MentionedBot } from "./handoff-fields.js";
import { holdCardText, takeCardText } from "../loop/partials.js";

interface ConversationRow {
  readonly botId: string;
  readonly kind: string;
}

interface Relay {
  readonly source: string;
  readonly reply: string | null;
  readonly card: string | null;
}

interface Inbound {
  readonly id: string;
  readonly conversationId: string;
  readonly data: Record<string, unknown>;
  readonly relay: Relay;
}

interface Mentions {
  readonly messageId: string;
  readonly conversationId: string;
  readonly mentioned: readonly MentionedBot[];
}

type HandoffResult = Result<"bot.message">;

let registered = false;

export function registerHandoffs(): void {
  if (registered) return;
  registered = true;
  registerRouting();
  onDirectPost((host, post) => {
    pauseOfferedCards(host, post.conversationId);
    noteMentions(host, post);
  });
  onPartial({
    text(host, turnId, full, piece, saved) {
      mirrorText(host, turnId, full, piece, saved);
    },
    clear(host, turnId) {
      mirrorClear(host, turnId);
    },
    end(db, turnId) {
      mirrorEnd(db, turnId);
    },
  });
  onContextExtra((db, turnId) => cueForTurn(db, turnId));
  onHandoffAnswer((host, turnId, body) => answerHandoff(host, turnId, body));
  onTurnSettled((host, turnId) => {
    settleHandoffs(host, turnId);
  });
}

function noteMentions(host: LoopHost, post: DirectPost): void {
  const conversation = conversationOf(host.db, post.conversationId);
  if (conversation === null || conversation.kind !== "main") return;
  const roster = liveBotsExcept(host.db, conversation.botId);
  const blocked = blockedSenders(host.db, post.conversationId);
  const ids = namedMembers(post.text, roster).filter((id) => !blocked.has(id));
  if (ids.length === 0) return;
  rememberMentioned(
    host.db,
    post.messageId,
    ids.map((id) => ({ id, name: botName(host.db, id) })),
  );
}

export function handOff(host: LoopHost, caller: Caller, ref: string, brief: string, urgent = false): HandoffResult {
  const { mentions, botId } = requireMentioned(host.db, caller, ref);
  if (brief.trim().length === 0) throw new MethodError("invalid_params", "a handoff needs a brief");
  const senderId = caller.kind === "bot" ? caller.botId : "";
  const result = deliverBotMessage(host, {
    senderId,
    bot: botId,
    text: brief,
    key: handoffKey(mentions.messageId, botId),
    handoff: { source: mentions.conversationId },
    urgent,
  });
  if (result.turn === null) return result;
  const target = conversationOfMessage(host.db, result.message);
  if (target === null) return result;
  const name = botName(host.db, botId);
  insertEventRow(host, mentions.conversationId, senderId, `Handed to ${name}`, {
    type: "handoff",
    for: mentions.messageId,
    handoff: { bot: botId, name, conversation: target, brief },
  });
  return result;
}

export function declineHandoff(host: LoopHost, caller: Caller, ref: string, reason: string): HandoffResult {
  const { mentions, botId } = requireMentioned(host.db, caller, ref);
  const senderId = caller.kind === "bot" ? caller.botId : "";
  const name = botName(host.db, botId);
  const id = withTransaction(host.db, () => {
    if (decided(host.db, mentions, botId)) {
      throw new MethodError("conflict", `the handoff to ${botId} for this message is already decided`);
    }
    return insertSkipped(host, mentions, senderId, botId, reason);
  });
  return { message: id, turn: null, state: "refused", reason: `Not handed off to ${name}` };
}

export function findBot(db: DatabaseSync, ref: string): { id: string; name: string } | null {
  const wanted = refKey(ref);
  if (wanted.length === 0) return null;
  const bots = db
    .prepare("SELECT id, name FROM bots WHERE archived_at IS NULL ORDER BY id")
    .all()
    .map((row) => ({ id: text(row, "id"), name: text(row, "name") }));
  return (
    bots.find((bot) => bot.id === ref.trim().replace(/^@/, "")) ??
    bots.find((bot) => refKey(bot.id) === wanted) ??
    bots.find((bot) => refKey(bot.name) === wanted) ??
    null
  );
}

function requireMentioned(db: DatabaseSync, caller: Caller, ref: string): { mentions: Mentions; botId: string } {
  if (caller.kind !== "bot") throw new MethodError("forbidden", "only a bot hands off, from its own turn");
  const mentions = mentionsForTurn(db, caller.turnId);
  const wanted = refKey(ref);
  const bot = mentions?.mentioned.find((item) => refKey(item.id) === wanted || refKey(item.name) === wanted);
  if (mentions === null || bot === undefined) {
    throw new MethodError("forbidden", refusedReason(db, caller.turnId, mentions, ref));
  }
  if (decided(db, mentions, bot.id)) {
    throw new MethodError("conflict", `the handoff to ${bot.name} (${bot.id}) for this message is already decided`);
  }
  return { mentions, botId: bot.id };
}

function refKey(ref: string): string {
  return ref.trim().replace(/^@/, "").replace(/\s+/g, " ").toLowerCase();
}

function refusedReason(db: DatabaseSync, turnId: string, mentions: Mentions | null, ref: string): string {
  const direct = "Use classify bot message <bot> <text> to message a bot.";
  const turn = db.prepare("SELECT conversation_id, trigger FROM turns WHERE id = ?").get(turnId);
  const trigger = turn === undefined ? "unknown" : text(turn, "trigger");
  if (turn === undefined || (trigger !== "user" && trigger !== "retry")) {
    return `this turn was not started by a message from the person (it is a ${trigger} turn), so there is no mention to hand off. ${direct}`;
  }
  const conversationId = text(turn, "conversation_id");
  const conversation = conversationOf(db, conversationId);
  if (conversation === null || conversation.kind !== "main") {
    return `a handoff works only in your direct chat with the person. ${direct}`;
  }
  const bot = findBot(db, ref);
  if (bot === null && mentions === null) {
    return `there is no bot named ${ref.trim()}, and the message this turn answers mentions no other bot. ${direct}`;
  }
  if (bot !== null && blockedSenders(db, conversationId).has(bot.id)) {
    return `${bot.name} (${bot.id}) handed work to you and is still waiting for your answer, so a mention of it is not a handoff. Answer that handoff instead.`;
  }
  if (mentions === null) {
    return `the message this turn answers mentions no other bot (the person writes @Name to mention one), so there is nothing to hand off. ${direct}`;
  }
  const listed = mentions.mentioned.map((item) => `${item.name} (${item.id})`).join(", ");
  const hint = `The message this turn answers mentions ${listed}; hand off to one of them by id or name.`;
  if (bot === null) return `there is no bot named ${ref.trim()}. ${hint}`;
  return `${bot.name} (${bot.id}) was not mentioned in the message this turn answers. ${hint}`;
}

function settleHandoffs(host: LoopHost, turnId: string): void {
  const turn = host.db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
  if (turn === undefined || text(turn, "status") !== "done") return;
  const mentions = mentionsForTurn(host.db, turnId);
  if (mentions === null) return;
  const senderId = botOf(host.db, mentions.conversationId);
  if (senderId === null) return;
  const written = withTransaction(host.db, () => {
    const open = mentions.mentioned.filter((bot) => !decided(host.db, mentions, bot.id));
    for (const bot of open) insertSkipped(host, mentions, senderId, bot.id, null);
    return open.length;
  });
  if (written > 0) host.hub.flush();
}

function insertSkipped(
  host: LoopHost,
  mentions: Mentions,
  senderId: string,
  botId: string,
  reason: string | null,
): string {
  return insertEventRow(host, mentions.conversationId, senderId, skippedText(botName(host.db, botId), reason), {
    type: "handoff-skipped",
    for: mentions.messageId,
    bot: botId,
  });
}

function insertEventRow(
  host: LoopHost,
  conversationId: string,
  authorBotId: string,
  body: string,
  data: Record<string, unknown>,
): string {
  const createdAt = host.now().toISOString();
  const id = randomUUID();
  insertMessage(host.db, {
    id,
    conversationId,
    kind: "event",
    authorBotId,
    turnId: null,
    text: body,
    data,
    createdAt,
    unread: false,
  });
  appendEvent(host.db, { type: "message", ref: id, createdAt });
  return id;
}

function handoffKey(messageId: string, botId: string): string {
  return `handoff:${messageId}:${botId}`;
}

function decided(db: DatabaseSync, mentions: Mentions, botId: string): boolean {
  const sent = db
    .prepare(
      `SELECT 1 FROM messages
       WHERE kind = 'event' AND json_extract(data, '$.type') = 'bot-message' AND json_extract(data, '$.key') = ?
       LIMIT 1`,
    )
    .get(handoffKey(mentions.messageId, botId));
  if (sent !== undefined) return true;
  const skipped = db
    .prepare(
      `SELECT 1 FROM messages
       WHERE conversation_id = ? AND kind = 'event'
         AND json_extract(data, '$.type') = 'handoff-skipped'
         AND json_extract(data, '$.for') = ? AND json_extract(data, '$.bot') = ?
       LIMIT 1`,
    )
    .get(mentions.conversationId, mentions.messageId, botId);
  return skipped !== undefined;
}

function mirrorText(host: LoopHost, turnId: string, full: string, piece: string, saved: boolean): void {
  const inbound = inboundForTurn(host.db, turnId);
  if (inbound === null) return;
  const clipped = clipText(full);
  if (inbound.relay.card === null) {
    insertCard(host, inbound, clipped);
    return;
  }
  if (saved) saveCardText(host.db, inbound.relay.card, clipped);
  else holdCardText(inbound.relay.card, clipped);
  host.hub.pass({
    event: "message.delta",
    seq: newestSeq(host.db),
    data: { conversation: inbound.relay.source, turn: turnId, message: inbound.relay.card, text: piece },
  });
}

function mirrorClear(host: LoopHost, turnId: string): void {
  const inbound = inboundForTurn(host.db, turnId);
  if (inbound === null || inbound.relay.card === null) return;
  const held = takeCardText(inbound.relay.card);
  if (storedText(host.db, inbound.relay.card).length === 0 && held === null) return;
  saveCardText(host.db, inbound.relay.card, "");
  appendEvent(host.db, { type: "message", ref: inbound.relay.card, createdAt: host.now().toISOString() });
}

function mirrorEnd(db: DatabaseSync, turnId: string): void {
  const card = inboundForTurn(db, turnId)?.relay.card ?? null;
  if (card === null) return;
  const held = takeCardText(card);
  if (held !== null) saveCardText(db, card, held);
}

function saveCardText(db: DatabaseSync, cardId: string, body: string): void {
  takeCardText(cardId);
  db.prepare("UPDATE messages SET text = ? WHERE id = ?").run(body, cardId);
}

function answerHandoff(host: LoopHost, turnId: string, body: string): boolean {
  const inbound = inboundForTurn(host.db, turnId);
  if (inbound === null) return false;
  const clipped = clipText(body);
  let cardId = inbound.relay.card;
  let changed = false;
  if (cardId === null) {
    cardId = insertCard(host, inbound, clipped);
    changed = true;
  } else if (storedText(host.db, cardId) !== clipped || takeCardText(cardId) !== null) {
    saveCardText(host.db, cardId, clipped);
    appendEvent(host.db, { type: "message", ref: cardId, createdAt: host.now().toISOString() });
    changed = true;
  }
  const fresh = inboundForTurn(host.db, turnId) ?? inbound;
  markReply(host.db, fresh.id, fresh.data, cardId);
  if (noteRouteReply(host, fresh.data["key"]) || changed) host.hub.flush();
  return true;
}

function insertCard(host: LoopHost, inbound: Inbound, body: string): string {
  const botId = botOf(host.db, inbound.conversationId);
  if (botId === null) throw new Error("handoff target has no bot");
  const cardId = randomUUID();
  const createdAt = host.now().toISOString();
  insertMessage(host.db, {
    id: cardId,
    conversationId: inbound.relay.source,
    kind: "card",
    authorBotId: botId,
    turnId: null,
    text: body,
    data: {
      routine: null,
      link: { bot: botId, name: botName(host.db, botId), conversation: inbound.conversationId },
    },
    createdAt,
    unread: true,
  });
  appendEvent(host.db, { type: "message", ref: cardId, createdAt });
  const relay = record(inbound.data["handoff"]) ?? {};
  const data = { ...inbound.data, handoff: { ...relay, card: cardId } };
  host.db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(data), inbound.id);
  return cardId;
}

function markReply(db: DatabaseSync, messageId: string, data: Record<string, unknown>, cardId: string): void {
  const relay = record(data["handoff"]) ?? {};
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(
    JSON.stringify({ ...data, handoff: { ...relay, reply: cardId } }),
    messageId,
  );
}

function cueForTurn(db: DatabaseSync, turnId: string): string | null {
  const mentions = mentionsForTurn(db, turnId);
  if (mentions === null) return null;
  const open = mentions.mentioned.filter((bot) => !decided(db, mentions, bot.id));
  return open.length === 0 ? null : handoffCue(open);
}

function mentionsForTurn(db: DatabaseSync, turnId: string): Mentions | null {
  const turn = db.prepare("SELECT conversation_id, trigger FROM turns WHERE id = ?").get(turnId);
  if (turn === undefined) return null;
  const trigger = text(turn, "trigger");
  if (trigger !== "user" && trigger !== "retry") return null;
  const conversationId = text(turn, "conversation_id");
  const conversation = conversationOf(db, conversationId);
  if (conversation === null || conversation.kind !== "main") return null;
  const row =
    trigger === "user"
      ? db.prepare("SELECT id, data FROM messages WHERE turn_id = ? AND kind = 'user' LIMIT 1").get(turnId)
      : db
          .prepare(
            `SELECT id, data FROM messages
             WHERE conversation_id = ? AND kind = 'user' AND replaced_by IS NULL
             ORDER BY seq DESC LIMIT 1`,
          )
          .get(conversationId);
  if (row === undefined) return null;
  const mentioned = readMentioned(parseObject(text(row, "data"))["mentioned"]);
  if (mentioned.length === 0) return null;
  return { messageId: text(row, "id"), conversationId, mentioned };
}

function rememberMentioned(db: DatabaseSync, messageId: string, mentioned: readonly MentionedBot[]): void {
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(messageId);
  if (row === undefined) return;
  const data = parseObject(text(row, "data"));
  data["mentioned"] = mentioned.map((bot) => ({ id: bot.id, name: bot.name }));
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(data), messageId);
}

function liveBotsExcept(db: DatabaseSync, botId: string): { id: string; name: string }[] {
  return db
    .prepare("SELECT id, name FROM bots WHERE archived_at IS NULL AND built_in IS NULL AND id != ? ORDER BY id")
    .all(botId)
    .map((row) => ({ id: text(row, "id"), name: text(row, "name") }));
}

function blockedSenders(db: DatabaseSync, conversationId: string): Set<string> {
  const rows = db
    .prepare(
      `SELECT json_extract(data, '$.from') AS from_id
       FROM messages
       WHERE conversation_id = ?
         AND kind = 'event'
         AND json_extract(data, '$.type') = 'bot-message'
         AND json_extract(data, '$.handoff.source') IS NOT NULL
         AND json_extract(data, '$.handoff.reply') IS NULL`,
    )
    .all(conversationId);
  const blocked = new Set<string>();
  for (const row of rows) {
    const from = textOrNull(row, "from_id");
    if (from !== null) blocked.add(from);
  }
  return blocked;
}

function inboundForTurn(db: DatabaseSync, turnId: string): Inbound | null {
  const rows = db.prepare("SELECT id, conversation_id, data FROM messages WHERE turn_id = ? AND kind = 'event'").all(turnId);
  for (const row of rows) {
    const data = parseObject(text(row, "data"));
    if (data["type"] !== "bot-message") continue;
    const relay = relayOf(data["handoff"]);
    if (relay === null) continue;
    return { id: text(row, "id"), conversationId: text(row, "conversation_id"), data, relay };
  }
  return null;
}

function relayOf(value: unknown): Relay | null {
  const relay = record(value);
  if (relay === null) return null;
  const source = relay["source"];
  if (typeof source !== "string" || source.length === 0) return null;
  const reply = relay["reply"];
  const card = relay["card"];
  return {
    source,
    reply: typeof reply === "string" && reply.length > 0 ? reply : null,
    card: typeof card === "string" && card.length > 0 ? card : null,
  };
}

function conversationOf(db: DatabaseSync, id: string): ConversationRow | null {
  const row = db.prepare("SELECT bot_id, kind FROM conversations WHERE id = ?").get(id);
  if (row === undefined) return null;
  return { botId: text(row, "bot_id"), kind: text(row, "kind") };
}

function conversationOfMessage(db: DatabaseSync, messageId: string): string | null {
  const row = db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(messageId);
  return row === undefined ? null : text(row, "conversation_id");
}

function botOf(db: DatabaseSync, conversationId: string): string | null {
  const row = db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(conversationId);
  return row === undefined ? null : text(row, "bot_id");
}

function botName(db: DatabaseSync, botId: string): string {
  const row = db.prepare("SELECT name FROM bots WHERE id = ?").get(botId);
  const name = row === undefined ? "" : text(row, "name").trim().slice(0, 200);
  return name.length > 0 ? name : botId;
}

function storedText(db: DatabaseSync, id: string): string {
  const row = db.prepare("SELECT text FROM messages WHERE id = ?").get(id);
  return row === undefined ? "" : (textOrNull(row, "text") ?? "");
}

function parseObject(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  return record(parsed) ?? {};
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
