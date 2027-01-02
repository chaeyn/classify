import { writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { rememberTranscriptPath } from "./transcript-paths.js";
import { reportWorkerUsage } from "./worker-usage.js";
import type { LoopHost } from "../loop/engine.js";

const NOW = "2026-03-10T09:00:00.000Z";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function hostFor(db: DatabaseSync): LoopHost {
  return { db, now: () => new Date(NOW) } as unknown as LoopHost;
}

function worker(id: string, model: string | null = null): Worker {
  return {
    id,
    bot: "bot-1",
    conversation: "conv-1",
    turn: null,
    kind: "other",
    engine: "codex",
    prompt: "Run.",
    status: "done",
    title: "Codex Worker",
    progress: null,
    activity: null,
    stopRequested: false,
    seen: true,
    device: "dev-1",
    folder: "/home/test/work",
    placement: null,
    tmux: null,
    transcript: null,
    capabilities: [],
    links: null,
    startedAt: NOW,
    updatedAt: NOW,
    account: "codex",
    ...(model === null ? {} : { model }),
  };
}

function tokenCount(total: Record<string, number>): string {
  return `${JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: total,
        last_token_usage: {
          input_tokens: 10,
          cached_input_tokens: 5,
          output_tokens: 3,
          reasoning_output_tokens: 2,
          total_tokens: 13,
        },
      },
    },
  })}\n`;
}

describe("Codex Worker usage", () => {
  it("reads the model from the turn context and keeps reasoning inside output and cache inside input", () => {
    const db = openDatabase(tempDatabaseFile());
    dbs.push(db);
    migrate(db);
    const path = tempDatabaseFile().replace(/\.db$/, ".jsonl");
    writeFileSync(
      path,
      `${JSON.stringify({ type: "session_meta", payload: { id: "synthetic-session" } })}\n` +
        `${JSON.stringify({ type: "turn_context", payload: { model: "gpt-5-codex", effort: "medium" } })}\n` +
        tokenCount({ input_tokens: 1000, cached_input_tokens: 600, output_tokens: 100, reasoning_output_tokens: 40, total_tokens: 1100 }),
    );
    const w = worker("wrk-codex");
    rememberTranscriptPath(db, w.id, path);
    reportWorkerUsage(hostFor(db), w);
    expect(
      db
        .prepare("SELECT kind, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, created_at FROM model_usage")
        .all(),
    ).toEqual([
      {
        kind: "worker",
        bot_id: "bot-1",
        conversation_id: "conv-1",
        account_id: "codex",
        model: "gpt-5-codex",
        wire: "agent",
        input: 1000,
        cache_read: 600,
        cache_write: 0,
        output: 100,
        cost_usd: null,
        created_at: NOW,
      },
    ]);
  });

  it("writes only the new delta when the same Codex Worker ends again", () => {
    const db = openDatabase(tempDatabaseFile());
    dbs.push(db);
    migrate(db);
    const path = tempDatabaseFile().replace(/\.db$/, ".jsonl");
    writeFileSync(path, tokenCount({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 }));
    const w = worker("wrk-codex-delta");
    rememberTranscriptPath(db, w.id, path);
    reportWorkerUsage(hostFor(db), w);
    writeFileSync(
      path,
      tokenCount({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 }) +
        tokenCount({ input_tokens: 250, cached_input_tokens: 140, output_tokens: 30, reasoning_output_tokens: 8, total_tokens: 280 }),
    );
    reportWorkerUsage(hostFor(db), w);
    expect(
      db
        .prepare("SELECT input, cache_read, output FROM model_usage ORDER BY id")
        .all(),
    ).toEqual([
      { input: 100, cache_read: 40, output: 20 },
      { input: 150, cache_read: 100, output: 10 },
    ]);
  });
});
