import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureMissingError, type Approval, type BotApplyChange, type Conversation } from "@chaeyn/classify-protocol";
import { gateBot } from "../approvals/gate.js";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { expireDue } from "../approvals/store.js";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { parseBotArgs, runBot } from "../cli/bot.js";
import { parseTeamArgs, runTeam } from "../cli/team.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { text } from "../db/rows.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { readConversation } from "./bots.js";
import { guardBotApply, guardBotCreate, guardBotDelete, guardBotUpdate, guardTeamUpdate } from "./changes.js";

const running: RunningDaemon[] = [];
const turns: string[] = [];
const servers: { close(): Promise<void> }[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const server of servers.splice(0)) await server.close();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

interface World {
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly home: string;
  readonly dataDir: string;
}

async function startWorld(): Promise<World> {
  const { home, dataDir } = tempHome();
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    stderr: () => undefined,
    ready: (services) => {
      held.services = services;
    },
  });
  running.push(daemon);
  if (held.services === undefined) throw new Error("the daemon did not report its services");
  return { daemon, services: held.services, home, dataDir };
}

async function createBot(world: World, id: string, name = id): Promise<void> {
  await callMethod(world.daemon.socketPath, "bot.create", { id, name });
}

function conversationOf(world: World, botId: string): string {
  const row = world.services.db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new Error(`missing conversation for ${botId}`);
  return text(row, "id");
}

function botEnv(world: World, botId: string, conversationId?: string): NodeJS.ProcessEnv {
  const conversation = conversationId ?? conversationOf(world, botId);
  const turnId = randomUUID();
  turns.push(turnId);
  const token = beginTurnToken({ turnId, botId, conversationId: conversation });
  return { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token };
}

function setPermission(world: World, botId: string, mode: string | null): void {
  world.services.db.prepare("UPDATE bots SET permission_mode = ? WHERE id = ?").run(mode, botId);
}

function setOrchestrator(world: World, botId: string): void {
  world.services.db.prepare("UPDATE bots SET orchestrator = 1 WHERE id = ?").run(botId);
}

function count(db: DatabaseSync, sql: string, ...args: readonly (string | number)[]): number {
  const row = db.prepare(sql).get(...args);
  return typeof row?.n === "number" ? row.n : 0;
}

function approvalsCount(world: World): number {
  return count(world.services.db, "SELECT count(*) AS n FROM approvals");
}

function pendingCount(world: World): number {
  return count(world.services.db, "SELECT count(*) AS n FROM approvals WHERE status = 'pending'");
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitPending(world: World, tool: string): Promise<Approval> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { approvals } = await callMethod(world.daemon.socketPath, "approval.list", {});
    const found = approvals.find((approval) => approval.state === "pending" && approval.tool === tool);
    if (found !== undefined) return found;
    await delay(5);
  }
  throw new Error(`no pending ${tool} approval`);
}

async function resolve(world: World, id: string, decision: "allow-once" | "deny"): Promise<Approval> {
  return callMethod(world.daemon.socketPath, "approval.resolve", { id, decision, key: randomUUID() });
}

function capture<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

function botChangeMessages(world: World, conversationId: string): { text: string; data: string }[] {
  return world.services.db
    .prepare(
      "SELECT text, data FROM messages WHERE conversation_id = ? AND json_extract(data, '$.type') = 'bot-change' ORDER BY seq",
    )
    .all(conversationId)
    .map((row) => ({ text: text(row, "text"), data: text(row, "data") }));
}

function auditActions(world: World): string[] {
  return world.services.db
    .prepare("SELECT action FROM audit ORDER BY id")
    .all()
    .map((row) => text(row, "action"));
}

function auditRows(world: World): { actor: string; action: string; target: string }[] {
  return world.services.db
    .prepare("SELECT actor, action, target FROM audit ORDER BY id")
    .all()
    .map((row) => ({ actor: text(row, "actor"), action: text(row, "action"), target: text(row, "target") }));
}

function team(world: World, id: string): Conversation {
  const conversation = readConversation(world.services.db, id);
  if (conversation === null || conversation.kind !== "team") throw new Error(`missing team ${id}`);
  return conversation;
}

function teamMemberIds(world: World, id: string): string[] {
  return (team(world, id).members ?? []).map((member) => member.bot);
}

