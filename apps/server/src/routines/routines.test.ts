import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { createBot, deleteBot } from "../bots/bots.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { readConversationPage } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { createRoutine, deleteRoutine, listRoutinesFor, updateRoutine } from "./routines.js";

const local: Caller = { kind: "local" };
const createdAt = "2026-01-01T00:00:00.000Z";
const every = { kind: "every" as const, minutes: 30 };
const dbs: DatabaseSync[] = [];
const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const turns: string[] = [];

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
  removeTempHomes();
});

describe("routine bounds", () => {
  it("refuses an interval under 5 minutes and a 21st routine for one bot", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    const now = new Date("2026-01-07T01:00:00.000Z");
    const fast = refusal(() =>
      createRoutine(db, local, { id: "fast", bot: "bot-a", name: "Fast", prompt: "p", schedule: { kind: "every", minutes: 4 } }, now),
    );
    expect(fast.code).toBe("invalid_params");
    createRoutine(db, local, { id: "ok", bot: "bot-a", name: "Ok", prompt: "p", schedule: { kind: "every", minutes: 5 } }, now);
    const slowed = refusal(() =>
      updateRoutine(db, local, { id: "ok", key: "k-fast", schedule: { kind: "every", minutes: 1 } }, now),
    );
    expect(slowed.code).toBe("invalid_params");
    for (let index = 1; index < 20; index += 1) {
      createRoutine(db, local, { id: `r${String(index)}`, bot: "bot-a", name: `R${String(index)}`, prompt: "p", schedule: every }, now);
    }
    const extra = refusal(() =>
      createRoutine(db, local, { id: "r-extra", bot: "bot-a", name: "Extra", prompt: "p", schedule: every }, now),
    );
    expect(extra.code).toBe("conflict");
  });
});

describe("routine pre-check", () => {
  const now = new Date("2026-01-07T01:00:00.000Z");

  it("stores, changes, and clears a pre-check command", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    const created = createRoutine(
      db,
      local,
      { id: "r-pre", bot: "bot-a", name: "Mail", prompt: "p", schedule: every, precheck: "test -s inbox" },
      now,
    );
    expect(created.precheck).toBe("test -s inbox");
    const plain = createRoutine(db, local, { id: "r-plain", bot: "bot-a", name: "Plain", prompt: "p", schedule: every }, now);
    expect("precheck" in plain).toBe(false);
    const renamed = updateRoutine(db, local, { id: "r-pre", key: "k-1", name: "Mail 2" }, now);
    expect(renamed.precheck).toBe("test -s inbox");
    const changed = updateRoutine(db, local, { id: "r-pre", key: "k-2", precheck: "test -s other" }, now);
    expect(changed.precheck).toBe("test -s other");
    const cleared = updateRoutine(db, local, { id: "r-pre", key: "k-3", precheck: null }, now);
    expect("precheck" in cleared).toBe(false);
    expect(listRoutinesFor(db, local, "bot-a").routines.find((item) => item.id === "r-pre")?.precheck).toBeUndefined();
  });

  it("lets only a person set a pre-check, never the bot itself", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    const bot = asBot("bot-a");
    const refused = refusal(() =>
      createRoutine(db, bot, { id: "r-bot", bot: "bot-a", name: "Bot", prompt: "p", schedule: every, precheck: "true" }, now),
    );
    expect(refused.code).toBe("forbidden");
    createRoutine(db, bot, { id: "r-ok", bot: "bot-a", name: "Ok", prompt: "p", schedule: every }, now);
    const edit = refusal(() => updateRoutine(db, bot, { id: "r-ok", key: "k-bot", precheck: "true" }, now));
    expect(edit.code).toBe("forbidden");
    const clear = refusal(() => updateRoutine(db, bot, { id: "r-ok", key: "k-bot-2", precheck: null }, now));
    expect(clear.code).toBe("forbidden");
  });
});

