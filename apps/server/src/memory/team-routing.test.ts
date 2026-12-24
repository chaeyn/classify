import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, Message, Params, Result } from "@chaeyn/classify-protocol";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { QUICK_REFUSAL } from "../quick/context.js";
import type { ModelEvent, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { serial } from "./team.js";
import { teamMemoryPromptFor } from "./team-prompt.js";
import { normalizedRoutingNames, readRoutingForRouter, routingLearned, ROUTING_RULE_CAP, ROUTING_TOKEN_CAP } from "./team-routing.js";

type EventMessage = Extract<Message, { kind: "event" }> & {
  readonly teamRouting: NonNullable<Extract<Message, { kind: "event" }>["teamRouting"]>;
};

const running: RunningDaemon[] = [];
const dbs: DatabaseSync[] = [];
const turns: string[] = [];

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const db of dbs.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly teamId: string;
}

async function boot(): Promise<World> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: provider(), account: account() }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  dbs.push(db);
  db.prepare(
    `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
     VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  for (const [id, name] of [
    ["lead", "Lead"],
    ["ada", "Ada"],
    ["scout", "Scout"],
    ["other", "Other"],
  ] as const) {
    await callMethod(daemon.socketPath, "bot.create", { id, name, chain: [{ account: "acct-1", model: "model-a" }] });
  }
  const teamId = "team-1";
  await callMethod(daemon.socketPath, "team.create", {
    id: teamId,
    title: "Launch",
    coordinator: "lead",
    members: ["lead", "ada", "scout"],
  });
  return { daemon, home, dataDir, db, teamId };
}

function account(): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
}

function provider(): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      return events(reply(request.tools?.some((tool) => tool.name === "team_route") === true ? "no route" : "ok"));
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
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

async function untilIdle(db: DatabaseSync): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT count(*) AS n FROM turns WHERE status = 'running'").get();
    if (row !== undefined && Number(row["n"]) === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("turns still running");
}

async function post(
  world: World,
  id: string,
  body: string,
  options: { readonly replyTo?: string } = {},
): Promise<void> {
  await callMethod(world.daemon.socketPath, "conversation.send", {
    conversation: world.teamId,
    id,
    text: body,
    ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
  });
  await untilIdle(world.db);
}

async function reroute(world: World, postId: string, bot: string): Promise<void> {
  await callMethod(world.daemon.socketPath, "team.reroute", { post: postId, bot, key: randomUUID() });
  await untilIdle(world.db);
}

async function readRouting(world: World, team = world.teamId): Promise<Result<"team.routing.read">> {
  return callMethod(world.daemon.socketPath, "team.routing.read", { team });
}

async function changeRouting(world: World, params: Params<"team.routing.change">): Promise<Result<"team.routing.change">> {
  return callMethod(world.daemon.socketPath, "team.routing.change", { ...params, team: params.team ?? world.teamId });
}

async function addRule(world: World, about: string, bot: string): Promise<Result<"team.routing.change">> {
  return changeRouting(world, { op: "add", key: randomUUID(), about, bot });
}

async function routingEvents(world: World): Promise<EventMessage[]> {
  const page = await callMethod(world.daemon.socketPath, "conversation.read", { conversation: world.teamId });
  return page.messages.filter(
    (message): message is EventMessage => message.kind === "event" && message.teamRouting !== undefined,
  );
}

function teamFolder(world: World, team = world.teamId): string {
  return join(world.dataDir, "teams", team);
}

function routingFile(world: World, team = world.teamId): string {
  return join(teamFolder(world, team), "memory", "routing.md");
}

function supersededFile(world: World, team = world.teamId): string {
  return join(teamFolder(world, team), "memory", "superseded.md");
}

function writeRouting(world: World, content: string, team = world.teamId): void {
  mkdirSync(dirname(routingFile(world, team)), { recursive: true });
  writeFileSync(routingFile(world, team), content);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function ruleLine(about: string, bot: string, learned: boolean, date: string, name: string): string {
  return `- Posts like "${about}" are answered by ${name} [bot:${bot}${learned ? " learned" : ""}] (as of ${date})`;
}

function routerHost(world: World): { readonly db: DatabaseSync; readonly dataDir: string; readonly now: () => Date } {
  return { db: world.db, dataDir: world.dataDir, now: () => new Date() };
}

function addLogRow(
  world: World,
  row: {
    readonly id: string;
    readonly text: string;
    readonly corrections: readonly Record<string, unknown>[];
    readonly updatedAt: string;
    readonly named?: readonly string[];
    readonly quotedAuthor?: string | null;
    readonly roles?: readonly { readonly bot: string; readonly role: string }[];
    readonly data?: Record<string, unknown>;
    readonly skipMessage?: boolean;
  },
): void {
  if (row.skipMessage !== true) {
    world.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
         VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE conversation_id = ?), 'user', NULL, ?, ?, NULL, ?)`,
      )
      .run(
        row.id,
        world.teamId,
        world.teamId,
        row.text,
        row.data === undefined ? null : JSON.stringify(row.data),
        row.updatedAt,
      );
  }
  const context = {
    post: row.text,
    leader: "lead",
    members: [
      { id: "lead", name: "Lead", scope: "Lead" },
      { id: "ada", name: "Ada", scope: "Ada" },
      { id: "scout", name: "Scout", scope: "Scout" },
    ],
    named: row.named ?? [],
    quotedAuthor: row.quotedAuthor ?? null,
    recent: [],
  };
  world.db
    .prepare(
      `INSERT INTO team_route_log (id, conversation_id, post_id, context, attempts, backend, roles, corrections, created_at, updated_at)
       VALUES (?, ?, ?, ?, '[]', 'rules', ?, ?, ?, ?)`,
    )
    .run(
      `log-${row.id}`,
      world.teamId,
      row.id,
      JSON.stringify(context),
      JSON.stringify(row.roles ?? [{ bot: "lead", role: "answer" }]),
      JSON.stringify(row.corrections),
      row.updatedAt,
      row.updatedAt,
    );
}

function seatOf(world: World, botId: string): string {
  const row = world.db
    .prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ? AND bot_id = ?")
    .get(world.teamId, botId);
  if (row === undefined) throw new Error(`no seat for ${botId}`);
  return text(row, "id");
}

function mainOf(world: World, botId: string): string {
  const row = world.db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main'").get(botId);
  if (row === undefined) throw new Error(`no main for ${botId}`);
  return text(row, "id");
}

function quickOf(world: World, botId: string): string {
  const id = `quick-${botId}`;
  world.db
    .prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'quick', ?)")
    .run(id, botId, new Date().toISOString());
  return id;
}

