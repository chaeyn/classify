import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DaemonError } from "../daemon/errors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { writeMemoryText } from "../bots/files.js";
import { openDatabase } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { teamMemoryFolder } from "../permissions/paths.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];
const releases: Array<(events: ModelEvent[]) => void> = [];

afterEach(async () => {
  for (const release of releases.splice(0)) release(reply("released"));
  setToolRunner(unavailableTool);
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("workers", () => {
  it("keeps each bot's worker on the conversation that started it", async () => {
    const world = await boot("hold");
    const sentA = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversationA, id: "msg-a", text: "from a" }),
    );
    const tokenA = await untilToken(sentA.turn);
    await untilCaptured(world.captured, 1);
    const envA = tokenEnv(world, tokenA);
    const startedA = await callMethod(
      world.daemon.socketPath,
      "worker.start",
      { id: "wrk-a", title: "Alpha", kind: "cloud-agent", prompt: "do a" },
      undefined,
      envA,
    );
    expect(startedA).toMatchObject({
      id: "wrk-a",
      bot: "bot-1",
      conversation: world.conversationA,
      turn: sentA.turn,
      status: "running",
      seen: true,
      capabilities: ["steer", "stop", "rerun"],
    });
    const replay = await callMethod(
      world.daemon.socketPath,
      "worker.start",
      { id: "wrk-a", title: "Other", kind: "other", prompt: "again" },
      undefined,
      envA,
    );
    expect(replay.title).toBe("Alpha");

    const sentB = ok<"conversation.send">(
      await world.b.call("conversation.send", { conversation: world.conversationB, id: "msg-b", text: "from b" }),
    );
    const tokenB = await untilToken(sentB.turn);
    await untilCaptured(world.captured, 2);
    const envB = tokenEnv(world, tokenB);
    const crossed = await refusal(() =>
      callMethod(
        world.daemon.socketPath,
        "worker.start",
        { id: "wrk-a", title: "Stolen", kind: "other", prompt: "no" },
        undefined,
        envB,
      ),
    );
    expect(crossed).toEqual({ code: "forbidden", message: "a bot can only use its own workers" });
    const startedB = await callMethod(
      world.daemon.socketPath,
      "worker.start",
      { id: "wrk-b", title: "Beta", kind: "terminal", prompt: "do b" },
      undefined,
      envB,
    );
    expect(startedB.bot).toBe("bot-2");
    expect(startedB.conversation).toBe(world.conversationB);

    expect((await callMethod(world.daemon.socketPath, "worker.list", {}, undefined, envA)).workers.map((worker) => worker.id)).toEqual([
      "wrk-a",
    ]);
    expect(
      await refusal(() => callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-2" }, undefined, envA)),
    ).toEqual({ code: "forbidden", message: "a bot can only use its own workers" });
    expect(
      await refusal(() => callMethod(world.daemon.socketPath, "worker.list", { team: "team-1" }, undefined, envA)),
    ).toEqual({ code: "forbidden", message: "a bot can only use its own workers" });
    expect(
      await refusal(() =>
        callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-b", key: "k-steer-cross", text: "no" }, undefined, envA),
      ),
    ).toEqual({ code: "forbidden", message: "a bot can only use its own workers" });
    expect(
      await refusal(() =>
        callMethod(world.daemon.socketPath, "worker.finish", { id: "wrk-b", key: "k-finish-cross", status: "done" }, undefined, envA),
      ),
    ).toEqual({ code: "forbidden", message: "a bot can only use its own workers" });

    const listedA = ok<"worker.list">(await world.a.call("worker.list", { bot: "bot-1" }));
    const listedB = ok<"worker.list">(await world.b.call("worker.list", { bot: "bot-2" }));
    expect(listedA.workers.map((worker) => worker.id)).toEqual(["wrk-a"]);
    expect(listedB.workers.map((worker) => worker.id)).toEqual(["wrk-b"]);

    const pageA = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversationA }));
    expect(pageA.messages.map((message) => message.kind)).toEqual(["user", "step"]);
    const stepA = pageA.messages[1];
    if (stepA?.kind !== "step") throw new Error("no step");
    expect(stepA).toMatchObject({ tool: "worker", status: "done", summary: "Started Worker", worker: "wrk-a" });
    expect(pageA.messages.filter((message) => message.kind === "step")).toHaveLength(1);
    const stored = world.db.prepare("SELECT data FROM messages WHERE id = ?").get(stepA.id);
    if (stored === undefined) throw new Error("no stored step");
    expect(JSON.parse(text(stored, "data"))).toMatchObject({ status: "done", result: "wrk-a", worker: "wrk-a" });
    const pageB = ok<"conversation.read">(await world.b.call("conversation.read", { conversation: world.conversationB }));
    expect(pageB.messages.map((message) => message.kind)).toEqual(["user", "step"]);
    expect(pageB.messages[1]).toMatchObject({ kind: "step", worker: "wrk-b" });

    await callMethod(world.daemon.socketPath, "worker.finish", { id: "wrk-a", key: "k-finish-a", status: "done" }, undefined, envA);
    await callMethod(world.daemon.socketPath, "worker.finish", { id: "wrk-b", key: "k-finish-b", status: "cancelled" }, undefined, envB);
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-a" && event.data.status === "done");
    await world.b.waitFor((event) => event.event === "worker" && event.data.id === "wrk-b" && event.data.status === "cancelled");
    const doneA = world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-a" && event.data.status === "done");
    expect(doneA).toHaveLength(1);
    expect(turnIds(world.db, world.conversationA, "worker")).toHaveLength(1);
    expect(turnIds(world.db, world.conversationB, "worker")).toHaveLength(1);
    await callMethod(world.daemon.socketPath, "worker.finish", { id: "wrk-a", key: "k-finish-a2", status: "done" }, undefined, envA);
    await pause(50);
    expect(world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-a" && event.data.status === "done")).toHaveLength(1);
    expect(turnIds(world.db, world.conversationA, "worker")).toHaveLength(1);

    expect(world.a.events.filter((event) => event.event === "notice")).toEqual([]);
    expect(world.b.events.filter((event) => event.event === "notice")).toEqual([]);

    if (releases.length < 2) throw new Error("the user turns were not held");
    releases[0]?.(reply("answer a"));
    releases[1]?.(reply("answer b"));
    await untilDone(world.db, sentA.turn);
    await untilDone(world.db, sentB.turn);
    await untilCaptured(world.captured, 4);
    const requestA = world.captured.find((request) => blob(request).includes("Worker wrk-a done. Alpha"));
    const requestB = world.captured.find((request) => blob(request).includes("Worker wrk-b cancelled. Beta"));
    if (requestA === undefined || requestB === undefined) throw new Error("a worker turn did not reach the provider");
    expect(blob(requestA)).not.toContain("wrk-b");
    expect(blob(requestB)).not.toContain("wrk-a");
    for (const release of releases.slice(2)) release(reply("worker done"));
    const workerTurnA = turnIds(world.db, world.conversationA, "worker")[0];
    const workerTurnB = turnIds(world.db, world.conversationB, "worker")[0];
    if (workerTurnA === undefined || workerTurnB === undefined) throw new Error("missing worker turn");
    await untilDone(world.db, workerTurnA);
    await untilDone(world.db, workerTurnB);
    expect(turnIds(world.db, world.conversationA, "worker")).toEqual([workerTurnA]);
    expect(turnIds(world.db, world.conversationB, "worker")).toEqual([workerTurnB]);
  });

  it("refuses a start or a list that names no bot", async () => {
    const world = await boot("open");
    expect(await refused(world.a.call("worker.start", { id: "wrk-x", title: "T", kind: "other", prompt: "p" }))).toEqual({
      code: "invalid_params",
      message: "a start needs a bot",
    });
    expect(await refused(world.a.call("worker.list", {}))).toEqual({
      code: "invalid_params",
      message: "worker.list needs a bot",
    });
    expect(await refused(world.a.call("worker.list", { bot: "bot-missing" }))).toEqual({
      code: "not_found",
      message: "no bot bot-missing",
    });
    expect(
      await refused(
        world.a.call("worker.start", {
          id: "wrk-cross",
          bot: "bot-1",
          conversation: world.conversationB,
          title: "T",
          kind: "other",
          prompt: "p",
        }),
      ),
    ).toEqual({ code: "invalid_params", message: "that conversation belongs to another bot" });
    const cli = await run(["worker", "start", "--title", "T", "--kind", "other", "--prompt", "p"], {
      env: { MARU_HOME: world.dataDir },
      home: world.home,
    });
    expect(cli).toEqual({ exitCode: 1, stdout: "", stderr: "classify: a start needs a bot\n" });
  });

  it("moves status once per change and starts one end turn", async () => {
    const world = await boot("open");
    const started = ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-move",
        bot: "bot-1",
        title: "Move",
        kind: "local-agent",
        prompt: "go",
        engine: "recorded-only",
      }),
    );
    expect(started).toMatchObject({
      status: "running",
      engine: "recorded-only",
      turn: null,
      seen: true,
      capabilities: ["steer", "stop", "rerun", "terminal"],
    });
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-move" && event.data.status === "running");
    const updated = ok<"worker.update">(
      await world.a.call("worker.update", { id: "wrk-move", key: "k-upd", status: "waiting", progress: "halfway" }),
    );
    expect(updated).toMatchObject({ status: "waiting", progress: "halfway", seen: true });
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-move" && event.data.status === "waiting");
    const same = ok<"worker.update">(
      await world.a.call("worker.update", { id: "wrk-move", key: "k-upd-2", status: "waiting", progress: "halfway" }),
    );
    expect(same.updatedAt).toBe(updated.updatedAt);
    await pause(50);
    expect(world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-move" && event.data.status === "waiting")).toHaveLength(1);

    const finished = ok<"worker.finish">(
      await world.a.call("worker.finish", { id: "wrk-move", key: "k-fin", status: "done" }),
    );
    expect(finished).toMatchObject({ status: "done", seen: false });
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-move" && event.data.status === "done");
    const turns = turnIds(world.db, world.conversationA, "worker");
    expect(turns).toHaveLength(1);
    const turn = turns[0];
    if (turn === undefined) throw new Error("no worker turn");
    await untilDone(world.db, turn);
    ok<"worker.finish">(await world.a.call("worker.finish", { id: "wrk-move", key: "k-fin-2", status: "done" }));
    await pause(50);
    expect(turnIds(world.db, world.conversationA, "worker")).toEqual([turn]);
    expect(world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-move" && event.data.status === "done")).toHaveLength(1);

    const failed = ok<"worker.finish">(
      await world.a.call("worker.finish", { id: "wrk-move", key: "k-fail", status: "failed" }),
    );
    expect(failed.seen).toBe(false);
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-move" && event.data.status === "failed");
    await pause(50);
    expect(world.a.events.filter((event) => event.event === "notice")).toEqual([]);
    expect(turnIds(world.db, world.conversationA, "worker")).toEqual([turn]);

    const hiddenAt = new Date(Date.parse(failed.updatedAt) + 1).toISOString();
    const hidden = ok<"worker.list">(await world.a.call("worker.list", { bot: "bot-1", finishedBefore: hiddenAt }));
    expect(hidden.workers.map((worker) => worker.id)).not.toContain("wrk-move");
  });

  it("delivers steer and stop through the inbox and keeps a finished worker unseen", async () => {
    const world = await boot("open");
    const cloud = ok<"worker.start">(
      await world.a.call("worker.start", { id: "wrk-cloud", bot: "bot-1", title: "Cloud", kind: "cloud-agent", prompt: "review" }),
    );
    expect(cloud.capabilities).toEqual(["steer", "stop", "rerun"]);
    const before = world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-cloud").length;
    ok<"worker.steer">(await world.a.call("worker.steer", { id: "wrk-cloud", key: "k-steer", text: "narrow it" }));
    await pause(50);
    expect(world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-cloud")).toHaveLength(before);
    ok<"worker.stop">(await world.a.call("worker.stop", { id: "wrk-cloud", key: "k-stop" }));
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-cloud" && event.data.stopRequested);
    expect(world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-cloud")).toHaveLength(before + 1);
    const stopped = ok<"worker.list">(await world.a.call("worker.list", { bot: "bot-1" }));
    expect(stopped.workers[0]).toMatchObject({ id: "wrk-cloud", status: "running", stopRequested: true });
    expect(ok<"worker.inbox">(await world.a.call("worker.inbox", { id: "wrk-cloud" })).requests).toEqual([
      { kind: "steer", text: "narrow it" },
      { kind: "stop" },
    ]);
    expect(ok<"worker.inbox">(await world.a.call("worker.inbox", { id: "wrk-cloud" })).requests).toEqual([]);
    const afterStop = world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-cloud").length;
    ok<"worker.stop">(await world.a.call("worker.stop", { id: "wrk-cloud", key: "k-stop-2" }));
    await pause(50);
    expect(world.a.events.filter((event) => event.event === "worker" && event.data.id === "wrk-cloud")).toHaveLength(afterStop);
    expect(ok<"worker.inbox">(await world.a.call("worker.inbox", { id: "wrk-cloud" })).requests).toEqual([{ kind: "stop" }]);

    const other = ok<"worker.start">(
      await world.a.call("worker.start", { id: "wrk-other", bot: "bot-1", title: "Other", kind: "other", prompt: "note" }),
    );
    expect(other.capabilities).toEqual(["stop"]);
    expect(await refused(world.a.call("worker.steer", { id: "wrk-other", key: "k-no", text: "no" }))).toEqual({
      code: "forbidden",
      message: "this worker cannot steer",
    });

    const finished = ok<"worker.finish">(
      await world.a.call("worker.finish", { id: "wrk-cloud", key: "k-cloud-fin", status: "done" }),
    );
    expect(finished).toMatchObject({ status: "cancelled", seen: true });
    await pause(50);
    expect(turnIds(world.db, world.conversationA, "worker")).toEqual([]);
    const rerun = ok<"worker.rerun">(await world.a.call("worker.rerun", { id: "wrk-cloud", key: "k-rerun" }));
    expect(rerun).toMatchObject({ id: "wrk-cloud", status: "running", seen: true, stopRequested: false, bot: "bot-1" });
    await pause(50);
    expect(turnIds(world.db, world.conversationA, "worker")).toEqual([]);
    expect(ok<"worker.inbox">(await world.a.call("worker.inbox", { id: "wrk-cloud" })).requests).toEqual([{ kind: "rerun" }]);

    ok<"worker.finish">(await world.a.call("worker.finish", { id: "wrk-other", key: "k-other-fin", status: "done" }));
    const otherTurn = turnIds(world.db, world.conversationA, "worker")[0];
    if (otherTurn === undefined) throw new Error("no worker turn");
    await untilDone(world.db, otherTurn);
    expect(ok<"worker.list">(await world.a.call("worker.list", { bot: "bot-1" })).workers.find((worker) => worker.id === "wrk-other")?.seen).toBe(
      false,
    );
    const dismissed = ok<"worker.dismiss">(await world.a.call("worker.dismiss", { id: "wrk-other", key: "k-dismiss" }));
    expect(dismissed.seen).toBe(true);
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-other" && event.data.seen);

    ok<"worker.finish">(await world.a.call("worker.finish", { id: "wrk-cloud", key: "k-cloud-fin-2", status: "done" }));
    expect(ok<"worker.list">(await world.a.call("worker.list", { bot: "bot-1" })).workers.find((worker) => worker.id === "wrk-cloud")?.seen).toBe(
      false,
    );
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversationA, id: "msg-next", text: "next" }),
    );
    await untilDone(world.db, latestTurn(world.db, world.conversationA));
    expect(ok<"worker.list">(await world.a.call("worker.list", { bot: "bot-1" })).workers.find((worker) => worker.id === "wrk-cloud")?.seen).toBe(
      true,
    );
  });

  it("keeps the line that wakes the owner bot out of the chat and out of unread", async () => {
    const world = await boot("open");
    ok<"worker.start">(
      await world.a.call("worker.start", { id: "wrk-row", bot: "bot-1", title: "Row", kind: "cloud-agent", prompt: "work" }),
    );
    ok<"worker.finish">(await world.a.call("worker.finish", { id: "wrk-row", key: "k-row-fin", status: "done" }));
    const turn = turnIds(world.db, world.conversationA, "worker")[0];
    if (turn === undefined) throw new Error("no worker turn");
    await untilDone(world.db, turn);
    const prompt = world.db.prepare("SELECT prompt FROM turns WHERE id = ?").get(turn);
    expect(prompt === undefined ? null : textOrNull(prompt, "prompt")).toBe("Worker wrk-row done. Row");
    const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversationA }));
    expect(page.messages.map((message) => message.kind)).toEqual(["step"]);
    expect(page.messages.some((message) => message.kind !== "step" && message.text.includes("wrk-row"))).toBe(false);
    const unread = world.db.prepare("SELECT unread_count FROM conversations WHERE id = ?").get(world.conversationA)?.["unread_count"];
    expect(unread).toBe(0);
    expect(world.a.events.some((event) => event.event === "notice")).toBe(false);
  });

  it("ends a Worker stopped on purpose quietly: no notice and no end turn", async () => {
    const world = await boot("open");
    ok<"worker.start">(
      await world.a.call("worker.start", { id: "wrk-quiet", bot: "bot-1", title: "Quiet", kind: "cloud-agent", prompt: "work" }),
    );
    ok<"worker.stop">(await world.a.call("worker.stop", { id: "wrk-quiet", key: "k-quiet-stop" }));
    const ended = ok<"worker.update">(
      await world.a.call("worker.update", { id: "wrk-quiet", key: "k-quiet-end", status: "cancelled" }),
    );
    expect(ended).toMatchObject({ status: "cancelled", seen: true });
    await pause(50);
    expect(world.a.events.some((event) => event.event === "notice" && event.data.text.includes("wrk-quiet"))).toBe(false);
    expect(turnIds(world.db, world.conversationA, "worker")).toEqual([]);
  });

  it("sends no notice, and wakes the owner bot once on a failure or a cancellation", async () => {
    const world = await boot("open");
    ok<"worker.start">(
      await world.a.call("worker.start", { id: "wrk-ask", bot: "bot-1", title: "Ask", kind: "pr", prompt: "check" }),
    );
    const asked = ok<"worker.update">(
      await world.a.call("worker.update", { id: "wrk-ask", key: "k-ask", status: "needs-input" }),
    );
    expect(asked.seen).toBe(true);
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-ask" && event.data.status === "needs-input");
    expect(turnIds(world.db, world.conversationA, "worker")).toEqual([]);
    const cancelled = ok<"worker.update">(
      await world.a.call("worker.update", { id: "wrk-ask", key: "k-cancel", status: "cancelled" }),
    );
    expect(cancelled.seen).toBe(false);
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-ask" && event.data.status === "cancelled");
    const turns = turnIds(world.db, world.conversationA, "worker");
    expect(turns).toHaveLength(1);
    const turn = turns[0];
    if (turn === undefined) throw new Error("no worker turn");
    await untilDone(world.db, turn);

    ok<"worker.start">(
      await world.a.call("worker.start", { id: "wrk-bad", bot: "bot-1", title: "Bad", kind: "ci", prompt: "build" }),
    );
    ok<"worker.update">(await world.a.call("worker.update", { id: "wrk-bad", key: "k-bad", status: "failed" }));
    await world.a.waitFor((event) => event.event === "worker" && event.data.id === "wrk-bad" && event.data.status === "failed");
    expect(turnIds(world.db, world.conversationA, "worker")).toHaveLength(2);

    const before = world.a.events.filter((event) => event.event === "notice").length;
    const stale = ok<"worker.update">(
      await world.a.call("worker.update", { id: "wrk-bad", key: "k-stale", status: "stale" }),
    );
    expect(stale.seen).toBe(false);
    await pause(50);
    expect(world.a.events.filter((event) => event.event === "notice")).toHaveLength(before);
    expect(turnIds(world.db, world.conversationA, "worker")).toHaveLength(2);
    const failedTurn = turnIds(world.db, world.conversationA, "worker").find((id) => id !== turn);
    if (failedTurn === undefined) throw new Error("no failed turn");
    await untilDone(world.db, failedTurn);
    expect(world.a.events.filter((event) => event.event === "notice")).toEqual([]);
  });

  it("lists every member's Workers for a team and marks seat finishes seen on send", async () => {
    const world = await boot("open");
    const bot3 = ok<"bot.create">(await world.a.call("bot.create", { id: "bot-3", name: "Scout" }));
    const botOutside = ok<"bot.create">(await world.a.call("bot.create", { id: "bot-4", name: "Solo" }));
    const team = ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-1",
        title: "Launch team",
        coordinator: "bot-1",
        members: ["bot-1", "bot-2", bot3.id],
      }),
    );

    ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-lead",
        bot: "bot-1",
        conversation: team.id,
        title: "Leader task",
        kind: "cloud-agent",
        prompt: "lead work",
      }),
    );
    ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-m2",
        bot: "bot-2",
        title: "Member two task",
        kind: "cloud-agent",
        prompt: "m2 work",
      }),
    );
    ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-m3",
        bot: bot3.id,
        title: "Member three task",
        kind: "cloud-agent",
        prompt: "m3 work",
      }),
    );
    ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-outside",
        bot: botOutside.id,
        title: "Outside task",
        kind: "cloud-agent",
        prompt: "outside work",
      }),
    );

    const listed = ok<"worker.list">(await world.a.call("worker.list", { team: team.id }));
    expect(listed.workers.map((worker) => worker.id).sort()).toEqual(["wrk-lead", "wrk-m2", "wrk-m3"]);

    const cliListed = await run(["worker", "ls", "--team", team.id], {
      env: { MARU_HOME: world.dataDir },
      home: world.home,
    });
    expect(cliListed.exitCode).toBe(0);
    expect(cliListed.stdout).toContain("wrk-lead");
    expect(cliListed.stdout).toContain("wrk-m2");
    expect(cliListed.stdout).toContain("wrk-m3");
    expect(cliListed.stdout).not.toContain("wrk-outside");

    expect(await refused(world.a.call("worker.list", { bot: "bot-1", team: team.id }))).toEqual({
      code: "invalid_params",
      message: "worker.list takes bot or team, not both",
    });
    expect(await refused(world.a.call("worker.list", { team: world.conversationA }))).toEqual({
      code: "not_found",
      message: `no team ${world.conversationA}`,
    });
    expect(await refused(world.a.call("worker.list", { team: "team-missing" }))).toEqual({
      code: "not_found",
      message: "no team team-missing",
    });

    ok<"worker.finish">(await world.a.call("worker.finish", { id: "wrk-m2", key: "k-m2-done", status: "done" }));
    const futureCutoff = new Date(Date.now() + 60_000).toISOString();
    const filtered = ok<"worker.list">(
      await world.a.call("worker.list", { team: team.id, finishedBefore: futureCutoff }),
    );
    expect(filtered.workers.map((worker) => worker.id).sort()).toEqual(["wrk-lead", "wrk-m3"]);

    const seatId = team.seats?.find((seat) => seat.bot === "bot-2")?.conversation;
    if (seatId === undefined) throw new Error("no seat for bot-2");
    ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-seat",
        bot: "bot-2",
        conversation: seatId,
        title: "Seat task",
        kind: "cloud-agent",
        prompt: "seat work",
        status: "done",
      }),
    );
    expect(
      ok<"worker.list">(await world.a.call("worker.list", { team: team.id })).workers.find(
        (worker) => worker.id === "wrk-seat",
      )?.seen,
    ).toBe(false);
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: team.id, id: "msg-team-seen", text: "status update" }),
    );
    await untilDone(world.db, latestTurn(world.db, team.id));
    expect(
      ok<"worker.list">(await world.a.call("worker.list", { team: team.id })).workers.find(
        (worker) => worker.id === "wrk-seat",
      )?.seen,
    ).toBe(true);
  });

  it("adds a team's active rules to Workers started from its team conversation or seat", async () => {
    const world = await boot("open");
    const team = ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-rules",
        title: "Rules team",
        coordinator: "bot-1",
        members: ["bot-1", "bot-2"],
      }),
    );
    const rules = "- Commit once per step (as of 2026-12-22)\n- Run the affected checks (as of 2026-12-22)\n";
    if (!writeMemoryText(teamMemoryFolder(world.dataDir, team.id), "facts.md", rules)) throw new Error("team rules not written");

    const fromTeam = ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-team-rules",
        bot: "bot-1",
        conversation: team.id,
        title: "Team task",
        kind: "cloud-agent",
        prompt: "Ship the fix",
      }),
    );
    expect(fromTeam.prompt).toContain("# Team rules");
    expect(fromTeam.prompt).toContain("- Commit once per step (as of 2026-12-22)");
    expect(fromTeam.prompt).toContain("- Run the affected checks (as of 2026-12-22)");
    expect(fromTeam.prompt.endsWith("Ship the fix")).toBe(true);

    const seat = team.seats?.find((entry) => entry.bot === "bot-2")?.conversation;
    if (seat === undefined) throw new Error("no seat for bot-2");
    const fromSeat = ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-seat-rules",
        bot: "bot-2",
        conversation: seat,
        title: "Seat task",
        kind: "cloud-agent",
        prompt: "Seat work",
      }),
    );
    expect(fromSeat.prompt).toContain("# Team rules");
    expect(fromSeat.prompt).toContain("- Commit once per step (as of 2026-12-22)");
    expect(fromSeat.prompt.endsWith("Seat work")).toBe(true);

    const omitted = ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-no-rules",
        bot: "bot-1",
        conversation: team.id,
        title: "No rules task",
        kind: "cloud-agent",
        prompt: "Keep this prompt bare",
        withoutTeamRules: true,
      }),
    );
    expect(omitted.prompt).toBe("Keep this prompt bare");

    const fromMain = ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-main-rules",
        bot: "bot-1",
        title: "Main task",
        kind: "cloud-agent",
        prompt: "Main work",
      }),
    );
    expect(fromMain.prompt).toBe("Main work");

    const fresh = ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-fresh",
        title: "Fresh team",
        coordinator: "bot-1",
        members: ["bot-1", "bot-2"],
      }),
    );
    const freshWorker = ok<"worker.start">(
      await world.a.call("worker.start", {
        id: "wrk-fresh-rules",
        bot: "bot-1",
        conversation: fresh.id,
        title: "Fresh task",
        kind: "cloud-agent",
        prompt: "Fresh work",
      }),
    );
    expect(freshWorker.prompt).toBe("Fresh work");
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly a: TestClient;
  readonly b: TestClient;
  readonly conversationA: string;
  readonly conversationB: string;
  readonly captured: ModelRequest[];
}

