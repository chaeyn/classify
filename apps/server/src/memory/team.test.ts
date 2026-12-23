import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, Message, Result } from "@chaeyn/classify-protocol";

type EventMessage = Extract<Message, { kind: "event" }> & { readonly teamMemory: NonNullable<Extract<Message, { kind: "event" }>["teamMemory"]> };
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { recentTeamLines } from "../conversations/teams.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { QUICK_REFUSAL } from "../quick/context.js";
import { TEAM_MEMORY_TOKEN_CAP } from "./team.js";

const running: RunningDaemon[] = [];
const dbs: DatabaseSync[] = [];
const tokens: string[] = [];

afterEach(async () => {
  for (const turnId of tokens.splice(0)) endTurnToken(turnId);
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
  const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
  running.push(daemon);
  for (const bot of [
    { id: "lead", name: "Lead" },
    { id: "scout", name: "Scout" },
    { id: "other", name: "Other" },
  ]) {
    await callMethod(daemon.socketPath, "bot.create", bot);
  }
  const teamId = "team-1";
  await callMethod(daemon.socketPath, "team.create", {
    id: teamId,
    title: "Alpha",
    coordinator: "lead",
    members: ["lead", "scout"],
  });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  dbs.push(db);
  return { daemon, home, dataDir, db, teamId };
}

function mainOf(db: DatabaseSync, botId: string): string {
  const row = db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main'").get(botId);
  if (row === undefined || typeof row["id"] !== "string") throw new Error(`no main for ${botId}`);
  return row["id"];
}

function seatOf(db: DatabaseSync, teamId: string, botId: string): string {
  const existing = db.prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ? AND bot_id = ?").get(teamId, botId);
  if (existing !== undefined && typeof existing["id"] === "string") return existing["id"];
  const id = `seat-${teamId}-${botId}`;
  db.prepare("INSERT INTO conversations (id, bot_id, kind, team_id, created_at) VALUES (?, ?, 'seat', ?, ?)").run(
    id,
    botId,
    teamId,
    new Date().toISOString(),
  );
  return id;
}

function quickOf(db: DatabaseSync, botId: string): string {
  const id = `quick-${botId}`;
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'quick', ?)").run(
    id,
    botId,
    new Date().toISOString(),
  );
  return id;
}

function addTurn(
  db: DatabaseSync,
  input: { readonly conversationId: string; readonly trigger: string; readonly team?: string; readonly role?: string; readonly planStep?: string },
): string {
  const id = randomUUID();
  const team =
    input.role === undefined && input.team === undefined
      ? null
      : JSON.stringify({ conversation: input.team ?? "team-1", post: "p1", ...(input.role === undefined ? {} : { role: input.role }) });
  db.prepare(
    `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, team, plan_step)
     VALUES (?, ?, ?, 'running', ?, '[]', ?, ?)`,
  ).run(id, input.conversationId, input.trigger, new Date().toISOString(), team, input.planStep ?? null);
  return id;
}

function envFor(turnId: string, botId: string, conversationId: string): NodeJS.ProcessEnv {
  const token = beginTurnToken({ turnId, botId, conversationId });
  tokens.push(turnId);
  return { [TURN_TOKEN_ENV]: token };
}

async function rules(
  world: World,
  team = world.teamId,
): Promise<Result<"team.memory.read">> {
  return callMethod(world.daemon.socketPath, "team.memory.read", { team });
}

async function eventRows(world: World): Promise<EventMessage[]> {
  const page = await callMethod(world.daemon.socketPath, "conversation.read", { conversation: world.teamId });
  return page.messages.filter(
    (message): message is EventMessage => message.kind === "event" && message.teamMemory !== undefined,
  );
}

function factsFile(world: World, team = world.teamId): string {
  return join(world.dataDir, "teams", team, "memory", "facts.md");
}

function supersededFile(world: World, team = world.teamId): string {
  return join(world.dataDir, "teams", team, "memory", "superseded.md");
}

function teamFolder(world: World, team = world.teamId): string {
  return join(world.dataDir, "teams", team);
}

