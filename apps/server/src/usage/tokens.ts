import type { DatabaseSync } from "node:sqlite";
import {
  MAX_TOKEN_USAGE_ROWS,
  USAGE_KINDS,
  type TeamPostUsageRow,
  type TokenUsage,
  type TokenUsageRow,
  type UsageKind,
} from "@chaeyn/classify-protocol";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { readSkippedCalls } from "./skipped.js";

const NAME_MAX = 200;
const POST_TEXT_MAX = 200;

export function readTokenUsage(db: DatabaseSync, since: string, now: Date): TokenUsage {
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
  };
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