async function boot(mode: "hold" | "open"): Promise<World> {
  const { home, dataDir } = tempHome();
  const captured: ModelRequest[] = [];
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: mode === "hold" ? holding(captured) : open(captured), account: account() }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  await callMethod(daemon.socketPath, "bot.create", {
    id: "bot-1",
    name: "Bot",
    chain: [{ account: "acct-1", model: "model-a" }],
  });
  await callMethod(daemon.socketPath, "bot.create", {
    id: "bot-2",
    name: "Other",
    chain: [{ account: "acct-1", model: "model-a" }],
  });
  const a = await connect(daemon.port);
  const b = await connect(daemon.port);
  const first = await pair(daemon, home, dataDir, "Box one");
  const second = await pair(daemon, home, dataDir, "Box two");
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  expect((await b.hello(second.id, second.key, null)).ok).toBe(true);
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const conversationA = listed.conversations.find((item) => item.bot === "bot-1" && item.kind === "main")?.id;
  const conversationB = listed.conversations.find((item) => item.bot === "bot-2" && item.kind === "main")?.id;
  if (conversationA === undefined || conversationB === undefined) throw new Error("no conversation");
  return { daemon, home, dataDir, db, a, b, conversationA, conversationB, captured };
}

function tokenEnv(world: World, token: string): NodeJS.ProcessEnv {
  return { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token };
}

