import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { AccountLog } from "../accounts/accounts.js";
import { createBot, listBots } from "../bots/bots.js";
import { provisionBotFolder } from "../bots/files.js";
import { insertMessage } from "../conversations/messages.js";
import { createTeam, seatOf } from "../conversations/teams.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { deliverTeamAnswer, launchHeld, sendConversation, startTurn, type LoopHost, type StoredToolCall } from "../loop/engine.js";
import { composeSystem, toContents } from "../loop/context.js";
import { SAME_RESULT_MIN_TOKENS } from "../loop/sent-result.js";
import { estimateTokens } from "../loop/tokens.js";
import { Hub } from "../protocol/hub.js";
import type { ModelEvent, ModelRequest, Provider } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { listSkills } from "../skills/skills.js";
import { runTool } from "../tools/run.js";
import {
  PSTACK_ADAPTER_NOTE,
  PSTACK_GUIDANCE_SECTION,
  PSTACK_GUIDES,
  PSTACK_UNAVAILABLE_TEXT,
  pstackGuidanceAvailable,
  readPstackGuideSync,
  startPstackGuidance,
} from "./guidance.js";
import { PSTACK_AGENTS, PSTACK_SKILLS, PSTACK_VERSION, provisionedPstackPath, shippedPstackRoot } from "./pstack.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];
const dirs: string[] = [];

interface LogEntry {
  readonly level: "info" | "error";
  readonly event: string;
  readonly fields: Readonly<Record<string, string>>;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-pstack-guidance-"));
  dirs.push(dir);
  return dir;
}

function captureLog(entries: LogEntry[]): AccountLog {
  return (level, event, fields) => {
    entries.push({ level, event, fields });
  };
}

afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      continue;
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

interface ToolFixture {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly conversationId: string;
}

function openToolFixture(): ToolFixture {
  const dataDir = tempDir();
  const db = openDatabase(join(dataDir, "maru.db"));
  dbs.push(db);
  migrate(db);
  createBot(db, { id: "bot-1", name: "Bot" }, NOW);
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return { db, dataDir, conversationId: conversation.id };
}

function insertReadCall(fixture: ToolFixture, path: string): { readonly turnId: string; readonly call: StoredToolCall } {
  const turnId = randomUUID();
  const messageId = randomUUID();
  fixture.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
       VALUES (?, ?, 'user', 'running', ?, '[]')`,
    )
    .run(turnId, fixture.conversationId, NOW);
  const args = JSON.stringify({ path });
  insertMessage(fixture.db, {
    id: messageId,
    conversationId: fixture.conversationId,
    kind: "step",
    authorBotId: "bot-1",
    turnId,
    text: "",
    data: {
      tool: "read",
      status: "running",
      summary: "",
      narration: null,
      callId: "call-1",
      arguments: args,
      batch: "batch-1",
    },
    createdAt: NOW,
    unread: false,
  });
  return {
    turnId,
    call: {
      id: "call-1",
      name: "read",
      arguments: args,
      botId: "bot-1",
      conversationId: fixture.conversationId,
      turnId,
      messageId,
      signal: new AbortController().signal,
    },
  };
}

function readSkillPath(fixture: ToolFixture, path: string, log?: AccountLog) {
  const { call } = insertReadCall(fixture, path);
  return runTool(
    { db: fixture.db, dataDir: fixture.dataDir, ...(log === undefined ? {} : { log }) },
    call,
  );
}

function makeTamperedBundle(): string {
  const root = tempDir();
  const manifest = JSON.stringify({ name: "pstack", version: PSTACK_VERSION, license: "MIT" });
  writeFileSync(join(root, "plugin.json"), manifest);
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), manifest);
  writeFileSync(
    join(root, "LICENSE"),
    "MIT License\n\nCopyright (c) 2026 Test Person\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n",
  );
  mkdirSync(join(root, "agents"), { recursive: true });
  for (const agent of PSTACK_AGENTS) writeFileSync(join(root, "agents", agent), "# Agent\n");
  for (let index = 0; index < PSTACK_SKILLS; index += 1) {
    const dir = join(root, "skills", `skill-${String(index + 1).padStart(2, "0")}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `# Skill ${String(index + 1)}\n`);
  }
  return root;
}

function vendoredGuide(name: string): string {
  const root = shippedPstackRoot();
  if (root === null) throw new Error("the vendor tree is missing");
  const raw = readFileSync(join(root, "skills", name, "SKILL.md"), "utf8");
  return raw.endsWith("\n") ? raw.slice(0, -1) : raw;
}

