import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { isPlainObject, type Schedule } from "@chaeyn/classify-protocol";
import { postConversation } from "../approvals/post.js";
import { expireDue, readApproval, requestApproval } from "../approvals/store.js";
import { createBot, listBots } from "../bots/bots.js";
import { listStoredMessages } from "../conversations/messages.js";
import { unavailableMcpClient } from "../connectors/connectors.js";
import { migrate, openDatabase } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { PairingCodes } from "../devices/pairing.js";
import { createTicketStore } from "../terminal/tickets.js";
import { idleMoveLock } from "../primary/lock.test-util.js";
import { sendConversation, type LoopHost } from "../loop/engine.js";
import { ROUTINE_DELIVERY_NOTE } from "../loop/context.js";
import { Hub } from "../protocol/hub.js";
import { renderEvent } from "../protocol/events.js";
import {
  Cancelled,
  type FailureClass,
  type ModelEvent,
  type ModelRequest,
  type Provider,
  type ProviderAccount,
  type Stop,
} from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { noteSchedule, runRoutine, startScheduler } from "./scheduler.js";
import { createWake } from "../wakes/wakes.js";
import { createRoutine, deleteRoutine, listRoutinesFor, updateRoutine } from "./routines.js";

const NOW = "2026-01-02T03:04:05.000Z";
const HOUR = 3_600_000;
const ROUTINE_MESSAGES =
  "SELECT count(*) AS n FROM messages WHERE kind = 'assistant' AND json_extract(data, '$.routine') IS NOT NULL";
const SHOWN_ROWS = "SELECT count(*) AS n FROM messages WHERE kind IN ('assistant', 'card', 'progress', 'file')";
const dbs: DatabaseSync[] = [];
const stops: Array<() => void> = [];
const gates: { release: () => void }[] = [];