function liveBots(world: World): string[] {
  return world.services.db
    .prepare("SELECT id FROM bots WHERE archived_at IS NULL ORDER BY id")
    .all()
    .map((row) => text(row, "id"));
}

async function createTeam(
  world: World,
  id: string,
  coordinator: string,
  members: readonly string[],
  title = id,
): Promise<void> {
  await callMethod(world.daemon.socketPath, "team.create", { id, title, coordinator, members: [...members] });
}

const batchKeys = new WeakMap<World, string>();

function batchChanges(): readonly BotApplyChange[] {
  return [
    { method: "team.update", id: "team-1", coordinator: "lead", members: ["lead", "ada"] },
    { method: "bot.delete", id: "extra" },
    { method: "team.delete", id: "team-2" },
  ];
}

function batchParams(world: World): { key: string; changes: readonly BotApplyChange[] } {
  const key = batchKeys.get(world);
  if (key === undefined) throw new Error("missing batch key");
  return { key, changes: batchChanges() };
}

async function batchWorld(): Promise<World> {
  const world = await startWorld();
  await createBot(world, "ops", "Ops");
  await createBot(world, "lead", "Lead");
  await createBot(world, "scout", "Scout");
  await createBot(world, "ada", "Ada");
  await createBot(world, "extra", "Extra");
  await createBot(world, "keeper", "Keeper");
  await createTeam(world, "team-1", "lead", ["lead", "scout", "ada"], "Team One");
  await createTeam(world, "team-2", "lead", ["lead", "keeper"], "Team Two");
  batchKeys.set(world, randomUUID());
  return world;
}

async function fakeServer(
  respond: (frame: { readonly id: number; readonly method: string; readonly params: unknown }) => unknown,
): Promise<{
  readonly socketPath: string;
  readonly calls: { readonly method: string; readonly params: unknown }[];
}> {
  const dir = mkdtempSync(join(tmpdir(), "classify-bot-batch-"));
  dirs.push(dir);
  const socketPath = join(dir, "daemon.sock");
  const calls: { readonly method: string; readonly params: unknown }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      const frame = JSON.parse(body) as { id: number; method: string; params: unknown };
      calls.push({ method: frame.method, params: frame.params });
      res.setHeader("content-type", "application/json");
      const answer = respond(frame) ?? {
        id: frame.id,
        ok: false,
        error: { code: "unknown_method", message: `unknown method ${frame.method}` },
      };
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(socketPath, resolve);
  });
  servers.push({
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  });
  return { socketPath, calls };
}

function seatId(world: World, teamId: string, botId: string): string {
  const row = world.services.db
    .prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ? AND bot_id = ?")
    .get(teamId, botId);
  if (row === undefined) throw new Error(`missing seat for ${botId}`);
  return text(row, "id");
}

