import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EventFrame, Message } from "@chaeyn/classify-protocol";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { providerAccountFor } from "../accounts/accounts.js";
import { postConversation } from "../approvals/post.js";
import { createBot, deleteBot, listBots } from "../bots/bots.js";
import { provisionBotFolder } from "../bots/files.js";
import { createTeam, seatOf } from "../conversations/teams.js";
import { callMethod } from "../cli/client.js";
import { unavailableMcpClient } from "../connectors/connectors.js";
import { insertMessage, readConversationPage } from "../conversations/messages.js";
import { listStoredMessages } from "../conversations/messages.js";
import { readQueue } from "../conversations/queue.js";
import { migrate, openDatabase } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { PairingCodes } from "../devices/pairing.js";
import { idleMoveLock } from "../primary/lock.test-util.js";
import type { Subscriber } from "../protocol/hub.js";
import { Hub } from "../protocol/hub.js";
import {
  Cancelled,
  type FailureClass,
  type FetchLike,
  type ModelEvent,
  type ModelRequest,
  type Provider,
  type ProviderAccount,
  type Stop,
} from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { createTicketStore } from "../terminal/tickets.js";
import { setAgentLog } from "../providers/agent/pool.js";
import { registerHandoffs } from "../conversations/handoff.js";
import { readMedia, storeStream } from "../media/store.js";
import { insertMemoryRecord } from "../memory/records.js";
import { RECALL_NOTE_HEADER } from "../memory/selector.js";
import { MEMORY_DELTA_HEADER } from "./facts-snapshot.js";
import { deltaFrom, messagePrint } from "../providers/agent/delta.js";
import { buildRequest } from "../providers/request.js";
import { PARTIAL_SAVE_MS } from "./partials.js";
import {
  deliverTeamAnswer,
  deliverTeamStep,
  editConversation,
  endTurnWithChoice,
  executeTool,
  interruptRunningTurns,
  launchHeld,
  resumeAfterRestart,
  retryConversation,
  sendConversation,
  setToolRunner,
  startTurn,
  STEP_LIMIT,
  stopConversation,
  sweepAnsweredQueuedTurns,
  unavailableTool,
  type LoopHost,
  type StoredToolCall,
} from "./engine.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];
const running: RunningDaemon[] = [];
const gates: { release: () => void }[] = [];

