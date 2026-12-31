import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, Params, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { writeBotFile } from "../bots/files.js";
import { insertMemoryRecord } from "../memory/records.js";
import { RECALL_NOTE_HEADER } from "../memory/selector.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { int, text } from "../db/rows.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { searchHistory } from "../tools/history.js";
import { parseRoute } from "./route-check.js";
import { settleRouting } from "./route.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

const HOMEWORK = "Can you check my essay on the French revolution for the history class?";

describe("out-of-scope hand-off", () => {
  it("gives the routing helper a 5-minute cache lifetime", async () => {
    const world = await boot();
    const sent = await send(world, "msg-cache", "Quick question about the parser.");
    await settleRouting();
    await untilDone(world.db, sent.turn);
    const routing = world.captured.find((request) => request.model === "fast-model");
    expect(routing?.cacheTtl).toBe("5m");
  });

  it("asks first, hands the person's own words over, and keeps them out of the sender's context", async () => {
    const world = await boot();
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const sent = await send(world, "msg-1", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    expect(world.turns()).toHaveLength(0);
    const card = routeRow(await read(world.a, world.dev));
    expect(card.text).toBe("This fits School better: school work");
    expect(world.db.prepare("SELECT kind, bot_id, conversation_id, turn_id, model, input FROM model_usage").all()).toEqual([
      { kind: "routing", bot_id: "dev", conversation_id: world.dev, turn_id: null, model: "fast-model", input: 450 },
    ]);
    expect(card.route).toEqual({
      message: "msg-1",
      mode: "ask",
      parts: [{ bot: "school", name: "School", topic: "history essay", reason: "school work", state: "offered" }],
      recommendation: "hand",
      seconds: 100,
      expiresAt: expect.any(String) as string,
    });

    const answered = ok<"handoff.answer">(await world.a.call("handoff.answer", { message: "msg-1", choice: "hand", key: "k-1" }));
    expect(answered.route.parts[0]).toMatchObject({ state: "handed", conversation: world.school });
    await untilQuiet(world.db);
    const inbound = (await read(world.a, world.school)).messages.find((item) => item.kind === "event" && item.type === "bot-message");
    expect(inbound?.kind === "event" ? inbound.text : "").toBe(`Message from Dev\nFor the user\nHanded over from Dev: school work\n\n${HOMEWORK}`);
    const devPage = await read(world.a, world.dev);
    expect(devPage.messages.some((item) => item.kind === "card" && item.link?.bot === "school")).toBe(true);
    expect(routeRow(devPage).route?.parts[0]).toMatchObject({ state: "handed", replied: true });

    const again = ok<"handoff.answer">(await world.a.call("handoff.answer", { message: "msg-1", choice: "hand", key: "k-2" }));
    expect(again.route.parts[0]?.state).toBe("handed");
    expect(frameError(await world.a.call("handoff.answer", { message: "msg-1", choice: "keep", key: "k-3" }))).toBe("conflict");

    const next = await send(world, "msg-2", "Lead, what is left on the parser?");
    await settleRouting();
    await untilDone(world.db, next.turn);
    const context = blob(world.turns().at(-1));
    expect(context).toContain("Handed history essay to School.");
    expect(context).not.toContain("French revolution");
    expect(searchHistory(world.db, world.dev, "French revolution").text).toBe("No matches.");
    expect(choices(world.db)).toEqual([{ topic: "history essay", target: "school", choice: "handed" }]);
  });

  it("keeps the message and runs the bot on it when the person says Keep here", async () => {
    const world = await boot();
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const sent = await send(world, "msg-k", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    const kept = ok<"handoff.answer">(await world.a.call("handoff.answer", { message: "msg-k", choice: "keep", key: "k-k" }));
    expect(kept.route.parts[0]?.state).toBe("kept");
    await untilQuiet(world.db);
    expect(blob(world.turns().at(-1))).toContain("French revolution");
    expect(routeRow(await read(world.a, world.dev)).text).toBe("Kept here instead of School");
    expect(countType(world.db, "bot-message")).toBe(0);
  });

  it("hands over at once in auto mode and Undo brings the message back", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "bot.update", { id: "dev", key: "k-auto", handoff: "auto" });
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    world.holdSchool = true;
    const sent = await send(world, "msg-a", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    const row = routeRow(await read(world.a, world.dev));
    expect(row.text).toBe("Handed to School: school work");
    expect(row.route).toMatchObject({ mode: "auto", parts: [{ state: "handed" }] });
    await untilHeld(world);

    const undone = ok<"handoff.undo">(await world.a.call("handoff.undo", { message: "msg-a", bot: "school", key: "k-u" }));
    expect(undone.route.parts[0]?.state).toBe("undone");
    world.holdSchool = false;
    await untilQuiet(world.db);
    const schoolPage = await read(world.a, world.school);
    expect(schoolPage.messages.some((item) => item.kind === "event" && item.text === "Withdrawn by the person")).toBe(true);
    expect(blob(world.turns().filter((request) => request.model === "dev-model").at(-1))).toContain("French revolution");
    expect(choices(world.db).map((item) => item.choice)).toEqual(["undone", "handed"]);
    expect(world.routeCalls).toBe(1);
  });

  it("splits a mixed message and the kept turn sees only its own part", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "bot.update", { id: "dev", key: "k-mix", handoff: "auto" });
    const code = "Fix the failing parser test.";
    world.answer = split([
      { bot: "self", text: code, topic: "parser test", reason: "" },
      { bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" },
    ]);
    const sent = await send(world, "msg-m", `${code} ${HOMEWORK}`);
    await settleRouting();
    await untilQuiet(world.db);
    expect(isDone(world.db, sent.turn)).toBe(true);
    const devTurn = blob(world.turns().find((request) => request.model === "dev-model"));
    expect(devTurn).toContain(code);
    expect(devTurn).toContain("Handed history essay to School.");
    expect(devTurn).not.toContain("French revolution");
    expect(countType(world.db, "bot-message")).toBe(1);
  });

  it("never checks a message that names the bot, a setting of off, or a server with no Fast model", async () => {
    const world = await boot();
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const named = await send(world, "msg-n", `Dev, ${HOMEWORK}`);
    await untilQuiet(world.db);
    expect(isDone(world.db, named.turn)).toBe(true);
    await callMethod(world.daemon.socketPath, "bot.update", { id: "dev", key: "k-off", handoff: "off" });
    await send(world, "msg-o", HOMEWORK);
    await untilQuiet(world.db);
    await callMethod(world.daemon.socketPath, "bot.update", { id: "dev", key: "k-clear", handoff: null });
    await callMethod(world.daemon.socketPath, "settings.update", { key: "k-nofast", task: { tier: "fast", reset: true } });
    await send(world, "msg-f", HOMEWORK);
    await untilQuiet(world.db);
    expect(world.routeCalls).toBe(0);
    expect(countType(world.db, "handoff-route")).toBe(0);
  });

  it("keeps the message when the check returns something that does not parse", async () => {
    const world = await boot();
    world.answer = "not json";
    const sent = await send(world, "msg-bad", HOMEWORK);
    await settleRouting();
    await untilQuiet(world.db);
    expect(world.routeCalls).toBe(1);
    expect(isDone(world.db, sent.turn)).toBe(true);
    expect(blob(world.turns().at(-1))).toContain("French revolution");
    expect(countType(world.db, "handoff-route")).toBe(0);
  });

  it("reads and writes the account default and the per-bot mode", async () => {
    const world = await boot();
    expect(ok<"settings.get">(await world.a.call("settings.get", {})).handoff).toEqual({ default: "ask", afterSeconds: 100 });
    const updated = await callMethod(world.daemon.socketPath, "settings.update", { key: "k-d", handoff: { default: "auto" } });
    expect(updated.handoff).toEqual({ default: "auto", afterSeconds: 100 });
    const slower = await callMethod(world.daemon.socketPath, "settings.update", { key: "k-d2", handoff: { afterSeconds: 90 } });
    expect(slower.handoff).toEqual({ default: "auto", afterSeconds: 90 });
    const bot = await callMethod(world.daemon.socketPath, "bot.update", { id: "dev", key: "k-b", handoff: "off" });
    expect(bot.handoff).toBe("off");
    const cleared = await callMethod(world.daemon.socketPath, "bot.update", { id: "dev", key: "k-c", handoff: null });
    expect(cleared.handoff).toBeUndefined();
  });
});