describe("bot and team management", () => {
  it("lets a full-permission bot create and update bots and teams directly with audit and a notice", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "alpha", "Alpha");
    await createBot(world, "beta", "Beta");
    const env = botEnv(world, "ops");
    const home = world.home;

    expect(await run(["bot", "add", "gamma", "Gamma"], { env, home })).toEqual({
      exitCode: 0,
      stdout: "gamma\n",
      stderr: "",
    });
    expect(await run(["bot", "set", "gamma", "--name", "Gamma Two"], { env, home })).toEqual({
      exitCode: 0,
      stdout: "gamma\n",
      stderr: "",
    });
    expect(
      await run(["team", "add", "team-ops", "--title", "Ops Team", "--coordinator", "alpha", "--member", "beta"], {
        env,
        home,
      }),
    ).toMatchObject({ exitCode: 0 });
    expect(await run(["team", "set", "team-ops", "--title", "Ops Team Two"], { env, home })).toMatchObject({
      exitCode: 0,
    });

    expect(approvalsCount(world)).toBe(0);
    const listed = await callMethod(world.daemon.socketPath, "bot.list", {});
    expect(listed.bots.find((bot) => bot.id === "gamma")?.name).toBe("Gamma Two");
    expect(listed.conversations.find((item) => item.id === "team-ops")?.title).toBe("Ops Team Two");

    expect(auditRows(world)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actor: "bot:ops", action: "bot.create", target: "created bot Gamma (gamma)" }),
        expect.objectContaining({
          actor: "bot:ops",
          action: "bot.update",
          target: "updated bot Gamma Two (gamma): name to Gamma Two",
        }),
        expect.objectContaining({ actor: "bot:ops", action: "team.create", target: "created team Ops Team (team-ops)" }),
        expect.objectContaining({
          actor: "bot:ops",
          action: "team.update",
          target: "updated team Ops Team Two (team-ops): title to Ops Team Two",
        }),
      ]),
    );
    expect(botChangeMessages(world, conversationOf(world, "ops")).map((message) => message.text)).toEqual([
      "Ops created bot Gamma (gamma)",
      "Ops updated bot Gamma Two (gamma): name to Gamma Two",
      "Ops created team Ops Team (team-ops)",
      "Ops updated team Ops Team Two (team-ops): title to Ops Team Two",
    ]);
  });

  it("refuses every management method for a bot whose real permission mode is not full", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "victim", "Victim");
    await createTeam(world, "team-1", "ops", ["ops", "victim"]);
    const env = botEnv(world, "ops");
    const caller: Extract<Caller, { kind: "bot" }> = {
      kind: "bot",
      botId: "ops",
      conversationId: conversationOf(world, "ops"),
      turnId: randomUUID(),
      orchestrator: true,
    };

    for (const mode of ["read-only", "guarded", "workspace"]) {
      setPermission(world, "ops", mode);
      const calls: readonly (readonly [string, Record<string, unknown>])[] = [
        ["bot.create", { id: "new-bot", name: "New Bot" }],
        ["bot.update", { id: "victim", key: randomUUID(), name: "Renamed" }],
        ["bot.delete", { id: "victim", key: randomUUID() }],
        ["team.create", { id: "team-new", title: "New Team", coordinator: "ops", members: ["ops", "victim"] }],
        ["team.update", { id: "team-1", key: randomUUID(), title: "Renamed Team" }],
        ["team.delete", { id: "team-1", key: randomUUID() }],
        ["bot.apply", { key: randomUUID(), changes: [{ method: "bot.delete", id: "victim" }] }],
      ];
      for (const [method, params] of calls) {
        const result = await capture(
          callMethod(world.daemon.socketPath, method as "bot.create", params as never, undefined, env),
        );
        expect(result).toMatchObject({
          ok: false,
          error: { code: "forbidden", message: "only a full-permission bot can change bots and teams" },
        });
      }
      expect(pendingCount(world)).toBe(0);
      expect(liveBots(world)).toEqual(expect.arrayContaining(["ops", "victim"]));
      expect(team(world, "team-1").title).toBe("team-1");
      await expect(
        gateBot(world.services, caller, "bot.create", { id: "other", name: "Other" }),
      ).rejects.toMatchObject({ code: "forbidden", message: "only a full-permission bot can change bots and teams" });
    }
  });

  it("rejects a bot changing its own permission, model, allowlist, or orchestrator and deleting itself", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "other", "Other");
    const env = botEnv(world, "ops");

    const refused: readonly (readonly [string, Record<string, unknown>, string])[] = [
      ["bot.update", { id: "ops", key: randomUUID(), permission: "guarded" }, "a bot cannot change its own permission mode"],
      ["bot.update", { id: "ops", key: randomUUID(), allowlist: ["npm test"] }, "a bot cannot change its own allowlist"],
      [
        "bot.update",
        { id: "ops", key: randomUUID(), chain: [{ model: "model-a" }] },
        "a bot cannot change its own model or account settings",
      ],
      ["bot.update", { id: "ops", key: randomUUID(), effort: "high" }, "a bot cannot change its own model or account settings"],
      ["bot.update", { id: "ops", key: randomUUID(), tier: "fast" }, "a bot cannot change its own model or account settings"],
      ["bot.delete", { id: "ops", key: randomUUID() }, "a bot cannot delete itself"],
    ];
    for (const [method, params, message] of refused) {
      const result = await capture(
        callMethod(world.daemon.socketPath, method as "bot.update", params as never, undefined, env),
      );
      expect(result).toMatchObject({ ok: false, error: { code: "forbidden", message } });
    }
    const orchestrator = await dispatch(
      world.services,
      {
        kind: "bot",
        botId: "ops",
        conversationId: conversationOf(world, "ops"),
        turnId: randomUUID(),
        orchestrator: true,
      },
      {
        id: 1,
        method: "bot.update",
        params: { id: "ops", key: "k-orchestrator", orchestrator: true } as never,
      },
    );
    expect(orchestrator).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: "a bot cannot change its own orchestrator flag" },
    });
    expect(pendingCount(world)).toBe(0);
    expect(botChangeMessages(world, conversationOf(world, "ops"))).toEqual([]);

    const renamed = await capture(
      callMethod(world.daemon.socketPath, "bot.update", { id: "ops", key: randomUUID(), name: "Ops Two" }, undefined, env),
    );
    expect(renamed).toMatchObject({ ok: true });

    setOrchestrator(world, "other");
    const last = await capture(
      callMethod(world.daemon.socketPath, "bot.delete", { id: "other", key: randomUUID() }, undefined, env),
    );
    expect(last).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: "a bot cannot delete the last orchestrator bot" },
    });
    expect(pendingCount(world)).toBe(0);
    expect(liveBots(world)).toEqual(expect.arrayContaining(["ops", "other"]));
  });

  it("rejects a batch that deletes the last orchestrator, deletes the actor, or repeats a change", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "orch-a", "Orch A");
    await createBot(world, "orch-b", "Orch B");
    setOrchestrator(world, "orch-a");
    setOrchestrator(world, "orch-b");
    const env = botEnv(world, "ops");

    const last = await capture(
      callMethod(
        world.daemon.socketPath,
        "bot.apply",
        {
          key: randomUUID(),
          changes: [
            { method: "bot.delete", id: "orch-a" },
            { method: "bot.delete", id: "orch-b" },
          ],
        },
        undefined,
        env,
      ),
    );
    expect(last).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: "a bot cannot delete the last orchestrator bot" },
    });
    const self = await capture(
      callMethod(
        world.daemon.socketPath,
        "bot.apply",
        { key: randomUUID(), changes: [{ method: "bot.delete", id: "ops" }] },
        undefined,
        env,
      ),
    );
    expect(self).toMatchObject({ ok: false, error: { code: "forbidden", message: "a bot cannot delete itself" } });
    const duplicate = await capture(
      callMethod(
        world.daemon.socketPath,
        "bot.apply",
        {
          key: randomUUID(),
          changes: [
            { method: "team.delete", id: "t" },
            { method: "team.delete", id: "t" },
          ],
        },
        undefined,
        env,
      ),
    );
    expect(duplicate).toMatchObject({ ok: false, error: { code: "invalid_params" } });
    expect(pendingCount(world)).toBe(0);
    expect(liveBots(world)).toEqual(expect.arrayContaining(["ops", "orch-a", "orch-b"]));
  });

  it("rejects broader-permission changes and modifications in the server guard", async () => {
    const world = await startWorld();
    await createBot(world, "full-bot", "Full Bot");
    await createBot(world, "guarded-bot", "Guarded Bot");
    await createBot(world, "guarded-two", "Guarded Two");
    setPermission(world, "guarded-bot", "guarded");
    setPermission(world, "guarded-two", "guarded");
    await createTeam(world, "team-1", "guarded-bot", ["guarded-bot", "guarded-two", "full-bot"]);
    const caller: Extract<Caller, { kind: "bot" }> = {
      kind: "bot",
      botId: "guarded-bot",
      conversationId: conversationOf(world, "guarded-bot"),
      turnId: randomUUID(),
      orchestrator: false,
    };
    const db = world.services.db;

    expect(() => {
      guardBotCreate(db, caller, { id: "new", name: "New" });
    }).toThrow("broader permissions than itself");
    expect(() => {
      guardBotCreate(db, caller, { id: "new", name: "New", permission: "full" });
    }).toThrow("broader permissions than itself");
    expect(() => {
      guardBotCreate(db, caller, { id: "new", name: "New", permission: "guarded" });
    }).not.toThrow();
    expect(() => {
      guardBotUpdate(db, caller, { id: "full-bot", key: "k", name: "Renamed" });
    }).toThrow("a bot cannot modify a bot with broader permissions than itself");
    expect(() => {
      guardBotUpdate(db, caller, { id: "guarded-two", key: "k", permission: "full" });
    }).toThrow("broader permissions than itself");
    expect(() => {
      guardBotUpdate(db, caller, { id: "guarded-two", key: "k", name: "Renamed" });
    }).not.toThrow();
    expect(() => {
      guardBotDelete(db, caller, { id: "full-bot", key: "k" });
    }).toThrow("a bot cannot delete a bot with broader permissions than itself");
    expect(() => {
      guardTeamUpdate(db, caller, {
        id: "team-1",
        coordinator: "guarded-bot",
        members: ["guarded-bot", "guarded-two"],
      });
    }).toThrow("a bot cannot remove a bot with broader permissions from a team");
    expect(() => {
      guardBotApply(db, caller, [{ method: "bot.delete", id: "full-bot" }]);
    }).toThrow("a bot cannot delete a bot with broader permissions than itself");
  });

  it("asks one approval for a single bot deletion and runs it only after allow", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "victim", "Victim");
    const env = botEnv(world, "ops");
    const call = capture(
      callMethod(world.daemon.socketPath, "bot.delete", { id: "victim", key: randomUUID() }, undefined, env),
    );
    const approval = await waitPending(world, "bot.delete");
    expect(pendingCount(world)).toBe(1);
    expect(approval.summary).toBe("delete bot Victim (victim)");
    expect(approval.kind).toBe("ask");
    const answered = await resolve(world, approval.id, "allow-once");
    expect(answered).toMatchObject({ state: "allowed" });
    expect(await call).toEqual({ ok: true, value: {} });
    expect(liveBots(world)).not.toContain("victim");
    expect(botChangeMessages(world, conversationOf(world, "ops")).map((message) => message.text)).toEqual([
      "Ops deleted bot Victim (victim)",
    ]);
    expect(auditRows(world)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actor: "bot:ops", action: "bot.delete", target: "deleted bot Victim (victim)" }),
        expect.objectContaining({ action: "tool.ask" }),
        expect.objectContaining({ action: "tool.allow-once" }),
      ]),
    );
  });

  it("denies a single bot deletion, keeps the bot, and writes no change notice or audit", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "victim", "Victim");
    const env = botEnv(world, "ops");
    const call = capture(
      callMethod(world.daemon.socketPath, "bot.delete", { id: "victim", key: randomUUID() }, undefined, env),
    );
    const approval = await waitPending(world, "bot.delete");
    await resolve(world, approval.id, "deny");
    expect(await call).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: "the approval was denied" },
    });
    expect(liveBots(world)).toContain("victim");
    expect(botChangeMessages(world, conversationOf(world, "ops"))).toEqual([]);
    expect(auditActions(world)).not.toContain("bot.delete");
    expect(auditActions(world)).toEqual(expect.arrayContaining(["tool.ask", "tool.deny"]));
  });

  it("expires a single bot deletion with no change and tells the bot nothing ran", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "victim", "Victim");
    const env = botEnv(world, "ops");
    const call = capture(
      callMethod(world.daemon.socketPath, "bot.delete", { id: "victim", key: randomUUID() }, undefined, env),
    );
    const approval = await waitPending(world, "bot.delete");
    expect(
      expireDue(world.services.db, world.services.hub, new Date(Date.parse(approval.expiresAt) + 1).toISOString()),
    ).toBe(1);
    expect(await call).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: APPROVAL_EXPIRED },
    });
    expect(liveBots(world)).toContain("victim");
    expect(botChangeMessages(world, conversationOf(world, "ops"))).toEqual([]);
    expect(auditActions(world)).not.toContain("bot.delete");
    expect(auditActions(world)).toContain("tool.expire");
  });

  it("asks for a team deletion and for a team update that removes a member, and not for a rename", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "lead", "Lead");
    await createBot(world, "scout", "Scout");
    await createBot(world, "ada", "Ada");
    await createTeam(world, "team-1", "lead", ["lead", "scout", "ada"], "Launch");
    await createTeam(world, "team-2", "lead", ["lead", "scout"], "Desk");
    const env = botEnv(world, "ops");

    const rename = await capture(
      callMethod(
        world.daemon.socketPath,
        "team.update",
        { id: "team-1", key: randomUUID(), title: "Launch Two" },
        undefined,
        env,
      ),
    );
    expect(rename).toMatchObject({ ok: true });
    expect(pendingCount(world)).toBe(0);

    const call = capture(
      callMethod(
        world.daemon.socketPath,
        "team.update",
        { id: "team-1", key: randomUUID(), members: ["lead", "ada"] },
        undefined,
        env,
      ),
    );
    const approval = await waitPending(world, "team.update");
    expect(approval.summary).toContain("remove Scout (scout)");
    await resolve(world, approval.id, "allow-once");
    expect(await call).toMatchObject({ ok: true });
    expect(teamMemberIds(world, "team-1")).toEqual(["lead", "ada"]);

    const removeTeam = capture(
      callMethod(world.daemon.socketPath, "team.delete", { id: "team-2", key: randomUUID() }, undefined, env),
    );
    const teamApproval = await waitPending(world, "team.delete");
    expect(teamApproval.summary).toBe("delete team Desk (team-2)");
    await resolve(world, teamApproval.id, "allow-once");
    expect(await removeTeam).toEqual({ ok: true, value: {} });
    expect(world.services.db.prepare("SELECT 1 FROM conversations WHERE id = 'team-2'").get()).toBeUndefined();

    expect(botChangeMessages(world, conversationOf(world, "ops")).map((message) => message.text)).toEqual([
      "Ops updated team Launch Two (team-1): title to Launch Two",
      "Ops updated team Launch Two (team-1): removed Scout (scout)",
      "Ops deleted team Desk (team-2)",
    ]);
    expect(auditActions(world)).toEqual(expect.arrayContaining(["team.update", "team.delete"]));
  });

  it("puts the notice in the team conversation when the actor works in a team seat", async () => {
    const world = await startWorld();
    await createBot(world, "ops", "Ops");
    await createBot(world, "lead", "Lead");
    await createBot(world, "ada", "Ada");
    await createTeam(world, "team-1", "lead", ["lead", "ops", "ada"], "Launch");
    const seat = seatId(world, "team-1", "ops");
    const env = botEnv(world, "ops", seat);
    const result = await capture(
      callMethod(world.daemon.socketPath, "bot.update", { id: "ada", key: randomUUID(), name: "Ada Two" }, undefined, env),
    );
    expect(result).toMatchObject({ ok: true });
    expect(botChangeMessages(world, "team-1").map((message) => message.text)).toEqual([
      "Ops updated bot Ada Two (ada): name to Ada Two",
    ]);
    expect(botChangeMessages(world, seat)).toEqual([]);
  });

  it("applies a batched approval card once after allow and replays the key", async () => {
    const world = await batchWorld();
    const env = botEnv(world, "ops");
    const call = capture(callMethod(world.daemon.socketPath, "bot.apply", batchParams(world), undefined, env));
    const approval = await waitPending(world, "bot.apply");
    expect(pendingCount(world)).toBe(1);
    expect(approval.summary).toBe("Bot changes (3): update team team-1, delete bot extra, delete team team-2");
    expect(approval.detail).toContain("update team Team One (team-1): remove Scout (scout)");
    expect(approval.detail).toContain("delete bot Extra (extra)");
    expect(approval.detail).toContain("delete team Team Two (team-2)");
    await resolve(world, approval.id, "allow-once");
    const result = await call;
    expect(result).toMatchObject({
      ok: true,
      value: {
        applied: [
          { method: "team.update", id: "team-1" },
          { method: "bot.delete", id: "extra" },
          { method: "team.delete", id: "team-2" },
        ],
      },
    });
    expect(teamMemberIds(world, "team-1")).toEqual(["lead", "ada"]);
    expect(liveBots(world)).not.toContain("extra");
    expect(world.services.db.prepare("SELECT 1 FROM conversations WHERE id = 'team-2'").get()).toBeUndefined();
    expect(botChangeMessages(world, conversationOf(world, "ops")).map((message) => message.text)).toEqual([
      "Ops changed bots and teams: updated team Team One (team-1): removed Scout (scout); deleted bot Extra (extra); deleted team Team Two (team-2)",
    ]);
    expect(auditRows(world)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actor: "bot:ops", action: "team.update" }),
        expect.objectContaining({ actor: "bot:ops", action: "bot.delete" }),
        expect.objectContaining({ actor: "bot:ops", action: "team.delete" }),
      ]),
    );
    const replay = await capture(callMethod(world.daemon.socketPath, "bot.apply", batchParams(world), undefined, env));
    expect(replay).toEqual(result);
    expect(pendingCount(world)).toBe(0);
    expect(auditActions(world).filter((action) => action === "bot.delete")).toHaveLength(1);
  });

  it("denies a batched approval card and applies nothing", async () => {
    const world = await batchWorld();
    const env = botEnv(world, "ops");
    const call = capture(callMethod(world.daemon.socketPath, "bot.apply", batchParams(world), undefined, env));
    const approval = await waitPending(world, "bot.apply");
    await resolve(world, approval.id, "deny");
    expect(await call).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: "the approval was denied" },
    });
    expect(teamMemberIds(world, "team-1")).toEqual(["lead", "ada", "scout"]);
    expect(liveBots(world)).toContain("extra");
    expect(world.services.db.prepare("SELECT 1 FROM conversations WHERE id = 'team-2'").get()).toBeDefined();
    expect(botChangeMessages(world, conversationOf(world, "ops"))).toEqual([]);
    expect(auditActions(world)).not.toContain("bot.delete");
    expect(auditActions(world)).toEqual(expect.arrayContaining(["tool.ask", "tool.deny"]));
  });

  it("expires a batched approval card and applies nothing", async () => {
    const world = await batchWorld();
    const env = botEnv(world, "ops");
    const call = capture(callMethod(world.daemon.socketPath, "bot.apply", batchParams(world), undefined, env));
    const approval = await waitPending(world, "bot.apply");
    expect(
      expireDue(world.services.db, world.services.hub, new Date(Date.parse(approval.expiresAt) + 1).toISOString()),
    ).toBe(1);
    expect(await call).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: APPROVAL_EXPIRED },
    });
    expect(teamMemberIds(world, "team-1")).toEqual(["lead", "ada", "scout"]);
    expect(liveBots(world)).toContain("extra");
    expect(world.services.db.prepare("SELECT 1 FROM conversations WHERE id = 'team-2'").get()).toBeDefined();
    expect(botChangeMessages(world, conversationOf(world, "ops"))).toEqual([]);
    expect(auditActions(world)).not.toContain("bot.delete");
    expect(auditActions(world)).toContain("tool.expire");
  });

  it("parses and sends bot and team batches, and tells an old server it needs an update", async () => {
    expect(parseBotArgs(["rm", "a", "b"])).toEqual({ action: "rm", ids: ["a", "b"] });
    expect(parseBotArgs(["apply", "--json", "[]"])).toEqual({ action: "apply", source: { json: "[]" } });
    expect(parseBotArgs(["apply", "--file", "changes.json"])).toEqual({
      action: "apply",
      source: { file: "changes.json" },
    });
    expect(() => parseBotArgs(["apply"])).toThrow(/--json/);
    expect(parseTeamArgs(["rm", "a", "b"])).toEqual({ action: "rm", ids: ["a", "b"] });
    expect(() => parseBotArgs(["rm"])).toThrow(/bot rm/);

    const old = await fakeServer(() => undefined);
    const applyPayload = JSON.stringify([{ method: "bot.delete", id: "b1" }]);
    await expect(runBot({ action: "apply", source: { json: applyPayload } }, old.socketPath)).rejects.toThrow(
      FeatureMissingError,
    );
    await expect(runBot({ action: "apply", source: { json: applyPayload } }, old.socketPath)).rejects.toThrow(
      "This needs a newer Classify Server. Update Classify Server.",
    );
    expect(old.calls.map((call) => call.method)).toEqual(["bot.apply", "bot.apply"]);
    await expect(runBot({ action: "rm", ids: ["b1", "b2"] }, old.socketPath)).rejects.toThrow(FeatureMissingError);
    await expect(runTeam({ action: "rm", ids: ["t1", "t2"] }, old.socketPath)).rejects.toThrow(FeatureMissingError);
    expect(old.calls.at(-2)?.params).toMatchObject({
      changes: [
        { method: "bot.delete", id: "b1" },
        { method: "bot.delete", id: "b2" },
      ],
    });
    expect(old.calls.at(-1)?.params).toMatchObject({
      changes: [
        { method: "team.delete", id: "t1" },
        { method: "team.delete", id: "t2" },
      ],
    });

    const single = await fakeServer((frame) => {
      if (frame.method === "bot.delete" || frame.method === "team.delete") {
        return { id: frame.id, ok: true, result: {} };
      }
      return undefined;
    });
    expect(await runBot({ action: "rm", ids: ["b1"] }, single.socketPath)).toBe("removed b1\n");
    expect(await runTeam({ action: "rm", ids: ["t1"] }, single.socketPath)).toBe("removed t1\n");
    expect(single.calls.map((call) => call.method)).toEqual(["bot.delete", "team.delete"]);
  });
});
