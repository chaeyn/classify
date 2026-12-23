import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, ResponseFrame, Result, Worker } from "@chaeyn/classify-protocol";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import { bootTmuxWorld, closeTmuxWorlds, killWindow, restartDaemon, tmuxWindows, until, type TmuxWorld } from "./tmux-world.test-util.js";

const LIVE = ["steer", "stop", "rerun", "terminal"];
const WAIT_MS = 20_000;

interface Device {
  readonly id: string;
  readonly key: TestKey;
}

const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await closeTmuxWorlds();
});

describe("Workers end to end with a dummy agent CLI", () => {
  it("starts, steers, stops, and reruns a Worker that a second client watches", async () => {
    const world = await bootTmuxWorld();
    const actor = await connect(world, await pair(world, "Box one"));
    const watcher = await connect(world, await pair(world, "Box two"));
    const conversation = await mainConversation(actor, "bot-1");

    const started = ok<"worker.start">(
      await actor.call("worker.start", {
        id: "wrk-e2e",
        title: "Echo worker",
        kind: "local-agent",
        prompt: "Say hello",
        bot: "bot-1",
        engine: "claude",
        folder: world.work,
      }),
    );
    expect(started).toMatchObject({
      id: "wrk-e2e",
      bot: "bot-1",
      conversation,
      status: "running",
      engine: "claude",
      prompt: "Say hello",
      device: world.primary,
      folder: world.work,
      capabilities: LIVE,
    });
    const firstTarget = started.tmux;
    if (firstTarget === null) throw new Error("no tmux target");
    expect(tmuxWindows(world.runEnv)).toEqual([firstTarget]);
    expect(await seen(watcher, "wrk-e2e", (worker) => worker.status === "running" && worker.tmux === firstTarget)).toMatchObject({ bot: "bot-1" });
    await ready(world, firstTarget);
    expect(await runState(actor, world, firstTarget)).toBe("running");

    expect(ok<"worker.steer">(await actor.call("worker.steer", { id: "wrk-e2e", key: "k-steer-1", text: "follow-up one" }))).toEqual({});
    await until(() => input(world), (lines) => lines.includes("follow-up one"), "the steer to reach the agent");

    expect(ok<"worker.stop">(await watcher.call("worker.stop", { id: "wrk-e2e", key: "k-stop-1" }))).toEqual({});
    await seen(watcher, "wrk-e2e", (worker) => worker.stopRequested && worker.status === "running");
    const cancelled = await seen(watcher, "wrk-e2e", (worker) => worker.status === "cancelled");
    expect(cancelled).toMatchObject({ bot: "bot-1", conversation, capabilities: ["rerun"], seen: true });
    await until(() => tmuxWindows(world.runEnv), (windows) => windows.length === 0, "the window to close");
    expect(await runState(actor, world, firstTarget)).toBe("stopped");
    expect(watcher.events.some((event) => event.event === "notice" && event.data.text === "Worker wrk-e2e cancelled. Echo worker")).toBe(false);

    const rerun = ok<"worker.rerun">(await actor.call("worker.rerun", { id: "wrk-e2e", key: "k-rerun-1" }));
    expect(rerun).toMatchObject({ id: "wrk-e2e", bot: "bot-1", conversation, status: "running", stopRequested: false, capabilities: LIVE });
    const secondTarget = rerun.tmux;
    if (secondTarget === null || secondTarget === firstTarget) throw new Error("the rerun kept the old window");
    expect(tmuxWindows(world.runEnv)).toEqual([secondTarget]);
    await seen(watcher, "wrk-e2e", (worker) => worker.status === "running" && worker.tmux === secondTarget);
    await ready(world, secondTarget);

    ok<"worker.steer">(await actor.call("worker.steer", { id: "wrk-e2e", key: "k-steer-2", text: "quit" }));
    const done = await seen(watcher, "wrk-e2e", (worker) => worker.status === "done");
    expect(done).toMatchObject({ bot: "bot-1", conversation, capabilities: ["rerun"], tmux: secondTarget });
    expect(watcher.events.filter((event) => event.event === "notice" && event.data.text.includes("wrk-e2e"))).toEqual([]);
    expect(input(world)).toEqual(["follow-up one", "quit"]);

    expect(ok<"worker.list">(await actor.call("worker.list", { bot: "bot-1" })).workers.map((worker) => worker.id)).toEqual(["wrk-e2e"]);
    expect(ok<"worker.list">(await actor.call("worker.list", { bot: "bot-2" })).workers).toEqual([]);
    expect(workerTurns(world)).toEqual([conversation]);
  }, 90_000);

  it("keeps a running Worker and its owner across a daemon restart", async () => {
    const world = await bootTmuxWorld();
    const device = await pair(world, "Box one");
    const before = await connect(world, device);
    const conversation = await mainConversation(before, "bot-2");
    const params = { title: "Echo worker", kind: "local-agent", prompt: "Say hello", bot: "bot-2", engine: "claude-code", folder: world.work };
    const kept = ok<"worker.start">(await before.call("worker.start", { ...params, id: "wrk-kept" }));
    const lostFolder = join(world.work, "lost");
    mkdirSync(lostFolder);
    const lost = ok<"worker.start">(await before.call("worker.start", { ...params, id: "wrk-lost", folder: lostFolder }));
    if (kept.tmux === null || lost.tmux === null) throw new Error("no tmux target");
    await ready(world, kept.tmux);
    await ready(world, lost.tmux);
    before.close();

    await world.daemon.close();
    killWindow(world.runEnv, lost.tmux);
    expect(tmuxWindows(world.runEnv)).toEqual([kept.tmux]);
    await restartDaemon(world);

    const after = await connect(world, device);
    const ended = await until(() => find(after, "bot-2", "wrk-lost"), (worker) => worker.status !== "running", "the lost Worker to settle");
    expect(ended).toMatchObject({ status: "done", bot: "bot-2", conversation, capabilities: ["rerun"] });
    const running = await find(after, "bot-2", "wrk-kept");
    expect(running).toMatchObject({
      status: "running",
      bot: "bot-2",
      conversation,
      tmux: kept.tmux,
      device: world.primary,
      folder: world.work,
      capabilities: LIVE,
      startedAt: kept.startedAt,
    });
    expect(ok<"worker.list">(await after.call("worker.list", { bot: "bot-1" })).workers).toEqual([]);
    expect(tmuxWindows(world.runEnv)).toEqual([kept.tmux]);

    ok<"worker.steer">(await after.call("worker.steer", { id: "wrk-kept", key: "k-steer-1", text: "after restart" }));
    await until(() => input(world), (lines) => lines.includes("after restart"), "the steer after the restart");
    ok<"worker.steer">(await after.call("worker.steer", { id: "wrk-kept", key: "k-steer-2", text: "crash" }));
    const failed = await seen(after, "wrk-kept", (worker) => worker.status === "failed");
    expect(failed).toMatchObject({ bot: "bot-2", conversation, capabilities: ["rerun"] });
    expect(workerTurns(world)).toEqual([conversation, conversation]);
  }, 90_000);
});

