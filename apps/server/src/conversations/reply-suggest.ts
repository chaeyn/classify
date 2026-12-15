import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  SUGGESTION_KINDS,
  SUGGESTION_TEXT_MAX,
  isPlainObject,
  type Params,
  type ReplySuggestion,
  type Result,
  type SuggestionKind,
} from "@chaeyn/maru-protocol";
import { askFast } from "../bots/soul-fast.js";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import type { LoopHost } from "../loop/engine.js";
import { backgroundTarget } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";
import { replySuggestSetting } from "../settings/settings.js";

const FAST_TIMEOUT_MS = 6_000;
const FAST_MAX_TOKENS = 160;
const PROMPT_ROWS = 8;
const ANSWER_HEAD = 400;
const ANSWER_TAIL = 1_600;
const PERSON_CLIP = 300;
const BOT_CLIP = 300;
const EXAMPLE_BOT_CLIP = 400;
const EXAMPLE_REPLY_CLIP = 200;
const STATE_MAX = 600;
const EXAMPLE_MAX = 6;
const FTS_PAIRS = 3;
const FTS_TAIL = 300;
const FTS_TERMS = 12;
const OWN_MESSAGES_MIN = 5;
const EXAMPLE_DAYS = 90;
const EXAMPLE_WINDOW_MS = 30 * 60_000;
const BASE_CONFIDENCE = 0.7;

export const SUGGEST_SYSTEM = [
  "You suggest the next message the person would send in this chat.",
  "Write it in the person's own language, length, and register, never in the bot's style. It must fit on one line.",
  "Mark cut points where the text can end on its own without changing its meaning. cuts are UTF-16 offsets in ascending order and end at the text length.",
  "Use null when the next message is not predictable. Give a confidence from 0 to 1 and one kind: go, choice, instruction, question, thanks, or other.",
  'Answer with JSON only: {"reply":"..."|null,"cuts":[...],"kind":"...","confidence":0.0}',
].join("\n");

export interface SuggestPromptRow {
  readonly id?: string;
  readonly kind: string;
  readonly author?: string;
  readonly text?: string;
  readonly answer?: boolean;
  readonly attachments?: readonly { readonly type?: string; readonly name?: string }[];
  readonly choice?: {
    readonly question: string;
    readonly options: readonly { readonly key?: string; readonly label: string }[];
  };
  readonly run?: { readonly reason: string; readonly command?: string; readonly output?: string };
  readonly secret?: { readonly label?: string; readonly reason?: string; readonly outcome?: unknown };
  readonly data?: unknown;
  readonly message?: unknown;
  readonly [key: string]: unknown;
}

interface SuggestExample {
  readonly bot: string;
  readonly reply: string;
}

interface ParsedSuggestion {
  readonly text: string | null;
  readonly cuts: readonly number[] | null;
  readonly kind: SuggestionKind | null;
  readonly confidence: number | null;
}

interface AnswerRow {
  readonly id: string;
  readonly conversationId: string;
  readonly seq: number;
  readonly kind: string;
  readonly authorBotId: string | null;
  readonly turnId: string | null;
  readonly text: string;
  readonly data: Record<string, unknown>;
  readonly createdAt: string;
}

const inFlight = new WeakMap<DatabaseSync, Map<string, Promise<Result<"conversation.suggestReply">>>>();
const markedKeys = new WeakMap<DatabaseSync, Map<string, true>>();

export async function readReplySuggestion(
  host: LoopHost,
  params: Params<"conversation.suggestReply">,
): Promise<Result<"conversation.suggestReply">> {
  const { db } = host;
  const conversation = db.prepare("SELECT id, bot_id, kind FROM conversations WHERE id = ?").get(params.conversation);
  if (conversation === undefined) throw new MethodError("not_found", `no conversation ${params.conversation}`);
  const stored = db
    .prepare("SELECT * FROM reply_suggestions WHERE conversation_id = ? AND after_seq = ?")
    .get(params.conversation, params.after);
  if (stored !== undefined) return { suggestion: suggestionOf(stored) };
  const key = `${params.conversation}\u0000${String(params.after)}`;
  const pending = inFlight.get(db)?.get(key);
  if (pending !== undefined) return pending;
  const work = compute(host, params, text(conversation, "bot_id"), text(conversation, "kind")).finally(() => {
    const map = inFlight.get(db);
    if (map?.get(key) === work) map.delete(key);
  });
  const map = inFlight.get(db) ?? new Map<string, Promise<Result<"conversation.suggestReply">>>();
  if (!inFlight.has(db)) inFlight.set(db, map);
  map.set(key, work);
  return work;
}