afterEach(async () => {
  for (const gate of gates.splice(0)) gate.release();
  await new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
  setToolRunner(unavailableTool);
  for (const db of dbs.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempDirs();
  removeTempHomes();
});

describe("turn engine", () => {
  it("returns a turn id before any model call", async () => {
    const db = open();
    const { conversationId } = seed(db);
    let called = false;
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: () => {
        called = true;
        return answer("Hello");
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    expect(called).toBe(false);
    expect(sent.turn.length).toBeGreaterThan(0);
    expect(sent.message).toBe("msg-1");
    await settle(db, sent.turn);
    expect(called).toBe(true);
    expect(texts(db, conversationId)).toEqual(["hi", "Hello"]);
  });

  it("starts a handoff history at a whole user message after routine steps on the responses wire", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertMessage(db, {
      id: "old-topic",
      conversationId,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "Earlier topic.",
      data: { attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    db.prepare("UPDATE conversations SET context_summary = ?, summarized_through_seq = 1 WHERE id = ?").run(
      "Earlier summary.",
      conversationId,
    );
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts)
       VALUES ('routine-turn', ?, 'routine', 'done', ?, ?, '[]')`,
    ).run(conversationId, NOW, NOW);
    insertMessage(db, {
      id: "routine-step",
      conversationId,
      kind: "step",
      authorBotId: "bot-1",
      turnId: "routine-turn",
      text: "checked mail",
      data: {
        tool: "shell",
        status: "done",
        summary: "checked mail",
        narration: null,
        callId: "call-routine",
        arguments: "{\"command\":\"check mail\"}",
        batch: "batch-routine",
        result: "nothing new",
      },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "routine-event",
      conversationId,
      kind: "event",
      authorBotId: "bot-1",
      turnId: "routine-turn",
      text: "Routine: nothing new",
      data: { type: "routine-quiet", routine: "routine-1", routineName: "Check mail" },
      createdAt: NOW,
      unread: false,
    });
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "responses",
      stream: (request) => {
        requests.push(request);
        return answer("ok");
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-next", text: "What next?" });
    await settle(db, sent.turn);
    const request = requests[0];
    if (request === undefined) throw new Error("no request");
    expect(request.messages[0]).toMatchObject({ role: "user" });
    expect(request.messages[0]?.text).toContain("Earlier conversation history omitted");
    expect(request.messages[0]?.text).toContain("shell");
    expect(request.messages.at(-1)).toMatchObject({ role: "user", text: "What next?" });
    expect(JSON.stringify(request.messages)).not.toContain("check mail");
    const input = buildRequest("responses", request).body["input"];
    expect(Array.isArray(input) ? input[0] : null).toMatchObject({ role: "user" });
  });

  it("includes the recall note attached to the turn in its model request", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertMemoryRecord(db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "The harbor festival ticket price is forty dollars.",
      tags: ["harbor", "festival", "ticket", "price"],
      createdAt: NOW,
      updatedAt: NOW,
    });
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: (request) => {
        requests.push(request);
        return answer("ok");
      },
    }));
    const sent = sendConversation(host, {
      conversation: conversationId,
      id: "msg-recall",
      text: "What is the harbor festival ticket price?",
    });
    await settle(db, sent.turn);
    expect(requests).toHaveLength(1);
    const asked = requests[0]?.messages.map((message) => ("text" in message ? message.text : "")).join("\n") ?? "";
    expect(asked).toContain(RECALL_NOTE_HEADER);
    expect(asked).toContain("forty dollars");
  });

  it("keeps a worker turn's final answer in the turn record and leaves no assistant message or work row", async () => {
    const db = open();
    const { conversationId } = seed(db);
    setToolRunner(() => Promise.resolve({ status: "done", summary: "checked PR #7", text: "PR #7 merged" }));
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return events([
            { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } },
            done("tool_use"),
          ]);
        }
        return answer("Already handled #7, nothing new to report.");
      },
    }));
    const worker = startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-1 PR #7 merged. Fix the build" });
    await settle(db, worker.turn);
    const row = db.prepare("SELECT status, answer FROM turns WHERE id = ?").get(worker.turn);
    if (row === undefined) throw new Error("missing worker turn");
    expect(text(row, "status")).toBe("done");
    expect(textOrNull(row, "answer")).toBe("Already handled #7, nothing new to report.");
    const rows = listStoredMessages(db, conversationId);
    expect(rows.filter((item) => item.message.kind === "assistant")).toEqual([]);
    expect(rows.filter((item) => item.message.kind === "step")).toHaveLength(1);
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.filter((message) => message.kind === "assistant")).toEqual([]);
    expect(page.messages.filter((message) => message.kind === "step")).toHaveLength(1);
    expect(db.prepare("SELECT count(*) AS n FROM events WHERE type = 'notice'").get()?.["n"]).toBe(0);
  });

  it("coalesces worker and PR wake events during an active turn into one queued worker turn", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield* answer("started");
          return;
        }
        yield* answer("Nothing new to report.");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "start the stack" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const lines = [
      "Worker wrk-1 done. First",
      "Worker wrk-2 done. Second",
      "Worker wrk-3 done. Third",
      "Worker wrk-4 done. Fourth",
      "Worker wrk-5 done. Fifth",
      "Worker wrk-1 PR #11 checks passed. First",
      "Worker wrk-1 PR #11 merged. First",
      "Worker wrk-2 PR #12 checks failed. Second",
      "Worker wrk-3 PR #13 checks passed. Third",
      "Worker wrk-4 PR #14 closed. Fourth",
    ];
    for (const line of lines) startTurn(host, { conversationId, trigger: "worker", prompt: line });
    const workerTurns = () =>
      db
        .prepare("SELECT id, queued, prompt, status FROM turns WHERE conversation_id = ? AND trigger = 'worker' ORDER BY rowid")
        .all(conversationId);
    expect(workerTurns()).toHaveLength(1);
    const expected = [
      "Worker wrk-1 done. First",
      "Worker wrk-2 done. Second",
      "Worker wrk-3 done. Third",
      "Worker wrk-4 done. Fourth",
      "Worker wrk-5 done. Fifth",
      "Worker wrk-1 PR #11 merged. First",
      "Worker wrk-2 PR #12 checks failed. Second",
      "Worker wrk-3 PR #13 checks passed. Third",
      "Worker wrk-4 PR #14 closed. Fourth",
    ];
    expect(text(workerTurns()[0] ?? {}, "prompt")).toBe(expected.join("\n"));
    expect(int(workerTurns()[0] ?? {}, "queued")).toBe(1);
    hold.release();
    await settle(db, first.turn);
    const queued = workerTurns()[0];
    if (queued === undefined) throw new Error("missing queued worker turn");
    await settle(db, text(queued, "id"));
    expect(workerTurns()).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === expected.join("\n"))).toBe(true);
    expect(requests[1]?.note ?? "").toContain("final answer is not shown");
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.filter((message) => message.kind === "assistant").map((message) => message.text)).toEqual(["started"]);
    const answerRow = db.prepare("SELECT answer FROM turns WHERE id = ?").get(text(queued, "id"));
    expect(textOrNull(answerRow ?? {}, "answer")).toBe("Nothing new to report.");
  });

  it("drops worker wake events already superseded by steps in the running turn", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
        }
        yield* answer("ok");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "work" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const step = (id: string, summary: string, result: string, worker?: string): void => {
      insertMessage(db, {
        id,
        conversationId,
        kind: "step",
        authorBotId: "bot-1",
        turnId: first.turn,
        text: summary,
        data: {
          tool: worker === undefined ? "shell" : "worker",
          status: "done",
          summary,
          narration: null,
          callId: `call-${id}`,
          arguments: worker === undefined ? "{\"command\":\"gh pr merge 7\"}" : "{}",
          batch: `batch-${id}`,
          result,
          ...(worker === undefined ? {} : { worker }),
        },
        createdAt: NOW,
        unread: false,
      });
    };
    step("step-pr", "Merged #7", "PR #7 merged");
    step("step-worker", "Updated Worker wrk-1", "wrk-1 done", "wrk-1");
    step("step-start", "Started Worker", "wrk-4", "wrk-4");
    startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-2 PR #7 merged. Fix the build" });
    startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-1 done. Build" });
    const workerTurns = () =>
      db.prepare("SELECT id, prompt FROM turns WHERE conversation_id = ? AND trigger = 'worker' ORDER BY rowid").all(conversationId);
    expect(workerTurns()).toEqual([]);
    startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-3 done. Other" });
    startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-4 done. Started here" });
    expect(workerTurns()).toHaveLength(1);
    expect(text(workerTurns()[0] ?? {}, "prompt")).toBe("Worker wrk-3 done. Other\nWorker wrk-4 done. Started here");
    hold.release();
    await settle(db, first.turn);
    const queued = workerTurns()[0];
    if (queued === undefined) throw new Error("missing queued worker turn");
    await settle(db, text(queued, "id"));
    expect(workerTurns()).toHaveLength(1);
  });

  it("drops a queued worker wake event after the running turn handles it", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
        }
        yield* answer("ok");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "work" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-1 PR #9 checks passed. Fix" });
    startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-1 PR #9 merged. Fix" });
    insertMessage(db, {
      id: "step-handled",
      conversationId,
      kind: "step",
      authorBotId: "bot-1",
      turnId: first.turn,
      text: "Merged #9",
      data: {
        tool: "shell",
        status: "done",
        summary: "Merged #9",
        narration: null,
        callId: "call-9",
        arguments: "{\"command\":\"gh pr merge 9\"}",
        batch: "batch-9",
        result: "merged",
      },
      createdAt: NOW,
      unread: false,
    });
    const queued = db
      .prepare("SELECT id, prompt FROM turns WHERE conversation_id = ? AND trigger = 'worker' ORDER BY rowid")
      .all(conversationId);
    expect(queued).toHaveLength(1);
    expect(text(queued[0] ?? {}, "prompt")).toBe("Worker wrk-1 PR #9 merged. Fix");
    hold.release();
    await settle(db, first.turn);
    await until(() => turnState(db, text(queued[0] ?? {}, "id")) === "done", "the queued worker turn did not close");
    expect(requests).toHaveLength(1);
    const row = db.prepare("SELECT status, prompt FROM turns WHERE id = ?").get(text(queued[0] ?? {}, "id"));
    expect(row === undefined ? null : [text(row, "status"), textOrNull(row, "prompt")]).toEqual(["done", null]);
  });

  it("keeps worker end wakes when active steps only echo the worker id", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
        }
        yield* answer("ok");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "work" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const shellStep = (id: string, command: string, result: string): void => {
      insertMessage(db, {
        id,
        conversationId,
        kind: "step",
        authorBotId: "bot-1",
        turnId: first.turn,
        text: command,
        data: {
          tool: "shell",
          status: "done",
          summary: command,
          narration: null,
          callId: `call-${id}`,
          arguments: JSON.stringify({ command }),
          batch: `batch-${id}`,
          result,
        },
        createdAt: NOW,
        unread: false,
      });
    };
    shellStep("step-echo", "echo started wrk-1", "started wrk-1");
    shellStep("step-ls", "classify worker ls", "wrk-1 running\nwrk-1 done");
    startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-1 done. Build" });
    const workerTurns = () =>
      db.prepare("SELECT id, queued, prompt FROM turns WHERE conversation_id = ? AND trigger = 'worker' ORDER BY rowid").all(conversationId);
    expect(workerTurns()).toHaveLength(1);
    expect(textOrNull(workerTurns()[0] ?? {}, "prompt")).toBe("Worker wrk-1 done. Build");
    expect(int(workerTurns()[0] ?? {}, "queued")).toBe(1);
    hold.release();
    await settle(db, first.turn);
    const queued = workerTurns()[0];
    if (queued === undefined) throw new Error("missing queued worker turn");
    await settle(db, text(queued, "id"));
    expect(requests).toHaveLength(2);
  });

  it("drops only worker end wakes the active turn acknowledged", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
        }
        yield* answer("ok");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "work" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    insertMessage(db, {
      id: "step-structured",
      conversationId,
      kind: "step",
      authorBotId: "bot-1",
      turnId: first.turn,
      text: "Updated Worker wrk-1",
      data: {
        tool: "worker",
        status: "done",
        summary: "Updated Worker wrk-1",
        narration: null,
        callId: "call-s1",
        arguments: "{}",
        batch: "batch-s1",
        result: "wrk-1 done",
        worker: "wrk-1",
      },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "step-cli",
      conversationId,
      kind: "step",
      authorBotId: "bot-1",
      turnId: first.turn,
      text: "classify worker finish --id wrk-2 --status done",
      data: {
        tool: "shell",
        status: "done",
        summary: "classify worker finish --id wrk-2 --status done",
        narration: null,
        callId: "call-s2",
        arguments: JSON.stringify({ command: "classify worker finish --id wrk-2 --status done" }),
        batch: "batch-s2",
        result: "finished wrk-2",
      },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "progress-3",
      conversationId,
      kind: "progress",
      authorBotId: "bot-1",
      turnId: first.turn,
      text: "Worker wrk-3 done. Built the release.",
      data: {},
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "assistant-4",
      conversationId,
      kind: "assistant",
      authorBotId: "bot-1",
      turnId: first.turn,
      text: "Still working on wrk-4.",
      data: { post: "reply", attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "assistant-5",
      conversationId,
      kind: "assistant",
      authorBotId: "bot-1",
      turnId: first.turn,
      text: "Worker wrk-5 finished.",
      data: { post: "reply", attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "progress-6",
      conversationId,
      kind: "progress",
      authorBotId: "bot-1",
      turnId: first.turn,
      text: "Started wrk-6 and it will be done soon.",
      data: {},
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "step-echo-7",
      conversationId,
      kind: "step",
      authorBotId: "bot-1",
      turnId: first.turn,
      text: "echo started wrk-7",
      data: {
        tool: "shell",
        status: "done",
        summary: "echo started wrk-7",
        narration: null,
        callId: "call-s7",
        arguments: JSON.stringify({ command: "echo started wrk-7" }),
        batch: "batch-s7",
        result: "started wrk-7",
      },
      createdAt: NOW,
      unread: false,
    });
    const lines = [
      "Worker wrk-1 done. One",
      "Worker wrk-2 done. Two",
      "Worker wrk-3 done. Three",
      "Worker wrk-4 done. Four",
      "Worker wrk-5 done. Five",
      "Worker wrk-6 done. Six",
      "Worker wrk-7 done. Seven",
    ];
    for (const line of lines) startTurn(host, { conversationId, trigger: "worker", prompt: line });
    const workerTurns = () =>
      db.prepare("SELECT id, queued, prompt FROM turns WHERE conversation_id = ? AND trigger = 'worker' ORDER BY rowid").all(conversationId);
    expect(workerTurns()).toHaveLength(1);
    expect(textOrNull(workerTurns()[0] ?? {}, "prompt")).toBe(
      ["Worker wrk-4 done. Four", "Worker wrk-6 done. Six", "Worker wrk-7 done. Seven"].join("\n"),
    );
    hold.release();
    await settle(db, first.turn);
    const queued = workerTurns()[0];
    if (queued === undefined) throw new Error("missing queued worker turn");
    await settle(db, text(queued, "id"));
    expect(requests).toHaveLength(2);
  });

  it("surfaces queued worker ends to a running turn and keeps queued messages in order", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const requests: ModelRequest[] = [];
    const ends = ["Worker wrk-1 done. First", "Worker wrk-2 failed. Second", "Worker wrk-3 done. Third"];
    let workerTurn = "";
    let queuedOne = "";
    let queuedTwo = "";
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          yield { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } };
          yield done("tool_use");
          return;
        }
        yield* answer(requests.length === 2 ? "handled" : `reply ${String(requests.length)}`);
      },
    }));
    setToolRunner(() => {
      for (const line of ends) workerTurn = startTurn(host, { conversationId, trigger: "worker", prompt: line }).turn;
      queuedOne = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "queued one" }).turn;
      queuedTwo = sendConversation(host, { conversation: conversationId, id: "msg-3", text: "queued two" }).turn;
      return Promise.resolve({ status: "done", summary: "looked", text: "ok" });
    });
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "work" });
    await settle(db, first.turn);
    await settle(db, queuedTwo);
    expect(requests).toHaveLength(5);
    const cueOf = (request: ModelRequest | undefined): string =>
      request?.messages
        .filter((message) => message.role === "user" && message.text.includes("Worker updates arrived"))
        .map((message) => message.text)
        .join("\n") ?? "";
    expect(cueOf(requests[1])).toContain(ends.join("\n"));
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === "queued one")).toBe(false);
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === "queued two")).toBe(false);
    expect(requests[2]?.messages.some((message) => message.role === "user" && message.text === ends.join("\n"))).toBe(true);
    expect(requests[2]?.note ?? "").toContain("final answer is not shown");
    expect(requests[3]?.messages.some((message) => message.role === "user" && message.text === "queued one")).toBe(true);
    expect(requests[4]?.messages.some((message) => message.role === "user" && message.text === "queued two")).toBe(true);
    const rows = db.prepare("SELECT id, trigger, prompt FROM turns WHERE conversation_id = ? ORDER BY rowid").all(conversationId);
    expect(rows.map((row) => text(row, "trigger"))).toEqual(["user", "worker", "user", "user"]);
    expect(text(rows[1] ?? {}, "id")).toBe(workerTurn);
    expect(text(rows[2] ?? {}, "id")).toBe(queuedOne);
    expect(text(rows[3] ?? {}, "id")).toBe(queuedTwo);
  });

  it("removes an acknowledged wake from the running turn cue and the queued worker turn", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          yield { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } };
          yield done("tool_use");
          return;
        }
        if (requests.length === 2) {
          yield { type: "tool_call", call: { id: "call-2", name: "search", arguments: "{}" } };
          yield done("tool_use");
          return;
        }
        yield* answer(requests.length === 3 ? "handled" : "reply");
      },
    }));
    let activeId = "";
    let workerTurn = "";
    let toolRuns = 0;
    setToolRunner(() => {
      toolRuns += 1;
      if (toolRuns === 1) {
        startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-1 done. One" });
        workerTurn = startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-2 done. Two" }).turn;
      } else if (toolRuns === 2) {
        insertMessage(db, {
          id: "progress-ack",
          conversationId,
          kind: "progress",
          authorBotId: "bot-1",
          turnId: activeId,
          text: "Worker wrk-1 done. Reported it.",
          data: {},
          createdAt: NOW,
          unread: false,
        });
      }
      return Promise.resolve({ status: "done", summary: "looked", text: "ok" });
    });
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "work" });
    activeId = first.turn;
    await settle(db, first.turn);
    await settle(db, workerTurn);
    expect(requests).toHaveLength(4);
    const cueOf = (request: ModelRequest | undefined): string =>
      request?.messages
        .filter((message) => message.role === "user" && message.text.includes("Worker updates arrived"))
        .map((message) => message.text)
        .join("\n") ?? "";
    expect(cueOf(requests[1])).toContain("Worker wrk-1 done. One");
    expect(cueOf(requests[1])).toContain("Worker wrk-2 done. Two");
    expect(cueOf(requests[2])).not.toContain("Worker wrk-1 done. One");
    expect(cueOf(requests[2])).toContain("Worker wrk-2 done. Two");
    expect(requests[3]?.messages.some((message) => message.role === "user" && message.text === "Worker wrk-2 done. Two")).toBe(true);
    expect(JSON.stringify(requests[3]?.messages ?? [])).not.toContain("Worker wrk-1 done. One");
  });

  it("posts an explicit classify send from a worker turn in 1:1 and team chats", async () => {
    for (const kind of ["main", "team"] as const) {
      const db = open();
      const { conversationId } = seed(db);
      const target = kind === "team" ? "team-1" : conversationId;
      if (kind === "team") {
        db.prepare("INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('team-1', 'bot-1', 'team', 'Team', ?)").run(NOW);
      }
      const host: LoopHost = makeHost(db, providerOf({
        wire: "messages",
        stream: async function* () {
          const turnRow = db
            .prepare("SELECT id FROM turns WHERE conversation_id = ? AND trigger = 'worker' ORDER BY rowid DESC LIMIT 1")
            .get(target);
          if (turnRow === undefined) throw new Error("no worker turn");
          const turnId = text(turnRow, "id");
          await postConversation(
            { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() },
            { kind: "bot", botId: "bot-1", conversationId: target, turnId, orchestrator: false },
            { id: `sent-${kind}`, text: "PR #7 merged.", key: `sent-key-${kind}`, post: "message", conversation: target },
          );
          yield* answer("Also kept as the final answer.");
        },
      }));
      const worker = startTurn(host, { conversationId: target, trigger: "worker", prompt: "Worker wrk-1 PR #7 merged. Fix" });
      await settle(db, worker.turn);
      const page = readConversationPage(db, { conversation: target });
      const assistants = page.messages.filter((message) => message.kind === "assistant");
      expect(assistants.map((message) => message.text)).toEqual(["PR #7 merged."]);
      expect(page.messages.some((message) => message.kind === "assistant" && message.text.includes("final answer"))).toBe(false);
      const row = db.prepare("SELECT answer FROM turns WHERE id = ?").get(worker.turn);
      expect(textOrNull(row ?? {}, "answer")).toBe("Also kept as the final answer.");
    }
  });

  it("keeps Worker report and wake prompts in the next turn's history and out of the conversation page", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "responses",
      stream: (request) => {
        requests.push(request);
        return answer(`reply ${String(requests.length)}`);
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "We are planning the launch review." });
    await settle(db, first.turn);
    const report = "Worker worker-1 done. Draft the budget notes.";
    const worker = startTurn(host, { conversationId, trigger: "worker", prompt: report });
    await settle(db, worker.turn);
    const wakePrompt = "Report the team plan.";
    const wake = startTurn(host, { conversationId, trigger: "wake", prompt: wakePrompt });
    await settle(db, wake.turn);
    expect(requests).toHaveLength(3);
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === report)).toBe(true);
    expect(requests[2]?.messages.some((message) => message.role === "user" && message.text === wakePrompt)).toBe(true);
    expect(deltaFrom(requests[1]?.messages.map(messagePrint) ?? [], requests[2]?.messages ?? [])).not.toBeNull();
    const page = readConversationPage(db, { conversation: conversationId });
    const visible = page.messages.map((message) => (message.kind === "user" || message.kind === "assistant" ? message.text : ""));
    expect(visible).not.toContain(report);
    expect(visible).not.toContain(wakePrompt);
  });

  it("logs the time to the first token of each model call with its account and engine", async () => {
    const logged: { event: string; fields: Readonly<Record<string, string | number>> }[] = [];
    setAgentLog((_level, event, fields) => {
      logged.push({ event, fields });
    });
    const db = open();
    const { conversationId } = seed(db);
    const host = makeHost(db, providerOf({ wire: "messages", stream: () => answer("Hello") }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    setAgentLog(null);
    const first = logged.filter((line) => line.event === "first token");
    expect(first).toHaveLength(1);
    expect(first[0]?.fields).toMatchObject({ conversation: conversationId, engine: "anthropic messages" });
    expect(first[0]?.fields["ms"]).toBeGreaterThanOrEqual(0);
  });

  it("stores narration on the step and one assistant reply", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const seen: StoredToolCall[] = [];
    setToolRunner((call) => {
      seen.push(call);
      const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(call.messageId);
      if (row === undefined) throw new Error("step was not stored before the tool ran");
      const data = JSON.parse(text(row, "data")) as unknown;
      if (!isPlainObject(data)) throw new Error("step data is not an object");
      expect(data.status).toBe("running");
      expect(data.result).toBeUndefined();
      expect(data.narration).toBe("I'll look");
      return Promise.resolve({ status: "done", summary: "found it", text: "found a row" });
    });
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return events([
            { type: "text", text: "I'll look" },
            { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{\"q\":\"x\"}" } },
            done("tool_use"),
          ]);
        }
        return answer("The answer");
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "find it" });
    await settle(db, sent.turn);
    expect(executeTool).toBeTypeOf("function");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.name).toBe("search");
    const rows = listStoredMessages(db, conversationId);
    expect(rows.map((row) => row.message.kind)).toEqual(["user", "step", "assistant"]);
    const step = rows[1]?.message;
    const reply = rows[2]?.message;
    if (step?.kind !== "step" || reply?.kind !== "assistant") throw new Error("expected a step and one reply");
    expect(step.narration).toBe("I'll look");
    expect(step.summary).toBe("found it");
    expect(reply.text).toBe("The answer");
    expect(rows.filter((row) => row.message.kind === "assistant")).toHaveLength(1);
    const tool = requests[1]?.messages.find((message) => message.role === "tool");
    expect(tool).toEqual({ role: "tool", callId: "call-1", text: "found a row" });
  });

  it("stores a redacted tool result and sends that text back to the model", async () => {
    const db = open();
    const { conversationId } = seed(db);
    setToolRunner(() =>
      Promise.resolve({
        status: "done",
        summary: "token=abcsecretvalue",
        text: "before\ntoken=abcsecretvalue\nafter",
      }),
    );
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return events([
            { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{\"q\":\"x\"}" } },
            done("tool_use"),
          ]);
        }
        return answer("The answer");
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "find it" });
    await settle(db, sent.turn);
    const rows = listStoredMessages(db, conversationId);
    const stored = rows[1];
    expect(stored?.step?.result).toBe("before\n[redacted]\nafter");
    expect(stored?.step?.summary).toBe("[redacted]");
    const tool = requests[1]?.messages.find((message) => message.role === "tool");
    expect(tool).toEqual({ role: "tool", callId: "call-1", text: "before\n[redacted]\nafter" });
    expect(JSON.stringify(requests)).not.toContain("abcsecretvalue");
    expect(JSON.stringify(rows)).not.toContain("abcsecretvalue");
  });

  it("derives step kind and purpose and stores tool result images on the terminal update", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const file = tempDatabaseFile();
    const dataDir = dirname(file);
    await provisionBotFolder(dataDir, "bot-1", "Bot");
    const image = Buffer.from("synthetic-screenshot");
    setToolRunner(() =>
      Promise.resolve({
        status: "done",
        summary: "Captured the window",
        text: "Captured the window",
        content: [
          { type: "text", text: "Captured the window" },
          { type: "image", mimeType: "image/png", data: image.toString("base64") },
        ],
      }),
    );
    const host = {
      ...makeHost(db, providerOf({
        wire: "messages",
        stream: (request) => {
          if (request.messages.some((message) => message.role === "tool")) return answer("The answer");
          return events([
            {
              type: "tool_call",
              call: {
                id: "call-shot",
                name: "mac_screenshot",
                arguments: JSON.stringify({ description: "Capture the settings window" }),
              },
            },
            done("tool_use"),
          ]);
        },
      })),
      dataDir,
    };
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "take a screenshot" });
    await settle(db, sent.turn);
    const stored = listStoredMessages(db, conversationId)[1];
    expect(stored?.step).toMatchObject({
      tool: "mac_screenshot",
      kind: "screen",
      purpose: "Capture the settings window",
    });
    expect(stored?.step?.images).toMatchObject([{ name: "screenshot-1.png", type: "image/png", size: image.length }]);
    expect(stored?.message).toMatchObject({
      kind: "step",
      tool: "mac_screenshot",
      status: "done",
      stepKind: "screen",
      purpose: "Capture the settings window",
    });
    const media = stored?.step?.images?.[0];
    if (media === undefined) throw new Error("no step image");
    expect(readMedia(db, media.media)?.conversationId).toBe(conversationId);
    expect(db.prepare("SELECT COUNT(*) AS n FROM media").get()?.["n"]).toBe(1);
  });

  it("sends responses done.output back on the next assistant message", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const output = [
      { type: "reasoning", id: "rs_1" },
      { type: "function_call", call_id: "call-1", name: "search", arguments: "{}" },
    ];
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "responses",
      stream: (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return events([
            { type: "text", text: "Looking" },
            { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } },
            done("tool_use", output),
          ]);
        }
        return events([{ type: "text", text: "Done" }, done("end", [{ type: "message", id: "msg_out" }])]);
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "go" });
    await settle(db, sent.turn);
    const assistant = requests[1]?.messages.find((message) => message.role === "assistant");
    expect(assistant).toMatchObject({ role: "assistant", output });
    const stored = listStoredMessages(db, conversationId).find((row) => row.message.kind === "assistant");
    expect(stored?.output).toEqual([{ type: "message", id: "msg_out" }]);
  });

  it("sends one cache key on every turn of a conversation and another in another conversation", async () => {
    const db = open();
    const { conversationId } = seed(db);
    createBot(db, { id: "bot-2", name: "Other", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
    const other = listBots(db).conversations.find((item) => item.bot === "bot-2")?.id ?? "";
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "responses",
      stream: (request) => {
        requests.push(request);
        return answer("ok");
      },
    }));
    await settle(db, sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" }).turn);
    await settle(db, sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" }).turn);
    await settle(db, sendConversation(host, { conversation: other, id: "msg-3", text: "three" }).turn);
    const keys = requests.map((request) => request.cacheKey);
    expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toMatch(/^[0-9a-f]{32}$/);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys.join(" ")).not.toContain(conversationId);
  });

  it("treats a missing done as a cut stream and does not keep the partial text", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const classified: unknown[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      classify: (error) => {
        classified.push(error);
        return failure("network", error instanceof Error ? error.message : "cut");
      },
      stream: () => events([{ type: "text", text: "partial answer" }]),
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(turnState(db, sent.turn)).toBe("error");
    expect(classified[0]).toBeInstanceOf(Error);
    expect(isPlainObject(classified[0]) && "stop" in classified[0]).toBe(false);
    expect(texts(db, conversationId)).toEqual(["hi", "the stream ended before done"]);
    expect(listStoredMessages(db, conversationId).some((row) => row.message.kind === "assistant")).toBe(false);
    expect(partialOf(db, sent.turn)).toEqual({ message: null, text: null });
  });

  it.each([
    ["refusal", "refusal"],
    ["content_filter", "refusal"],
    ["context_window", "context_too_long"],
    ["error", "network"],
  ] as const)("passes done.stop %s to classify and ends the turn as error", async (stop, kind) => {
    const db = open();
    const { conversationId } = seed(db);
    const classified: unknown[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      classify: (error) => {
        classified.push(error);
        return failure(kind, `${stop} happened`);
      },
      stream: () => events([{ type: "text", text: "no" }, done(stop)]),
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(turnState(db, sent.turn)).toBe("error");
    expect(classified).toEqual([expect.objectContaining({ type: "done", stop })]);
    expect(listStoredMessages(db, conversationId).some((row) => row.message.kind === "assistant")).toBe(false);
    const turn = readConversationPage(db, { conversation: conversationId }).turns.find((item) => item.id === sent.turn);
    expect(turn?.attempts).toEqual([
      expect.objectContaining({ account: "acct-1", model: "model-a", outcome: "failed", error: `${stop} happened` }),
    ]);
  });

  it("does not pass end, tool_use, or max_tokens to classify", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const classified: unknown[] = [];
    let calls = 0;
    const host = makeHost(db, providerOf({
      wire: "messages",
      classify: (error) => {
        classified.push(error);
        return failure("network", "should not classify");
      },
      stream: () => {
        calls += 1;
        if (calls === 1) {
          return events([
            { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } },
            done("tool_use"),
          ]);
        }
        return events([{ type: "text", text: "bounded" }, done("max_tokens")]);
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(classified).toEqual([]);
    expect(turnState(db, sent.turn)).toBe("done");
    expect(texts(db, conversationId)).toContain("bounded");
  });

  it("ends as stopped when the provider throws Cancelled", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const classified: unknown[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      classify: (error) => {
        classified.push(error);
        return failure("network", "no");
      },
      stream: () => {
        throw new Cancelled();
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(turnState(db, sent.turn)).toBe("stopped");
    expect(classified).toEqual([]);
    expect(texts(db, conversationId)).toEqual(["hi", "Stopped."]);
  });

  it("stops a running turn and a queued turn once", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    let calls = 0;
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        calls += 1;
        await hold.promise;
        if (request.signal?.aborted) throw new Cancelled();
        yield* answer("late");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => calls >= 1, "the stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, second.turn)).toBe("queued");
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    hold.release();
    await settle(db, first.turn);
    await settle(db, second.turn);
    expect(turnState(db, first.turn)).toBe("stopped");
    expect(turnState(db, second.turn)).toBe("stopped");
    expect(calls).toBe(1);
  });

  it("stops the running turn when its message is edited and keeps the old reply out", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        const user = [...request.messages].reverse().find((message) => message.role === "user");
        const mine = user?.role === "user" ? user.text : "";
        if (mine === "first") {
          yield { type: "text", text: "Half" };
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield* answer(" old");
          return;
        }
        yield* answer(`answer ${mine}`);
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "first" });
    await seenPartial(db, sent.turn, "Half");
    const edited = editConversation(host, { conversation: conversationId, message: "msg-1", text: "edited", key: "edit-1" });
    expect(turnState(db, sent.turn)).toBe("stopped");
    expect(turnState(db, edited.turn)).not.toBe("queued");
    hold.release();
    await settle(db, edited.turn);
    const page = readConversationPage(db, { conversation: conversationId });
    const shown = page.messages.filter((message) => !message.replaced);
    expect(shown.map((message) => (message.kind === "user" || message.kind === "assistant" ? message.text : message.kind))).toEqual([
      "edited",
      "answer edited",
    ]);
  });

  it("stops queued turns whose messages an edit replaces", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    let calls = 0;
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        calls += 1;
        const user = [...request.messages].reverse().find((message) => message.role === "user");
        const mine = user?.role === "user" ? user.text : "";
        if (mine === "first") {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield* answer("old answer");
          return;
        }
        yield* answer(`answer ${mine}`);
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "first" });
    await started(db, first.turn);
    await until(() => calls >= 1, "the first stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, second.turn)).toBe("queued");
    const edited = editConversation(host, { conversation: conversationId, message: "msg-1", text: "edited", key: "edit-1" });
    expect(turnState(db, first.turn)).toBe("stopped");
    expect(turnState(db, second.turn)).toBe("stopped");
    hold.release();
    await settle(db, edited.turn);
    const page = readConversationPage(db, { conversation: conversationId });
    const shown = page.messages.filter((message) => !message.replaced);
    expect(shown.map((message) => (message.kind === "user" || message.kind === "assistant" ? message.text : message.kind))).toEqual([
      "edited",
      "answer edited",
    ]);
    expect(calls).toBe(2);
  });

  it("stores comments with author snapshots and shows them with replyTo in the model prompt", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertMessage(db, {
      id: "src-bot",
      conversationId,
      kind: "assistant",
      authorBotId: "bot-1",
      turnId: null,
      text: "The weekly report goes out at 09:00.",
      data: { attachments: [], post: "reply", model: null },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "src-person",
      conversationId,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "keep the current retry count",
      data: { attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: (request) => {
        requests.push(request);
        return answer("Done");
      },
    }));
    const sent = sendConversation(host, {
      conversation: conversationId,
      id: "msg-comments",
      text: "Please update both.",
      replyTo: "src-bot",
      comments: [
        { source: "src-bot", quote: "The weekly report goes out at 09:00.", comment: "move this to 10:00?", occurrence: 0 },
        { source: "src-person", quote: "keep the current retry count", comment: "   " },
      ],
    });
    await settle(db, sent.turn);
    const page = readConversationPage(db, { conversation: conversationId });
    const row = page.messages.find((message) => message.id === "msg-comments");
    expect(row?.kind === "user" ? row.comments : undefined).toEqual([
      {
        source: "src-bot",
        quote: "The weekly report goes out at 09:00.",
        comment: "move this to 10:00?",
        occurrence: 0,
        author: "Bot",
      },
      { source: "src-person", quote: "keep the current retry count" },
    ]);
    const prompt = requests[0]?.messages.filter((message) => message.role === "user").at(-1);
    const sentText = prompt?.role === "user" ? prompt.text : "";
    expect(sentText).toContain("Replying to your message:");
    expect(sentText).toContain("The person marked parts of earlier messages:");
    expect(sentText).toContain("1. From Bot:\n   > The weekly report goes out at 09:00.\n   Comment: move this to 10:00?");
    expect(sentText).toContain("2. From the person:\n   > keep the current retry count\n\nPlease update both.");
    expect(sentText.indexOf("Replying to your message:")).toBeLessThan(
      sentText.indexOf("The person marked parts of earlier messages:"),
    );
    expect(sentText.indexOf("The person marked parts of earlier messages:")).toBeLessThan(sentText.indexOf("Please update both."));
  });

  it("sends a comment-only message, stores it, and marks the comments as the request", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertMessage(db, {
      id: "src-bot",
      conversationId,
      kind: "assistant",
      authorBotId: "bot-1",
      turnId: null,
      text: "Draft reply",
      data: { attachments: [], post: "reply", model: null },
      createdAt: NOW,
      unread: false,
    });
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: (request) => {
        requests.push(request);
        return answer("Done");
      },
    }));
    const sent = sendConversation(host, {
      conversation: conversationId,
      id: "msg-comment-only",
      text: "",
      comments: [
        { source: "src-bot", quote: "Draft reply", comment: "make it shorter" },
        { source: "src-bot", quote: "Draft" },
      ],
    });
    await settle(db, sent.turn);
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.find((message) => message.id === "msg-comment-only")).toMatchObject({
      kind: "user",
      text: "",
      comments: [
        { source: "src-bot", quote: "Draft reply", comment: "make it shorter", author: "Bot" },
        { source: "src-bot", quote: "Draft", author: "Bot" },
      ],
    });
    const prompt = requests[0]?.messages.find((message) => message.role === "user");
    const sentText = prompt?.role === "user" ? prompt.text : "";
    expect(sentText).toContain("The person marked parts of earlier messages:");
    expect(sentText).toContain("The person did not write a separate message; the marked comments above are the request.");
  });

  it("rejects invalid comments atomically without storing a message or a turn", () => {
    const db = open();
    const { conversationId } = seed(db);
    insertMessage(db, {
      id: "src-bot",
      conversationId,
      kind: "assistant",
      authorBotId: "bot-1",
      turnId: null,
      text: "Draft reply",
      data: { attachments: [], post: "reply", model: null },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "src-event",
      conversationId,
      kind: "event",
      authorBotId: null,
      turnId: null,
      text: "note",
      data: { type: "note" },
      createdAt: NOW,
      unread: false,
    });
    const host = makeHost(db, null);
    const messagesBefore = int(db.prepare("SELECT count(*) AS n FROM messages").get() ?? { n: 0 }, "n");
    const turnsBefore = int(db.prepare("SELECT count(*) AS n FROM turns").get() ?? { n: 0 }, "n");
    expect(() =>
      sendConversation(host, {
        conversation: conversationId,
        id: "bad-quote-only",
        text: "",
        comments: [{ source: "src-bot", quote: "Draft reply" }],
      }),
    ).toThrow(/needs at least one comment/);
    expect(() =>
      sendConversation(host, {
        conversation: conversationId,
        id: "bad-source",
        text: "hi",
        comments: [{ source: "missing-message", quote: "Draft" }],
      }),
    ).toThrow(/no message missing-message/);
    expect(() =>
      sendConversation(host, {
        conversation: conversationId,
        id: "bad-kind",
        text: "hi",
        comments: [{ source: "src-event", quote: "note" }],
      }),
    ).toThrow(/cannot be quoted/);
    expect(int(db.prepare("SELECT count(*) AS n FROM messages").get() ?? { n: 0 }, "n")).toBe(messagesBefore);
    expect(int(db.prepare("SELECT count(*) AS n FROM turns").get() ?? { n: 0 }, "n")).toBe(turnsBefore);
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.some((message) => message.id.startsWith("bad-"))).toBe(false);
  });

  it("preserves, replaces, and clears comments on edit while keeping replyTo", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertMessage(db, {
      id: "src-bot",
      conversationId,
      kind: "assistant",
      authorBotId: "bot-1",
      turnId: null,
      text: "Original answer",
      data: { attachments: [], post: "reply", model: null },
      createdAt: NOW,
      unread: false,
    });
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: () => answer("Edited answer"),
    }));
    const sent = sendConversation(host, {
      conversation: conversationId,
      id: "msg-edit-comments",
      text: "First",
      replyTo: "src-bot",
      comments: [{ source: "src-bot", quote: "Original", comment: "tighten it" }],
    });
    await settle(db, sent.turn);
    const first = editConversation(host, { conversation: conversationId, message: "msg-edit-comments", text: "Edited text", key: "e1" });
    await settle(db, first.turn);
    expect(readConversationPage(db, { conversation: conversationId }).messages.find((m) => m.id === "msg-edit-comments")).toMatchObject({
      kind: "user",
      text: "Edited text",
      replyTo: "src-bot",
      comments: [{ source: "src-bot", quote: "Original", comment: "tighten it", author: "Bot" }],
    });
    const second = editConversation(host, {
      conversation: conversationId,
      message: "msg-edit-comments",
      text: "Edited again",
      key: "e2",
      comments: [{ source: "src-bot", quote: "Original answer", comment: "new note" }],
    });
    await settle(db, second.turn);
    expect(readConversationPage(db, { conversation: conversationId }).messages.find((m) => m.id === "msg-edit-comments")).toMatchObject({
      kind: "user",
      text: "Edited again",
      replyTo: "src-bot",
      comments: [{ source: "src-bot", quote: "Original answer", comment: "new note", author: "Bot" }],
    });
    const third = editConversation(host, {
      conversation: conversationId,
      message: "msg-edit-comments",
      text: "Edited without comments",
      key: "e3",
      comments: [],
    });
    await settle(db, third.turn);
    const cleared = readConversationPage(db, { conversation: conversationId }).messages.find((m) => m.id === "msg-edit-comments");
    expect(cleared).toMatchObject({ kind: "user", text: "Edited without comments", replyTo: "src-bot" });
    expect(cleared !== undefined && cleared.kind === "user" ? "comments" in cleared : true).toBe(false);
    const turnsBefore = int(db.prepare("SELECT count(*) AS n FROM turns").get() ?? { n: 0 }, "n");
    expect(() =>
      editConversation(host, {
        conversation: conversationId,
        message: "msg-edit-comments",
        text: "",
        key: "e4",
        comments: [],
      }),
    ).toThrow(/needs at least one comment/);
    expect(() =>
      editConversation(host, {
        conversation: conversationId,
        message: "msg-edit-comments",
        text: "Text",
        key: "e5",
        comments: [{ source: "missing-source", quote: "x" }],
      }),
    ).toThrow(/no message missing-source/);
    expect(int(db.prepare("SELECT count(*) AS n FROM turns").get() ?? { n: 0 }, "n")).toBe(turnsBefore);
    expect(readConversationPage(db, { conversation: conversationId }).messages.find((m) => m.id === "msg-edit-comments")).toMatchObject({
      kind: "user",
      text: "Edited without comments",
      replyTo: "src-bot",
    });
  });

  it("keeps old client send and edit without comments working and stores no comments", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: () => answer("Hello back"),
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-old", text: "Hello" });
    await settle(db, sent.turn);
    const edited = editConversation(host, { conversation: conversationId, message: "msg-old", text: "Hello again", key: "old-edit" });
    await settle(db, edited.turn);
    const row = readConversationPage(db, { conversation: conversationId }).messages.find((m) => m.id === "msg-old");
    expect(row).toMatchObject({ kind: "user", text: "Hello again", attachments: [] });
    expect(row !== undefined && row.kind === "user" ? "comments" in row : true).toBe(false);
  });

  it("sends the edited message's image as media even when rows follow it", async () => {
    const db = open();
    const { conversationId } = seed(db, "claude-sonnet-4-6");
    const dataDir = dirname(tempDatabaseFile());
    const image = Buffer.from("synthetic-edit-image");
    const stored = await storeStream({
      db,
      dataDir,
      body: Readable.from([image]),
      name: "pixel.png",
      type: "image/png",
      now: NOW,
    });
    const attachment = { media: stored.id, name: stored.name, type: stored.type, size: stored.size };
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = {
      ...makeHost(db, providerOf({
        wire: "messages",
        stream: async function* (request) {
          requests.push(request);
          const user = [...request.messages].reverse().find((message) => message.role === "user");
          if (user?.role === "user" && user.text === "see it") {
            await hold.promise;
            if (request.signal?.aborted) throw new Cancelled();
            yield* answer("old reply");
            return;
          }
          yield* answer("new reply");
        },
      })),
      dataDir,
    };
    const sent = sendConversation(host, {
      conversation: conversationId,
      id: "msg-1",
      text: "see it",
      attachments: [attachment],
    });
    await started(db, sent.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const edited = editConversation(host, {
      conversation: conversationId,
      message: "msg-1",
      text: "look again",
      key: "edit-1",
    });
    insertMessage(db, {
      id: "late-reply",
      conversationId,
      kind: "assistant",
      authorBotId: "bot-1",
      turnId: sent.turn,
      text: "late old reply",
      data: { post: "reply", attachments: [], model: null },
      createdAt: NOW,
      unread: false,
    });
    hold.release();
    await settle(db, edited.turn);
    const editRequest = requests.find((request) =>
      request.messages.some((message) => message.role === "user" && message.text === "look again"),
    );
    if (editRequest === undefined) throw new Error("the edit turn did not call the model");
    const body = JSON.stringify(buildRequest("messages", editRequest).body);
    expect(body).toContain(image.toString("base64"));
    expect(body).not.toContain("Attached image pixel.png");
  });

  it("sends the edited message's image as media every time during a running turn over 200 runs", async () => {
    const db = open();
    const { conversationId } = seed(db, "claude-sonnet-4-6");
    const dataDir = dirname(tempDatabaseFile());
    const image = Buffer.from("synthetic-edit-image");
    const stored = await storeStream({
      db,
      dataDir,
      body: Readable.from([image]),
      name: "pixel.png",
      type: "image/png",
      now: NOW,
    });
    const attachment = { media: stored.id, name: stored.name, type: stored.type, size: stored.size };
    const holds = new Map<string, ReturnType<typeof gate>>();
    const startedAsks = new Set<string>();
    const requests: ModelRequest[] = [];
    const host = {
      ...makeHost(db, providerOf({
        wire: "messages",
        stream: async function* (request) {
          requests.push(request);
          const user = [...request.messages].reverse().find((message) => message.role === "user");
          const mine = user?.role === "user" ? user.text : "";
          if (mine.startsWith("ask ")) {
            startedAsks.add(mine);
            const hold = gate();
            holds.set(mine, hold);
            await hold.promise;
            if (request.signal?.aborted) throw new Cancelled();
            yield* answer(`old answer ${mine}`);
            return;
          }
          yield* answer(`new answer ${mine}`);
        },
      })),
      dataDir,
    };
    const base64 = image.toString("base64");
    for (let index = 0; index < 200; index += 1) {
      const ask = `ask ${String(index)}`;
      const edit = `edit ${String(index)}`;
      const sent = sendConversation(host, {
        conversation: conversationId,
        id: `msg-${String(index)}`,
        text: ask,
        attachments: [attachment],
      });
      await started(db, sent.turn);
      await until(() => startedAsks.has(ask), `the stream for ${ask} did not start`);
      const edited = editConversation(host, {
        conversation: conversationId,
        message: `msg-${String(index)}`,
        text: edit,
        key: `edit-${String(index)}`,
      });
      holds.get(ask)?.release();
      await settle(db, edited.turn);
      const editRequest = requests.find((request) =>
        request.messages.some((message) => message.role === "user" && message.text === edit),
      );
      if (editRequest === undefined) throw new Error(`the edit turn for ${edit} did not call the model`);
      const body = JSON.stringify(buildRequest("messages", editRequest).body);
      expect(body, `run ${String(index)}`).toContain(base64);
    }
  }, 60_000);

  it("queues a second user turn and lets a routine run beside it", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    let routineSawUser = false;
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        const routine = request.messages.some((message) => message.role === "user" && message.text === "check the calendar");
        if (routine) {
          const row = db.prepare("SELECT status, queued FROM turns WHERE trigger = 'user' AND queued = 0").get();
          routineSawUser = row !== undefined && text(row, "status") === "running";
          yield* answer("Nothing due");
          return;
        }
        await hold.promise;
        if (request.signal?.aborted) throw new Cancelled();
        const users = request.messages.filter((message) => message.role === "user");
        const mine = users.at(-1);
        yield* answer(mine !== undefined && mine.text === "two" ? "second" : "first");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the user stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, second.turn)).toBe("queued");
    const routine = startTurn(host, {
      conversationId,
      trigger: "routine",
      routineId: "routine-1",
      prompt: "check the calendar",
    });
    await settle(db, routine.turn);
    expect(routineSawUser).toBe(true);
    expect(turnState(db, first.turn)).toBe("running");
    expect(turnState(db, second.turn)).toBe("queued");
    const routineRequest = requests.find((request) =>
      request.messages.some((message) => message.role === "user" && message.text === "check the calendar"),
    );
    expect(routineRequest?.messages.map((message) => message.role === "user" ? message.text : message.role)).toEqual([
      "check the calendar",
    ]);
    hold.release();
    await settle(db, first.turn);
    await settle(db, second.turn);
    expect(texts(db, conversationId)).toEqual(["one", "Nothing due", "first", "two", "second"]);
    const card = listStoredMessages(db, conversationId).find(
      (row) => row.message.kind === "assistant" && row.message.routine !== undefined,
    );
    expect(card?.message.kind === "assistant" ? card.message.routine : null).toBe("routine-1");
  });

  it("moves a queued user message below the running turn's reply when its turn starts", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const firstHold = gate();
    const secondHold = gate();
    let calls = 0;
    let ms = Date.parse(NOW);
    const host: LoopHost = {
      ...makeHost(
        db,
        providerOf({
          wire: "messages",
          stream: async function* (request) {
            calls += 1;
            const users = request.messages.filter((message) => message.role === "user");
            const mine = users.at(-1);
            const latest = mine !== undefined && mine.text === "two" ? "two" : "one";
            if (latest === "one") {
              await firstHold.promise;
              if (request.signal?.aborted) throw new Cancelled();
              yield* answer("first");
              return;
            }
            await secondHold.promise;
            if (request.signal?.aborted) throw new Cancelled();
            yield* answer("second");
          },
        }),
      ),
      now: () => {
        ms += 1000;
        return new Date(ms);
      },
    };
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => calls >= 1, "the first stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, second.turn)).toBe("queued");
    const queuedPage = readConversationPage(db, { conversation: conversationId });
    expect(queuedPage.messages.some((message) => message.kind === "user" && message.text === "two")).toBe(false);
    firstHold.release();
    await until(
      () => turnState(db, second.turn) === "running" && turnState(db, first.turn) === "done",
      "the queued turn did not start",
    );
    const page = readConversationPage(db, { conversation: conversationId });
    const two = page.messages.find((message) => message.kind === "user" && message.text === "two");
    if (two === undefined || two.kind !== "user") throw new Error("no user row");
    const assistant = page.messages.find((message) => message.turn === first.turn && message.kind === "assistant");
    if (assistant === undefined || assistant.kind !== "assistant") throw new Error("no assistant row");
    expect(assistant.seq).toBeLessThan(two.seq);
    expect(page.messages.findIndex((message) => message.id === assistant.id)).toBeLessThan(
      page.messages.findIndex((message) => message.id === two.id),
    );
    expect(two.createdAt > assistant.createdAt).toBe(true);
    secondHold.release();
    await settle(db, second.turn);
  });

  it("keeps a message queued during a running turn out of its model call and runs it once", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        const users = request.messages.filter((message) => message.role === "user");
        if (users.length === 1 && users[0]?.text === "one") {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield* answer("first");
          return;
        }
        yield* answer("later");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    const third = sendConversation(host, { conversation: conversationId, id: "msg-3", text: "three" });
    expect(turnState(db, second.turn)).toBe("queued");
    expect(turnState(db, third.turn)).toBe("queued");
    const queuedSeen = (): boolean => requests.some((request) => JSON.stringify(request.messages).includes("two"));
    expect(queuedSeen()).toBe(false);
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.some((message) => message.kind === "user" && message.text === "two")).toBe(false);
    expect(listStoredMessages(db, conversationId).some((row) => row.message.id === "msg-2")).toBe(false);
    hold.release();
    await settle(db, first.turn);
    await settle(db, second.turn);
    await settle(db, third.turn);
    expect(requests).toHaveLength(3);
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === "two")).toBe(true);
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === "three")).toBe(false);
    expect(requests[2]?.messages.some((message) => message.role === "user" && message.text === "three")).toBe(true);
    const rows = db.prepare("SELECT id, status, queued FROM turns WHERE id IN (?, ?) ORDER BY rowid").all(second.turn, third.turn);
    expect(rows.map((row) => [text(row, "id"), text(row, "status"), int(row, "queued")])).toEqual([
      [second.turn, "done", 0],
      [third.turn, "done", 0],
    ]);
    expect(readQueue(db, { conversation: conversationId }).items).toEqual([]);
    const after = readConversationPage(db, { conversation: conversationId });
    expect(after.messages.some((message) => message.kind === "user" && message.id === "msg-3")).toBe(true);
    expect(listStoredMessages(db, conversationId).map((row) => row.message.id)).toEqual(
      after.messages.filter((message) => !message.replaced).map((message) => message.id),
    );
  });

  it("keeps a message queued between two model calls of a running turn out of the second call", async () => {
    const db = open();
    const { conversationId } = seed(db);
    setToolRunner(() => Promise.resolve({ status: "done", summary: "looked it up", text: "found it" }));
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } };
          yield done("tool_use");
          return;
        }
        const hasTwo = request.messages.some((message) => message.role === "user" && message.text === "two");
        yield* answer(hasTwo ? "both" : "first");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, second.turn)).toBe("queued");
    expect(readConversationPage(db, { conversation: conversationId }).messages.some((message) => message.id === "msg-2")).toBe(false);
    expect(listStoredMessages(db, conversationId).some((row) => row.message.id === "msg-2")).toBe(false);
    hold.release();
    await settle(db, first.turn);
    await settle(db, second.turn);
    expect(requests).toHaveLength(3);
    expect(requests[1]?.messages.some((message) => message.role === "tool")).toBe(true);
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === "two")).toBe(false);
    expect(requests[2]?.messages.some((message) => message.role === "user" && message.text === "two")).toBe(true);
    expect(texts(db, conversationId)).toEqual(["one", "first", "two", "both"]);
    expect(readQueue(db, { conversation: conversationId }).items).toEqual([]);
  });

  it("closes a waiting queued turn that a running turn read and answered", async () => {
    const db = open();
    const { conversationId } = seed(db);
    setToolRunner(() => Promise.resolve({ status: "done", summary: "looked it up", text: "found it" }));
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } };
          yield done("tool_use");
          return;
        }
        yield* answer("answer both");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, second.turn)).toBe("queued");
    db.prepare("UPDATE turns SET team = json_object('conversation', ?, 'post', 'post-1') WHERE id IN (?, ?)").run(
      conversationId,
      first.turn,
      second.turn,
    );
    hold.release();
    await settle(db, first.turn);
    await settle(db, second.turn);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === "two")).toBe(true);
    const row = db.prepare("SELECT status, queued, answer FROM turns WHERE id = ?").get(second.turn);
    expect(row === undefined ? null : [text(row, "status"), int(row, "queued"), text(row, "answer")]).toEqual([
      "done",
      0,
      "answer both",
    ]);
    const kept = db
      .prepare("SELECT id FROM messages WHERE turn_id = ? AND kind = 'user' AND replaced_by IS NULL")
      .all(second.turn)
      .map((item) => text(item, "id"));
    expect(kept).toEqual(["msg-2"]);
    expect(texts(db, conversationId)).toEqual(["one", "two", "answer both"]);
    expect(readQueue(db, { conversation: conversationId }).items).toEqual([]);
  });

  it("closes a waiting queued turn that a promoted turn read and answered", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield* answer("first");
          return;
        }
        yield* answer("answer both");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    const third = sendConversation(host, { conversation: conversationId, id: "msg-3", text: "three" });
    expect(turnState(db, second.turn)).toBe("queued");
    expect(turnState(db, third.turn)).toBe("queued");
    db.prepare("UPDATE turns SET team = json_object('conversation', ?, 'post', 'post-1') WHERE id IN (?, ?)").run(
      conversationId,
      second.turn,
      third.turn,
    );
    hold.release();
    await settle(db, first.turn);
    await settle(db, second.turn);
    await settle(db, third.turn);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages.some((message) => message.role === "user" && message.text === "three")).toBe(true);
    const row = db.prepare("SELECT status, queued, answer FROM turns WHERE id = ?").get(third.turn);
    expect(row === undefined ? null : [text(row, "status"), int(row, "queued"), text(row, "answer")]).toEqual([
      "done",
      0,
      "answer both",
    ]);
    const kept = db
      .prepare("SELECT id FROM messages WHERE turn_id = ? AND kind = 'user' AND replaced_by IS NULL")
      .all(third.turn)
      .map((item) => text(item, "id"));
    expect(kept).toEqual(["msg-3"]);
    expect(readQueue(db, { conversation: conversationId }).items).toEqual([]);
  });

  it("keeps a post queued while a promoted wake turn runs and runs the wait after it", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        const users = request.messages.filter((message) => message.role === "user");
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield* answer("first");
          return;
        }
        yield* answer(`answer ${String(users.length)}`);
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const wake = startTurn(host, { conversationId, trigger: "wake", prompt: "check the calendar" });
    expect(turnState(db, wake.turn)).toBe("queued");
    const folded = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "also this" });
    expect(turnState(db, folded.turn)).toBe("queued");
    hold.release();
    await settle(db, first.turn);
    await settle(db, wake.turn);
    await settle(db, folded.turn);
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[1]?.messages)).not.toContain("also this");
    expect(JSON.stringify(requests[2]?.messages)).toContain("also this");
    expect(turnState(db, wake.turn)).toBe("done");
    expect(turnState(db, folded.turn)).toBe("done");
    expect(readQueue(db, { conversation: conversationId }).items).toEqual([]);

    const holdSecond = gate();
    const secondRequests: ModelRequest[] = [];
    const host2 = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        secondRequests.push(request);
        if (secondRequests.length === 1) {
          await holdSecond.promise;
          if (request.signal?.aborted) throw new Cancelled();
        }
        yield* answer("reply");
      },
    }));
    const other = sendConversation(host2, { conversation: conversationId, id: "msg-3", text: "three" });
    await started(db, other.turn);
    await until(() => secondRequests.length >= 1, "the third stream did not start");
    const post = sendConversation(host2, { conversation: conversationId, id: "msg-4", text: "four" });
    const wakeAfter = startTurn(host2, { conversationId, trigger: "wake", prompt: "check the mail" });
    expect(turnState(db, post.turn)).toBe("queued");
    expect(turnState(db, wakeAfter.turn)).toBe("queued");
    holdSecond.release();
    await settle(db, other.turn);
    await settle(db, post.turn);
    await settle(db, wakeAfter.turn);
    expect(secondRequests).toHaveLength(3);
    expect(turnState(db, wakeAfter.turn)).toBe("done");
    expect(readQueue(db, { conversation: conversationId }).items).toEqual([]);
  });

  it("does not fold a queued post when a routine turn ends beside it", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        requests.push(request);
        if (requests.length === 1) {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
        }
        yield* answer("reply");
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the first stream did not start");
    const post = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, post.turn)).toBe("queued");
    const routine = startTurn(host, { conversationId, trigger: "routine", routineId: "routine-1", prompt: "check the calendar" });
    await settle(db, routine.turn);
    expect(turnState(db, post.turn)).toBe("queued");
    hold.release();
    await settle(db, first.turn);
    await settle(db, post.turn);
    expect(requests).toHaveLength(3);
    expect(turnState(db, post.turn)).toBe("done");
    expect(readQueue(db, { conversation: conversationId }).items).toEqual([]);
  });

  it("sweeps answered queued turns at startup and leaves waiting ones alone", () => {
    const db = open();
    const { conversationId } = seed(db);
    const queueTurn = (id: string, trigger: string, prompt: string | null = null, conversation = conversationId): void => {
      db.prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued, prompt)
         VALUES (?, ?, ?, 'running', ?, '[]', 1, ?)`,
      ).run(id, conversation, trigger, "2026-01-02T01:00:00.000Z", prompt);
    };
    const doneTurn = (id: string, startedAt: string, endedAt: string, conversation = conversationId): void => {
      db.prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts, queued)
         VALUES (?, ?, 'user', 'done', ?, ?, '[]', 0)`,
      ).run(id, conversation, startedAt, endedAt);
    };
    const queuedMessage = (id: string, turnId: string, createdAt: string, conversation = conversationId): void => {
      insertMessage(db, {
        id,
        conversationId: conversation,
        kind: "user",
        authorBotId: null,
        turnId,
        text: id,
        data: { attachments: [] },
        createdAt,
        unread: false,
      });
    };
    const assistant = (id: string, turnId: string, text: string, conversation = conversationId): void => {
      insertMessage(db, {
        id,
        conversationId: conversation,
        kind: "assistant",
        authorBotId: "bot-1",
        turnId,
        text,
        data: { post: "reply", attachments: [] },
        createdAt: "2026-01-02T02:05:00.000Z",
        unread: false,
      });
    };

    doneTurn("turn-answered", "2026-01-02T02:00:00.000Z", "2026-01-02T02:05:00.000Z");
    assistant("msg-answer", "turn-answered", "answer both");
    doneTurn("turn-delivered", "2026-01-02T02:00:00.000Z", "2026-01-02T02:04:00.000Z");
    db.prepare("UPDATE turns SET team = json_object('conversation', ?, 'post', 'post-shared') WHERE id = 'turn-delivered'").run(
      conversationId,
    );
    const sharePost = (conversation: string, ...ids: string[]): void => {
      for (const id of ids) {
        db.prepare("UPDATE turns SET team = json_object('conversation', ?, 'post', 'post-shared') WHERE id = ?").run(conversation, id);
      }
    };
    queueTurn("turn-folded", "user");
    queuedMessage("msg-folded", "turn-folded", "2026-01-02T01:00:00.000Z");
    sharePost(conversationId, "turn-folded");

    queueTurn("turn-really", "user");
    queuedMessage("msg-really", "turn-really", "2026-01-02T02:04:00.000Z");

    doneTurn("turn-stepped", "2026-01-02T02:00:00.000Z", "2026-01-02T02:05:00.000Z");
    insertMessage(db, {
      id: "step-1",
      conversationId,
      kind: "step",
      authorBotId: "bot-1",
      turnId: "turn-stepped",
      text: "",
      data: { tool: "shell", status: "done", summary: "", narration: null, callId: "c1", arguments: "{}", batch: "b1" },
      createdAt: "2026-01-02T02:03:00.000Z",
      unread: false,
    });
    assistant("msg-step-answer", "turn-stepped", "stepped answer");
    queueTurn("turn-after-step", "user");
    queuedMessage("msg-after-step", "turn-after-step", "2026-01-02T02:02:00.000Z");
    sharePost(conversationId, "turn-after-step");
    queueTurn("turn-hidden", "user");
    queuedMessage("msg-hidden", "turn-hidden", "2026-01-02T02:02:00.000Z");

    queueTurn("turn-wake", "wake", "check the calendar");

    db.prepare("INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('team-1', 'bot-1', 'team', 'Team', ?)").run(NOW);
    db.prepare("INSERT INTO conversations (id, bot_id, kind, team_id, created_at) VALUES ('seat-1', 'bot-1', 'seat', 'team-1', ?)").run(NOW);
    doneTurn("turn-seat-done", "2026-01-02T02:00:00.000Z", "2026-01-02T02:05:00.000Z", "seat-1");
    assistant("msg-seat-answer", "turn-seat-done", "seat answer", "seat-1");
    queueTurn("turn-seat-queued", "user", null, "seat-1");
    queuedMessage("msg-seat-queued", "turn-seat-queued", "2026-01-02T01:00:00.000Z", "seat-1");
    sharePost("seat-1", "turn-seat-queued");
    queueTurn("turn-seat-plan", "user", null, "seat-1");
    db.prepare("UPDATE turns SET plan_step = 'step-1' WHERE id = 'turn-seat-plan'").run();
    queuedMessage("msg-seat-plan", "turn-seat-plan", "2026-01-02T01:00:00.000Z", "seat-1");
    doneTurn("turn-team-done", "2026-01-02T02:00:00.000Z", "2026-01-02T02:05:00.000Z", "team-1");
    assistant("msg-team-answer", "turn-team-done", "team answer", "team-1");
    queueTurn("turn-team-queued", "user", null, "team-1");
    queuedMessage("msg-team-queued", "turn-team-queued", "2026-01-02T01:00:00.000Z", "team-1");
    sharePost("team-1", "turn-team-queued");

    const before = int(db.prepare("SELECT count(*) AS n FROM messages").get() ?? {}, "n");
    const host = makeHost(db, null);
    expect(sweepAnsweredQueuedTurns(host, NOW)).toBe(4);
    expect(turnState(db, "turn-folded")).toBe("done");
    expect(turnState(db, "turn-after-step")).toBe("done");
    expect(turnState(db, "turn-seat-queued")).toBe("done");
    expect(turnState(db, "turn-team-queued")).toBe("done");
    expect(text(db.prepare("SELECT answer FROM turns WHERE id = 'turn-folded'").get() ?? {}, "answer")).toBe("answer both");
    expect(text(db.prepare("SELECT answer FROM turns WHERE id = 'turn-seat-queued'").get() ?? {}, "answer")).toBe("seat answer");
    expect(text(db.prepare("SELECT answer FROM turns WHERE id = 'turn-team-queued'").get() ?? {}, "answer")).toBe("team answer");
    expect(turnState(db, "turn-really")).toBe("queued");
    expect(turnState(db, "turn-hidden")).toBe("queued");
    expect(turnState(db, "turn-wake")).toBe("queued");
    expect(turnState(db, "turn-seat-plan")).toBe("queued");
    expect(int(db.prepare("SELECT count(*) AS n FROM messages").get() ?? {}, "n")).toBe(before);
    expect(sweepAnsweredQueuedTurns(host, NOW)).toBe(0);
  });

  it("makes the last model call of a turn with tools turned off and tells the bot why", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: (request) => {
        requests.push(request);
        if (request.tools === undefined) return answer("bounded");
        return events([
          { type: "tool_call", call: { id: `call-${String(requests.length)}`, name: "search", arguments: "{}" } },
          done("tool_use"),
        ]);
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "loop" });
    await settle(db, sent.turn);
    expect(requests).toHaveLength(STEP_LIMIT);
    expect(requests[STEP_LIMIT - 1]?.tools).toBeUndefined();
    expect(requests[STEP_LIMIT - 1]?.note).toContain("You have used every tool call this turn allows.");
    expect(requests[STEP_LIMIT - 2]?.note ?? "").not.toContain("You have used every tool call");
    expect(requests[STEP_LIMIT - 2]?.tools?.map((tool) => tool.name)).toEqual(["search"]);
    expect(texts(db, conversationId)).toContain("bounded");
    expect(turnState(db, sent.turn)).toBe("done");
  });

  it("draws a reply that arrives during a read once", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const sink = recorder();
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        yield { type: "text", text: "Hel" };
        await hold.promise;
        if (request.signal?.aborted) throw new Cancelled();
        yield { type: "text", text: "lo" };
        yield done("end");
      },
    }));
    host.hub.add(sink);
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await seenPartial(db, sent.turn, "Hel");
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.map((message) => message.id)).toEqual(["msg-1"]);
    const partial = page.turns.find((turn) => turn.id === sent.turn)?.partial;
    expect(partial?.text).toBe("Hel");
    expect(partial?.message).toEqual(expect.stringMatching(/^./));
    const deltas = sink.frames.filter((frame) => frame.event === "message.delta");
    expect(deltas.map((frame) => frame.data.text)).toEqual(["Hel"]);
    expect(db.prepare("SELECT 1 FROM events WHERE type = 'message.delta'").get()).toBeUndefined();
    hold.release();
    await settle(db, sent.turn);
    const replyId = deltas[0]?.data.message;
    const applied = apply(page, sink.frames);
    expect(applied.filter((message) => message.kind === "assistant").map((message) => message.id)).toEqual([replyId]);
    const again = readConversationPage(db, { conversation: conversationId });
    expect(apply(again, sink.frames).filter((message) => message.id === replyId)).toHaveLength(1);
    expect(again.messages.find((message) => message.id === replyId)?.kind).toBe("assistant");
  });

  it("interrupts only the running turn, keeps the queue, and runs the new message next", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const order: string[] = [];
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        const row = db
          .prepare(
            `SELECT m.text AS text FROM turns t JOIN messages m ON m.turn_id = t.id AND m.kind = 'user'
             WHERE t.status = 'running' AND t.queued = 0`,
          )
          .get();
        const mine = row === undefined ? "" : text(row, "text");
        order.push(mine);
        if (mine === "one") {
          await hold.promise;
          if (request.signal?.aborted) throw new Cancelled();
        }
        yield* answer(`re ${mine}`);
      },
    }));
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => order.length >= 1, "the first stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, second.turn)).toBe("queued");
    const third = sendConversation(host, { conversation: conversationId, id: "msg-3", text: "three", interrupt: true });
    expect(turnState(db, first.turn)).toBe("interrupted");
    expect(turnState(db, second.turn)).toBe("queued");
    expect(turnState(db, third.turn)).not.toBe("queued");
    const again = sendConversation(host, { conversation: conversationId, id: "msg-3", text: "three", interrupt: true });
    expect(again).toEqual(third);
    await settle(db, third.turn);
    hold.release();
    await settle(db, second.turn);
    expect(turnState(db, first.turn)).toBe("interrupted");
    expect(turnState(db, third.turn)).toBe("done");
    expect(turnState(db, second.turn)).toBe("done");
    expect(order).toEqual(["one", "three", "two"]);
    const shown = texts(db, conversationId);
    expect(shown).not.toContain("Stopped.");
    expect(shown.filter((line) => line.startsWith("Interrupted"))).toEqual(["Interrupted by a new message."]);
    expect(shown.filter((line) => line.startsWith("re "))).toEqual(["re three", "re two"]);
  });

  it("treats interrupt with nothing running as a plain send", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const host = makeHost(db, providerOf({ wire: "messages", stream: () => answer("ok") }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi", interrupt: true });
    await settle(db, sent.turn);
    expect(texts(db, conversationId)).toEqual(["hi", "ok"]);
  });

  it("keeps a non-empty partial as the assistant row when a turn is stopped", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const sink = recorder();
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        yield { type: "text", text: "Half" };
        await hold.promise;
        if (request.signal?.aborted) throw new Cancelled();
        yield { type: "text", text: " more" };
        yield done("end");
      },
    }));
    host.hub.add(sink);
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await seenPartial(db, sent.turn, "Half");
    const delta = sink.frames.find((frame) => frame.event === "message.delta" && frame.data.turn === sent.turn);
    if (delta === undefined || delta.event !== "message.delta") throw new Error("no delta");
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    hold.release();
    await settle(db, sent.turn);
    expect(turnState(db, sent.turn)).toBe("stopped");
    const page = readConversationPage(db, { conversation: conversationId });
    const ofTurn = page.messages.filter((message) => message.turn === sent.turn);
    const assistants = ofTurn.filter((message) => message.kind === "assistant");
    expect(assistants).toEqual([
      expect.objectContaining({
        kind: "assistant",
        id: delta.data.message,
        text: "Half",
        post: "reply",
        attachments: [],
        model: null,
      }),
    ]);
    const assistantAt = ofTurn.findIndex((message) => message.kind === "assistant");
    expect(ofTurn[assistantAt + 1]).toMatchObject({ kind: "event", text: "Stopped.", type: "turn-stopped" });
    expect(page.turns.find((turn) => turn.id === sent.turn)?.partial).toBeNull();
    expect(partialOf(db, sent.turn)).toEqual({ message: null, text: null });
    expect(listStoredMessages(db, conversationId).filter((row) => row.message.kind === "assistant")).toHaveLength(1);
    expect(listStoredMessages(db, conversationId).find((row) => row.message.kind === "assistant")?.output).toBeNull();
  });

  it("saves the partial text at most every half second while the live turn and a stop see all of it", async () => {
    const db = open();
    const { conversationId } = seed(db);
    let clock = Date.parse(NOW);
    const hold = gate();
    const late = gate();
    const sink = recorder();
    const host = {
      ...makeHost(db, providerOf({
        wire: "messages",
        stream: async function* (request) {
          yield { type: "text", text: "Hal" };
          yield { type: "text", text: "f" };
          yield { type: "text", text: " more" };
          await hold.promise;
          clock += PARTIAL_SAVE_MS;
          yield { type: "text", text: " text" };
          await late.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield done("end");
        },
      })),
      now: () => new Date(clock),
    };
    host.hub.add(sink);
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    const deltas = () =>
      sink.frames.flatMap((frame) => (frame.event === "message.delta" && frame.data.turn === sent.turn ? [frame.data.text] : []));
    await until(() => deltas().length === 3, "the first deltas did not arrive");
    expect(partialOf(db, sent.turn).text).toBe("Hal");
    const live = readConversationPage(db, { conversation: conversationId }).turns.find((turn) => turn.id === sent.turn);
    expect(live?.partial?.text).toBe("Half more");
    hold.release();
    await seenPartial(db, sent.turn, "Half more text");
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    late.release();
    await settle(db, sent.turn);
    expect(deltas()).toEqual(["Hal", "f", " more", " text"]);
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.filter((message) => message.kind === "assistant").map((message) => message.text)).toEqual([
      "Half more text",
    ]);
  });

  it("mirrors a handoff reply onto its card at the partial pace while a read and a stop see all of it", async () => {
    registerHandoffs();
    const db = open();
    const { conversationId } = seed(db);
    createBot(db, { id: "bot-2", name: "Lead", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
    const source = listBots(db).conversations.find((conversation) => conversation.bot === "bot-2")?.id;
    if (source === undefined) throw new Error("no source conversation");
    let clock = Date.parse(NOW);
    const start = gate();
    const hold = gate();
    const late = gate();
    const sink = recorder();
    const host = {
      ...makeHost(db, providerOf({
        wire: "messages",
        stream: async function* (request) {
          await start.promise;
          yield { type: "text", text: "Hal" };
          yield { type: "text", text: "f" };
          yield { type: "text", text: " more" };
          await hold.promise;
          clock += PARTIAL_SAVE_MS;
          yield { type: "text", text: " text" };
          yield { type: "text", text: " end" };
          await late.promise;
          if (request.signal?.aborted) throw new Cancelled();
          yield done("end");
        },
      })),
      now: () => new Date(clock),
    };
    host.hub.add(sink);
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    insertMessage(db, {
      id: "inbound-1",
      conversationId,
      kind: "event",
      authorBotId: null,
      turnId: sent.turn,
      text: "Message from Lead",
      data: { type: "bot-message", handoff: { source } },
      createdAt: NOW,
      unread: false,
    });
    start.release();
    const cardDeltas = () =>
      sink.frames.flatMap((frame) =>
        frame.event === "message.delta" && frame.data.conversation === source ? [frame.data.text] : [],
      );
    const card = () => readConversationPage(db, { conversation: source }).messages.find((message) => message.kind === "card");
    const stored = () => {
      const row = db.prepare("SELECT text FROM messages WHERE id = ?").get(card()?.id ?? "");
      return row === undefined ? null : text(row, "text");
    };
    await until(() => cardDeltas().length === 2, "the first card deltas did not arrive");
    expect(stored()).toBe("Hal");
    expect(card()?.text).toBe("Half more");
    hold.release();
    await until(() => cardDeltas().length === 4, "the later card deltas did not arrive");
    expect(stored()).toBe("Half more text");
    expect(card()?.text).toBe("Half more text end");
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    late.release();
    await settle(db, sent.turn);
    expect(cardDeltas()).toEqual(["f", " more", " text", " end"]);
    expect(stored()).toBe("Half more text end");
    expect(card()?.text).toBe("Half more text end");
  });

  it("keeps the unsaved end of the partial when a turn is stopped between saves", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        yield { type: "text", text: "Half" };
        yield { type: "text", text: " more" };
        await hold.promise;
        if (request.signal?.aborted) throw new Cancelled();
        yield done("end");
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await seenPartial(db, sent.turn, "Half");
    await until(
      () => readConversationPage(db, { conversation: conversationId }).turns.some((turn) => turn.partial?.text === "Half more"),
      "the second delta did not arrive",
    );
    expect(partialOf(db, sent.turn).text).toBe("Half");
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    hold.release();
    await settle(db, sent.turn);
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.messages.filter((message) => message.kind === "assistant").map((message) => message.text)).toEqual([
      "Half more",
    ]);
  });

  it("keeps a non-empty partial as the assistant row when a turn is interrupted", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const sink = recorder();
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        yield { type: "text", text: "Half" };
        await hold.promise;
        if (request.signal?.aborted) throw new Cancelled();
        yield* answer(" late");
      },
    }));
    host.hub.add(sink);
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await seenPartial(db, sent.turn, "Half");
    const delta = sink.frames.find((frame) => frame.event === "message.delta" && frame.data.turn === sent.turn);
    if (delta === undefined || delta.event !== "message.delta") throw new Error("no delta");
    const next = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "next", interrupt: true });
    expect(turnState(db, sent.turn)).toBe("interrupted");
    hold.release();
    await settle(db, sent.turn);
    await settle(db, next.turn);
    const page = readConversationPage(db, { conversation: conversationId });
    const ofTurn = page.messages.filter((message) => message.turn === sent.turn);
    const assistants = ofTurn.filter((message) => message.kind === "assistant");
    expect(assistants).toEqual([
      expect.objectContaining({
        kind: "assistant",
        id: delta.data.message,
        text: "Half",
        post: "reply",
        attachments: [],
        model: null,
      }),
    ]);
    const assistantAt = ofTurn.findIndex((message) => message.kind === "assistant");
    expect(ofTurn[assistantAt + 1]).toMatchObject({
      kind: "event",
      text: "Interrupted by a new message.",
      type: "turn-interrupted",
    });
    expect(page.turns.find((turn) => turn.id === sent.turn)?.partial).toBeNull();
    expect(partialOf(db, sent.turn)).toEqual({ message: null, text: null });
  });

  it("writes only the Stopped event when a stopped turn has no partial", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    let calls = 0;
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* (request) {
        calls += 1;
        await hold.promise;
        if (request.signal?.aborted) throw new Cancelled();
        yield* answer("late");
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await until(() => calls >= 1, "the stream did not start");
    stopConversation(host, { conversation: conversationId, key: "stop-1" });
    hold.release();
    await settle(db, sent.turn);
    expect(turnState(db, sent.turn)).toBe("stopped");
    expect(texts(db, conversationId)).toEqual(["hi", "Stopped."]);
    expect(listStoredMessages(db, conversationId).some((row) => row.message.kind === "assistant")).toBe(false);
    const event = listStoredMessages(db, conversationId).find((row) => row.message.kind === "event")?.message;
    expect(event?.kind === "event" ? event.type : "").toBe("turn-stopped");
    expect(partialOf(db, sent.turn)).toEqual({ message: null, text: null });
  });

  it("stores replyTo on the user row, sends it in events and pages, and quotes it to the model", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const requests: ModelRequest[] = [];
    const sink = recorder();
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: (request) => {
        requests.push(request);
        return answer(requests.length === 1 ? "The plan is A.\nThen B." : "Sure");
      },
    }));
    host.hub.add(sink);
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "plan?" });
    await settle(db, first.turn);
    const reply = listStoredMessages(db, conversationId).find((row) => row.message.kind === "assistant")?.message;
    if (reply === undefined) throw new Error("no reply");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "why B?", replyTo: reply.id });
    await settle(db, second.turn);
    const page = readConversationPage(db, { conversation: conversationId });
    const linked = page.messages.find((message) => message.id === "msg-2");
    expect(linked).toMatchObject({ kind: "user", replyTo: reply.id });
    expect(page.messages.find((message) => message.id === "msg-1")).not.toHaveProperty("replyTo");
    const event = sink.frames.find((frame) => frame.event === "message" && frame.data.id === "msg-2");
    expect(event?.data).toMatchObject({ replyTo: reply.id });
    const last = requests.at(-1)?.messages.at(-1);
    expect(last).toEqual({ role: "user", text: "Replying to your message:\n> The plan is A.\n> Then B.\n\nwhy B?" });
    expect(() => sendConversation(host, { conversation: conversationId, id: "msg-3", text: "x", replyTo: "msg-none" })).toThrow(
      /no message msg-none/,
    );
  });

  it("keeps lastAt and preview current and sends a conversation event for each shown row", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const sink = recorder();
    const host = makeHost(db, providerOf({ wire: "messages", stream: () => answer("\nFirst line\nsecond line") }));
    host.hub.add(sink);
    expect(listBots(db).conversations[0]).toMatchObject({ lastAt: null, preview: null });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "x".repeat(300) });
    const afterSend = sink.frames.filter((frame) => frame.event === "conversation").at(-1);
    expect(afterSend?.data).toMatchObject({ lastAt: NOW, preview: `${"x".repeat(199)}…` });
    await settle(db, sent.turn);
    const afterReply = sink.frames.filter((frame) => frame.event === "conversation").at(-1);
    expect(afterReply?.data).toMatchObject({ preview: "First line", unread: 1 });
    expect(listBots(db).conversations[0]).toMatchObject({ preview: "First line" });
  });

  it("sends stored events to a connection before a delta that follows them", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const hold = gate();
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: async function* () {
        await hold.promise;
        yield { type: "text", text: "Hi" };
        yield done("end");
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await started(db, sent.turn);
    const sink = recorder();
    sink.sentSeq = 0;
    host.hub.add(sink);
    sink.frames.length = 0;
    sink.sentSeq = 0;
    hold.release();
    await settle(db, sent.turn);
    const first = sink.frames.findIndex((frame) => frame.event === "message.delta");
    expect(first).toBeGreaterThan(0);
    const before = sink.frames.slice(0, first);
    expect(before.some((frame) => frame.event === "message" && frame.data.id === "msg-1")).toBe(true);
    let last = 0;
    for (const frame of sink.frames) {
      expect(frame.seq).toBeGreaterThanOrEqual(last);
      last = frame.seq;
    }
  });

  it("loads the account with providerAccountFor and then streams", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const urls: string[] = [];
    const fetchImpl: FetchLike = (input) => {
      urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return Promise.resolve(new Response(HELLO_SSE, { status: 200 }));
    };
    const host = makeHost(db, null, fetchImpl);
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    expect(urls).toEqual([]);
    await settle(db, sent.turn);
    expect(urls.some((url) => url.includes("/messages"))).toBe(true);
    expect(texts(db, conversationId)).toEqual(["hi", "Hello"]);
    const raw = JSON.stringify(db.prepare("SELECT text, data FROM messages").all());
    expect(raw).not.toContain("test-key");
  });

  it("ends the next request with the tool result when the step posted with maru send", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const bodies: WireBody[] = [];
    const host = makeHost(db, null, (_input, init) => {
      bodies.push(wireBody(init));
      return Promise.resolve(new Response(bodies.length === 1 ? SHELL_SSE : HELLO_SSE, { status: 200 }));
    });
    setToolRunner(async (call) => {
      await postConversation(
        { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() },
        { kind: "bot", botId: call.botId, conversationId: call.conversationId, turnId: call.turnId, orchestrator: false },
        { id: "progress-1", text: "Making the PDF now.", key: "progress-key", post: "progress", conversation: call.conversationId },
      );
      return { status: "done", summary: "listed", text: "total 23000" };
    });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "make the PDF" });
    await settle(db, sent.turn);
    expect(listStoredMessages(db, conversationId).map((row) => row.message.id)).toContain("progress-1");
    const messages = bodies[1]?.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(messages.at(-1)).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_01synthetic000000000001", content: "total 23000" }],
    });
  });

  it("keeps one batch whole when a stored post sits between its steps", async () => {
    const db = open();
    const { conversationId } = seed(db);
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES ('turn-1', ?, 'user', 'done', ?, '[]', 0)`,
    ).run(conversationId, NOW);
    const row = (id: string, kind: "user" | "step" | "progress" | "assistant", body: string, data: unknown): void => {
      insertMessage(db, { id, conversationId, kind, authorBotId: kind === "user" ? null : "bot-1", turnId: "turn-1", text: body, data, createdAt: NOW, unread: false });
    };
    const step = (callId: string, result: string): object => ({
      tool: "shell",
      status: "done",
      summary: result,
      narration: null,
      callId,
      arguments: "{\"command\":\"ls\"}",
      batch: "batch-1",
      result,
    });
    row("ask-1", "user", "find both", { attachments: [] });
    row("step-a", "step", "", step("call-a", "a.txt"));
    row("post-1", "progress", "Found the first one.", {});
    row("step-b", "step", "", step("call-b", "b.txt"));
    row("reply-1", "assistant", "Both found.", { post: "reply", attachments: [], model: null });
    const bodies: WireBody[] = [];
    const host = makeHost(db, null, (_input, init) => {
      bodies.push(wireBody(init));
      return Promise.resolve(new Response(HELLO_SSE, { status: 200 }));
    });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "thanks" });
    await settle(db, sent.turn);
    const messages = bodies[0]?.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(messages[1]?.content).toEqual([
      { type: "tool_use", id: "call-a", name: "shell", input: { command: "ls" } },
      { type: "tool_use", id: "call-b", name: "shell", input: { command: "ls" } },
    ]);
  });

  it("marks a turn that was running at startup interrupted, with Retry", async () => {
    const db = open();
    const { conversationId } = seed(db);
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES ('turn-open', ?, 'user', 'running', ?, '[]', 0)`,
    ).run(conversationId, NOW);
    expect(interruptRunningTurns(db, NOW)).toBe(1);
    expect(interruptRunningTurns(db, NOW)).toBe(0);
    const page = readConversationPage(db, { conversation: conversationId });
    expect(page.turns.map((turn) => turn.state)).toEqual(["interrupted"]);
    const event = page.messages.find((message) => message.kind === "event");
    expect(event?.kind === "event" ? event.text : "").toBe("Interrupted. Retry to run this turn again.");

    const { home, dataDir } = tempHome();
    const first = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(first);
    await first.close();
    running.splice(running.indexOf(first), 1);
    const stored = openDatabase(join(dataDir, DATABASE_FILENAME));
    dbs.push(stored);
    migrate(stored);
    createBot(stored, { id: "bot-restart", name: "Bot" }, NOW);
    const conversation = listBots(stored).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    stored.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES ('turn-killed', ?, 'user', 'running', ?, '[]', 0)`,
    ).run(conversation.id, NOW);
    stored.close();
    dbs.splice(dbs.indexOf(stored), 1);
    const again = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(again);
    const read = await callMethod(again.socketPath, "conversation.read", { conversation: conversation.id });
    expect(read.turns.find((turn) => turn.id === "turn-killed")?.state).toBe("interrupted");
    expect(read.messages.some((message) => message.kind === "event" && message.text.includes("Retry"))).toBe(true);
  });
});

