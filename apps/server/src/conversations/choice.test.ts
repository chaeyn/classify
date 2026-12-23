import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import type { ModelEvent, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { answerFor, choiceText } from "./choice.js";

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

const card = {
  question: "Pick one",
  options: [
    { key: "A" as const, label: "Merge" },
    { key: "B" as const, label: "Wait", description: "until CI is green" },
  ],
};

describe("choice text and answers", () => {
  it("writes the question and keyed rows as plain text", () => {
    expect(choiceText(card)).toBe("Pick one\n\nA. Merge\nB. Wait — until CI is green");
  });

  it("picks a row only for a reply to the card that names its label", () => {
    expect(answerFor(card, "card-1", { text: "Wait", replyTo: "card-1" })).toEqual({ by: "option", key: "B" });
    expect(answerFor(card, "card-1", { text: "Wait" })).toEqual({ by: "text" });
    expect(answerFor(card, "card-1", { text: "Wait", replyTo: "other" })).toEqual({ by: "text" });
    expect(answerFor(card, "card-1", { text: "neither", replyTo: "card-1" })).toEqual({ by: "text" });
  });
});

describe("maru ask", () => {
  it("posts a card, ends the turn without a reply, and records a picked row on every client", async () => {
    const world = await boot();
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "what next?" }),
    );
    await untilDone(world.db, sent.turn);

    const asked = await readMessages(world);
    const choiceCard = asked.find((message) => message.kind === "assistant" && message.choice !== undefined);
    if (choiceCard?.kind !== "assistant" || choiceCard.choice === undefined) throw new Error("no choice card");
    expect(choiceCard.choice).toEqual({
      question: "하나 골라 주세요",
      options: [
        { key: "A", label: "Merge" },
        { key: "B", label: "Wait", description: "until CI is green" },
        { key: "C", label: "Close" },
      ],
    });
    expect(choiceCard.text).toBe("하나 골라 주세요\n\nA. Merge\nB. Wait — until CI is green\nC. Close");
    expect(asked.filter((message) => message.kind === "assistant")).toHaveLength(1);

    const answer = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-2",
        text: "Wait",
        replyTo: choiceCard.id,
      }),
    );
    const seen = await world.b.waitFor(
      (event) => event.event === "message" && event.data.id === choiceCard.id && answered(event.data),
    );
    expect(seen.event === "message" && seen.data.kind === "assistant" ? seen.data.choice?.answer : null).toEqual({
      by: "option",
      key: "B",
    });
    await untilDone(world.db, answer.turn);
    const after = await readMessages(world);
    expect(after.at(-1)).toMatchObject({ kind: "assistant", text: "Waiting." });
  });

  it("marks an open card answered by text when the person types instead", async () => {
    const world = await boot();
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "what next?" }),
    );
    await untilDone(world.db, sent.turn);
    const typed = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-2", text: "do both" }),
    );
    await untilDone(world.db, typed.turn);
    const messages = await readMessages(world);
    const choiceCard = messages.find((message) => message.kind === "assistant" && message.choice !== undefined);
    expect(choiceCard?.kind === "assistant" ? choiceCard.choice?.answer : null).toEqual({ by: "text" });
  });

  it.each([
    ["oldest", [0, 1, 2]],
    ["newest", [2, 1, 0]],
  ])("keeps every open card answerable when the %s is answered first", async (_first, order) => {
    const world = await boot(["First?", "Second?", "Third?"]);
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "what next?" }),
    );
    await untilDone(world.db, sent.turn);
    const cards = await untilCards(world, order.length);
    expect(cards.map((message) => (message.kind === "assistant" ? message.choice?.question : null))).toEqual([
      "First?",
      "Second?",
      "Third?",
    ]);
    const labels = ["Merge", "Wait", "Close"];
    for (const [step, index] of order.entries()) {
      const target = cards[index];
      if (target === undefined) throw new Error("no card");
      const answer = ok<"conversation.send">(
        await world.a.call("conversation.send", {
          conversation: world.conversation,
          id: `answer-${String(step)}`,
          text: labels[index] ?? "Merge",
          replyTo: target.id,
        }),
      );
      await untilDone(world.db, answer.turn);
      const answers = await cardAnswers(world);
      expect(answers[index]).toEqual({ by: "option", key: ["A", "B", "C"][index] });
      const pending = order.slice(step + 1);
      for (const other of pending) expect(answers[other]).toBeUndefined();
    }
  });

  it("leaves the other open cards alone when an answered card gets a late reply", async () => {
    const world = await boot(["First?", "Second?"]);
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "what next?" }),
    );
    await untilDone(world.db, sent.turn);
    const cards = await untilCards(world, 2);
    const first = cards[0];
    if (first === undefined) throw new Error("no card");
    for (const [step, label] of ["Merge", "Close"].entries()) {
      const answer = ok<"conversation.send">(
        await world.a.call("conversation.send", {
          conversation: world.conversation,
          id: `late-${String(step)}`,
          text: label,
          replyTo: first.id,
        }),
      );
      await untilDone(world.db, answer.turn);
    }
    expect(await cardAnswers(world)).toEqual([{ by: "option", key: "A" }, undefined]);
  });

  it("refuses fewer than two or more than six options before posting", async () => {
    const one = await run(["ask", "--option", "A", "Pick"], { env: {} });
    expect(one.exitCode).not.toBe(0);
    expect(one.stderr).toContain("2 to 6 options, got 1");
    const seven = await run(["ask", ...["1", "2", "3", "4", "5", "6", "7"].flatMap((label) => ["--option", label]), "Pick"], {
      env: {},
    });
    expect(seven.stderr).toContain("2 to 6 options, got 7");
  });
});