afterEach(async () => {
  for (const gate of gates.splice(0)) gate.release();
  for (const stop of stops.splice(0)) stop();
  await new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

describe("routine scheduler", () => {
  it("fires a due routine once", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "every", minutes: 30 }, NOW);
    const clock = mutableClock(Date.parse(NOW));
    const timer = fakeLater();
    const host = hostAt(db, clock, providerOf({ wire: "messages", stream: () => answer("Nothing due") }));
    const stop = startScheduler(host, timer.later);
    stops.push(stop);
    startScheduler(host, timer.later);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'routine'")).toBe(1);
    const turnId = routineTurn(db);
    timer.tick();
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'routine'")).toBe(1);
    await settle(db, turnId);
    timer.tick();
    stop();
    const again = startScheduler(host, timer.later);
    stops.push(again);
    timer.tick();
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'routine'")).toBe(1);
    expect(countOf(db, ROUTINE_MESSAGES)).toBe(1);
    expect(unreadOf(db, conversationId)).toBe(1);
    const card = listStoredMessages(db, conversationId).find((row) => row.message.kind === "assistant");
    expect(card?.message.seq).toBe(newestSeq(db, conversationId));
    expect(card?.message.kind === "assistant" ? card.message.routine : undefined).toBe("routine-due");
    const run = db.prepare("SELECT id, status, card_message_id FROM routine_runs").get();
    if (run === undefined) throw new Error("no run");
    expect(text(run, "status")).toBe("done");
    const event = db
      .prepare("SELECT seq, type, ref, created_at FROM events WHERE type = 'routine.run' AND ref = ? ORDER BY seq DESC LIMIT 1")
      .get(text(run, "id"));
    if (event === undefined) throw new Error("no routine.run event");
    const frame = renderEvent(db, {
      seq: int(event, "seq"),
      type: text(event, "type"),
      ref: text(event, "ref"),
      createdAt: text(event, "created_at"),
    });
    expect(frame?.event).toBe("routine.run");
    if (frame?.event !== "routine.run") throw new Error("missing routine.run");
    expect(frame.data.status).toBe("done");
    expect(frame.data.card).toBe(text(run, "card_message_id"));
  });

  it("fires no routine and no wake while the main device is moving, and catches up after", async () => {
    const db = open();
    seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "every", minutes: 30 }, NOW);
    const clock = mutableClock(Date.parse(NOW));
    const earlier = new Date(Date.parse(NOW) - 10 * 60_000);
    createWake(db, { kind: "local" }, { id: "wake-1", bot: "bot-1", note: "look at the build", inMinutes: 5 }, earlier);
    const timer = fakeLater();
    const host = hostAt(db, clock, providerOf({ wire: "messages", stream: () => answer("Nothing due") }));
    let moving = true;
    stops.push(startScheduler(host, timer.later, [], () => moving));
    timer.tick();
    noteSchedule(db);
    expect(countOf(db, "SELECT count(*) AS n FROM turns")).toBe(0);
    moving = false;
    noteSchedule(db);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'routine'")).toBe(1);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(1);
    for (const row of db.prepare("SELECT id FROM turns").all()) await settle(db, text(row, "id"));
  });

  it("runs a routine created while the scheduler is live", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const clock = mutableClock(Date.parse(NOW));
    const host = hostAt(db, clock, providerOf({ wire: "messages", stream: () => answer("Nothing due") }));
    stops.push(startScheduler(host, fakeLater().later));
    createRoutine(
      db,
      { kind: "local" },
      {
        id: "routine-1",
        bot: "bot-1",
        name: "Once",
        prompt: "check the calendar",
        schedule: { kind: "once", at: NOW },
      },
      new Date(NOW),
    );
    await settle(db, routineTurn(db));
    const stored = db.prepare("SELECT next_run_at FROM routines WHERE id = 'routine-1'").get();
    if (stored === undefined) throw new Error("missing routine");
    expect(textOrNull(stored, "next_run_at")).toBeNull();
    expect(countOf(db, ROUTINE_MESSAGES)).toBe(1);
    expect(unreadOf(db, conversationId)).toBe(1);
  });

  it("runs one late routine and skips the ones an hour late or more", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const origin = Date.parse(NOW);
    insertRoutine(db, "routine-old", "old", once(origin - 2 * HOUR), iso(origin - 2 * HOUR));
    insertRoutine(db, "routine-hour", "hour", once(origin - HOUR), iso(origin - HOUR));
    insertRoutine(db, "routine-soon", "soon", once(origin - 30 * 60_000), iso(origin - 30 * 60_000));
    const host = hostAt(db, mutableClock(origin), providerOf({ wire: "messages", stream: () => answer("caught up") }));
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    expect(runStatus(db, "routine-old")).toBe("skipped");
    expect(runStatus(db, "routine-hour")).toBe("skipped");
    expect(runStatus(db, "routine-soon")).toBe("done");
    expect(textOrNull(routineRow(db, "routine-old"), "last_run_at")).toBeNull();
    expect(textOrNull(routineRow(db, "routine-hour"), "last_run_at")).toBeNull();
    expect(textOrNull(routineRow(db, "routine-soon"), "last_run_at")).toBe(NOW);
    expect(skippedCard(db, "routine-old")).toBeNull();
    expect(skippedCard(db, "routine-hour")).toBeNull();
    expect(countOf(db, ROUTINE_MESSAGES)).toBe(1);
    expect(unreadOf(db, conversationId)).toBe(1);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'routine'")).toBe(1);
  });

  it("finishes a routine beside a running user turn without starting the queued one", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const hold = gate();
    const requests: ModelRequest[] = [];
    let routineSawUser = false;
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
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
          yield* answer("first");
        },
      }),
    );
    const first = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "one" });
    await started(db, first.turn);
    await until(() => requests.length >= 1, "the user stream did not start");
    const second = sendConversation(host, { conversation: conversationId, id: "msg-2", text: "two" });
    expect(turnState(db, second.turn)).toBe("queued");
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    expect(routineSawUser).toBe(true);
    expect(turnState(db, first.turn)).toBe("running");
    expect(turnState(db, second.turn)).toBe("queued");
    const routineRequest = requests.find((request) =>
      request.messages.some((message) => message.role === "user" && message.text === "check the calendar"),
    );
    expect(routineRequest?.messages.map((message) => (message.role === "user" ? message.text : message.role))).toEqual([
      "check the calendar",
    ]);
    hold.release();
    await settle(db, first.turn);
    await settle(db, second.turn);
  });

  it("sends the routine message as assistant text on the next user turn", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const requests: ModelRequest[] = [];
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: (request) => {
          requests.push(request);
          const routine = request.messages.some((message) => message.role === "user" && message.text === "check the calendar");
          return answer(routine ? "Nothing due" : "reply");
        },
      }),
    );
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    const sent = sendConversation(host, { conversation: conversationId, id: "msg-1", text: "what about that" });
    await settle(db, sent.turn);
    const follow = requests.find((request) =>
      request.messages.some((message) => message.role === "user" && message.text === "what about that"),
    );
    expect(follow?.messages.some((message) => message.role === "assistant" && message.text === "Nothing due")).toBe(true);
  });

  it("shows only the maru send post of a routine that also wrote a final answer", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: async function* () {
          const turnId = routineTurn(db);
          await postConversation(
            { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() },
            { kind: "bot", botId: "bot-1", conversationId, turnId, orchestrator: false },
            { id: "send-1", text: "Two meetings today", key: "send-key", post: "message", conversation: conversationId },
          );
          yield* answer("Wrote state.json and filtered 3 items");
        },
      }),
    );
    const before = unreadOf(db, conversationId);
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    expect(countOf(db, SHOWN_ROWS)).toBe(1);
    const shown = listStoredMessages(db, conversationId).filter((row) => row.message.kind === "assistant");
    expect(shown.map((row) => row.message.kind === "assistant" ? row.message.text : "")).toEqual(["Two meetings today"]);
    expect(unreadOf(db, conversationId)).toBe(before + 1);
    const run = db.prepare("SELECT status, card_message_id, answer FROM routine_runs").get();
    if (run === undefined) throw new Error("no run");
    expect(text(run, "status")).toBe("done");
    expect(text(run, "card_message_id")).toBe("send-1");
    expect(text(run, "answer")).toBe("Wrote state.json and filtered 3 items");
    const notices = db.prepare("SELECT ref FROM events WHERE type = 'notice'").all();
    expect(notices.map((row) => text(row, "ref"))).toEqual(["send-1"]);
  });

  it("keeps maru send --progress of a routine in the run record and shows only the send", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const statuses: (string | null)[] = [];
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: async function* () {
          const turnId = routineTurn(db);
          const services = { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() };
          const caller = { kind: "bot" as const, botId: "bot-1", conversationId, turnId, orchestrator: false };
          const status = () => {
            const row = db.prepare("SELECT status_text FROM turns WHERE id = ?").get(turnId);
            statuses.push(row === undefined ? null : textOrNull(row, "status_text"));
          };
          for (const [id, line] of [["progress-1", "Checking 2 new mails"], ["progress-2", "Writing the briefing"]] as const) {
            const posted = await postConversation(services, caller, { id, text: line, key: `${id}-key`, post: "progress", conversation: conversationId });
            expect(posted.message).toBeNull();
            status();
          }
          await postConversation(services, caller, { id: "send-1", text: "Two meetings today", key: "send-key", post: "message", conversation: conversationId });
          yield* answer("Sent the briefing");
        },
      }),
    );
    const before = unreadOf(db, conversationId);
    stops.push(startScheduler(host, fakeLater().later));
    const turnId = routineTurn(db);
    await settle(db, turnId);
    expect(statuses).toEqual(["Checking 2 new mails", "Writing the briefing"]);
    expect(countOf(db, SHOWN_ROWS)).toBe(1);
    const shown = listStoredMessages(db, conversationId).filter((row) => row.message.kind === "assistant");
    expect(shown.map((row) => (row.message.kind === "assistant" ? row.message.text : ""))).toEqual(["Two meetings today"]);
    expect(unreadOf(db, conversationId)).toBe(before + 1);
    const turn = db.prepare("SELECT status_text FROM turns WHERE id = ?").get(turnId);
    expect(turn === undefined ? "missing" : textOrNull(turn, "status_text")).toBeNull();
    const run = db.prepare("SELECT card_message_id, progress FROM routine_runs").get();
    if (run === undefined) throw new Error("no run");
    expect(text(run, "card_message_id")).toBe("send-1");
    expect(JSON.parse(text(run, "progress"))).toEqual([
      { id: "progress-1", at: NOW, text: "Checking 2 new mails" },
      { id: "progress-2", at: NOW, text: "Writing the briefing" },
    ]);
    const notices = db.prepare("SELECT ref FROM events WHERE type = 'notice'").all();
    expect(notices.map((row) => text(row, "ref"))).toEqual(["send-1"]);
  });

  it("shows the final answer once as a bot message when the routine posted nothing", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const notes: string[] = [];
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: async function* (request) {
          notes.push(request.note ?? "");
          const turnId = routineTurn(db);
          await postConversation(
            { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() },
            { kind: "bot", botId: "bot-1", conversationId, turnId, orchestrator: false },
            { id: "progress-1", text: "Reading mail", key: "progress-key", post: "progress", conversation: conversationId },
          );
          yield* answer("Two meetings today");
        },
      }),
    );
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    expect(countOf(db, ROUTINE_MESSAGES)).toBe(1);
    expect(countOf(db, "SELECT count(*) AS n FROM messages WHERE kind = 'card'")).toBe(0);
    const delivered = listStoredMessages(db, conversationId).find(
      (row) => row.message.kind === "assistant" && row.message.post === "reply",
    );
    if (delivered?.message.kind !== "assistant") throw new Error("no delivered message");
    expect(delivered.message.text).toBe("Two meetings today");
    expect(delivered.message.routine).toBe("routine-due");
    const run = db.prepare("SELECT card_message_id, answer FROM routine_runs").get();
    if (run === undefined) throw new Error("no run");
    expect(text(run, "card_message_id")).toBe(delivered.message.id);
    expect(text(run, "answer")).toBe("Two meetings today");
    expect(notes[0]).toContain(ROUTINE_DELIVERY_NOTE);
  });

  it("keeps only the run record for a quiet routine", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const clock = mutableClock(Date.parse(NOW));
    const host = hostAt(
      db,
      clock,
      providerOf({
        wire: "messages",
        stream: async function* () {
          const turnId = routineTurn(db);
          await postConversation(
            { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() },
            { kind: "bot", botId: "bot-1", conversationId, turnId, orchestrator: false },
            { id: "quiet-1", text: "", key: "quiet-key", post: "quiet", conversation: conversationId },
          );
          yield* events([]);
        },
      }),
    );
    const before = unreadOf(db, conversationId);
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    expect(runStatus(db, "routine-due")).toBe("quiet");
    expect(skippedCard(db, "routine-due")).toBeNull();
    expect(countOf(db, "SELECT count(*) AS n FROM messages WHERE kind = 'card'")).toBe(0);
    expect(countOf(db, ROUTINE_MESSAGES)).toBe(0);
    expect(countOf(db, "SELECT count(*) AS n FROM events WHERE type = 'notice'")).toBe(0);
    expect(unreadOf(db, conversationId)).toBe(before);
    expect(quietLines(db, conversationId)).toEqual([{ routine: "routine-due", routineName: "routine-due" }]);
  });

  it.each([
    ["an empty reply", ""],
    ["a whitespace-only reply", "  \n\t "],
  ])("records a quiet run with one quiet line for %s", async (_label, body) => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const host = hostAt(db, mutableClock(Date.parse(NOW)), providerOf({ wire: "messages", stream: () => answer(body) }));
    const before = unreadOf(db, conversationId);
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    expect(runStatus(db, "routine-due")).toBe("quiet");
    expect(countOf(db, "SELECT count(*) AS n FROM messages WHERE kind = 'assistant'")).toBe(0);
    expect(countOf(db, "SELECT count(*) AS n FROM events WHERE type = 'notice'")).toBe(0);
    expect(unreadOf(db, conversationId)).toBe(before);
    expect(quietLines(db, conversationId)).toEqual([{ routine: "routine-due", routineName: "routine-due" }]);
  });

  it("pauses a routine after 5 failures in a row, tells the owner, and counts again after a resume", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-bad", "check", { kind: "every", minutes: 30 }, iso(Date.parse(NOW) + 60 * 60_000));
    let broken = true;
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: () => {
          if (broken) throw new Error("boom");
          return answer("fine");
        },
      }),
    );
    stops.push(startScheduler(host, fakeLater().later));
    const unreadBefore = unreadOf(db, conversationId);
    for (let index = 1; index <= 4; index += 1) {
      runRoutine(host, { kind: "local" }, { id: "routine-bad", key: `k-${String(index)}` });
      await settle(db, routineTurn(db));
      expect(int(routineRow(db, "routine-bad"), "enabled")).toBe(1);
    }
    runRoutine(host, { kind: "local" }, { id: "routine-bad", key: "k-5" });
    await settle(db, routineTurn(db));
    expect(int(routineRow(db, "routine-bad"), "enabled")).toBe(0);
    expect(textOrNull(routineRow(db, "routine-bad"), "next_run_at")).toBeNull();
    const paused = listStoredMessages(db, conversationId).filter(
      (row) => row.message.kind === "event" && row.message.type === "routine-paused",
    );
    expect(paused).toHaveLength(1);
    expect(unreadOf(db, conversationId)).toBeGreaterThan(unreadBefore);
    expect(countOf(db, "SELECT count(*) AS n FROM events WHERE type = 'notice'")).toBeGreaterThan(0);

    updateRoutine(db, { kind: "local" }, { id: "routine-bad", key: "resume", enabled: true }, new Date(NOW));
    expect(int(routineRow(db, "routine-bad"), "enabled")).toBe(1);
    runRoutine(host, { kind: "local" }, { id: "routine-bad", key: "k-6" });
    await settle(db, routineTurn(db));
    expect(int(routineRow(db, "routine-bad"), "enabled")).toBe(1);

    broken = false;
    runRoutine(host, { kind: "local" }, { id: "routine-bad", key: "k-7" });
    await settle(db, routineTurn(db));
    expect(countOf(db, "SELECT count(*) AS n FROM routine_runs WHERE status = 'done'")).toBe(1);
    broken = true;
    for (let index = 8; index <= 11; index += 1) {
      runRoutine(host, { kind: "local" }, { id: "routine-bad", key: `k-${String(index)}` });
      await settle(db, routineTurn(db));
    }
    expect(int(routineRow(db, "routine-bad"), "enabled")).toBe(1);
  });

  it("writes an error card when every model fails", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: () => {
          throw new Error("boom");
        },
      }),
    );
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    expect(runStatus(db, "routine-due")).toBe("error");
    const card = listStoredMessages(db, conversationId).find((row) => row.message.kind === "card");
    expect(card?.message.kind === "card" ? card.message.text : "").toBe("boom");
    expect(card?.message.kind === "card" ? card.message.routineName : undefined).toBe("routine-due");
    expect(card?.message.kind === "card" ? card.message.error : undefined).toEqual({
      code: "run_failed",
      message: "boom",
    });
    expect(listRoutinesFor(db, { kind: "local" }, undefined).routines[0]?.lastRun?.result).toBe("failed");
    expect(unreadOf(db, conversationId)).toBe(1);
    expect(skippedCard(db, "routine-due")).not.toBeNull();
  });

  it("keeps the routine name on its message after the routine is deleted", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({ wire: "messages", stream: () => answer("Morning card") }),
    );
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    const written = listStoredMessages(db, conversationId).find((row) => row.message.kind === "assistant");
    expect(written?.message.kind === "assistant" ? written.message.routineName : undefined).toBe("routine-due");
    expect(listRoutinesFor(db, { kind: "local" }, undefined).routines[0]?.lastRun?.result).toBe("ok");
    deleteRoutine(db, { kind: "local" }, { id: "routine-due", key: "key-delete" }, new Date(NOW));
    expect(db.prepare("SELECT id FROM routines WHERE id = ?").get("routine-due")).toBeUndefined();
    const kept = listStoredMessages(db, conversationId).find((row) => row.message.kind === "assistant");
    expect(kept?.message.kind === "assistant" ? kept.message.routineName : undefined).toBe("routine-due");
  });

  it("expires an approval the routine cannot get and still ends the turn", async () => {
    const db = open();
    const { conversationId } = seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: async function* () {
          const turnId = routineTurn(db);
          const pending = requestApproval({
            db,
            hub: host.hub,
            now: NOW,
            botId: "bot-1",
            conversationId,
            turnId,
            tool: "shell",
            summary: "run it",
            detail: "rm",
            actor: "bot:bot-1",
          });
          const row = db.prepare("SELECT id, expires_at FROM approvals WHERE status = 'pending'").get();
          if (row === undefined) throw new Error("no approval");
          expireDue(db, host.hub, text(row, "expires_at"));
          expect(await pending).toBe("expire");
          expect(readApproval(db, text(row, "id"))?.state).toBe("expired");
          yield* answer("after");
        },
      }),
    );
    stops.push(startScheduler(host, fakeLater().later));
    await settle(db, routineTurn(db));
    expect(turnState(db, routineTurn(db))).toBe("done");
    expect(countOf(db, "SELECT count(*) AS n FROM messages WHERE kind = 'step'")).toBe(0);
  });

  it("claims a due routine so a later scheduler start does not run it again", async () => {
    const db = open();
    seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "once", at: NOW }, NOW);
    const hold = gate();
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: async function* () {
          await hold.promise;
          yield* answer("once");
        },
      }),
    );
    const run = runRoutine(host, { kind: "local" }, { id: "routine-due", key: "due-key" });
    expect(run.status).toBe("running");
    expect(textOrNull(routineRow(db, "routine-due"), "next_run_at")).toBeNull();
    stops.push(startScheduler(host, fakeLater().later));
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'routine'")).toBe(1);
    hold.release();
    await settle(db, routineTurn(db));
    expect(runStatus(db, "routine-due")).toBe("done");
  });

  it("returns the same run for the same key and for a run already in progress", async () => {
    const db = open();
    seed(db);
    const next = iso(Date.parse(NOW) + 60 * 60_000);
    insertRoutine(db, "routine-later", "check the calendar", { kind: "every", minutes: 60 }, next);
    insertRoutine(db, "routine-off", "off", { kind: "once", at: NOW }, null, false);
    const hold = gate();
    const clock = mutableClock(Date.parse(NOW));
    const host = hostAt(
      db,
      clock,
      providerOf({
        wire: "messages",
        stream: async function* () {
          await hold.promise;
          yield* answer("done");
        },
      }),
    );
    const first = runRoutine(host, { kind: "local" }, { id: "routine-later", key: "key-1" });
    const same = runRoutine(host, { kind: "local" }, { id: "routine-later", key: "key-1" });
    const other = runRoutine(host, { kind: "local" }, { id: "routine-later", key: "key-2" });
    expect(same).toEqual(first);
    expect(other.id).toBe(first.id);
    expect(first.status).toBe("running");
    expect(textOrNull(routineRow(db, "routine-later"), "next_run_at")).toBe(next);
    expect(textOrNull(routineRow(db, "routine-later"), "last_run_at")).toBe(NOW);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'routine'")).toBe(1);
    hold.release();
    await settle(db, routineTurn(db));
    expect(runRoutine(host, { kind: "local" }, { id: "routine-later", key: "key-1" }).status).toBe("done");
    const again = runRoutine(host, { kind: "local" }, { id: "routine-off", key: "key-3" });
    expect(again.status).toBe("running");
    expect(int(routineRow(db, "routine-off"), "enabled")).toBe(0);
    expect(textOrNull(routineRow(db, "routine-off"), "next_run_at")).toBeNull();
    await settle(db, routineTurn(db));
    expect(runStatus(db, "routine-off")).toBe("done");
  });
});

