import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, MethodName, ResponseFrame, Result, RunCard } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, tokenForTurn } from "./token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { int, text } from "../db/rows.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { runBindingOf, runText } from "../conversations/run-command.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import type { ModelEvent, Provider, ProviderAccount, Stop } from "../providers/index.js";

const COMMAND = 'maru profile write --text "Likes tea"';
const REASON = "Save a preference";
const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];

afterEach(async () => {
  setToolRunner(unavailableTool);
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("maru ask --run", () => {
  it("runs the posted command once as the person and hands the output to the next turn", async () => {
    const world = await boot();
    const card = await postedCard(world);
    expect(card.run).toEqual({ command: COMMAND, reason: REASON, binding: runBindingOf(COMMAND), approval: card.run.approval });
    expect(card.text).toBe(runText(REASON, COMMAND));

    const resolved = ok<"approval.resolve">(
      await world.a.call("approval.resolve", { id: card.run.approval, decision: "allow-once", key: "run-1" }),
    );
    expect(resolved).toMatchObject({
      kind: "run",
      state: "allowed",
      command: COMMAND,
      decidedBy: world.deviceId,
    });
    await world.b.waitFor(
      (event) => event.event === "message" && event.data.id === card.id && outcomeOf(event.data) === "ran",
    );
    await untilReply(world);

    const after = await readMessages(world);
    const locked = runMessage(after, card.id);
    const result = resultOf(world.db, card.run.approval);
    expect(locked.run.outcome).toEqual({ by: "ran", exitCode: 0, output: "wrote profile", result });
    const delivered = after.filter((message) => message.kind === "user" && message.text === "wrote profile");
    expect(delivered.map((message) => (message.kind === "user" ? [message.id, message.runResult] : []))).toEqual([
      [result, card.run.approval],
    ]);
    expect(after.at(-1)).toMatchObject({ kind: "assistant", text: "Waiting." });
    expect(readFileSync(profilePath(world), "utf8")).toBe("Likes tea");

    const again = ok<"approval.resolve">(
      await world.a.call("approval.resolve", { id: card.run.approval, decision: "allow-once", key: "run-2" }),
    );
    expect(again.state).toBe("allowed");
    expect(readFileSync(profilePath(world), "utf8")).toBe("Likes tea");
    expect((await readMessages(world)).filter((message) => message.kind === "user" && message.text === "wrote profile")).toHaveLength(1);

    const audit = world.db
      .prepare("SELECT actor, action, target FROM audit")
      .all()
      .map((row) => ({ actor: text(row, "actor"), action: text(row, "action"), target: text(row, "target") }));
    const posted = audit.find((row) => row.actor === "bot:bot-1" && row.action === "tool.ask");
    const ran = audit.find((row) => row.actor === `device:${world.deviceId}` && row.action === "tool.allow-once");
    expect(posted?.target.includes(COMMAND)).toBe(true);
    expect(ran?.target.includes(COMMAND)).toBe(true);
  });

  it("runs a classify command posted on a card the same way as a maru command", async () => {
    const command = 'classify profile write --text "Likes tea"';
    const world = await boot(undefined, command);
    const card = await postedCard(world);
    expect(card.run).toEqual({ command, reason: REASON, binding: runBindingOf(command), approval: card.run.approval });
    ok<"approval.resolve">(
      await world.a.call("approval.resolve", { id: card.run.approval, decision: "allow-once", key: "classify-1" }),
    );
    await world.b.waitFor(
      (event) => event.event === "message" && event.data.id === card.id && outcomeOf(event.data) === "ran",
    );
    await untilReply(world);
    expect(readFileSync(profilePath(world), "utf8")).toBe("Likes tea");
  });

  it("refuses a command that was changed after the card was posted", async () => {
    const world = await boot();
    const card = await postedCard(world);
    world.db.prepare("UPDATE approvals SET detail = ? WHERE id = ?").run("maru profile read", card.run.approval);
    const changed = await world.a.call("approval.resolve", { id: card.run.approval, decision: "allow-once", key: "changed" });
    expect(changed.ok).toBe(false);
    if (changed.ok) throw new Error("expected a refusal");
    expect(changed.error).toMatchObject({ code: "invalid_params", message: "the command on this card changed" });
    expect(existsSync(profilePath(world))).toBe(false);

    world.db.prepare("UPDATE approvals SET detail = ? WHERE id = ?").run(COMMAND, card.run.approval);
    world.db.prepare("UPDATE messages SET data = json_set(data, '$.run.command', ?) WHERE id = ?").run("maru profile read", card.id);
    const moved = await world.a.call("approval.resolve", { id: card.run.approval, decision: "allow-once", key: "moved" });
    expect(moved.ok).toBe(false);
    if (!moved.ok) expect(moved.error.code).toBe("invalid_params");
    expect(existsSync(profilePath(world))).toBe(false);
    expect(runMessage(await readMessages(world), card.id).run.outcome).toBeUndefined();
  });

  it("locks a failed maru command with its exit code and still posts the output", async () => {
    const world = await boot(undefined, "maru not-a-command");
    const card = await postedCard(world);
    ok<"approval.resolve">(await world.a.call("approval.resolve", { id: card.run.approval, decision: "allow-once", key: "fail-1" }));
    await untilReply(world);
    const after = await readMessages(world);
    expect(runMessage(after, card.id).run.outcome).toMatchObject({ by: "failed", exitCode: 2 });
    expect(outputOf(runMessage(after, card.id))).toContain("unknown command not-a-command");
    expect(after.some((message) => message.kind === "user" && message.text.includes("unknown command not-a-command"))).toBe(true);
    expect(existsSync(profilePath(world))).toBe(false);
  });

  it("keeps the output on the card, out of the person's queue, until the bot's running turn ends", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const world = await boot(undefined, COMMAND, gate);
    const card = await postedCard(world);
    const busy = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: randomUUID(), text: "are you there?" }),
    );
    ok<"approval.resolve">(await world.a.call("approval.resolve", { id: card.run.approval, decision: "allow-once", key: "busy-1" }));
    await world.b.waitFor(
      (event) => event.event === "message" && event.data.id === card.id && outcomeOf(event.data) === "ran",
    );
    const locked = runMessage(await readMessages(world), card.id);
    expect(locked.run.outcome).toMatchObject({ by: "ran", exitCode: 0, output: "wrote profile" });
    const result = resultOf(world.db, card.run.approval);
    expect(locked.run.outcome).toMatchObject({ result });
    expect(turnStatus(world.db, busy.turn)).toBe("running");

    const queue = ok<"conversation.queue.list">(await world.a.call("conversation.queue.list", { conversation: world.conversation }));
    expect(queue.items).toEqual([]);
    expect((await readMessages(world)).some((message) => message.id === result)).toBe(false);
    const resultTurn = turnOfMessage(world.db, result);
    const edited = await world.a.call("conversation.queue.edit", {
      conversation: world.conversation,
      turn: resultTurn,
      text: "something else",
      key: "edit-1",
    });
    expect(edited.ok).toBe(false);
    const removed = await world.a.call("conversation.queue.remove", { conversation: world.conversation, turn: resultTurn, key: "remove-1" });
    expect(removed.ok).toBe(false);

    release();
    await untilDone(world.db, resultTurn);
    const after = await readMessages(world);
    expect(after.find((message) => message.id === result)).toMatchObject({
      kind: "user",
      text: "wrote profile",
      runResult: card.run.approval,
    });
    expect(after.at(-1)).toMatchObject({ kind: "assistant", text: "Waiting." });
  });

  it("dismisses without running or starting a turn", async () => {
    const world = await boot();
    const card = await postedCard(world);
    const turns = turnCount(world);
    ok<"approval.resolve">(await world.a.call("approval.resolve", { id: card.run.approval, decision: "deny", key: "dismiss-1" }));
    await world.b.waitFor(
      (event) => event.event === "message" && event.data.id === card.id && outcomeOf(event.data) === "dismissed",
    );
    expect(runMessage(await readMessages(world), card.id).run.outcome).toEqual({ by: "dismissed" });
    expect(existsSync(profilePath(world))).toBe(false);
    expect(turnCount(world)).toBe(turns);
  });

  it("treats an unanswered card that expires as dismissed", async () => {
    const world = await boot();
    const card = await postedCard(world);
    const turns = turnCount(world);
    world.db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", card.run.approval);
    ok<"approval.list">(await world.a.call("approval.list", {}));
    await world.b.waitFor(
      (event) => event.event === "message" && event.data.id === card.id && outcomeOf(event.data) === "dismissed",
    );
    expect(runMessage(await readMessages(world), card.id).run.outcome).toEqual({ by: "dismissed" });
    expect(existsSync(profilePath(world))).toBe(false);
    expect(turnCount(world)).toBe(turns);
  });
});