async function compute(
  host: LoopHost,
  params: Params<"conversation.suggestReply">,
  conversationBot: string,
  conversationKind: string,
): Promise<Result<"conversation.suggestReply">> {
  const { db } = host;
  const answer = findAnswer(db, params.conversation, params.after, conversationKind);
  if (answer === null || answer.kind !== "assistant") return { suggestion: null };
  if (newerMessage(db, params.conversation, params.after) || newerMessage(db, answer.conversationId, params.after)) {
    return { suggestion: null };
  }
  if (!turnDone(db, answer.turnId)) return { suggestion: null };
  if (!teamReady(db, params.conversation, conversationKind, answer)) return { suggestion: null };
  if (hasOwnReplyControl(db, answer, host.now())) return { suggestion: null };
  if (!replySuggestSetting(db)) return { suggestion: null };
  const target = backgroundTarget(db, host.now());
  if (target === null) return { suggestion: null };
  if (ownMessageCount(db) < OWN_MESSAGES_MIN) return { suggestion: null };
  const examples = selectExamples(db, {
    conversation: params.conversation,
    answerText: answer.text,
    answerBot: answer.authorBotId ?? conversationBot,
    now: host.now(),
  });
  const rows = promptRows(db, answer, conversationKind);
  const style = storedStyle(db);
  const body = buildSuggestBody(rows, examples, style);
  const bot = answer.authorBotId ?? conversationBot;
  const modelAnswer = await askFast(
    host,
    target,
    { kind: "reply-suggest", bot, conversation: params.conversation },
    SUGGEST_SYSTEM,
    body,
    { timeoutMs: FAST_TIMEOUT_MS, maxTokens: FAST_MAX_TOKENS },
  );
  const parsed = parseSuggestionAnswer(modelAnswer, answer.text);
  const now = host.now().toISOString();
  db.prepare(
    `INSERT INTO reply_suggestions (
      id, conversation_id, after_seq, bot_id, text, cuts, kind, confidence, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (conversation_id, after_seq) DO NOTHING`,
  ).run(
    randomUUID(),
    params.conversation,
    params.after,
    bot,
    parsed.text,
    parsed.cuts === null ? null : JSON.stringify(parsed.cuts),
    parsed.kind,
    parsed.confidence,
    now,
  );
  const row = db
    .prepare("SELECT * FROM reply_suggestions WHERE conversation_id = ? AND after_seq = ?")
    .get(params.conversation, params.after);
  return { suggestion: row === undefined ? null : suggestionOf(row) };
}

export function markReplySuggestion(
  db: DatabaseSync,
  params: Params<"conversation.suggestReply.mark">,
  now: string,
): Record<string, never> {
  const seen = markedKeys.get(db);
  if (seen?.has(params.key) === true) return {};
  const row = db.prepare("SELECT id FROM reply_suggestions WHERE id = ?").get(params.suggestion);
  if (row === undefined) throw new MethodError("not_found", `no suggestion ${params.suggestion}`);
  const column = params.event === "shown" ? "shown_at" : params.event === "used" ? "used_at" : "dismissed_at";
  db.prepare(`UPDATE reply_suggestions SET ${column} = COALESCE(${column}, ?) WHERE id = ?`).run(now, params.suggestion);
  const keys = seen ?? new Map<string, true>();
  if (!markedKeys.has(db)) markedKeys.set(db, keys);
  keys.set(params.key, true);
  return {};
}

export function buildSuggestPrompt(
  rows: readonly SuggestPromptRow[],
  examples: readonly SuggestExample[],
  style: string | null,
): string {
  return `${SUGGEST_SYSTEM}\n\n${buildSuggestBody(rows, examples, style)}`;
}

