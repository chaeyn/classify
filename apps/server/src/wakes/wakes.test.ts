import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { postConversation } from "../approvals/post.js";
import { createBot, deleteBot, listBots, readBot, updateBot } from "../bots/bots.js";
import { insertMessage, readConversationPage } from "../conversations/messages.js";
import { unavailableMcpClient } from "../connectors/connectors.js";
import { migrate, openDatabase } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { PairingCodes } from "../devices/pairing.js";
import { WORKER_TURN_NOTE } from "../loop/context.js";
import { sendConversation, startTurn, type LoopHost } from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { Hub } from "../protocol/hub.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import { noteSchedule, startScheduler } from "../routines/scheduler.js";
import type { SecretStore } from "../secrets/store.js";
import { createTicketStore } from "../terminal/tickets.js";
import { idleMoveLock } from "../primary/lock.test-util.js";
import { CHECK_IN_PROMPT, GREETING_PROMPT } from "./prompts.js";
import { cancelWake, createWake, greetNewBot, listWakes } from "./wakes.js";

const NOW = "2026-01-02T03:04:05.000Z";
const MINUTE = 60_000;
const dbs: DatabaseSync[] = [];
const stops: Array<() => void> = [];
const local: Caller = { kind: "local" };

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

describe("follow-ups", () => {
  it("fires in the same conversation with the history and a hidden prompt, and the reply is an unread message", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const clock = mutableClock(Date.parse(NOW));
    const requests: ModelRequest[] = [];
    const host = hostAt(db, clock, (request) => {
      requests.push(request);
      return answer(requests.length === 1 ? "I will check later" : "The build passed");
    });
    sendConversation(host, { conversation: conversationId, id: "msg-user", text: "check the build" });
    await settleAll(db);
    const turnId = text(must(db.prepare("SELECT id FROM turns ORDER BY rowid DESC LIMIT 1").get()), "id");
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId, turnId, orchestrator: false };
    const wake = createWake(db, bot, { id: "wake-1", note: "look at the build", inMinutes: 20 }, clock.now());
    expect(wake).toMatchObject({ kind: "follow-up", state: "waiting", conversation: conversationId, turn: null });
    expect(wake.dueAt).toBe(iso(Date.parse(NOW) + 20 * MINUTE));
    expect(listWakes(db, bot, undefined).wakes.map((row) => row.id)).toEqual(["wake-1"]);
    const timer = fakeLater();
    stops.push(startScheduler(host, timer.later));
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(0);
    clock.set(Date.parse(NOW) + 21 * MINUTE);
    const unreadBefore = unreadOf(db, conversationId);
    timer.tick();
    const wakeTurn = text(must(db.prepare("SELECT id FROM turns WHERE trigger = 'wake'").get()), "id");
    await settleAll(db);
    const fired = must(db.prepare("SELECT state, turn_id FROM wakes WHERE id = 'wake-1'").get());
    expect(text(fired, "state")).toBe("fired");
    expect(textOrNull(fired, "turn_id")).toBe(wakeTurn);
    const request = requests[1];
    if (request === undefined) throw new Error("no wake request");
    expect(request.cacheTtl).toBe("1h");
    expect(request.messages.some((message) => message.role === "user" && message.text === "check the build")).toBe(true);
    const last = request.messages.at(-1);
    expect(last?.role).toBe("user");
    expect(last?.role === "user" ? last.text : "").toContain("look at the build");
    expect(countOf(db, "SELECT count(*) AS n FROM messages WHERE kind = 'user'")).toBe(1);
    const reply = must(db.prepare("SELECT text FROM messages WHERE turn_id = ? AND kind = 'assistant'").get(wakeTurn));
    expect(text(reply, "text")).toBe("The build passed");
    expect(unreadOf(db, conversationId)).toBe(unreadBefore + 1);
    timer.tick();
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(1);
  });

  it("fires a follow-up that came due while the server was off once", async () => {
    const db = open();
    seed(db);
    const clock = mutableClock(Date.parse(NOW));
    createWake(db, local, { id: "wake-late", bot: "bot-1", note: "remind about the call", inMinutes: 5 }, clock.now());
    clock.set(Date.parse(NOW) + 3 * 24 * 60 * MINUTE);
    const host = hostAt(db, clock, () => answer("Your call is now"));
    stops.push(startScheduler(host, fakeLater().later));
    await settleAll(db);
    stops.splice(0).forEach((stop) => {
      stop();
    });
    stops.push(startScheduler(host, fakeLater().later));
    await settleAll(db);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(1);
  });

  it("checks the due time, the note, the cap, and who may schedule", () => {
    const db = open();
    const { conversationId } = seed(db);
    createBot(db, { id: "bot-2", name: "Other" }, NOW);
    insertTurn(db, "turn-user", conversationId, "user");
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId, turnId: "turn-user", orchestrator: false };
    const now = new Date(NOW);
    expect(code(() => createWake(db, bot, { id: "w-soon", note: "x", at: iso(Date.parse(NOW) + 30_000) }, now))).toBe(
      "invalid_params",
    );
    expect(
      code(() => createWake(db, bot, { id: "w-far", note: "x", at: iso(Date.parse(NOW) + 31 * 24 * 60 * MINUTE) }, now)),
    ).toBe("invalid_params");
    expect(code(() => createWake(db, bot, { id: "w-both", note: "x", inMinutes: 5, at: iso(Date.parse(NOW) + 5 * MINUTE) }, now))).toBe(
      "invalid_params",
    );
    expect(code(() => createWake(db, bot, { id: "w-none", note: "x" }, now))).toBe("invalid_params");
    expect(code(() => createWake(db, bot, { id: "w-other", note: "x", inMinutes: 5, bot: "bot-2" }, now))).toBe("forbidden");
    expect(code(() => createWake(db, local, { id: "w-nobot", note: "x", inMinutes: 5 }, now))).toBe("invalid_params");
    for (let index = 0; index < 10; index += 1) {
      createWake(db, bot, { id: `w-${String(index)}`, note: "x", inMinutes: 5 + index }, now);
    }
    expect(createWake(db, bot, { id: "w-0", note: "x", inMinutes: 5 }, now).id).toBe("w-0");
    expect(code(() => createWake(db, bot, { id: "w-11", note: "x", inMinutes: 30 }, now))).toBe("conflict");
    expect(code(() => createWake(db, local, { id: "w-12", note: "x", inMinutes: 30, bot: "bot-1" }, now))).toBe("conflict");
    expect(createWake(db, local, { id: "w-user", note: "x", inMinutes: 30, bot: "bot-2" }, now).bot).toBe("bot-2");
  });

  it("lets a turn started by a wake schedule only one follow-up", () => {
    const db = open();
    const { conversationId } = seed(db);
    insertTurn(db, "turn-wake", conversationId, "wake");
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId, turnId: "turn-wake", orchestrator: false };
    const now = new Date(NOW);
    createWake(db, bot, { id: "w-1", note: "again", inMinutes: 5 }, now);
    expect(code(() => createWake(db, bot, { id: "w-2", note: "and again", inMinutes: 5 }, now))).toBe("conflict");
  });

  it("lists and cancels a bot's own wakes, and lets the user cancel any", () => {
    const db = open();
    const { conversationId } = seed(db);
    createBot(db, { id: "bot-2", name: "Other" }, NOW);
    const now = new Date(NOW);
    createWake(db, local, { id: "w-1", note: "mine", inMinutes: 5, bot: "bot-1" }, now);
    createWake(db, local, { id: "w-2", note: "theirs", inMinutes: 5, bot: "bot-2" }, now);
    insertTurn(db, "turn-user", conversationId, "user");
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId, turnId: "turn-user", orchestrator: false };
    expect(listWakes(db, bot, undefined).wakes.map((wake) => wake.id)).toEqual(["w-1"]);
    expect(code(() => listWakes(db, bot, "bot-2"))).toBe("forbidden");
    expect(listWakes(db, local, undefined).wakes.map((wake) => wake.id)).toEqual(["w-1", "w-2"]);
    expect(code(() => {
      cancelWake(db, bot, { id: "w-2", key: "k-1" });
    })).toBe("not_found");
    cancelWake(db, bot, { id: "w-1", key: "k-2" });
    cancelWake(db, bot, { id: "w-1", key: "k-2" });
    cancelWake(db, local, { id: "w-2", key: "k-3" });
    expect(listWakes(db, local, undefined).wakes).toEqual([]);
  });

  it("deletes a bot that has waiting wakes", () => {
    const db = open();
    seed(db);
    createWake(db, local, { id: "w-1", note: "later", inMinutes: 5, bot: "bot-1" }, new Date(NOW));
    deleteBot(db, "bot-1", NOW);
    expect(countOf(db, "SELECT count(*) AS n FROM wakes")).toBe(0);
  });
});