function turnIds(db: DatabaseSync, conversationId: string, trigger: string): string[] {
  return db
    .prepare("SELECT id FROM turns WHERE conversation_id = ? AND trigger = ? ORDER BY rowid")
    .all(conversationId, trigger)
    .map((row) => text(row, "id"));
}

function latestTurn(db: DatabaseSync, conversationId: string): string {
  const row = db.prepare("SELECT id FROM turns WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1").get(conversationId);
  if (row === undefined) throw new Error("no turn");
  return text(row, "id");
}

async function pair(
  daemon: RunningDaemon,
  home: string,
  dataDir: string,
  name: string,
): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  expect(listed.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
  const key = newKey();
  const response = await pairOver(daemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

async function connect(port: number): Promise<TestClient> {
  const client = await TestClient.connect(port);
  clients.push(client);
  return client;
}

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
    if (row !== undefined && text(row, "status") === "done") return;
    await pause(5);
  }
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  const status = row === undefined ? "missing" : text(row, "status");
  const error = row === undefined ? null : textOrNull(row, "error");
  throw new Error(`turn ${id} is ${status}${error === null ? "" : `: ${error}`}`);
}

async function untilToken(turnId: string): Promise<string> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const token = tokenForTurn(turnId);
    if (token !== null) return token;
    await pause(5);
  }
  throw new Error("no turn token");
}

