import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FeatureMissingError } from "@chaeyn/classify-protocol";
import { beginTurnToken, endTurnToken, issueWorkerToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { insertMessage } from "../conversations/messages.js";
import { recordTeamRouteLog } from "../conversations/team-route-log.js";
import { UsageError } from "../daemon/errors.js";
import { DATABASE_FILENAME, dataPaths } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { readInspectTurns } from "../inspect/reads.js";
import { callMethod } from "./client.js";
import { parseInspectArgs, runInspect } from "./inspect.js";
import { parseArgs, run } from "./run.js";

describe("classify inspect parser", () => {
  it("parses turns and clamps the limit", () => {
    expect(parseArgs(["inspect", "turns"])).toEqual({ command: "inspect", inspect: { action: "turns" } });
    expect(
      parseInspectArgs([
        "turns",
        "--conversation",
        "conv-1",
        "--bot",
        "bot-1",
        "--team",
        "team-1",
        "--status",
        "queued",
        "--since",
        "2026-12-15",
        "--limit",
        "50",
      ]),
    ).toEqual({
      action: "turns",
      conversation: "conv-1",
      bot: "bot-1",
      team: "team-1",
      status: "queued",
      since: new Date(2026, 11, 15).toISOString(),
      limit: 50,
    });
    expect(
      parseInspectArgs([
        "turns",
        "--conversation=conv-2",
        "--status=failed",
        "--since=2026-12-15T01:02:03.000Z",
        "--limit=9999",
      ]),
    ).toEqual({
      action: "turns",
      conversation: "conv-2",
      status: "failed",
      since: "2026-12-15T01:02:03.000Z",
      limit: 200,
    });
    expect(() => parseInspectArgs(["turns", "--status", "error"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["turns", "--bot", "a", "--bot", "b"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["turns", "--limit", "0"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["turns", "--limit", "many"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["turns", "--since", "2026-02-31"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["turns", "--team"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["turns", "extra"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["turns", "--nope"])).toThrow(UsageError);
  });

  it("parses queue", () => {
    expect(parseInspectArgs(["queue"])).toEqual({ action: "queue" });
    expect(parseInspectArgs(["queue", "--all"])).toEqual({ action: "queue", all: true });
    expect(parseInspectArgs(["queue", "--conversation", "conv-1"])).toEqual({
      action: "queue",
      conversation: "conv-1",
    });
    expect(parseInspectArgs(["queue", "--conversation=conv-2"])).toEqual({
      action: "queue",
      conversation: "conv-2",
    });
    expect(() => parseInspectArgs(["queue", "--all", "--conversation", "conv-1"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["queue", "--conversation", "a", "--all"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["queue", "--all", "--all"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["queue", "--conversation", "a", "--conversation", "b"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["queue", "extra"])).toThrow(UsageError);
  });

  it("parses conversations", () => {
    expect(parseInspectArgs(["conversations"])).toEqual({ action: "conversations" });
    expect(
      parseInspectArgs(["conversations", "--bot", "bot-1", "--team", "team-1", "--kind", "seat"]),
    ).toEqual({
      action: "conversations",
      bot: "bot-1",
      team: "team-1",
      kind: "seat",
    });
    expect(() => parseInspectArgs(["conversations", "--kind", "briefing"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["conversations", "--bot", "a", "--bot", "b"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["conversations", "--nope"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["conversations", "extra"])).toThrow(UsageError);
  });

  it("parses thread", () => {
    expect(parseInspectArgs(["thread", "conv-1"])).toEqual({ action: "thread", conversation: "conv-1" });
    expect(
      parseInspectArgs([
        "thread",
        "conv-1",
        "--limit",
        "500",
        "--since",
        "2026-12-15T01:02:03.000Z",
        "--kinds",
        "user,assistant,progress,worker,step,user",
      ]),
    ).toEqual({
      action: "thread",
      conversation: "conv-1",
      limit: 200,
      since: "2026-12-15T01:02:03.000Z",
      kinds: ["user", "assistant", "progress", "worker", "step"],
    });
    expect(parseInspectArgs(["thread", "conv-1", "--kinds", "user,worker"])).toEqual({
      action: "thread",
      conversation: "conv-1",
      kinds: ["user", "worker"],
    });
    expect(() => parseInspectArgs(["thread"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "--limit", "5"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "conv-1", "extra"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "conv-1", "--kinds", ""])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "conv-1", "--kinds", "user,"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "conv-1", "--kinds", "user,event"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "conv-1", "--kinds", "user", "--kinds", "worker"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "conv-1", "--since", "nope"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "conv-1", "--limit", "0"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["thread", "conv-1", "--nope"])).toThrow(UsageError);
  });

  it("parses worker", () => {
    expect(parseInspectArgs(["worker", "wrk-1"])).toEqual({ action: "worker", id: "wrk-1" });
    expect(() => parseInspectArgs(["worker"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["worker", "--id", "wrk-1"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["worker", "wrk-1", "wrk-2"])).toThrow(UsageError);
  });

  it("parses logs and clamps the limit", () => {
    expect(parseInspectArgs(["logs"])).toEqual({ action: "logs" });
    expect(
      parseInspectArgs([
        "logs",
        "--grep",
        "worker",
        "--conversation",
        "conv-1",
        "--since",
        "2026-12-15T01:02:03.000Z",
        "--limit",
        "9999",
      ]),
    ).toEqual({
      action: "logs",
      grep: "worker",
      conversation: "conv-1",
      since: "2026-12-15T01:02:03.000Z",
      limit: 500,
    });
    expect(() => parseInspectArgs(["logs", "--grep", "x".repeat(201)])).toThrow(UsageError);
    expect(() => parseInspectArgs(["logs", "--grep"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["logs", "--limit", "0"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["logs", "--since", "nope"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["logs", "--conversation", "a", "--conversation", "b"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["logs", "--nope"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["logs", "extra"])).toThrow(UsageError);
  });

  it("parses route-log and rejects bad flags", () => {
    expect(parseInspectArgs(["route-log"])).toEqual({ action: "route-log", format: "text" });
    expect(parseInspectArgs(["route-log", "--json"])).toEqual({ action: "route-log", format: "json" });
    expect(parseInspectArgs(["route-log", "--jsonl"])).toEqual({ action: "route-log", format: "jsonl" });
    expect(parseInspectArgs(["route-log", "--since", "2026-12-15"])).toEqual({
      action: "route-log",
      since: new Date(2026, 11, 15).toISOString(),
      format: "text",
    });
    expect(parseInspectArgs(["route-log", "--since=2026-12-15T01:02:03.000Z", "--json"])).toEqual({
      action: "route-log",
      since: "2026-12-15T01:02:03.000Z",
      format: "json",
    });
    expect(() => parseInspectArgs(["route-log", "--json", "--jsonl"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["route-log", "--since", "nope"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["route-log", "--since", "2026-02-31"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["route-log", "--since", "a", "--since", "b"])).toThrow(UsageError);
    expect(() => parseInspectArgs(["route-log", "extra"])).toThrow(UsageError);
  });

  it("rejects an unknown inspect subcommand", () => {
    expect(() => parseInspectArgs([])).toThrow(UsageError);
    expect(() => parseInspectArgs(["nope"])).toThrow(/classify inspect turns/);
  });
});

describe("classify inspect against an older server", () => {
  it("names the missing protocol method and asks for a newer server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-inspect-old-"));
    const socketPath = join(dir, "daemon.sock");
    const methods: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string };
        methods.push(method);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id, ok: false, error: { code: "unknown_method", message: `unknown method ${method}` } }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const calls = [
        { args: { action: "turns" as const }, method: "inspect.turns", feature: "inspect.turns" },
        { args: { action: "queue" as const }, method: "inspect.queue", feature: "inspect.queue" },
        { args: { action: "conversations" as const }, method: "inspect.conversations", feature: "inspect.conversations" },
        { args: { action: "thread" as const, conversation: "conv-1" }, method: "inspect.thread", feature: "inspect.thread" },
        { args: { action: "worker" as const, id: "wrk-1" }, method: "inspect.worker", feature: "inspect.worker" },
        { args: { action: "logs" as const }, method: "inspect.logs", feature: "inspect.logs" },
        { args: { action: "route-log" as const, format: "text" as const }, method: "team.routeLog", feature: "team.routeLog" },
      ];
      for (const call of calls) {
        const refused = runInspect(call.args, socketPath);
        await expect(refused).rejects.toThrow(FeatureMissingError);
        await expect(refused).rejects.toThrow("This needs a newer Classify Server. Update Classify Server.");
        await expect(refused).rejects.toMatchObject({ missing: { side: "server", feature: call.feature } });
      }
      expect(methods).toEqual(calls.map((call) => call.method));
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const T_ACTIVE = "turn-a01";
const T_QUSER = "turn-a02";
const T_QWORKER = "turn-a03";
const T_DONE = "turn-a04";
const T_FAIL = "turn-a05";
const T_LEADSEAT = "turn-a06";
const T_SEAT = "turn-a07";
const T_OTHERSEAT = "turn-a08";

interface World {
  readonly home: string;
  readonly dataDir: string;
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly anchor: number;
  readonly mainLead: string;
  readonly mainScout: string;
  readonly mainOther: string;
  readonly leadSeat: string;
  readonly scoutSeat: string;
  readonly otherSeat: string;
  readonly soloSeat: string;
  readonly scoutToken: string;
  readonly leadToken: string;
  readonly workerToken: string;
  readonly tokenValues: readonly string[];
  readonly logLineValues: readonly string[];
}

let world: World | null = null;

function seeded(): World {
  if (world === null) throw new Error("the inspect fixture is not running");
  return world;
}

function at(offsetMs: number): string {
  return new Date(seeded().anchor + offsetMs).toISOString();
}

describe("classify inspect against a real daemon", () => {
  beforeAll(async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    await callMethod(daemon.socketPath, "bot.create", { id: "lead", name: "Lead" });
    await callMethod(daemon.socketPath, "bot.create", { id: "scout", name: "Scout" });
    await callMethod(daemon.socketPath, "bot.create", { id: "other", name: "Other" });
    await callMethod(daemon.socketPath, "bot.create", { id: "solo", name: "Solo" });
    await callMethod(daemon.socketPath, "team.create", {
      id: "team-1",
      title: "Alpha",
      coordinator: "lead",
      members: ["lead", "scout"],
    });
    await callMethod(daemon.socketPath, "team.create", {
      id: "team-2",
      title: "Beta",
      coordinator: "other",
      members: ["other", "solo"],
    });
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    const conversationId = (bot: string, kind: string, team?: string): string => {
      const row =
        team === undefined
          ? db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = ?").get(bot, kind)
          : db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = ? AND team_id = ?").get(bot, kind, team);
      if (row === undefined) throw new Error(`no ${kind} conversation for ${bot}`);
      return String(row["id"]);
    };
    const mainLead = conversationId("lead", "main");
    const mainScout = conversationId("scout", "main");
    const mainOther = conversationId("other", "main");
    const leadSeat = conversationId("lead", "seat", "team-1");
    const scoutSeat = conversationId("scout", "seat", "team-1");
    const otherSeat = conversationId("other", "seat", "team-2");
    const soloSeat = conversationId("solo", "seat", "team-2");
    const anchor = Date.now();
    const atAnchor = (offsetMs: number): string => new Date(anchor + offsetMs).toISOString();
    const insertTurn = (input: {
      readonly id: string;
      readonly conversation: string;
      readonly trigger: string;
      readonly status: string;
      readonly queued: number;
      readonly startedAt: string;
      readonly endedAt?: string | null;
      readonly prompt?: string | null;
      readonly queueOrder?: number | null;
    }): void => {
      db.prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued, prompt, queue_order)
         VALUES (?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?, ?)`,
      ).run(
        input.id,
        input.conversation,
        input.trigger,
        input.status,
        input.startedAt,
        input.endedAt ?? null,
        input.queued,
        input.prompt ?? null,
        input.queueOrder ?? null,
      );
    };
    const insertWorker = (input: {
      readonly id: string;
      readonly bot: string;
      readonly conversation: string;
      readonly turn: string;
    }): void => {
      db.prepare(
        `INSERT INTO workers (
           id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, stop_requested, seen,
           folder, capabilities, inbox, started_at, updated_at, model, account, transcript_path
         ) VALUES (?, ?, ?, ?, 'local-agent', 'claude', 'Do the work', 'running', 'Test worker', 0, 0, '/srv/work', '["rerun"]', '[]', ?, ?, 'model-a', 'acct-1', '/home/test/transcript.jsonl')`,
      ).run(input.id, input.bot, input.conversation, input.turn, atAnchor(-60_000), atAnchor(-30_000));
    };
    const message = (input: {
      readonly conversation: string;
      readonly kind: "user" | "assistant" | "progress" | "step" | "event";
      readonly text: string;
      readonly authorBotId?: string | null;
      readonly turnId?: string | null;
      readonly data?: Record<string, unknown>;
      readonly createdAt: string;
    }): void => {
      insertMessage(db, {
        id: randomUUID(),
        conversationId: input.conversation,
        kind: input.kind,
        authorBotId: input.authorBotId ?? null,
        turnId: input.turnId ?? null,
        text: input.text,
        data: input.data ?? {},
        createdAt: input.createdAt,
        unread: false,
      });
    };
    const longPrompt = `Start the stack ${"x".repeat(400)}TAILMARK`;
    insertTurn({ id: T_ACTIVE, conversation: mainScout, trigger: "user", status: "running", queued: 0, startedAt: atAnchor(-120_000) });
    insertTurn({
      id: T_QUSER,
      conversation: mainScout,
      trigger: "user",
      status: "running",
      queued: 1,
      startedAt: atAnchor(-30_000),
      queueOrder: 1,
    });
    insertTurn({
      id: T_QWORKER,
      conversation: mainScout,
      trigger: "worker",
      status: "running",
      queued: 1,
      startedAt: atAnchor(-20_000),
      prompt: "Worker wrk-1 done. First\nWorker wrk-2 PR #12 merged. Second",
      queueOrder: 2,
    });
    insertTurn({
      id: T_DONE,
      conversation: mainScout,
      trigger: "user",
      status: "done",
      queued: 0,
      startedAt: atAnchor(-300_000),
      endedAt: atAnchor(-240_000),
    });
    insertTurn({
      id: T_FAIL,
      conversation: mainOther,
      trigger: "user",
      status: "error",
      queued: 0,
      startedAt: atAnchor(-10_000),
      endedAt: atAnchor(-5_000),
    });
    insertTurn({
      id: T_LEADSEAT,
      conversation: leadSeat,
      trigger: "user",
      status: "done",
      queued: 0,
      startedAt: atAnchor(-200_000),
      endedAt: atAnchor(-150_000),
    });
    insertTurn({ id: T_SEAT, conversation: scoutSeat, trigger: "user", status: "running", queued: 0, startedAt: atAnchor(-60_000) });
    insertTurn({
      id: T_OTHERSEAT,
      conversation: otherSeat,
      trigger: "user",
      status: "done",
      queued: 0,
      startedAt: atAnchor(-400_000),
      endedAt: atAnchor(-360_000),
    });
    message({ conversation: mainScout, kind: "user", text: longPrompt, turnId: T_ACTIVE, createdAt: atAnchor(-120_000) });
    message({
      conversation: mainScout,
      kind: "assistant",
      text: "Assistant reply",
      authorBotId: "scout",
      turnId: T_ACTIVE,
      createdAt: atAnchor(-100_000),
    });
    message({
      conversation: mainScout,
      kind: "progress",
      text: "Progress note",
      authorBotId: "scout",
      turnId: T_ACTIVE,
      createdAt: atAnchor(-80_000),
    });
    message({
      conversation: mainScout,
      kind: "step",
      text: "",
      authorBotId: "scout",
      turnId: T_ACTIVE,
      data: { tool: "worker", status: "done", summary: "Started Worker", narration: null, callId: "c1", arguments: "{}", batch: "b1", result: "wrk-1" },
      createdAt: atAnchor(-60_000),
    });
    message({
      conversation: mainScout,
      kind: "step",
      text: "",
      authorBotId: "scout",
      turnId: T_ACTIVE,
      data: { tool: "shell", status: "done", summary: "Read the file", narration: null, callId: "c2", arguments: "{}", batch: "b2", result: "ok" },
      createdAt: atAnchor(-40_000),
    });
    message({
      conversation: mainScout,
      kind: "user",
      text: "waiting user turn",
      turnId: T_QUSER,
      createdAt: atAnchor(-30_000),
    });
    message({
      conversation: mainScout,
      kind: "event",
      text: "Stopped by the person",
      turnId: T_DONE,
      data: { type: "turn-stopped" },
      createdAt: atAnchor(-20_000),
    });
    message({ conversation: "team-1", kind: "user", text: "team one post", createdAt: atAnchor(-50_000) });
    message({ conversation: "team-2", kind: "user", text: "team two post", createdAt: atAnchor(-50_000) });
    message({ conversation: mainOther, kind: "user", text: "failed work", turnId: T_FAIL, createdAt: atAnchor(-10_000) });
    message({ conversation: scoutSeat, kind: "user", text: "seat work", turnId: T_SEAT, createdAt: atAnchor(-60_000) });
    insertWorker({ id: "wrk-1", bot: "scout", conversation: mainScout, turn: T_ACTIVE });
    insertWorker({ id: "wrk-team", bot: "scout", conversation: scoutSeat, turn: T_SEAT });
    insertWorker({ id: "wrk-other", bot: "other", conversation: mainOther, turn: T_FAIL });
    recordTeamRouteLog(db, {
      conversation: "team-1",
      post: "post-1",
      context: {
        post: "hello",
        leader: "lead",
        members: [
          { id: "lead", name: "Lead", scope: "Role: lead." },
          { id: "scout", name: "Scout", scope: "Role: scout." },
        ],
        named: [],
        quotedAuthor: null,
        recent: [],
      },
      attempts: [
        {
          backend: "rules",
          model: null,
          response: null,
          latencyMs: 0,
          outcome: "used",
          at: "2026-12-05T00:00:00.000Z",
        },
      ],
      backend: "rules",
      roles: [{ bot: "lead", role: "answer" }],
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    const logLines = [
      `{"ts":"2026-12-01T10:00:00.000Z","level":"info","event":"worker-end","worker":"wrk-1","marker":"inspect-test-worker"}`,
      `{"ts":"2026-12-01T10:01:00.000Z","level":"error","event":"team issue","team":"team-1","marker":"inspect-test-team"}`,
      `{"ts":"2026-12-01T10:02:00.000Z","level":"error","event":"team issue","team":"team-2","marker":"inspect-test-team2"}`,
      `{"ts":"2026-12-01T10:03:00.000Z","level":"info","event":"secret","team":"team-1","token":"classify_wrk_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn","detail":"CF-Access-Client-Id: cf-inspect-id.access CF-Access-Client-Secret: cf-inspect-secret","marker":"inspect-test-secret"}`,
    ];
    appendFileSync(dataPaths(dataDir).logFile, `${logLines.join("\n")}\n`);
    const scoutToken = beginTurnToken({ turnId: T_ACTIVE, botId: "scout", conversationId: mainScout });
    const leadToken = beginTurnToken({ turnId: T_LEADSEAT, botId: "lead", conversationId: leadSeat });
    const workerToken = issueWorkerToken(
      db,
      { workerId: "wrk-1", botId: "scout", conversationId: mainScout },
      atAnchor(0),
    );
    world = {
      home,
      dataDir,
      daemon,
      db,
      anchor,
      mainLead,
      mainScout,
      mainOther,
      leadSeat,
      scoutSeat,
      otherSeat,
      soloSeat,
      scoutToken,
      leadToken,
      workerToken,
      tokenValues: [scoutToken, leadToken, workerToken],
      logLineValues: [
        "classify_wrk_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn",
        "inspect-test-worker",
        "inspect-test-team",
        "inspect-test-team2",
        "inspect-test-secret",
      ],
    };
  });

  afterAll(async () => {
    endTurnToken(T_ACTIVE);
    endTurnToken(T_LEADSEAT);
    const current = world;
    world = null;
    if (current !== null) {
      current.db.close();
      await current.daemon.close();
    }
    removeTempHomes();
  });

  const envOf = (role: "owner" | "scout" | "lead" | "worker"): NodeJS.ProcessEnv => {
    const current = seeded();
    const base = { MARU_HOME: current.dataDir };
    if (role === "owner") return base;
    if (role === "scout") return { ...base, [TURN_TOKEN_ENV]: current.scoutToken };
    if (role === "lead") return { ...base, [TURN_TOKEN_ENV]: current.leadToken };
    return { ...base, [TURN_TOKEN_ENV]: current.workerToken };
  };

  const cli = async (args: readonly string[], role: "owner" | "scout" | "lead" | "worker" = "owner") => {
    const current = seeded();
    return run(["inspect", ...args], { env: envOf(role), home: current.home, cwd: current.home });
  };

  const expectOk = async (args: readonly string[], role: "owner" | "scout" | "lead" | "worker" = "owner"): Promise<string> => {
    const result = await cli(args, role);
    expect(result.exitCode, result.stderr).toBe(0);
    return result.stdout;
  };

  const expectForbidden = async (args: readonly string[], role: "owner" | "scout" | "lead" | "worker" = "scout"): Promise<void> => {
    const result = await cli(args, role);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/classify: /);
  };

  it("lists turns, filters by status and scope, and clips the prompt head", async () => {
    const current = seeded();
    const all = await expectOk(["turns"]);
    expect(all).toContain(T_ACTIVE);
    expect(all).toContain("running");
    expect(all).toContain("queued=0");
    expect(all).not.toContain("TAILMARK");
    expect(all).toContain("Start the stack");
    const running = await expectOk(["turns", "--status", "running"]);
    expect(running).toContain(T_ACTIVE);
    expect(running).toContain(T_SEAT);
    expect(running).not.toContain(T_QUSER);
    expect(running).not.toContain(T_QWORKER);
    expect(running).not.toContain(T_FAIL);
    const queued = await expectOk(["turns", "--status", "queued"]);
    expect(queued).toContain(T_QUSER);
    expect(queued).toContain(T_QWORKER);
    expect(queued).not.toContain(T_ACTIVE);
    const done = await expectOk(["turns", "--status", "done"]);
    expect(done).toContain(T_DONE);
    expect(done).not.toContain(T_FAIL);
    const failed = await expectOk(["turns", "--status", "failed"]);
    expect(failed).toContain(T_FAIL);
    expect(failed).toContain("error");
    expect(failed).not.toContain(T_DONE);
    const byConversation = await expectOk(["turns", "--conversation", current.mainScout, "--limit", "2"]);
    expect(byConversation).toContain(T_QWORKER);
    expect(byConversation).toContain(T_QUSER);
    expect(byConversation).not.toContain(T_ACTIVE);
    const byBot = await expectOk(["turns", "--bot", "scout"]);
    expect(byBot).toContain(T_ACTIVE);
    expect(byBot).toContain(T_SEAT);
    expect(byBot).not.toContain(T_LEADSEAT);
    expect(byBot).not.toContain(T_FAIL);
    const byTeam = await expectOk(["turns", "--team", "team-1"]);
    expect(byTeam).toContain(T_SEAT);
    expect(byTeam).toContain(T_LEADSEAT);
    expect(byTeam).not.toContain(T_ACTIVE);
    const since = await expectOk(["turns", "--conversation", current.mainScout, "--since", at(-50_000)]);
    expect(since).toContain(T_QUSER);
    expect(since).toContain(T_QWORKER);
    expect(since).not.toContain(T_ACTIVE);
    expect(since).not.toContain(T_DONE);
  });

  it("lists active and queued turns with wait age and coalesced Worker wake lines", async () => {
    const current = seeded();
    const queue = await expectOk(["queue", "--conversation", current.mainScout]);
    expect(queue).toContain(`${current.mainScout}  main/scout`);
    expect(queue).toContain(`active  ${T_ACTIVE}  user`);
    expect(queue).toContain(`queued  ${T_QUSER}  user  pos=1`);
    expect(queue).toContain(`queued  ${T_QWORKER}  worker  pos=2`);
    expect(queue).toContain("Worker wrk-1 done. First");
    expect(queue).toContain("Worker wrk-2 PR #12 merged. Second");
    const all = await expectOk(["queue", "--all"]);
    expect(all).toContain(current.mainScout);
    expect(all).toContain(current.scoutSeat);
    expect(all).not.toContain(current.mainOther);
    expect(all).not.toContain(current.otherSeat);
    const idle = await expectOk(["queue", "--conversation", "team-2"]);
    expect(idle).toBe("team-2  team/other\n  idle\n");
    const botAll = await expectOk(["queue", "--all"], "scout");
    expect(botAll).toContain(current.mainScout);
    expect(botAll).toContain(current.scoutSeat);
    expect(botAll).not.toContain(current.mainOther);
    expect(botAll).not.toContain("team-2");
    const botOwn = await expectOk(["queue"], "scout");
    expect(botOwn).toContain(current.mainScout);
    expect(botOwn).not.toContain(current.scoutSeat);
    const leadAll = await expectOk(["queue", "--all"], "lead");
    expect(leadAll).toContain(current.scoutSeat);
    expect(leadAll).not.toContain(current.mainScout);
  });

  it("lists conversations with filters, last activity, and scope", async () => {
    const current = seeded();
    const all = await expectOk(["conversations"]);
    expect(all).toContain(`${current.mainScout}  main  bot=scout  team=-`);
    expect(all).toContain(`team-1  team  bot=lead  team=-`);
    const byBot = await expectOk(["conversations", "--bot", "scout"]);
    expect(byBot).toContain(current.mainScout);
    expect(byBot).toContain(current.scoutSeat);
    expect(byBot).not.toContain(current.mainLead);
    expect(byBot).not.toContain(current.mainOther);
    const byTeam = await expectOk(["conversations", "--team", "team-1"]);
    expect(byTeam).toContain("team-1");
    expect(byTeam).toContain(current.leadSeat);
    expect(byTeam).toContain(current.scoutSeat);
    expect(byTeam).not.toContain(current.otherSeat);
    const seats = await expectOk(["conversations", "--kind", "seat"]);
    expect(seats).toContain(current.scoutSeat);
    expect(seats).not.toContain(current.mainScout);
    await expectForbidden(["conversations", "--team", "team-2"], "scout");
    const leadMember = await expectOk(["conversations", "--bot", "scout"], "lead");
    expect(leadMember).toContain(current.scoutSeat);
    expect(leadMember).not.toContain(current.mainScout);
  });

  it("lists recent thread messages, kinds, since, limit, and scope", async () => {
    const current = seeded();
    const thread = await expectOk(["thread", current.mainScout]);
    expect(thread).toContain("user  person");
    expect(thread).toContain("assistant  Scout");
    expect(thread).toContain("progress  Scout  running  Progress note");
    expect(thread).toContain("worker  Scout  running  Started Worker");
    expect(thread).toContain("step  Scout  running  Read the file");
    expect(thread).toContain("event  system  done  Stopped by the person");
    expect(thread).not.toContain("TAILMARK");
    const kinds = await expectOk([
      "thread",
      current.mainScout,
      "--kinds",
      "user,assistant,progress,worker,step",
    ]);
    expect(kinds).toContain("Progress note");
    expect(kinds).toContain("Started Worker");
    expect(kinds).toContain("Read the file");
    expect(kinds).not.toContain("Stopped by the person");
    const limit = await expectOk(["thread", current.mainScout, "--limit", "2"]);
    expect(limit).toContain("waiting user turn");
    expect(limit).toContain("Stopped by the person");
    expect(limit).toContain("more messages omitted");
    const since = await expectOk(["thread", current.mainScout, "--since", at(-70_000)]);
    expect(since).toContain("Read the file");
    expect(since).toContain("waiting user turn");
    expect(since).toContain("Stopped by the person");
    expect(since).not.toContain("Progress note");
    const teamTwo = await expectOk(["thread", "team-2"]);
    expect(teamTwo).toContain("team two post");
    const scoutOwnSeat = await expectOk(["thread", current.scoutSeat], "scout");
    expect(scoutOwnSeat).toContain("seat work");
    const scoutTeam = await expectOk(["thread", "team-1"], "scout");
    expect(scoutTeam).toContain("team one post");
    await expectForbidden(["thread", current.mainOther], "scout");
    await expectForbidden(["thread", "team-2"], "scout");
    await expectForbidden(["thread", current.leadSeat], "scout");
    const leaderMember = await expectOk(["thread", current.scoutSeat], "lead");
    expect(leaderMember).toContain("seat work");
    await expectForbidden(["thread", current.soloSeat], "lead");
    await expectForbidden(["thread", current.mainOther], "lead");
    await expectForbidden(["thread", "team-2"], "lead");
  });

  it("shows a Worker row with its recent turns and enforces Worker scope", async () => {
    const current = seeded();
    const worker = await expectOk(["worker", "wrk-1"]);
    expect(worker).toContain("id: wrk-1");
    expect(worker).toContain("model: model-a");
    expect(worker).toContain("account: acct-1");
    expect(worker).toContain("status: running");
    expect(worker).toContain("seen: no");
    expect(worker).toContain("folder: /srv/work");
    expect(worker).toContain("transcript path: /home/test/transcript.jsonl");
    expect(worker).toContain("recent turns:");
    expect(worker).toContain(T_QWORKER);
    expect(worker).toContain(T_ACTIVE);
    const teamWorker = await expectOk(["worker", "wrk-team"], "lead");
    expect(teamWorker).toContain("id: wrk-team");
    await expectForbidden(["worker", "wrk-other"], "scout");
    await expectForbidden(["worker", "wrk-1"], "lead");
    await expectForbidden(["worker", "wrk-team"], "worker");
    await expectForbidden(["worker", "wrk-other"], "worker");
    const ownWorker = await expectOk(["worker", "wrk-1"], "worker");
    expect(ownWorker).toContain("id: wrk-1");
    const workerThread = await expectOk(["thread", current.mainScout], "worker");
    expect(workerThread).toContain("Start the stack");
    await expectForbidden(["thread", current.scoutSeat], "worker");
    await expectForbidden(["conversations", "--team", "team-1"], "worker");
    const workerConversations = await expectOk(["conversations"], "worker");
    expect(workerConversations).toContain(current.mainScout);
    expect(workerConversations).not.toContain(current.scoutSeat);
    const workerTurns = await expectOk(["turns"], "worker");
    expect(workerTurns).toContain(T_ACTIVE);
    expect(workerTurns).not.toContain(T_SEAT);
  });

  it("tails, filters, and redacts the daemon log within caller scope", async () => {
    const workerLine = await expectOk(["logs", "--grep", "inspect-test-worker"]);
    expect(workerLine).toContain("2026-12-01T10:00:00.000Z  info  worker-end");
    expect(workerLine).toContain("worker=wrk-1");
    expect(workerLine).toContain("marker=inspect-test-worker");
    const conversation = await expectOk(["logs", "--grep", "inspect-test-team", "--conversation", "team-1"]);
    expect(conversation).toContain("inspect-test-team");
    expect(conversation).not.toContain("inspect-test-team2");
    const since = await expectOk(["logs", "--grep", "inspect-test-team", "--since", "2026-12-01T10:02:00.000Z"]);
    expect(since).toContain("inspect-test-team2");
    expect(since).not.toContain("2026-12-01T10:00:00.000Z");
    expect(since).not.toContain("2026-12-01T10:01:00.000Z");
    const limit = await expectOk(["logs", "--grep", "inspect-test", "--limit", "1"]);
    expect(limit).toContain("inspect-test-secret");
    expect(limit).not.toContain("inspect-test-worker");
    const secret = await expectOk(["logs", "--grep", "inspect-test-secret"]);
    expect(secret).not.toContain("classify_wrk_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn");
    expect(secret).not.toContain("cf-inspect-id.access");
    expect(secret).not.toContain("cf-inspect-secret");
    expect(secret).toContain("token=[redacted]");
    const scoutLogs = await expectOk(["logs", "--grep", "inspect-test"], "scout");
    expect(scoutLogs).toContain("inspect-test-worker");
    expect(scoutLogs).toContain("inspect-test-team");
    expect(scoutLogs).toContain("inspect-test-secret");
    expect(scoutLogs).not.toContain("inspect-test-team2");
    const scoutConversation = await expectOk(
      ["logs", "--grep", "inspect-test-team", "--conversation", "team-1"],
      "scout",
    );
    expect(scoutConversation).toContain("inspect-test-team");
    expect(scoutConversation).not.toContain("inspect-test-team2");
    await expectForbidden(["logs", "--conversation", "team-2"], "scout");
    const workerLogs = await expectOk(["logs", "--grep", "inspect-test"], "worker");
    expect(workerLogs).toContain("inspect-test-worker");
    expect(workerLogs).not.toContain("inspect-test-team");
    expect(workerLogs).not.toContain("inspect-test-secret");
    const localTeamTwo = await expectOk(["logs", "--grep", "inspect-test-team2", "--conversation", "team-2"]);
    expect(localTeamTwo).toContain("inspect-test-team2");
  });

  it("aliases route-log to team route-log", async () => {
    const inspectText = await expectOk(["route-log"]);
    const teamText = await run(["team", "route-log"], {
      env: envOf("owner"),
      home: seeded().home,
      cwd: seeded().home,
    });
    expect(inspectText).toBe(teamText.stdout);
    expect(inspectText).toContain("post-1  team-1  rules  lead:answer");
    const inspectJson = await expectOk(["route-log", "--json"]);
    const teamJson = await run(["team", "route-log", "--json"], {
      env: envOf("owner"),
      home: seeded().home,
      cwd: seeded().home,
    });
    expect(inspectJson).toBe(teamJson.stdout);
    expect(JSON.parse(inspectJson)).toHaveLength(1);
  });

  it("lets a device caller inspect across teams", () => {
    const current = seeded();
    const result = readInspectTurns(
      current.db,
      { kind: "device", id: "dev-1" },
      { team: "team-2" },
      new Date(current.anchor),
    );
    expect(result.turns.map((turn) => turn.id)).toEqual([T_OTHERSEAT]);
  });

  it("never prints turn tokens and writes nothing", async () => {
    const current = seeded();
    const counts = () =>
      current.db
        .prepare(
          "SELECT (SELECT count(*) FROM turns) AS turns, (SELECT count(*) FROM messages) AS messages, (SELECT count(*) FROM conversations) AS conversations, (SELECT count(*) FROM workers) AS workers",
        )
        .get();
    const before = counts();
    const outputs: string[] = [];
    for (const role of ["owner", "scout", "lead", "worker"] as const) {
      for (const args of [
        ["turns"],
        ["queue", "--all"],
        ["conversations"],
        ["thread", current.mainScout],
        ["worker", "wrk-1"],
        ["logs", "--grep", "inspect-test"],
      ] as const) {
        const result = await cli(args, role);
        outputs.push(result.stdout, result.stderr);
      }
    }
    for (const token of current.tokenValues) {
      for (const output of outputs) expect(output).not.toContain(token);
    }
    expect(counts()).toEqual(before);
  });
});