async function untilCards(world: World, count: number): Promise<readonly Message[]> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const cards = (await readMessages(world)).filter((message) => message.kind === "assistant" && message.choice !== undefined);
    if (cards.length >= count) return cards;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`fewer than ${String(count)} cards`);
}

async function cardAnswers(world: World): Promise<readonly unknown[]> {
  return (await readMessages(world)).flatMap((message) =>
    message.kind === "assistant" && message.choice !== undefined ? [message.choice.answer] : [],
  );
}

function answered(message: Message): boolean {
  return message.kind === "assistant" && message.choice?.answer !== undefined;
}

interface World {
  readonly db: DatabaseSync;
  readonly conversation: string;
  readonly a: TestClient;
  readonly b: TestClient;
}

async function boot(questions: readonly string[] = ["하나 골라 주세요"]): Promise<World> {
  const { home, dataDir } = tempHome();
  const model = provider();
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
    const outputs: string[] = [];
    for (const question of questions) {
      const result = await run(
        ["ask", "--option", "Merge", "--option", "Wait=until CI is green", "--option", "Close", question],
        { env: { MARU_HOME: dataDir, [TURN_TOKEN_ENV]: token }, home },
      );
      outputs.push(result.stdout);
    }
    return { status: "done" as const, summary: "asked", text: outputs.join("") };
  });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] });
  const listedBots = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listedBots.conversations.find((item) => item.bot === "bot-1")?.id;
  if (conversation === undefined) throw new Error("no conversation");
  const a = await connect(daemon.port);
  const b = await connect(daemon.port);
  const first = await pair(daemon, home, dataDir, "Box one");
  const second = await pair(daemon, home, dataDir, "Box two");
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  expect((await b.hello(second.id, second.key, null)).ok).toBe(true);
  return { db, conversation, a, b };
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

function provider(): Provider {
  let calls = 0;
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: () => {
      calls += 1;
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

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  let index = 0;
  return {
    [Symbol.asyncIterator]: () => ({
      next: (): Promise<IteratorResult<ModelEvent>> => {
        const value = list[index];
        if (value === undefined) return Promise.resolve({ done: true, value: undefined });
        index += 1;
        return Promise.resolve({ done: false, value });
      },
    }),
  };
}