describe("hand-off countdown", () => {
  const SECOND = 1000;

  it("starts counting immediately on proposal and hands over once at 100 seconds without handoff.hold, offering Undo", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const started = clock.at;
    const sent = await send(world, "msg-c1", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    const offered = routeRow(await read(world.a, world.dev)).route;
    expect(offered).toMatchObject({
      recommendation: "hand",
      seconds: 100,
      expiresAt: new Date(started + 100 * SECOND).toISOString(),
    });

    world.holdSchool = true;
    clock.at = started + 99 * SECOND;
    await tick(world);
    expect(routeRow(await read(world.a, world.dev)).route?.parts[0]?.state).toBe("offered");

    clock.at = started + 100 * SECOND;
    await tick(world);
    await untilHeld(world);
    const row = routeRow(await read(world.a, world.dev));
    expect(row.text).toBe("Handed to School: school work");
    expect(row.route?.mode).toBe("auto");
    expect(row.route?.parts[0]).toMatchObject({ state: "handed", conversation: world.school });
    expect(row.route?.expiresAt).toBeUndefined();
    expect(choices(world.db)).toEqual([{ topic: "history essay", target: "school", choice: "handed" }]);
    const late = await world.a.call("handoff.answer", { message: "msg-c1", choice: "keep", key: "k-c-late" });
    expect(frameError(late)).toBe("conflict");
    await tick(world);
    expect(countType(world.db, "bot-message")).toBe(1);
    expect(world.turns().filter((request) => request.model === "school-model")).toHaveLength(1);
    const undone = ok<"handoff.undo">(await world.a.call("handoff.undo", { message: "msg-c1", bot: "school", key: "k-c2" }));
    expect(undone.route.parts[0]?.state).toBe("undone");
    world.holdSchool = false;
    await untilQuiet(world.db);
  });

  it("arms the live scheduler on proposal and hands over an unviewed card once without client calls", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "settings.update", { key: "k-live-sec", handoff: { afterSeconds: 5 } });
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const sent = await send(world, "msg-c-live", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    const stored = world.db.prepare("SELECT data FROM messages WHERE id = 'msg-c-live'").get();
    const offered = (JSON.parse(text(stored ?? {}, "data")) as { route?: { seconds?: number; expiresAt?: string; parts?: { state: string }[] } }).route;
    expect(offered).toMatchObject({ seconds: 5, parts: [{ state: "offered" }] });
    expect(offered?.expiresAt).toBeDefined();

    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline && !world.captured.some((request) => request.model === "school-model")) {
      await pause(50);
    }
    expect(world.captured.some((request) => request.model === "school-model")).toBe(true);
    await untilQuiet(world.db);
    const row = routeRow(await read(world.a, world.dev));
    expect(row.route?.mode).toBe("auto");
    expect(row.route?.expiresAt).toBeUndefined();
    expect(row.route?.parts[0]).toMatchObject({ state: "handed", conversation: world.school, replied: true });
    expect(choices(world.db)).toEqual([{ topic: "history essay", target: "school", choice: "handed" }]);
    expect(world.turns().filter((request) => request.model === "school-model")).toHaveLength(1);
  }, 20_000);

  it("recovers and executes an immediate countdown after daemon restart", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const started = clock.at;
    const sent = await send(world, "msg-c-restart", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    expect(routeRow(await read(world.a, world.dev)).route?.expiresAt).toBe(new Date(started + 100 * SECOND).toISOString());

    world.a.close();
    clients.splice(clients.indexOf(world.a), 1);
    world.db.close();
    extra.splice(extra.indexOf(world.db), 1);
    await world.daemon.close();
    running.splice(running.indexOf(world.daemon), 1);

    clock.at = started + 100 * SECOND;
    const restarted = await startDaemon({
      dataDir: world.dataDir,
      home: world.home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      now: () => new Date(clock.at),
      loadProvider: () => Promise.resolve({ provider: provider(world), account: account() }),
    });
    running.push(restarted);
    const db = openDatabase(join(world.dataDir, DATABASE_FILENAME));
    extra.push(db);
    await untilQuiet(db);
    const row = db.prepare("SELECT data FROM messages WHERE id = ?").get("msg-c-restart");
    const route = (JSON.parse(text(row ?? {}, "data")) as { route?: { mode?: string; expiresAt?: string | null; parts?: { state: string }[] } }).route;
    expect(route?.mode).toBe("auto");
    expect(route?.expiresAt).toBeNull();
    expect(route?.parts?.[0]?.state).toBe("handed");
  });

  it("cancels the countdown when the person rejects before expiry", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const sent = await send(world, "msg-c2", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    expect(routeRow(await read(world.a, world.dev)).route?.expiresAt).toBe(new Date(clock.at + 100 * SECOND).toISOString());
    ok<"handoff.answer">(await world.a.call("handoff.answer", { message: "msg-c2", choice: "keep", key: "k-c4" }));
    await untilQuiet(world.db);
    clock.at += 200 * SECOND;
    await tick(world);
    await untilQuiet(world.db);
    expect(routeRow(await read(world.a, world.dev)).route?.parts[0]?.state).toBe("kept");
    expect(countType(world.db, "bot-message")).toBe(0);
  });

  it("pauses when the person sends another message in the chat", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const sent = await send(world, "msg-c3", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    expect(routeRow(await read(world.a, world.dev)).route?.expiresAt).toBeDefined();
    const next = await send(world, "msg-c4", "Lead, what is left on the parser?");
    await settleRouting();
    await untilDone(world.db, next.turn);
    expect(routeRow(await read(world.a, world.dev)).route?.expiresAt).toBeUndefined();
    const resumed = ok<"handoff.hold">(await world.a.call("handoff.hold", { message: "msg-c3", hold: false, key: "k-c6" }));
    expect(resumed.route.expiresAt).toBeUndefined();
    clock.at += 360 * SECOND;
    await tick(world);
    expect(routeRow(await read(world.a, world.dev)).route?.parts[0]?.state).toBe("offered");
    expect(countType(world.db, "bot-message")).toBe(0);
  });

  it("starts paused when a newer user message arrives before routing finishes", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    world.holdRoute = true;
    const sent = await send(world, "msg-c-race-1", HOMEWORK);
    await untilRoute(world);
    const newer = await send(world, "msg-c-race-2", "Lead, actually keep working on the parser.");
    world.releaseRoute();
    await settleRouting();
    await untilDone(world.db, sent.turn);
    await untilDone(world.db, newer.turn);
    const route = routeRow(await read(world.a, world.dev)).route;
    expect(route?.seconds).toBe(100);
    expect(route?.expiresAt).toBeUndefined();
    clock.at += 200 * SECOND;
    await tick(world);
    expect(routeRow(await read(world.a, world.dev)).route?.parts[0]?.state).toBe("offered");
    expect(countType(world.db, "bot-message")).toBe(0);
  });

  it("pauses on explicit hold and restarts the full time when released", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const sent = await send(world, "msg-c5", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    expect(routeRow(await read(world.a, world.dev)).route?.expiresAt).toBeDefined();
    clock.at += 20 * SECOND;
    const held = ok<"handoff.hold">(await world.a.call("handoff.hold", { message: "msg-c5", hold: true, key: "k-c8" }));
    expect(held.route.expiresAt).toBeUndefined();
    clock.at += 600 * SECOND;
    await tick(world);
    expect(routeRow(await read(world.a, world.dev)).route?.parts[0]?.state).toBe("offered");
    const back = clock.at;
    const resumed = ok<"handoff.hold">(await world.a.call("handoff.hold", { message: "msg-c5", hold: false, key: "k-c9" }));
    expect(resumed.route.expiresAt).toBe(new Date(back + 100 * SECOND).toISOString());
  });

  it("waits for an explicit choice when the check is not confident or names several bots", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }], { confidence: "low" });
    const low = await send(world, "msg-c6", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, low.turn);
    const route = routeRow(await read(world.a, world.dev)).route;
    expect(route?.seconds).toBeUndefined();
    expect(route?.expiresAt).toBeUndefined();
    const attempt = ok<"handoff.hold">(await world.a.call("handoff.hold", { message: "msg-c6", hold: false, key: "k-c10" }));
    expect(attempt.route.expiresAt).toBeUndefined();
    clock.at += 360 * SECOND;
    await tick(world);
    expect(routeRow(await read(world.a, world.dev)).route?.parts[0]?.state).toBe("offered");
  });

  it("waits for an explicit choice when the countdown is off for the bot", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    await callMethod(world.daemon.socketPath, "bot.update", { id: "dev", key: "k-c11", handoffCountdown: false });
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const sent = await send(world, "msg-c7", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    const route = routeRow(await read(world.a, world.dev)).route;
    expect(route?.seconds).toBeUndefined();
    expect(route?.expiresAt).toBeUndefined();
  });

  it("uses the account seconds value immediately on proposal", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    await callMethod(world.daemon.socketPath, "settings.update", { key: "k-c12", handoff: { afterSeconds: 10 } });
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const started = clock.at;
    const sent = await send(world, "msg-c8", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    const route = routeRow(await read(world.a, world.dev)).route;
    expect(route?.seconds).toBe(10);
    expect(route?.expiresAt).toBe(new Date(started + 10 * SECOND).toISOString());
  });

  it("closes the card and lets the bot answer when the check recommends keeping the message", async () => {
    const clock: Clock = { at: Date.now() };
    const world = await boot(clock);
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }], { recommend: "keep" });
    const sent = await send(world, "msg-c9", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    const offered = routeRow(await read(world.a, world.dev)).route;
    expect(offered?.recommendation).toBe("keep");
    expect(offered?.expiresAt).toBeDefined();
    clock.at += 100 * SECOND;
    await tick(world);
    await untilQuiet(world.db);
    expect(routeRow(await read(world.a, world.dev)).text).toBe("Kept here instead of School");
    expect(blob(world.turns().at(-1))).toContain("French revolution");
    expect(countType(world.db, "bot-message")).toBe(0);
  });
});

