import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  HANDOFF_SECONDS_DEFAULT,
  handoffDefault,
  handoffSeconds,
  parse,
  type HandoffChoice,
  type HandoffDefault,
  type HandoffMode,
  type HandoffRoute,
  type Params,
} from "@chaeyn/classify-protocol";
import { benchMark } from "../bench-marks.js";
import { readBot } from "../bots/bots.js";
import { readBotInstructions } from "../bots/files.js";
import { deliverBotMessage } from "../bots/message.js";
import { soulFile, soulScope } from "../bots/soul.js";
import { botFolder } from "../permissions/paths.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { noteSchedule, type SchedulerJob } from "../routines/scheduler.js";
import { launchHeld, onRouteGate, prepareTurn, startTurn, withdrawTurn, endTurnWithChoice, type DirectPost, type LoopHost } from "../loop/engine.js";
import { backgroundTarget, type BackgroundTarget } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";
import { insertMessage } from "./messages.js";
import { checkRoute, type PastChoice, type RosterBot, type Route } from "./route-check.js";
import { cardText, publicRoute, SELF, storedRoute, withExpiry, withParts, type StoredPart, type StoredRoute } from "./route-state.js";
import { namedMembers } from "./teams.js";

const CHOICE_EXAMPLES = 20;
const SETTING_KEY = "handoff.default";
const SECONDS_KEY = "handoff.afterSeconds";

interface LiveBot {
  readonly id: string;
  readonly name: string;
}

interface Held {
  readonly conversationId: string;
  readonly messageId: string;
  readonly turnId: string;
  readonly botId: string;
  readonly text: string;
  readonly live: readonly LiveBot[];
  readonly target: BackgroundTarget;
}

interface Loaded {
  readonly conversationId: string;
  readonly botId: string;
  readonly data: Record<string, unknown>;
  readonly route: StoredRoute;
}

let registered = false;
const pending = new Set<Promise<void>>();
const counting = new WeakMap<DatabaseSync, Map<string, number>>();

export function registerRouting(): void {
  if (registered) return;
  registered = true;
  onRouteGate((host, post) => holdForRoute(host, post));
}

export async function settleRouting(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}

export function handoffDefaultMode(db: DatabaseSync): HandoffDefault {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SETTING_KEY);
  if (row === undefined) return "ask";
  const parsed = parse(handoffDefault, JSON.parse(text(row, "value")) as unknown);
  return parsed.ok ? parsed.value : "ask";
}

export function writeHandoffDefault(db: DatabaseSync, mode: HandoffDefault): boolean {
  if (handoffDefaultMode(db) === mode) return false;
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(SETTING_KEY, JSON.stringify(mode));
  return true;
}

export function handoffSecondsSetting(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SECONDS_KEY);
  if (row === undefined) return HANDOFF_SECONDS_DEFAULT;
  const parsed = parse(handoffSeconds, JSON.parse(text(row, "value")) as unknown);
  return parsed.ok ? parsed.value : HANDOFF_SECONDS_DEFAULT;
}

export function writeHandoffSeconds(db: DatabaseSync, seconds: number): boolean {
  if (handoffSecondsSetting(db) === seconds) return false;
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(SECONDS_KEY, JSON.stringify(seconds));
  return true;
}

function effectiveHandoff(db: DatabaseSync, botId: string): HandoffMode {
  return readBot(db, botId)?.handoff ?? handoffDefaultMode(db);
}

function holdForRoute(host: LoopHost, post: DirectPost): boolean {
  const held = routable(host, post);
  if (held === null) return false;
  const work = decide(host, held).catch(() => {
    launchHeld(host, held.turnId, held.target);
  });
  pending.add(work);
  void work.finally(() => pending.delete(work));
  return true;
}

export function answerRoute(host: LoopHost, params: Params<"handoff.answer">): { route: HandoffRoute } {
  return { route: applyAnswer(host, params.message, params.choice) };
}

