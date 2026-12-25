import type { DatabaseSync } from "node:sqlite";
import {
  MAX_TOKEN_USAGE_BUCKETS,
  MAX_TOKEN_USAGE_ROWS,
  USAGE_KINDS,
  type TeamPostUsageRow,
  type TokenUsage,
  type TokenUsageBucket,
  type TokenUsageRow,
  type UsageKind,
} from "@chaeyn/classify-protocol";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { readSkippedCalls } from "./skipped.js";

const NAME_MAX = 200;
const POST_TEXT_MAX = 200;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SHORT_WINDOW_MS = 2 * DAY_MS;
const SHORT_BUCKET_MS = 4 * HOUR_MS;

export function readTokenUsage(db: DatabaseSync, since: string, now: Date): TokenUsage & { readonly buckets: TokenUsageBucket[] } {
  const from = new Date(since).toISOString();
  const until = now.toISOString();
  const rows = db
    .prepare(
      `SELECT model_usage.bot_id AS bot, bots.name AS bot_name, model_usage.model AS model, model_usage.kind AS kind,
         count(*) AS calls,
         sum(model_usage.input) AS input,
         sum(model_usage.output) AS output,
         sum(model_usage.cache_read) AS cache_read,
         sum(model_usage.cache_write) AS cache_write,
         coalesce(sum(CASE WHEN model_usage.cache_read IS NOT NULL THEN model_usage.input END), 0) AS cache_input,
         sum(model_usage.cost_usd) AS cost_usd
       FROM model_usage
       LEFT JOIN bots ON bots.id = model_usage.bot_id
       WHERE model_usage.created_at >= ? AND model_usage.created_at <= ?
       GROUP BY model_usage.bot_id, model_usage.model, model_usage.kind
       ORDER BY sum(model_usage.input) + sum(model_usage.output) DESC, model_usage.bot_id, model_usage.model, model_usage.kind
       LIMIT ?`,
    )
    .all(from, until, MAX_TOKEN_USAGE_ROWS)
    .map(usageRow);
  return {
    since: from,
    until,
    rows,
    skipped: readSkippedCalls(db, from, until),
    posts: readTeamPosts(db, from, until),
    buckets: readBuckets(db, from, until),
  };
}

function readBuckets(db: DatabaseSync, from: string, until: string): TokenUsageBucket[] {
  const ranges = bucketRanges(Date.parse(from), Date.parse(until));
  if (ranges.length === 0) return [];
  const bounds = ranges.slice(1).map((range) => range.from);
  const bucket = bounds.length === 0 ? "0" : `CASE ${bounds.map((_bound, index) => `WHEN created_at < ? THEN ${String(index)}`).join(" ")} ELSE ${String(ranges.length - 1)} END`;
  const rows = db
    .prepare(
      `SELECT ${bucket} AS bucket,
         sum(input) AS input,
         sum(output) AS output,
         coalesce(sum(CASE WHEN cache_read IS NOT NULL THEN input END), 0) AS cache_input,
         coalesce(sum(cache_read), 0) AS cache_read,
         coalesce(sum(cache_write), 0) AS cache_write,
         sum(cost_usd) AS cost_usd
       FROM model_usage
       WHERE created_at >= ? AND created_at <= ?
       GROUP BY bucket`,
    )
    .all(...bounds, from, until);
  const filled = new Map<number, Omit<TokenUsageBucket, "from" | "to">>();
  for (const row of rows) {
    const cost = row["cost_usd"];
    filled.set(int(row, "bucket"), {
      input: int(row, "input"),
      output: int(row, "output"),
      cacheInput: int(row, "cache_input"),
      cacheRead: int(row, "cache_read"),
      cacheWrite: int(row, "cache_write"),
      costUsd: typeof cost === "number" ? cost : null,
    });
  }
  return ranges.map((range, index) => ({
    ...range,
    ...(filled.get(index) ?? { input: 0, output: 0, cacheInput: 0, cacheRead: 0, cacheWrite: 0, costUsd: null }),
  }));
}