async function pair(world: TmuxWorld, name: string): Promise<Device> {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: world.dataDir }, home: world.home });
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error("no pairing code");
  const key = newKey();
  const response = await pairOver(world.daemon.port, code, key);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

async function connect(world: TmuxWorld, device: Device): Promise<TestClient> {
  const client = await TestClient.connect(world.daemon.port);
  clients.push(client);
  const hello = await client.hello(device.id, device.key, null);
  if (!hello.ok) throw new Error("hello was refused");
  return client;
}

async function mainConversation(client: TestClient, bot: string): Promise<string> {
  const listed = ok<"bot.list">(await client.call("bot.list", {}));
  const found = listed.conversations.find((item) => item.bot === bot && item.kind === "main");
  if (found === undefined) throw new Error("no main conversation");
  return found.id;
}

async function seen(client: TestClient, id: string, match: (worker: Worker) => boolean): Promise<Worker> {
  const frame = await within(client.waitFor((event) => event.event === "worker" && event.data.id === id && match(event.data)), `a worker event for ${id}`);
  if (frame.event !== "worker") throw new Error("not a worker event");
  return frame.data;
}

async function within<T>(wait: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out waiting for ${what}`));
    }, WAIT_MS);
  });
  try {
    return await Promise.race([wait, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function find(client: TestClient, bot: string, id: string): Promise<Worker> {
  const worker = ok<"worker.list">(await client.call("worker.list", { bot })).workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

async function runState(client: TestClient, world: TmuxWorld, target: string): Promise<string | undefined> {
  const listed = ok<"run.list">(await client.call("run.list", { device: world.primary }));
  return listed.runs.find((item) => item.id === runId(target))?.state;
}

async function ready(world: TmuxWorld, target: string): Promise<void> {
  const log = join(world.dataDir, "runs", runId(target), "tty.log");
  await until(() => (existsSync(log) ? readFileSync(log, "utf8") : ""), (content) => content.includes("ready"), "the agent to be ready");
}

function runId(target: string): string {
  return target.slice(target.indexOf(":") + 1);
}

function input(world: TmuxWorld): string[] {
  const file = join(world.work, "input.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((line) => line !== "");
}

function workerTurns(world: TmuxWorld): string[] {
  const db = openDatabase(join(world.dataDir, DATABASE_FILENAME));
  try {
    return db
      .prepare("SELECT conversation_id FROM turns WHERE trigger = 'worker' ORDER BY rowid")
      .all()
      .map((row) => text(row, "conversation_id"));
  } finally {
    db.close();
  }
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}