async function tick(world: World): Promise<void> {
  await callMethod(world.daemon.socketPath, "bot.update", { id: "dev", key: randomUUID(), checkIn: null });
  await settleRouting();
}

describe("hand-off roster", () => {
  it("updates a bot's scope when its instructions.md changes", async () => {
    const world = await boot();
    await writeBotFile(world.dataDir, "school", "instructions.md", "Handles essays.\n", undefined);
    const first = await send(world, "msg-r1", "Quick question about the parser.");
    await settleRouting();
    await untilDone(world.db, first.turn);
    expect(routePrompt(world)).toContain("Handles essays.");
    await writeBotFile(world.dataDir, "school", "instructions.md", "Handles history essays.\n", undefined);
    const second = await send(world, "msg-r2", "Another quick question.");
    await settleRouting();
    await untilDone(world.db, second.turn);
    expect(routePrompt(world)).toContain("Handles history essays.");
    expect(routePrompt(world)).not.toContain("Handles essays.");
  });

  it("renames a bot in the roster", async () => {
    const world = await boot();
    const first = await send(world, "msg-n1", "Quick question about the parser.");
    await settleRouting();
    await untilDone(world.db, first.turn);
    expect(routePrompt(world)).toContain("School (id school)");
    await callMethod(world.daemon.socketPath, "bot.update", { id: "school", key: "k-rename-roster", name: "Academy" });
    const second = await send(world, "msg-n2", "Another quick question.");
    await settleRouting();
    await untilDone(world.db, second.turn);
    expect(routePrompt(world)).toContain("Academy (id school)");
    expect(routePrompt(world)).not.toContain("School (id school)");
  });

  it("drops a deleted bot from the roster", async () => {
    const world = await boot();
    const first = await send(world, "msg-d1", "Quick question about the parser.");
    await settleRouting();
    await untilDone(world.db, first.turn);
    expect(world.routeCalls).toBe(1);
    await callMethod(world.daemon.socketPath, "bot.delete", { id: "school", key: "k-delete-school" });
    const second = await send(world, "msg-d2", "Another quick question.");
    await untilQuiet(world.db);
    expect(isDone(world.db, second.turn)).toBe(true);
    expect(world.routeCalls).toBe(1);
    expect(blob(world.turns().at(-1))).toContain("Another quick question.");
  });
});

