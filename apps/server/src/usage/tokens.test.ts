import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { cacheHitRate, isBackgroundUsage, METHODS, parse, tokenUsageCsv, type UsageKind } from "@chaeyn/classify-protocol";
import { createBot, deleteBot } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { recordModelUsage } from "./model-usage.js";
import { recordSkippedCall } from "./skipped.js";
import { readTokenUsage } from "./tokens.js";

const NOW = new Date("2026-03-10T18:00:00.000Z");
const TODAY = "2026-03-10T00:00:00.000Z";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

type Call = {
  readonly kind: UsageKind;
  readonly bot: string;
  readonly model?: string;
  readonly at: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number | null;
  readonly cacheWrite?: number | null;
  readonly costUsd?: number;
};

describe("token usage by bot, model, and kind", () => {
  it("sums the calls of the period per bot, model, and kind, background kinds on their own rows", () => {
    const db = open();
    record(db, [
      { kind: "chat", bot: "bot-a", at: "2026-03-10T08:00:00.000Z", input: 10_000, output: 300, cacheRead: 9_000, cacheWrite: 500 },
      { kind: "chat", bot: "bot-a", at: "2026-03-10T09:00:00.000Z", input: 12_000, output: 200, cacheRead: 11_000, cacheWrite: 100 },
      { kind: "chat", bot: "bot-a", at: "2026-03-10T10:00:00.000Z", input: 4_000, output: 50, cacheRead: null },
      { kind: "compaction", bot: "bot-a", at: "2026-03-10T10:01:00.000Z", input: 3_000, output: 400, cacheRead: null },
      { kind: "routine", bot: "bot-b", model: "model-b", at: "2026-03-10T07:00:00.000Z", input: 2_000, output: 100, cacheRead: 0, cacheWrite: 0 },
      { kind: "chat", bot: "bot-b", at: "2026-03-09T23:59:59.000Z", input: 99_000, output: 99, cacheRead: 0 },
    ]);

    const usage = readTokenUsage(db, TODAY, NOW);
    expect(usage.since).toBe(TODAY);
    expect(usage.until).toBe(NOW.toISOString());
    expect(usage.rows).toEqual([
      { bot: "bot-a", botName: "Ada", model: "model-a", kind: "chat", calls: 3, input: 26_000, output: 550, cacheRead: 20_000, cacheWrite: 600, cacheInput: 22_000, costUsd: null },
      { bot: "bot-a", botName: "Ada", model: "model-a", kind: "compaction", calls: 1, input: 3_000, output: 400, cacheRead: null, cacheWrite: null, cacheInput: 0, costUsd: null },
      { bot: "bot-b", botName: "Bea", model: "model-b", kind: "routine", calls: 1, input: 2_000, output: 100, cacheRead: 0, cacheWrite: 0, cacheInput: 2_000, costUsd: null },
    ]);
    expect(usage.rows.map((row) => isBackgroundUsage(row.kind))).toEqual([false, true, false]);
    expect(usage.rows.map(cacheHitRate)).toEqual([20_000 / 22_000, null, 0]);
    expect(parse(METHODS["usage.tokens"].result, usage).ok).toBe(true);
  });

  it("counts the model calls that were skipped in the period, per bot and kind", () => {
    const db = open();
    for (const [kind, bot, at] of [
      ["check-in", "bot-a", "2026-03-10T08:00:00.000Z"],
      ["check-in", "bot-a", "2026-03-10T08:15:00.000Z"],
      ["check-in", "bot-b", "2026-03-10T08:15:00.000Z"],
      ["check-in", "bot-a", "2026-03-09T23:59:59.000Z"],
    ] as const) {
      recordSkippedCall(db, { kind, botId: bot, createdAt: at });
    }
    recordSkippedCall(db, { kind: "routine", botId: "bot-b", routineId: "r-1", createdAt: "2026-03-10T09:00:00.000Z" });
    const usage = readTokenUsage(db, TODAY, NOW);
    expect(usage.skipped).toEqual([
      { bot: "bot-a", botName: "Ada", kind: "check-in", calls: 2 },
      { bot: "bot-b", botName: "Bea", kind: "check-in", calls: 1 },
      { bot: "bot-b", botName: "Bea", kind: "routine", calls: 1 },
    ]);
    expect(parse(METHODS["usage.tokens"].result, usage).ok).toBe(true);
    expect(parse(METHODS["usage.tokens"].result, { ...usage, skipped: undefined }).ok).toBe(false);
    const { skipped, ...older } = usage;
    expect(skipped).toHaveLength(3);
    expect(parse(METHODS["usage.tokens"].result, older).ok).toBe(true);
  });

  it("matches what the provider reported for a test day, in tokens and in cost", () => {
    const db = open();
    const reported: Call[] = [
      { kind: "chat", bot: "bot-a", at: "2026-03-10T01:00:00.000Z", input: 5_100, output: 210, cacheRead: 4_800, cacheWrite: 0 },
      { kind: "permission-review", bot: "bot-a", at: "2026-03-10T01:00:01.000Z", input: 900, output: 8, cacheRead: null },
      { kind: "worker", bot: "bot-b", model: "", at: "2026-03-10T02:00:00.000Z", input: 40_000, output: 2_000, cacheRead: 30_000, cacheWrite: 6_000, costUsd: 0.25 },
      { kind: "worker", bot: "bot-b", model: "", at: "2026-03-10T03:00:00.000Z", input: 20_000, output: 1_000, cacheRead: 19_000, cacheWrite: 0, costUsd: 0.05 },
      { kind: "routing", bot: "bot-b", at: "2026-03-10T04:00:00.000Z", input: 700, output: 40, cacheRead: 0 },
    ];
    record(db, reported);
    const rows = readTokenUsage(db, TODAY, NOW).rows;
    const sum = (pick: (row: { input: number; output: number }) => number) => rows.reduce((total, row) => total + pick(row), 0);
    expect(sum((row) => row.input)).toBe(reported.reduce((total, call) => total + call.input, 0));
    expect(sum((row) => row.output)).toBe(reported.reduce((total, call) => total + call.output, 0));
    expect(rows.reduce((total, row) => total + row.calls, 0)).toBe(reported.length);
    expect(rows.find((row) => row.kind === "worker")).toMatchObject({ model: null, calls: 2, costUsd: 0.3 });
  });

  it("keeps a deleted bot's calls under its id and name", () => {
    const db = open();
    record(db, [{ kind: "chat", bot: "bot-b", at: "2026-03-10T08:00:00.000Z", input: 100, output: 10, cacheRead: null }]);
    deleteBot(db, "bot-b", NOW.toISOString());
    expect(readTokenUsage(db, TODAY, NOW).rows).toMatchObject([{ bot: "bot-b", botName: "Bea", input: 100 }]);
  });

  it("reads a start given with an offset as the same instant", () => {
    const db = open();
    record(db, [{ kind: "chat", bot: "bot-a", at: "2026-03-10T08:00:00.000Z", input: 100, output: 10, cacheRead: null }]);
    expect(readTokenUsage(db, "2026-03-10T16:30:00+09:00", NOW).rows).toHaveLength(1);
    expect(readTokenUsage(db, "2026-03-10T16:30:00+09:00", NOW).since).toBe("2026-03-10T07:30:00.000Z");
    expect(readTokenUsage(db, "2026-03-10T08:30:00.000Z", NOW).rows).toEqual([]);
  });

  it("writes one CSV line per row with the period, the bot, and empty cells for counts not reported", () => {
    const db = open();
    record(db, [
      { kind: "chat", bot: "bot-a", at: "2026-03-10T08:00:00.000Z", input: 1_000, output: 10, cacheRead: 900, cacheWrite: 50 },
      { kind: "soul", bot: "bot-b", at: "2026-03-10T08:00:00.000Z", input: 500, output: 20, cacheRead: null, costUsd: 0.001 },
    ]);
    db.prepare("UPDATE bots SET name = ? WHERE id = 'bot-b'").run('=Bea, "the planner"');
    expect(tokenUsageCsv(readTokenUsage(db, TODAY, NOW))).toBe(
      [
        "since,until,bot_id,bot_name,model,kind,background,calls,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cache_hit_rate,cost_usd",
        `${TODAY},2026-03-10T18:00:00.000Z,bot-a,Ada,model-a,chat,no,1,1000,10,900,50,0.9000,`,
        `${TODAY},2026-03-10T18:00:00.000Z,bot-b,"'=Bea, ""the planner""",model-a,soul,yes,1,500,20,,,,0.001`,
        "",
      ].join("\r\n"),
    );
  });
});

