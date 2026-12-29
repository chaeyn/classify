import type { DatabaseSync } from "node:sqlite";
import {
  CATCH_UP_AWAY_MINUTES,
  CATCH_UP_ITEMS_MAX,
  CATCH_UP_MIN_MESSAGES,
  CATCH_UP_TEXT_MAX,
  array,
  catchUpItem,
  object,
  parse,
  type CatchUp,
  type CatchUpItem,
  type Message,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { askFast } from "../bots/soul-fast.js";
import { int, text, textOrNull } from "../db/rows.js";
import type { LoopHost } from "../loop/engine.js";
import { backgroundTarget } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";
import { commentFallback } from "./comments.js";
import { listStoredMessages } from "./messages.js";
import { UNREAD_ROW } from "./read.js";

const LINE_LIMIT = 300;
const PROMPT_LIMIT = 12_000;

const SYSTEM = [
  "You help a person catch up on a chat they were away from. Read the new messages, oldest first.",
  "done lists what the bots finished: merged pull requests, finished Workers, files sent, other finished work. At most 4 lines.",
  "decide lists what needs the person's answer or decision: open questions, approvals, failures. At most 4 lines.",
  "ref is the number of the message a line is about. Each text is one short line under 100 characters, in the language the messages use.",
  "Leave a list empty when nothing fits. Never invent work that the messages do not show.",
  'Answer with JSON only: {"done":[{"ref":1,"text":"..."}],"decide":[{"ref":2,"text":"..."}]}',
].join("\n");

interface Position {
  readonly conversation: string;
  readonly after: number;
}

interface Arrived {
  readonly rows: readonly Message[];
  readonly count: number;
  readonly through: number;
  readonly since: string | null;
  readonly conversations: readonly string[];
}

interface Found {
  readonly done: CatchUpItem[];
  readonly decide: CatchUpItem[];
}

export function catchUpDue(awayMinutes: number, count: number): boolean {
  return awayMinutes >= CATCH_UP_AWAY_MINUTES && count >= CATCH_UP_MIN_MESSAGES;
}

export async function readCatchUp(host: LoopHost, params: Params<"conversation.catchUp">): Promise<Result<"conversation.catchUp">> {
  const { db } = host;
  requireConversation(db, params.conversation);
  const stored = db
    .prepare("SELECT view, dismissed FROM catch_ups WHERE conversation_id = ? AND after_seq = ?")
    .get(params.conversation, params.after);
  if (stored !== undefined && int(stored, "dismissed") === 1) return { catchUp: null };
  const arrived = arrivedSince(db, params.conversation, params.after);
  if (!catchUpDue(params.awayMinutes, arrived.count)) return { catchUp: null };
  const found = structure(db, arrived, host.now());
  const kept = stored === undefined ? null : storedLines(textOrNull(stored, "view"));
  const model = kept ?? withoutFound(await summarize(host, params.conversation, arrived), found);
  const view: CatchUp = {
    after: params.after,
    through: arrived.through,
    count: arrived.count,
    ...(model === null
      ? { source: "structure", done: found.done.slice(0, CATCH_UP_ITEMS_MAX), decide: found.decide.slice(0, CATCH_UP_ITEMS_MAX) }
      : { source: "model", done: model.done.slice(0, CATCH_UP_ITEMS_MAX), decide: merged(found.decide, model.decide) }),
  };
  if (model !== null && kept === null) {
    db.prepare(
      `INSERT INTO catch_ups (conversation_id, after_seq, view, dismissed, created_at) VALUES (?, ?, ?, 0, ?)
       ON CONFLICT (conversation_id, after_seq) DO UPDATE SET view = excluded.view WHERE catch_ups.view IS NULL`,
    ).run(params.conversation, params.after, JSON.stringify(model), host.now().toISOString());
  }
  return { catchUp: view };
}

export function dismissCatchUp(db: DatabaseSync, params: Params<"conversation.catchUp.dismiss">, now = new Date()): Record<string, never> {
  requireConversation(db, params.conversation);
  db.prepare(
    `INSERT INTO catch_ups (conversation_id, after_seq, view, dismissed, created_at) VALUES (?, ?, NULL, 1, ?)
     ON CONFLICT (conversation_id, after_seq) DO UPDATE SET dismissed = 1`,
  ).run(params.conversation, params.after, now.toISOString());
  return {};
}

function requireConversation(db: DatabaseSync, conversation: string): void {
  if (db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(conversation) === undefined) {
    throw new MethodError("not_found", `no conversation ${conversation}`);
  }
}

const storedModel = object({ done: array(catchUpItem, { max: CATCH_UP_ITEMS_MAX }), decide: array(catchUpItem, { max: CATCH_UP_ITEMS_MAX }) });

function storedLines(raw: string | null): Found | null {
  if (raw === null) return null;
  const parsed = parse(storedModel, JSON.parse(raw));
  return parsed.ok ? { done: [...parsed.value.done], decide: [...parsed.value.decide] } : null;
}

function arrivedSince(db: DatabaseSync, conversation: string, after: number): Arrived {
  const sinceRow = db
    .prepare("SELECT max(created_at) AS at FROM messages WHERE conversation_id = ? AND seq <= ?")
    .get(conversation, after);
  const since = sinceRow === undefined ? null : textOrNull(sinceRow, "at");
  const seats = db
    .prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ? ORDER BY id")
    .all(conversation)
    .map((row) => text(row, "id"));
  const positions: Position[] = [
    { conversation, after },
    ...seats.map((seat) => ({ conversation: seat, after: seqAt(db, seat, since) })),
  ];
  const countRow = db.prepare(`SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND seq > ? AND ${UNREAD_ROW}`);
  const count = positions.reduce((sum, position) => sum + int(countRow.get(position.conversation, position.after) ?? { n: 0 }, "n"), 0);
  const rows = positions
    .flatMap((position) => listStoredMessages(db, position.conversation, position.after).map((stored) => stored.message))
    .sort((left, right) => (left.createdAt === right.createdAt ? 0 : left.createdAt < right.createdAt ? -1 : 1));
  const last = db.prepare("SELECT coalesce(max(seq), 0) AS seq FROM messages WHERE conversation_id = ?").get(conversation);
  return { rows, count, through: last === undefined ? after : int(last, "seq"), since, conversations: [conversation, ...seats] };
}

function seqAt(db: DatabaseSync, conversation: string, since: string | null): number {
  if (since === null) return 0;
  const row = db.prepare("SELECT coalesce(max(seq), 0) AS seq FROM messages WHERE conversation_id = ? AND created_at <= ?").get(conversation, since);
  return row === undefined ? 0 : int(row, "seq");
}

function structure(db: DatabaseSync, arrived: Arrived, now: Date): Found {
  const placed: { item: CatchUpItem; at: number; list: "done" | "decide" }[] = [];
  const add = (list: "done" | "decide", message: Message, kind: CatchUpItem["kind"], raw: string) => {
    const line = oneLine(raw, CATCH_UP_TEXT_MAX);
    if (line.length === 0) return;
    placed.push({ list, at: arrived.rows.indexOf(message), item: { message: message.id, kind, text: line } });
  };
  for (const message of arrived.rows) {
    if (message.kind === "card" && message.error !== undefined) add("decide", message, "failed", message.text);
    if (message.kind !== "assistant") continue;
    if (message.choice !== undefined && message.choice.answer === undefined) add("decide", message, "ask", message.choice.question);
    if (message.run !== undefined && message.run.outcome === undefined) add("decide", message, "approval", message.run.reason);
    if (message.secret !== undefined && message.secret.outcome === undefined && Date.parse(message.secret.expiresAt) > now.getTime()) {
      add("decide", message, "approval", message.secret.label);
    }
    if (message.post === "file" || message.attachments.length > 0) {
      add("done", message, "file", message.attachments.map((attachment) => attachment.name).join(", ") || message.text);
    }
  }
  const bubbles = arrived.rows.filter((message) => message.kind === "assistant" || message.kind === "card");
  if (bubbles.length > 0) {
    const marks = arrived.conversations.map(() => "?").join(", ");
    const ended = db
      .prepare(
        `SELECT title, status, updated_at FROM workers
         WHERE conversation_id IN (${marks}) AND status IN ('done', 'failed') AND seen = 0 AND updated_at > ?
         ORDER BY updated_at, id`,
      )
      .all(...arrived.conversations, arrived.since ?? "");
    for (const row of ended) {
      const at = text(row, "updated_at");
      const target = bubbles.find((message) => message.createdAt >= at) ?? bubbles.at(-1);
      if (target === undefined) continue;
      if (text(row, "status") === "failed") add("decide", target, "failed", text(row, "title"));
      else add("done", target, "worker", text(row, "title"));
    }
  }
  const ordered = placed.map((entry, index) => ({ ...entry, index })).sort((left, right) => left.at - right.at || left.index - right.index);
  return {
    done: ordered.filter((entry) => entry.list === "done").map((entry) => entry.item),
    decide: ordered.filter((entry) => entry.list === "decide").map((entry) => entry.item),
  };
}

function withoutFound(model: Found | null, found: Found): Found | null {
  if (model === null) return null;
  const taken = new Set(found.decide.map((item) => item.message));
  return { done: model.done, decide: model.decide.filter((item) => !taken.has(item.message)) };
}

function merged(found: readonly CatchUpItem[], asked: readonly CatchUpItem[]): CatchUpItem[] {
  return [...found, ...asked].slice(0, CATCH_UP_ITEMS_MAX);
}

async function summarize(host: LoopHost, conversation: string, arrived: Arrived): Promise<Found | null> {
  const target = backgroundTarget(host.db);
  if (target === null) return null;
  const names = botNames(host.db, arrived.conversations);
  const lines = arrived.rows.flatMap((message) => {
    const body = lineOf(message);
    if (body === null) return [];
    const author = message.kind === "user" ? "Person" : (names.get(message.conversation) ?? "Bot");
    return [{ message, text: `${author}: ${oneLine(body, LINE_LIMIT)}` }];
  });
  const shown: { message: Message; line: string }[] = [];
  let size = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const entry = lines[index];
    if (entry === undefined) continue;
    const line = `[${String(index + 1)}] ${entry.text}`;
    if (size + line.length + 1 > PROMPT_LIMIT) break;
    size += line.length + 1;
    shown.unshift({ message: entry.message, line });
  }
  if (shown.length === 0) return null;
  const owner = host.db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(conversation);
  const call = { kind: "catch-up" as const, bot: owner === undefined ? null : textOrNull(owner, "bot_id"), conversation };
  const answer = await askFast(host, target, call, SYSTEM, shown.map((entry) => entry.line).join("\n"));
  const byRef = new Map(lines.map((entry, index) => [index + 1, entry.message]));
  return parseAnswer(answer, byRef);
}