function once(ms: number): Schedule {
  return { kind: "once", at: iso(ms) };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function insertRoutine(
  db: DatabaseSync,
  id: string,
  prompt: string,
  schedule: Schedule,
  nextRunAt: string | null,
  enabled = true,
): void {
  db.prepare(
    `INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, last_run_at, next_run_at, created_at)
     VALUES (?, 'bot-1', ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(id, id, prompt, JSON.stringify(schedule), enabled ? 1 : 0, nextRunAt, NOW);
}

function routineRow(db: DatabaseSync, id: string) {
  const row = db.prepare("SELECT enabled, last_run_at, next_run_at FROM routines WHERE id = ?").get(id);
  if (row === undefined) throw new Error(`no routine ${id}`);
  return row;
}

function runStatus(db: DatabaseSync, routineId: string): string {
  const row = db
    .prepare("SELECT status FROM routine_runs WHERE routine_id = ? ORDER BY started_at DESC, id DESC LIMIT 1")
    .get(routineId);
  if (row === undefined) throw new Error(`no run for ${routineId}`);
  return text(row, "status");
}

function skippedCard(db: DatabaseSync, routineId: string): string | null {
  const row = db.prepare("SELECT card_message_id FROM routine_runs WHERE routine_id = ?").get(routineId);
  if (row === undefined) throw new Error(`no run for ${routineId}`);
  return textOrNull(row, "card_message_id");
}

function routineTurn(db: DatabaseSync): string {
  const row = db.prepare("SELECT id FROM turns WHERE trigger = 'routine' ORDER BY rowid DESC LIMIT 1").get();
  if (row === undefined) throw new Error("no routine turn");
  return text(row, "id");
}

function quietLines(db: DatabaseSync, conversationId: string): { routine: string; routineName: string }[] {
  return listStoredMessages(db, conversationId).flatMap((row) =>
    row.message.kind === "event" && row.message.type === "routine-quiet"
      ? [{ routine: row.message.routine ?? "", routineName: row.message.routineName ?? "" }]
      : [],
  );
}

function countOf(db: DatabaseSync, sql: string): number {
  const row = db.prepare(sql).get();
  if (row === undefined) throw new Error("missing count");
  return int(row, "n");
}

function unreadOf(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT unread_count FROM conversations WHERE id = ?").get(conversationId);
  if (row === undefined) throw new Error("no conversation");
  return int(row, "unread_count");
}

function newestSeq(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT max(seq) AS n FROM messages WHERE conversation_id = ?").get(conversationId);
  if (row === undefined) throw new Error("no messages");
  return int(row, "n");
}

function mutableClock(start: number): { now: () => Date } {
  return { now: () => new Date(start) };
}

function fakeLater(): { later: (ms: number, run: () => void) => { unref(): void; cancel(): void }; tick: () => void } {
  let pending: (() => void) | null = null;
  return {
    later(_ms, run) {
      pending = run;
      return {
        unref() {
          return undefined;
        },
        cancel() {
          if (pending === run) pending = null;
        },
      };
    },
    tick() {
      const run = pending;
      pending = null;
      run?.();
    },
  };
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function seed(db: DatabaseSync): { conversationId: string } {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return { conversationId: conversation.id };
}

function hostAt(db: DatabaseSync, clock: { now: () => Date }, fake: Provider): LoopHost {
  return {
    ...makeHost(db, fake),
    now: () => clock.now(),
  };
}

function makeHost(db: DatabaseSync, fake: Provider): LoopHost {
  return {
    db,
    hub: new Hub(db),
    secrets: memorySecrets({ "acct-1": "test-key" }),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(NOW),
    wait: () => Promise.resolve(),
    loadProvider: () => Promise.resolve({ provider: fake, account: accountFor(fake.wire) }),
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
  readonly wire: "messages" | "responses";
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
  const deadline = Date.now() + 2000;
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
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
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

function turnState(db: DatabaseSync, turnId: string): string {
  const row = db.prepare("SELECT status, queued FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) throw new Error(`missing turn ${turnId}`);
  if (text(row, "status") === "running" && int(row, "queued") === 1) return "queued";
  return text(row, "status");
}

describe("routine pre-check", () => {
  function setup(verdict: "run" | "skip", command: string | null = "test -f ready") {
    const db = open();
    seed(db);
    insertRoutine(db, "routine-due", "check the calendar", { kind: "every", minutes: 30 }, NOW);
    if (command !== null) db.prepare("UPDATE routines SET precheck = ? WHERE id = 'routine-due'").run(command);
    const calls: string[] = [];
    let streams = 0;
    const host = hostAt(
      db,
      mutableClock(Date.parse(NOW)),
      providerOf({
        wire: "messages",
        stream: () => {
          streams += 1;
          return answer("Nothing due");
        },
      }),
    );
    const precheck = (cmd: string, bot: string): Promise<"run" | "skip"> => {
      calls.push(`${bot}:${cmd}`);
      return Promise.resolve(verdict);
    };
    stops.push(startScheduler(host, fakeLater().later, [], () => false, precheck));
    return { db, calls, streams: () => streams };
  }

  it("skips the run without a model call when the pre-check reports no change", async () => {
    const { db, calls, streams } = setup("skip");
    await until(() => countOf(db, "SELECT count(*) AS n FROM routine_runs WHERE status = 'skipped'") === 1, "skipped run");
    expect(calls).toEqual(["bot-1:test -f ready"]);
    expect(streams()).toBe(0);
    expect(countOf(db, "SELECT count(*) AS n FROM turns")).toBe(0);
    expect(countOf(db, "SELECT count(*) AS n FROM routine_runs WHERE status = 'running'")).toBe(0);
    expect(countOf(db, "SELECT count(*) AS n FROM skipped_calls WHERE kind = 'routine' AND routine_id = 'routine-due'")).toBe(1);
    expect(textOrNull(routineRow(db, "routine-due"), "next_run_at")).toBe("2026-01-02T03:34:05.000Z");
    const run = db.prepare("SELECT id, ended_at FROM routine_runs").get();
    if (run === undefined) throw new Error("no run");
    expect(textOrNull(run, "ended_at")).toBe(NOW);
    const event = db
      .prepare("SELECT 1 AS found FROM events WHERE type = 'routine.run' AND ref = ?")
      .get(text(run, "id"));
    expect(event).toBeDefined();
  });

  it("runs the model when the pre-check reports a change", async () => {
    const { db, calls } = setup("run");
    await until(() => countOf(db, "SELECT count(*) AS n FROM routine_runs WHERE status = 'done'") === 1, "done run");
    expect(calls).toHaveLength(1);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'routine'")).toBe(1);
    expect(countOf(db, "SELECT count(*) AS n FROM skipped_calls")).toBe(0);
  });

  it("does not run a pre-check for a routine without one", async () => {
    const { db, calls } = setup("skip", null);
    await until(() => countOf(db, "SELECT count(*) AS n FROM routine_runs WHERE status = 'done'") === 1, "done run");
    expect(calls).toEqual([]);
  });
});