describe("routing and turn preparation overlap", () => {
  const NOW = "2026-01-02T03:04:05.000Z";

  it("sends one main request with the recall note written when the route keeps", async () => {
    const world = await boot();
    world.answer = '{"route":"keep"}';
    insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: "dev",
      botId: "dev",
      kind: "fact",
      summary: "The harbor festival ticket price is forty dollars.",
      tags: ["harbor", "festival", "ticket", "price"],
      createdAt: NOW,
      updatedAt: NOW,
    });
    world.holdRoute = true;
    const sent = await send(world, "msg-keep", "What is the harbor festival ticket price?");
    await untilRoute(world);
    await pause(50);
    expect(world.turns()).toHaveLength(0);
    const held = world.db.prepare("SELECT data FROM messages WHERE id = ?").get("msg-keep") ?? {};
    expect((JSON.parse(text(held, "data")) as { recall?: string }).recall).toBeUndefined();
    world.releaseRoute();
    await settleRouting();
    await untilDone(world.db, sent.turn);
    expect(world.routeCalls).toBe(1);
    expect(world.turns()).toHaveLength(1);
    const asked = blob(world.turns()[0]);
    expect(asked).toContain(RECALL_NOTE_HEADER);
    expect(asked).toContain("forty dollars");
    const row = world.db.prepare("SELECT data FROM messages WHERE id = ?").get("msg-keep") ?? {};
    const data = JSON.parse(text(row, "data")) as { recall?: string };
    expect(data.recall).toContain(RECALL_NOTE_HEADER);
  });

  it("drops the prepared main request on a split route", async () => {
    const world = await boot();
    world.answer = split([{ bot: "school", text: HOMEWORK, topic: "history essay", reason: "school work" }]);
    const sent = await send(world, "msg-split", HOMEWORK);
    await settleRouting();
    await untilDone(world.db, sent.turn);
    expect(world.routeCalls).toBe(1);
    expect(world.turns()).toHaveLength(0);
    const row = world.db.prepare("SELECT data FROM messages WHERE id = ?").get("msg-split") ?? {};
    expect((JSON.parse(text(row, "data")) as { recall?: string }).recall).toBeUndefined();
  });

  it("sends nothing when the person stops during routing", async () => {
    const world = await boot();
    world.answer = '{"route":"keep"}';
    world.holdRoute = true;
    const sent = await send(world, "msg-stop", "Quick question about the parser.");
    await untilRoute(world);
    ok<"conversation.stop">(await world.a.call("conversation.stop", { conversation: world.dev, key: "k-stop-route" }));
    world.releaseRoute();
    await settleRouting();
    await pause(60);
    expect(world.routeCalls).toBe(1);
    expect(world.turns()).toHaveLength(0);
    expect(text(world.db.prepare("SELECT status FROM turns WHERE id = ?").get(sent.turn) ?? {}, "status")).toBe("stopped");
    const msg = world.db.prepare("SELECT data FROM messages WHERE id = ?").get("msg-stop") ?? {};
    expect((JSON.parse(text(msg, "data")) as { recall?: string }).recall).toBeUndefined();
  });
});