function buildSuggestBody(
  rows: readonly SuggestPromptRow[],
  examples: readonly SuggestExample[],
  style: string | null,
): string {
  const sections: string[] = [];
  if (style !== null && style.trim().length > 0) {
    sections.push(`Style summary:\n${style.slice(0, STATE_MAX)}`);
  }
  const pairs = examples.slice(0, EXAMPLE_MAX).map((example, index) => {
    const bot = clipLast(example.bot, EXAMPLE_BOT_CLIP);
    const reply = clipFirst(example.reply, EXAMPLE_REPLY_CLIP);
    return `Example ${String(index + 1)}:\nBot: ${bot}\nperson: ${reply}`;
  });
  if (pairs.length > 0) sections.push(`Examples:\n${pairs.join("\n")}`);
  const normalized = rows.map(normalizeRow);
  let answerIndex = -1;
  for (let index = normalized.length - 1; index >= 0; index -= 1) {
    const row = normalized[index];
    if (row !== undefined && row.answer === true && renderRow(row, true) !== null) {
      answerIndex = index;
      break;
    }
  }
  if (answerIndex < 0) {
    for (let index = normalized.length - 1; index >= 0; index -= 1) {
      const row = normalized[index];
      if (row !== undefined && renderRow(row, false) !== null) {
        answerIndex = index;
        break;
      }
    }
  }
  const shown: { readonly row: SuggestPromptRow; readonly answer: boolean }[] = [];
  for (const [index, row] of normalized.entries()) {
    if (renderRow(row, index === answerIndex) === null) continue;
    shown.push({ row, answer: index === answerIndex });
  }
  const lines: string[] = [];
  for (const entry of shown.slice(-PROMPT_ROWS)) {
    const rendered = renderRow(entry.row, entry.answer);
    if (rendered === null) continue;
    const author = entry.row.author ?? "";
    const label = entry.row.kind === "user" ? "person" : author.length > 0 ? author : "bot";
    lines.push(`${label}: ${rendered}`);
  }
  if (lines.length > 0) sections.push(`Conversation:\n${lines.join("\n")}`);
  return sections.join("\n\n");
}

function normalizeRow(value: SuggestPromptRow): SuggestPromptRow {
  const record = value as unknown as Record<string, unknown>;
  const nestedMessage = isPlainObject(record["message"]) ? record["message"] : null;
  const source = nestedMessage ?? record;
  const data = isPlainObject(source["data"]) ? source["data"] : null;
  const pick = (key: string): unknown => (source[key] !== undefined ? source[key] : data?.[key]);
  const kind = typeof source["kind"] === "string" ? source["kind"] : "event";
  const textValue = pick("text");
  const authorValue = value.author ?? (typeof record["author"] === "string" ? record["author"] : undefined);
  const attachments = pick("attachments");
  const choice = pick("choice");
  const run = pick("run");
  const secret = pick("secret");
  const normalized: SuggestPromptRow = {
    kind,
    text: typeof textValue === "string" ? textValue : "",
    ...(value.id === undefined ? {} : { id: value.id }),
    ...(authorValue === undefined ? {} : { author: authorValue }),
    ...(value.answer === undefined ? {} : { answer: value.answer }),
    ...(Array.isArray(attachments)
      ? {
          attachments: attachments.flatMap((entry) => {
            if (!isPlainObject(entry)) return [];
            const type =
              typeof entry["type"] === "string"
                ? entry["type"]
                : typeof entry["mimeType"] === "string"
                  ? entry["mimeType"]
                  : undefined;
            return [{ ...(type === undefined ? {} : { type }) }];
          }),
        }
      : {}),
    ...(isPlainObject(choice) ? { choice: choiceOf(choice) } : {}),
    ...(isPlainObject(run) ? { run: runOf(run) } : {}),
    ...(isPlainObject(secret) ? { secret: secretOf(secret) } : {}),
  };
  return normalized;
}

function renderRow(row: SuggestPromptRow, isAnswer: boolean): string | null {
  if (row.kind === "step" || row.kind === "event" || row.kind === "progress" || row.kind === "connect") return null;
  const attachments = (row.attachments ?? []).map((attachment) =>
    attachment.type?.startsWith("image/") === true ? "[image]" : "[file]",
  );
  if (row.kind === "user") {
    return clipFirst(joinParts(row.text ?? "", attachments), PERSON_CLIP);
  }
  if (row.kind === "assistant" || row.kind === "card" || row.kind === "file") {
    if (row.choice !== undefined) {
      const options = row.choice.options.map((option) => `- ${option.label}`);
      return joinParts(row.choice.question, options);
    }
    if (row.run !== undefined) return row.run.reason;
    if (row.secret !== undefined) {
      const label = row.secret.label ?? "";
      const reason = row.secret.reason ?? "";
      return joinParts(label, reason.length > 0 ? [reason] : []);
    }
    const body = joinParts(row.text ?? "", attachments);
    return isAnswer ? clipAnswer(body) : clipLast(body, BOT_CLIP);
  }
  return null;
}