describe("resume after a restart", () => {
  it("starts one resume turn that carries the cut-off turn's steps", async () => {
    const db = open();
    const { conversationId } = seed(db);
    cutOffTurn(db, conversationId, "turn-cut", "user", NOW);
    expect(interruptRunningTurns(db, NOW)).toBe(1);
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({ wire: "messages", stream: (request) => {
      requests.push(request);
      return answer("picked up");
    } }));
    const resumed = resumeAfterRestart(host, true);
    expect(resumed).toHaveLength(1);
    const turnId = resumed[0] ?? "";
    await settle(db, turnId);
    expect(text(db.prepare("SELECT trigger FROM turns WHERE id = ?").get(turnId) ?? {}, "trigger")).toBe("resume");
    const prompt = requests[0]?.messages.at(-1);
    expect(prompt?.role).toBe("user");
    const body = prompt?.role === "user" ? prompt.text : "";
    expect(body).toContain(`A server restart at ${NOW}`);
    expect(body).toContain("- git_push (pushed the branch): done. pushed to origin");
    expect(body).toContain("Do not repeat actions that already took effect");
    expect(texts(db, conversationId)).toEqual([
      "ship it",
      "Interrupted. Retry to run this turn again.",
      "Resumed after a server restart.",
      body,
      "picked up",
    ]);
    expect(resumeAfterRestart(host, true)).toEqual([]);
  });

  it("does not resume a stopped turn, a Send now interrupt, or a routine", () => {
    const db = open();
    const { conversationId } = seed(db);
    const host = makeHost(db, null);
    cutOffTurn(db, conversationId, "turn-stopped", "user", NOW);
    db.prepare("UPDATE turns SET status = 'stopped', ended_at = ? WHERE id = 'turn-stopped'").run(NOW);
    expect(resumeAfterRestart(host, true)).toEqual([]);
    cutOffTurn(db, conversationId, "turn-sent-now", "user", NOW);
    db.prepare(
      "UPDATE turns SET status = 'interrupted', interrupt_reason = 'message', ended_at = ? WHERE id = 'turn-sent-now'",
    ).run(NOW);
    expect(resumeAfterRestart(host, true)).toEqual([]);
    const routineDb = open();
    const routine = seed(routineDb);
    cutOffTurn(routineDb, routine.conversationId, "turn-routine", "routine", NOW);
    expect(interruptRunningTurns(routineDb, NOW)).toBe(1);
    expect(resumeAfterRestart(makeHost(routineDb, null), true)).toEqual([]);
  });

  it("does not resume a resume turn that a second restart cut off, and Retry runs it with the whole chat", async () => {
    const db = open();
    const { conversationId } = seed(db);
    cutOffTurn(db, conversationId, "turn-cut", "user", NOW);
    interruptRunningTurns(db, NOW);
    const requests: ModelRequest[] = [];
    const host = makeHost(db, providerOf({ wire: "messages", stream: (request) => {
      requests.push(request);
      return answer("retried");
    } }));
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued, prompt)
       VALUES ('turn-again', ?, 'resume', 'running', ?, '[]', 0, 'A server restart cut off your previous turn.')`,
    ).run(conversationId, NOW);
    interruptRunningTurns(db, NOW);
    expect(resumeAfterRestart(host, true)).toEqual([]);
    const again = retryConversation(host, { conversation: conversationId, turn: "turn-again", key: "retry-again" });
    await settle(db, again.turn);
    expect(requests[0]?.messages[0]).toEqual({ role: "user", text: "ship it" });
    expect(JSON.stringify(requests[0]?.messages)).not.toContain("A server restart");
  });

  it("does not resume after a long outage or when the setting is off", () => {
    const db = open();
    const { conversationId } = seed(db);
    cutOffTurn(db, conversationId, "turn-old", "user", "2026-01-02T02:00:00.000Z");
    interruptRunningTurns(db, NOW);
    expect(resumeAfterRestart(makeHost(db, null), true)).toEqual([]);
    const other = open();
    const seeded = seed(other);
    cutOffTurn(other, seeded.conversationId, "turn-off", "user", NOW);
    interruptRunningTurns(other, NOW);
    expect(resumeAfterRestart(makeHost(other, null), false)).toEqual([]);
  });

  it("keeps a queued message across the restart and runs it before the resume", async () => {
    const db = open();
    const { conversationId } = seed(db);
    cutOffTurn(db, conversationId, "turn-cut", "user", NOW);
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES ('turn-queued', ?, 'user', 'running', ?, '[]', 1)`,
    ).run(conversationId, NOW);
    insertMessage(db, {
      id: "msg-queued",
      conversationId,
      kind: "user",
      authorBotId: null,
      turnId: "turn-queued",
      text: "also check CI",
      data: { attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    expect(interruptRunningTurns(db, NOW)).toBe(1);
    const asked: string[] = [];
    const host = makeHost(db, providerOf({ wire: "messages", stream: (request) => {
      const last = request.messages.at(-1);
      asked.push(last?.role === "user" ? last.text : "");
      return answer(`reply ${String(asked.length)}`);
    } }));
    const resumed = resumeAfterRestart(host, true);
    expect(resumed).toHaveLength(1);
    await settle(db, "turn-queued");
    await settle(db, resumed[0] ?? "");
    expect(asked).toHaveLength(2);
    expect(asked[0]).toBe("also check CI");
    expect(asked[1]).toContain("A server restart at");
  });
});

