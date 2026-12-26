import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Attempt, EventFrame } from "@chaeyn/classify-protocol";
import { createBot, listBots, updateBot, updateConversationSettings } from "../bots/bots.js";
import { callMethod } from "../cli/client.js";
import { readConversationPage } from "../conversations/messages.js";
import { listStoredMessages } from "../conversations/messages.js";
import { migrate, openDatabase } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { DaemonError } from "../daemon/errors.js";
import { MethodError } from "../protocol/errors.js";
import type { Subscriber } from "../protocol/hub.js";
import { Hub } from "../protocol/hub.js";
import {
  Cancelled,
  type Failure,
  type FailureAction,
  type FailureClass,
  type ModelEvent,
  type ModelRequest,
  type Provider,
  type ProviderAccount,
  type Stop,
} from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import {
  interruptRunningTurns,
  retryConversation,
  sendConversation,
  setToolRunner,
  startTurn,
  stopConversation,
  unavailableTool,
  type LoopHost,
} from "./engine.js";
import { entrySkipReason, idleFailure, idleOrLimit, withTakeover } from "./fallback.js";
import { recordAccountUsage } from "../accounts/usage.js";
import { closeAgentProcesses, createAgentProvider } from "../providers/agent/index.js";
import { classifyAgent } from "../providers/agent/classify.js";
import { AgentError } from "../providers/agent/error.js";

const FAKE_AGENT = fileURLToPath(new URL("../providers/agent/fake-agent.ts", import.meta.url));
const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];
const running: RunningDaemon[] = [];
const tempAgentDirs: string[] = [];