describe("routine rows", () => {
  it("stores a sorted schedule and leaves nextRunAt empty when the routine is off or the once is past", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    const now = new Date("2026-01-07T01:00:00.000Z");
    const created = createRoutine(db, local, {
      id: "r1",
      bot: "bot-a",
      name: "Morning",
      prompt: "Check the inbox",
      schedule: {
        kind: "weekly",
        days: [3, 1],
        times: [
          { hour: 18, minute: 0 },
          { hour: 9, minute: 0 },
        ],
        tz: "Asia/Seoul",
      },
    }, now);
    expect(created.schedule).toEqual({
      kind: "weekly",
      days: [1, 3],
      times: [
        { hour: 9, minute: 0 },
        { hour: 18, minute: 0 },
      ],
      tz: "Asia/Seoul",
    });
    expect(created.nextRunAt).toBe("2026-01-07T09:00:00.000Z");
    expect(created.lastRunAt).toBeNull();
    expect(notes(db, "conv-a")).toEqual(["Routine created: Morning"]);

    const off = createRoutine(db, local, {
      id: "r-off",
      bot: "bot-a",
      name: "Off",
      prompt: "later",
      enabled: false,
      schedule: { kind: "once", at: "2026-06-01T12:00:00.000Z" },
    }, now);
    expect(off.enabled).toBe(false);
    expect(off.nextRunAt).toBeNull();
    expect(off.lastRunAt).toBeNull();

    const past = createRoutine(db, local, {
      id: "r-past",
      bot: "bot-a",
      name: "Past",
      prompt: "done",
      schedule: { kind: "once", at: "2026-01-01T00:00:00.000Z" },
    }, now);
    expect(past.nextRunAt).toBeNull();
  });

  it("keeps the next time for a name edit, recomputes it for a schedule edit, and refuses a new kind", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    const created = createRoutine(db, local, {
      id: "r1",
      bot: "bot-a",
      name: "Morning",
      prompt: "Check the inbox",
      schedule: { kind: "weekly", days: [1], times: [{ hour: 9, minute: 0 }], tz: "Asia/Seoul" },
    }, new Date("2026-01-03T15:00:00.000Z"));
    expect(created.nextRunAt).toBe("2026-01-05T00:00:00.000Z");

    const renamed = updateRoutine(db, local, {
      id: "r1",
      key: "rename",
      name: "Dawn",
    }, new Date("2026-01-05T00:01:00.000Z"));
    expect(renamed.name).toBe("Dawn");
    expect(renamed.nextRunAt).toBe("2026-01-05T00:00:00.000Z");
    expect(renamed.prompt).toBe("Check the inbox");

    const same = updateRoutine(db, local, {
      id: "r1",
      key: "same",
      schedule: { kind: "weekly", days: [1], times: [{ hour: 9, minute: 0 }], tz: "Asia/Seoul" },
    }, new Date("2026-01-05T00:01:00.000Z"));
    expect(same.nextRunAt).toBe("2026-01-05T00:00:00.000Z");
    expect(notes(db, "conv-a")).toEqual(["Routine created: Morning", "Routine changed: Dawn"]);

    const moved = updateRoutine(db, local, {
      id: "r1",
      key: "move",
      schedule: { kind: "weekly", days: [1], times: [{ hour: 10, minute: 0 }], tz: "Asia/Seoul" },
    }, new Date("2026-01-03T15:00:00.000Z"));
    expect(moved.nextRunAt).toBe("2026-01-05T01:00:00.000Z");

    const refused = refusal(() => {
      updateRoutine(db, local, {
        id: "r1",
        key: "kind",
        schedule: every,
      }, new Date("2026-01-05T00:01:00.000Z"));
    });
    expect(refused.code).toBe("invalid_params");
    expect(refused.message).toBe("an edit keeps the schedule kind");
    expect(listRoutinesFor(db, local, "bot-a").routines[0]?.schedule).toEqual(moved.schedule);
    expect(listRoutinesFor(db, local, "bot-a").routines[0]?.nextRunAt).toBe("2026-01-05T01:00:00.000Z");

    const still = updateRoutine(db, local, { id: "r1", key: "kind", name: "Later" }, new Date("2026-01-05T00:01:00.000Z"));
    expect(still.name).toBe("Later");
  });

  it("applies a repeated create, update, and delete once", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    const now = new Date("2026-03-08T06:50:00.000Z");
    const created = createRoutine(db, local, {
      id: "r1",
      bot: "bot-a",
      name: "Hourly",
      prompt: "Look",
      schedule: every,
    }, now);
    const again = createRoutine(db, local, {
      id: "r1",
      bot: "bot-a",
      name: "Other",
      prompt: "Different",
      schedule: { kind: "once", at: "2026-06-01T12:00:00.000Z" },
    }, now);
    expect(again).toEqual(created);
    expect(created.nextRunAt).toBe("2026-03-08T07:20:00.000Z");
    expect(notes(db, "conv-a")).toEqual(["Routine created: Hourly"]);
    expect(routineEvents(db)).toBe(1);

    const edited = updateRoutine(db, local, { id: "r1", key: "edit", name: "Later" }, now);
    const resent = updateRoutine(db, local, { id: "r1", key: "edit", schedule: { kind: "once", at: "2026-06-01T12:00:00.000Z" } }, now);
    expect(resent).toEqual(edited);
    expect(resent.schedule).toEqual(every);
    expect(notes(db, "conv-a")).toEqual(["Routine created: Hourly", "Routine changed: Later"]);

    deleteRoutine(db, local, { id: "r1", key: "gone" }, now);
    deleteRoutine(db, local, { id: "r1", key: "gone" }, now);
    expect(refusal(() => {
      deleteRoutine(db, local, { id: "r1", key: "other" }, now);
    }).code).toBe("not_found");
    expect(notes(db, "conv-a")).toEqual(["Routine created: Hourly", "Routine changed: Later", "Routine deleted: Later"]);
    expect(routineEvents(db)).toBe(3);
    expect(listRoutinesFor(db, local, undefined).routines).toEqual([]);
  });

  it("lists by name then id, and a bot caller only reaches its own rows", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    addBot(db, "bot-b", "conv-b");
    const now = new Date("2026-01-03T15:00:00.000Z");
    createRoutine(db, local, { id: "b", bot: "bot-a", name: "Beta", prompt: "b", schedule: every }, now);
    createRoutine(db, local, { id: "a2", bot: "bot-a", name: "Alpha", prompt: "a", schedule: every }, now);
    createRoutine(db, local, { id: "a1", bot: "bot-b", name: "Alpha", prompt: "a", schedule: every }, now);
    expect(listRoutinesFor(db, local, undefined).routines.map((item) => item.id)).toEqual(["a1", "a2", "b"]);
    expect(listRoutinesFor(db, asBot("bot-a"), undefined).routines.map((item) => item.id)).toEqual(["a2", "b"]);
    expect(refusal(() => listRoutinesFor(db, asBot("bot-a"), "bot-b")).code).toBe("forbidden");
    expect(refusal(() => createRoutine(db, asBot("bot-a"), {
      id: "stolen",
      bot: "bot-b",
      name: "Stolen",
      prompt: "no",
      schedule: every,
    }, now)).code).toBe("forbidden");
    expect(refusal(() => updateRoutine(db, asBot("bot-a"), { id: "a1", key: "k", name: "Hijack" }, now)).code).toBe("forbidden");
    expect(refusal(() => createRoutine(db, asBot("bot-a"), {
      id: "a1",
      bot: "bot-a",
      name: "Stolen",
      prompt: "no",
      schedule: every,
    }, now)).code).toBe("forbidden");
    expect(listRoutinesFor(db, local, "bot-b").routines[0]?.name).toBe("Alpha");
    expect(refusal(() => listRoutinesFor(db, local, "missing")).code).toBe("not_found");
    expect(refusal(() => createRoutine(db, local, {
      id: "missing-bot",
      bot: "missing",
      name: "No",
      prompt: "no",
      schedule: every,
    }, now)).code).toBe("not_found");
    expect(refusal(() => updateRoutine(db, local, { id: "missing", key: "k", name: "No" }, now)).code).toBe("not_found");
  });

  it("refuses a routine whose bot has no main conversation", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    db.prepare("DELETE FROM conversations WHERE id = ?").run("conv-a");
    expect(refusal(() => createRoutine(db, local, {
      id: "r1",
      bot: "bot-a",
      name: "Morning",
      prompt: "Check",
      schedule: every,
    }, new Date("2026-01-03T15:00:00.000Z"))).code).toBe("not_found");
    expect(listRoutinesFor(db, local, undefined).routines).toEqual([]);
  });

  it("removes a bot's routines and their runs when the bot is deleted", () => {
    const db = openDb();
    addBot(db, "bot-a", "conv-a");
    addBot(db, "bot-b", "conv-b");
    const now = new Date("2026-01-03T15:00:00.000Z");
    createRoutine(db, local, { id: "r-a", bot: "bot-a", name: "A", prompt: "a", schedule: every }, now);
    createRoutine(db, local, { id: "r-b", bot: "bot-b", name: "B", prompt: "b", schedule: every }, now);
    db.prepare("INSERT INTO routine_runs (id, routine_id, status, started_at) VALUES ('run-a', 'r-a', 'done', ?)").run(createdAt);
    deleteBot(db, "bot-a", createdAt, "drop-a");
    expect(listRoutinesFor(db, local, undefined).routines.map((item) => item.id)).toEqual(["r-b"]);
    expect(scalar(db, "SELECT count(*) AS n FROM routine_runs")).toBe(0);
  });
});