function cutOffTurn(db: DatabaseSync, conversationId: string, turnId: string, trigger: string, startedAt: string): void {
  db.prepare(
    `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
     VALUES (?, ?, ?, 'running', ?, '[]', 0)`,
  ).run(turnId, conversationId, trigger, startedAt);
  if (trigger !== "user") return;
  insertMessage(db, {
    id: `${turnId}-ask`,
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId,
    text: "ship it",
    data: { attachments: [] },
    createdAt: startedAt,
    unread: false,
  });
  insertMessage(db, {
    id: `${turnId}-step`,
    conversationId,
    kind: "step",
    authorBotId: "bot-1",
    turnId,
    text: "",
    data: {
      tool: "git_push",
      status: "done",
      summary: "pushed the branch",
      narration: null,
      callId: "call-1",
      arguments: "{}",
      batch: "batch-1",
      result: "pushed\nto origin",
    },
    createdAt: startedAt,
    unread: false,
  });
}

describe("provider usage of a turn", () => {
  it("records usage that a provider reports after the bot ends the turn", async () => {
    const db = open();
    const { conversationId } = seed(db);
    let host: LoopHost | null = null;
    let drained: () => void = () => undefined;
    const drainDone = new Promise<void>((resolve) => {
      drained = resolve;
    });
    const provider = providerOf({
      wire: "agent",
      stream: async function* () {
        await Promise.resolve();
        yield { type: "text", text: "Asking" };
        if (host === null) throw new Error("no host");
        const row = host.db.prepare("SELECT id FROM turns WHERE conversation_id = ? AND status = 'running'").get(conversationId);
        if (row === undefined) throw new Error("no running turn");
        endTurnWithChoice(host, text(row, "id"), "ask-usage");
        yield { type: "usage", input: 120, output: 15, cacheRead: 80, cacheWrite: 0 };
        yield done("end");
        drained();
      },
    });
    host = makeHost(db, provider);
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "ask me" });
    await drainDone;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(turnState(db, sent.turn)).toBe("done");
    expect(db.prepare("SELECT input, output, cache_read, cache_write FROM model_usage WHERE turn_id = ?").all(sent.turn)).toEqual([
      { input: 120, output: 15, cache_read: 80, cache_write: 0 },
    ]);
  });

  it("bounds the drain to one limit when events keep arriving after the bot ends the turn", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const db = open();
    const { conversationId } = seed(db);
    let host: LoopHost | null = null;
    let returned = false;
    let calls = 0;
    let started: () => void = () => undefined;
    const streamStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let delivered = 0;
    let toolCalls = 0;
    const previousRunner = setToolRunner(() => {
      toolCalls += 1;
      return Promise.resolve({ status: "done", summary: "ran", text: "ran" });
    });
    try {
      const provider = providerOf({
        wire: "agent",
        stream: () => {
          let index = 0;
          calls += 1;
          started();
          return {
            [Symbol.asyncIterator]() {
              return {
                next: () =>
                  new Promise<IteratorResult<ModelEvent>>((resolve) => {
                    setTimeout(() => {
                      index += 1;
                      delivered += 1;
                      if (index === 1) {
                        resolve({ done: false, value: { type: "text", text: "Asking" } });
                        return;
                      }
                      if (index === 2) {
                        if (host === null) throw new Error("no host");
                        const row = host.db.prepare("SELECT id FROM turns WHERE conversation_id = ? AND status = 'running'").get(conversationId);
                        if (row === undefined) throw new Error("no running turn");
                        endTurnWithChoice(host, text(row, "id"), "ask-drain");
                        resolve({ done: false, value: { type: "usage", input: 120, output: 15, cacheRead: 80, cacheWrite: 0 } });
                        return;
                      }
                      if (index === 3) {
                        resolve({ done: false, value: { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } } });
                        return;
                      }
                      resolve({ done: false, value: { type: "text", text: "late" } });
                    }, 100);
                  }),
                return: () => {
                  returned = true;
                  return new Promise<IteratorResult<ModelEvent>>(() => undefined);
                },
              };
            },
          };
        },
      });
      host = makeHost(db, provider);
      const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "ask me" });
      await streamStarted;
      await vi.advanceTimersByTimeAsync(6_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(turnState(db, sent.turn)).toBe("done");
      expect(returned).toBe(true);
      expect(calls).toBe(1);
      expect(toolCalls).toBe(0);
      expect(delivered).toBeLessThan(60);
      expect(db.prepare("SELECT input, output, cache_read, cache_write FROM model_usage WHERE turn_id = ?").all(sent.turn)).toEqual([
        { input: 120, output: 15, cache_read: 80, cache_write: 0 },
      ]);
      const pinned = delivered;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(delivered).toBe(pinned);
    } finally {
      setToolRunner(previousRunner);
      vi.useRealTimers();
    }
  });

  it("does not retry a plan quota failure that arrives in a failed response event", async () => {
    const db = open();
    const { conversationId } = seed(db);
    db.prepare("UPDATE accounts SET provider = 'openai' WHERE id = 'acct-1'").run();
    let calls = 0;
    const failed = [
      "event: response.failed",
      'data: {"type":"response.failed","response":{"status":"failed","error":{"code":"subscription_sharing_usage_limit_exceeded","type":"usage_limit_reached","message":"usage limit"}}}',
      "",
      "",
    ].join("\n");
    const host = makeHost(db, null, () => {
      calls += 1;
      return Promise.resolve(new Response(failed, { status: 200, headers: { "content-type": "text/event-stream" } }));
    });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(calls).toBe(1);
    expect(turnState(db, sent.turn)).toBe("error");
  });

  it("stores each usage report of a turn and conversation.read sums them", async () => {
    const db = open();
    const { conversationId } = seed(db);
    setToolRunner(() => Promise.resolve({ status: "done", summary: "found it", text: "found a row" }));
    let calls = 0;
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: () => {
        calls += 1;
        if (calls === 1) {
          return events([
            { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } },
            { type: "usage", input: 9320, output: 12, cacheRead: 9000, cacheWrite: 300 },
            done("tool_use"),
          ]);
        }
        return events([
          { type: "activity" },
          { type: "text", text: "The answer" },
          { type: "usage", input: 9400, output: 20, cacheRead: 9300, cacheWrite: 0 },
          done("end"),
        ]);
      },
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "find it" });
    await settle(db, sent.turn);
    expect(turnState(db, sent.turn)).toBe("done");
    const rows = db
      .prepare(
        "SELECT kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, created_at FROM model_usage ORDER BY id",
      )
      .all();
    const call = { kind: "chat", turn_id: sent.turn, bot_id: "bot-1", conversation_id: conversationId, account_id: "acct-1", model: "model-a", wire: "messages", cost_usd: null, created_at: NOW };
    expect(rows).toEqual([
      { ...call, input: 9320, cache_read: 9000, cache_write: 300, output: 12 },
      { ...call, input: 9400, cache_read: 9300, cache_write: 0, output: 20 },
    ]);
    const turn = readConversationPage(db, { conversation: conversationId }).turns.find((item) => item.id === sent.turn);
    expect(turn?.usage).toEqual({ input: 18720, cacheRead: 18300, cacheWrite: 300, output: 32, reports: 2 });
  });

  it("keeps the cache sums null only when no report carried them", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const reports: ModelEvent[][] = [
      [{ type: "usage", input: 50, output: 5, cacheRead: null, cacheWrite: null }],
      [
        { type: "usage", input: 50, output: 5, cacheRead: null, cacheWrite: null },
        { type: "usage", input: 70, output: 6, cacheRead: 40, cacheWrite: null },
      ],
      [],
    ];
    let turnIndex = 0;
    let reportIndex = 0;
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: () => {
        const usage = reports[turnIndex]?.[reportIndex];
        reportIndex += 1;
        const more = reportIndex < (reports[turnIndex]?.length ?? 0);
        const step: ModelEvent[] = more
          ? [{ type: "tool_call", call: { id: `call-${String(reportIndex)}`, name: "search", arguments: "{}" } }, done("tool_use")]
          : [{ type: "text", text: "ok" }, done("end")];
        return events(usage === undefined ? step : [usage, ...step]);
      },
    }));
    setToolRunner(() => Promise.resolve({ status: "done", summary: "found", text: "found" }));
    const turns: string[] = [];
    for (const [index] of reports.entries()) {
      turnIndex = index;
      reportIndex = 0;
      const sent = sendConversation(host, { conversation: conversationId, id: `msg-${String(index)}`, text: "go" });
      await settle(db, sent.turn);
      turns.push(sent.turn);
    }
    const page = readConversationPage(db, { conversation: conversationId });
    expect(turns.map((id) => page.turns.find((item) => item.id === id)?.usage)).toEqual([
      { input: 50, cacheRead: null, cacheWrite: null, output: 5, reports: 1 },
      { input: 120, cacheRead: 40, cacheWrite: null, output: 11, reports: 2 },
      null,
    ]);
  });

  it("stores the counts the Anthropic wire reports, cached tokens included in the input", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const cachedHello = HELLO_SSE.replace(
      '"usage":{"input_tokens":1,"output_tokens":1}',
      '"usage":{"input_tokens":7,"cache_read_input_tokens":4000,"cache_creation_input_tokens":200,"output_tokens":1}',
    );
    const host = makeHost(db, null, () => Promise.resolve(new Response(cachedHello, { status: 200 })));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    const turn = readConversationPage(db, { conversation: conversationId }).turns.find((item) => item.id === sent.turn);
    expect(turn?.usage).toEqual({ input: 4207, cacheRead: 4000, cacheWrite: 200, output: 1, reports: 1 });
  });

  it("keeps the usage of a deleted bot and drops only the link to its turn", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const host = makeHost(db, providerOf({
      wire: "messages",
      stream: () => events([{ type: "text", text: "ok" }, { type: "usage", input: 10, output: 1, cacheRead: 0, cacheWrite: 0 }, done("end")]),
    }));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
    await settle(db, sent.turn);
    expect(db.prepare("SELECT turn_id, bot_id FROM model_usage").all()).toEqual([{ turn_id: sent.turn, bot_id: "bot-1" }]);
    deleteBot(db, "bot-1", NOW);
    expect(db.prepare("SELECT turn_id, bot_id, conversation_id, input FROM model_usage").all()).toEqual([
      { turn_id: null, bot_id: "bot-1", conversation_id: conversationId, input: 10 },
    ]);
  });
});