interface PostEnv {
  readonly socketPath: string;
  readonly dataDir: string;
  readonly token: string;
}

interface World {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly conversation: string;
  readonly deviceId: string;
  readonly a: TestClient;
  readonly b: TestClient;
}

async function boot(post?: (env: PostEnv) => Promise<void>, command: string = COMMAND, busy?: Promise<void>): Promise<World> {
  const { home, dataDir } = tempHome();
  const model = provider(busy);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: model, account: account() }),
  });
  running.push(daemon);
  setToolRunner(async (call) => {
    const token = tokenForTurn(call.turnId);
    if (token === null) throw new Error("no turn token");
    const env = { socketPath: daemon.socketPath, dataDir, token };
    if (post !== undefined) {
      await post(env);
      return { status: "done" as const, summary: "refused", text: "refused" };
    }
    const result = await run(["ask", "--run", command, REASON], {
      env: { MARU_HOME: dataDir, [TURN_TOKEN_ENV]: token },
      home,
    });
    return { status: "done" as const, summary: "posted", text: result.stdout };
  });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] });
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === "bot-1")?.id;
  if (conversation === undefined) throw new Error("no conversation");
  const a = await connect(daemon.port);
  const b = await connect(daemon.port);
  const first = await pair(daemon, home, dataDir, "Box one");
  const second = await pair(daemon, home, dataDir, "Box two");
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  expect((await b.hello(second.id, second.key, null)).ok).toBe(true);
  return { db, dataDir, conversation, deviceId: first.id, a, b };
}

