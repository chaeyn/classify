import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { LoopHost } from "../loop/engine.js";
import { applyTaskUpdate } from "../models/tasks.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { Hub } from "../protocol/hub.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { catchUpDue, dismissCatchUp, readCatchUp } from "./catch-up.js";
import { insertMessage } from "./messages.js";
import { createTeam, seatOf } from "./teams.js";

const START = Date.parse("2026-03-10T09:00:00.000Z");
const BINDING = "a".repeat(64);
const dbs: DatabaseSync[] = [];
let counter = 0;

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

describe("catch-up trigger", () => {
  it("is due after an hour away with three or more new messages", () => {
    expect(catchUpDue(60, 3)).toBe(true);
    expect(catchUpDue(240, 12)).toBe(true);
    expect(catchUpDue(59, 12)).toBe(false);
    expect(catchUpDue(60, 2)).toBe(false);
  });

  it("answers nothing when the person was away less than an hour", async () => {
    const world = seed({ fast: false });
    const after = put(world, "assistant", "earlier", {});
    put(world, "assistant", "one", {});
    put(world, "assistant", "two", {});
    put(world, "assistant", "three", {});
    expect(await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 59 })).toEqual({ catchUp: null });
  });

  it("counts only the rows that would be unread after the read position", async () => {
    const world = seed({ fast: false });
    put(world, "assistant", "before the read position", {});
    const after = put(world, "assistant", "read", {});
    put(world, "user", "the person wrote", {});
    put(world, "step", "", { tool: "shell", status: "done", summary: "ran", narration: null });
    put(world, "event", "noted", { type: "model-switched" });
    put(world, "assistant", "one", {});
    put(world, "assistant", "two", {});
    expect(await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 120 })).toEqual({ catchUp: null });
    put(world, "file", "notes.txt", {});
    const shown = await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 120 });
    expect(shown.catchUp?.count).toBe(3);
    expect(shown.catchUp?.after).toBe(after);
  });

  it("refuses an unknown conversation", async () => {
    const world = seed({ fast: false });
    await expect(readCatchUp(world.host, { conversation: "nope", after: 0, awayMinutes: 120 })).rejects.toBeInstanceOf(MethodError);
  });
});

describe("catch-up without a model", () => {
  it("lists the decisions and the finished work found in the rows", async () => {
    const world = seed({ fast: false });
    const after = put(world, "assistant", "read", {});
    world.advance(60_000);
    const started = put(world, "step", "Started Worker", { tool: "worker", status: "done", summary: "Started Worker", narration: null, worker: "wrk-ok" });
    put(world, "assistant", "Working on it.", {});
    const ask = put(world, "assistant", "Which date?", {
      choice: { question: "Which launch date?", options: [{ key: "A", label: "Monday" }, { key: "B", label: "Friday" }] },
    });
    put(world, "assistant", "Answered", {
      choice: { question: "Old question", options: [{ key: "A", label: "Yes" }, { key: "B", label: "No" }], answer: { by: "option", key: "A" } },
    });
    const run = put(world, "assistant", "Run this?", {
      run: { command: "npm publish", reason: "Publish the package", binding: BINDING, approval: "appr-1" },
    });
    put(world, "assistant", "Ran", {
      run: { command: "ls", reason: "List files", binding: BINDING, approval: "appr-2", outcome: { by: "dismissed" } },
    });
    const card = put(world, "card", "the nightly run failed", { routine: "rt-1", error: { code: "run_failed", message: "the nightly run failed" } });
    const file = put(world, "assistant", "Here it is.", { post: "file", attachments: [{ media: "med-1", name: "report.pdf", type: "application/pdf", size: 10 }] });
    world.advance(60_000);
    worker(world, "wrk-ok", "Refactor the parser", "done");
    const reaction = put(world, "assistant", "The parser refactor is done, but the tests failed.", {});
    worker(world, "wrk-bad", "Run the tests", "failed");
    worker(world, "wrk-old", "Old work", "failed", START - 3_600_000);
    worker(world, "wrk-seen", "Seen before leaving", "failed", world.clock, true);

    const result = await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 90 });
    expect(result.catchUp).toEqual({
      after,
      through: reaction,
      count: 8,
      source: "structure",
      done: [
        { message: id(file), kind: "file", text: "report.pdf" },
        { message: id(reaction), kind: "worker", text: "Refactor the parser" },
      ],
      decide: [
        { message: id(ask), kind: "ask", text: "Which launch date?" },
        { message: id(run), kind: "approval", text: "Publish the package" },
        { message: id(card), kind: "failed", text: "the nightly run failed" },
        { message: id(reaction), kind: "failed", text: "Run the tests" },
      ],
    });
    expect(started).toBeGreaterThan(after);
  });

  it("asks again on the next read instead of keeping the fallback", async () => {
    const world = seed({ fast: false });
    const after = three(world);
    expect((await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 90 })).catchUp?.source).toBe("structure");
    applyTaskUpdate(world.host.db, { tier: "fast", model: { account: "acct-1", model: "fast-model" } });
    world.answer = JSON.stringify({ done: [{ ref: 1, text: "Wrote the plan." }], decide: [] });
    expect((await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 90 })).catchUp?.source).toBe("model");
  });
});