describe("the final reply after maru send (issue #1623)", () => {
  const REPLY = "Made the worksheet: 12 pages, answers at the end.";

  for (const wire of ["messages", "responses"] as const) {
    for (const post of ["file", "progress"] as const) {
      it(`stores and shows the final reply after maru send --${post} on the ${wire} wire`, async () => {
        const world = sendThenReply(wire, post);
        const sent = sendConversation(world.host, { conversation: world.conversationId, id: "msg-1", text: "make the worksheet" });
        await settle(world.db, sent.turn);
        const reply = replyRows(world.db, world.conversationId);
        expect(reply.map((message) => message.text)).toEqual([REPLY]);
        const deltas = world.sink.frames.filter((frame) => frame.event === "message.delta");
        expect([...new Set(deltas.map((frame) => frame.data.message))]).toEqual([reply[0]?.id]);
      });
    }

    it(`keeps the final reply out and never streams it after maru send <text> on the ${wire} wire`, async () => {
      const world = sendThenReply(wire, "message");
      const sent = sendConversation(world.host, { conversation: world.conversationId, id: "msg-1", text: "make the worksheet" });
      await settle(world.db, sent.turn);
      expect(replyRows(world.db, world.conversationId)).toEqual([]);
      expect(world.sink.frames.filter((frame) => frame.event === "message.delta")).toEqual([]);
      expect(answerOf(world.db, sent.turn)).toBe(REPLY);
    });

    it(`keeps an empty final reply as the empty row the app draws as No reply on the ${wire} wire`, async () => {
      const db = open();
      const { conversationId } = seed(db);
      const host = makeHost(db, providerOf({ wire, stream: () => events([done("end")]) }));
      const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "hi" });
      await settle(db, sent.turn);
      expect(turnState(db, sent.turn)).toBe("done");
      expect(replyRows(db, conversationId).map((message) => message.text)).toEqual([""]);
    });
  }

  for (const post of ["file", "progress", "message"] as const) {
    it(`streams the agent's final reply only when maru send ${post === "message" ? "<text>" : `--${post}`} leaves it shown`, async () => {
      const db = open();
      const { conversationId } = seed(db);
      const sink = recorder();
      const partials: string[] = [];
      let host: LoopHost | null = null;
      const agent: Provider = {
        wire: "agent",
        models: () => Promise.resolve({ models: [], builtIn: false }),
        classify: (error) => failure("network", error instanceof Error ? error.message : "failed"),
        stream: async function* () {
          yield { type: "text", text: "Sending it now." };
          yield { type: "text_taken" };
          if (host === null) throw new Error("no host");
          await postFrom(host, conversationId, post);
          yield { type: "text", text: "Made the worksheet: " };
          partials.push(...partialOf(db, conversationId));
          yield { type: "text", text: "12 pages, answers at the end." };
          yield done("end");
        },
      };
      host = makeHost(db, agent);
      host.hub.add(sink);
      const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "make the worksheet" });
      await settle(db, sent.turn);
      const reply = replyRows(db, conversationId);
      const after = sink.frames
        .filter((frame) => frame.event === "message.delta")
        .map((frame) => frame.data.text)
        .filter((piece) => piece !== "Sending it now.");
      if (post === "message") {
        expect(reply).toEqual([]);
        expect(after).toEqual([]);
        expect(partials).toEqual([]);
        expect(answerOf(db, sent.turn)).toBe(REPLY);
      } else {
        expect(reply.map((message) => message.text)).toEqual([REPLY]);
        expect(after.join("")).toBe(REPLY);
        expect(partials).toEqual(["Made the worksheet: "]);
      }
    });
  }

  function sendThenReply(wire: "messages" | "responses", post: "file" | "progress" | "message") {
    const db = open();
    const { conversationId } = seed(db);
    const sink = recorder();
    let calls = 0;
    const host = makeHost(db, providerOf({
      wire,
      stream: () => {
        calls += 1;
        if (calls === 1) {
          return events([
            { type: "tool_call", call: { id: "call-1", name: "shell", arguments: "{\"command\":\"maru send\"}" } },
            done("tool_use"),
          ]);
        }
        return events([
          { type: "text", text: "Made the worksheet: " },
          { type: "text", text: "12 pages, answers at the end." },
          done("end"),
        ]);
      },
    }));
    host.hub.add(sink);
    setToolRunner(async (call) => {
      await postFrom(host, call.conversationId, post);
      return { status: "done", summary: "sent", text: "sent" };
    });
    return { db, host, sink, conversationId };
  }

  async function postFrom(host: LoopHost, conversationId: string, post: "file" | "progress" | "message"): Promise<void> {
    const turn = host.db.prepare("SELECT id FROM turns WHERE conversation_id = ? AND status = 'running'").get(conversationId);
    if (turn === undefined) throw new Error("no running turn");
    const turnId = text(turn, "id");
    if (post === "file") {
      insertMessage(host.db, {
        id: "file-1",
        conversationId,
        kind: "file",
        authorBotId: "bot-1",
        turnId,
        text: "",
        data: { name: "worksheet.pdf", size: 10, attachments: [{ media: "media-1", name: "worksheet.pdf", type: "application/pdf", size: 10 }] },
        createdAt: NOW,
        unread: true,
      });
      return;
    }
    await postConversation(
      { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() },
      { kind: "bot", botId: "bot-1", conversationId, turnId, orchestrator: false },
      { id: `${post}-1`, text: "Making the worksheet now.", key: `${post}-key`, post, conversation: conversationId },
    );
  }

  function replyRows(db: DatabaseSync, conversationId: string): Extract<Message, { kind: "assistant" }>[] {
    return listStoredMessages(db, conversationId).flatMap((row) =>
      row.message.kind === "assistant" && row.message.post === "reply" ? [row.message] : [],
    );
  }

  function partialOf(db: DatabaseSync, conversationId: string): string[] {
    const row = db.prepare("SELECT partial_text FROM turns WHERE conversation_id = ? AND status = 'running'").get(conversationId);
    const partial = row === undefined ? null : textOrNull(row, "partial_text");
    return partial === null ? [] : [partial];
  }

  function answerOf(db: DatabaseSync, turnId: string): string | null {
    const row = db.prepare("SELECT answer FROM turns WHERE id = ?").get(turnId);
    return row === undefined ? null : textOrNull(row, "answer");
  }
});

