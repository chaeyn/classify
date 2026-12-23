import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { WebSocket } from "ws";
import { openDatabase } from "../db/database.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import type { TestClient } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { tmuxWindows, until } from "../workers/tmux-world.test-util.js";
import {
  bootPhase2World,
  closePhase2Worlds,
  connectClient,
  createBot,
  eventSeen,
  findWorker,
  linesOf,
  mainConversation,
  ok,
  readText,
  runIdOf,
  SSH_HOST,
  tmuxSessions,
  workerSeen,
  type Phase2World,
} from "./phase2-world.test-util.js";

const LIVE = ["steer", "stop", "rerun", "terminal"];
const VIEWER_PREFIX = "maru-view-";
const BOT_NAMES = [
  ["lead", "Lead"],
  ["ada", "Ada"],
  ["scout", "Scout"],
] as const;

afterEach(async () => {
  await closePhase2Worlds();
});

describe("phase 2 exit: a pinned Worker with two clients", () => {
  it("starts on the pinned ssh device, is watched, steered, opened with a control ticket, and stopped", async () => {
    const world = await bootPhase2World();
    await createBot(world, "bot-1", "Ada");
    const starter = await connectClient(world, "Box one");
    const other = await connectClient(world, "Box two");
    const conversation = await mainConversation(starter, "bot-1");

    const started = ok<"worker.start">(
      await starter.call("worker.start", {
        id: "wrk-pinned",
        title: "Pinned worker",
        kind: "local-agent",
        prompt: "Say hello",
        bot: "bot-1",
        engine: "codex",
        folder: world.remoteWork,
        device: world.sshDevice,
      }),
    );
    expect(started).toMatchObject({
      id: "wrk-pinned",
      bot: "bot-1",
      conversation,
      status: "running",
      engine: "codex",
      device: world.sshDevice,
      folder: world.remoteWork,
      placement: "pinned for this job",
      capabilities: LIVE,
    });
    const target = started.tmux;
    if (target === null) throw new Error("no tmux target");
    expect(tmuxWindows(world.remoteEnv)).toEqual([target]);
    expect(tmuxWindows(world.runEnv)).toEqual([]);
    for (const client of [starter, other]) {
      expect(await workerSeen(client, "wrk-pinned", (worker) => worker.status === "running" && worker.tmux === target)).toMatchObject({
        device: world.sshDevice,
        placement: "pinned for this job",
      });
    }
    await agentReady(join(world.remoteHome, ".maru", "runs"), target);

    expect(ok<"worker.steer">(await other.call("worker.steer", { id: "wrk-pinned", key: "k-steer-1", text: "follow-up one" }))).toEqual({});
    await until(() => linesOf(join(world.remoteWork, "input.log")), (lines) => lines.includes("follow-up one"), "the steer to reach the agent");

    const opened = ok<"terminal.open">(
      await other.call("terminal.open", { target: { kind: "worker", id: "wrk-pinned" }, mode: "control" }),
    );
    expect(opened.path).toBe(`/terminal/${opened.ticket}`);
    const terminal = await openTerminal(world, opened.path);
    const spawned = await until(() => world.ptySpawns[0], (spawn) => spawn !== undefined, "the terminal to attach");
    if (spawned === undefined) throw new Error("no pty");
    expect(spawned.file).toBe("ssh");
    expect(spawned.args).toContain("-tt");
    expect(spawned.args).toContain(SSH_HOST);
    expect(spawned.args.at(-1)).toMatch(/attach-session -t \S*maru-view-/);
    expect(tmuxSessions(world.remoteEnv).filter((name) => name.startsWith(VIEWER_PREFIX))).toHaveLength(1);
    terminal.send(Buffer.from("typed by hand"), { binary: true });
    await until(() => spawned.written.join(""), (written) => written === "typed by hand", "the control input to reach the pty");
    expect(await terminalRefusal(world, opened.path)).toBe(403);
    terminal.close();
    await until(() => tmuxSessions(world.remoteEnv), (names) => names.every((name) => !name.startsWith(VIEWER_PREFIX)), "the viewer to close");
    expect(world.ptySpawns).toHaveLength(1);

    expect(ok<"worker.stop">(await starter.call("worker.stop", { id: "wrk-pinned", key: "k-stop-1" }))).toEqual({});
    for (const client of [starter, other]) {
      expect(await workerSeen(client, "wrk-pinned", (worker) => worker.status === "cancelled")).toMatchObject({
        bot: "bot-1",
        conversation,
        device: world.sshDevice,
        stopRequested: true,
        capabilities: ["rerun"],
      });
      expect(client.events.some((event) => event.event === "notice" && event.data.text === "Worker wrk-pinned cancelled. Pinned worker")).toBe(false);
    }
    await until(() => tmuxWindows(world.remoteEnv), (windows) => windows.length === 0, "the window to close");
    expect(await findWorker(other, "bot-1", "wrk-pinned")).toEqual(await findWorker(starter, "bot-1", "wrk-pinned"));
    expect(await findWorker(other, "bot-1", "wrk-pinned")).toMatchObject({ status: "cancelled", capabilities: ["rerun"] });
  });

  it("shows both clients the transcript rows of a pinned codex Worker", async () => {
    const world = await bootPhase2World();
    await createBot(world, "bot-1", "Ada");
    const starter = await connectClient(world, "Box one");
    const other = await connectClient(world, "Box two");

    const started = ok<"worker.start">(
      await starter.call("worker.start", {
        id: "wrk-local",
        title: "Local worker",
        kind: "local-agent",
        prompt: "Say hello",
        bot: "bot-1",
        engine: "codex",
        folder: world.work,
        device: world.primary,
      }),
    );
    expect(started).toMatchObject({ status: "running", device: world.primary, placement: "pinned for this job", transcript: null });
    const target = started.tmux;
    if (target === null) throw new Error("no tmux target");
    expect(tmuxWindows(world.runEnv)).toEqual([target]);
    expect(tmuxWindows(world.remoteEnv)).toEqual([]);

    const watched = await workerSeen(other, "wrk-local", (worker) => worker.transcript !== null);
    const transcript = watched.transcript;
    if (transcript === null) throw new Error("no transcript conversation");
    for (const client of [starter, other]) {
      const startedRow = await rowSeen(client, transcript, "assistant", "started");
      expect(startedRow).toMatchObject({ conversation: transcript });
      expect("turn" in startedRow && typeof startedRow.turn === "string").toBe(true);
    }
    await agentReady(join(world.dataDir, "runs"), target);

    ok<"worker.steer">(await other.call("worker.steer", { id: "wrk-local", key: "k-steer-1", text: "follow-up one" }));
    for (const client of [starter, other]) {
      await rowSeen(client, transcript, "user", "follow-up one");
      await rowSeen(client, transcript, "assistant", "heard follow-up one");
      expect(rowTexts(client, transcript)).toEqual([`user:task ${join(world.dataDir, "runs", runIdOf(target))}/result.md`, "assistant:started", "user:follow-up one", "assistant:heard follow-up one"]);
    }

    ok<"worker.stop">(await other.call("worker.stop", { id: "wrk-local", key: "k-stop-1" }));
    for (const client of [starter, other]) {
      expect(await workerSeen(client, "wrk-local", (worker) => worker.status === "cancelled")).toMatchObject({ transcript, capabilities: ["rerun"] });
    }
    await until(() => tmuxWindows(world.runEnv), (windows) => windows.length === 0, "the window to close");
  });
});