function lineOf(message: Message): string | null {
  switch (message.kind) {
    case "user":
      return message.text.trim().length > 0 ? message.text : (commentFallback(message.comments ?? []) ?? message.text);
    case "card":
      return message.text;
    case "assistant": {
      const parts = [message.text];
      if (message.choice !== undefined) parts.push(`(asks: ${message.choice.question})`);
      if (message.run !== undefined) parts.push(`(asks to run: ${message.run.command})`);
      if (message.attachments.length > 0) parts.push(`(sent files: ${message.attachments.map((attachment) => attachment.name).join(", ")})`);
      return parts.join(" ");
    }
    default:
      return null;
  }
}

function parseAnswer(answer: string, byRef: ReadonlyMap<number, Message>): Found | null {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const read = (list: unknown, kind: CatchUpItem["kind"]): CatchUpItem[] | null => {
    if (!Array.isArray(list)) return null;
    const items: CatchUpItem[] = [];
    for (const entry of list) {
      if (typeof entry !== "object" || entry === null) continue;
      const { ref, text: body } = entry as Record<string, unknown>;
      const message = typeof ref === "number" ? byRef.get(ref) : undefined;
      if (message === undefined || typeof body !== "string") continue;
      const line = oneLine(body, CATCH_UP_TEXT_MAX);
      if (line.length > 0) items.push({ message: message.id, kind, text: line });
    }
    return items;
  };
  const done = read(record["done"], "note");
  const decide = read(record["decide"], "question");
  return done === null || decide === null ? null : { done, decide };
}

function botNames(db: DatabaseSync, conversations: readonly string[]): Map<string, string> {
  const marks = conversations.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT conversations.id AS id, bots.name AS name FROM conversations JOIN bots ON bots.id = conversations.bot_id WHERE conversations.id IN (${marks})`)
    .all(...conversations);
  return new Map(rows.map((row) => [text(row, "id"), text(row, "name")]));
}

function oneLine(value: string, max: number): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}
