import type { DatabaseSync } from "node:sqlite";
import {
  account,
  bot,
  boolean,
  conversation,
  device,
  message,
  modelList,
  object,
  parse,
  parseResult,
  seq,
  settings,
  turn,
  type Account,
  type Schema,
  type Bot,
  type Conversation,
  type Device,
  type EventFrame,
  type Message,
  type MethodName,
  type ModelList,
  type Params,
  type RequestFrame,
  type Result,
  type Settings,
  type Turn,
} from "@chaeyn/classify-protocol";
import { PAGE_LIMIT } from "../conversations/messages.js";
import { withTransaction } from "../db/database.js";
import { json } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { LinkLog, PrimaryLink } from "./link.js";

export const UNREACHABLE = "primary unreachable";

const CACHED: ReadonlySet<MethodName> = new Set([
  "bot.list",
  "account.list",
  "model.list",
  "device.list",
  "settings.get",
  "conversation.read",
]);

const APPLIED = "applied";
const APPLIED_ID = "seq";
const SETTINGS_ID = "defaults";
const historyBody = object({ more: boolean });
const appliedBody = object({ eventSeq: seq });

const LIVE_MARKS: Marks = {
  bot: -1,
  account: -1,
  model: -1,
  device: -1,
  settings: -1,
  pages: new Map(),
};

interface Marks {
  readonly bot: number;
  readonly account: number;
  readonly model: number;
  readonly device: number;
  readonly settings: number;
  readonly pages: ReadonlyMap<string, number>;
}

interface Page {
  readonly eventSeq: number;
  readonly messages: readonly Message[];
  readonly turns: readonly Turn[];
  readonly more: boolean;
}

interface Snap {
  readonly floor: number;
  readonly marks: Marks;
  readonly settings: Settings;
  readonly bots: readonly Bot[];
  readonly conversations: readonly Conversation[];
  readonly accounts: readonly Account[];
  readonly models: readonly ModelList[];
  readonly devices: readonly Device[];
  readonly pages: ReadonlyMap<string, Page>;
}

interface Waiter {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

type Phase = "cold" | "filling" | "live";

export function cachedMethod(method: MethodName): boolean {
  return CACHED.has(method);
}

export class SettingsCache {
  readonly #db: DatabaseSync;
  readonly #link: PrimaryLink;
  readonly #log: LinkLog;
  #phase: Phase = "cold";
  #generation = 0;
  #queue: EventFrame[] = [];
  #waiters: Waiter[] = [];

  constructor(db: DatabaseSync, link: PrimaryLink, log: LinkLog) {
    this.#db = db;
    this.#link = link;
    this.#log = log;
  }

  filled(): boolean {
    return this.#applied() !== null;
  }

  phase(): Phase {
    return this.#phase;
  }

  onConnected(resumed: boolean): void {
    if (resumed && this.filled()) {
      this.#generation += 1;
      this.#phase = "live";
      this.#resolve();
      return;
    }
    this.#phase = "filling";
    void this.#fill();
  }

  onFrame(frame: EventFrame): boolean {
    if (frame.event === "message.delta" || frame.event === "account.signIn" || frame.event === "import" || frame.event === "document.update" || frame.event === "usage") return true;
    if (this.#phase !== "live") {
      this.#queue.push(frame);
      return false;
    }
    if (frame.event === "reset") {
      this.#queue = [];
      this.#phase = "filling";
      void this.#fill();
      return false;
    }
    this.#applyLive(frame);
    return true;
  }