export function holdRoute(host: LoopHost, params: Params<"handoff.hold">): { route: HandoffRoute } {
  const loaded = requireRoute(host.db, params.message);
  const route = loaded.route;
  const open = route.parts.some((part) => part.target !== SELF && part.state === "offered");
  if (!open || route.seconds === null) return { route: publicRoute(params.message, route) };
  if (params.hold) {
    if (route.expiresAt === null) return { route: publicRoute(params.message, route) };
    const saved = saveRoute(host, params.message, loaded, route.parts, null);
    noteSchedule(host.db);
    host.hub.flush();
    return { route: publicRoute(params.message, saved) };
  }
  if (route.expiresAt !== null || newerPost(host.db, loaded.conversationId, params.message)) {
    return { route: publicRoute(params.message, route) };
  }
  const expiresAt = new Date(host.now().getTime() + route.seconds * 1000).toISOString();
  const saved = saveRoute(host, params.message, loaded, route.parts, expiresAt);
  noteSchedule(host.db);
  host.hub.flush();
  return { route: publicRoute(params.message, saved) };
}

export function routeExpiryJob(host: LoopHost): SchedulerJob {
  const rows = host.db
    .prepare("SELECT id, json_extract(data, '$.route.expiresAt') AS at FROM messages WHERE kind = 'user' AND json_extract(data, '$.route.expiresAt') IS NOT NULL")
    .all();
  for (const row of rows) {
    const at = Date.parse(text(row, "at"));
    if (Number.isFinite(at)) track(host.db, text(row, "id"), at);
  }
  return {
    name: "handoff-countdown",
    next() {
      const times = [...(counting.get(host.db)?.values() ?? [])];
      return times.length === 0 ? null : new Date(Math.min(...times));
    },
    run() {
      expireRoutes(host);
    },
  };
}

function expireRoutes(host: LoopHost): void {
  const now = host.now().getTime();
  const due = [...(counting.get(host.db)?.entries() ?? [])].filter(([, at]) => at <= now).map(([id]) => id);
  for (const messageId of due) {
    untrack(host.db, messageId);
    const loaded = loadRoute(host.db, messageId);
    if (loaded === null || loaded.route.expiresAt === null) continue;
    try {
      applyAnswer(host, messageId, loaded.route.recommendation, true);
    } catch {
      continue;
    }
  }
}

function applyAnswer(host: LoopHost, messageId: string, choice: HandoffChoice, automatic = false): HandoffRoute {
  const found = requireRoute(host.db, messageId);
  const loaded: Loaded = automatic && choice === "hand" ? { ...found, route: { ...found.route, mode: "auto" } } : found;
  const offered = loaded.route.parts.filter((part) => part.state === "offered");
  if (offered.length === 0) {
    const handed = loaded.route.parts.some((part) => part.state === "handed");
    if ((choice === "hand") === handed) return publicRoute(messageId, loaded.route);
    throw new MethodError("conflict", "this hand-off is already decided");
  }
  const now = host.now().toISOString();
  const parts = loaded.route.parts.map((part) => {
    if (part.state !== "offered") return part;
    if (choice === "keep") {
      recordChoice(host.db, loaded.botId, part, "kept", now);
      return { ...part, state: "kept" as const };
    }
    return handOver(host, loaded, messageId, part, now);
  });
  const route = saveRoute(host, messageId, loaded, parts);
  if (choice === "keep" || parts.some((part) => part.target === SELF || part.state === "kept")) {
    startTurn(host, { conversationId: loaded.conversationId, trigger: "retry" });
  }
  host.hub.flush();
  return publicRoute(messageId, route);
}

export function undoRoute(host: LoopHost, params: Params<"handoff.undo">): { route: HandoffRoute } {
  const loaded = requireRoute(host.db, params.message);
  const part = loaded.route.parts.find((item) => item.target === params.bot && item.target !== SELF);
  if (part === undefined) throw new MethodError("not_found", `this message was not handed to ${params.bot}`);
  if (part.state === "undone") return { route: publicRoute(params.message, loaded.route) };
  if (part.state !== "handed") throw new MethodError("conflict", `this message is not with ${part.name}`);
  const delivered = deliveredMessage(host.db, params.message, part.target);
  if (delivered !== null && delivered.replied) {
    throw new MethodError("conflict", `${part.name} already answered, so the hand-off cannot be undone`);
  }
  const now = host.now().toISOString();
  if (delivered !== null) {
    if (delivered.turnId !== null) withdrawTurn(host, delivered.turnId);
    const withdrawn = insertRow(host, delivered.conversationId, null, "Withdrawn by the person", { type: "handoff-withdrawn" }, false);
    closeRelay(host.db, delivered.id, withdrawn);
  }
  recordChoice(host.db, loaded.botId, part, "undone", now);
  const parts = loaded.route.parts.map((item) => (item === part ? { ...item, state: "undone" as const } : item));
  const route = saveRoute(host, params.message, loaded, parts);
  startTurn(host, { conversationId: loaded.conversationId, trigger: "retry" });
  host.hub.flush();
  return { route: publicRoute(params.message, route) };
}