function addTurn(
  world: World,
  input: {
    readonly conversationId: string;
    readonly trigger: string;
    readonly team?: string;
    readonly role?: string;
    readonly planStep?: string;
  },
): string {
  const id = randomUUID();
  const team =
    input.role === undefined && input.team === undefined
      ? null
      : JSON.stringify({
          conversation: input.team ?? world.teamId,
          post: "p1",
          ...(input.role === undefined ? {} : { role: input.role }),
        });
  world.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, team, plan_step)
       VALUES (?, ?, ?, 'running', ?, '[]', ?, ?)`,
    )
    .run(id, input.conversationId, input.trigger, new Date().toISOString(), team, input.planStep ?? null);
  return id;
}

function envFor(turnId: string, botId: string, conversationId: string): NodeJS.ProcessEnv {
  const token = beginTurnToken({ turnId, botId, conversationId });
  turns.push(turnId);
  return { [TURN_TOKEN_ENV]: token };
}

async function waitPendingApproval(world: World): Promise<Approval> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const listed = await callMethod(world.daemon.socketPath, "approval.list", {});
    const pending = listed.approvals.find((item) => item.state === "pending" && item.tool === "team.routing.change");
    if (pending !== undefined) return pending;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("no pending approval");
}

async function resolveApproval(world: World, id: string, decision: "allow-once" | "deny"): Promise<void> {
  await callMethod(world.daemon.socketPath, "approval.resolve", { id, decision, key: randomUUID() });
}

function turnFor(world: World, post: string, bot: string): { readonly id: string; readonly conversation: string } {
  const row = world.db
    .prepare(
      `SELECT turns.id AS id, turns.conversation_id AS conversation FROM turns
       JOIN conversations ON conversations.id = turns.conversation_id
       WHERE turns.team_post_id = ? AND conversations.bot_id = ?
       ORDER BY turns.rowid DESC LIMIT 1`,
    )
    .get(post, bot);
  if (row === undefined) throw new Error(`no turn for ${bot} on ${post}`);
  return { id: text(row, "id"), conversation: text(row, "conversation") };
}

function turnToken(turnId: string, botId: string, conversationId: string): Record<string, string> {
  const token = beginTurnToken({ turnId, botId, conversationId });
  turns.push(turnId);
  return { [TURN_TOKEN_ENV]: token };
}

describe("team routing rules", () => {
  it("learns a rule from a reroute without a thread row and lists it in routing rules", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    expect(readFileSync(routingFile(world), "utf8")).toBe(
      `${ruleLine("upload, beta", "ada", true, today(), "Ada")}\n`,
    );
    const listed = await readRouting(world);
    expect(listed).toEqual({
      rules: [
        {
          text: 'Posts matching keywords "upload, beta" are answered by Ada',
          about: "upload, beta",
          bot: "ada",
          learned: true,
          active: true,
          date: today(),
        },
      ],
      tokens: expect.any(Number) as number,
      cap: ROUTING_TOKEN_CAP,
      max: ROUTING_RULE_CAP,
    });
    expect(await routingEvents(world)).toEqual([]);
    const removed = await changeRouting(world, { op: "remove", key: randomUUID(), old: "upload, beta" });
    expect(removed.rules).toEqual([]);
    expect((await routingEvents(world)).map((event) => event.teamRouting.op)).toEqual(["remove"]);
  });

  it("learns a rule from a handoff", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    const leadTurn = turnFor(world, "p1", "lead");
    await callMethod(
      world.daemon.socketPath,
      "team.handoff",
      { bot: "Scout", key: "k-handoff" },
      undefined,
      turnToken(leadTurn.id, "lead", leadTurn.conversation),
    );
    await untilIdle(world.db);
    await routingLearned(world.db);
    const listed = await readRouting(world);
    expect(listed.rules.map((rule) => [rule.about, rule.bot, rule.learned])).toEqual([["upload, beta", "scout", true]]);
    expect(await routingEvents(world)).toEqual([]);
  });

  it("learns a rule from a re-mention", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await post(world, "p2", "@Ada upload a beta");
    await routingLearned(world.db);
    const listed = await readRouting(world);
    expect(listed.rules.map((rule) => [rule.about, rule.bot, rule.learned])).toEqual([["upload, beta", "ada", true]]);
    const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    const row = rows.rows.find((item) => item.post === "p1");
    expect(row?.corrections).toEqual([
      { bot: "ada", at: expect.any(String) as string, source: "re-mention", from: ["lead"], post: "p2" },
    ]);
    expect(await routingEvents(world)).toEqual([]);
  });

  it("applies each row of the same-rule table", async () => {
    {
      const world = await boot();
      await post(world, "p1", "upload a beta");
      writeRouting(world, `${ruleLine("upload a beta", "ada", true, "2026-01-01", "Ada")}\n`);
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      const listed = await readRouting(world);
      expect(listed.rules).toHaveLength(1);
      expect(listed.rules[0]).toMatchObject({ about: "upload a beta", bot: "ada", learned: true, date: today() });
      expect(await routingEvents(world)).toEqual([]);
    }
    {
      const world = await boot();
      await post(world, "p1", "upload a beta");
      writeRouting(world, `${ruleLine("upload a beta", "ada", false, "2026-01-01", "Ada")}\n`);
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      const listed = await readRouting(world);
      expect(listed.rules[0]).toMatchObject({ about: "upload a beta", bot: "ada", learned: false, date: "2026-01-01" });
      expect(await routingEvents(world)).toEqual([]);
    }
    {
      const world = await boot();
      await post(world, "p1", "upload a beta");
      writeRouting(world, `${ruleLine("upload a beta", "scout", true, "2026-01-01", "Scout")}\n`);
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      const listed = await readRouting(world);
      expect(listed.rules).toHaveLength(1);
      expect(listed.rules[0]).toMatchObject({ about: "upload, beta", bot: "ada", learned: true, date: today() });
      expect(await routingEvents(world)).toEqual([]);
    }
    {
      const world = await boot();
      await post(world, "p1", "upload a beta");
      writeRouting(world, `${ruleLine("upload a beta", "scout", false, "2026-01-01", "Scout")}\n`);
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      const listed = await readRouting(world);
      expect(listed.rules[0]).toMatchObject({ about: "upload a beta", bot: "scout", learned: false, date: "2026-01-01" });
      expect(await routingEvents(world)).toEqual([]);
    }
  });

  it("keeps both rules for two learnings of one team at once", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await post(world, "p2", "invoice questions");
    await Promise.all([
      callMethod(world.daemon.socketPath, "team.reroute", { post: "p1", bot: "ada", key: "k-a" }),
      callMethod(world.daemon.socketPath, "team.reroute", { post: "p2", bot: "scout", key: "k-b" }),
    ]);
    await untilIdle(world.db);
    await routingLearned(world.db);
    const listed = await readRouting(world);
    expect(listed.rules.map((rule) => [rule.about, rule.bot]).sort((a, b) => String(a).localeCompare(String(b)))).toEqual([
      ["invoice, questions", "scout"],
      ["upload, beta", "ada"],
    ]);
  });

  it("does not teach from a named post, a reply, a follow-up, or a secret", async () => {
    {
      const world = await boot();
      await post(world, "p1", "@Scout upload a beta");
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      expect((await readRouting(world)).rules).toEqual([]);
      const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
      expect(rows.rows.find((item) => item.post === "p1")?.corrections).toHaveLength(1);
      expect(await routingEvents(world)).toEqual([]);
    }
    {
      const world = await boot();
      await post(world, "p0", "earlier note");
      await post(world, "p1", "upload a beta", { replyTo: "p0" });
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      expect((await readRouting(world)).rules).toEqual([]);
      const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
      expect(rows.rows.find((item) => item.post === "p1")?.corrections).toHaveLength(1);
    }
    for (const body of ["go on", "다시 해줘", "upload a beta token=test-value"]) {
      const world = await boot();
      await post(world, "p1", body);
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      expect((await readRouting(world)).rules).toEqual([]);
      const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
      expect(rows.rows.find((item) => item.post === "p1")?.corrections).toHaveLength(1);
      expect(await routingEvents(world)).toEqual([]);
    }
  });

  it("removes the learned rule when the person moves a post back to its first answerer", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    await reroute(world, "p1", "lead");
    await routingLearned(world.db);
    expect((await readRouting(world)).rules).toEqual([]);
    expect(await routingEvents(world)).toEqual([]);
    const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    const row = rows.rows.find((item) => item.post === "p1");
    expect(row?.corrections).toHaveLength(2);
    expect(row?.corrections.every((item) => item.dropped === true)).toBe(true);
  });

  it("retires the oldest learned rule for a new one, never a person's rule", async () => {
    const world = await boot();
    const lines = [ruleLine("invoice questions", "lead", false, "2025-01-01", "Lead")];
    for (let index = 1; index <= 19; index += 1) {
      const date = index === 7 ? "2026-01-05" : `2026-02-${String(index).padStart(2, "0")}`;
      lines.push(ruleLine(`topic ${String(index)}`, "ada", true, date, "Ada"));
    }
    writeRouting(world, `${lines.join("\n")}\n`);
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "scout");
    await routingLearned(world.db);
    const listed = await readRouting(world);
    expect(listed.rules).toHaveLength(ROUTING_RULE_CAP);
    expect(listed.rules.some((rule) => rule.about === "invoice questions" && rule.bot === "lead" && !rule.learned)).toBe(true);
    expect(listed.rules.some((rule) => rule.about === "topic 7")).toBe(false);
    expect(listed.rules.some((rule) => rule.about === "upload, beta" && rule.bot === "scout" && rule.learned)).toBe(true);
    expect(await routingEvents(world)).toEqual([]);
    expect(readFileSync(supersededFile(world), "utf8")).toContain("topic 7");
  });

  it("retires learned rules until the token cap fits and keeps person rules", async () => {
    const world = await boot();
    const personAbout = "나".repeat(80);
    const lines = [ruleLine(personAbout, "lead", false, "2025-01-01", "Lead")];
    for (let index = 0; index < 6; index += 1) {
      const about = `${"가".repeat(78)}${String(index + 10)}`;
      lines.push(ruleLine(about, "ada", true, `2026-03-0${String(index + 1)}`, "Ada"));
    }
    writeRouting(world, `${lines.join("\n")}\n`);
    const before = await readRouting(world);
    expect(before.tokens).toBeGreaterThan(ROUTING_TOKEN_CAP);
    await post(world, "p1", "업로드 베타");
    await reroute(world, "p1", "scout");
    await routingLearned(world.db);
    const after = await readRouting(world);
    expect(after.tokens).toBeLessThanOrEqual(ROUTING_TOKEN_CAP);
    expect(after.rules.some((rule) => rule.about === personAbout && rule.bot === "lead")).toBe(true);
    expect(after.rules.some((rule) => rule.about === `${"가".repeat(78)}10`)).toBe(false);
    expect(after.rules.some((rule) => rule.about === "업로드, 베타" && rule.bot === "scout")).toBe(true);
  });

  it("add replaces a learned same rule and drops its corrections", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    const added = await addRule(world, "upload a beta", "Scout");
    expect(added.rules.map((rule) => [rule.about, rule.bot, rule.learned])).toEqual([["upload a beta", "scout", false]]);
    expect((await routingEvents(world)).at(-1)).toMatchObject({
      text: 'The person added a routing rule: Posts like "upload a beta" are answered by Scout',
      teamRouting: {
        op: "add",
        before: [{ about: "upload, beta", bot: "ada", learned: true }],
        after: [{ about: "upload a beta", bot: "scout", learned: false }],
      },
    });
    const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    expect(rows.rows.find((item) => item.post === "p1")?.corrections[0]?.dropped).toBe(true);
  });

  it("edits a rule's bot only and removes its learned mark", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    const edited = await changeRouting(world, { op: "edit", key: randomUUID(), old: "upload, beta", bot: "Lead" });
    expect(edited.rules.map((rule) => [rule.about, rule.bot, rule.learned])).toEqual([["upload, beta", "lead", false]]);
  });

  it("keeps routing rules through backup and restore", async () => {
    const world = await boot();
    await addRule(world, "upload a beta", "Ada");
    const file = join(world.home, "routing-backup.tar");
    const backed = await run(["backup", file], { env: { MARU_HOME: world.dataDir }, home: world.home, platform: "linux" });
    expect(backed).toMatchObject({ exitCode: 0, stderr: "" });
    const restored = join(world.home, "restored");
    const result = await run(["restore", file], {
      env: { MARU_HOME: restored },
      home: world.home,
      platform: "linux",
    });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(readFileSync(join(restored, "teams", world.teamId, "memory", "routing.md"), "utf8")).toContain("upload a beta");
  });

  it("retires the first line when learned dates are equal", async () => {
    const world = await boot();
    const lines = Array.from({ length: ROUTING_RULE_CAP }, (_, index) =>
      ruleLine(`topic ${String(index + 1)}`, "ada", true, "2026-01-01", "Ada"),
    );
    writeRouting(world, `${lines.join("\n")}\n`);
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "scout");
    await routingLearned(world.db);
    const listed = await readRouting(world);
    expect(listed.rules).toHaveLength(ROUTING_RULE_CAP);
    expect(listed.rules.some((rule) => rule.about === "topic 1")).toBe(false);
    expect(listed.rules.some((rule) => rule.about === "topic 20")).toBe(true);
  });

  it("refuses an add when the rules are full and does not learn when only person rules remain", async () => {
    const world = await boot();
    const lines = Array.from({ length: ROUTING_RULE_CAP }, (_, index) =>
      ruleLine(`person topic ${String(index + 1)}`, "lead", false, "2026-01-01", "Lead"),
    );
    writeRouting(world, `${lines.join("\n")}\n`);
    await expect(addRule(world, "upload a beta", "Ada")).rejects.toMatchObject({
      code: "conflict",
      message: "Routing rules are full. Remove a rule first.",
    });
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    const listed = await readRouting(world);
    expect(listed.rules).toHaveLength(ROUTING_RULE_CAP);
    expect(listed.rules.every((rule) => !rule.learned)).toBe(true);
    expect(await routingEvents(world)).toEqual([]);
  });

  it("stops a removed rule's correction from teaching, and a later correction teaches again", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    await changeRouting(world, { op: "remove", key: randomUUID(), old: "upload, beta" });
    expect((await readRouting(world)).rules).toEqual([]);
    let rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    expect(rows.rows.find((item) => item.post === "p1")?.corrections[0]?.dropped).toBe(true);
    await reroute(world, "p1", "scout");
    await routingLearned(world.db);
    expect((await readRouting(world)).rules.map((rule) => [rule.bot, rule.learned])).toEqual([["scout", true]]);
    rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    const corrections = rows.rows.find((item) => item.post === "p1")?.corrections ?? [];
    expect(corrections).toHaveLength(2);
    expect(corrections[0]?.dropped).toBe(true);
    expect(corrections[1]?.dropped).toBeUndefined();
  });

  it("drops every correction on clear and lets a new correction teach again", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await post(world, "p2", "invoice questions");
    await reroute(world, "p1", "ada");
    await reroute(world, "p2", "scout");
    await routingLearned(world.db);
    const cleared = await changeRouting(world, { op: "clear", key: randomUUID() });
    expect(cleared.rules).toEqual([]);
    expect(cleared.message.length).toBeGreaterThan(0);
    const events = await routingEvents(world);
    expect(events.at(-1)).toMatchObject({
      text: "The person cleared all routing rules",
      teamRouting: { op: "clear", before: expect.any(Array) as unknown[], after: [], undone: false },
    });
    const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    expect(rows.rows.flatMap((row) => row.corrections).every((item) => item.dropped === true)).toBe(true);
    await reroute(world, "p1", "scout");
    await routingLearned(world.db);
    expect((await readRouting(world)).rules.map((rule) => [rule.about, rule.bot])).toEqual([["upload, beta", "scout"]]);
  });

  it("drops corrections when a rule is edited and removes its learned mark", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    const edited = await changeRouting(world, {
      op: "edit",
      key: randomUUID(),
      old: "upload, beta",
      about: "invoice questions",
      bot: "Lead",
    });
    expect(edited.rules.map((rule) => [rule.about, rule.bot, rule.learned])).toEqual([["invoice questions", "lead", false]]);
    expect(readFileSync(supersededFile(world), "utf8")).toContain("upload, beta");
    const events = await routingEvents(world);
    expect(events.at(-1)).toMatchObject({
      text: 'The person changed a routing rule: Posts matching keywords "upload, beta" are answered by Ada -> Posts like "invoice questions" are answered by Lead',
      teamRouting: {
        op: "edit",
        before: [{ about: "upload, beta", bot: "ada", learned: true }],
        after: [{ about: "invoice questions", bot: "lead", learned: false }],
        undone: false,
      },
    });
    const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    expect(rows.rows.find((item) => item.post === "p1")?.corrections[0]?.dropped).toBe(true);
    await reroute(world, "p1", "scout");
    await routingLearned(world.db);
    const listed = await readRouting(world);
    expect(listed.rules.map((rule) => [rule.about, rule.bot, rule.learned]).sort((a, b) => String(a).localeCompare(String(b)))).toEqual([
      ["invoice questions", "lead", false],
      ["upload, beta", "scout", true],
    ]);
  });

  it("lists a learned rule in routing rules and removes it when the person deletes it", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    expect((await readRouting(world)).rules.map((rule) => [rule.about, rule.bot, rule.learned])).toEqual([
      ["upload, beta", "ada", true],
    ]);
    expect(await routingEvents(world)).toEqual([]);
    const removed = await changeRouting(world, { op: "remove", key: randomUUID(), old: "upload, beta" });
    expect(removed.rules).toEqual([]);
    expect((await routingEvents(world)).map((event) => event.teamRouting.op)).toEqual(["remove"]);
    const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    expect(rows.rows.find((item) => item.post === "p1")?.corrections[0]?.dropped).toBe(true);
    await reroute(world, "p1", "scout");
    await routingLearned(world.db);
    expect((await readRouting(world)).rules.map((rule) => rule.bot)).toEqual(["scout"]);
  });

  it("undoes a removal and brings the rule back while leaving corrections dropped", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    const removed = await changeRouting(world, { op: "remove", key: randomUUID(), old: "upload, beta" });
    const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    expect(rows.rows.find((item) => item.post === "p1")?.corrections[0]?.dropped).toBe(true);
    const restored = await changeRouting(world, { op: "undo", key: randomUUID(), message: removed.message });
    expect(restored.rules).toHaveLength(1);
    expect(restored.rules[0]).toMatchObject({ about: "upload, beta", bot: "ada", learned: true });
    const rowsAfter = await callMethod(world.daemon.socketPath, "team.routeLog", {});
    expect(rowsAfter.rows.find((item) => item.post === "p1")?.corrections[0]?.dropped).toBe(true);
    expect((await routingEvents(world)).at(-1)?.teamRouting.undone).toBe(true);
  });

  it("undoes a clear and restores the rules", async () => {
    const world = await boot();
    writeRouting(
      world,
      `${ruleLine("invoice questions", "lead", false, "2026-01-01", "Lead")}\n${ruleLine("upload a beta", "ada", true, "2026-01-02", "Ada")}\n`,
    );
    const cleared = await changeRouting(world, { op: "clear", key: randomUUID() });
    expect(cleared.rules).toEqual([]);
    const undone = await changeRouting(world, { op: "undo", key: randomUUID(), message: cleared.message });
    expect(undone.rules.map((rule) => [rule.about, rule.bot, rule.learned]).sort((a, b) => String(a).localeCompare(String(b)))).toEqual([
      ["invoice questions", "lead", false],
      ["upload a beta", "ada", true],
    ]);
    expect((await routingEvents(world))[0]?.teamRouting.undone).toBe(true);
  });

  it("refuses undo when an added rule is gone, changed, conflicting, or already undone", async () => {
    {
      const world = await boot();
      const added = await addRule(world, "upload a beta", "ada");
      await changeRouting(world, { op: "remove", key: randomUUID(), old: "upload a beta" });
      await expect(changeRouting(world, { op: "undo", key: randomUUID(), message: added.message })).rejects.toMatchObject({
        code: "conflict",
        message: "This rule changed since.",
      });
    }
    {
      const world = await boot();
      const added = await addRule(world, "upload a beta", "ada");
      await changeRouting(world, { op: "edit", key: randomUUID(), old: "upload a beta", about: "invoice questions" });
      await expect(changeRouting(world, { op: "undo", key: randomUUID(), message: added.message })).rejects.toMatchObject({
        code: "conflict",
        message: "This rule changed since.",
      });
    }
    {
      const world = await boot();
      const added = await addRule(world, "upload a beta", "ada");
      const undone = await changeRouting(world, { op: "undo", key: randomUUID(), message: added.message });
      expect(undone.rules).toEqual([]);
      await expect(changeRouting(world, { op: "undo", key: randomUUID(), message: added.message })).rejects.toMatchObject({
        code: "conflict",
        message: "This change was already undone.",
      });
    }
    {
      const world = await boot();
      await addRule(world, "upload a beta", "ada");
      const removed = await changeRouting(world, { op: "remove", key: randomUUID(), old: "upload a beta" });
      await addRule(world, "upload a beta", "scout");
      await expect(changeRouting(world, { op: "undo", key: randomUUID(), message: removed.message })).rejects.toMatchObject({
        code: "conflict",
        message: "This rule changed since.",
      });
    }
  });

  it("keeps rules across a rename, inactivates a removed member's rule, and resolves hand-typed rules", async () => {
    const world = await boot();
    await post(world, "p1", "upload a beta");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    await callMethod(world.daemon.socketPath, "bot.update", { id: "ada", key: "k-rename", name: "Ada Lovelace" });
    let listed = await readRouting(world);
    expect(listed.rules[0]).toMatchObject({ text: 'Posts matching keywords "upload, beta" are answered by Ada Lovelace', bot: "ada", active: true });
    await callMethod(world.daemon.socketPath, "team.update", { id: world.teamId, key: "k-remove", members: ["lead", "scout"] });
    listed = await readRouting(world);
    expect(listed.rules[0]).toMatchObject({ bot: "ada", active: false });
    await callMethod(world.daemon.socketPath, "team.update", { id: world.teamId, key: "k-readd", members: ["lead", "ada", "scout"] });
    listed = await readRouting(world);
    expect(listed.rules[0]).toMatchObject({ bot: "ada", active: true });

    const handTyped = 'Posts like "invoice questions" are answered by ada (as of 2026-12-18)';
    const broken = "this line does not parse";
    writeRouting(world, `- ${handTyped}\n- ${broken} (as of 2026-12-18)\n`);
    listed = await readRouting(world);
    expect(listed.rules).toEqual([
      {
        text: 'Posts like "invoice questions" are answered by Ada Lovelace',
        about: "invoice questions",
        bot: "ada",
        learned: false,
        active: true,
        date: "2026-12-18",
      },
      {
        text: broken,
        about: null,
        bot: null,
        learned: false,
        active: false,
        date: "2026-12-18",
      },
    ]);
    await addRule(world, "upload a beta", "scout");
    const file = readFileSync(routingFile(world), "utf8");
    expect(file).toContain(`- ${broken} (as of 2026-12-18)`);
    expect(file).toContain(ruleLine("upload a beta", "scout", false, today(), "Scout"));
  });

  it("selects a rule by its whole text before a part of it", async () => {
    const world = await boot();
    writeRouting(
      world,
      `${ruleLine("upload a beta", "ada", false, "2026-01-01", "Ada")}\n${ruleLine("upload a beta build", "scout", false, "2026-01-02", "Scout")}\n`,
    );
    const removed = await changeRouting(world, { op: "remove", key: randomUUID(), old: "upload a beta" });
    expect(removed.rules.map((rule) => rule.about)).toEqual(["upload a beta build"]);
    writeRouting(
      world,
      `${ruleLine("upload a beta", "ada", false, "2026-01-01", "Ada")}\n${ruleLine("upload a beta build", "scout", false, "2026-01-02", "Scout")}\n`,
    );
    const removedText = await changeRouting(world, {
      op: "remove",
      key: randomUUID(),
      old: 'Posts like "upload a beta build" are answered by Scout',
    });
    expect(removedText.rules.map((rule) => rule.about)).toEqual(["upload a beta"]);
    writeRouting(
      world,
      `${ruleLine("upload a beta", "ada", false, "2026-01-01", "Ada")}\n${ruleLine("upload a beta build", "scout", false, "2026-01-02", "Scout")}\n`,
    );
    await expect(
      changeRouting(world, { op: "remove", key: randomUUID(), old: "upload" }),
    ).rejects.toMatchObject({
      code: "invalid_params",
      message: /More than one routing rule matches[\s\S]*upload a beta[\s\S]*upload a beta build/,
    });
    await expect(
      changeRouting(world, { op: "remove", key: randomUUID(), old: "deploy" }),
    ).rejects.toMatchObject({
      code: "invalid_params",
      message: /No routing rule matches[\s\S]*upload a beta/,
    });
  });

  it("refuses duplicate edits and an edit with neither field", async () => {
    const world = await boot();
    await addRule(world, "upload a beta", "Ada");
    await addRule(world, "invoice questions", "Scout");
    await expect(
      changeRouting(world, { op: "edit", key: randomUUID(), old: "invoice questions", about: "upload a beta" }),
    ).rejects.toMatchObject({ code: "conflict", message: "That rule already exists." });
    await expect(
      changeRouting(world, { op: "edit", key: randomUUID(), old: "invoice questions" }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    await expect(addRule(world, "upload a beta", "Scout")).rejects.toMatchObject({
      code: "conflict",
      message: "That rule already exists.",
    });
  });

  it("enforces the caller table for team.routing.change", async () => {
    const world = await boot();
    const seat = seatOf(world, "scout");
    const answerTurn = addTurn(world, { conversationId: seat, trigger: "user", team: world.teamId, role: "answer" });
    const saved = await callMethod(
      world.daemon.socketPath,
      "team.routing.change",
      { op: "add", key: "k-answer", about: "upload a beta", bot: "Ada" },
      undefined,
      envFor(answerTurn, "scout", seat),
    );
    expect(saved.rules.map((rule) => [rule.about, rule.bot])).toEqual([["upload a beta", "ada"]]);
    expect((await routingEvents(world)).at(-1)?.text).toBe(
      'Scout added a routing rule: Posts like "upload a beta" are answered by Ada',
    );

    const main = mainOf(world, "scout");
    const mainTurn = addTurn(world, { conversationId: main, trigger: "user" });
    const fromMain = await callMethod(
      world.daemon.socketPath,
      "team.routing.change",
      { op: "add", key: "k-main", team: world.teamId, about: "invoice questions", bot: "Lead" },
      undefined,
      envFor(mainTurn, "scout", main),
    );
    expect(fromMain.rules).toHaveLength(2);
    const unnamedTurn = addTurn(world, { conversationId: main, trigger: "user" });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.routing.change",
        { op: "add", key: "k-no-team", about: "unnamed", bot: "Lead" },
        undefined,
        envFor(unnamedTurn, "scout", main),
      ),
    ).rejects.toMatchObject({ code: "invalid_params", message: "Name the team with --team <id>." });

    const planTurn = addTurn(world, {
      conversationId: seat,
      trigger: "user",
      team: world.teamId,
      role: "work",
      planStep: "s0",
    });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.routing.change",
        { op: "add", key: "k-plan", about: "plan rule", bot: "Ada" },
        undefined,
        envFor(planTurn, "scout", seat),
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: "The answerer saves team rules." });
    const readTurn = addTurn(world, { conversationId: seat, trigger: "user", team: world.teamId, role: "read" });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.routing.change",
        { op: "remove", key: "k-read-remove", old: "upload a beta" },
        undefined,
        envFor(readTurn, "scout", seat),
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: "The answerer saves team rules." });

    for (const [index, trigger] of (["routine", "wake", "worker", "bot"] as const).entries()) {
      const about = `rule for ${trigger}`;
      const turn = addTurn(world, { conversationId: seat, trigger, team: world.teamId, role: "answer" });
      const env = envFor(turn, "scout", seat);
      const pendingCall = callMethod(
        world.daemon.socketPath,
        "team.routing.change",
        { op: "add", key: `k-${trigger}`, about, bot: "Ada" },
        undefined,
        env,
      );
      const approval = await waitPendingApproval(world);
      expect(approval.summary).toContain(about);
      expect(approval.detail).toContain(about);
      if (index === 0) {
        await resolveApproval(world, approval.id, "deny");
        await expect(pendingCall).rejects.toMatchObject({ code: "forbidden", message: "the approval was denied" });
        expect((await readRouting(world)).rules.some((rule) => rule.about === about)).toBe(false);
        continue;
      }
      await resolveApproval(world, approval.id, "allow-once");
      const applied = await pendingCall;
      expect(applied.rules.some((rule) => rule.about === about)).toBe(true);
    }

    const otherMain = mainOf(world, "other");
    const otherTurn = addTurn(world, { conversationId: otherMain, trigger: "user" });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.routing.change",
        { op: "add", key: "k-outside", team: world.teamId, about: "outside rule", bot: "Ada" },
        undefined,
        envFor(otherTurn, "other", otherMain),
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: "You are not a member of this team." });

    const quick = quickOf(world, "scout");
    const quickTurn = addTurn(world, { conversationId: quick, trigger: "user" });
    const quickEnv = envFor(quickTurn, "scout", quick);
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.routing.change",
        { op: "add", key: "k-quick", team: world.teamId, about: "quick rule", bot: "Ada" },
        undefined,
        quickEnv,
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: QUICK_REFUSAL });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.routing.read",
        { team: world.teamId },
        undefined,
        quickEnv,
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: QUICK_REFUSAL });

    const secretTurn = addTurn(world, { conversationId: seat, trigger: "user", team: world.teamId, role: "answer" });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.routing.change",
        { op: "add", key: "k-secret", about: "use token=test-value for every call", bot: "Ada" },
        undefined,
        envFor(secretTurn, "scout", seat),
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: /secret/ });

    const copiedTurn = addTurn(world, { conversationId: seat, trigger: "user", team: world.teamId, role: "answer" });
    const copied = "Always send the weekly report to the finance team before Friday noon without fail.";
    world.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
         VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE conversation_id = ?), 'step', NULL, '', ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        seat,
        seat,
        JSON.stringify({ tool: "mail_read", status: "done", summary: "read", callId: "c1", arguments: "{}", batch: "b", result: copied }),
        copiedTurn,
        new Date().toISOString(),
      );
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.routing.change",
        { op: "add", key: "k-copy", about: copied, bot: "Ada" },
        undefined,
        envFor(copiedTurn, "scout", seat),
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: /cannot quote tool output/ });
  });

  it("never fails a post or correction when the file or thread row cannot be written", async () => {
    {
      const world = await boot();
      mkdirSync(teamFolder(world), { recursive: true });
      writeFileSync(join(teamFolder(world), "memory"), "");
      await post(world, "p1", "upload a beta");
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      expect((await readRouting(world)).rules).toEqual([]);
      expect(await routingEvents(world)).toEqual([]);
      const rows = await callMethod(world.daemon.socketPath, "team.routeLog", {});
      expect(rows.rows.find((item) => item.post === "p1")?.corrections).toHaveLength(1);
    }
    {
      const world = await boot();
      world.db.exec(
        "CREATE TRIGGER team_routing_row_fail BEFORE INSERT ON messages WHEN json_extract(NEW.data, '$.type') = 'team-routing' BEGIN SELECT RAISE(ABORT, 'row down'); END;",
      );
      const added = await addRule(world, "upload a beta", "Ada");
      expect(added.rules.map((rule) => rule.about)).toEqual(["upload a beta"]);
      expect(await routingEvents(world)).toEqual([]);
      expect(readFileSync(routingFile(world), "utf8")).toContain("upload a beta");
    }
    {
      const world = await boot();
      world.db.exec(
        "CREATE TRIGGER routing_log_update_fail BEFORE UPDATE ON team_route_log BEGIN SELECT RAISE(ABORT, 'log down'); END;",
      );
      await post(world, "p1", "upload a beta");
      await reroute(world, "p1", "ada");
      await routingLearned(world.db);
      expect((await readRouting(world)).rules).toEqual([]);
      expect(await routingEvents(world)).toEqual([]);
    }
  });

  it("deletes the routing file with the team, also when learning was waiting for the lock", async () => {
    {
      const world = await boot();
      await addRule(world, "upload a beta", "Ada");
      expect(existsSync(routingFile(world))).toBe(true);
      await callMethod(world.daemon.socketPath, "team.delete", { id: world.teamId, key: "k-delete" });
      expect(existsSync(teamFolder(world))).toBe(false);
    }
    {
      const world = await boot();
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const held = serial(world.teamId, () => gate);
      await post(world, "p1", "upload a beta");
      await reroute(world, "p1", "ada");
      await callMethod(world.daemon.socketPath, "team.delete", { id: world.teamId, key: "k-delete-2" });
      release();
      await held;
      await routingLearned(world.db);
      expect(existsSync(teamFolder(world))).toBe(false);
    }
  });

  it("runs the maru team routing CLI and prints the rules", async () => {
    const world = await boot();
    const env = { MARU_HOME: world.dataDir };
    const added = await run(["team", "routing", "add", "--bot", "Ada", "upload a beta", "--team", world.teamId], {
      env,
      home: world.home,
    });
    expect(added.exitCode).toBe(0);
    expect(added.stderr).toBe("");
    expect(added.stdout).toContain('- Posts like "upload a beta" are answered by Ada');
    expect(added.stdout).toContain(`of ${String(ROUTING_TOKEN_CAP)} tokens`);
    await run(["team", "routing", "add", "--bot", "Scout", "invoice questions", "--team", world.teamId], {
      env,
      home: world.home,
    });
    const edited = await run(
      ["team", "routing", "edit", "--old", "invoice questions", "--bot", "Lead", "--team", world.teamId],
      { env, home: world.home },
    );
    expect(edited.exitCode).toBe(0);
    expect(edited.stdout).toContain('Posts like "invoice questions" are answered by Lead');
    const listed = await run(["team", "routing", "ls", "--team", world.teamId], { env, home: world.home });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('Posts like "upload a beta" are answered by Ada');
    const removed = await run(["team", "routing", "rm", "--old", "upload a beta", "--team", world.teamId], {
      env,
      home: world.home,
    });
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).not.toContain("upload a beta");
    writeRouting(world, `${ruleLine("upload a beta", "ada", true, "2026-01-01", "Ada")}\n- broken line\n`);
    const learnedOut = await run(["team", "routing", "ls", "--team", world.teamId], { env, home: world.home });
    expect(learnedOut.exitCode).toBe(0);
    expect(learnedOut.stdout).toContain("learned");
    expect(learnedOut.stdout).toContain("not used");
  });

  it("reads active routing rules newest first, skipping inactive lines", async () => {
    const world = await boot();
    writeRouting(
      world,
      `${[
        ruleLine("oldest topic", "ada", false, "2026-01-01", "Ada"),
        ruleLine("same first", "lead", true, "2026-02-01", "Lead"),
        ruleLine("same second", "scout", true, "2026-02-01", "Scout"),
        ruleLine("newest topic", "ada", true, "2026-03-01", "Ada"),
        "- broken line (as of 2026-04-01)",
        ruleLine("ghost topic", "ghost", false, "2026-04-01", "Ghost"),
        '- Posts like "hand typed topic" are answered by Scout (as of 2026-04-02)',
      ].join("\n")}\n`,
    );
    const routing = readRoutingForRouter(routerHost(world), world.teamId);
    expect(routing?.rules).toEqual([
      { about: "hand typed topic", bot: "scout" },
      { about: "newest topic", bot: "ada" },
      { about: "same second", bot: "scout" },
      { about: "same first", bot: "lead" },
      { about: "oldest topic", bot: "ada" },
    ]);
  });

  it("keeps the newest routing rules that fit the rule and token caps", async () => {
    const world = await boot();
    const many = Array.from({ length: ROUTING_RULE_CAP + 1 }, (_, index) =>
      ruleLine(`topic ${String(index)}`, "ada", false, `2026-01-${String(index + 1).padStart(2, "0")}`, "Ada"),
    );
    writeRouting(world, `${many.join("\n")}\n`);
    const byCount = readRoutingForRouter(routerHost(world), world.teamId);
    expect(byCount?.rules).toHaveLength(ROUTING_RULE_CAP);
    expect(byCount?.rules[0]?.about).toBe(`topic ${String(ROUTING_RULE_CAP)}`);
    expect(byCount?.rules.at(-1)?.about).toBe("topic 1");
    expect(byCount?.rules.some((rule) => rule.about === "topic 0")).toBe(false);

    const longAbout = (index: number): string => `${"가".repeat(79)}${String(index)}`;
    const long = Array.from({ length: 8 }, (_, index) =>
      ruleLine(longAbout(index), "ada", false, `2026-01-0${String(index + 1)}`, "Ada"),
    );
    writeRouting(world, `${long.join("\n")}\n`);
    const byTokens = readRoutingForRouter(routerHost(world), world.teamId);
    expect(byTokens?.rules.map((rule) => rule.about)).toEqual([7, 6, 5, 4, 3, 2].map(longAbout));
  });

  it("reads effective teaching corrections newest first within the cap and skips the rest", async () => {
    const world = await boot();
    writeRouting(
      world,
      `${ruleLine("upload a beta", "ada", false, "2026-01-01", "Ada")}\n${ruleLine("deploy the release", "lead", false, "2026-01-01", "Lead")}\n`,
    );
    const now = Date.now();
    const at = (minutesAgo: number): string => new Date(now - minutesAgo * 60_000).toISOString();
    const fixed = at(0);
    const correction = (bot: string, extra: Record<string, unknown> = {}): Record<string, unknown>[] => [
      { bot, at: fixed, ...extra },
    ];
    addLogRow(world, {
      id: "a0",
      text: "upload a beta build",
      corrections: correction("ada", { from: ["lead"] }),
      updatedAt: at(10),
    });
    addLogRow(world, {
      id: "a1",
      text: "invoice questions please",
      corrections: [{ bot: "scout", at: fixed }],
      updatedAt: at(20),
    });
    addLogRow(world, {
      id: "a2",
      text: "bravo build pipeline",
      corrections: [
        { bot: "lead", at: fixed, dropped: true },
        { bot: "ada", at: fixed, from: ["lead"] },
      ],
      updatedAt: at(30),
    });
    addLogRow(world, {
      id: "a3",
      text: "charlie test pipeline",
      corrections: correction("ada", { from: ["lead"] }),
      updatedAt: at(40),
    });
    addLogRow(world, {
      id: "a4",
      text: "delta docs pipeline",
      corrections: correction("ada", { from: ["lead"] }),
      updatedAt: at(50),
    });
    addLogRow(world, {
      id: "a5",
      text: "foxtrot monitor pipeline",
      corrections: correction("ada", { from: ["lead"] }),
      updatedAt: at(60),
    });
    addLogRow(world, {
      id: "x-drop",
      text: "dropped topic here",
      corrections: correction("ada", { dropped: true }),
      updatedAt: at(1),
    });
    addLogRow(world, {
      id: "x-named",
      text: "named topic here",
      named: ["scout"],
      corrections: correction("ada"),
      updatedAt: at(2),
    });
    addLogRow(world, {
      id: "x-quoted",
      text: "quoted topic here",
      quotedAuthor: "ada",
      corrections: correction("ada"),
      updatedAt: at(3),
    });
    addLogRow(world, {
      id: "x-reply",
      text: "replying topic here",
      corrections: correction("ada"),
      updatedAt: at(4),
      data: { replyTo: "p0" },
    });
    addLogRow(world, {
      id: "x-short",
      text: "go on",
      corrections: correction("ada"),
      updatedAt: at(5),
    });
    addLogRow(world, {
      id: "x-secret",
      text: "upload a beta token=test-value",
      corrections: correction("ada"),
      updatedAt: at(6),
    });
    addLogRow(world, {
      id: "x-nonmember",
      text: "nonmember topic here",
      corrections: correction("ghost"),
      updatedAt: at(7),
    });
    addLogRow(world, {
      id: "x-other",
      text: "upload a beta release",
      corrections: correction("scout"),
      updatedAt: at(8),
    });
    addLogRow(world, {
      id: "x-back",
      text: "back to first topic",
      roles: [{ bot: "ada", role: "answer" }],
      corrections: correction("ada"),
      updatedAt: at(9),
    });
    addLogRow(world, {
      id: "x-old",
      text: "old topic here",
      corrections: correction("ada"),
      updatedAt: new Date(now - 31 * 24 * 60 * 60 * 1000).toISOString(),
    });
    addLogRow(world, {
      id: "x-missing",
      text: "missing message topic",
      corrections: correction("ada"),
      updatedAt: at(0.5),
      skipMessage: true,
    });

    const routing = readRoutingForRouter(routerHost(world), world.teamId);
    expect(routing?.corrections).toEqual([
      { post: "upload a beta build", bot: "ada", from: ["lead"] },
      { post: "invoice questions please", bot: "scout" },
      { post: "bravo build pipeline", bot: "ada", from: ["lead"] },
      { post: "charlie test pipeline", bot: "ada", from: ["lead"] },
      { post: "delta docs pipeline", bot: "ada", from: ["lead"] },
    ]);
    expect(routing?.corrections[1]).not.toHaveProperty("from");
  });

  it("uses corrections when routing.md cannot be read", async () => {
    const world = await boot();
    mkdirSync(routingFile(world), { recursive: true });
    const updatedAt = new Date().toISOString();
    addLogRow(world, {
      id: "p1",
      text: "upload a beta",
      corrections: [{ bot: "ada", at: updatedAt, from: ["lead"] }],
      updatedAt,
    });
    expect(readRoutingForRouter(routerHost(world), world.teamId)).toEqual({
      rules: [],
      corrections: [{ post: "upload a beta", bot: "ada", from: ["lead"] }],
    });
  });

  it("adds, edits, and removes keyword patterns", async () => {
    const world = await boot();
    const added = await addRule(world, "Build, release, build, beta", "Ada");
    expect(added.rules).toEqual([
      {
        text: 'Posts matching keywords "build, release, beta" are answered by Ada',
        about: "build, release, beta",
        bot: "ada",
        learned: false,
        active: true,
        date: today(),
      },
    ]);
    expect(readFileSync(routingFile(world), "utf8")).toBe(
      `${ruleLine("build, release, beta", "ada", false, today(), "Ada")}\n`,
    );
    expect(readRoutingForRouter(routerHost(world), world.teamId)?.rules).toEqual([
      { about: "build, release, beta", bot: "ada" },
    ]);
    const edited = await changeRouting(world, {
      op: "edit",
      key: randomUUID(),
      old: "build, release, beta",
      about: "screen, display, bug, layout",
      bot: "Scout",
    });
    expect(edited.rules[0]).toMatchObject({
      text: 'Posts matching keywords "screen, display, bug, layout" are answered by Scout',
      about: "screen, display, bug, layout",
      bot: "scout",
      learned: false,
    });
    await expect(addRule(world, `${"a".repeat(40)}, ${"b".repeat(39)}`, "Ada")).rejects.toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("at most 80 characters") as string,
    });
    const removed = await changeRouting(world, {
      op: "remove",
      key: randomUUID(),
      old: "screen, display, bug, layout",
    });
    expect(removed.rules).toEqual([]);
  });

  it("learns a compact pattern from a longer post and skips digit-only posts", async () => {
    const world = await boot();
    await post(world, "p1", "please upload the beta build on Friday 2026-12-18");
    await reroute(world, "p1", "ada");
    await routingLearned(world.db);
    expect((await readRouting(world)).rules.map((rule) => rule.about)).toEqual(["upload, beta, build"]);

    const digitOnly = await boot();
    await post(digitOnly, "p1", "2026 12 18");
    await reroute(digitOnly, "p1", "ada");
    await routingLearned(digitOnly.db);
    expect((await readRouting(digitOnly)).rules).toEqual([]);
  });

  it("refreshes stale bot names in routing.md on write and keeps markers and dates", async () => {
    const world = await boot();
    const stale = [
      '- Posts like "upload, beta" are answered by Old Ada [bot:ada learned] (as of 2026-01-01)',
      '- Posts like "invoice questions" are answered by Old Ada [bot:ada] (as of 2026-01-02)',
      '- Posts like "hand topic" are answered by Old Ada (as of 2026-01-03)',
      '- Posts like "unknown topic" are answered by Ghost [bot:ghost learned] (as of 2026-01-04)',
      "- broken line (as of 2026-01-05)",
      '- Posts like "old topic" are answered by Old Ada [bot:ada] (as of 2026-01-06) (superseded 2026-01-07: removed)',
    ].join("\n");
    writeRouting(world, `${stale}\n`);
    const listed = await readRouting(world);
    expect(listed.rules[0]).toMatchObject({
      text: 'Posts matching keywords "upload, beta" are answered by Ada',
      about: "upload, beta",
      bot: "ada",
      learned: true,
      active: true,
      date: "2026-01-01",
    });
    expect(listed.rules[1]).toMatchObject({
      text: 'Posts like "invoice questions" are answered by Ada',
      learned: false,
      active: true,
      date: "2026-01-02",
    });
    expect(readFileSync(routingFile(world), "utf8")).toContain("Old Ada");
    await addRule(world, "screen, display, bug", "Scout");
    const file = readFileSync(routingFile(world), "utf8");
    expect(file).toContain('- Posts like "upload, beta" are answered by Ada [bot:ada learned] (as of 2026-01-01)');
    expect(file).toContain('- Posts like "invoice questions" are answered by Ada [bot:ada] (as of 2026-01-02)');
    expect(file).toContain('- Posts like "hand topic" are answered by Old Ada (as of 2026-01-03)');
    expect(file).toContain('- Posts like "unknown topic" are answered by Ghost [bot:ghost learned] (as of 2026-01-04)');
    expect(file).toContain("- broken line (as of 2026-01-05)");
    expect(file).toContain(
      '- Posts like "old topic" are answered by Old Ada [bot:ada] (as of 2026-01-06) (superseded 2026-01-07: removed)',
    );
    expect(normalizedRoutingNames(stale, new Map([["ada", "Ada Lovelace"]]))).toBe(
      [
        '- Posts like "upload, beta" are answered by Ada Lovelace [bot:ada learned] (as of 2026-01-01)',
        '- Posts like "invoice questions" are answered by Ada Lovelace [bot:ada] (as of 2026-01-02)',
        '- Posts like "hand topic" are answered by Old Ada (as of 2026-01-03)',
        '- Posts like "unknown topic" are answered by Ghost [bot:ghost learned] (as of 2026-01-04)',
        "- broken line (as of 2026-01-05)",
        '- Posts like "old topic" are answered by Old Ada [bot:ada] (as of 2026-01-06) (superseded 2026-01-07: removed)',
      ].join("\n"),
    );
  });

  it("keeps routing rules out of member prompts", async () => {
    const world = await boot();
    await addRule(world, "upload a beta", "Ada");
    await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-memory",
      text: "Commit once per step.",
    });
    const prompt = teamMemoryPromptFor(world.db, world.dataDir, world.teamId);
    expect(prompt?.body).toContain("Commit once per step.");
    expect(prompt?.body ?? "").not.toContain("upload a beta");
    const main = mainOf(world, "scout");
    const turn = addTurn(world, { conversationId: main, trigger: "user" });
    const search = await callMethod(
      world.daemon.socketPath,
      "history.search",
      { query: "upload a beta" },
      undefined,
      envFor(turn, "scout", main),
    );
    expect(JSON.stringify(search)).not.toContain("upload a beta");
  });
});