async function untilCaptured(captured: ModelRequest[], count: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (captured.length >= count) return;
    await pause(5);
  }
  throw new Error(`captured ${String(captured.length)}, wanted ${String(count)}`);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

async function refused(frame: Promise<ResponseFrame>): Promise<{ code: string; message: string }> {
  const response = await frame;
  if (response.ok) throw new Error("expected a refusal");
  return response.error;
}

async function refusal(runCall: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await runCall();
  } catch (error) {
    if (error instanceof DaemonError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected a refusal");
}

function blob(request: ModelRequest): string {
  return request.messages.map((message) => message.text).join("\n");
}

function holding(captured: ModelRequest[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      captured.push(request);
      const pending = new Promise<ModelEvent[]>((resolve) => {
        releases.push(resolve);
      });
      return events(pending);
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function open(captured: ModelRequest[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      captured.push(request);
      return events(reply("ok"));
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function account(): ProviderAccount {
  return {
    id: "acct-1",
    provider: "anthropic",
    wire: "messages",
    baseUrl: "https://example.test/v1",
    apiKey: "test-not-a-key",
  };
}

function reply(body: string): ModelEvent[] {
  return [{ type: "text", text: body }, done("end")];
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: ModelEvent[] | Promise<ModelEvent[]>): AsyncIterable<ModelEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const value of await list) yield value;
    },
  };
}