describe("routine daemon", () => {
  it("publishes one upsert and one delete, and a repeated create or delete writes nothing new", async () => {
    const daemon = await serve();
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === "bot-1")?.id;
    if (conversation === undefined) throw new Error("missing conversation");
    const clientA = await connect(daemon);
    const clientB = await connect(daemon);
    const schedule = {
      kind: "weekly" as const,
      days: [3, 1],
      times: [
        { hour: 18, minute: 0 },
        { hour: 9, minute: 0 },
      ],
      tz: "Asia/Seoul",
    };
    const created = ok<"routine.create">(await clientA.call("routine.create", {
      id: "r1",
      bot: "bot-1",
      name: "Morning",
      prompt: "Check the inbox",
      schedule,
    }));
    expect(created.id).toBe("r1");
    expect(created.schedule).toEqual({
      kind: "weekly",
      days: [1, 3],
      times: [
        { hour: 9, minute: 0 },
        { hour: 18, minute: 0 },
      ],
      tz: "Asia/Seoul",
    });
    expect(created.nextRunAt).not.toBeNull();
    const upsert = await clientB.waitFor((event) => event.event === "routine" && event.data.change === "upsert");
    if (upsert.event !== "routine" || upsert.data.change !== "upsert") throw new Error("missing upsert");
    expect(upsert.data.routine.id).toBe(created.id);
    expect(upsert.data.routine.schedule).toEqual(created.schedule);
    expect(upsert.data.routine.nextRunAt).toBe(created.nextRunAt);

    const page = ok<"conversation.read">(await clientA.call("conversation.read", { conversation }));
    expect(eventTexts(page.messages)).toEqual(["Routine created: Morning"]);
    expect(eventCount(daemon.dataDir)).toBe(1);

    const second = ok<"routine.create">(await clientA.call("routine.create", {
      id: "r1",
      bot: "bot-1",
      name: "Other",
      prompt: "nope",
      schedule: every,
    }));
    expect(second).toEqual(created);
    expect(eventCount(daemon.dataDir)).toBe(1);
    const afterSecond = ok<"conversation.read">(await clientA.call("conversation.read", { conversation }));
    expect(eventTexts(afterSecond.messages)).toEqual(["Routine created: Morning"]);

    const bad = await clientA.call("routine.update", { id: "r1", key: "bad-kind", schedule: every });
    expect(bad.ok).toBe(false);
    if (bad.ok) throw new Error("kind change was accepted");
    expect(bad.error.code).toBe("invalid_params");
    expect(bad.error.message).toBe("an edit keeps the schedule kind");
    const unchanged = ok<"routine.list">(await clientA.call("routine.list", { bot: "bot-1" }));
    expect(unchanged.routines).toEqual([created]);
    expect(eventCount(daemon.dataDir)).toBe(1);

    const edited = ok<"routine.update">(await clientA.call("routine.update", {
      id: "r1",
      key: "edit-time",
      schedule: { kind: "weekly", days: [1], times: [{ hour: 10, minute: 0 }], tz: "Asia/Seoul" },
    }));
    expect(edited.nextRunAt).not.toBe(created.nextRunAt);
    expect(edited.schedule).toEqual({ kind: "weekly", days: [1], times: [{ hour: 10, minute: 0 }], tz: "Asia/Seoul" });
    const changed = ok<"conversation.read">(await clientA.call("conversation.read", { conversation }));
    expect(eventTexts(changed.messages)).toEqual(["Routine created: Morning", "Routine changed: Morning"]);
    expect(eventCount(daemon.dataDir)).toBe(2);

    const removed = await clientA.call("routine.delete", { id: "r1", key: "del-key" });
    expect(removed.ok).toBe(true);
    const deleted = await clientB.waitFor((event) => event.event === "routine" && event.data.change === "delete");
    if (deleted.event !== "routine" || deleted.data.change !== "delete") throw new Error("missing delete");
    expect(deleted.data.id).toBe("r1");
    const afterDelete = ok<"conversation.read">(await clientA.call("conversation.read", { conversation }));
    expect(eventTexts(afterDelete.messages)).toEqual([
      "Routine created: Morning",
      "Routine changed: Morning",
      "Routine deleted: Morning",
    ]);

    const repeated = await clientA.call("routine.delete", { id: "r1", key: "del-key" });
    expect(repeated.ok).toBe(true);
    expect(eventCount(daemon.dataDir)).toBe(3);
    const finalPage = ok<"conversation.read">(await clientA.call("conversation.read", { conversation }));
    expect(eventTexts(finalPage.messages)).toEqual([
      "Routine created: Morning",
      "Routine changed: Morning",
      "Routine deleted: Morning",
    ]);
  });

  it("lets a non-orchestrator bot change only its own routines and writes no approval", async () => {
    const daemon = await serve();
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-a", name: "A" });
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-b", name: "B" });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    const conversationA = listed.conversations.find((item) => item.bot === "bot-a")?.id;
    if (conversationA === undefined) throw new Error("missing conversation");
    const turnId = randomUUID();
    insertTurn(daemon.dataDir, turnId, conversationA);
    const token = beginTurnToken({ turnId, botId: "bot-a", conversationId: conversationA });
    turns.push(turnId);
    const env = { MARU_HOME: daemon.dataDir, [TURN_TOKEN_ENV]: token };

    const refused = await run(["device", "pair", "Laptop"], { env, home: daemon.home });
    expect(refused.exitCode).not.toBe(0);

    await callMethod(daemon.socketPath, "routine.create", {
      id: "theirs",
      bot: "bot-b",
      name: "Theirs",
      prompt: "secret prompt",
      schedule: every,
    });
    const added = await callMethod(daemon.socketPath, "routine.create", {
      id: "own",
      bot: "bot-a",
      name: "Own",
      prompt: "mine",
      schedule: every,
    }, undefined, env);
    expect(added.id).toBe("own");
    await expect(callMethod(daemon.socketPath, "routine.create", {
      id: "nope",
      bot: "bot-b",
      name: "Nope",
      prompt: "x",
      schedule: every,
    }, undefined, env)).rejects.toMatchObject({ code: "forbidden" });
    await expect(callMethod(daemon.socketPath, "routine.list", { bot: "bot-b" }, undefined, env)).rejects.toMatchObject({ code: "forbidden" });
    await expect(callMethod(daemon.socketPath, "routine.update", {
      id: "theirs",
      key: "k-other",
      name: "Hijack",
    }, undefined, env)).rejects.toMatchObject({ code: "forbidden" });
    const ownList = await callMethod(daemon.socketPath, "routine.list", {}, undefined, env);
    expect(ownList.routines.map((item) => item.id)).toEqual(["own"]);
    const all = await callMethod(daemon.socketPath, "routine.list", {});
    expect(all.routines.map((item) => item.name).sort()).toEqual(["Own", "Theirs"]);
    expect(countSql(daemon.dataDir, "SELECT count(*) AS n FROM approvals")).toBe(0);
    expect(countSql(daemon.dataDir, "SELECT count(*) AS n FROM audit WHERE action <> 'plugin.install'")).toBe(0);
  });
});