  wait(): Promise<void> {
    if (this.#phase === "live") return Promise.resolve();
    if (this.#phase === "cold") return Promise.reject(new Error(UNREACHABLE));
    return new Promise((resolve, reject) => {
      this.#waiters.push({ resolve, reject });
    });
  }

  answer(request: RequestFrame) {
    switch (request.method) {
      case "bot.list":
        return this.#bots();
      case "account.list":
        return this.#accounts();
      case "model.list":
        return this.#models(request.params.account);
      case "device.list":
        return this.#devices();
      case "settings.get":
        return this.#settings();
      case "conversation.read":
        return this.#conversation(request.params);
      default:
        throw new MethodError("unavailable", UNREACHABLE);
    }
  }

  async #fill(): Promise<void> {
    const generation = ++this.#generation;
    this.#phase = "filling";
    let snap: Snap;
    try {
      snap = await this.#readAll();
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#fail(error);
      return;
    }
    if (generation !== this.#generation) return;
    const reset = this.#commitSnap(snap);
    if (generation !== this.#generation) return;
    if (reset) {
      void this.#fill();
      return;
    }
    this.#phase = "live";
    this.#resolve();
  }

  async #readAll(): Promise<Snap> {
    const settingsResult = await this.#read("settings.get", {});
    const botsResult = await this.#read("bot.list", {});
    const accountsResult = await this.#read("account.list", {});
    const modelsResult = await this.#read("model.list", {});
    const devicesResult = await this.#read("device.list", {});
    const pages = new Map<string, Page>();
    for (const item of botsResult.conversations) {
      const frame = await this.#link.call("conversation.read", { conversation: item.id });
      if (!frame.ok) {
        if (frame.error.code === "not_found") continue;
        throw new Error(frame.error.message);
      }
      const parsed = parseResult("conversation.read", frame.result, "open");
      if (!parsed.ok) throw new Error("conversation.read did not match");
      pages.set(item.id, parsed.value);
    }
    const settingsSeq = requireEventSeq(settingsResult);
    const botSeq = requireEventSeq(botsResult);
    const accountSeq = requireEventSeq(accountsResult);
    const modelSeq = requireEventSeq(modelsResult);
    const deviceSeq = requireEventSeq(devicesResult);
    const seqs = [settingsSeq, botSeq, accountSeq, modelSeq, deviceSeq];
    for (const page of pages.values()) seqs.push(page.eventSeq);
    const floor = seqs.reduce((min, value) => (value < min ? value : min));
    return {
      floor,
      marks: {
        bot: botSeq,
        account: accountSeq,
        model: modelSeq,
        device: deviceSeq,
        settings: settingsSeq,
        pages: new Map([...pages].map(([id, page]) => [id, page.eventSeq])),
      },
      settings: {
        permission: settingsResult.permission,
        effort: settingsResult.effort,
        device: settingsResult.device,
        folder: settingsResult.folder,
      },
      bots: botsResult.bots,
      conversations: botsResult.conversations,
      accounts: accountsResult.accounts,
      models: modelsResult.accounts,
      devices: devicesResult.devices,
      pages,
    };
  }

  async #read<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
    const frame = await this.#link.call(method, params);
    if (!frame.ok) throw new Error(frame.error.message);
    const parsed = parseResult(method, frame.result, "open");
    if (!parsed.ok) throw new Error(`${method} did not match`);
    return parsed.value;
  }

  #commitSnap(snap: Snap): boolean {
    const pulled = this.#pull();
    if (pulled.reset) return true;
    let mark = snap.floor;
    withTransaction(this.#db, () => {
      replaceSnap(this.#db, snap);
      for (const frame of pulled.frames) {
        applyFrame(this.#db, frame, snap.marks);
        if (frame.seq > mark) mark = frame.seq;
      }
      putRow(this.#db, APPLIED, APPLIED_ID, { eventSeq: mark });
    });
    this.#link.commit(mark);
    return false;
  }

  #pull(): { readonly frames: readonly EventFrame[]; readonly reset: boolean } {
    const frames = this.#queue;
    this.#queue = [];
    const cut = frames.findIndex((frame) => frame.event === "reset");
    if (cut === -1) return { frames, reset: false };
    this.#queue = frames.slice(cut + 1);
    return { frames: frames.slice(0, cut), reset: true };
  }

  #applyLive(frame: EventFrame): void {
    withTransaction(this.#db, () => {
      applyFrame(this.#db, frame, LIVE_MARKS);
      const current = this.#applied();
      if (current === null || frame.seq > current) putRow(this.#db, APPLIED, APPLIED_ID, { eventSeq: frame.seq });
    });
  }

  #fail(error: unknown): void {
    this.#phase = this.filled() ? "live" : "cold";
    if (this.#phase === "live") this.#resolve();
    else this.#reject(error);
    const message = error instanceof Error ? error.message : "fill failed";
    this.#log("error", "join-cache", { message });
  }

  #resolve(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) waiter.resolve();
  }