describe("catch-up with a model", () => {
  it("gives the catch-up helper a 5-minute cache lifetime", async () => {
    const world = seed({ fast: true });
    const after = three(world);
    world.answer = JSON.stringify({ done: [], decide: [] });
    await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 75 });
    expect(world.requests[0]?.cacheTtl).toBe("5m");
  });

  it("uses comment text or a quote excerpt for an empty user line sent to the model", async () => {
    const world = seed({ fast: true });
    const after = three(world);
    put(world, "user", "", {
      comments: [{ source: "earlier", quote: "quoted passage", comment: "please check this" }],
    });
    put(world, "user", "", {
      comments: [{ source: "earlier", quote: "only the quote" }],
    });
    world.answer = JSON.stringify({ done: [], decide: [] });
    await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 75 });
    const prompt = world.requests[0]?.messages[0];
    const sent = prompt?.role === "user" ? prompt.text : "";
    expect(sent).toContain("Person: please check this");
    expect(sent).toContain("Person: only the quote");
  });

  it("asks the fast model once per read position and keeps its lines", async () => {
    const world = seed({ fast: true });
    const after = put(world, "assistant", "read", {});
    const merged = put(world, "assistant", "Merged the docs pull request.", {});
    const question = put(world, "assistant", "Should I also tag a release?", {});
    const ask = put(world, "assistant", "Pick one", {
      choice: { question: "Which launch date?", options: [{ key: "A", label: "Monday" }, { key: "B", label: "Friday" }] },
    });
    world.answer = `Here you go: ${JSON.stringify({
      done: [{ ref: 1, text: "Merged the docs pull request." }, { ref: 99, text: "Made up" }],
      decide: [
        { ref: 2, text: "Tag a release too?" },
        { ref: 3, text: "Pick a launch date." },
      ],
    })}`;

    const first = await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 75 });
    expect(first.catchUp).toEqual({
      after,
      through: ask,
      count: 3,
      source: "model",
      done: [{ message: id(merged), kind: "note", text: "Merged the docs pull request." }],
      decide: [
        { message: id(ask), kind: "ask", text: "Which launch date?" },
        { message: id(question), kind: "question", text: "Tag a release too?" },
      ],
    });
    expect(world.requests).toHaveLength(1);
    const prompt = world.requests[0]?.messages[0];
    expect(prompt?.role === "user" ? prompt.text : "").toContain("[2] Dev: Should I also tag a release?");
    expect(world.requests[0]?.model).toBe("fast-model");
    expect(world.host.db.prepare("SELECT kind, bot_id, conversation_id, turn_id, model, input, output FROM model_usage").all()).toEqual([
      { kind: "catch-up", bot_id: "bot-1", conversation_id: world.conversation, turn_id: null, model: "fast-model", input: 640, output: 70 },
    ]);

    const later = put(world, "assistant", "later", {});
    const again = await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 75 });
    expect(again.catchUp).toEqual({ ...first.catchUp, count: 4, through: later });
    expect(world.requests).toHaveLength(1);

    world.host.db
      .prepare("UPDATE messages SET data = json_set(data, '$.choice.answer', json('{\"by\":\"option\",\"key\":\"A\"}')) WHERE id = ?")
      .run(id(ask));
    const answered = await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 75 });
    expect(answered.catchUp?.decide).toEqual([{ message: id(question), kind: "question", text: "Tag a release too?" }]);
    expect(answered.catchUp?.done).toEqual(first.catchUp?.done);
    expect(world.requests).toHaveLength(1);
  });

  it("caps the text it sends to the model and keeps the newest rows", async () => {
    const world = seed({ fast: true });
    const after = put(world, "assistant", "read", {});
    for (let index = 0; index < 80; index += 1) put(world, "assistant", `row ${String(index)} ${"x".repeat(400)}`, {});
    world.answer = JSON.stringify({ done: [], decide: [] });
    await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 75 });
    const prompt = world.requests[0]?.messages[0];
    const sent = prompt?.role === "user" ? prompt.text : "";
    expect(sent.length).toBeLessThanOrEqual(13_000);
    expect(sent).toContain("row 79");
    expect(sent).not.toContain("row 0 ");
  });

  it("falls back to the structure when the answer is not JSON", async () => {
    const world = seed({ fast: true });
    const after = three(world);
    world.answer = "I could not summarise that.";
    const result = await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 75 });
    expect(result.catchUp?.source).toBe("structure");
  });
});

