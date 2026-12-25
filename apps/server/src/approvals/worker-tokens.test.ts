import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { LoopHost } from "../loop/engine.js";
import { createBot } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { dismissWorker, settleWorker } from "../workers/workers.js";
import { gateBot, WORKER_REFUSAL } from "./gate.js";
import { beginTurnToken, callerFromToken, endTurnToken } from "./token.js";
import { hashWorkerToken, issueWorkerToken, revokeWorkerToken, workerGrantForToken } from "./worker-tokens.js";

const NOW = "2026-01-02T03:04:05.000Z";
const LATER = "2026-01-03T03:04:05.000Z";
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  databases.push(db);
  migrate(db);
  createBot(db, { id: "bot-1", name: "Ada", conversation: "conv-1" }, NOW);
  return db;
}

function insertWorker(db: DatabaseSync, id: string, status = "running"): void {
  db.prepare(
    `INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, capabilities, started_at, updated_at)
     VALUES (?, 'bot-1', 'conv-1', 'local-agent', 'Say hello', ?, 'Test worker', '["rerun"]', ?, ?)`,
  ).run(id, status, NOW, NOW);
}

function grantOf(workerId: string) {
  return { workerId, botId: "bot-1", conversationId: "conv-1" };
}

describe("worker tokens", () => {
  it("issues a prefixed token, stores only its hash, and looks it up until revoked", () => {
    const db = open();
    insertWorker(db, "wrk-1");
    const token = issueWorkerToken(db, grantOf("wrk-1"), NOW);
    expect(token).toMatch(/^classify_wrk_[A-Za-z0-9_-]{43}$/);
    const row = db.prepare("SELECT token_hash, bot_id, conversation_id, created_at, revoked_at FROM worker_tokens").get();
    expect(row).toEqual({
      token_hash: hashWorkerToken(token),
      bot_id: "bot-1",
      conversation_id: "conv-1",
      created_at: NOW,
      revoked_at: null,
    });
    expect(JSON.stringify(row)).not.toContain(token);
    expect(workerGrantForToken(db, token)).toEqual(grantOf("wrk-1"));
    expect(workerGrantForToken(db, `classify_wrk_${randomBytes(32).toString("base64url")}`)).toBeNull();
    expect(workerGrantForToken(db, "classify_wrk_short")).toBeNull();
    revokeWorkerToken(db, "wrk-1", LATER);
    revokeWorkerToken(db, "wrk-1", "2026-01-04T03:04:05.000Z");
    expect(workerGrantForToken(db, token)).toBeNull();
    expect(db.prepare("SELECT revoked_at FROM worker_tokens WHERE worker_id = 'wrk-1'").get()).toEqual({ revoked_at: LATER });
  });

  it("accepts a legacy maru_wrk_ token", () => {
    const db = open();
    insertWorker(db, "wrk-1");
    const legacy = `maru_wrk_${randomBytes(32).toString("base64url")}`;
    db.prepare(
      "INSERT INTO worker_tokens (worker_id, token_hash, bot_id, conversation_id, created_at, revoked_at) VALUES (?, ?, 'bot-1', 'conv-1', ?, NULL)",
    ).run("wrk-1", hashWorkerToken(legacy), NOW);
    expect(workerGrantForToken(db, legacy)).toEqual(grantOf("wrk-1"));
  });

  it("reissues one token per worker, invalidates the previous token, and drops it with the worker", () => {
    const db = open();
    insertWorker(db, "wrk-1");
    const first = issueWorkerToken(db, grantOf("wrk-1"), NOW);
    const second = issueWorkerToken(db, grantOf("wrk-1"), LATER);
    expect(second).not.toBe(first);
    expect(workerGrantForToken(db, first)).toBeNull();
    expect(workerGrantForToken(db, second)).toEqual(grantOf("wrk-1"));
    expect(db.prepare("SELECT count(*) AS n FROM worker_tokens").get()).toEqual({ n: 1 });
    db.prepare("DELETE FROM workers WHERE id = 'wrk-1'").run();
    expect(db.prepare("SELECT count(*) AS n FROM worker_tokens").get()).toEqual({ n: 0 });
  });

  it("resolves a worker token to a bot caller marked as a Worker and keeps turn tokens unchanged", () => {
    const db = open();
    insertWorker(db, "wrk-1");
    const token = issueWorkerToken(db, grantOf("wrk-1"), NOW);
    expect(callerFromToken(db, token)).toMatchObject({
      kind: "bot",
      botId: "bot-1",
      conversationId: "conv-1",
      turnId: "worker-wrk-1",
      workerId: "wrk-1",
    });
    expect(() => callerFromToken(db, "not-a-token")).toThrow("the turn token is not valid");
    expect(() => callerFromToken(db, "")).toThrow("the turn token is not valid");
    const turnId = randomUUID();
    try {
      const turnToken = beginTurnToken({ turnId, botId: "bot-1", conversationId: "conv-1" });
      const caller = callerFromToken(db, turnToken);
      expect(caller).toMatchObject({ kind: "bot", botId: "bot-1", conversationId: "conv-1", turnId });
      expect(caller.kind === "bot" ? caller.workerId : "not-bot").toBeUndefined();
    } finally {
      endTurnToken(turnId);
    }
  });

  it("allows a Worker only the read-only search methods and refuses every other method", async () => {
    const db = open();
    insertWorker(db, "wrk-1");
    const caller = callerFromToken(db, issueWorkerToken(db, grantOf("wrk-1"), NOW));
    const services = { db } as unknown as Services;
    for (const method of [
      "web.search",
      "history.search",
      "connector.search",
      "connector.call",
      "inspect.turns",
      "inspect.queue",
      "inspect.conversations",
      "inspect.thread",
      "inspect.worker",
      "inspect.logs",
    ]) {
      await expect(gateBot(services, caller, method, {})).resolves.toBeUndefined();
    }
    for (const method of ["conversation.post", "bot.update", "worker.start", "bot.message", "settings.update", "message.search"]) {
      await expect(gateBot(services, caller, method, {})).rejects.toMatchObject({ code: "forbidden", message: WORKER_REFUSAL });
    }
  });

  it("revokes the token when a Worker ends or is dismissed and keeps it while stale or waiting for input", () => {
    const db = open();
    insertWorker(db, "wrk-1");
    const token = issueWorkerToken(db, grantOf("wrk-1"), NOW);
    const host = { db, hub: { flush: () => undefined }, now: () => new Date(LATER) } as unknown as LoopHost;
    settleWorker(host, "wrk-1", { status: "stale" });
    expect(workerGrantForToken(db, token)).toEqual(grantOf("wrk-1"));
    settleWorker(host, "wrk-1", { status: "needs-input" });
    expect(workerGrantForToken(db, token)).toEqual(grantOf("wrk-1"));
    settleWorker(host, "wrk-1", { status: "done" });
    expect(workerGrantForToken(db, token)).toBeNull();
    const next = issueWorkerToken(db, grantOf("wrk-1"), LATER);
    dismissWorker(host, { kind: "local" }, { id: "wrk-1", key: "k-dismiss" });
    expect(workerGrantForToken(db, next)).toBeNull();
  });
});