describe("phase 2 exit: two bots with one Worker each", () => {
  it("keeps each Worker to its own bot for listing, steering, and stopping", async () => {
    const world = await bootPhase2World();
    await createBot(world, "bot-1", "Ada");
    await createBot(world, "bot-2", "Grace");
    const client = await connectClient(world, "Box one");
    const folderA = join(world.work, "bot-1");
    const folderB = join(world.work, "bot-2");
    for (const folder of [folderA, folderB]) mkdirSync(folder, { recursive: true });

    const startedA = ok<"worker.start">(
      await client.call("worker.start", {
        id: "wrk-a",
        title: "Worker A",
        kind: "local-agent",
        prompt: "Say hello",
        bot: "bot-1",
        engine: "codex",
        folder: folderA,
        device: world.primary,
      }),
    );
    const startedB = ok<"worker.start">(
      await client.call("worker.start", {
        id: "wrk-b",
        title: "Worker B",
        kind: "local-agent",
        prompt: "Say hello",
        bot: "bot-2",
        engine: "codex",
        folder: folderB,
        device: world.primary,
      }),
    );
    const targetA = startedA.tmux;
    const targetB = startedB.tmux;
    if (targetA === null || targetB === null) throw new Error("no tmux target");
    expect(startedA).toMatchObject({ bot: "bot-1", status: "running", device: world.primary });
    expect(startedB).toMatchObject({ bot: "bot-2", status: "running", device: world.primary });
    await until(() => [...tmuxWindows(world.runEnv)].sort(), (windows) => windows.length === 2, "both windows to open");

    expect(ok<"worker.list">(await client.call("worker.list", { bot: "bot-1" })).workers.map((worker) => worker.id)).toEqual(["wrk-a"]);
    expect(ok<"worker.list">(await client.call("worker.list", { bot: "bot-2" })).workers.map((worker) => worker.id)).toEqual(["wrk-b"]);
    expect(await findWorker(client, "bot-1", "wrk-a")).toMatchObject({ bot: "bot-1", tmux: targetA });
    expect(await findWorker(client, "bot-2", "wrk-b")).toMatchObject({ bot: "bot-2", tmux: targetB });

    await agentReady(join(world.dataDir, "runs"), targetA);
    await agentReady(join(world.dataDir, "runs"), targetB);
    expect(ok<"worker.steer">(await client.call("worker.steer", { id: "wrk-a", key: "k-steer-a", text: "for A only" }))).toEqual({});
    await until(() => linesOf(join(folderA, "input.log")), (lines) => lines.includes("for A only"), "the steer to reach worker A");
    expect(linesOf(join(folderB, "input.log"))).not.toContain("for A only");
    expect(ok<"worker.steer">(await client.call("worker.steer", { id: "wrk-b", key: "k-steer-b", text: "for B only" }))).toEqual({});
    await until(() => linesOf(join(folderB, "input.log")), (lines) => lines.includes("for B only"), "the steer to reach worker B");
    expect(linesOf(join(folderA, "input.log"))).toEqual(["for A only"]);
    expect(linesOf(join(folderB, "input.log"))).toEqual(["for B only"]);

    expect(ok<"worker.stop">(await client.call("worker.stop", { id: "wrk-a", key: "k-stop-a" }))).toEqual({});
    expect(await workerSeen(client, "wrk-a", (worker) => worker.status === "cancelled")).toMatchObject({ bot: "bot-1" });
    await until(() => tmuxWindows(world.runEnv), (windows) => windows.length === 1 && windows[0] === targetB, "only worker B's window to remain");
    expect(await findWorker(client, "bot-2", "wrk-b")).toMatchObject({ status: "running", tmux: targetB });
    expect(ok<"worker.list">(await client.call("worker.list", { bot: "bot-1" })).workers.map((worker) => worker.id)).toEqual(["wrk-a"]);
    expect(ok<"worker.list">(await client.call("worker.list", { bot: "bot-2" })).workers.map((worker) => worker.id)).toEqual(["wrk-b"]);

    expect(ok<"worker.stop">(await client.call("worker.stop", { id: "wrk-b", key: "k-stop-b" }))).toEqual({});
    expect(await workerSeen(client, "wrk-b", (worker) => worker.status === "cancelled")).toMatchObject({ bot: "bot-2" });
    await until(() => tmuxWindows(world.runEnv), (windows) => windows.length === 0, "the last window to close");
  });
});