async function waitPendingApproval(world: World): Promise<Approval> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const listed = await callMethod(world.daemon.socketPath, "approval.list", {});
    const pending = listed.approvals.find((item) => item.state === "pending" && item.tool === "team.memory.change");
    if (pending !== undefined) return pending;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("no pending approval");
}

async function resolveApproval(world: World, id: string, decision: "allow-once" | "deny"): Promise<void> {
  await callMethod(world.daemon.socketPath, "approval.resolve", { id, decision, key: randomUUID() });
}

describe("team memory store and methods", () => {
  it("applies the person's changes and writes the rule files and thread rows", async () => {
    const world = await boot();
    const added = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-add",
      text: "Commit once per step.",
    });
    expect(added.rules).toHaveLength(1);
    expect(added.rules[0]?.text).toBe("Commit once per step.");
    expect(added.rules[0]?.date ?? "").toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(added.tokens).toBeGreaterThan(0);
    expect(added.cap).toBe(TEAM_MEMORY_TOKEN_CAP);
    expect(readFileSync(factsFile(world), "utf8")).toContain("- Commit once per step. (as of ");
    const firstRows = await eventRows(world);
    expect(firstRows).toHaveLength(1);
    expect(firstRows[0]).toMatchObject({
      id: added.message,
      kind: "event",
      type: "team-memory",
      text: "The person added a team rule: Commit once per step.",
      teamMemory: { team: world.teamId, op: "add", before: null, after: "Commit once per step.", undone: false },
    });
    expect(recentTeamLines(world.db, world.teamId)).toEqual([]);
    expect(world.db.prepare("SELECT unread_count FROM conversations WHERE id = ?").get(world.teamId)).toEqual({ unread_count: 0 });

    const edited = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "edit",
      team: world.teamId,
      key: "k-edit",
      old: "Commit once",
      text: "Commit once per finished step.",
    });
    expect(edited.rules.map((rule) => rule.text)).toEqual(["Commit once per finished step."]);
    expect(readFileSync(factsFile(world), "utf8")).not.toContain("Commit once per step.");
    expect(readFileSync(supersededFile(world), "utf8")).toContain("Commit once per step.");
    expect((await eventRows(world)).at(-1)).toMatchObject({
      id: edited.message,
      text: "The person changed a team rule: Commit once per step. -> Commit once per finished step.",
      teamMemory: { op: "edit", before: "Commit once per step.", after: "Commit once per finished step.", undone: false },
    });

    const removed = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "remove",
      team: world.teamId,
      key: "k-remove",
      old: "finished step",
    });
    expect(removed.rules).toEqual([]);
    expect(readFileSync(supersededFile(world), "utf8")).toContain("Commit once per finished step.");
    expect((await eventRows(world)).at(-1)).toMatchObject({
      id: removed.message,
      text: "The person removed a team rule: Commit once per finished step.",
      teamMemory: { op: "remove", before: "Commit once per finished step.", after: null, undone: false },
    });
  });

  it("clears all rules and records one row", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-1", text: "Rule one." });
    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-2", text: "Rule two." });
    const cleared = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "clear",
      team: world.teamId,
      key: "k-clear",
    });
    expect(cleared.rules).toEqual([]);
    const row = (await eventRows(world)).at(-1);
    expect(row?.text).toBe("The person cleared all team rules");
    expect(row?.teamMemory).toMatchObject({ op: "clear", before: "Rule one.\nRule two.", after: null, undone: false });
    expect(readFileSync(supersededFile(world), "utf8")).toContain("Rule one.");
    expect(readFileSync(supersededFile(world), "utf8")).toContain("Rule two.");
  });

  it("lets an answering member save directly and from its 1:1 chat", async () => {
    const world = await boot();
    const seat = seatOf(world.db, world.teamId, "scout");
    const seatTurn = addTurn(world.db, { conversationId: seat, trigger: "user", team: world.teamId, role: "answer" });
    const saved = await callMethod(
      world.daemon.socketPath,
      "team.memory.change",
      { op: "add", key: "k-answer", text: "Report progress every hour." },
      undefined,
      envFor(seatTurn, "scout", seat),
    );
    expect(saved.rules.map((rule) => rule.text)).toEqual(["Report progress every hour."]);
    expect((await eventRows(world)).at(-1)).toMatchObject({
      id: saved.message,
      text: "Scout added a team rule: Report progress every hour.",
      teamMemory: { op: "add", after: "Report progress every hour." },
    });

    const main = mainOf(world.db, "scout");
    const mainTurn = addTurn(world.db, { conversationId: main, trigger: "user" });
    const fromMain = await callMethod(
      world.daemon.socketPath,
      "team.memory.change",
      { op: "add", team: world.teamId, key: "k-main", text: "Keep pull requests small." },
      undefined,
      envFor(mainTurn, "scout", main),
    );
    expect(fromMain.rules.map((rule) => rule.text)).toContain("Keep pull requests small.");
    expect((await eventRows(world)).at(-1)?.conversation).toBe(world.teamId);
  });

  it("refuses a plan step and a passive read", async () => {
    const world = await boot();
    const seat = seatOf(world.db, world.teamId, "scout");
    const planTurn = addTurn(world.db, {
      conversationId: seat,
      trigger: "user",
      team: world.teamId,
      role: "work",
      planStep: "s0",
    });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.memory.change",
        { op: "add", key: "k-plan", text: "Plan rule." },
        undefined,
        envFor(planTurn, "scout", seat),
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: "The answerer saves team rules." });

    const readTurn = addTurn(world.db, { conversationId: seat, trigger: "user", team: world.teamId, role: "read" });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.memory.change",
        { op: "add", key: "k-read", text: "Read rule." },
        undefined,
        envFor(readTurn, "scout", seat),
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: "The answerer saves team rules." });
    expect((await rules(world)).rules).toEqual([]);
    expect(await eventRows(world)).toEqual([]);
  });

  it("asks the person on routine, wake, Worker, and bot-message turns", async () => {
    const world = await boot();
    const seat = seatOf(world.db, world.teamId, "scout");
    for (const [index, trigger] of (["routine", "wake", "worker", "bot"] as const).entries()) {
      const rule = `Rule for ${trigger}.`;
      const turn = addTurn(world.db, { conversationId: seat, trigger, team: world.teamId, role: "answer" });
      const env = envFor(turn, "scout", seat);
      const key = `k-${trigger}`;
      const pendingCall = callMethod(
        world.daemon.socketPath,
        "team.memory.change",
        { op: "add", key, text: rule },
        undefined,
        env,
      );
      const approval = await waitPendingApproval(world);
      expect(approval.summary).toContain(rule);
      expect(approval.detail).toContain(rule);
      expect((await rules(world)).rules.map((item) => item.text)).not.toContain(rule);
      if (index === 0) {
        await resolveApproval(world, approval.id, "deny");
        await expect(pendingCall).rejects.toMatchObject({ code: "forbidden", message: "the approval was denied" });
        expect((await rules(world)).rules.map((item) => item.text)).not.toContain(rule);
        continue;
      }
      await resolveApproval(world, approval.id, "allow-once");
      const applied = await pendingCall;
      expect(applied.rules.map((item) => item.text)).toContain(rule);
      expect((await eventRows(world)).at(-1)?.text).toBe(`Scout added a team rule: ${rule}`);
    }
  });

  it("refuses a bot outside the team and a quick chat", async () => {
    const world = await boot();
    const otherMain = mainOf(world.db, "other");
    const otherTurn = addTurn(world.db, { conversationId: otherMain, trigger: "user" });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.memory.change",
        { op: "add", team: world.teamId, key: "k-outside", text: "Outsider rule." },
        undefined,
        envFor(otherTurn, "other", otherMain),
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: "You are not a member of this team." });

    const main = mainOf(world.db, "scout");
    const mainTurn = addTurn(world.db, { conversationId: main, trigger: "user" });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.memory.change",
        { op: "add", key: "k-no-team", text: "Unnamed team rule." },
        undefined,
        envFor(mainTurn, "scout", main),
      ),
    ).rejects.toMatchObject({ code: "invalid_params", message: "Name the team with --team <id>." });

    const quick = quickOf(world.db, "scout");
    const quickTurn = addTurn(world.db, { conversationId: quick, trigger: "user" });
    const quickEnv = envFor(quickTurn, "scout", quick);
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-quick", text: "Quick rule." }, undefined, quickEnv),
    ).rejects.toMatchObject({ code: "forbidden", message: QUICK_REFUSAL });
    await expect(callMethod(world.daemon.socketPath, "team.memory.read", { team: world.teamId }, undefined, quickEnv)).rejects.toMatchObject({
      code: "forbidden",
      message: QUICK_REFUSAL,
    });
  });

  it("refuses a duplicate, a secret, and copied text", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-base",
      text: "Run tests before merging.",
    });
    const seat = seatOf(world.db, world.teamId, "scout");
    const answerTurn = addTurn(world.db, { conversationId: seat, trigger: "user", team: world.teamId, role: "answer" });
    const answerEnv = envFor(answerTurn, "scout", seat);
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", key: "k-dup", text: "run tests before merging" }, undefined, answerEnv),
    ).rejects.toMatchObject({ code: "conflict", message: "That rule is already in team memory." });
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", key: "k-secret", text: "Use token=test-value for every call." }, undefined, answerEnv),
    ).rejects.toMatchObject({ code: "forbidden", message: /secret/ });

    const copiedTurn = addTurn(world.db, { conversationId: seat, trigger: "user", team: world.teamId, role: "answer" });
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
    const copiedEnv = envFor(copiedTurn, "scout", seat);
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", key: "k-copy", text: copied }, undefined, copiedEnv),
    ).rejects.toMatchObject({ code: "forbidden", message: /cannot quote tool output/ });
    const reworded = await callMethod(
      world.daemon.socketPath,
      "team.memory.change",
      { op: "add", key: "k-reword", text: "Summarize the weekly report on Friday morning." },
      undefined,
      copiedEnv,
    );
    expect(reworded.rules.map((item) => item.text)).toContain("Summarize the weekly report on Friday morning.");
  });

  it("refuses a write over the token cap and recovers after removing a rule", async () => {
    const world = await boot();
    for (let index = 1; index <= 9; index += 1) {
      const text = `Rule ${String(index)} ${"x".repeat(233)}`;
      await callMethod(world.daemon.socketPath, "team.memory.change", {
        op: "add",
        team: world.teamId,
        key: `k-full-${String(index)}`,
        text,
      });
    }
    const full = await rules(world);
    expect(full.rules).toHaveLength(9);
    expect(full.tokens).toBeLessThanOrEqual(TEAM_MEMORY_TOKEN_CAP);
    const tenth = `Rule 10 ${"x".repeat(232)}`;
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-full-10", text: tenth }),
    ).rejects.toMatchObject({ code: "conflict", message: "Team memory is full. Merge or remove a rule first." });
    expect((await rules(world)).rules).toHaveLength(9);
    const removed = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "remove",
      team: world.teamId,
      key: "k-full-rm",
      old: "Rule 1 ",
    });
    expect(removed.rules).toHaveLength(8);
    const added = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-full-replace",
      text: tenth,
    });
    expect(added.rules).toHaveLength(9);
  });

  it("matches --old by part and fails with the rules when zero or several match", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-1", text: "Run tests before merging." });
    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-2", text: "Run tests in the morning." });
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "remove", team: world.teamId, key: "k-none", old: "deploy" }),
    ).rejects.toMatchObject({ code: "invalid_params", message: /No team rule matches[\s\S]*Run tests before merging\.[\s\S]*Run tests in the morning\./ });
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "edit", team: world.teamId, key: "k-many", old: "run tests", text: "Other rule." }),
    ).rejects.toMatchObject({ code: "invalid_params", message: /More than one team rule matches[\s\S]*Run tests before merging\.[\s\S]*Run tests in the morning\./ });
    const edited = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "edit",
      team: world.teamId,
      key: "k-one",
      old: "morning",
      text: "Run tests every weekday.",
    });
    expect(edited.rules.map((item) => item.text).sort()).toEqual(["Run tests before merging.", "Run tests every weekday."]);
  });

  it("returns the first result for a repeated key", async () => {
    const world = await boot();
    const first = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-repeat",
      text: "Write short notes.",
    });
    const again = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-repeat",
      text: "Write short notes.",
    });
    expect(again).toEqual(first);
    expect((await rules(world)).rules).toHaveLength(1);
    expect(await eventRows(world)).toHaveLength(1);
  });

  it("runs two changes at once without losing one", async () => {
    const world = await boot();
    const texts = ["First concurrent rule.", "Second concurrent rule.", "Third concurrent rule."];
    const results = await Promise.all(
      texts.map((text, index) =>
        callMethod(world.daemon.socketPath, "team.memory.change", {
          op: "add",
          team: world.teamId,
          key: `k-batch-${String(index)}`,
          text,
        }),
      ),
    );
    expect(results.every((result) => result.message.length > 0)).toBe(true);
    const listed = await rules(world);
    expect(listed.rules.map((item) => item.text).sort()).toEqual([...texts].sort());
    expect(await eventRows(world)).toHaveLength(3);
  });

  it("applies Undo and refuses it after a later change", async () => {
    const world = await boot();
    const added = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-add",
      text: "Keep replies short.",
    });
    const undone = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "undo",
      team: world.teamId,
      key: "k-undo",
      message: added.message,
    });
    expect(undone.rules).toEqual([]);
    expect(undone.message).toBe(added.message);
    const row = (await eventRows(world))[0];
    expect(row?.teamMemory).toMatchObject({ op: "add", after: "Keep replies short.", undone: true });
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "undo", team: world.teamId, key: "k-undo-2", message: added.message }),
    ).rejects.toMatchObject({ code: "conflict", message: "This change was already undone." });

    const second = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-add-2",
      text: "Keep replies short.",
    });
    await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "edit",
      team: world.teamId,
      key: "k-edit-2",
      old: "Keep replies short.",
      text: "Keep replies under five lines.",
    });
    await expect(
      callMethod(world.daemon.socketPath, "team.memory.change", { op: "undo", team: world.teamId, key: "k-undo-3", message: second.message }),
    ).rejects.toMatchObject({ code: "conflict", message: "This rule changed since." });
    expect((await rules(world)).rules.map((item) => item.text)).toEqual(["Keep replies under five lines."]);
  });

  it("undoes a removal and a clear", async () => {
    const world = await boot();
    const added = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "add",
      team: world.teamId,
      key: "k-a",
      text: "One rule.",
    });
    const removed = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "remove",
      team: world.teamId,
      key: "k-rm",
      old: "One rule.",
    });
    const restored = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "undo",
      team: world.teamId,
      key: "k-undo-rm",
      message: removed.message,
    });
    expect(restored.rules.map((item) => item.text)).toEqual(["One rule."]);

    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-b", text: "Two rule." });
    const cleared = await callMethod(world.daemon.socketPath, "team.memory.change", { op: "clear", team: world.teamId, key: "k-clear" });
    const afterClear = await callMethod(world.daemon.socketPath, "team.memory.change", {
      op: "undo",
      team: world.teamId,
      key: "k-undo-clear",
      message: cleared.message,
    });
    expect(afterClear.rules.map((item) => item.text).sort()).toEqual(["One rule.", "Two rule."]);
    expect(added.rules.map((item) => item.text)).toEqual(["One rule."]);
  });

  it("deletes the folder with the team, clears a leftover folder on create, and starts empty", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-1", text: "Delete with team." });
    expect(existsSync(teamFolder(world))).toBe(true);
    await callMethod(world.daemon.socketPath, "team.delete", { id: world.teamId, key: "k-delete" });
    expect(existsSync(teamFolder(world))).toBe(false);

    mkdirSync(join(teamFolder(world), "memory"), { recursive: true });
    writeFileSync(factsFile(world), "- Leftover rule. (as of 2026-12-17)\n");
    await callMethod(world.daemon.socketPath, "team.create", {
      id: world.teamId,
      title: "Alpha",
      coordinator: "lead",
      members: ["lead", "scout"],
    });
    expect((await rules(world)).rules).toEqual([]);
    expect(existsSync(factsFile(world))).toBe(false);
  });

  it("removes the folder when deleting a bot leaves a team with one member, and keeps it otherwise", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "bot.create", { id: "fourth", name: "Fourth" });
    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-pair", text: "Pair rule." });
    const trio = "team-trio";
    await callMethod(world.daemon.socketPath, "team.create", {
      id: trio,
      title: "Trio",
      coordinator: "lead",
      members: ["lead", "other", "fourth", "scout"],
    });
    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: trio, key: "k-trio", text: "Trio rule." });
    await callMethod(world.daemon.socketPath, "bot.delete", { id: "scout", key: "k-del-scout" });
    expect(existsSync(teamFolder(world))).toBe(false);
    expect(existsSync(teamFolder(world, trio))).toBe(true);
    await callMethod(world.daemon.socketPath, "bot.delete", { id: "other", key: "k-del-other" });
    expect(existsSync(teamFolder(world, trio))).toBe(true);
    expect((await rules(world, trio)).rules.map((item) => item.text)).toEqual(["Trio rule."]);
  });

  it("removes the team folder and every seat when deleting the team coordinator", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "team.memory.change", { op: "add", team: world.teamId, key: "k-lead", text: "Lead rule." });
    expect(existsSync(teamFolder(world))).toBe(true);
    const seats = world.db
      .prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ?")
      .all(world.teamId)
      .map((row) => text(row, "id"));
    expect(seats).toHaveLength(2);
    await callMethod(world.daemon.socketPath, "bot.delete", { id: "lead", key: "k-del-lead" });
    expect(existsSync(teamFolder(world))).toBe(false);
    expect(world.db.prepare("SELECT id FROM conversations WHERE id = ?").get(world.teamId)).toBeUndefined();
    expect(
      world.db.prepare("SELECT count(*) AS n FROM conversations WHERE kind = 'seat' AND team_id = ?").get(world.teamId),
    ).toEqual({ n: 0 });
    for (const seat of seats) {
      expect(world.db.prepare("SELECT id FROM conversations WHERE id = ?").get(seat)).toBeUndefined();
    }
    expect(mainOf(world.db, "scout")).toBeTruthy();
  });

  it("runs the CLI commands and prints the rules on an ambiguous --old", async () => {
    const world = await boot();
    const env = { MARU_HOME: world.dataDir };
    const added = await run(["team", "memory", "add", "Run tests before merging.", "--team", world.teamId], { env, home: world.home });
    expect(added.exitCode).toBe(0);
    expect(added.stderr).toBe("");
    expect(added.stdout).toContain("- Run tests before merging.");
    expect(added.stdout).toContain(`of ${String(TEAM_MEMORY_TOKEN_CAP)} tokens`);
    await run(["team", "memory", "add", "Run tests in the morning.", "--team", world.teamId], { env, home: world.home });

    const ambiguous = await run(["team", "memory", "rm", "--old", "run tests", "--team", world.teamId], { env, home: world.home });
    expect(ambiguous.exitCode).toBe(1);
    expect(ambiguous.stderr).toContain("More than one team rule matches");
    expect(ambiguous.stderr).toContain("Run tests before merging.");
    expect(ambiguous.stderr).toContain("Run tests in the morning.");
    const missing = await run(["team", "memory", "edit", "--old", "deploy", "New rule.", "--team", world.teamId], { env, home: world.home });
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("No team rule matches");
    expect(missing.stderr).toContain("Run tests before merging.");

    const edited = await run(
      ["team", "memory", "edit", "--old", "morning", "Run tests every weekday.", "--team", world.teamId],
      { env, home: world.home },
    );
    expect(edited.exitCode).toBe(0);
    const listed = await run(["team", "memory", "ls", "--team", world.teamId], { env, home: world.home });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain("Run tests every weekday.");
    expect(listed.stdout).not.toContain("Run tests in the morning.");
    const removed = await run(["team", "memory", "rm", "--old", "before merging", "--team", world.teamId], { env, home: world.home });
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).not.toContain("Run tests before merging.");
  });
});