export function noteRouteReply(host: LoopHost, key: unknown): boolean {
  if (typeof key !== "string" || !key.startsWith("route:")) return false;
  const rest = key.slice("route:".length);
  const split = rest.indexOf(":");
  if (split <= 0) return false;
  const messageId = rest.slice(0, split);
  const botId = rest.slice(split + 1);
  const loaded = loadRoute(host.db, messageId);
  if (loaded === null) return false;
  const parts = loaded.route.parts.map((part) =>
    part.target === botId && part.replied !== true ? { ...part, replied: true } : part,
  );
  if (parts.every((part, index) => part === loaded.route.parts[index])) return false;
  saveRoute(host, messageId, loaded, parts);
  return true;
}

function routable(host: LoopHost, post: DirectPost): Held | null {
  const db = host.db;
  const conversation = db.prepare("SELECT bot_id, kind FROM conversations WHERE id = ?").get(post.conversationId);
  if (conversation === undefined || text(conversation, "kind") !== "main") return null;
  const botId = text(conversation, "bot_id");
  if (readBot(db, botId)?.builtIn !== undefined) return null;
  if (effectiveHandoff(db, botId) === "off") return null;
  const target = backgroundTarget(db);
  if (target === null) return null;
  const live = liveBots(db);
  const roster = live.filter((bot) => bot.id !== botId);
  if (roster.length === 0) return null;
  const row = db.prepare("SELECT seq, data FROM messages WHERE id = ?").get(post.messageId);
  if (row === undefined) return null;
  const data = parseObject(text(row, "data"));
  if (data["replyTo"] !== undefined || data["mentioned"] !== undefined) return null;
  if (Array.isArray(data["attachments"]) && data["attachments"].length > 0) return null;
  const self = live.filter((bot) => bot.id === botId);
  if (namedMembers(post.text, self).length > 0 || namedMembers(post.text, roster).length > 0) return null;
  if (answersCard(db, post.conversationId, int(row, "seq"))) return null;
  return { conversationId: post.conversationId, messageId: post.messageId, turnId: post.turnId, botId, text: post.text, live, target };
}

async function decide(host: LoopHost, held: Held): Promise<void> {
  const target = held.target;
  const self = held.live.find((bot) => bot.id === held.botId);
  const current = self === undefined ? null : rosterBot(host, self);
  if (current === null) {
    launchHeld(host, held.turnId, held.target);
    return;
  }
  benchMark("roster.start");
  const others = held.live
    .filter((bot) => bot.id !== held.botId)
    .slice(0, 30)
    .map((bot) => rosterBot(host, bot));
  benchMark("roster.end");
  let routed: () => void = () => undefined;
  const onReady = new Promise<void>((resolve) => {
    routed = resolve;
  });
  const routeCall = checkRoute(
    host,
    { conversation: held.conversationId, text: held.text, current, others, choices: pastChoices(host.db, held.botId), target },
    undefined,
    () => {
      routed();
    },
  );
  const preparedCall = onReady
    .then(yieldToIo)
    .then(() => prepareTurn(host, held.turnId, target))
    .catch(() => null);
  const route = await routeCall;
  const prepared = await preparedCall;
  if (route.kind === "keep" || !stillHeld(host.db, held.turnId)) {
    const keepPrepared = route.kind === "keep" && stillHeld(host.db, held.turnId) ? prepared : null;
    launchHeld(host, held.turnId, held.target, keepPrepared);
    return;
  }
  applyRoute(host, held, route);
}