const HELLO_SSE = [
  'event: message_start',
  'data: {"type":"message_start","message":{"usage":{"input_tokens":1,"output_tokens":1}}}',
  "",
  "event: content_block_delta",
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}',
  "",
  "event: message_delta",
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}',
  "",
  "event: message_stop",
  'data: {"type":"message_stop"}',
  "",
  "",
].join("\n");

const SHELL_SSE = [
  "event: message_start",
  'data: {"type":"message_start","message":{"usage":{"input_tokens":1,"output_tokens":1}}}',
  "",
  "event: content_block_start",
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_01synthetic000000000001","name":"shell","input":{}}}',
  "",
  "event: content_block_delta",
  `data: ${JSON.stringify({
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: JSON.stringify({ command: "maru send --progress 'Making the PDF now.' && ls -l" }) },
  })}`,
  "",
  "event: content_block_stop",
  'data: {"type":"content_block_stop","index":0}',
  "",
  "event: message_delta",
  'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":1}}',
  "",
  "event: message_stop",
  'data: {"type":"message_stop"}',
  "",
  "",
].join("\n");

interface WireBody {
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

function wireBody(init: RequestInit | undefined): WireBody {
  if (typeof init?.body !== "string") throw new Error("the request body is not text");
  return JSON.parse(init.body) as WireBody;
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function seed(db: DatabaseSync, model = "model-a"): { conversationId: string } {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model }] }, NOW);
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return { conversationId: conversation.id };
}

