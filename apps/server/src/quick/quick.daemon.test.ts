import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureMissingError, featureMissingText, QUICK_LIFETIME_MS, supports, type Features, type Result } from "@chaeyn/classify-protocol";
import { gateBot } from "../approvals/gate.js";
import { backupData } from "../backup/backup.js";
import { callMethod } from "../cli/client.js";
import { listStoredMessages } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { compactTurn } from "../loop/compact.js";
import { botFolder } from "../permissions/paths.js";
import type { Services } from "../protocol/dispatch.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { QUICK_REFUSAL, quickToolRefused } from "./context.js";
import { expireQuick } from "./store.js";

const START = Date.parse("2026-03-01T08:00:00.000Z");
const running: RunningDaemon[] = [];
const dbs: DatabaseSync[] = [];
const pending: (() => void)[] = [];

afterEach(async () => {
  for (const release of pending.splice(0)) release();
  await pause(20);
  for (const db of dbs.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

type Script = (request: ModelRequest, call: number) => AsyncIterable<ModelEvent>;

interface World {
  readonly daemon: RunningDaemon;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly services: () => Services;
  readonly requests: ModelRequest[];
  script: Script;
  clock: number;
}

describe("quick chat", () => {
  it("opens one quick conversation per bot, keeps it out of the bot list, and expires it in 24 hours", async () => {
    const world = await boot();
    const first = await open(world, "ada");
    const again = await open(world, "ada");
    expect(first.conversation.kind).toBe("quick");
    expect(again.conversation.id).toBe(first.conversation.id);
    expect(first.expiresAt).toBe(new Date(START + QUICK_LIFETIME_MS).toISOString());
    const other = await open(world, "scout");
    expect(other.conversation.id).not.toBe(first.conversation.id);
    const listed = await callMethod(world.daemon.socketPath, "bot.list", {});
    expect(listed.conversations.map((conversation) => conversation.kind)).not.toContain("quick");
    await expect(callMethod(world.daemon.socketPath, "quick.open", { bot: "nobody" })).rejects.toThrow(/no bot/);

    await ask(world, first.conversation.id, "zebrafoxtrot one");
    world.clock = START + QUICK_LIFETIME_MS + 1000;
    const next = await open(world, "ada");
    expect(next.conversation.id).not.toBe(first.conversation.id);
    expect(count(world.db, "messages", first.conversation.id)).toBe(0);
    expect(count(world.db, "turns", first.conversation.id)).toBe(0);
    expect(world.db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(first.conversation.id)).toBeUndefined();
    expect(count(world.db, "messages", other.conversation.id)).toBe(0);
  });

  it("keeps a conversation whose turn is still running when it sweeps", async () => {
    const world = await boot();
    const quick = (await open(world, "ada")).conversation.id;
    const held = hold(world);
    const sent = await callMethod(world.daemon.socketPath, "conversation.send", { conversation: quick, id: randomUUID(), text: "slow" });
    await until(() => world.requests.length > 0);
    expect(expireQuick(world.db, new Date(START + QUICK_LIFETIME_MS + 5000))).toBe(0);
    held();
    await untilDone(world.db, sent.turn);
    expect(expireQuick(world.db, new Date(START + QUICK_LIFETIME_MS + 5000))).toBe(1);
  });

  it("answers with the SOUL, facts, profile, skills context and the main conversation's state, and offers only read tools", async () => {
    const world = await boot();
    await seedMemory(world);
    await ask(world, mainId(world, "ada"), "main-question-alpha");
    world.db.prepare("UPDATE conversations SET context_summary = ?, summarized_through_seq = 1 WHERE id = ?").run(
      "MAINSUMMARY invoice batch seven is open",
      mainId(world, "ada"),
    );
    const quick = (await open(world, "ada")).conversation.id;
    world.script = () => reply("quick-answer-1");
    const before = world.requests.length;
    await ask(world, quick, "What is open?");
    const request = world.requests[before];
    if (request === undefined) throw new Error("no quick request");
    const system = request.system ?? "";
    expect(system).toContain("Handles the Ada budget");
    expect(system).toContain("FACT-LINE-ONE");
    expect(system).toContain("PROFILE-LINE-ONE");
    expect(system).not.toContain("MAINSUMMARY invoice batch seven is open");
    expect(system).not.toContain("main-question-alpha");
    expect(system).toContain("# Quick chat");
    expect(system).not.toContain("Scout:");
    expect(system).not.toContain("classify worker start");
    const note = request.note ?? "";
    expect(note).toContain("MAINSUMMARY invoice batch seven is open");
    expect(note).toContain("main-question-alpha");
    expect(note).toContain("Scout:");
    expect(system).toContain("classify web search, classify history, classify connector search, and read-only classify connector call also run here.");
    const names = (request.tools ?? []).map((tool) => tool.name).sort();
    expect(names).toEqual(["read", "search", "shell"]);
    const userLines = request.messages.filter((message) => message.role === "user").map((message) => ("text" in message ? message.text : ""));
    expect(userLines).toEqual(["What is open?"]);
    const mainRequest = await askMainCapture(world, "second main question");
    expect((mainRequest.tools ?? []).map((tool) => tool.name)).toContain("write");
    expect(mainRequest.system ?? "").not.toContain("# Quick chat");
    const mainText = JSON.stringify(mainRequest.messages);
    expect(mainText).not.toContain("What is open?");
    expect(mainText).not.toContain("quick-answer-1");
  });

  it("keeps its instructions and tools the same when the main conversation moves", async () => {
    const world = await boot();
    await seedMemory(world);
    writeSoul(world, "scout", "## Role\nScouts competitor news.\n\n## Ongoing work\nChecking a launch item.\n");
    const quick = (await open(world, "ada")).conversation.id;
    const firstBefore = world.requests.length;
    await ask(world, quick, "quick-one");
    const first = world.requests[firstBefore];
    if (first === undefined) throw new Error("no first quick request");
    await ask(world, mainId(world, "ada"), "main-moves-after-quick-one");
    const secondBefore = world.requests.length;
    await ask(world, quick, "quick-two");
    const second = world.requests[secondBefore];
    if (second === undefined) throw new Error("no second quick request");
    expect(first.system).toContain("# Quick chat");
    expect(second.system).toBe(first.system);
    expect(second.tools).toEqual(first.tools);
    expect(second.note ?? "").toContain("Scout:");
    expect(second.note ?? "").toContain("# Main conversation, current state");
    expect(second.note ?? "").toContain("main-moves-after-quick-one");
    expect(JSON.stringify(first.messages)).not.toContain("main-moves-after-quick-one");
  });

  it("tells a quick turn which bots own what so it can answer out of scope in one line", async () => {
    const world = await boot();
    await seedMemory(world);
    writeSoul(world, "scout", "## Role\nScouts competitor news.\n");
    const quick = (await open(world, "ada")).conversation.id;
    world.script = () => reply("That is not my job. Scout handles it.");
    const before = world.requests.length;
    await ask(world, quick, "Find competitor news");
    const request = world.requests[before];
    const system = request?.system ?? "";
    expect(system).toContain("Out of scope");
    expect(system).toContain("Sales forecasts.");
    expect(system).toContain("it is not your job");
    expect(request?.note ?? "").toContain("- Scout: Role: Scouts competitor news.");
    expect(replies(world, quick)).toEqual(["That is not my job. Scout handles it."]);
  });

  it("refuses write tools, write maru commands and shell tricks with the fixed sentence, and changes nothing", async () => {
    const world = await boot();
    await seedMemory(world);
    const baseline = snapshot(world);
    const quick = (await open(world, "ada")).conversation.id;
    const calls = [
      ["write", { path: "note.txt", content: "x" }],
      ["edit", { path: "memory/facts.md", old: "FACT-LINE-ONE", new: "CHANGED" }],
      ["shell", { command: "maru soul set role pwned" }],
      ["shell", { command: "maru later --in 5 remind me" }],
      ["shell", { command: "maru routine add nightly" }],
      ["shell", { command: "maru bot message scout hello" }],
      ["shell", { command: "echo CHANGED > memory/facts.md" }],
      ["shell", { command: "maru doc text a.docx; touch pwned.txt" }],
      ["worker_start", { brief: "x" }],
    ] as const;
    const outcomes = await runCalls(world, quick, calls);
    for (const step of outcomes) {
      expect(step.status).toBe("denied");
      expect(step.result).toBe(QUICK_REFUSAL);
    }
    expect(outcomes).toHaveLength(calls.length);
    expect(existsSync(join(botFolder(world.dataDir, "ada"), "note.txt"))).toBe(false);
    expect(existsSync(join(botFolder(world.dataDir, "ada"), "pwned.txt"))).toBe(false);
    expect(snapshot(world)).toEqual(baseline);
  });

  it("lets a quick turn read, search, and read the main history", async () => {
    const world = await boot();
    await seedMemory(world);
    await ask(world, mainId(world, "ada"), "main-question-alpha");
    const quick = (await open(world, "ada")).conversation.id;
    const outcomes = await runCalls(world, quick, [
      ["read", { path: "memory/facts.md" }],
      ["search", { query: "FACT-LINE-ONE", path: "memory" }],
      ["history", { query: "alpha" }],
    ]);
    expect(outcomes.map((step) => step.status)).toEqual(["done", "done", "done"]);
    expect(outcomes[0]?.result).toContain("FACT-LINE-ONE");
    expect(outcomes[2]?.result).toContain("main-question-alpha");
  });

  it("refuses a bot turn in a quick chat every protocol method, even a read", async () => {
    const world = await boot();
    const quick = (await open(world, "ada")).conversation.id;
    const caller = { kind: "bot" as const, botId: "ada", conversationId: quick, turnId: "t", orchestrator: true };
    for (const method of ["bot.soul.update", "routine.create", "wake.create", "worker.start", "bot.message", "settings.update", "bot.list", "inspect.turns"]) {
      await expect(gateBot(world.services(), caller, method, {})).rejects.toThrow(QUICK_REFUSAL);
    }
    const main = { ...caller, conversationId: mainId(world, "ada") };
    await expect(gateBot(world.services(), main, "bot.list", {})).resolves.toBeUndefined();
  });

  it("never lets the main conversation or the history index see quick text", async () => {
    const world = await boot();
    await seedMemory(world);
    const quick = (await open(world, "ada")).conversation.id;
    await ask(world, quick, "zebrafoxtrot secret question");
    expect(indexed(world.db, "zebrafoxtrot")).toBe(0);
    await ask(world, mainId(world, "ada"), "quokkaindex main question");
    expect(indexed(world.db, "quokkaindex")).toBe(1);
    const found = await runCalls(world, mainId(world, "ada"), [["history", { query: "zebrafoxtrot" }]]);
    expect(found[0]?.result).toBe("No matches.");
    await callMethod(world.daemon.socketPath, "quick.clear", { bot: "ada" });
    expect(() => {
      world.db.exec("INSERT INTO messages_fts(messages_fts) VALUES('integrity-check')");
    }).not.toThrow();
    expect(indexed(world.db, "quokkaindex")).toBe(1);
  });

  it("does not compact a quick chat, and leaves SOUL, facts, profile, routines and later byte-for-byte after quick chats and a main compaction", async () => {
    const world = await boot();
    await seedMemory(world);
    await callMethod(world.daemon.socketPath, "routine.create", {
      id: randomUUID(),
      bot: "ada",
      name: "Weekly",
      prompt: "Summarize the week",
      schedule: { kind: "once", at: "2027-01-01T00:00:00.000Z" },
    });
    await callMethod(world.daemon.socketPath, "wake.create", { id: randomUUID(), bot: "ada", note: "check invoices", inMinutes: 1440 });
    const main = mainId(world, "ada");
    for (let index = 0; index < 4; index += 1) await ask(world, main, `main message ${String(index)}`);
    const baseline = snapshot(world);

    const quick = (await open(world, "ada")).conversation.id;
    await ask(world, quick, "zebrafoxtrot one");
    await runCalls(world, quick, [
      ["shell", { command: "maru soul set role pwned" }],
      ["write", { path: "memory/facts.md", content: "pwned" }],
    ]);
    await ask(world, quick, "zebrafoxtrot two");
    expect(snapshot(world)).toEqual(baseline);

    const summarizer: string[] = [];
    const loadProvider = (): Promise<{ provider: Provider; account: ProviderAccount }> =>
      Promise.resolve({
        provider: scripted((request) => {
          summarizer.push(JSON.stringify(request.messages));
          return reply("SUMMARY of the main chat");
        }),
        account: account(),
      });
    const common = {
      botId: "ada",
      now: () => new Date(),
      account: "acct-1",
      model: "model-a",
      db: world.db,
      secrets: world.daemon.secrets,
      fetch: () => Promise.reject(new Error("no network")),
      loadProvider,
      signal: new AbortController().signal,
      reason: "too-long" as const,
      extraTokens: 0,
    };
    const folded: number[] = [];
    expect((await compactTurn({ ...common, conversationId: quick, turnId: "none", onFolded: (fold) => folded.push(fold.length) })).folded).toBe(false);
    expect(summarizer).toEqual([]);
    expect(textOrNull(world.db.prepare("SELECT context_summary FROM conversations WHERE id = ?").get(quick) ?? {}, "context_summary")).toBeNull();

    expect((await compactTurn({ ...common, conversationId: main, turnId: "none", onFolded: (fold) => folded.push(fold.length) })).folded).toBe(true);
    expect(summarizer).toHaveLength(1);
    expect(summarizer[0]).toContain("main message 0");
    expect(summarizer[0]).not.toContain("zebrafoxtrot");
    expect(folded).toHaveLength(1);
    expect(snapshot(world)).toEqual(baseline);

    await ask(world, quick, "zebrafoxtrot three");
    expect(snapshot(world)).toEqual(baseline);
    expect(count(world.db, "skill_evidence", quick)).toBe(0);
  });

  it("clears a quick chat now, stopping a running answer", async () => {
    const world = await boot();
    const quick = (await open(world, "ada")).conversation.id;
    await ask(world, quick, "first");
    await callMethod(world.daemon.socketPath, "quick.clear", { bot: "ada" });
    expect(world.db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(quick)).toBeUndefined();
    expect(count(world.db, "messages", quick)).toBe(0);
    await expect(callMethod(world.daemon.socketPath, "quick.clear", { bot: "ada" })).resolves.toEqual({});

    const next = (await open(world, "ada")).conversation.id;
    expect(next).not.toBe(quick);
    hold(world);
    await callMethod(world.daemon.socketPath, "conversation.send", { conversation: next, id: randomUUID(), text: "slow" });
    await until(() => world.requests.length > 0);
    await callMethod(world.daemon.socketPath, "quick.clear", { bot: "ada" });
    expect(world.db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(next)).toBeUndefined();
  });

  it("continues in the main chat by copying the question and the answer as a person message", async () => {
    const world = await boot();
    const quick = (await open(world, "ada")).conversation.id;
    world.script = () => reply("quick-answer-1");
    await ask(world, quick, "How many invoices?");
    const page = await callMethod(world.daemon.socketPath, "conversation.read", { conversation: quick });
    const question = page.messages.find((message) => message.kind === "user");
    const answer = page.messages.find((message) => message.kind === "assistant");
    if (question === undefined || answer === undefined) throw new Error("no exchange");
    const mainBefore = listStoredMessages(world.db, mainId(world, "ada")).length;
    world.script = () => reply("noted in main");
    const newId = randomUUID();
    const sent = await callMethod(world.daemon.socketPath, "quick.continue", { conversation: quick, message: question.id, id: newId });
    expect(sent.message).toBe(newId);
    await untilDone(world.db, sent.turn);
    const rows = listStoredMessages(world.db, mainId(world, "ada")).map((row) => row.message);
    expect(rows).toHaveLength(mainBefore + 2);
    const copied = rows.find((message) => message.id === newId);
    if (copied?.kind !== "user") throw new Error("expected a person message");
    expect(copied.text).toBe("From a quick chat:\n\nQ: How many invoices?\n\nA: quick-answer-1");
    expect(textOrNull(world.db.prepare("SELECT author_bot_id FROM messages WHERE id = ?").get(newId) ?? {}, "author_bot_id")).toBeNull();
    expect(indexed(world.db, "invoices")).toBe(1);

    const again = await callMethod(world.daemon.socketPath, "quick.continue", { conversation: quick, message: question.id, id: newId });
    expect(again.message).toBe(newId);
    expect(listStoredMessages(world.db, mainId(world, "ada"))).toHaveLength(mainBefore + 2);

    await expect(
      callMethod(world.daemon.socketPath, "quick.continue", { conversation: quick, message: answer.id, id: randomUUID() }),
    ).rejects.toThrow(/not a question/);
    await expect(
      callMethod(world.daemon.socketPath, "quick.continue", { conversation: mainId(world, "ada"), message: question.id, id: randomUUID() }),
    ).rejects.toThrow(/no quick chat/);

    const release = hold(world);
    const slow = await callMethod(world.daemon.socketPath, "conversation.send", { conversation: quick, id: randomUUID(), text: "slow one" });
    await until(() => world.requests.some((request) => JSON.stringify(request.messages).includes("slow one")));
    const slowQuestion = (await callMethod(world.daemon.socketPath, "conversation.read", { conversation: quick })).messages.find(
      (message) => message.kind === "user" && message.text === "slow one",
    );
    if (slowQuestion === undefined) throw new Error("no slow question");
    await expect(
      callMethod(world.daemon.socketPath, "quick.continue", { conversation: quick, message: slowQuestion.id, id: randomUUID() }),
    ).rejects.toThrow(/no answer yet/);
    release();
    await untilDone(world.db, slow.turn);
  });

  it("leaves quick chats out of a backup", async () => {
    const world = await boot();
    const quick = (await open(world, "ada")).conversation.id;
    await ask(world, quick, "zebrafoxtrot backup");
    await ask(world, mainId(world, "ada"), "main stays");
    const file = join(world.dataDir, "..", "quick-backup.tar");
    await backupData({ dataDir: world.dataDir, file });
    const packed = join(world.dataDir, "..", "quick-backup-files");
    mkdirSync(packed);
    execFileSync("tar", ["-xf", file, "-C", packed]);
    const copy = new DatabaseSync(join(packed, DATABASE_FILENAME), { readOnly: true });
    try {
      const rows = copy.prepare("SELECT text FROM messages").all().map((row) => textOrNull(row, "text") ?? "");
      expect(rows.some((line) => line.includes("main stays"))).toBe(true);
      expect(rows.some((line) => line.includes("zebrafoxtrot"))).toBe(false);
      expect(copy.prepare("SELECT 1 FROM conversations WHERE kind = 'quick'").get()).toBeUndefined();
    } finally {
      copy.close();
    }
    expect(world.db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(quick)).toBeDefined();
  });

  it("is a feature an old server lacks: it is listed by a new server and missing from a list that predates it", async () => {
    const world = await boot();
    const version = await callMethod(world.daemon.socketPath, "app.version", { version: "0.1.0", minServer: "0.1.0" });
    for (const method of ["quick.open", "quick.clear", "quick.continue"] as const) {
      expect(supports(version.features ?? null, method)).toBe(true);
      expect(supports(["bot.list", "conversation.send"], method)).toBe(false);
      expect(() => {
        requireFeature(["bot.list", "conversation.send"], method);
      }).toThrow(FeatureMissingError);
      expect(() => {
        requireFeature(["bot.list", "conversation.send"], method);
      }).toThrow(featureMissingText({ side: "server", feature: method }));
      expect(() => {
        requireFeature(version.features ?? null, method);
      }).not.toThrow();
    }
  });

  it("recognizes only the read-only shell commands as allowed", () => {
    expect(quickToolRefused("shell", { command: "maru doc text mail/attachment.pdf" })).toBe(false);
    expect(quickToolRefused("shell", { command: "maru history alpha" })).toBe(false);
    expect(quickToolRefused("shell", { command: "maru web search alpha" })).toBe(false);
    expect(quickToolRefused("shell", { command: "maru connector search alpha" })).toBe(false);
    expect(quickToolRefused("shell", { command: "maru connector call mail read_message" })).toBe(false);
    expect(quickToolRefused("shell", { command: "classify doc text mail/attachment.pdf" })).toBe(false);
    expect(quickToolRefused("shell", { command: "classify history alpha" })).toBe(false);
    expect(quickToolRefused("shell", { command: "classify web search alpha" })).toBe(false);
    expect(quickToolRefused("shell", { command: "classify connector search alpha" })).toBe(false);
    expect(quickToolRefused("shell", { command: "classify connector call mail read_message" })).toBe(false);
    expect(quickToolRefused("shell", { command: "maru doc text a.pdf && rm -rf x" })).toBe(true);
    expect(quickToolRefused("shell", { command: "maru history a && rm -rf x" })).toBe(true);
    expect(quickToolRefused("shell", { command: "maru doc text $(whoami)" })).toBe(true);
    expect(quickToolRefused("shell", { command: "classify doc text a.pdf && rm -rf x" })).toBe(true);
    expect(quickToolRefused("shell", { command: "classify history a && rm -rf x" })).toBe(true);
    expect(quickToolRefused("shell", { command: "classify doc text $(whoami)" })).toBe(true);
    expect(quickToolRefused("shell", { command: "ls" })).toBe(true);
    expect(quickToolRefused("write", {})).toBe(true);
    expect(quickToolRefused("read", { path: "x" })).toBe(false);
  });
});

function requireFeature(features: Features, method: string): void {
  if (!supports(features, method)) throw new FeatureMissingError({ side: "server", feature: method });
}

async function boot(): Promise<World> {
  const { home, dataDir } = tempHome();
  const requests: ModelRequest[] = [];
  let services: Services | null = null;
  const world: World = {
    daemon: undefined as unknown as RunningDaemon,
    dataDir,
    db: undefined as unknown as DatabaseSync,
    services: () => {
      if (services === null) throw new Error("no services");
      return services;
    },
    requests,
    script: () => reply("ok"),
    clock: START,
  };
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    now: () => new Date(world.clock),
    ready: (value) => {
      services = value;
    },
    loadProvider: () =>
      Promise.resolve({
        provider: scripted((request) => {
          const call = requests.length;
          requests.push(request);
          return world.script(request, call);
        }),
        account: account(),
      }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  dbs.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  for (const bot of [
    { id: "ada", name: "Ada" },
    { id: "scout", name: "Scout" },
  ]) {
    await callMethod(daemon.socketPath, "bot.create", { id: bot.id, name: bot.name, chain: [{ account: "acct-1", model: "model-a" }] });
  }
  return Object.assign(world, { daemon, db });
}

function open(world: World, bot: string): Promise<Result<"quick.open">> {
  return callMethod(world.daemon.socketPath, "quick.open", { bot });
}

function mainId(world: World, botId: string): string {
  const row = world.db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main'").get(botId);
  if (row === undefined) throw new Error("no main conversation");
  return text(row, "id");
}

async function ask(world: World, conversation: string, body: string): Promise<string> {
  const sent = await callMethod(world.daemon.socketPath, "conversation.send", { conversation, id: randomUUID(), text: body });
  await untilDone(world.db, sent.turn);
  return sent.turn;
}

async function askMainCapture(world: World, body: string): Promise<ModelRequest> {
  const before = world.requests.length;
  await ask(world, mainId(world, "ada"), body);
  const request = world.requests[before];
  if (request === undefined) throw new Error("no main request");
  return request;
}

interface StepRow {
  readonly status: string;
  readonly result: string;
}

async function runCalls(
  world: World,
  conversation: string,
  calls: readonly (readonly [string, Record<string, unknown>])[],
): Promise<StepRow[]> {
  const first = world.requests.length;
  world.script = (_request, call) =>
    call === first
      ? events([
          ...calls.map(([name, args], index): ModelEvent => ({
            type: "tool_call",
            call: { id: `call-${String(index)}`, name, arguments: JSON.stringify(args) },
          })),
          done("tool_use"),
        ])
      : reply("done");
  const turn = await ask(world, conversation, "run the calls");
  world.script = () => reply("ok");
  return world.db
    .prepare("SELECT data FROM messages WHERE turn_id = ? AND kind = 'step' ORDER BY seq")
    .all(turn)
    .map((row) => {
      const data = JSON.parse(text(row, "data")) as { status: string; result?: string };
      return { status: data.status, result: data.result ?? "" };
    });
}

function hold(world: World): () => void {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  pending.push(release);
  world.script = () => {
    const late = events([{ type: "text", text: "late" }, done("end")]);
    return {
      [Symbol.asyncIterator]() {
        const inner = late[Symbol.asyncIterator]();
        return {
          async next(): Promise<IteratorResult<ModelEvent>> {
            await gate;
            return inner.next();
          },
        };
      },
    };
  };
  return release;
}

function writeSoul(world: World, botId: string, sections: string): void {
  const memory = join(botFolder(world.dataDir, botId), "memory");
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, "SOUL.md"), sections);
}

async function seedMemory(world: World): Promise<void> {
  writeSoul(world, "ada", "## Role\nHandles the Ada budget.\n\n## In scope\nInvoices and budgets.\n\n## Out of scope\nSales forecasts.\n");
  const memory = join(botFolder(world.dataDir, "ada"), "memory");
  writeFileSync(join(memory, "facts.md"), "FACT-LINE-ONE\n");
  await callMethod(world.daemon.socketPath, "profile.write", { text: "PROFILE-LINE-ONE\n", key: randomUUID() });
}

function snapshot(world: World): Record<string, string> {
  const memory = join(botFolder(world.dataDir, "ada"), "memory");
  const rows = (table: string): string => JSON.stringify(world.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  return {
    soul: readFileSync(join(memory, "SOUL.md")).toString("base64"),
    facts: readFileSync(join(memory, "facts.md")).toString("base64"),
    profile: readFileSync(join(world.dataDir, "profile.md")).toString("base64"),
    routines: rows("routines"),
    wakes: rows("wakes"),
    souls: rows("soul_changes"),
    skills: rows("skill_evidence"),
    hooks: rows("hooks"),
    workers: rows("workers"),
  };
}

function replies(world: World, conversation: string): string[] {
  return listStoredMessages(world.db, conversation).flatMap((row) =>
    row.message.kind === "assistant" && row.message.post === "reply" ? [row.message.text] : [],
  );
}

function count(db: DatabaseSync, table: "messages" | "turns" | "skill_evidence", conversation: string): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${table} WHERE conversation_id = ?`).get(conversation);
  if (row === undefined) throw new Error("no count");
  return int(row, "n");
}

function indexed(db: DatabaseSync, word: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH ?").get(`"${word}"`);
  if (row === undefined) throw new Error("no count");
  return int(row, "n");
}

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(id);
    if (row !== undefined && text(row, "status") === "done") return;
    await pause(5);
  }
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  throw new Error(`turn ${id} is ${row === undefined ? "missing" : `${text(row, "status")} ${textOrNull(row, "error") ?? ""}`}`);
}

async function until(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (ready()) return;
    await pause(5);
  }
  throw new Error("condition was not met");
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function scripted(stream: (request: ModelRequest) => AsyncIterable<ModelEvent>): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      return stream(request);
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function account(): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
}

function reply(body: string): AsyncIterable<ModelEvent> {
  return events([{ type: "text", text: body }, done("end")]);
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