function yieldToIo(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function applyRoute(host: LoopHost, held: Held, split: Extract<Route, { kind: "split" }>): void {
  const verdict = split.parts;
  const mode = effectiveHandoff(host.db, held.botId);
  if (mode === "off") {
    launchHeld(host, held.turnId, held.target);
    return;
  }
  const cardId = randomUUID();
  const parts: StoredPart[] = verdict.map((part) => ({
    target: part.target,
    name: part.target === SELF ? "" : botName(host.db, part.target),
    text: part.text,
    topic: part.topic,
    reason: part.reason,
    state: part.target === SELF ? "kept" : "offered",
  }));
  const targets = new Set(verdict.filter((part) => part.target !== SELF).map((part) => part.target));
  const countdown =
    mode === "ask" && readBot(host.db, held.botId)?.handoffCountdown !== false && split.confident !== false && targets.size === 1;
  const seconds = countdown ? handoffSecondsSetting(host.db) : null;
  const expiresAt =
    seconds !== null && !newerPost(host.db, held.conversationId, held.messageId)
      ? new Date(host.now().getTime() + seconds * 1000).toISOString()
      : null;
  const route: StoredRoute = withParts(
    {
      mode,
      card: cardId,
      hidden: true,
      parts,
      recommendation: split.recommend ?? "hand",
      seconds,
      expiresAt,
    },
    parts,
  );
  const data = parseObject(text(requireRow(host.db, held.messageId), "data"));
  writeRoute(host.db, held.messageId, data, route);
  insertRow(host, held.conversationId, held.botId, cardText(route), { type: "handoff-route", route: publicRoute(held.messageId, route) }, mode === "ask", cardId);
  if (mode === "ask") {
    endTurnWithChoice(host, held.turnId, cardId);
    if (route.expiresAt !== null) noteSchedule(host.db);
    host.hub.flush();
    return;
  }
  const loaded: Loaded = { conversationId: held.conversationId, botId: held.botId, data, route };
  const now = host.now().toISOString();
  const handed = route.parts.map((part) => (part.state === "offered" ? handOver(host, loaded, held.messageId, part, now) : part));
  const saved = saveRoute(host, held.messageId, { ...loaded, data: { ...data, route } }, handed);
  if (saved.parts.some((part) => part.target === SELF || part.state === "kept")) {
    launchHeld(host, held.turnId, held.target);
  } else {
    endTurnWithChoice(host, held.turnId, cardId);
  }
  host.hub.flush();
}

function handOver(host: LoopHost, loaded: Loaded, messageId: string, part: StoredPart, now: string): StoredPart {
  if (readBot(host.db, part.target) === null) return { ...part, state: "kept" };
  const sender = botName(host.db, loaded.botId);
  const brief = `Handed over from ${sender}${part.reason.length === 0 ? "" : `: ${part.reason}`}\n\n${part.text}`;
  let result: ReturnType<typeof deliverBotMessage>;
  try {
    result = deliverBotMessage(host, {
      senderId: loaded.botId,
      bot: part.target,
      text: brief,
      key: routeKey(messageId, part.target),
      handoff: { source: loaded.conversationId },
    });
  } catch {
    return { ...part, state: "kept" };
  }
  if (result.state === "refused") return { ...part, state: "kept" };
  recordChoice(host.db, loaded.botId, part, "handed", now);
  const row = host.db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(result.message);
  return { ...part, state: "handed", ...(row === undefined ? {} : { conversation: text(row, "conversation_id") }) };
}

function saveRoute(
  host: LoopHost,
  messageId: string,
  loaded: Loaded,
  parts: readonly StoredPart[],
  expiresAt?: string | null,
): StoredRoute {
  const grouped = withParts(loaded.route, parts);
  const route = expiresAt === undefined ? grouped : withExpiry(grouped, expiresAt);
  const fresh = parseObject(text(requireRow(host.db, messageId), "data"));
  writeRoute(host.db, messageId, fresh, route);
  const card = host.db.prepare("SELECT data FROM messages WHERE id = ?").get(route.card);
  if (card !== undefined) {
    const cardData = { ...parseObject(text(card, "data")), route: publicRoute(messageId, route) };
    host.db.prepare("UPDATE messages SET text = ?, data = ? WHERE id = ?").run(cardText(route), JSON.stringify(cardData), route.card);
    appendEvent(host.db, { type: "message", ref: route.card, createdAt: host.now().toISOString() });
  }
  return route;
}

function writeRoute(db: DatabaseSync, messageId: string, data: Record<string, unknown>, route: StoredRoute): void {
  const at = route.expiresAt === null ? Number.NaN : Date.parse(route.expiresAt);
  if (Number.isFinite(at)) track(db, messageId, at);
  else untrack(db, messageId);
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify({ ...data, route }), messageId);
}