  #reject(error: unknown): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    const reason = error instanceof Error ? error : new Error(UNREACHABLE);
    for (const waiter of waiters) waiter.reject(reason);
  }

  #applied(): number | null {
    const body = readBody(this.#db, APPLIED, APPLIED_ID);
    if (body === undefined) return null;
    const parsed = parse(appliedBody, body);
    return parsed.ok ? parsed.value.eventSeq : null;
  }

  #eventSeq(): number {
    return this.#applied() ?? 0;
  }

  #bots(): Result<"bot.list"> {
    const bots = readRows(this.#db, "bot", bot).sort(byCreated);
    const ids = new Set(bots.map((item) => item.id));
    const conversations = readRows(this.#db, "conversation", conversation).filter((item) => ids.has(item.bot));
    return { bots, conversations, eventSeq: this.#eventSeq() };
  }

  #accounts(): Result<"account.list"> {
    return { accounts: readRows(this.#db, "account", account).sort(byLabel), eventSeq: this.#eventSeq() };
  }

  #models(accountId: string | undefined): Result<"model.list"> {
    const labels = new Map(readRows(this.#db, "account", account).map((item) => [item.id, item.label]));
    const lists = readRows(this.#db, "model", modelList).filter((item) => labels.has(item.account));
    const eventSeq = this.#eventSeq();
    if (accountId !== undefined) {
      const one = lists.find((item) => item.account === accountId);
      if (one === undefined) throw new MethodError("not_found", `no account ${accountId}`);
      return { accounts: [one], eventSeq };
    }
    lists.sort((left, right) => compareText(labels.get(left.account) ?? "", labels.get(right.account) ?? "") || compareText(left.account, right.account));
    return { accounts: lists, eventSeq };
  }

  #devices(): Result<"device.list"> {
    return { devices: readRows(this.#db, "device", device).sort(byPaired), eventSeq: this.#eventSeq() };
  }

  #settings(): Result<"settings.get"> {
    const stored = readOne(this.#db, "settings", SETTINGS_ID, settings);
    const eventSeq = this.#eventSeq();
    if (stored === undefined) return { permission: "full", effort: null, device: null, folder: null, eventSeq };
    return { ...stored, eventSeq };
  }

  #conversation(params: Params<"conversation.read">): Result<"conversation.read"> {
    if (readOne(this.#db, "conversation", params.conversation, conversation) === undefined) {
      throw new MethodError("not_found", `no conversation ${params.conversation}`);
    }
    const limit = pageLimit(params.limit);
    const before = params.before ?? null;
    const stored = readRows(this.#db, "message", message)
      .filter((item) => item.conversation === params.conversation && (before === null || item.seq < before))
      .sort((left, right) => right.seq - left.seq);
    const messages = stored.slice(0, limit).reverse();
    const oldest = messages[0]?.seq;
    const olderStored = oldest !== undefined && stored.some((item) => item.seq < oldest);
    const history = readOne(this.#db, "history", params.conversation, historyBody);
    const more = olderStored || (before === null && history?.more === true);
    return {
      eventSeq: this.#eventSeq(),
      messages,
      turns: turnsFor(readRows(this.#db, "turn", turn), params.conversation, messages),
      more,
    };
  }
}

function requireEventSeq(value: { readonly eventSeq?: number }): number {
  if (typeof value.eventSeq !== "number") throw new Error("primary result has no eventSeq");
  return value.eventSeq;
}

function replaceSnap(db: DatabaseSync, snap: Snap): void {
  replaceDomain(db, "bot", snap.bots.map((item) => ({ id: item.id, body: item })));
  replaceDomain(db, "conversation", snap.conversations.map((item) => ({ id: item.id, body: item })));
  const accountIds = new Set(snap.accounts.map((item) => item.id));
  replaceDomain(db, "account", snap.accounts.map((item) => ({ id: item.id, body: item })));
  replaceDomain(
    db,
    "model",
    snap.models.filter((item) => accountIds.has(item.account)).map((item) => ({ id: item.account, body: item })),
  );
  replaceDomain(db, "device", snap.devices.map((item) => ({ id: item.id, body: item })));
  replaceDomain(db, "settings", [{ id: SETTINGS_ID, body: snap.settings }]);
  const messages: { id: string; body: unknown }[] = [];
  const turns: { id: string; body: unknown }[] = [];
  const history: { id: string; body: unknown }[] = [];
  for (const [id, page] of snap.pages) {
    for (const item of page.messages) messages.push({ id: item.id, body: item });
    for (const item of page.turns) turns.push({ id: item.id, body: item });
    history.push({ id, body: { more: page.more } });
  }
  replaceDomain(db, "message", dedupe(messages));
  replaceDomain(db, "turn", dedupe(turns));
  replaceDomain(db, "history", history);
}

function applyFrame(db: DatabaseSync, frame: EventFrame, marks: Marks): void {
  switch (frame.event) {
    case "bot":
      if (frame.seq <= marks.bot) return;
      if (frame.data.change === "delete") removeRow(db, "bot", frame.data.id);
      else putRow(db, "bot", frame.data.bot.id, frame.data.bot);
      return;
    case "conversation":
      if (frame.seq <= marks.bot) return;
      putRow(db, "conversation", frame.data.id, frame.data);
      return;
    case "account":
      if (frame.seq <= marks.account) return;
      if (frame.data.change === "delete") {
        removeRow(db, "account", frame.data.id);
        removeRow(db, "model", frame.data.id);
      } else putRow(db, "account", frame.data.account.id, frame.data.account);
      return;
    case "model":
      if (frame.seq <= marks.model) return;
      if (readOne(db, "account", frame.data.account, account) === undefined) return;
      putRow(db, "model", frame.data.account, frame.data);
      return;
    case "device":
      if (frame.seq <= marks.device) return;
      putRow(db, "device", frame.data.id, frame.data);
      return;
    case "settings":
      if (frame.seq <= marks.settings) return;
      putRow(db, "settings", SETTINGS_ID, frame.data);
      return;
    case "message": {
      const watermark = marks.pages.get(frame.data.conversation) ?? marks.bot;
      if (frame.seq <= watermark) return;
      putRow(db, "message", frame.data.id, frame.data);
      return;
    }
    case "turn": {
      const watermark = marks.pages.get(frame.data.conversation) ?? marks.bot;
      if (frame.seq <= watermark) return;
      putRow(db, "turn", frame.data.id, frame.data);
      return;
    }
    case "read":
      if (frame.seq <= marks.bot) return;
      patchRead(db, frame.data);
      return;
    case "challenge":
    case "reset":
    case "message.delta":
    case "team.classifying":
    case "account.signIn":
    case "import":
    case "document":
    case "document.update":
    case "usage":
    case "backup":
    case "reaction":
    case "approval":
    case "elicitation":
    case "notice":
    case "connector":
    case "connection":
    case "plugin":
    case "routine":
    case "routine.run":
    case "hook":
    case "run":
    case "worker":
    case "prefs":
    case "conversation.queue":
    case "pin":
    case "agent":
    case "move":
    case "voice.stt.partial":
    case "send.latency":
      return;
    default: {
      const unreachable: never = frame;
      void unreachable;
    }
  }
}

function patchRead(db: DatabaseSync, data: { readonly conversation: string; readonly readSeq: number; readonly unread: number }): void {
  const stored = readOne(db, "conversation", data.conversation, conversation);
  if (stored === undefined) return;
  putRow(db, "conversation", data.conversation, { ...stored, readSeq: data.readSeq, unread: data.unread });
}

function replaceDomain(db: DatabaseSync, domain: string, rows: readonly { readonly id: string; readonly body: unknown }[]): void {
  db.prepare("DELETE FROM cache_rows WHERE domain = ?").run(domain);
  const insert = db.prepare("INSERT INTO cache_rows (domain, row_id, ord, body) VALUES (?, ?, ?, ?)");
  rows.forEach((row, index) => {
    insert.run(domain, row.id, index, JSON.stringify(row.body));
  });
}

function putRow(db: DatabaseSync, domain: string, id: string, body: unknown): void {
  const encoded = JSON.stringify(body);
  const existing = db.prepare("SELECT ord FROM cache_rows WHERE domain = ? AND row_id = ?").get(domain, id);
  if (existing !== undefined) {
    db.prepare("UPDATE cache_rows SET body = ? WHERE domain = ? AND row_id = ?").run(encoded, domain, id);
    return;
  }
  const max = db.prepare("SELECT coalesce(max(ord), -1) AS ord FROM cache_rows WHERE domain = ?").get(domain);
  const ord = max !== undefined && typeof max.ord === "number" ? max.ord + 1 : 0;
  db.prepare("INSERT INTO cache_rows (domain, row_id, ord, body) VALUES (?, ?, ?, ?)").run(domain, id, ord, encoded);
}

function removeRow(db: DatabaseSync, domain: string, id: string): void {
  db.prepare("DELETE FROM cache_rows WHERE domain = ? AND row_id = ?").run(domain, id);
}

function dedupe(rows: readonly { id: string; body: unknown }[]): { id: string; body: unknown }[] {
  const byId = new Map<string, { id: string; body: unknown }>();
  for (const row of rows) byId.set(row.id, row);
  return [...byId.values()];
}

function readBody(db: DatabaseSync, domain: string, id: string): unknown {
  const row = db.prepare("SELECT body FROM cache_rows WHERE domain = ? AND row_id = ?").get(domain, id);
  return row === undefined ? undefined : json(row, "body");
}

function readOne<T>(db: DatabaseSync, domain: string, id: string, schema: Schema<T>): T | undefined {
  const body = readBody(db, domain, id);
  if (body === undefined) return undefined;
  const parsed = parse(schema, body);
  if (!parsed.ok) throw new Error(`cache ${domain} row does not match`);
  return parsed.value;
}

function readRows<T>(db: DatabaseSync, domain: string, schema: Schema<T>): T[] {
  return db
    .prepare("SELECT body FROM cache_rows WHERE domain = ? ORDER BY ord, row_id")
    .all(domain)
    .map((row) => {
      const parsed = parse(schema, json(row, "body"));
      if (!parsed.ok) throw new Error(`cache ${domain} row does not match`);
      return parsed.value;
    });
}

function pageLimit(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value) || value < 1) return PAGE_LIMIT;
  if (value > 500) return 500;
  return value;
}

function turnsFor(turns: readonly Turn[], conversationId: string, messages: readonly Message[]): Turn[] {
  const ids = new Set<string>();
  for (const item of messages) {
    if (item.turn !== null) ids.add(item.turn);
  }
  const picked = turns.filter(
    (item) => item.conversation === conversationId && (ids.has(item.id) || item.state === "running" || item.state === "queued"),
  );
  picked.sort((left, right) => {
    if (left.startedAt !== right.startedAt) return left.startedAt < right.startedAt ? -1 : 1;
    return compareText(left.id, right.id);
  });
  return picked;
}

function byCreated(left: { readonly createdAt: string; readonly id: string }, right: { readonly createdAt: string; readonly id: string }): number {
  return compareText(left.createdAt, right.createdAt) || compareText(left.id, right.id);
}

function byLabel(left: { readonly label: string; readonly id: string }, right: { readonly label: string; readonly id: string }): number {
  return compareText(left.label, right.label) || compareText(left.id, right.id);
}

function byPaired(left: Device, right: Device): number {
  if (left.pairedAt === null && right.pairedAt !== null) return -1;
  if (left.pairedAt !== null && right.pairedAt === null) return 1;
  if (left.pairedAt !== null && right.pairedAt !== null && left.pairedAt !== right.pairedAt) return compareText(left.pairedAt, right.pairedAt);
  return compareText(left.id, right.id);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