describe("check-ins", () => {
  it("fires when the main conversation is idle, skips when a turn is active, and moves one interval on", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const clock = mutableClock(Date.parse(NOW));
    const prompts: string[] = [];
    const ttls: (string | undefined)[] = [];
    const host = hostAt(db, clock, (request) => {
      const last = request.messages.at(-1);
      prompts.push(last?.role === "user" ? last.text : "");
      ttls.push(request.cacheTtl);
      return answer("Your Worker finished");
    });
    const timer = fakeLater();
    stops.push(startScheduler(host, timer.later));
    const bot = updateBot(db, { id: "bot-1", key: "k-1", checkIn: 30 }, clock.now().toISOString());
    noteSchedule(db);
    expect(bot.checkIn).toBe(30);
    expect(listBots(db).bots[0]?.checkIn).toBe(30);
    expect(nextCheckIn(db)).toBe(iso(Date.parse(NOW) + 30 * MINUTE));

    insertTurn(db, "turn-busy", conversationId, "user", "running");
    clock.set(Date.parse(NOW) + 30 * MINUTE);
    timer.tick();
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(0);
    expect(nextCheckIn(db)).toBe(iso(Date.parse(NOW) + 60 * MINUTE));
    db.prepare("UPDATE turns SET status = 'done' WHERE id = 'turn-busy'").run();

    clock.set(Date.parse(NOW) + 61 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(1);
    expect(countOf(db, "SELECT count(*) AS n FROM wakes WHERE kind = 'check-in' AND state = 'fired'")).toBe(1);
    expect(prompts).toEqual([CHECK_IN_PROMPT]);
    expect(countOf(db, "SELECT count(*) AS n FROM messages JOIN wakes ON wakes.turn_id = messages.turn_id WHERE messages.kind = 'assistant'")).toBe(0);
    expect(ttls).toEqual(["1h"]);
    expect(nextCheckIn(db)).toBe(iso(Date.parse(NOW) + 91 * MINUTE));

    updateBot(db, { id: "bot-1", key: "k-2", checkIn: null }, clock.now().toISOString());
    expect(readBot(db, "bot-1")?.checkIn).toBeNull();
    expect(nextCheckIn(db)).toBeNull();
  });

  it("skips a check-in when nothing changed, and fires again after a new message or a day", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const clock = mutableClock(Date.parse(NOW));
    const host = hostAt(db, clock, () => answer("Nothing to report"));
    const timer = fakeLater();
    stops.push(startScheduler(host, timer.later));
    updateBot(db, { id: "bot-1", key: "k-1", checkIn: 15 }, NOW);
    noteSchedule(db);
    const wakeTurns = () => countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'");

    clock.set(Date.parse(NOW) + 15 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(1);

    clock.set(Date.parse(NOW) + 30 * MINUTE);
    timer.tick();
    await settleAll(db);
    clock.set(Date.parse(NOW) + 45 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(1);
    expect(nextCheckIn(db)).toBe(iso(Date.parse(NOW) + 60 * MINUTE));

    insertMessage(db, {
      id: "msg-new",
      conversationId,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "any news?",
      data: {},
      createdAt: iso(Date.parse(NOW) + 50 * MINUTE),
      unread: false,
    });
    clock.set(Date.parse(NOW) + 60 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(2);

    clock.set(Date.parse(NOW) + 75 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(2);

    clock.set(Date.parse(NOW) + 60 * MINUTE + 24 * 60 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(3);
  });

  it("fires again when a Worker of the bot changed", async () => {
    const db = open();
    const { conversationId: conversation } = seed(db);
    const clock = mutableClock(Date.parse(NOW));
    const host = hostAt(db, clock, () => answer("ok"));
    const timer = fakeLater();
    stops.push(startScheduler(host, timer.later));
    updateBot(db, { id: "bot-1", key: "k-1", checkIn: 15 }, NOW);
    noteSchedule(db);
    clock.set(Date.parse(NOW) + 15 * MINUTE);
    timer.tick();
    await settleAll(db);
    db.prepare(
      "INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, capabilities, started_at, updated_at) VALUES ('w-1', 'bot-1', ?, 'terminal', 'p', 'done', 't', '[]', ?, ?)",
    ).run(conversation, iso(Date.parse(NOW) + 20 * MINUTE), iso(Date.parse(NOW) + 20 * MINUTE));
    clock.set(Date.parse(NOW) + 30 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(2);
  });

  it("counts each skipped check-in, and fires again when a connector the bot can use changed", async () => {
    const db = open();
    seed(db);
    const clock = mutableClock(Date.parse(NOW));
    const host = hostAt(db, clock, () => answer("ok"));
    const timer = fakeLater();
    stops.push(startScheduler(host, timer.later));
    db.prepare(
      "INSERT INTO connectors (id, title, transport, url, auth) VALUES ('mail', 'Mail', 'http', 'https://example.com/mcp', 'none')",
    ).run();
    db.prepare(
      "INSERT INTO connections (id, connector_id, label, state, created_at) VALUES ('conn-1', 'mail', 'main', 'connected', ?)",
    ).run(NOW);
    updateBot(db, { id: "bot-1", key: "k-1", checkIn: 15 }, NOW);
    noteSchedule(db);
    const wakeTurns = () => countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'");
    const skipped = () => countOf(db, "SELECT count(*) AS n FROM skipped_calls WHERE kind = 'check-in' AND bot_id = 'bot-1'");

    clock.set(Date.parse(NOW) + 15 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(1);
    expect(skipped()).toBe(0);

    clock.set(Date.parse(NOW) + 30 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(1);
    expect(skipped()).toBe(1);

    db.prepare("UPDATE connections SET state = 'needs_auth' WHERE id = 'conn-1'").run();
    clock.set(Date.parse(NOW) + 45 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(2);

    db.prepare("UPDATE connections SET tools = '[{\"name\":\"read_mail\"}]' WHERE id = 'conn-1'").run();
    clock.set(Date.parse(NOW) + 60 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(3);

    clock.set(Date.parse(NOW) + 75 * MINUTE);
    timer.tick();
    await settleAll(db);
    expect(wakeTurns()).toBe(3);
    expect(skipped()).toBe(2);
  });

  it("skips a check-in missed while the server was off to the next interval", () => {
    const db = open();
    seed(db);
    updateBot(db, { id: "bot-1", key: "k-1", checkIn: 60 }, NOW);
    const clock = mutableClock(Date.parse(NOW) + 150 * MINUTE);
    stops.push(startScheduler(hostAt(db, clock, () => answer("hi")), fakeLater().later));
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(0);
    expect(nextCheckIn(db)).toBe(iso(Date.parse(NOW) + 180 * MINUTE));
  });

  it("ends a quiet check-in as done with no reply and no unread", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const clock = mutableClock(Date.parse(NOW));
    const host: LoopHost = hostAt(db, clock, () => ({
      async *[Symbol.asyncIterator]() {
        const turnId = text(must(db.prepare("SELECT id FROM turns WHERE trigger = 'wake'").get()), "id");
        await postConversation(
          { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() },
          { kind: "bot", botId: "bot-1", conversationId, turnId, orchestrator: false },
          { id: "quiet-1", text: "", key: "quiet-key", post: "quiet", conversation: conversationId },
        );
        yield* [] as ModelEvent[];
      },
    }));
    updateBot(db, { id: "bot-1", key: "k-1", checkIn: 15 }, NOW);
    const timer = fakeLater();
    stops.push(startScheduler(host, timer.later));
    const before = unreadOf(db, conversationId);
    clock.set(Date.parse(NOW) + 15 * MINUTE);
    timer.tick();
    await settleAll(db);
    const turn = must(db.prepare("SELECT id, status FROM turns WHERE trigger = 'wake'").get());
    expect(text(turn, "status")).toBe("done");
    expect(countOf(db, "SELECT count(*) AS n FROM messages WHERE kind = 'assistant'")).toBe(0);
    expect(countOf(db, "SELECT count(*) AS n FROM events WHERE type = 'notice'")).toBe(0);
    expect(unreadOf(db, conversationId)).toBe(before);
  });
});

describe("a turn woken by a Worker that ended", () => {
  it("tells the bot the person did not see the line and ends a quiet reply with no row and no unread", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const clock = mutableClock(Date.parse(NOW));
    const notes: string[] = [];
    const host: LoopHost = hostAt(db, clock, (request) => ({
      async *[Symbol.asyncIterator]() {
        notes.push(request.note ?? "");
        const turnId = text(must(db.prepare("SELECT id FROM turns WHERE trigger = 'worker'").get()), "id");
        await postConversation(
          { ...host, pairing: new PairingCodes(), mcp: unavailableMcpClient, dataDir: "", runEnv: {}, tickets: createTicketStore(host.now), move: idleMoveLock() },
          { kind: "bot", botId: "bot-1", conversationId, turnId, orchestrator: false },
          { id: "quiet-worker", text: "", key: "quiet-worker-key", post: "quiet", conversation: conversationId },
        );
        yield* [] as ModelEvent[];
      },
    }));
    const before = unreadOf(db, conversationId);
    startTurn(host, { conversationId, trigger: "worker", prompt: "Worker wrk-1 done. Build" });
    await settleAll(db);
    expect(text(must(db.prepare("SELECT status FROM turns WHERE trigger = 'worker'").get()), "status")).toBe("done");
    expect(notes).toEqual([expect.stringContaining(WORKER_TURN_NOTE)]);
    expect(notes[0]).toContain("final answer is not shown");
    expect(notes[0]).toContain("classify send <text>");
    expect(countOf(db, "SELECT count(*) AS n FROM messages WHERE COALESCE(json_extract(data, '$.turnPrompt'), 0) = 0")).toBe(0);
    expect(countOf(db, "SELECT count(*) AS n FROM events WHERE type = 'notice'")).toBe(0);
    expect(unreadOf(db, conversationId)).toBe(before);
  });
});

describe("greeting", () => {
  it("greets once when the new bot has a model, and not without one", async () => {
    const db = open();
    const { conversationId } = seed(db);
    const prompts: string[] = [];
    const ttls: (string | undefined)[] = [];
    const host = hostAt(db, mutableClock(Date.parse(NOW)), (request) => {
      const last = request.messages.at(-1);
      prompts.push(last?.role === "user" ? last.text : "");
      ttls.push(request.cacheTtl);
      return answer("Hello, I am Bot. What do you need?");
    });
    greetNewBot(host, "bot-1");
    greetNewBot(host, "bot-1");
    await settleAll(db);
    expect(prompts).toEqual([GREETING_PROMPT]);
    expect(ttls).toEqual(["5m"]);
    const first = must(
      db
        .prepare(
          "SELECT kind, text FROM messages WHERE conversation_id = ? AND COALESCE(json_extract(data, '$.turnPrompt'), 0) = 0 ORDER BY seq LIMIT 1",
        )
        .get(conversationId),
    );
    expect(readConversationPage(db, { conversation: conversationId }).messages[0]).toMatchObject({ kind: "assistant", forUser: true });
    expect(text(first, "kind")).toBe("assistant");
    expect(text(first, "text")).toBe("Hello, I am Bot. What do you need?");
    createBot(db, { id: "bot-bare", name: "Bare" }, NOW);
    greetNewBot(host, "bot-bare");
    expect(countOf(db, "SELECT count(*) AS n FROM turns WHERE trigger = 'wake'")).toBe(1);
    expect(countOf(db, "SELECT count(*) AS n FROM wakes WHERE kind = 'greeting'")).toBe(1);
  });
});

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return error.code;
    throw error;
  }
  return "ok";
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing row");
  return value;
}

function insertTurn(db: DatabaseSync, id: string, conversationId: string, trigger: string, status = "done"): void {
  db.prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    conversationId,
    trigger,
    status,
    NOW,
  );
}

function nextCheckIn(db: DatabaseSync): string | null {
  return textOrNull(must(db.prepare("SELECT check_in_next_at FROM bots WHERE id = 'bot-1'").get()), "check_in_next_at");
}

function countOf(db: DatabaseSync, sql: string): number {
  return int(must(db.prepare(sql).get()), "n");
}

function unreadOf(db: DatabaseSync, conversationId: string): number {
  return int(must(db.prepare("SELECT unread_count FROM conversations WHERE id = ?").get(conversationId)), "unread_count");
}

function mutableClock(start: number): { now: () => Date; set: (ms: number) => void } {
  let current = start;
  return {
    now: () => new Date(current),
    set: (ms) => {
      current = ms;
    },
  };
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

function hostAt(
  db: DatabaseSync,
  clock: { now: () => Date },
  stream: (request: ModelRequest) => AsyncIterable<ModelEvent>,
): LoopHost {
  const provider: Provider = {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => stream(request),
    classify: (error) => {
      if (isPlainObject(error) && (error.stop === "end" || error.stop === "tool_use" || error.stop === "max_tokens")) {
        throw new Error(`classify does not apply to a ${error.stop} stop`);
      }
      return { failure: "network", action: "stop", retryAfterSeconds: null, message: "failed" };
    },
  };
  const account: ProviderAccount = {
    id: "acct-1",
    provider: "anthropic",
    wire: "messages",
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
  };
  return {
    db,
    hub: new Hub(db),
    secrets: memorySecrets(),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => clock.now(),
    wait: () => Promise.resolve(),
    loadProvider: () => Promise.resolve({ provider, account }),
    tools: [],
  };
}

function memorySecrets(): SecretStore {
  const map = new Map<string, string>([["acct-1", "test-key"]]);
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

function answer(body: string): AsyncIterable<ModelEvent> {
  const list: ModelEvent[] = [
    { type: "text", text: body },
    { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
  ];
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          index += 1;
          return Promise.resolve(value === undefined ? { done: true, value: undefined } : { done: false, value });
        },
      };
    },
  };
}

async function settleAll(db: DatabaseSync): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    const running = db.prepare("SELECT count(*) AS n FROM turns WHERE status = 'running'").get();
    if (running !== undefined && int(running, "n") === 0) return;
  }
  throw new Error("turns did not finish");
}