it("sums the router and member turns of a team post, and parses with or without posts", () => {
    const db = open();
    db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('team-1', 'bot-a', 'team', ?)").run(NOW.toISOString());
    db.prepare(
      "INSERT INTO messages (id, conversation_id, seq, kind, text, data, created_at) VALUES ('post-1', 'team-1', 1, 'user', '@Ada ship it', '{}', ?)",
    ).run(NOW.toISOString());
    const turn = db.prepare(
      "INSERT INTO turns (id, conversation_id, trigger, status, started_at, team_post_id) VALUES (?, 'team-1', 'user', 'done', ?, 'post-1')",
    );
    turn.run("turn-1", NOW.toISOString());
    turn.run("turn-2", NOW.toISOString());
    recordModelUsage(
      db,
      { kind: "chat", bot: "bot-a", conversation: "seat-1", turn: "turn-1", account: "acct-1", model: "model-a", wire: "messages", at: "2026-03-10T08:00:00.000Z" },
      { input: 100, output: 10, cacheRead: 80, cacheWrite: 0 },
    );
    recordModelUsage(
      db,
      { kind: "chat", bot: "bot-b", conversation: "seat-2", turn: "turn-2", account: "acct-1", model: "model-a", wire: "messages", at: "2026-03-10T08:01:00.000Z" },
      { input: 200, output: 20, cacheRead: null, cacheWrite: null },
    );
    recordModelUsage(
      db,
      { kind: "routing", bot: "bot-a", conversation: "team-1", teamPost: "post-1", account: "typesafe", model: "jev", wire: "typesafe", at: "2026-03-10T08:02:00.000Z" },
      { input: 50, output: 5, cacheRead: null, cacheWrite: null },
    );

    const usage = readTokenUsage(db, TODAY, NOW);
    expect(usage.posts).toEqual([
      {
        post: "post-1",
        conversation: "team-1",
        text: "@Ada ship it",
        turns: 2,
        calls: 3,
        input: 350,
        output: 35,
        cacheRead: 80,
        cacheWrite: 0,
        cacheInput: 100,
        costUsd: null,
      },
    ]);
    expect(parse(METHODS["usage.tokens"].result, usage).ok).toBe(true);
    const { posts, ...older } = usage;
    expect(posts).toHaveLength(1);
    expect(parse(METHODS["usage.tokens"].result, older).ok).toBe(true);
  });

  it("keeps a deleted team post's usage under its id", () => {
    const db = open();
    db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('team-1', 'bot-a', 'team', ?)").run(NOW.toISOString());
    db.prepare(
      "INSERT INTO messages (id, conversation_id, seq, kind, text, data, created_at) VALUES ('post-1', 'team-1', 1, 'user', '@Ada ship it', '{}', ?)",
    ).run(NOW.toISOString());
    db.prepare(
      "INSERT INTO turns (id, conversation_id, trigger, status, started_at, team_post_id) VALUES ('turn-1', 'team-1', 'user', 'done', ?, 'post-1')",
    ).run(NOW.toISOString());
    recordModelUsage(
      db,
      { kind: "chat", bot: "bot-a", conversation: "team-1", turn: "turn-1", account: "acct-1", model: "model-a", wire: "messages", at: "2026-03-10T08:00:00.000Z" },
      { input: 100, output: 10, cacheRead: null, cacheWrite: null },
    );
    db.prepare("DELETE FROM messages WHERE id = 'post-1'").run();
    expect(readTokenUsage(db, TODAY, NOW).posts).toEqual([
      {
        post: "post-1",
        conversation: null,
        text: "",
        turns: 1,
        calls: 1,
        input: 100,
        output: 10,
        cacheRead: null,
        cacheWrite: null,
        cacheInput: 0,
        costUsd: null,
      },
    ]);
  });

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  createBot(db, { id: "bot-a", name: "Ada" }, NOW.toISOString());
  createBot(db, { id: "bot-b", name: "Bea" }, NOW.toISOString());
  return db;
}

function record(db: DatabaseSync, calls: readonly Call[]): void {
  for (const call of calls) {
    recordModelUsage(
      db,
      { kind: call.kind, bot: call.bot, conversation: null, account: "acct-1", model: call.model ?? "model-a", wire: "messages", at: call.at },
      {
        input: call.input,
        output: call.output,
        cacheRead: call.cacheRead,
        cacheWrite: call.cacheWrite ?? null,
        ...(call.costUsd === undefined ? {} : { costUsd: call.costUsd }),
      },
    );
  }
}