describe("pstack guidance prompt", () => {
  it("keeps one constant section within 90 tokens and lists only the allowlisted guides", () => {
    expect(PSTACK_GUIDES).toEqual([
      "how",
      "why",
      "architect",
      "reframe",
      "sharpen",
      "figure-it-out",
      "interrogate",
      "blast-radius",
      "tdd",
    ]);
    expect(estimateTokens(PSTACK_GUIDANCE_SECTION)).toBeLessThanOrEqual(90);
    expect(PSTACK_GUIDANCE_SECTION).toContain("analysis, research, design, development");
    expect(PSTACK_GUIDANCE_SECTION).toContain("why something keeps happening");
    expect(PSTACK_GUIDANCE_SECTION).toContain("Otherwise read none and use ordinary skills");
    expect(PSTACK_GUIDANCE_SECTION).toContain("Chat, status and simple lookups read none");
    for (const guide of PSTACK_GUIDES) expect(PSTACK_GUIDANCE_SECTION).toContain(guide);
    expect(PSTACK_GUIDANCE_SECTION).not.toContain("poteto-mode");
  });

  it("adds the identical section only when enabled", () => {
    const base = {
      instructions: "Be brief.",
      profile: "",
      facts: "",
      brief: "",
      decisions: "",
      skills: [],
      connections: [],
      reactions: [],
    };
    const without = composeSystem(base);
    const first = composeSystem({ ...base, pstackGuidance: true });
    const second = composeSystem({ ...base, pstackGuidance: true });
    expect(without).not.toContain(PSTACK_GUIDANCE_SECTION);
    expect(first).toContain(PSTACK_GUIDANCE_SECTION);
    expect(second).toBe(first);
    expect(first.indexOf("# Skills")).toBeLessThan(first.indexOf("# Pstack guides"));
    expect(first.indexOf("# Pstack guides")).toBeLessThan(first.indexOf("# Routing"));
  });
});