function openDb(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function addBot(db: DatabaseSync, id: string, conversation: string): void {
  createBot(db, { id, name: id, conversation }, createdAt);
}

function asBot(botId: string): Caller {
  return { kind: "bot", botId, conversationId: "conv", turnId: "turn", orchestrator: false };
}

function notes(db: DatabaseSync, conversation: string): string[] {
  return eventTexts(readConversationPage(db, { conversation }).messages);
}

function eventTexts(messages: readonly { readonly kind: string; readonly text?: string }[]): string[] {
  return messages.flatMap((message) => (message.kind === "event" && typeof message.text === "string" ? [message.text] : []));
}

function routineEvents(db: DatabaseSync): number {
  return scalar(db, "SELECT count(*) AS n FROM events WHERE type = 'routine'");
}

function scalar(db: DatabaseSync, sql: string): number {
  const row = db.prepare(sql).get();
  const n = row?.n;
  if (typeof n !== "number") throw new Error("count is not a number");
  return n;
}

function refusal(body: () => void): MethodError {
  try {
    body();
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected a method error");
}

type DaemonFixture = RunningDaemon & { readonly home: string };

async function serve(): Promise<DaemonFixture> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
  running.push(daemon);
  return { ...daemon, home };
}

async function connect(fixture: DaemonFixture): Promise<TestClient> {
  const key = newKey();
  const paired = await run(["device", "pair", `Box ${randomUUID().slice(0, 8)}`], {
    env: { MARU_HOME: fixture.dataDir },
    home: fixture.home,
  });
  expect(paired.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(paired.stdout)?.[1];
  if (code === undefined) throw new Error("no pairing code");
  const response = await pairOver(fixture.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  const client = await TestClient.connect(fixture.port);
  clients.push(client);
  const hello = await client.hello(body.device, key, null);
  expect(hello.ok).toBe(true);
  return client;
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function eventCount(dataDir: string): number {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return scalar(db, "SELECT count(*) AS n FROM events WHERE type = 'routine'");
  } finally {
    db.close();
  }
}

function countSql(dataDir: string, sql: string): number {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return scalar(db, sql);
  } finally {
    db.close();
  }
}

function insertTurn(dataDir: string, turnId: string, conversationId: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES (?, ?, 'user', 'running', ?, '[]', 0)`,
    ).run(turnId, conversationId, new Date().toISOString());
  } finally {
    db.close();
  }
}