function requireRoute(db: DatabaseSync, messageId: string): Loaded {
  const loaded = loadRoute(db, messageId);
  if (loaded === null) throw new MethodError("not_found", `message ${messageId} has no hand-off`);
  return loaded;
}

function loadRoute(db: DatabaseSync, messageId: string): Loaded | null {
  const row = db
    .prepare(
      `SELECT messages.conversation_id AS conversation_id, messages.data AS data, conversations.bot_id AS bot_id
       FROM messages JOIN conversations ON conversations.id = messages.conversation_id
       WHERE messages.id = ? AND messages.kind = 'user'`,
    )
    .get(messageId);
  if (row === undefined) return null;
  const data = parseObject(text(row, "data"));
  const route = storedRoute(data["route"]);
  if (route === null) return null;
  return { conversationId: text(row, "conversation_id"), botId: text(row, "bot_id"), data, route };
}

function deliveredMessage(
  db: DatabaseSync,
  messageId: string,
  botId: string,
): { id: string; conversationId: string; turnId: string | null; replied: boolean } | null {
  const row = db
    .prepare(
      `SELECT id, conversation_id, turn_id, json_extract(data, '$.handoff.reply') AS reply FROM messages
       WHERE kind = 'event' AND json_extract(data, '$.type') = 'bot-message' AND json_extract(data, '$.key') = ?
       LIMIT 1`,
    )
    .get(routeKey(messageId, botId));
  if (row === undefined) return null;
  return {
    id: text(row, "id"),
    conversationId: text(row, "conversation_id"),
    turnId: textOrNull(row, "turn_id"),
    replied: textOrNull(row, "reply") !== null,
  };
}

function closeRelay(db: DatabaseSync, deliveredId: string, withdrawnId: string): void {
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(deliveredId);
  if (row === undefined) return;
  const data = parseObject(text(row, "data"));
  const relay = typeof data["handoff"] === "object" && data["handoff"] !== null ? (data["handoff"] as Record<string, unknown>) : {};
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(
    JSON.stringify({ ...data, handoff: { ...relay, reply: withdrawnId } }),
    deliveredId,
  );
}

function track(db: DatabaseSync, messageId: string, at: number): void {
  const map = counting.get(db) ?? new Map<string, number>();
  if (!counting.has(db)) counting.set(db, map);
  map.set(messageId, at);
}

function untrack(db: DatabaseSync, messageId: string): void {
  counting.get(db)?.delete(messageId);
}

export function pauseOfferedCards(host: LoopHost, conversationId: string): void {
  const rows = host.db
    .prepare(
      `SELECT id FROM messages
       WHERE conversation_id = ? AND kind = 'user' AND json_extract(data, '$.route.expiresAt') IS NOT NULL`,
    )
    .all(conversationId);
  let paused = false;
  for (const row of rows) {
    const loaded = loadRoute(host.db, text(row, "id"));
    if (loaded !== null) {
      saveRoute(host, text(row, "id"), loaded, loaded.route.parts, null);
      paused = true;
    }
  }
  if (paused) noteSchedule(host.db);
}

function newerPost(db: DatabaseSync, conversationId: string, messageId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM messages
       WHERE conversation_id = ? AND kind = 'user' AND replaced_by IS NULL
         AND seq > (SELECT seq FROM messages WHERE id = ?)
       LIMIT 1`,
    )
    .get(conversationId, messageId);
  return row !== undefined;
}

function stillHeld(db: DatabaseSync, turnId: string): boolean {
  const row = db.prepare("SELECT status, queued FROM turns WHERE id = ?").get(turnId);
  return row !== undefined && text(row, "status") === "running" && int(row, "queued") === 0;
}

function answersCard(db: DatabaseSync, conversationId: string, seq: number): boolean {
  const row = db
    .prepare(
      `SELECT kind, data FROM messages
       WHERE conversation_id = ? AND seq < ? AND replaced_by IS NULL AND kind != 'user'
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(conversationId, seq);
  if (row === undefined) return false;
  const data = parseObject(text(row, "data"));
  return data["choice"] !== undefined || data["secret"] !== undefined || data["route"] !== undefined;
}