describe("parseRoute", () => {
  const live = new Set(["school"]);

  it("reads a split that covers the message", () => {
    const answer = 'Sure: {"route":"split","parts":[{"bot":"school","text":"Essay help?","topic":"essay","reason":"school"}]}';
    expect(parseRoute(answer, "Essay help?", live)).toEqual({
      kind: "split",
      parts: [{ target: "school", text: "Essay help?", topic: "essay", reason: "school" }],
      recommend: "hand",
      confident: true,
    });
  });

  it("reads the recommendation and the confidence of the check", () => {
    const answer = (extra: Record<string, unknown>) =>
      JSON.stringify({ route: "split", parts: [{ bot: "school", text: "Essay help?", topic: "essay", reason: "" }], ...extra });
    expect(parseRoute(answer({ recommend: "keep", confidence: "low" }), "Essay help?", live)).toMatchObject({ recommend: "keep", confident: false });
    expect(parseRoute(answer({ recommend: "hand", confidence: "high" }), "Essay help?", live)).toMatchObject({ recommend: "hand", confident: true });
    expect(parseRoute(answer({ recommend: "later" }), "Essay help?", live)).toMatchObject({ recommend: "hand" });
  });

  it("keeps a message whose parts do not cover it, name a bot that is not live, or stay with the bot", () => {
    const part = (bot: string, value: string) => ({ bot, text: value, topic: "t", reason: "r" });
    const answer = (parts: unknown[]) => JSON.stringify({ route: "split", parts });
    expect(parseRoute(answer([part("school", "Essay")]), "Essay and the parser", live)).toEqual({ kind: "keep" });
    expect(parseRoute(answer([part("ghost", "Essay")]), "Essay", live)).toEqual({ kind: "keep" });
    expect(parseRoute(answer([part("self", "Essay")]), "Essay", live)).toEqual({ kind: "keep" });
    expect(parseRoute(answer([part("school", "Not in it")]), "Essay", live)).toEqual({ kind: "keep" });
    expect(parseRoute('{"route":"keep"}', "Essay", live)).toEqual({ kind: "keep" });
  });

  it("orders parts as they appear in the message", () => {
    const answer = JSON.stringify({
      route: "split",
      parts: [
        { bot: "school", text: "B part.", topic: "b", reason: "" },
        { bot: "self", text: "A part.", topic: "a", reason: "" },
      ],
    });
    const route = parseRoute(answer, "A part. B part.", live);
    expect(route.kind === "split" ? route.parts.map((item) => item.target) : []).toEqual(["self", "school"]);
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly home: string;
  readonly a: TestClient;
  readonly dev: string;
  readonly school: string;
  readonly captured: ModelRequest[];
  answer: string;
  holdSchool: boolean;
  routeCalls: number;
  holdRoute: boolean;
  releaseRoute(): void;
  turns(): ModelRequest[];
}

function split(parts: { bot: string; text: string; topic: string; reason: string }[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ route: "split", parts, ...extra });
}

interface Clock {
  at: number;
}

async function boot(clock?: Clock): Promise<World> {
  const captured: ModelRequest[] = [];
  const { home, dataDir } = tempHome();
  const world = { captured, answer: '{"route":"keep"}', holdSchool: false, routeCalls: 0, holdRoute: false, releaseRoute: () => undefined } as {
    captured: ModelRequest[];
    answer: string;
    holdSchool: boolean;
    routeCalls: number;
    holdRoute: boolean;
    releaseRoute(): void;
  };
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    ...(clock === undefined ? {} : { now: () => new Date(clock.at) }),
    loadProvider: () => Promise.resolve({ provider: provider(world), account: account() }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  for (const bot of [
    { id: "dev", name: "Dev", model: "dev-model" },
    { id: "school", name: "School", model: "school-model" },
  ]) {
    await callMethod(daemon.socketPath, "bot.create", { id: bot.id, name: bot.name, chain: [{ account: "acct-1", model: bot.model }] });
  }
  await callMethod(daemon.socketPath, "settings.update", {
    key: "k-fast",
    task: { tier: "fast", model: { account: "acct-1", model: "fast-model" } },
  });
  const a = await TestClient.connect(daemon.port);
  clients.push(a);
  const first = await pair(daemon, home, dataDir);
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  const list = ok<"bot.list">(await a.call("bot.list", {}));
  const main = (bot: string): string => {
    const found = list.conversations.find((item) => item.kind === "main" && item.bot === bot);
    if (found === undefined) throw new Error(`no main for ${bot}`);
    return found.id;
  };
  return Object.assign(world, {
    daemon,
    db,
    dataDir,
    home,
    a,
    dev: main("dev"),
    school: main("school"),
    turns: () => captured.filter((request) => request.model !== "fast-model"),
  });
}

async function send(world: World, id: string, body: string): Promise<Result<"conversation.send">> {
  const params: Params<"conversation.send"> = { conversation: world.dev, id, text: body };
  return ok<"conversation.send">(await world.a.call("conversation.send", params));
}

async function pair(daemon: RunningDaemon, home: string, dataDir: string): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", "Box one"], { env: { MARU_HOME: dataDir }, home });
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
  const key = newKey();
  const response = await pairOver(daemon.port, code, key);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

async function read(client: TestClient, conversationId: string): Promise<Result<"conversation.read">> {
  return ok<"conversation.read">(await client.call("conversation.read", { conversation: conversationId }));
}

function routeRow(page: Result<"conversation.read">): Extract<Result<"conversation.read">["messages"][number], { kind: "event" }> {
  const row = page.messages.find((item) => item.kind === "event" && item.type === "handoff-route");
  if (row === undefined || row.kind !== "event") throw new Error("no hand-off row");
  return row;
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function frameError(frame: ResponseFrame): string {
  return frame.ok ? "ok" : frame.error.code;
}

async function untilRoute(world: World): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (world.routeCalls === 1) return;
    await pause(5);
  }
  throw new Error("the route check did not start");
}

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (isDone(db, id)) return;
    await pause(5);
  }
  throw new Error(`turn ${id} did not finish`);
}