async function postedCard(world: World): Promise<Message & { kind: "assistant"; run: RunCard }> {
  await sendAndFinish(world);
  const messages = await readMessages(world);
  const card = messages.find((message) => message.kind === "assistant" && message.run !== undefined);
  if (card?.kind !== "assistant" || card.run === undefined) throw new Error("no run card");
  expect(messages.filter((message) => message.kind === "assistant")).toHaveLength(1);
  return { ...card, run: card.run };
}

async function sendAndFinish(world: World): Promise<void> {
  const sent = ok<"conversation.send">(
    await world.a.call("conversation.send", { conversation: world.conversation, id: randomUUID(), text: "what next?" }),
  );
  await untilDone(world.db, sent.turn);
}

async function untilReply(world: World): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const messages = await readMessages(world);
    if (messages.some((message) => message.kind === "assistant" && message.text === "Waiting.")) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the next turn did not reply");
}

function profilePath(world: World): string {
  return join(world.dataDir, "profile.md");
}

function turnCount(world: World): number {
  const row = world.db.prepare("SELECT COUNT(*) AS n FROM turns").get();
  if (row === undefined) return 0;
  return int(row, "n");
}

function runMessage(messages: readonly Message[], id: string): Message & { kind: "assistant"; run: RunCard } {
  const card = messages.find((message) => message.id === id);
  if (card?.kind !== "assistant" || card.run === undefined) throw new Error("no run card");
  return { ...card, run: card.run };
}

function resultOf(db: DatabaseSync, approval: string): string {
  const row = db.prepare("SELECT id FROM messages WHERE json_extract(data, '$.runResult') = ?").get(approval);
  if (row === undefined) throw new Error("no run result was sent");
  return text(row, "id");
}

function outputOf(card: Message & { kind: "assistant"; run: RunCard }): string {
  const outcome = card.run.outcome;
  if (outcome === undefined || outcome.by === "dismissed") return "";
  return outcome.output ?? "";
}

function turnStatus(db: DatabaseSync, id: string): string {
  const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(id);
  return row === undefined ? "" : text(row, "status");
}

function turnOfMessage(db: DatabaseSync, id: string): string {
  const row = db.prepare("SELECT turn_id FROM messages WHERE id = ?").get(id);
  if (row === undefined) throw new Error(`no message ${id}`);
  return text(row, "turn_id");
}

function outcomeOf(message: Message): string | undefined {
  return message.kind === "assistant" ? message.run?.outcome?.by : undefined;
}

async function readMessages(world: World): Promise<readonly Message[]> {
  const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
  return page.messages;
}

async function pair(daemon: RunningDaemon, home: string, dataDir: string, name: string) {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
  const key = newKey();
  const response = await pairOver(daemon.port, code, key);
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
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(id);
    if (row !== undefined && text(row, "status") === "done") return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`turn ${id} did not finish`);
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function provider(busy?: Promise<void>): Provider {
  let calls = 0;
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: () => {
      calls += 1;
      if (calls === 2 && busy !== undefined) return events([{ type: "text", text: "Busy." }, done("end")], busy);
      if (calls > 1) return events([{ type: "text", text: "Waiting." }, done("end")]);
      return events([{ type: "tool_call", call: { id: "call-1", name: "shell", arguments: "{}" } }, done("tool_use")]);
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function account(): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: readonly ModelEvent[], before: Promise<void> = Promise.resolve()): AsyncIterable<ModelEvent> {
  let index = 0;
  return {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<ModelEvent>> => {
        await before;
        const value = list[index];
        if (value === undefined) return { done: true, value: undefined };
        index += 1;
        return { done: false, value };
      },
    }),
  };
}