function joinParts(body: string, extras: readonly string[]): string {
  if (extras.length === 0) return body;
  const tail = extras.join(" ");
  return body.length === 0 ? tail : `${body} ${tail}`;
}

function clipFirst(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

function clipLast(value: string, max: number): string {
  return value.length <= max ? value : value.slice(value.length - max);
}

function clipAnswer(value: string): string {
  if (value.length <= ANSWER_HEAD + ANSWER_TAIL) return value;
  return `${value.slice(0, ANSWER_HEAD)}…${value.slice(value.length - ANSWER_TAIL)}`;
}

export function parseSuggestionAnswer(answer: string, answerText: string): ParsedSuggestion {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return { text: null, cuts: null, kind: null, confidence: null };
  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1)) as unknown;
  } catch {
    return { text: null, cuts: null, kind: null, confidence: null };
  }
  if (!isPlainObject(raw)) return { text: null, cuts: null, kind: null, confidence: null };
  const rawKind = raw["kind"];
  const kind: SuggestionKind | null =
    typeof rawKind === "string"
      ? ((SUGGESTION_KINDS as readonly string[]).includes(rawKind) ? (rawKind as SuggestionKind) : "other")
      : null;
  const rawConfidence = raw["confidence"];
  const confidence = typeof rawConfidence === "number" && Number.isFinite(rawConfidence) ? rawConfidence : null;
  const reply = raw["reply"];
  if (reply === null || typeof reply !== "string") {
    return { text: null, cuts: null, kind, confidence };
  }
  if (
    reply.trim().length === 0 ||
    reply.length > SUGGESTION_TEXT_MAX ||
    /[\r\n]/.test(reply) ||
    repeatsLastSentence(reply, answerText)
  ) {
    return { text: null, cuts: null, kind, confidence };
  }
  if (confidence === null || confidence < BASE_CONFIDENCE) {
    return { text: null, cuts: null, kind, confidence };
  }
  return { text: reply, cuts: normalizeCuts(raw["cuts"], reply), kind: kind ?? "other", confidence };
}

function normalizeCuts(raw: unknown, body: string): number[] {
  const cuts: number[] = [];
  let last = 0;
  if (Array.isArray(raw)) {
    for (const value of raw) {
      if (typeof value !== "number" || !Number.isInteger(value)) continue;
      if (value <= last || value > body.length) continue;
      if (value < body.length && splitsWord(body, value)) continue;
      if (value === body.length && cuts.includes(value)) continue;
      cuts.push(value);
      last = value;
    }
  }
  if (cuts.at(-1) !== body.length) cuts.push(body.length);
  return cuts;
}

function splitsWord(value: string, at: number): boolean {
  if (at <= 0 || at >= value.length) return false;
  const before = value.charCodeAt(at - 1);
  const after = value.charCodeAt(at);
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) return true;
  const word = /[\p{L}\p{N}\p{M}]/u;
  return word.test(value[at - 1] ?? "") && word.test(value[at] ?? "");
}