afterEach(async () => {
  setToolRunner(unavailableTool);
  await closeAgentProcesses();
  for (const dir of tempAgentDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const db of dbs.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempDirs();
  removeTempHomes();
});

type Phase = "before" | "mid" | "between";

const CLASSES: readonly {
  failure: Failure;
  action: FailureAction;
  reachesNext: boolean;
  waits: readonly number[];
}[] = [
  { failure: "rate_limit", action: "retry", reachesNext: true, waits: [2000, 4000] },
  { failure: "overload", action: "retry", reachesNext: true, waits: [2000, 4000] },
  { failure: "network", action: "retry", reachesNext: true, waits: [2000, 4000] },
  { failure: "auth", action: "skip", reachesNext: true, waits: [] },
  { failure: "quota", action: "skip", reachesNext: true, waits: [] },
  { failure: "model_not_found", action: "skip", reachesNext: true, waits: [] },
  { failure: "context_too_long", action: "compact", reachesNext: true, waits: [] },
  { failure: "refusal", action: "stop", reachesNext: false, waits: [] },
  { failure: "invalid_request", action: "stop", reachesNext: false, waits: [] },
];

const PHASES: readonly Phase[] = ["before", "mid", "between"];

describe("fallback chain", () => {
  it("writes the switch row once while the same model keeps answering", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const calls: string[] = [];
    const host = makeHost(db, failingThen("model-a", classified("auth", "skip", "boom", null), answer("from-b"), calls), {
      wait: () => Promise.resolve(),
    });
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await settle(db, first.turn);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    await settle(db, second.turn);
    expect(readTurn(db, conversationId, second.turn).state).toBe("done");
    expect(texts(db, conversationId).filter((line) => line.startsWith("Switched to model-b"))).toHaveLength(1);
  });

  it.each(PHASES.flatMap((phase) => CLASSES.map((item) => ({ ...item, phase }))))(
    "$phase $failure follows the failure table",
    async ({ failure, action, reachesNext, waits, phase }) => {
      const db = open();
      const { conversationId } = seedPair(db);
      const calls: string[] = [];
      const requests: ModelRequest[] = [];
      const waitsSeen: number[] = [];
      let compacts = 0;
      let tools = 0;
      setToolRunner(() => {
        tools += 1;
        return Promise.resolve({ status: "done", summary: "found", text: "found a row" });
      });
      const sink = recorder();
      const host = makeHost(db, scripted(failure, action, phase, calls, requests), {
        wait: (ms) => {
          waitsSeen.push(ms);
          return Promise.resolve();
        },
        compact: () => {
          compacts += 1;
          return Promise.resolve(false);
        },
      });
      host.hub.add(sink);
      const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
      await settle(db, sent.turn);

      const failures = action === "retry" ? 3 : 1;
      const prelude = phase === "between" ? 1 : 0;
      expect(calls.filter((model) => model === "model-a")).toHaveLength(prelude + failures);
      expect(calls.filter((model) => model === "model-b")).toHaveLength(reachesNext ? 1 : 0);
      expect(waitsSeen).toEqual(waits);
      expect(compacts).toBe(failure === "context_too_long" ? 1 : 0);
      expect(tools).toBe(phase === "between" ? 1 : 0);
      expect(JSON.stringify(listStoredMessages(db, conversationId))).not.toContain("discard-me");
      expect(partialOf(db, sent.turn)).toEqual({ message: null, text: null });

      const failed: Attempt = {
        account: "acct-1",
        accountLabel: "Work",
        model: "model-a",
        outcome: "failed",
        error: "boom",
      };
      const turn = readTurn(db, conversationId, sent.turn);
      if (reachesNext) {
        expect(turn.state).toBe("done");
        expect(turn.attempts).toEqual([
          failed,
          { account: "acct-2", accountLabel: "Backup", model: "model-b", outcome: "answered", error: null },
        ]);
        const body = texts(db, conversationId);
        expect(body).toContain("from-b");
        expect(body.some((line) => line.includes("Switched to model-b") && line.includes("boom"))).toBe(true);
        const notices = sink.frames.filter((frame) => frame.event === "notice");
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({ event: "notice", data: { kind: "reply", text: "from-b" } });
      } else {
        expect(turn.state).toBe("error");
        expect(turn.attempts).toEqual([failed]);
        expect(texts(db, conversationId)).toEqual(["hi", "boom"]);
        expect(texts(db, conversationId).some((line) => line.includes("Switched to"))).toBe(false);
        expect(sink.frames.filter((frame) => frame.event === "notice")).toHaveLength(1);
        const notice = sink.frames.find((frame) => frame.event === "notice");
        expect(notice?.event === "notice" ? notice.data : null).toMatchObject({
          kind: "failed",
          bot: "bot-1",
          title: "Bot",
          text: "boom",
        });
      }
      if (phase === "between") {
        const carried = requests.filter((request) => request.messages.some((message) => message.role === "tool"));
        expect(carried.length).toBeGreaterThan(0);
        expect(tools).toBe(1);
      }
      const statuses: string[] = [];
      for (const frame of sink.frames) {
        if (frame.event !== "turn" || frame.data.status === null) continue;
        if (statuses.at(-1) === frame.data.status) continue;
        statuses.push(frame.data.status);
      }
      if (action === "retry") expect(statuses).toEqual(["Retrying 2/3", "Retrying 3/3", ...(reachesNext ? ["Switching to model-b"] : [])]);
      else if (reachesNext) expect(statuses).toEqual(["Switching to model-b"]);
      else expect(statuses).toEqual([]);
    },
  );

  it("uses Retry-After instead of the doubling schedule, capped at 60 seconds", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const waits: number[] = [];
    const host = makeHost(db, failingThen("model-a", classified("rate_limit", "retry", "later", 90), answer("ok")), {
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(waits).toEqual([60_000, 60_000]);
    expect(readTurn(db, conversationId, sent.turn).state).toBe("done");
  });

  it("skips a missing model without blocking another model on that account", async () => {
    const db = open();
    const { conversationId } = seedSameAccount(db);
    const calls: string[] = [];
    const host = makeHost(db, failingThen("missing", classified("model_not_found", "skip", "no such model", null), answer("other"), calls));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, first.turn);
    expect(calls).toEqual(["missing", "other"]);
    const skip = db.prepare("SELECT model_id, error FROM entry_skips").all();
    expect(skip).toEqual([{ model_id: "missing", error: "no such model" }]);
    calls.splice(0);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(calls).toEqual(["other"]);
    expect(readTurn(db, conversationId, second.turn).attempts[0]).toMatchObject({
      model: "missing",
      outcome: "skipped",
      error: "no such model",
    });
  });

  it("flags auth until fixed and skips that account on the next turn", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const calls: string[] = [];
    const host = makeHost(db, failingThen("model-a", classified("auth", "skip", "sign in", null), answer("ok"), calls));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, first.turn);
    const account = db.prepare("SELECT status, skip_until, error FROM accounts WHERE id = 'acct-1'").get();
    expect(account).toEqual({ status: "needs-sign-in", skip_until: null, error: "sign in" });
    calls.splice(0);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(calls).toEqual(["model-b"]);
    expect(readTurn(db, conversationId, second.turn).attempts[0]).toMatchObject({ outcome: "skipped", error: "sign in" });
  });

  it("flags an auth failure with an explicit until-fixed skip and skips that account on the next turn", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const calls: string[] = [];
    const failure = { ...classified("auth", "skip", "sign in again", null), skip: "until-fixed" as const };
    const host = makeHost(db, failingThen("model-a", failure, answer("ok"), calls));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, first.turn);
    expect(calls).toEqual(["model-a", "model-b"]);
    const account = db.prepare("SELECT status, skip_until, error FROM accounts WHERE id = 'acct-1'").get();
    expect(account).toEqual({ status: "needs-sign-in", skip_until: null, error: "sign in again" });
    expect(db.prepare("SELECT count(*) AS n FROM entry_skips").get()).toEqual({ n: 0 });
    calls.splice(0);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(calls).toEqual(["model-b"]);
    expect(readTurn(db, conversationId, second.turn).attempts[0]).toMatchObject({
      outcome: "skipped",
      error: "sign in again",
    });
  });

  it("skips a Claude subscription at once while its plan window is full and names the reset", () => {
    const db = open();
    const now = new Date(NOW);
    const resetsAt = new Date(now.getTime() + 3600_000).toISOString();
    for (const id of ["claude-full", "claude-free"]) {
      db.prepare(
        `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
         VALUES (?, 'claude', 'agent', ?, NULL, 'signed-in', NULL, 'stale', NULL, NULL)`,
      ).run(id, id);
    }
    recordAccountUsage(db, "claude-full", [{ id: "five-hour", label: "5-hour limit", usedPercent: 100, resetsAt }], NOW);
    const limited = `Claude usage limit reached, resets at ${resetsAt}`;
    expect(entrySkipReason(db, { account: "claude-full", model: "m" }, now)).toBe(limited);
    expect(db.prepare("SELECT status, skip_until, error FROM accounts WHERE id = 'claude-full'").get()).toEqual({
      status: "usage-limit-reached",
      skip_until: resetsAt,
      error: limited,
    });
    expect(entrySkipReason(db, { account: "claude-full", model: "m" }, now)).toBe(limited);
    expect(entrySkipReason(db, { account: "claude-free", model: "m" }, now)).toBeNull();
    const idle = idleFailure(120_000);
    expect(idleOrLimit(db, "claude-full", idle, now)).toMatchObject({ failure: "quota", action: "skip", message: limited, until: resetsAt });
    expect(idleOrLimit(db, "claude-free", idle, now)).toBe(idle);
    expect(entrySkipReason(db, { account: "claude-full", model: "m" }, new Date(Date.parse(resetsAt) + 1000))).toBeNull();
  });

  it("runs a model-only pick on the next account when the first is at its limit", async () => {
    const db = open();
    const resetsAt = new Date(Date.parse(NOW) + 3_600_000).toISOString();
    const insert = db.prepare(
      `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
       VALUES (?, 'claude', 'agent', ?, NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
    );
    insert.run("claude-full", "Claude Full");
    insert.run("claude-room", "Claude Room");
    const model = db.prepare("INSERT INTO models (account_id, model_id, name, fetched_at) VALUES (?, ?, ?, ?)");
    model.run("claude-full", "claude-opus-5-5", "Claude Opus 5.5", NOW);
    model.run("claude-room", "claude-opus-5-5", "Claude Opus 5.5", NOW);
    recordAccountUsage(
      db,
      "claude-full",
      [{ id: "five-hour", label: "5-hour limit", usedPercent: 100, resetsAt }],
      NOW,
    );
    recordAccountUsage(
      db,
      "claude-room",
      [{ id: "five-hour", label: "5-hour limit", usedPercent: 10, resetsAt }],
      NOW,
    );
    createBot(db, { id: "bot-1", name: "Bot", chain: [{ model: "claude-opus-5-5" }] }, NOW);
    const { conversationId } = conversationOf(db);
    const calls: string[] = [];
    const providerFor = (id: string): Provider => ({
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: () => {
        calls.push(id);
        return answer(`from ${id}`);
      },
      classify: (error) => classified("network", "stop", error instanceof Error ? error.message : "failed", null),
    });
    const host = makeHost(db, providerFor("unused"), {
      loadProvider: (_db, _secrets, accountId) =>
        Promise.resolve({ provider: providerFor(accountId), account: accountFor("messages") }),
    });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(calls).toEqual(["claude-room"]);
    expect(texts(db, conversationId)).toContain("from claude-room");
    expect(readTurn(db, conversationId, sent.turn).state).toBe("done");
  });

  it("answers on a signed-in Antigravity account when every Claude account is at its limit, and skips them until the reset", async () => {
    const db = open();
    const resetsAt = new Date(Date.parse(NOW) + 3600_000).toISOString();
    const insert = db.prepare(
      `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
       VALUES (?, ?, 'agent', ?, NULL, ?, NULL, 'fresh', NULL, NULL)`,
    );
    insert.run("claude-2", "claude", "Claude 2", "signed-in");
    insert.run("claude-3", "claude", "Claude 3", "signed-in");
    insert.run("engine:antigravity", "antigravity", "Antigravity", "signed-in");
    insert.run("engine:grok", "grok", "Grok Build", "signed-out");
    const model = db.prepare("INSERT INTO models (account_id, model_id, name, fetched_at) VALUES (?, ?, ?, ?)");
    for (const id of ["gemini-4-neon", "claude-opus-5-5"]) model.run("engine:antigravity", id, id, NOW);
    model.run("engine:grok", "grok-5", "grok-5", NOW);
    createBot(
      db,
      {
        id: "bot-1",
        name: "Bot",
        chain: [
          { account: "claude-2", model: "claude-opus-5-5" },
          { account: "claude-3", model: "claude-opus-5-5" },
        ],
      },
      NOW,
    );
    const { conversationId } = conversationOf(db);
    const calls: string[] = [];
    let now = new Date(NOW);
    const limited: FailureClass = { failure: "quota", action: "skip", retryAfterSeconds: null, message: "weekly limit", skip: "ten-minutes", until: resetsAt };
    const byAccount = (id: string): Provider => ({
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        calls.push(`${id}/${request.model}`);
        if (id.startsWith("claude") && now.getTime() < Date.parse(resetsAt)) throw new Error("weekly limit");
        return answer(`from ${id}`);
      },
      classify: () => limited,
    });
    const host: LoopHost = {
      ...makeHost(db, answering("unused", [])),
      now: () => now,
      loadProvider: (_db, _secrets, id) => Promise.resolve({ provider: byAccount(id), account: { ...accountFor("messages"), id } }),
    };

    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, first.turn);
    expect(calls).toEqual(["claude-2/claude-opus-5-5", "claude-3/claude-opus-5-5", "engine:antigravity/claude-opus-5-5"]);
    expect(texts(db, conversationId)).toContain("from engine:antigravity");
    expect(texts(db, conversationId).some((line) => line.startsWith("Switched to claude-opus-5-5 because weekly limit"))).toBe(true);
    expect(listBots(db).bots[0]?.chain).toEqual([
      { account: "claude-2", model: "claude-opus-5-5" },
      { account: "claude-3", model: "claude-opus-5-5" },
    ]);

    calls.splice(0);
    now = new Date(Date.parse(resetsAt) - 1000);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(calls).toEqual(["engine:antigravity/claude-opus-5-5"]);
    expect(readTurn(db, conversationId, second.turn).attempts.slice(0, 2).map((attempt) => attempt.outcome)).toEqual(["skipped", "skipped"]);

    calls.splice(0);
    now = new Date(Date.parse(resetsAt) + 1000);
    const third = sendConversation(host, { conversation: conversationId, id: "msg-3", text: "later" });
    await settle(db, third.turn);
    expect(calls).toEqual(["claude-2/claude-opus-5-5"]);
  });

  it("adds no takeover entry for an Antigravity account already in the chain or with no model list", () => {
    const db = open();
    const insert = db.prepare(
      `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
       VALUES (?, ?, 'agent', ?, NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
    );
    insert.run("engine:antigravity", "antigravity", "Antigravity");
    insert.run("engine:grok", "grok", "Grok Build");
    db.prepare("INSERT INTO models (account_id, model_id, name, fetched_at) VALUES ('engine:antigravity', 'gemini-4-neon', 'n', ?)").run(NOW);
    const chain = [{ account: "engine:antigravity", model: "gemini-4-neon" }];
    expect(withTakeover(db, chain)).toEqual(chain);
    expect(withTakeover(db, [])).toEqual([]);
    expect(withTakeover(db, [{ account: "acct-1", model: "claude-opus-5-5" }])).toEqual([
      { account: "acct-1", model: "claude-opus-5-5" },
      { account: "engine:antigravity", model: "gemini-4-neon" },
    ]);
  });

  it("sets a quota skip clock without marking the account unusable", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const calls: string[] = [];
    const host = makeHost(db, failingThen("model-a", classified("quota", "skip", "quota", 30), answer("ok"), calls));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, first.turn);
    const account = db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'acct-1'").get();
    if (account === undefined) throw new Error("missing account");
    expect(text(account, "status")).toBe("unknown");
    expect(textOrNull(account, "skip_until")).toBe("2026-01-02T03:04:35.000Z");
    calls.splice(0);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(calls).toEqual(["model-b"]);
  });

  it("skips one plan entry for ten minutes and still tries another model on that account", async () => {
    const db = open();
    const { conversationId } = seedSameAccount(db);
    const calls: string[] = [];
    const failure = { ...classified("quota", "skip", "limit", null), skip: "ten-minutes" as const };
    const host = makeHost(db, failingThen("missing", failure, answer("other"), calls));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, first.turn);
    expect(calls).toEqual(["missing", "other"]);
    const account = db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'acct-1'").get();
    if (account === undefined) throw new Error("missing account");
    expect(text(account, "status")).toBe("unknown");
    expect(textOrNull(account, "skip_until")).toBeNull();
    expect(db.prepare("SELECT model_id, skip_until, error FROM entry_skips").all()).toEqual([
      { model_id: "missing", skip_until: "2026-01-02T03:14:05.000Z", error: "limit" },
    ]);
    calls.splice(0);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(calls).toEqual(["other"]);
  });

  it("flags an until-fixed plan failure on the account and does not ask for sign-in", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const calls: string[] = [];
    const failure = { ...classified("quota", "skip", "plan sharing not available", null), skip: "until-fixed" as const };
    const host = makeHost(db, failingThen("model-a", failure, answer("ok"), calls));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, first.turn);
    expect(calls).toEqual(["model-a", "model-b"]);
    const account = db.prepare("SELECT status, skip_until, error FROM accounts WHERE id = 'acct-1'").get();
    expect(account).toEqual({ status: "unusable", skip_until: null, error: "plan sharing not available" });
    expect(db.prepare("SELECT count(*) AS n FROM entry_skips").get()).toEqual({ n: 0 });
    calls.splice(0);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(calls).toEqual(["model-b"]);
    expect(readTurn(db, conversationId, second.turn).attempts[0]).toMatchObject({
      outcome: "skipped",
      error: "plan sharing not available",
    });
  });

  it("does not store a skip when the plan route refuses only this request", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const calls: string[] = [];
    const failure = { ...classified("invalid_request", "skip", "rejected field", null), skip: "none" as const };
    const host = makeHost(db, failingThen("model-a", failure, answer("ok"), calls));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, first.turn);
    expect(calls).toEqual(["model-a", "model-b"]);
    const account = db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'acct-1'").get();
    if (account === undefined) throw new Error("missing account");
    expect(text(account, "status")).toBe("unknown");
    expect(textOrNull(account, "skip_until")).toBeNull();
    expect(db.prepare("SELECT count(*) AS n FROM entry_skips").get()).toEqual({ n: 0 });
    calls.splice(0);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(calls).toEqual(["model-a", "model-b"]);
  });

  it("stops during the backoff and does not call the next entry", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const calls: string[] = [];
    const host = makeHost(
      db,
      failingThen("model-a", classified("network", "retry", "later", null), answer("nope"), calls),
      {
        wait: (_ms, signal) =>
          new Promise((_resolve, reject) => {
            if (signal.aborted) {
              reject(new Cancelled());
              return;
            }
            signal.addEventListener(
              "abort",
              () => {
                reject(new Cancelled());
              },
              { once: true },
            );
          }),
      },
    );
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await until(() => statusText(db, sent.turn) === "Retrying 2/3", "no retry status");
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    await settle(db, sent.turn);
    expect(readTurn(db, conversationId, sent.turn).state).toBe("stopped");
    expect(calls).toEqual(["model-a"]);
    expect(texts(db, conversationId)).toEqual(["hi", "Stopped."]);
  });

  it("treats an idle stream as a network retry and does not ask classify", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    const calls: string[] = [];
    let classifiedCount = 0;
    const host = makeHost(
      db,
      {
        wire: "messages",
        models: () => Promise.resolve({ models: [], builtIn: false }),
        stream: (request) => {
          calls.push(request.model);
          return hang(request.signal);
        },
        classify: () => {
          classifiedCount += 1;
          return classified("refusal", "stop", "no", null);
        },
      },
      { streamIdleMs: 40, wait: () => Promise.resolve() },
    );
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(calls).toEqual(["model-a", "model-a", "model-a"]);
    expect(classifiedCount).toBe(0);
    expect(readTurn(db, conversationId, sent.turn).attempts).toEqual([
      expect.objectContaining({ outcome: "failed", error: "no event for 40 ms" }),
    ]);
    expect(texts(db, conversationId)).toContain("no event for 40 ms");
  });

  it("switches at once when the account has no key", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const calls: string[] = [];
    const provider = answering("from-b", calls);
    const host = makeHost(db, provider, {
      loadProvider: (_db, _secrets, accountId) => {
        if (accountId === "acct-1") return Promise.reject(new MethodError("unavailable", "no key"));
        return Promise.resolve({ provider, account: accountFor("messages") });
      },
    });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(calls).toEqual(["model-b"]);
    expect(readTurn(db, conversationId, sent.turn).attempts[0]).toMatchObject({ outcome: "failed", error: "no key" });
    expect(readTurn(db, conversationId, sent.turn).state).toBe("done");
  });

  it("retries the newest failed turn without a new user message", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    let calls = 0;
    const host = makeHost(db, {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: () => {
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return answer("retried");
      },
      classify: () => classified("refusal", "stop", "boom", null),
    });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    const again = retryConversation(host, { conversation: conversationId, turn: sent.turn, key: "retry-1" });
    const same = retryConversation(host, { conversation: conversationId, turn: sent.turn, key: "retry-1" });
    expect(same.turn).toBe(again.turn);
    await settle(db, again.turn);
    expect(readTurn(db, conversationId, again.turn).state).toBe("done");
    expect(texts(db, conversationId).filter((line) => line === "hi")).toEqual(["hi"]);
    expect(texts(db, conversationId)).toContain("retried");
    expect(() => retryConversation(host, { conversation: conversationId, turn: sent.turn, key: "retry-2" })).toThrow(MethodError);
    expect(() => retryConversation(host, { conversation: conversationId, turn: again.turn, key: "retry-3" })).toThrow(MethodError);
  });

  it("retries an interrupted turn", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES ('turn-open', ?, 'user', 'running', ?, '[]', 0)`,
    ).run(conversationId, NOW);
    expect(interruptRunningTurns(db, NOW)).toBe(1);
    const host = makeHost(db, answering("after", []));
    const again = retryConversation(host, { conversation: conversationId, turn: "turn-open", key: "retry-open" });
    await settle(db, again.turn);
    expect(readTurn(db, conversationId, again.turn).state).toBe("done");
    expect(texts(db, conversationId)).toContain("after");
  });

  it("writes a routine error card and notice, and the retry reads the stored prompt", async () => {
    const db = open();
    const { conversationId } = seedOne(db);
    const requests: ModelRequest[] = [];
    let calls = 0;
    const sink = recorder();
    const host = makeHost(db, {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        requests.push(request);
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return answer("the briefing");
      },
      classify: () => classified("refusal", "stop", "boom", null),
    });
    host.hub.add(sink);
    const started = startTurn(host, { conversationId, trigger: "routine", routineId: "routine-1", prompt: "check the calendar" });
    await settle(db, started.turn);
    const card = listStoredMessages(db, conversationId).find((row) => row.message.kind === "card");
    expect(card?.message.kind === "card" ? card.message.text : "").toBe("boom");
    expect(sink.frames.some((frame) => frame.event === "notice" && frame.data.kind === "failed")).toBe(true);
    const again = retryConversation(host, { conversation: conversationId, turn: started.turn, key: "retry-routine" });
    await settle(db, again.turn);
    expect(requests[1]?.messages).toEqual([{ role: "user", text: "check the calendar" }]);
  });

  it("keeps the chain on the bot and the head on the conversation", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    const renamed = updateBot(db, { id: "bot-1", key: "bot-key", name: "Renamed" }, NOW);
    expect(renamed.name).toBe("Renamed");
    const again = updateBot(db, { id: "bot-1", key: "bot-key", name: "Other" }, NOW);
    expect(again.name).toBe("Renamed");
    expect(db.prepare("SELECT count(*) AS n FROM events WHERE type = 'bot'").get()).toEqual({ n: 2 });
    expect(() =>
      updateBot(
        db,
        {
          id: "bot-1",
          key: "dup",
          chain: [
            { account: "acct-1", model: "model-a" },
            { account: "acct-1", model: "model-a" },
          ],
        },
        NOW,
      ),
    ).toThrow(MethodError);
    const ignored = updateBot(db, { id: "bot-1", key: "full", permission: "full" }, NOW);
    expect(ignored.permission).toBe("full");
    const full = updateBot(db, { id: "bot-1", key: "full-ok", permission: "full", confirm: "full-access" }, NOW);
    expect(full.permission).toBe("full");
    const cleared = updateBot(db, { id: "bot-1", key: "empty", chain: [] }, NOW);
    expect(cleared.chain).toEqual([]);

    const head = updateConversationSettings(
      db,
      { conversation: conversationId, key: "settings-1", model: { account: "acct-2", model: "model-b" } },
      NOW,
    );
    expect(head.model).toEqual({ account: "acct-2", model: "model-b" });
    const sameHead = updateConversationSettings(
      db,
      { conversation: conversationId, key: "settings-1", model: { account: "acct-1", model: "model-a" } },
      NOW,
    );
    expect(sameHead.model).toEqual({ account: "acct-2", model: "model-b" });
    updateBot(
      db,
      {
        id: "bot-1",
        key: "chain",
        chain: [
          { account: "acct-1", model: "model-a" },
          { account: "acct-2", model: "model-b" },
        ],
      },
      NOW,
    );
    const calls: string[] = [];
    const host = makeHost(db, failingThen("model-b", classified("auth", "skip", "sign in", null), answer("from-a"), calls));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(calls).toEqual(["model-b", "model-a"]);
    expect(readTurn(db, conversationId, sent.turn).state).toBe("done");
  });

  it("says the bot has no model when the chain is empty, and lists skips when every entry is skipped", async () => {
    const db = open();
    const { conversationId } = seedPair(db);
    updateBot(db, { id: "bot-1", key: "empty", chain: [] }, NOW);
    const host = makeHost(db, answering("nope", []));
    const empty = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, empty.turn);
    expect(texts(db, conversationId)).toContain("this bot has no model");

    updateBot(
      db,
      {
        id: "bot-1",
        key: "restore",
        chain: [
          { account: "acct-1", model: "model-a" },
          { account: "acct-2", model: "model-b" },
        ],
      },
      NOW,
    );
    db.prepare("UPDATE accounts SET status = 'needs-sign-in', error = 'sign in'").run();
    const calls: string[] = [];
    const skipped = sendConversation(makeHost(db, answering("nope", calls)), {
      conversation: conversationId,
      id: "msg-2",
      text: "again",
    });
    await settle(db, skipped.turn);
    expect(calls).toEqual([]);
    const row = listStoredMessages(db, conversationId).find((item) => item.message.turn === skipped.turn && item.message.kind === "event");
    expect(row?.message.kind === "event" ? row.message.text : "").toBe("Work / model-a: sign in\nBackup / model-b: sign in");
  });

  it("registers bot.update on the socket without opening a keychain", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    await expect(callMethod(daemon.socketPath, "bot.update", { id: "missing-bot", key: "key-1", name: "Nope" })).rejects.toBeInstanceOf(
      DaemonError,
    );
    await expect(callMethod(daemon.socketPath, "bot.update", { id: "missing-bot", key: "key-1", name: "Nope" })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("continues an Antigravity turn past a step-limit stop without falling back", async () => {
    const db = open();
    const { dataDir } = tempHome();
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-agy-step-"));
    tempAgentDirs.push(fakeDir);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('engine:antigravity', 'antigravity', 'agent', 'Antigravity', NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
    ).run();
    insertAccount(db, "acct-2", "Backup");
    createBot(
      db,
      {
        id: "bot-1",
        name: "Bot",
        chain: [
          { account: "engine:antigravity", model: "synthetic-claude" },
          { account: "acct-2", model: "model-b" },
        ],
      },
      NOW,
    );
    const { conversationId } = conversationOf(db);
    const agent = createAgentProvider({
      command: [process.execPath, FAKE_AGENT],
      env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
    });
    const fallbackCalls: string[] = [];
    const fallback = answering("from-backup", fallbackCalls);
    const host: LoopHost = {
      ...makeHost(db, fallback),
      dataDir,
      loadProvider: (_db, _secrets, accountId) =>
        Promise.resolve(
          accountId === "engine:antigravity"
            ? { provider: agent, account: { id: "engine:antigravity", provider: "antigravity", wire: "agent" } }
            : { provider: fallback, account: accountFor("messages") },
        ),
    };
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "CLASSIFY_FAKE_STEP_LIMIT 1" });
    await settle(db, sent.turn);
    expect(fallbackCalls).toEqual([]);
    expect(readTurn(db, conversationId, sent.turn).state).toBe("done");
    expect(texts(db, conversationId)).toEqual(["CLASSIFY_FAKE_STEP_LIMIT 1", "continued answer"]);
  });

  it("falls back with a readable error after repeated Antigravity step-limit stops without skipping the account", async () => {
    const db = open();
    const { dataDir } = tempHome();
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-agy-step-fail-"));
    tempAgentDirs.push(fakeDir);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('engine:antigravity', 'antigravity', 'agent', 'Antigravity', NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
    ).run();
    insertAccount(db, "acct-2", "Backup");
    createBot(
      db,
      {
        id: "bot-1",
        name: "Bot",
        chain: [
          { account: "engine:antigravity", model: "synthetic-claude" },
          { account: "acct-2", model: "model-b" },
        ],
      },
      NOW,
    );
    const { conversationId } = conversationOf(db);
    const agent = createAgentProvider({
      command: [process.execPath, FAKE_AGENT],
      env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
    });
    const fallbackCalls: string[] = [];
    const fallback = answering("from-backup", fallbackCalls);
    const host: LoopHost = {
      ...makeHost(db, fallback),
      dataDir,
      loadProvider: (_db, _secrets, accountId) =>
        Promise.resolve(
          accountId === "engine:antigravity"
            ? { provider: agent, account: { id: "engine:antigravity", provider: "antigravity", wire: "agent" } }
            : { provider: fallback, account: accountFor("messages") },
        ),
    };
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "CLASSIFY_FAKE_STEP_LIMIT_RPC 10" });
    await settle(db, sent.turn);
    expect(fallbackCalls).toEqual(["model-b"]);
    const turn = readTurn(db, conversationId, sent.turn);
    expect(turn.state).toBe("done");
    expect(turn.attempts[0]).toMatchObject({
      account: "engine:antigravity",
      outcome: "failed",
      error: "Antigravity stopped after too many steps in one turn",
    });
    expect(texts(db, conversationId)).toContain("from-backup");
    expect(texts(db, conversationId)).toContain("Switched to model-b because Antigravity stopped after too many steps in one turn");
    const account = db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'engine:antigravity'").get();
    if (account === undefined) throw new Error("missing account");
    expect(text(account, "status")).toBe("signed-in");
    expect(textOrNull(account, "skip_until")).toBeNull();
    expect(db.prepare("SELECT count(*) AS n FROM entry_skips").get()).toEqual({ n: 0 });
  });

  it("falls back to the next entry when Antigravity answers with the quota notice and skips it until the reset", async () => {
    const db = open();
    const { dataDir } = tempHome();
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-agy-quota-"));
    tempAgentDirs.push(fakeDir);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('engine:antigravity', 'antigravity', 'agent', 'Antigravity', NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
    ).run();
    insertAccount(db, "acct-2", "Backup");
    createBot(
      db,
      {
        id: "bot-1",
        name: "Bot",
        chain: [
          { account: "engine:antigravity", model: "gemini-4-neon" },
          { account: "acct-2", model: "model-b" },
        ],
      },
      NOW,
    );
    const { conversationId } = conversationOf(db);
    const agent = createAgentProvider({
      command: [process.execPath, FAKE_AGENT],
      env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
    });
    const fallbackCalls: string[] = [];
    const fallback = answering("from-backup", fallbackCalls);
    const host: LoopHost = {
      ...makeHost(db, fallback),
      dataDir,
      loadProvider: (_db, _secrets, accountId) =>
        Promise.resolve(
          accountId === "engine:antigravity"
            ? { provider: agent, account: { id: "engine:antigravity", provider: "antigravity", wire: "agent" } }
            : { provider: fallback, account: accountFor("messages") },
        ),
    };
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "CLASSIFY_FAKE_QUOTA_NOTICE" });
    await settle(db, sent.turn);
    expect(fallbackCalls).toEqual(["model-b"]);
    const turn = readTurn(db, conversationId, sent.turn);
    expect(turn.state).toBe("done");
    expect(turn.attempts[0]).toMatchObject({
      account: "engine:antigravity",
      accountLabel: "Antigravity",
      model: "gemini-4-neon",
      outcome: "failed",
    });
    expect(turn.attempts[0]?.error).toContain("Individual quota reached");
    const assistantTexts = listStoredMessages(db, conversationId)
      .map((row) => row.message)
      .filter((message) => message.kind === "assistant")
      .map((message) => message.text);
    expect(assistantTexts).toEqual(["from-backup"]);
    expect(partialOf(db, sent.turn)).toEqual({ message: null, text: null });
    const account = db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'engine:antigravity'").get();
    if (account === undefined) throw new Error("missing account");
    expect(text(account, "status")).toBe("usage-limit-reached");
    const delay = Date.parse(textOrNull(account, "skip_until") ?? "") - Date.now();
    expect(delay).toBeGreaterThanOrEqual(59 * 60_000 + 37_000 - 5_000);
    expect(delay).toBeLessThanOrEqual(59 * 60_000 + 37_000 + 5_000);
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "next question" });
    await settle(db, second.turn);
    expect(fallbackCalls).toEqual(["model-b", "model-b"]);
    expect(readTurn(db, conversationId, second.turn).attempts[0]).toMatchObject({
      account: "engine:antigravity",
      outcome: "skipped",
    });
  });

  it("falls back to the next Antigravity account when agy replies with a third-party quota notice", async () => {
    const db = open();
    const { dataDir } = tempHome();
    const dirA = mkdtempSync(join(tmpdir(), "classify-agy-third-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "classify-agy-third-b-"));
    tempAgentDirs.push(dirA, dirB);
    for (const [id, label] of [
      ["av-a", "Antigravity A"],
      ["av-b", "Antigravity B"],
    ] as const) {
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES (?, 'antigravity', 'agent', ?, NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
      ).run(id, label);
    }
    createBot(
      db,
      {
        id: "bot-1",
        name: "Bot",
        chain: [
          { account: "av-a", model: "gemini-4-neon" },
          { account: "av-b", model: "gemini-4-neon" },
        ],
      },
      NOW,
    );
    const { conversationId } = conversationOf(db);
    const providerA = createAgentProvider({
      command: [process.execPath, FAKE_AGENT],
      env: { CLASSIFY_FAKE_DIR: dirA, CLASSIFY_FAKE_USAGE_UPDATE: "1", CLASSIFY_FAKE_THIRD_PARTY_QUOTA: "1" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
    });
    const providerB = createAgentProvider({
      command: [process.execPath, FAKE_AGENT],
      env: { CLASSIFY_FAKE_DIR: dirB, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
    });
    const calls: string[] = [];
    const recording = (id: string, provider: Provider): Provider => ({
      ...provider,
      stream: (request, account, options) => {
        calls.push(id);
        return provider.stream(request, account, options);
      },
    });
    const providerFor = (id: string): Provider =>
      id === "av-a" ? recording(id, providerA) : id === "av-b" ? recording(id, providerB) : answering("unused", []);
    const host: LoopHost = {
      ...makeHost(db, answering("unused", []), {
        loadProvider: (_db, _secrets, accountId) =>
          Promise.resolve({ provider: providerFor(accountId), account: { id: accountId, provider: "antigravity", wire: "agent" } }),
      }),
      dataDir,
    };
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(calls).toEqual(["av-a", "av-b"]);
    expect(readTurn(db, conversationId, sent.turn).state).toBe("done");
    expect(texts(db, conversationId)).toContain("ok");
    const limited = db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'av-a'").get();
    const until = Date.now() + (15 * 3600 + 15 * 60 + 58) * 1000;
    expect(limited?.status).toBe("usage-limit-reached");
    const skipUntil = textOrNull(limited ?? {}, "skip_until") ?? "";
    expect(Math.abs(Date.parse(skipUntil) - until)).toBeLessThan(5_000);
    expect(db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'av-b'").get()).toEqual({ status: "signed-in", skip_until: null });

    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(db, second.turn);
    expect(readTurn(db, conversationId, second.turn).attempts[0]).toMatchObject({ account: "av-a", outcome: "skipped" });
    expect(readTurn(db, conversationId, second.turn).state).toBe("done");
  });

  it("marks only the quota-limited Antigravity account until its reset and continues on the next account in the same request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
    try {
      const db = open();
      for (const [id, label] of [
        ["av-a", "Antigravity A"],
        ["av-b", "Antigravity B"],
      ] as const) {
        db.prepare(
          `INSERT INTO accounts (
            id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
          ) VALUES (?, 'antigravity', 'agent', ?, NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
        ).run(id, label);
      }
      createBot(
        db,
        {
          id: "bot-1",
          name: "Bot",
          chain: [
            { account: "av-a", model: "gemini-4-neon" },
            { account: "av-b", model: "gemini-4-neon" },
          ],
        },
        NOW,
      );
      const { conversationId } = conversationOf(db);
      const quota =
        "Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 15h15m58s";
      const calls: string[] = [];
      const providerFor = (id: string): Provider => ({
        wire: "messages",
        models: () => Promise.resolve({ models: [], builtIn: false }),
        stream: () => {
          calls.push(id);
          if (id === "av-a") throw new AgentError(quota, -32603, null, undefined, "antigravity");
          return answer("from-b");
        },
        classify: classifyAgent,
      });
      let clock = Date.parse(NOW);
      const host: LoopHost = {
        ...makeHost(db, answering("unused", []), {
          loadProvider: (_db, _secrets, accountId) =>
            Promise.resolve({ provider: providerFor(accountId), account: accountFor("messages") }),
        }),
        now: () => new Date(clock),
      };

      const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
      await settle(db, first.turn);
      expect(calls).toEqual(["av-a", "av-b"]);
      expect(readTurn(db, conversationId, first.turn).state).toBe("done");
      expect(texts(db, conversationId)).toContain("from-b");
      const until = new Date(Date.parse(NOW) + (15 * 3600 + 15 * 60 + 58) * 1000).toISOString();
      const limited = db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'av-a'").get();
      expect(limited).toEqual({ status: "usage-limit-reached", skip_until: until });
      expect(db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'av-b'").get()).toEqual({
        status: "signed-in",
        skip_until: null,
      });

      calls.length = 0;
      const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "again" });
      await settle(db, second.turn);
      expect(calls).toEqual(["av-b"]);
      expect(readTurn(db, conversationId, second.turn).state).toBe("done");

      calls.length = 0;
      clock = Date.parse(until) + 60_000;
      const third = sendConversation(host, { conversation: conversationId, id: "msg-3", text: "after reset" });
      await settle(db, third.turn);
      expect(calls).toEqual(["av-a", "av-b"]);
      expect(readTurn(db, conversationId, third.turn).state).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends in a readable error when Antigravity stops repeatedly with no fallback", async () => {
    const db = open();
    const { dataDir } = tempHome();
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-agy-step-only-"));
    tempAgentDirs.push(fakeDir);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('engine:antigravity', 'antigravity', 'agent', 'Antigravity', NULL, 'signed-in', NULL, 'fresh', NULL, NULL)`,
    ).run();
    createBot(
      db,
      {
        id: "bot-1",
        name: "Bot",
        chain: [{ account: "engine:antigravity", model: "synthetic-claude" }],
      },
      NOW,
    );
    const { conversationId } = conversationOf(db);
    const agent = createAgentProvider({
      command: [process.execPath, FAKE_AGENT],
      env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
    });
    const host: LoopHost = {
      ...makeHost(db, answering("unused", [])),
      dataDir,
      loadProvider: () => Promise.resolve({ provider: agent, account: { id: "engine:antigravity", provider: "antigravity", wire: "agent" } }),
    };
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "CLASSIFY_FAKE_STEP_LIMIT 10" });
    await settle(db, sent.turn);
    const turn = readTurn(db, conversationId, sent.turn);
    expect(turn.state).toBe("error");
    expect(turn.attempts[0]).toMatchObject({
      account: "engine:antigravity",
      outcome: "failed",
      error: "Antigravity stopped after too many steps in one turn",
    });
    const row = listStoredMessages(db, conversationId).find((item) => item.message.turn === sent.turn && item.message.kind === "event");
    expect(row?.message.kind === "event" ? row.message.text : "").toBe("Antigravity stopped after too many steps in one turn");
  });
});

function scripted(
  failure: Failure,
  action: FailureAction,
  phase: Phase,
  calls: string[],
  requests: ModelRequest[],
): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      calls.push(request.model);
      if (request.model !== "model-a") return answer("from-b");
      const seen = calls.filter((model) => model === "model-a").length;
      if (phase === "between" && seen === 1) {
        return events([
          { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } },
          done("tool_use"),
        ]);
      }
      if (phase === "mid") return events([{ type: "text", text: "discard-me" }]);
      throw new Error("boom");
    },
    classify: () => classified(failure, action, "boom", null),
  };
}

function failingThen(model: string, failure: FailureClass, ok: AsyncIterable<ModelEvent>, calls: string[] = []): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      calls.push(request.model);
      if (request.model === model) throw new Error(failure.message);
      return ok;
    },
    classify: () => failure,
  };
}

function answering(body: string, calls: string[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      calls.push(request.model);
      return answer(body);
    },
    classify: (error) => classified("network", "stop", error instanceof Error ? error.message : "failed", null),
  };
}

function classified(failure: Failure, action: FailureAction, message: string, retryAfterSeconds: number | null): FailureClass {
  return { failure, action, retryAfterSeconds, message };
}

function hang(signal: AbortSignal | undefined): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next: () =>
          new Promise<IteratorResult<ModelEvent>>((_resolve, reject) => {
            if (signal?.aborted) {
              reject(new Cancelled());
              return;
            }
            signal?.addEventListener(
              "abort",
              () => {
                reject(new Cancelled());
              },
              { once: true },
            );
          }),
      };
    },
  };
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          if (value === undefined) return Promise.resolve({ done: true, value: undefined });
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}

function answer(body: string): AsyncIterable<ModelEvent> {
  return events([{ type: "text", text: body }, done("end")]);
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function insertAccount(db: DatabaseSync, id: string, label: string): void {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, 'anthropic', 'api-key', ?, NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run(id, label);
}

function seedPair(db: DatabaseSync): { conversationId: string } {
  insertAccount(db, "acct-1", "Work");
  insertAccount(db, "acct-2", "Backup");
  createBot(
    db,
    {
      id: "bot-1",
      name: "Bot",
      chain: [
        { account: "acct-1", model: "model-a" },
        { account: "acct-2", model: "model-b" },
      ],
    },
    NOW,
  );
  return conversationOf(db);
}

function seedOne(db: DatabaseSync): { conversationId: string } {
  insertAccount(db, "acct-1", "Work");
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  return conversationOf(db);
}

function seedSameAccount(db: DatabaseSync): { conversationId: string } {
  insertAccount(db, "acct-1", "Work");
  createBot(
    db,
    {
      id: "bot-1",
      name: "Bot",
      chain: [
        { account: "acct-1", model: "missing" },
        { account: "acct-1", model: "other" },
      ],
    },
    NOW,
  );
  return conversationOf(db);
}

function conversationOf(db: DatabaseSync): { conversationId: string } {
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return { conversationId: conversation.id };
}

function makeHost(
  db: DatabaseSync,
  provider: Provider,
  extra: Partial<Pick<LoopHost, "wait" | "compact" | "streamIdleMs" | "loadProvider">> = {},
): LoopHost {
  const hub = new Hub(db);
  return {
    db,
    hub,
    secrets: memorySecrets(),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(NOW),
    loadProvider: () => Promise.resolve({ provider, account: accountFor(provider.wire === "responses" ? "responses" : "messages") }),
    tools: [{ name: "search", description: "Look things up", parameters: { type: "object" } }],
    ...extra,
  };
}

function accountFor(wire: "messages" | "responses"): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire, baseUrl: "https://example.test/v1", apiKey: "test-key" };
}

function memorySecrets(): SecretStore {
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: () => Promise.resolve(),
    get: () => Promise.resolve(null),
    delete: () => Promise.resolve(),
    ids: () => Promise.resolve([]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function readTurn(db: DatabaseSync, conversationId: string, turnId: string) {
  const turn = readConversationPage(db, { conversation: conversationId }).turns.find((item) => item.id === turnId);
  if (turn === undefined) throw new Error(`missing turn ${turnId}`);
  return turn;
}

function partialOf(db: DatabaseSync, turnId: string): { message: string | null; text: string | null } {
  const row = db.prepare("SELECT partial_message_id, partial_text FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) throw new Error(`missing turn ${turnId}`);
  return { message: textOrNull(row, "partial_message_id"), text: textOrNull(row, "partial_text") };
}

function texts(db: DatabaseSync, conversationId: string): string[] {
  const out: string[] = [];
  for (const row of listStoredMessages(db, conversationId)) {
    const message = row.message;
    if (message.kind === "step") continue;
    out.push(message.text);
  }
  return out;
}

function statusText(db: DatabaseSync, turnId: string): string | null {
  const row = db.prepare("SELECT status_text FROM turns WHERE id = ?").get(turnId);
  return row === undefined ? null : textOrNull(row, "status_text");
}

async function settle(db: DatabaseSync, turnId: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const state = turnState(db, turnId);
    if (state !== "running" && state !== "queued") return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`turn ${turnId} did not finish`);
}

async function until(ready: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(label);
}

function turnState(db: DatabaseSync, turnId: string): string {
  const row = db.prepare("SELECT status, queued FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) throw new Error(`missing turn ${turnId}`);
  return text(row, "status");
}

function recorder(): Subscriber & { frames: EventFrame[] } {
  const frames: EventFrame[] = [];
  return {
    device: "device-1",
    sentSeq: 0,
    frames,
    send(frame) {
      frames.push(frame);
    },
    close() {
      return undefined;
    },
  };
}