interface ScopeEntry {
  readonly dataDir: string;
  readonly name: string;
  readonly instructionsMtimeMs: number | null;
  readonly soulMtimeMs: number | null;
  readonly scope: string;
}

const scopeEntries = new WeakMap<DatabaseSync, Map<string, ScopeEntry>>();

function fileMtime(file: string): number | null {
  const info = statSync(file, { throwIfNoEntry: false });
  return info === undefined ? null : info.mtimeMs;
}

function rosterScope(db: DatabaseSync, dataDir: string, botId: string, name: string): string {
  const instructionsMtimeMs = fileMtime(join(botFolder(dataDir, botId), "instructions.md"));
  const soulMtimeMs = fileMtime(soulFile(dataDir, botId));
  let entries = scopeEntries.get(db);
  if (entries === undefined) {
    entries = new Map();
    scopeEntries.set(db, entries);
  }
  const cached = entries.get(botId);
  if (
    cached !== undefined &&
    cached.dataDir === dataDir &&
    cached.name === name &&
    cached.instructionsMtimeMs === instructionsMtimeMs &&
    cached.soulMtimeMs === soulMtimeMs
  ) {
    return cached.scope;
  }
  const scope = soulScope(dataDir, botId, name, readBotInstructions(dataDir, botId));
  entries.set(botId, { dataDir, name, instructionsMtimeMs, soulMtimeMs, scope });
  return scope;
}

function rosterBot(host: LoopHost, bot: LiveBot): RosterBot {
  if (host.dataDir === undefined) return { id: bot.id, name: bot.name, scope: bot.name };
  return { id: bot.id, name: bot.name, scope: rosterScope(host.db, host.dataDir, bot.id, bot.name) };
}

function pastChoices(db: DatabaseSync, botId: string): PastChoice[] {
  return db
    .prepare("SELECT topic, target, choice FROM handoff_choices WHERE bot_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(botId, CHOICE_EXAMPLES)
    .map((row) => ({ topic: text(row, "topic"), target: text(row, "target"), choice: text(row, "choice") }));
}

function recordChoice(db: DatabaseSync, botId: string, part: StoredPart, choice: "handed" | "kept" | "undone", now: string): void {
  db.prepare("INSERT INTO handoff_choices (id, bot_id, topic, target, choice, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    randomUUID(),
    botId,
    part.topic,
    part.target,
    choice,
    now,
  );
}

function insertRow(
  host: LoopHost,
  conversationId: string,
  authorBotId: string | null,
  body: string,
  data: Record<string, unknown>,
  unread: boolean,
  id: string = randomUUID(),
): string {
  const createdAt = host.now().toISOString();
  withTransaction(host.db, () => {
    insertMessage(host.db, { id, conversationId, kind: "event", authorBotId, turnId: null, text: body, data, createdAt, unread });
    appendEvent(host.db, { type: "message", ref: id, createdAt });
  });
  return id;
}

function liveBots(db: DatabaseSync): LiveBot[] {
  return db
    .prepare("SELECT id, name FROM bots WHERE archived_at IS NULL AND built_in IS NULL ORDER BY id")
    .all()
    .map((row) => ({ id: text(row, "id"), name: text(row, "name") }));
}

function botName(db: DatabaseSync, botId: string): string {
  const row = db.prepare("SELECT name FROM bots WHERE id = ?").get(botId);
  const name = row === undefined ? "" : text(row, "name").trim().slice(0, 200);
  return name.length > 0 ? name : botId;
}

function requireRow(db: DatabaseSync, messageId: string): Row {
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(messageId);
  if (row === undefined) throw new MethodError("not_found", `no message ${messageId}`);
  return row;
}

function routeKey(messageId: string, botId: string): string {
  return `route:${messageId}:${botId}`;
}

function parseObject(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}