describe("dismissing a catch-up", () => {
  it("keeps it closed for the same read position only", async () => {
    const world = seed({ fast: false });
    const after = three(world);
    expect(dismissCatchUp(world.host.db, { conversation: world.conversation, after })).toEqual({});
    expect(dismissCatchUp(world.host.db, { conversation: world.conversation, after })).toEqual({});
    expect(await readCatchUp(world.host, { conversation: world.conversation, after, awayMinutes: 90 })).toEqual({ catchUp: null });
    expect((await readCatchUp(world.host, { conversation: world.conversation, after: after - 1, awayMinutes: 90 })).catchUp).not.toBeNull();
  });

  it("refuses an unknown conversation", () => {
    const world = seed({ fast: false });
    expect(() => dismissCatchUp(world.host.db, { conversation: "nope", after: 0 })).toThrow(MethodError);
  });
});

describe("catch-up in a team", () => {
  it("counts the members' rows in their seats after the read position", async () => {
    const world = seed({ fast: false });
    createBot(world.host.db, { id: "bot-2", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] }, iso(world.clock));
    createTeam(world.host.db, { id: "team-1", title: "Launch", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, iso(world.clock));
    const seat = seatOf(world.host.db, "team-1", "bot-2", iso(world.clock));
    world.conversation = "team-1";
    const after = put(world, "assistant", "read", {});
    world.advance(1000);
    world.conversation = seat;
    put(world, "assistant", "Scout found the bug.", {});
    const ask = put(world, "assistant", "Pick", {
      choice: { question: "Ship the fix now?", options: [{ key: "A", label: "Yes" }, { key: "B", label: "No" }] },
    });
    world.conversation = "team-1";
    put(world, "assistant", "Leader summary.", {});

    const result = await readCatchUp(world.host, { conversation: "team-1", after, awayMinutes: 90 });
    expect(result.catchUp?.count).toBe(3);
    expect(result.catchUp?.decide).toEqual([{ message: id(ask, seat), kind: "ask", text: "Ship the fix now?" }]);
  });
});