describe("phase 2 exit: a team of three bots with a fake provider", () => {
  it("answers an unnamed team post as the leader and a named one as that member", async () => {
    const captured: ModelRequest[] = [];
    const world = await bootPhase2World({
      loadProvider: () => Promise.resolve({ provider: answering(captured, BOT_NAMES), account: fakeAccount() }),
    });
    const db = openDatabase(join(world.dataDir, DATABASE_FILENAME));
    try {
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
      ).run();
    } finally {
      db.close();
    }
    const client = await connectClient(world, "Box one");
    for (const [id, name] of BOT_NAMES) {
      await createBot(world, id, name);
      ok<"bot.update">(
        await client.call("bot.update", {
          id,
          key: `k-chain-${id}`,
          chain: [{ account: "acct-1", model: "model-a" }],
        }),
      );
    }
    const team = ok<"team.create">(
      await client.call("team.create", {
        id: "team-1",
        title: "Launch",
        coordinator: "lead",
        members: ["lead", "ada", "scout"],
      }),
    );
    expect(team.bot).toBe("lead");

    const unnamed = ok<"conversation.send">(
      await client.call("conversation.send", { conversation: team.id, id: "msg-status", text: "status please" }),
    );
    const leaderTurn = await turnSeen(client, unnamed.turn);
    expect(leaderTurn.conversation).toBe(team.id);
    const leaderAnswer = await answerSeen(client, team.id, "answered by Lead");
    expect(leaderAnswer.conversation).toBe(team.id);
    expect(ownerOf(ok<"bot.list">(await client.call("bot.list", {})), leaderAnswer.conversation)).toBe("lead");
    expect(captured[0]?.system).toContain("# Lead");

    const adaMain = await mainConversation(client, "ada");
    const named = ok<"conversation.send">(
      await client.call("conversation.send", { conversation: team.id, id: "msg-ada", text: "@ada report" }),
    );
    const memberTurn = await turnSeen(client, named.turn);
    const listedTeam = ok<"bot.list">(await client.call("bot.list", {})).conversations.find((item) => item.id === team.id);
    const adaSeat = listedTeam?.seats?.find((seat) => seat.bot === "ada")?.conversation;
    expect(adaSeat).toBeDefined();
    expect(memberTurn.conversation).toBe(adaSeat);
    expect(memberTurn.conversation).not.toBe(adaMain);
    const memberAnswer = await answerSeen(client, memberTurn.conversation, "answered by Ada");
    expect(memberAnswer.conversation).toBe(adaSeat);
    expect(captured).toHaveLength(2);
    expect(captured[1]?.system).toContain("# Ada");
  });
});