async function untilQuiet(db: DatabaseSync): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    await settleRouting();
    const row = db.prepare("SELECT count(*) AS n FROM turns WHERE status = 'running'").get();
    if (row !== undefined && int(row, "n") === 0) return;
    await pause(10);
  }
  throw new Error("turns did not finish");
}

async function untilHeld(world: World): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (world.captured.some((request) => request.model === "school-model")) return;
    await pause(5);
  }
  throw new Error("the school turn did not start");
}

function isDone(db: DatabaseSync, id: string): boolean {
  const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(id);
  return row !== undefined && text(row, "status") === "done";
}

function countType(db: DatabaseSync, type: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM messages WHERE json_extract(data, '$.type') = ?").get(type);
  return row === undefined ? 0 : int(row, "n");
}

function choices(db: DatabaseSync): { topic: string; target: string; choice: string }[] {
  return db
    .prepare("SELECT topic, target, choice FROM handoff_choices ORDER BY created_at DESC, rowid DESC")
    .all()
    .map((row) => ({ topic: text(row, "topic"), target: text(row, "target"), choice: text(row, "choice") }));
}

function routePrompt(world: World): string {
  const request = world.captured.filter((item) => item.model === "fast-model").at(-1);
  return request === undefined ? "" : request.messages.map((message) => ("text" in message ? message.text : "")).join("\n");
}