function makeHost(db: DatabaseSync, fake: Provider | null, fetchImpl?: FetchLike): LoopHost {
  const hub = new Hub(db);
  return {
    db,
    hub,
    secrets: memorySecrets({ "acct-1": "test-key" }),
    fetch: fetchImpl ?? (() => Promise.reject(new Error("fetch was not used"))),
    now: () => new Date(NOW),
    wait: () => Promise.resolve(),
    ...(fake === null
      ? fetchImpl === undefined
        ? {}
        : { loadProvider: (database, store, id) => providerAccountFor(database, store, id, { fetch: fetchImpl }) }
      : {
          loadProvider: () =>
            Promise.resolve({
              provider: fake,
              account: accountFor(fake.wire),
            }),
        }),
    tools: [{ name: "search", description: "Look things up", parameters: { type: "object" } }],
  };
}

function accountFor(wire: Provider["wire"]): ProviderAccount {
  if (wire === "agent") return { id: "acct-1", provider: "claude", wire };
  return {
    id: "acct-1",
    provider: wire === "messages" ? "anthropic" : "openai",
    wire,
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
  };
}

function memorySecrets(values: Readonly<Record<string, string>>): SecretStore {
  const map = new Map(Object.entries(values));
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: (id, value) => {
      map.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(map.get(id) ?? null),
    delete: (id) => {
      map.delete(id);
      return Promise.resolve();
    },
    ids: () => Promise.resolve([...map.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

interface Scripted {
  readonly wire: Provider["wire"];
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
  classify?(error: unknown): FailureClass;
}

function providerOf(script: Scripted): Provider {
  return {
    wire: script.wire,
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => script.stream(request),
    classify: (error) => {
      if (isPlainObject(error) && (error.stop === "end" || error.stop === "tool_use" || error.stop === "max_tokens")) {
        throw new Error(`classify does not apply to a ${error.stop} stop`);
      }
      return script.classify?.(error) ?? failure("network", error instanceof Error ? error.message : "failed");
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

function done(stop: Stop, output: readonly unknown[] = []): ModelEvent {
  return {
    type: "done",
    stop,
    rawStop: stop,
    refusal: "",
    output,
    error: stop === "error" ? { type: "server_error", message: "boom" } : undefined,
  };
}

function failure(kind: FailureClass["failure"], message: string): FailureClass {
  const action = kind === "context_too_long" ? "compact" : "stop";
  return { failure: kind, action, retryAfterSeconds: null, message };
}

function gate(): { readonly promise: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = { promise, release };
  gates.push(held);
  return held;
}

async function settle(db: DatabaseSync, turnId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (turnState(db, turnId) !== "running" && turnState(db, turnId) !== "queued") return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`turn ${turnId} did not finish`);
}

async function until(ready: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (ready()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(label);
}

async function started(db: DatabaseSync, turnId: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT partial_message_id, status FROM turns WHERE id = ?").get(turnId);
    if (row !== undefined && text(row, "status") === "running") {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`turn ${turnId} did not start`);
}

async function seenPartial(db: DatabaseSync, turnId: string, value: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (partialOf(db, turnId).text === value) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`turn ${turnId} did not stream ${value}`);
}

function turnState(db: DatabaseSync, turnId: string): string {
  const row = db.prepare("SELECT status, queued FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) throw new Error(`missing turn ${turnId}`);
  if (text(row, "status") === "running" && int(row, "queued") === 1) return "queued";
  return text(row, "status");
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

function apply(page: { eventSeq: number; messages: Message[] }, frames: readonly EventFrame[]): Message[] {
  const byId = new Map(page.messages.map((message) => [message.id, message]));
  for (const frame of frames) {
    if (frame.seq <= page.eventSeq || frame.event !== "message") continue;
    byId.set(frame.data.id, frame.data);
  }
  return [...byId.values()];
}

describe("memory prefetch and live delta note", () => {
  async function memoryHost(): Promise<{
    readonly db: DatabaseSync;
    readonly host: LoopHost;
    readonly requests: ModelRequest[];
    readonly conversationId: string;
    readonly dataDir: string;
  }> {
    const db = open();
    const { conversationId } = seed(db);
    const dataDir = dirname(tempDatabaseFile());
    await provisionBotFolder(dataDir, "bot-1", "Bot");
    const requests: ModelRequest[] = [];
    const host: LoopHost = {
      ...makeHost(db, providerOf({
        wire: "messages",
        stream: (request) => {
          requests.push(request);
          return answer("ok");
        },
      })),
      dataDir,
    };
    return { db, host, requests, conversationId, dataDir };
  }

  function lastUserText(request: ModelRequest | undefined): string {
    if (request === undefined) return "";
    const last = request.messages.at(-1);
    return last !== undefined && "text" in last ? last.text : "";
  }

  function seedStagingNote(db: DatabaseSync, scope: { readonly kind: "bot" | "team" | "global"; readonly ref: string }): string {
    return insertMemoryRecord(db, {
      scopeKind: scope.kind,
      scopeRef: scope.ref,
      botId: "bot-1",
      kind: "fact",
      summary: "Staging host is heron-box.",
      tags: ["staging", "host"],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    }).id;
  }

  it("prefetches structured memory on a user turn and writes a receipt", async () => {
    const { db, host, requests, conversationId } = await memoryHost();
    const id = seedStagingNote(db, { kind: "bot", ref: "bot-1" });
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-prefetch", text: "Where is the staging host?" });
    await settle(db, sent.turn);
    expect(requests).toHaveLength(1);
    const text = lastUserText(requests[0]);
    expect(text).toContain(RECALL_NOTE_HEADER);
    expect(text).toContain(`[${id}]`);
    expect(text).toContain("Staging host is heron-box.");
    const receipt = db.prepare("SELECT trigger, selected_ids_json, rendered_ids_json FROM memory_prefetch_receipts WHERE turn_id = ?").get(sent.turn);
    expect(receipt).toMatchObject({ trigger: "user" });
    expect(JSON.parse(textOf(receipt, "rendered_ids_json"))).toEqual([id]);
  });

  it("prefetches on a bot turn and replays the note from its prompt row", async () => {
    const { db, host, requests, conversationId } = await memoryHost();
    const id = seedStagingNote(db, { kind: "bot", ref: "bot-1" });
    const started = startTurn(host, {
      conversationId,
      trigger: "bot",
      prompt: "Message from Lead\nWhere is the staging host?",
    });
    await settle(db, started.turn);
    expect(requests).toHaveLength(1);
    const text = lastUserText(requests[0]);
    expect(text).toContain("Message from Lead");
    expect(text).toContain(RECALL_NOTE_HEADER);
    expect(text).toContain(`[${id}]`);
    const receipt = db.prepare("SELECT trigger FROM memory_prefetch_receipts WHERE turn_id = ?").get(started.turn);
    expect(receipt).toMatchObject({ trigger: "bot" });
    const promptRow = db.prepare("SELECT id, data FROM messages WHERE turn_id = ? AND json_extract(data, '$.turnPrompt') = 1").get(started.turn);
    expect(textOf(promptRow, "data")).toContain(RECALL_NOTE_HEADER);
  });

  it("prefetches on team answer and team work turns with the team scope", async () => {
    for (const mode of ["answer", "work"] as const) {
      const { db, host, requests, conversationId } = await memoryHost();
      createBot(db, { id: "bot-2", name: "Other" }, NOW);
      createTeam(db, { id: "team-1", title: "Alpha", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, NOW);
      const seat = seatOf(db, "team-1", "bot-1", NOW);
      insertMemoryRecord(db, {
        scopeKind: "team",
        scopeRef: "team-1",
        kind: "procedure",
        summary: "Keep standup notes to one line.",
        tags: ["standup", "notes"],
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
      });
      let turnId: string;
      if (mode === "answer") {
        const launches = deliverTeamAnswer(host, {
          conversationId: seat,
          team: { conversation: "team-1", post: "post-answer" },
          text: "Keep standup notes short.",
        });
        if (launches[0] === undefined) throw new Error("no answer turn");
        turnId = launches[0];
        for (const id of launches) launchHeld(host, id);
      } else {
        const delivered = deliverTeamStep(host, {
          teamId: "team-1",
          postId: "post-work",
          stepId: "step-1",
          conversationId: seat,
          text: "Keep standup notes short.",
          attachments: [],
        });
        turnId = delivered.turnId;
        for (const id of delivered.launches) launchHeld(host, id);
      }
      await settle(db, turnId);
      const request = requests.at(-1);
      const text = lastUserText(request);
      expect(text, mode).toContain(RECALL_NOTE_HEADER);
      expect(text, mode).toContain("Keep standup notes to one line.");
      const row = db.prepare("SELECT team FROM turns WHERE id = ?").get(turnId);
      expect(JSON.parse(textOf(row, "team")) as { role?: string }).toMatchObject(mode === "answer" ? {} : { role: "work" });
      expect(conversationId).not.toBe(seat);
    }
  });

  it("excludes quick, retry, and passive team read turns from prefetch and receipts", async () => {
    const { db, host, requests, conversationId } = await memoryHost();
    seedStagingNote(db, { kind: "bot", ref: "bot-1" });

    db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('quick-1', 'bot-1', 'quick', ?)").run(NOW);
    const quick = sendConversation(host, { conversation: "quick-1", id: "msg-quick", text: "Where is the staging host?" });
    await settle(db, quick.turn);
    expect(lastUserText(requests.at(-1))).not.toContain(RECALL_NOTE_HEADER);
    expect(db.prepare("SELECT count(*) AS n FROM memory_prefetch_receipts WHERE turn_id = ?").get(quick.turn)?.["n"]).toBe(0);

    const retry = startTurn(host, { conversationId, trigger: "retry", prompt: "Where is the staging host?" });
    await settle(db, retry.turn);
    expect(lastUserText(requests.at(-1))).not.toContain(RECALL_NOTE_HEADER);
    expect(db.prepare("SELECT count(*) AS n FROM memory_prefetch_receipts WHERE turn_id = ?").get(retry.turn)?.["n"]).toBe(0);

    createBot(db, { id: "bot-2", name: "Other" }, NOW);
    createTeam(db, { id: "team-1", title: "Alpha", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, NOW);
    insertMemoryRecord(db, {
      scopeKind: "team",
      scopeRef: "team-1",
      kind: "procedure",
      summary: "Keep standup notes to one line.",
      tags: ["standup", "notes"],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    });
    const posted = sendConversation(
      host,
      { conversation: "team-1", id: "post-read", text: "Keep standup notes short." },
      { backend: "rules", roles: [{ bot: "bot-1", role: "read" }] },
    );
    await settle(db, posted.turn);
    expect(lastUserText(requests.at(-1))).not.toContain(RECALL_NOTE_HEADER);
    expect(db.prepare("SELECT count(*) AS n FROM memory_prefetch_receipts WHERE turn_id = ?").get(posted.turn)?.["n"]).toBe(0);
  });

  it("keeps the system prompt stable mid-session and passes a live delta note until compaction", async () => {
    const { db, host, requests, conversationId } = await memoryHost();
    const initial = insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "bot-1",
      botId: "bot-1",
      kind: "fact",
      summary: "Uses tea.",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    });
    const first = sendConversation(host, { conversation: conversationId, id: "msg-d1", text: "Hello there." });
    await settle(db, first.turn);
    const firstRequest = requests.at(-1);
    expect(firstRequest?.system).toContain(initial.summary);
    expect(firstRequest?.note).toBeUndefined();

    const added = insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "bot-1",
      botId: "bot-1",
      kind: "fact",
      summary: "Deploy freeze starts on 2026-12-20.",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const second = sendConversation(host, { conversation: conversationId, id: "msg-d2", text: "Thanks." });
    await settle(db, second.turn);
    const secondRequest = requests.at(-1);
    expect(secondRequest?.system).toBe(firstRequest?.system);
    expect(secondRequest?.system).not.toContain(added.summary);
    expect(secondRequest?.note).toContain(MEMORY_DELTA_HEADER);
    expect(secondRequest?.note).toContain(`+ added [${added.id}] Deploy freeze starts on 2026-12-20.`);

    const third = sendConversation(host, { conversation: conversationId, id: "msg-d3", text: "Anything else?" });
    await settle(db, third.turn);
    expect(requests.at(-1)?.note).toContain(`+ added [${added.id}]`);

    db.prepare("UPDATE conversations SET summarized_through_seq = (SELECT max(seq) FROM messages WHERE conversation_id = ?) WHERE id = ?").run(
      conversationId,
      conversationId,
    );
    const fourth = sendConversation(host, { conversation: conversationId, id: "msg-d4", text: "Next." });
    await settle(db, fourth.turn);
    const fourthRequest = requests.at(-1);
    expect(fourthRequest?.system).toContain(added.summary);
    expect(fourthRequest?.note ?? "").not.toContain(MEMORY_DELTA_HEADER);
  });
});

function textOf(row: Record<string, unknown> | undefined, key: string): string {
  if (row === undefined) return "";
  const value = row[key];
  return typeof value === "string" ? value : "";
}