describe("pstack guide read resolver", () => {
  it("returns every allowlisted guide with the adapter and rejects other names", async () => {
    const fixture = openToolFixture();
    expect((await startPstackGuidance(fixture.dataDir)).ok).toBe(true);
    for (const guide of PSTACK_GUIDES) {
      const result = await readSkillPath(fixture, `skill:pstack/${guide}`);
      expect(result.status, guide).toBe("done");
      expect(result.text, guide).toBe(`${PSTACK_ADAPTER_NOTE}\n\n${vendoredGuide(guide)}`);
      expect(estimateTokens(result.text), guide).toBeGreaterThanOrEqual(SAME_RESULT_MIN_TOKENS);
    }
    for (const name of ["poteto-mode", "unknown", "..", "../how", "how/../why"]) {
      const rejected = await readSkillPath(fixture, `skill:pstack/${name}`);
      expect(rejected, name).toMatchObject({ status: "failed", text: "No such skill" });
    }
  });

  it("keeps a person's own skill named how on skill:how and out of the pstack namespace", async () => {
    const fixture = openToolFixture();
    mkdirSync(join(fixture.dataDir, "skills", "how"), { recursive: true });
    writeFileSync(
      join(fixture.dataDir, "skills", "how", "SKILL.md"),
      "---\nname: how\ndescription: My own how skill.\n---\nOWN-HOW-BODY\n",
    );
    expect((await startPstackGuidance(fixture.dataDir)).ok).toBe(true);
    const own = await readSkillPath(fixture, "skill:how");
    expect(own.status).toBe("done");
    expect(own.text).toContain("OWN-HOW-BODY");
    expect(own.text).not.toContain(PSTACK_ADAPTER_NOTE);
    const pstack = await readSkillPath(fixture, "skill:pstack/how");
    expect(pstack.status).toBe("done");
    expect(pstack.text).toContain(PSTACK_ADAPTER_NOTE);
    expect(pstack.text).toContain(vendoredGuide("how"));
    expect(pstack.text).not.toContain("OWN-HOW-BODY");
    const names = listSkills(fixture.dataDir).map((skill) => skill.name);
    expect(names).toContain("how");
    for (const guide of PSTACK_GUIDES.filter((name) => name !== "how")) expect(names).not.toContain(guide);
  });

  it("does not resend a repeated guide body through the existing unchanged-result handling", async () => {
    const fixture = openToolFixture();
    expect((await startPstackGuidance(fixture.dataDir)).ok).toBe(true);
    const first = await readSkillPath(fixture, "skill:pstack/why");
    expect(first.status).toBe("done");
    const row = (id: string, result: string) => ({
      message: {
        id,
        conversation: fixture.conversationId,
        seq: 1,
        turn: null,
        createdAt: NOW,
        replaced: false,
        kind: "step",
      },
      step: {
        tool: "read",
        status: "done",
        summary: "Read skill:pstack/why",
        narration: null,
        callId: `call-${id}`,
        arguments: JSON.stringify({ path: "skill:pstack/why" }),
        batch: "batch",
        result,
      },
      output: null,
    });
    const contents = toContents([
      row("step-a", first.text),
      row("step-b", first.text),
    ] as unknown as Parameters<typeof toContents>[0]);
    const texts = contents.flatMap((item) => (item.role === "tool" ? [item.text] : []));
    expect(texts).toEqual([first.text, "[Same text as result:step-a. It has not changed.]"]);
  });

  it("logs each guide read with metadata only and never logs guide or message text", async () => {
    const fixture = openToolFixture();
    const entries: LogEntry[] = [];
    const log = captureLog(entries);
    expect((await startPstackGuidance(fixture.dataDir, log)).ok).toBe(true);
    const messageId = randomUUID();
    insertMessage(fixture.db, {
      id: messageId,
      conversationId: fixture.conversationId,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "PRIVATE-MESSAGE-TEXT-2736",
      data: { attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    const guideRead = insertReadCall(fixture, "skill:pstack/why");
    const ok = await runTool({ db: fixture.db, dataDir: fixture.dataDir, log }, guideRead.call);
    expect(ok.status).toBe("done");
    const failedRead = insertReadCall(fixture, "skill:pstack/unknown");
    const failed = await runTool({ db: fixture.db, dataDir: fixture.dataDir, log }, failedRead.call);
    expect(failed.status).toBe("failed");
    const readLines = entries.filter((entry) => entry.event === "pstack-read");
    expect(readLines).toHaveLength(2);
    expect(readLines[0]).toEqual({
      level: "info",
      event: "pstack-read",
      fields: {
        skill: "why",
        version: PSTACK_VERSION,
        conversation: fixture.conversationId,
        turn: guideRead.turnId,
        result: "ok",
      },
    });
    expect(readLines[1]?.fields).toMatchObject({
      skill: "unknown",
      version: PSTACK_VERSION,
      conversation: fixture.conversationId,
      turn: failedRead.turnId,
      result: "failed",
    });
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain("PRIVATE-MESSAGE-TEXT-2736");
    expect(serialized).not.toContain("Answer from the record");
    expect(serialized).not.toContain("OWN-HOW-BODY");
  });

  it("fails open and logs the verification reason once for a tampered bundle", async () => {
    const fixture = openToolFixture();
    const entries: LogEntry[] = [];
    const log = captureLog(entries);
    const tampered = makeTamperedBundle();
    const first = await startPstackGuidance(fixture.dataDir, log, tampered);
    expect(first.ok).toBe(false);
    const second = await startPstackGuidance(fixture.dataDir, log, tampered);
    expect(second.ok).toBe(false);
    expect(pstackGuidanceAvailable(fixture.dataDir)).toBe(false);
    const unavailable = entries.filter((entry) => entry.event === "pstack-unavailable");
    expect(unavailable).toHaveLength(1);
    expect(unavailable[0]?.fields).toMatchObject({ version: PSTACK_VERSION });
    expect(unavailable[0]?.fields["reason"]).toContain("digest");

    const read = await readSkillPath(fixture, "skill:pstack/why", log);
    expect(read).toMatchObject({ status: "done", text: PSTACK_UNAVAILABLE_TEXT });
    expect(entries.filter((entry) => entry.event === "pstack-unavailable")).toHaveLength(1);
    expect(entries.filter((entry) => entry.event === "pstack-read")).toMatchObject([
      { fields: { skill: "why", version: PSTACK_VERSION, result: "failed" } },
    ]);
    const rejected = await readSkillPath(fixture, "skill:pstack/poteto-mode", log);
    expect(rejected).toMatchObject({ status: "failed", text: "No such skill" });
    expect(readPstackGuideSync(fixture.dataDir, "pstack/why")).toMatchObject({ ok: false, rejected: false });
  });

  it("fails open when the provisioned tree changes after startup", async () => {
    const fixture = openToolFixture();
    const entries: LogEntry[] = [];
    const log = captureLog(entries);
    expect((await startPstackGuidance(fixture.dataDir, log)).ok).toBe(true);
    writeFileSync(join(provisionedPstackPath(fixture.dataDir), "skills", "why", "SKILL.md"), "tampered\n");
    const read = await readSkillPath(fixture, "skill:pstack/why", log);
    expect(read).toMatchObject({ status: "done", text: PSTACK_UNAVAILABLE_TEXT });
    expect(pstackGuidanceAvailable(fixture.dataDir)).toBe(false);
    expect(entries.filter((entry) => entry.event === "pstack-unavailable")).toHaveLength(1);
    const again = await readSkillPath(fixture, "skill:pstack/why", log);
    expect(again).toMatchObject({ status: "done", text: PSTACK_UNAVAILABLE_TEXT });
    expect(entries.filter((entry) => entry.event === "pstack-unavailable")).toHaveLength(1);
  });

  it("does not change the bot's role, permissions or model settings on a read", async () => {
    const fixture = openToolFixture();
    expect((await startPstackGuidance(fixture.dataDir)).ok).toBe(true);
    fixture.db
      .prepare(
        "UPDATE bots SET permission_mode = 'read-only', fallback_chain = ?, effort = 'high', orchestrator = 1 WHERE id = 'bot-1'",
      )
      .run(JSON.stringify([{ account: "acct-1", model: "model-a" }]));
    fixture.db
      .prepare("UPDATE conversations SET model_override = 'model-a', effort = 'high', permission_mode = 'read-only' WHERE id = ?")
      .run(fixture.conversationId);
    const botBefore = fixture.db.prepare("SELECT * FROM bots WHERE id = 'bot-1'").get();
    const conversationBefore = fixture.db.prepare("SELECT * FROM conversations WHERE id = ?").get(fixture.conversationId);
    const { turnId, call } = insertReadCall(fixture, "skill:pstack/architect");
    fixture.db.prepare("UPDATE turns SET team = json_object('role', 'answer') WHERE id = ?").run(turnId);
    const turnBefore = fixture.db.prepare("SELECT * FROM turns WHERE id = ?").get(turnId);
    const read = await runTool({ db: fixture.db, dataDir: fixture.dataDir }, call);
    expect(read.status).toBe("done");
    expect(fixture.db.prepare("SELECT * FROM bots WHERE id = 'bot-1'").get()).toEqual(botBefore);
    expect(fixture.db.prepare("SELECT * FROM conversations WHERE id = ?").get(fixture.conversationId)).toEqual(conversationBefore);
    expect(fixture.db.prepare("SELECT * FROM turns WHERE id = ?").get(turnId)).toEqual(turnBefore);
  });
});

interface EngineWorld {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly conversationId: string;
  readonly host: LoopHost;
  readonly requests: ModelRequest[];
}

async function openEngineWorld(): Promise<EngineWorld> {
  const file = tempDatabaseFile();
  const db = openDatabase(file);
  dbs.push(db);
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  const conversation = listBots(db).conversations.find((item) => item.bot === "bot-1" && item.kind === "main");
  if (conversation === undefined) throw new Error("no main conversation");
  const dataDir = dirname(file);
  await provisionBotFolder(dataDir, "bot-1", "Bot");
  const requests: ModelRequest[] = [];
  const fake: Provider = {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      return events([{ type: "text", text: "ok" }, done()]);
    },
    classify: (error) => ({
      failure: "network",
      action: "stop",
      retryAfterSeconds: null,
      message: error instanceof Error ? error.message : "failed",
    }),
  };
  const hub = new Hub(db);
  const host: LoopHost = {
    db,
    hub,
    secrets: memorySecrets(),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(NOW),
    wait: () => Promise.resolve(),
    dataDir,
    loadProvider: () =>
      Promise.resolve({
        provider: fake,
        account: {
          id: "acct-1",
          provider: "anthropic",
          wire: "messages",
          baseUrl: "https://example.test/v1",
          apiKey: "test-key",
        },
      }),
  };
  return { db, dataDir, conversationId: conversation.id, host, requests };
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

function done(): ModelEvent {
  return { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined };
}

function memorySecrets(): SecretStore {
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: () => Promise.resolve(),
    get: () => Promise.resolve(null),
    delete: () => Promise.resolve(),
    ids: () => Promise.resolve([]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

async function settle(db: DatabaseSync, turnId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status, queued FROM turns WHERE id = ?").get(turnId);
    const status = row?.["status"];
    if (status !== "running" && status !== "queued") return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`turn ${turnId} did not finish`);
}

describe("pstack guidance in bot turns", () => {
  it("adds the same section to direct and team turns and keeps it for Worker-update turns in the same conversation", async () => {
    const world = await openEngineWorld();
    expect((await startPstackGuidance(world.dataDir)).ok).toBe(true);
    const direct = sendConversation(world.host, { conversation: world.conversationId, id: "msg-direct", text: "What is the status?" });
    await settle(world.db, direct.turn);
    const directSystem = world.requests.at(-1)?.system ?? "";
    expect(directSystem).toContain(PSTACK_GUIDANCE_SECTION);

    const again = sendConversation(world.host, { conversation: world.conversationId, id: "msg-direct-2", text: "Thanks." });
    await settle(world.db, again.turn);
    expect(world.requests.at(-1)?.system).toBe(directSystem);

    for (const trigger of ["worker", "worker-stream"] as const) {
      const update = startTurn(world.host, {
        conversationId: world.conversationId,
        trigger: trigger as "worker",
        prompt: `Worker update ${trigger}`,
      });
      await settle(world.db, update.turn);
      const updateSystem = world.requests.at(-1)?.system ?? "";
      expect(updateSystem, trigger).toContain(PSTACK_GUIDANCE_SECTION);
      expect(updateSystem, trigger).toBe(directSystem);
    }

    createBot(world.db, { id: "bot-2", name: "Other" }, NOW);
    createTeam(world.db, { id: "team-1", title: "Alpha", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, NOW);
    const seat = seatOf(world.db, "team-1", "bot-1", NOW);
    const launches = deliverTeamAnswer(world.host, {
      conversationId: seat,
      team: { conversation: "team-1", post: "post-1" },
      text: "Design the data model for a new team notes feature.",
    });
    if (launches[0] === undefined) throw new Error("no team turn");
    for (const id of launches) launchHeld(world.host, id);
    await settle(world.db, launches[0]);
    expect(world.requests.at(-1)?.system).toContain(PSTACK_GUIDANCE_SECTION);
  });

  it("omits the section for coding Worker conversations and quick conversations without alternating", async () => {
    const world = await openEngineWorld();
    expect((await startPstackGuidance(world.dataDir)).ok).toBe(true);
    world.db
      .prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('worker-1', 'bot-1', 'worker', ?)")
      .run(NOW);
    const worker = startTurn(world.host, { conversationId: "worker-1", trigger: "worker", prompt: "Coding Worker update" });
    await settle(world.db, worker.turn);
    expect(world.requests.at(-1)?.system).not.toContain(PSTACK_GUIDANCE_SECTION);

    world.db
      .prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('quick-1', 'bot-1', 'quick', ?)")
      .run(NOW);
    const quick = sendConversation(world.host, { conversation: "quick-1", id: "msg-quick", text: "Good morning" });
    await settle(world.db, quick.turn);
    const quickSystem = world.requests.at(-1)?.system ?? "";
    expect(quickSystem).not.toContain(PSTACK_GUIDANCE_SECTION);
    const quickWorker = startTurn(world.host, {
      conversationId: "quick-1",
      trigger: "worker",
      prompt: "Worker update in quick",
    });
    await settle(world.db, quickWorker.turn);
    const quickWorkerSystem = world.requests.at(-1)?.system ?? "";
    expect(quickWorkerSystem).not.toContain(PSTACK_GUIDANCE_SECTION);
    expect(quickWorkerSystem).toBe(quickSystem);
  });

  it("omits the section and logs once when the bundle fails verification, and the turn completes", async () => {
    const world = await openEngineWorld();
    const entries: LogEntry[] = [];
    const log = captureLog(entries);
    const tampered = makeTamperedBundle();
    const verification = await startPstackGuidance(world.dataDir, log, tampered);
    expect(verification.ok).toBe(false);
    const sent = sendConversation(world.host, { conversation: world.conversationId, id: "msg-tampered", text: "What is the status?" });
    await settle(world.db, sent.turn);
    const status = world.db.prepare("SELECT status FROM turns WHERE id = ?").get(sent.turn)?.["status"];
    expect(status).toBe("done");
    const system = world.requests.at(-1)?.system ?? "";
    expect(system).toContain("# Classify");
    expect(system).not.toContain(PSTACK_GUIDANCE_SECTION);
    expect(entries.filter((entry) => entry.event === "pstack-unavailable")).toHaveLength(1);
    const second = sendConversation(world.host, { conversation: world.conversationId, id: "msg-tampered-2", text: "Thanks." });
    await settle(world.db, second.turn);
    expect(world.requests.at(-1)?.system).not.toContain(PSTACK_GUIDANCE_SECTION);
    expect(entries.filter((entry) => entry.event === "pstack-unavailable")).toHaveLength(1);
  });
});