async function turnSeen(client: TestClient, id: string): Promise<Extract<EventFrame, { event: "turn" }>["data"]> {
  const frame = await eventSeen(client, (event) => event.event === "turn" && event.data.id === id, `the turn ${id}`);
  if (frame.event !== "turn") throw new Error("not a turn event");
  return frame.data;
}

async function answerSeen(
  client: TestClient,
  conversation: string,
  text: string,
): Promise<Extract<EventFrame, { event: "message" }>["data"]> {
  const frame = await eventSeen(
    client,
    (event) =>
      event.event === "message" &&
      event.data.conversation === conversation &&
      event.data.kind === "assistant" &&
      event.data.text === text,
    `the answer ${text}`,
  );
  if (frame.event !== "message") throw new Error("not a message event");
  return frame.data;
}

function ownerOf(
  list: { readonly conversations: readonly { readonly id: string; readonly bot: string }[] },
  conversation: string,
): string {
  const found = list.conversations.find((item) => item.id === conversation);
  if (found === undefined) throw new Error(`no conversation ${conversation}`);
  return found.bot;
}

function answering(captured: ModelRequest[], names: readonly (readonly [string, string])[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      if (request.tools?.some((tool) => tool.name === "team_route") === true) return events(reply("no route"));
      captured.push(request);
      const system = request.system ?? "";
      const named = names.find(([, name]) => system.includes(`# ${name}`));
      return events(reply(`answered by ${named?.[1] ?? "unknown"}`));
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function fakeAccount(): ProviderAccount {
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

async function agentReady(runsRoot: string, target: string): Promise<void> {
  const log = join(runsRoot, runIdOf(target), "tty.log");
  await until(() => readText(log), (content) => content.includes("ready"), "the agent to be ready");
}

async function rowSeen(client: TestClient, conversation: string, kind: "user" | "assistant", text: string): Promise<EventFrame["data"]> {
  const frame = await eventSeen(
    client,
    (event) => event.event === "message" && event.data.conversation === conversation && event.data.kind === kind && event.data.text === text,
    `the ${kind} row ${text}`,
  );
  return frame.data;
}

function rowTexts(client: TestClient, conversation: string): string[] {
  const rows: string[] = [];
  for (const event of client.events) {
    if (event.event !== "message" || event.data.conversation !== conversation) continue;
    if (event.data.kind !== "user" && event.data.kind !== "assistant") continue;
    rows.push(`${event.data.kind}:${event.data.text}`);
  }
  return rows;
}

function terminalUrl(world: Phase2World, path: string): string {
  return `ws://127.0.0.1:${String(world.daemon.port)}${path}`;
}

function openTerminal(world: Phase2World, path: string): Promise<WebSocket> {
  const socket = new WebSocket(terminalUrl(world, path));
  return new Promise((resolve, reject) => {
    socket.on("open", () => {
      resolve(socket);
    });
    socket.on("error", reject);
    socket.on("unexpected-response", (_request, response) => {
      reject(new Error(`unexpected response ${String(response.statusCode)}`));
    });
  });
}

function terminalRefusal(world: Phase2World, path: string): Promise<number> {
  const socket = new WebSocket(terminalUrl(world, path));
  return new Promise((resolve, reject) => {
    socket.on("unexpected-response", (_request, response) => {
      const status = response.statusCode ?? 0;
      response.destroy();
      socket.terminate();
      resolve(status);
    });
    socket.on("open", () => {
      socket.terminate();
      reject(new Error("the used ticket opened a second terminal"));
    });
    socket.on("error", reject);
  });
}