function blob(request: ModelRequest | undefined): string {
  if (request === undefined) return "";
  return request.messages.map((message) => ("text" in message ? message.text : "")).join("\n");
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function provider(world: {
  answer: string;
  holdSchool: boolean;
  routeCalls: number;
  holdRoute: boolean;
  releaseRoute(): void;
  captured: ModelRequest[];
}): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      world.captured.push(request);
      if (request.model === "fast-model") {
        world.routeCalls += 1;
        const reply = world.answer;
        if (world.holdRoute) {
          return events(new Promise<ModelEvent[]>((resolve) => {
            world.releaseRoute = () => {
              resolve([{ type: "text", text: reply }, { type: "usage", input: 450, output: 60, cacheRead: 0, cacheWrite: 0 }, done("end")]);
            };
          }));
        }
        return events(Promise.resolve([{ type: "text", text: reply }, { type: "usage", input: 450, output: 60, cacheRead: 0, cacheWrite: 0 }, done("end")]));
      }
      if (request.model === "school-model" && world.holdSchool) return held(request.signal);
      return events(Promise.resolve(modelReply("ok")));
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function held(signal: AbortSignal | undefined): AsyncIterable<ModelEvent> {
  return events(
    new Promise<ModelEvent[]>((resolve) => {
      signal?.addEventListener("abort", () => {
        resolve([done("error")]);
      });
    }),
  );
}

function account(): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
}

function modelReply(body: string): ModelEvent[] {
  return [{ type: "text", text: body }, done("end")];
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: Promise<ModelEvent[]>): AsyncIterable<ModelEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const value of await list) yield value;
    },
  };
}