function repeatsLastSentence(reply: string, answerText: string): boolean {
  const parts = answerText
    .split(/(?<=[.!?。！？])\s+|\n+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const last = parts.at(-1);
  if (last === undefined) return false;
  const normalize = (value: string) =>
    value
      .normalize("NFC")
      .toLowerCase()
      .replace(/\s+/gu, " ")
      .replace(/[.。!！?？]+$/u, "")
      .trim();
  const comparable = normalize(reply);
  return comparable.length > 0 && comparable === normalize(last);
}

interface SelectExamplesInput {
  readonly conversation: string;
  readonly answerText: string;
  readonly answerBot: string | null;
  readonly now: Date;
}

interface Candidate {
  readonly replyId: string;
  readonly conversationId: string;
  readonly conversationKind: string;
  readonly replyText: string;
  readonly replyAt: string;
  readonly replyTime: number;
  readonly seq: number;
  readonly botId: string;
  readonly botText: string;
  readonly botAt: string;
  readonly botTime: number;
  readonly botAuthor: string | null;
}

export function selectExamples(db: DatabaseSync, input: SelectExamplesInput): SuggestExample[] {
  const since = new Date(input.now.getTime() - EXAMPLE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT m.id AS id, m.conversation_id AS conversation_id, m.seq AS seq, m.text AS text, m.created_at AS created_at,
         c.kind AS conversation_kind
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE m.kind = 'user' AND m.author_bot_id IS NULL AND m.replaced_by IS NULL
         AND c.kind IN ('main', 'briefing', 'team', 'quick')
         AND length(trim(coalesce(m.text, ''))) > 0 AND length(trim(m.text)) <= ?
         AND substr(ltrim(m.text), 1, 1) <> '/'
         AND m.created_at >= ?
         AND NOT EXISTS (
           SELECT 1 FROM reply_suggestions rs WHERE rs.message_id = m.id AND rs.outcome = 'accepted'
         )
         AND NOT EXISTS (
           SELECT 1 FROM messages card
           WHERE card.id = json_extract(m.data, '$.replyTo')
             AND card.kind = 'assistant'
             AND json_extract(card.data, '$.choice') IS NOT NULL
         )`,
    )
    .all(SUGGESTION_TEXT_MAX, since);
  const candidates: Candidate[] = [];
  for (const row of rows) {
    const conversationId = text(row, "conversation_id");
    const conversationKind = text(row, "conversation_kind");
    const replyAt = text(row, "created_at");
    const replyId = text(row, "id");
    const predecessor =
      conversationKind === "team"
        ? teamPredecessor(db, conversationId, replyAt, replyId)
        : conversationPredecessor(db, conversationId, int(row, "seq"));
    if (predecessor === undefined) continue;
    if (predecessor.kind !== "assistant" && predecessor.kind !== "card" && predecessor.kind !== "file") continue;
    if (predecessor.author === null) continue;
    if (predecessor.choice) continue;
    const replyTime = Date.parse(replyAt);
    const botTime = Date.parse(predecessor.createdAt);
    if (!Number.isFinite(replyTime) || !Number.isFinite(botTime)) continue;
    const diff = replyTime - botTime;
    if (diff < 0 || diff > EXAMPLE_WINDOW_MS) continue;
    candidates.push({
      replyId,
      conversationId,
      conversationKind,
      replyText: text(row, "text"),
      replyAt,
      replyTime,
      seq: int(row, "seq"),
      botId: predecessor.id,
      botText: predecessor.text,
      botAt: predecessor.createdAt,
      botTime,
      botAuthor: predecessor.author,
    });
  }
  if (candidates.length === 0) return [];
  const chosen: Candidate[] = [];
  const used = new Set<string>();
  const terms = ftsTerms(input.answerText);
  if (terms.length > 0) {
    const match = terms.map((term) => `"${term}"`).join(" OR ");
    const scored = db
      .prepare(
        `SELECT p.id AS id, bm25(messages_fts) AS score
         FROM messages_fts
         JOIN messages p ON p.rowid = messages_fts.rowid
         WHERE messages_fts MATCH ?`,
      )
      .all(match);
    const scores = new Map<string, number>();
    for (const row of scored) {
      const score = row["score"];
      if (typeof score === "number" && Number.isFinite(score)) scores.set(text(row, "id"), score);
    }
    const matching = candidates
      .filter((candidate) => scores.has(candidate.botId))
      .sort(
        (left, right) =>
          (scores.get(left.botId) ?? 0) - (scores.get(right.botId) ?? 0) ||
          sameBotRank(left, input.answerBot) - sameBotRank(right, input.answerBot) ||
          right.replyTime - left.replyTime ||
          (right.replyId < left.replyId ? -1 : right.replyId > left.replyId ? 1 : 0),
      );
    for (const candidate of matching) {
      if (chosen.length >= FTS_PAIRS) break;
      const key = `${candidate.botId}\u0000${candidate.replyId}`;
      if (used.has(key)) continue;
      used.add(key);
      chosen.push(candidate);
    }
  }
  const recent = [...candidates].sort(
    (left, right) =>
      right.replyTime - left.replyTime || (left.replyId < right.replyId ? -1 : left.replyId > right.replyId ? 1 : 0),
  );
  for (const candidate of recent) {
    if (chosen.length >= EXAMPLE_MAX) break;
    const key = `${candidate.botId}\u0000${candidate.replyId}`;
    if (used.has(key)) continue;
    used.add(key);
    chosen.push(candidate);
  }
  return chosen.map((candidate) => ({ bot: candidate.botText, reply: candidate.replyText }));
}

function sameBotRank(candidate: Candidate, answerBot: string | null): number {
  return answerBot !== null && candidate.botAuthor === answerBot ? 0 : 1;
}

function ftsTerms(answerText: string): string[] {
  const tail = answerText.slice(-FTS_TAIL).normalize("NFC").toLowerCase();
  const words = tail.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(0, FTS_TERMS);
}

interface Predecessor {
  readonly id: string;
  readonly kind: string;
  readonly author: string | null;
  readonly text: string;
  readonly createdAt: string;
  readonly choice: boolean;
}

function conversationPredecessor(db: DatabaseSync, conversationId: string, seq: number): Predecessor | undefined {
  const row = db
    .prepare(
      `SELECT id, kind, author_bot_id, text, data, created_at
       FROM messages
       WHERE conversation_id = ? AND seq < ? AND replaced_by IS NULL
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(conversationId, seq);
  return row === undefined ? undefined : predecessorOf(row);
}

function teamPredecessor(
  db: DatabaseSync,
  teamId: string,
  replyAt: string,
  replyId: string,
): Predecessor | undefined {
  const row = db
    .prepare(
      `SELECT id, kind, author_bot_id, text, data, created_at FROM (
         SELECT m.id AS id, m.seq AS seq, m.kind AS kind, m.author_bot_id AS author_bot_id, m.text AS text, m.data AS data, m.created_at AS created_at
         FROM messages m
         WHERE m.conversation_id = ? AND m.replaced_by IS NULL AND m.kind IN ('user', 'assistant')
         UNION ALL
         SELECT m.id AS id, m.seq AS seq, m.kind AS kind, m.author_bot_id AS author_bot_id, m.text AS text, m.data AS data, m.created_at AS created_at
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         WHERE c.kind = 'seat' AND c.team_id = ? AND m.replaced_by IS NULL AND m.kind = 'assistant'
       ) t
       WHERE t.created_at <= ? AND t.id <> ?
       ORDER BY julianday(t.created_at) DESC, t.seq DESC
       LIMIT 1`,
    )
    .get(teamId, teamId, replyAt, replyId);
  return row === undefined ? undefined : predecessorOf(row);
}

function predecessorOf(row: Row): Predecessor {
  const rawData = textOrNull(row, "data");
  let data: Record<string, unknown> = {};
  if (rawData !== null) {
    try {
      const parsed = JSON.parse(rawData) as unknown;
      if (isPlainObject(parsed)) data = parsed;
    } catch {
      data = {};
    }
  }
  return {
    id: text(row, "id"),
    kind: text(row, "kind"),
    author: textOrNull(row, "author_bot_id"),
    text: textOrNull(row, "text") ?? "",
    createdAt: text(row, "created_at"),
    choice: data["choice"] !== undefined && data["choice"] !== null,
  };
}

function findAnswer(
  db: DatabaseSync,
  conversationId: string,
  after: number,
  conversationKind: string,
): AnswerRow | null {
  const direct = db
    .prepare(
      `SELECT id, conversation_id, seq, kind, author_bot_id, turn_id, text, data, created_at
       FROM messages
       WHERE conversation_id = ? AND seq = ? AND replaced_by IS NULL`,
    )
    .get(conversationId, after);
  if (direct !== undefined) return answerOf(direct);
  if (conversationKind !== "team") return null;
  const seat = db
    .prepare(
      `SELECT m.id, m.conversation_id, m.seq, m.kind, m.author_bot_id, m.turn_id, m.text, m.data, m.created_at
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE c.kind = 'seat' AND c.team_id = ? AND m.seq = ? AND m.replaced_by IS NULL AND m.kind = 'assistant'
       ORDER BY m.created_at DESC, m.id DESC LIMIT 1`,
    )
    .get(conversationId, after);
  return seat === undefined ? null : answerOf(seat);
}

function answerOf(row: Row): AnswerRow {
  const rawData = textOrNull(row, "data");
  let data: Record<string, unknown> = {};
  if (rawData !== null) {
    try {
      const parsed = JSON.parse(rawData) as unknown;
      if (isPlainObject(parsed)) data = parsed;
    } catch {
      data = {};
    }
  }
  return {
    id: text(row, "id"),
    conversationId: text(row, "conversation_id"),
    seq: int(row, "seq"),
    kind: text(row, "kind"),
    authorBotId: textOrNull(row, "author_bot_id"),
    turnId: textOrNull(row, "turn_id"),
    text: textOrNull(row, "text") ?? "",
    data,
    createdAt: text(row, "created_at"),
  };
}

function newerMessage(db: DatabaseSync, conversationId: string, after: number): boolean {
  return (
    db
      .prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND seq > ? AND replaced_by IS NULL LIMIT 1")
      .get(conversationId, after) !== undefined
  );
}

function turnDone(db: DatabaseSync, turnId: string | null): boolean {
  if (turnId === null) return true;
  const row = db.prepare("SELECT status, trigger FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) return false;
  if (text(row, "status") !== "done") return false;
  const trigger = text(row, "trigger");
  return trigger === "user" || trigger === "retry" || trigger === "resume";
}


function seatTeamId(db: DatabaseSync, conversationId: string): string | null {
  const row = db.prepare("SELECT team_id FROM conversations WHERE id = ?").get(conversationId);
  return row === undefined ? null : textOrNull(row, "team_id");
}

function teamReady(
  db: DatabaseSync,
  conversationId: string,
  conversationKind: string,
  answer: AnswerRow,
): boolean {
  const teamId =
    conversationKind === "team"
      ? conversationId
      : conversationKind === "seat"
        ? seatTeamId(db, conversationId)
        : null;
  if (teamId === null) return true;
  const post = db
    .prepare(
      `SELECT id, data, created_at FROM messages
       WHERE conversation_id = ? AND kind = 'user' AND replaced_by IS NULL
         AND json_extract(data, '$.teamRoute') IS NOT NULL
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(teamId);
  if (post === undefined) return true;
  if (answer.createdAt < text(post, "created_at")) return false;
  const data = parseData(textOrNull(post, "data"));
  const route = data["teamRoute"];
  if (!isPlainObject(route)) return true;
  const roles = Array.isArray(route["roles"]) ? route["roles"] : [];
  const done = new Set(
    Array.isArray(route["done"]) ? route["done"].filter((entry): entry is string => typeof entry === "string") : [],
  );
  for (const role of roles) {
    if (!isPlainObject(role)) continue;
    if ((role["role"] === "answer" || role["role"] === "work") && typeof role["bot"] === "string" && !done.has(role["bot"])) {
      return false;
    }
  }
  const newer = db
    .prepare(
      `SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE m.replaced_by IS NULL AND m.created_at > ?
         AND ((m.conversation_id = ? AND m.kind IN ('user', 'assistant'))
           OR (c.kind = 'seat' AND c.team_id = ? AND m.kind = 'assistant'))
       LIMIT 1`,
    )
    .get(answer.createdAt, teamId, teamId);
  return newer === undefined;
}

function hasOwnReplyControl(db: DatabaseSync, answer: AnswerRow, now: Date): boolean {
  const choice = answer.data["choice"];
  if (isPlainObject(choice) && choice["answer"] === undefined) return true;
  const run = answer.data["run"];
  if (isPlainObject(run) && run["outcome"] === undefined) return true;
  const secret = answer.data["secret"];
  if (isPlainObject(secret) && secret["outcome"] === undefined) return true;
  return (
    db
      .prepare("SELECT 1 FROM approvals WHERE conversation_id = ? AND status = 'pending' AND expires_at > ? LIMIT 1")
      .get(answer.conversationId, now.toISOString()) !== undefined
  );
}

function ownMessageCount(db: DatabaseSync): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE m.kind = 'user' AND m.author_bot_id IS NULL AND m.replaced_by IS NULL AND c.kind <> 'seat'`,
    )
    .get();
  return row === undefined ? 0 : int(row, "n");
}

function storedStyle(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'reply.style'").get();
  if (row === undefined) return null;
  try {
    const parsed = JSON.parse(text(row, "value")) as unknown;
    if (!isPlainObject(parsed)) return null;
    const value = parsed["text"];
    return typeof value === "string" && value.trim().length > 0 ? value.slice(0, STATE_MAX) : null;
  } catch {
    return null;
  }
}

function promptRows(db: DatabaseSync, answer: AnswerRow, conversationKind: string): SuggestPromptRow[] {
  const rows =
    conversationKind === "team"
      ? db
          .prepare(
            `SELECT m.id AS id, m.kind AS kind, m.text AS text, m.data AS data, m.author_bot_id AS author_bot_id, m.created_at AS created_at,
               bots.name AS bot_name, m.seq AS seq
             FROM messages m
             JOIN conversations c ON c.id = m.conversation_id
             LEFT JOIN bots ON bots.id = m.author_bot_id
             WHERE m.replaced_by IS NULL
               AND m.created_at <= ?
               AND ((m.conversation_id = ? AND m.kind IN ('user', 'assistant'))
                 OR (c.kind = 'seat' AND c.team_id = ? AND m.kind = 'assistant'))
             ORDER BY m.created_at ASC, m.seq ASC`,
          )
          .all(answer.createdAt, answer.conversationId, answer.conversationId)
      : db
          .prepare(
            `SELECT m.id AS id, m.kind AS kind, m.text AS text, m.data AS data, m.author_bot_id AS author_bot_id, m.created_at AS created_at,
               bots.name AS bot_name, m.seq AS seq
             FROM messages m
             LEFT JOIN bots ON bots.id = m.author_bot_id
             WHERE m.conversation_id = ? AND m.replaced_by IS NULL AND m.seq <= ?
             ORDER BY m.seq ASC`,
          )
          .all(answer.conversationId, answer.seq);
  return rows.map((row) => {
    const kind = text(row, "kind");
    const data = parseData(textOrNull(row, "data"));
    const botName = textOrNull(row, "bot_name");
    return {
      id: text(row, "id"),
      kind,
      author: kind === "user" ? "person" : botName ?? "bot",
      text: textOrNull(row, "text") ?? "",
      answer: text(row, "id") === answer.id,
      ...(attachmentsOf(data["attachments"]).length === 0 ? {} : { attachments: attachmentsOf(data["attachments"]) }),
      ...(isPlainObject(data["choice"]) ? { choice: choiceOf(data["choice"]) } : {}),
      ...(isPlainObject(data["run"]) ? { run: runOf(data["run"]) } : {}),
      ...(isPlainObject(data["secret"]) ? { secret: secretOf(data["secret"]) } : {}),
    };
  });
}

function parseData(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function attachmentsOf(value: unknown): readonly { readonly type?: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const type = typeof entry["type"] === "string" ? entry["type"] : undefined;
    return [{ ...(type === undefined ? {} : { type }) }];
  });
}

function choiceOf(value: Record<string, unknown>): NonNullable<SuggestPromptRow["choice"]> {
  const question = typeof value["question"] === "string" ? value["question"] : "";
  const options = Array.isArray(value["options"])
    ? value["options"].flatMap((option) => {
        if (!isPlainObject(option)) return [];
        const label = typeof option["label"] === "string" ? option["label"] : "";
        return [{ label }];
      })
    : [];
  return { question, options };
}

function runOf(value: Record<string, unknown>): NonNullable<SuggestPromptRow["run"]> {
  return { reason: typeof value["reason"] === "string" ? value["reason"] : "" };
}

function secretOf(value: Record<string, unknown>): NonNullable<SuggestPromptRow["secret"]> {
  const label = typeof value["label"] === "string" ? value["label"] : undefined;
  const reason = typeof value["reason"] === "string" ? value["reason"] : undefined;
  return {
    ...(label === undefined ? {} : { label }),
    ...(reason === undefined ? {} : { reason }),
  };
}

function suggestionOf(row: Row): ReplySuggestion | null {
  const body = textOrNull(row, "text");
  const rawCuts = textOrNull(row, "cuts");
  if (body === null || rawCuts === null) return null;
  let cuts: unknown;
  try {
    cuts = JSON.parse(rawCuts);
  } catch {
    return null;
  }
  if (!Array.isArray(cuts) || cuts.length === 0 || !cuts.every((value): value is number => typeof value === "number")) {
    return null;
  }
  const rawKind = textOrNull(row, "kind");
  const kind =
    rawKind !== null && (SUGGESTION_KINDS as readonly string[]).includes(rawKind) ? (rawKind as SuggestionKind) : "other";
  return {
    id: text(row, "id"),
    after: int(row, "after_seq"),
    text: body,
    cuts,
    kind,
  };
}