describe("catch-up callers", () => {
  it("answers the paired app and the local CLI and refuses a bot and a joined computer", async () => {
    const world = seed({ fast: false });
    const after = three(world);
    const insert = world.host.db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, ?, ?, ?)");
    insert.run("dev-app", "Laptop", "client", "key-a", iso(START));
    insert.run("dev-joined", "test-box", "joined", "key-b", iso(START));
    const services = { ...world.host, move: { assertAllows: () => undefined } } as unknown as Services;
    const read = { id: 1, method: "conversation.catchUp" as const, params: { conversation: world.conversation, after, awayMinutes: 90 } };
    const dismiss = { id: 2, method: "conversation.catchUp.dismiss" as const, params: { conversation: world.conversation, after } };
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId: world.conversation, turnId: "t", orchestrator: false };
    for (const caller of [bot, { kind: "device", id: "dev-joined" } as const]) {
      expect(await dispatch(services, caller, read)).toMatchObject({ ok: false, error: { code: "forbidden" } });
      expect(await dispatch(services, caller, dismiss)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(await dispatch(services, { kind: "device", id: "dev-app" }, read)).toMatchObject({ ok: true, result: { catchUp: { count: 3 } } });
    expect(await dispatch(services, { kind: "local" }, dismiss)).toEqual({ id: 2, ok: true, result: {} });
    expect(await dispatch(services, { kind: "device", id: "dev-app" }, read)).toEqual({ id: 1, ok: true, result: { catchUp: null } });
  });
});

interface World {
  host: LoopHost;
  conversation: string;
  clock: number;
  answer: string;
  requests: ModelRequest[];
  advance(ms: number): void;
}

const ids = new Map<string, string>();

function id(seq: number, conversation?: string): string {
  const found = ids.get(`${conversation ?? "main"}:${String(seq)}`);
  if (found === undefined) throw new Error(`no message at ${String(seq)}`);
  return found;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function seed(options: { fast: boolean }): World {
  ids.clear();
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-1", name: "Dev", chain: [{ account: "acct-1", model: "model-a" }] }, iso(START));
  if (options.fast) applyTaskUpdate(db, { tier: "fast", model: { account: "acct-1", model: "fast-model" } });
  const conversation = listBots(db).conversations.find((item) => item.bot === "bot-1" && item.kind === "main");
  if (conversation === undefined) throw new Error("no conversation");
  const world: World = {
    host: null as unknown as LoopHost,
    conversation: conversation.id,
    clock: START,
    answer: "",
    requests: [],
    advance(ms) {
      world.clock += ms;
    },
  };
  const provider: Provider = {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      world.requests.push(request);
      const events: ModelEvent[] = [
        { type: "text", text: world.answer },
        { type: "usage", input: 640, output: 70, cacheRead: 0, cacheWrite: null },
        { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
      ];
      return (async function* () {
        await Promise.resolve();
        yield* events;
      })();
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
  const account: ProviderAccount = { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
  world.host = {
    db,
    hub: new Hub(db),
    secrets: {} as SecretStore,
    fetch: () => Promise.reject(new Error("no network")),
    now: () => new Date(world.clock),
    loadProvider: () => Promise.resolve({ provider, account }),
  };
  return world;
}

function put(world: World, kind: "user" | "assistant" | "step" | "event" | "card" | "file", body: string, data: Record<string, unknown>): number {
  counter += 1;
  world.advance(1000);
  const stored = insertMessage(world.host.db, {
    id: `msg-${String(counter)}`,
    conversationId: world.conversation,
    kind,
    authorBotId: kind === "user" || kind === "event" ? null : "bot-1",
    turnId: null,
    text: body,
    data,
    createdAt: iso(world.clock),
    unread: false,
  });
  const main = listBots(world.host.db).conversations.find((item) => item.bot === "bot-1" && item.kind === "main")?.id;
  ids.set(`${world.conversation === main ? "main" : world.conversation}:${String(stored.seq)}`, stored.id);
  return stored.seq;
}

function three(world: World): number {
  const after = put(world, "assistant", "read", {});
  put(world, "assistant", "one", {});
  put(world, "assistant", "two", {});
  put(world, "assistant", "three", {});
  return after;
}

function worker(world: World, workerId: string, title: string, status: "done" | "failed", at = world.clock, seen = false): void {
  world.host.db
    .prepare(
      `INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, capabilities, started_at, updated_at, seen)
       VALUES (?, 'bot-1', ?, 'local-agent', 'do it', ?, ?, '{}', ?, ?, ?)`,
    )
    .run(workerId, world.conversation, status, title, iso(at - 1000), iso(at), seen ? 1 : 0);
}