function bucketRanges(from: number, until: number): Array<{ readonly from: string; readonly to: string }> {
  const span = until - from;
  if (!(span > 0)) return [];
  const size = bucketSize(span);
  const ranges: Array<{ readonly from: string; readonly to: string }> = [];
  for (let start = from; start < until; start += size) {
    ranges.push({ from: new Date(start).toISOString(), to: new Date(Math.min(start + size, until)).toISOString() });
  }
  return ranges;
}

function bucketSize(span: number): number {
  if (span <= SHORT_WINDOW_MS) return SHORT_BUCKET_MS;
  const days = Math.ceil(span / DAY_MS);
  const sizeDays = Math.max(1, Math.ceil(days / MAX_TOKEN_USAGE_BUCKETS));
  return sizeDays * DAY_MS;
}

function readTeamPosts(db: DatabaseSync, from: string, until: string): TeamPostUsageRow[] {
  return db
    .prepare(
      `SELECT model_usage.team_post_id AS post,
         messages.conversation_id AS conversation,
         messages.text AS text,
         count(DISTINCT model_usage.turn_id) AS turns,
         count(*) AS calls,
         sum(model_usage.input) AS input,
         sum(model_usage.output) AS output,
         sum(model_usage.cache_read) AS cache_read,
         sum(model_usage.cache_write) AS cache_write,
         coalesce(sum(CASE WHEN model_usage.cache_read IS NOT NULL THEN model_usage.input END), 0) AS cache_input,
         sum(model_usage.cost_usd) AS cost_usd
       FROM model_usage
       LEFT JOIN messages ON messages.id = model_usage.team_post_id
       WHERE model_usage.team_post_id IS NOT NULL
         AND model_usage.created_at >= ? AND model_usage.created_at <= ?
       GROUP BY model_usage.team_post_id
       ORDER BY sum(model_usage.input) + sum(model_usage.output) DESC, model_usage.team_post_id
       LIMIT ?`,
    )
    .all(from, until, MAX_TOKEN_USAGE_ROWS)
    .map((row) => {
      const cost = row["cost_usd"];
      const body = textOrNull(row, "text") ?? "";
      return {
        post: text(row, "post"),
        conversation: textOrNull(row, "conversation"),
        text: body.length <= POST_TEXT_MAX ? body : `${body.slice(0, POST_TEXT_MAX - 1)}…`,
        turns: int(row, "turns"),
        calls: int(row, "calls"),
        input: int(row, "input"),
        output: int(row, "output"),
        cacheRead: row["cache_read"] === null ? null : int(row, "cache_read"),
        cacheWrite: row["cache_write"] === null ? null : int(row, "cache_write"),
        cacheInput: int(row, "cache_input"),
        costUsd: typeof cost === "number" ? cost : null,
      };
    });
}

function usageRow(row: Row): TokenUsageRow {
  const model = text(row, "model");
  const name = textOrNull(row, "bot_name");
  const cost = row["cost_usd"];
  return {
    bot: textOrNull(row, "bot"),
    botName: name === null || name.length === 0 ? null : name.slice(0, NAME_MAX),
    model: model.length === 0 ? null : model.slice(0, NAME_MAX),
    kind: kindOf(text(row, "kind")),
    calls: int(row, "calls"),
    input: int(row, "input"),
    output: int(row, "output"),
    cacheRead: row["cache_read"] === null ? null : int(row, "cache_read"),
    cacheWrite: row["cache_write"] === null ? null : int(row, "cache_write"),
    cacheInput: int(row, "cache_input"),
    costUsd: typeof cost === "number" ? cost : null,
  };
}

function kindOf(value: string): UsageKind {
  const known = USAGE_KINDS.find((kind) => kind === value);
  if (known === undefined) throw new Error(`unknown usage kind ${value}`);
  return known;
}
