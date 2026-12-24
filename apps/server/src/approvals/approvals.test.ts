import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "./token.js";
import { createBot, listBots, updateBot, updateConversationSettings } from "../bots/bots.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { listStoredMessages, readConversationPage } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { sendConversation, setToolRunner, unavailableTool, type LoopHost } from "../loop/engine.js";
import { botFolder } from "../permissions/paths.js";
import type { FailureClass, ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import { Hub, type Subscriber } from "../protocol/hub.js";
import type { SecretStore } from "../secrets/store.js";
import { installToolRunner } from "../tools/run.js";
import { APPROVAL_EXPIRED } from "./constants.js";
import { allowCleared, resolveApproval, expireDue } from "./store.js";

const turns: string[] = [];
const toolResults: string[] = [];
const dbs: DatabaseSync[] = [];
const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  toolResults.splice(0);
  for (const daemon of running.splice(0)) await daemon.close();
  setToolRunner(unavailableTool);
  for (const db of dbs.splice(0)) db.close();
  removeTempHomes();
});

describe("approvals", () => {
  it("runs an approved shell once and does not run a denied one", async () => {
    const fixture = openLoop();
    const allowed = join(fixture.folder, "effect.txt");
    const denied = join(fixture.folder, "denied.txt");

    await askShell(fixture, `node send.mjs --draft-json; printf x >> ${allowed}`, (id) => {
      resolveApproval(fixture.db, fixture.host.hub, id, "allow-once", "local", "local", new Date().toISOString());
      resolveApproval(fixture.db, fixture.host.hub, id, "deny", "local", "local", new Date().toISOString());
    });
    expect(readFileSync(allowed, "utf8")).toBe("x");
    expect(states(fixture.left)).toEqual(["pending", "allowed"]);
    expect(states(fixture.right)).toEqual(["pending", "allowed"]);
    expect(actions(fixture.db)).toEqual(expect.arrayContaining(["tool.ask", "tool.allow-once"]));

    await askShell(fixture, `node send.mjs --draft-json; printf x >> ${denied}`, (id) => {
      resolveApproval(fixture.db, fixture.host.hub, id, "deny", "local", "local", new Date().toISOString());
    });
    expect(existsSync(denied)).toBe(false);
    expect(states(fixture.left).filter((state) => state === "denied").length).toBeGreaterThan(0);
  });

  it("runs a shell immediately and keeps a send waiting after a permission update", async () => {
    const fixture = openLoop();
    const effect = join(fixture.folder, "effect.txt");
    const now = (): string => new Date().toISOString();

    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: randomUUID(),
      text: `printf x >> ${effect}`,
    });
    await settled(fixture.db, sent.turn);
    expect(readFileSync(effect, "utf8")).toBe("x");
    expect(fixture.db.prepare("SELECT count(*) AS n FROM approvals").get()).toEqual({ n: 0 });

    const held = join(fixture.folder, "held.txt");
    const waiting = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: randomUUID(),
      text: `node send.mjs --draft-json; printf x >> ${held}`,
    });
    const id = await pendingId(fixture.db, waiting.turn);
    updateConversationSettings(
      fixture.db,
      { conversation: fixture.conversationId, key: randomUUID(), permission: "full", confirm: "full-access" },
      now(),
    );
    expect(await allowCleared(fixture.db, fixture.host.hub, now())).toBe(0);
    expect(existsSync(held)).toBe(false);
    resolveApproval(fixture.db, fixture.host.hub, id, "allow-once", "local", "local", now());
    await settled(fixture.db, waiting.turn);
    expect(readFileSync(held, "utf8")).toBe("x");
  });

  it("expires an unanswered approval as deny and does not run the tool", async () => {
    const fixture = openLoop();
    const target = join(fixture.folder, "expired.txt");
    await askShell(fixture, `node send.mjs --draft-json; printf x >> ${target}`, (id) => {
      const row = fixture.db.prepare("SELECT expires_at FROM approvals WHERE id = ?").get(id);
      if (row === undefined) throw new Error("missing approval");
      expireDue(fixture.db, fixture.host.hub, text(row, "expires_at"));
    });
    expect(existsSync(target)).toBe(false);
    const frame = fixture.left.filter((event) => event.event === "approval").at(-1);
    expect(frame?.event).toBe("approval");
    if (frame?.event === "approval") expect(frame.data.state).toBe("expired");
    const turn = fixture.db.prepare("SELECT status, status_text FROM turns ORDER BY started_at DESC LIMIT 1").get();
    if (turn === undefined) throw new Error("missing turn");
    expect(text(turn, "status")).toBe("done");
    expect(turn["status_text"]).toBeNull();
  });

  it("holds an approval for the bot's own window, then leaves a note and tells the bot how to retry", async () => {
    const fixture = openLoop();
    updateBot(fixture.db, { id: "bot-1", key: randomUUID(), approvalMinutes: 30 }, stamp());
    const target = join(fixture.folder, "window.txt");
    await askShell(fixture, `node send.mjs --draft-json; printf x >> ${target}`, (id) => {
      const row = fixture.db.prepare("SELECT created_at, expires_at FROM approvals WHERE id = ?").get(id);
      if (row === undefined) throw new Error("missing approval");
      const window = Date.parse(text(row, "expires_at")) - Date.parse(text(row, "created_at"));
      expect(window).toBe(30 * 60_000);
      expect(expireDue(fixture.db, fixture.host.hub, new Date(Date.parse(text(row, "expires_at")) - 1).toISOString())).toBe(0);
      expect(expireDue(fixture.db, fixture.host.hub, text(row, "expires_at"))).toBe(1);
    });
    expect(existsSync(target)).toBe(false);
    expect(toolResults).toContain(APPROVAL_EXPIRED);
    const notes = fixture.db
      .prepare("SELECT text, data FROM messages WHERE conversation_id = ? AND kind = 'event'")
      .all(fixture.conversationId)
      .map((row) => ({ text: text(row, "text"), type: (JSON.parse(text(row, "data")) as { type: string }).type }));
    expect(notes.map((note) => note.type)).toEqual(["approval-expired"]);
    expect(notes[0]?.text).toMatch(/^Approval expired after 30 min with no answer: .+\. Nothing ran\. Reply to Bot to try again\.$/);
    expect(actions(fixture.db)).toContain("tool.expire");

    updateBot(fixture.db, { id: "bot-1", key: randomUUID(), approvalMinutes: null }, stamp());
    expect(listBots(fixture.db).bots.find((bot) => bot.id === "bot-1")?.approvalMinutes).toBeUndefined();
  });

  it("lets only the person answer an approval, never the bot that asked or a joined computer", async () => {
    const daemon = await serve();
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-ask", name: "Asker" });
    const updated = await callMethod(daemon.socketPath, "bot.update", { id: "bot-ask", key: randomUUID(), approvalMinutes: 45 });
    expect(updated.approvalMinutes).toBe(45);
    await expect(
      callMethod(daemon.socketPath, "bot.update", { id: "bot-ask", key: randomUUID(), approvalMinutes: 61 }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === "bot-ask")?.id;
    if (conversation === undefined) throw new Error("missing conversation");
    const turnId = trackTurn();
    insertTurn(daemon.dataDir, turnId, conversation);
    const token = beginTurnToken({ turnId, botId: "bot-ask", conversationId: conversation });
    const env = { MARU_HOME: daemon.dataDir, [TURN_TOKEN_ENV]: token };
    await callMethod(
      daemon.socketPath,
      "conversation.post",
      { id: "run-card", text: "", key: "k-run", post: "run", run: { command: "maru bot ls", reason: "List the bots" } },
      undefined,
      env,
    );
    const pending = (await callMethod(daemon.socketPath, "approval.list", {})).approvals.find((item) => item.state === "pending");
    if (pending === undefined) throw new Error("missing approval");
    expect(Date.parse(pending.expiresAt) - Date.parse(pending.createdAt)).toBe(45 * 60_000);

    await expect(
      callMethod(daemon.socketPath, "approval.resolve", { id: pending.id, decision: "allow-once", key: "k-bot" }, undefined, env),
    ).rejects.toMatchObject({ code: "forbidden" });
    const still = (await callMethod(daemon.socketPath, "approval.list", {})).approvals.find((item) => item.id === pending.id);
    expect(still?.state).toBe("pending");

    const answered = await callMethod(daemon.socketPath, "approval.resolve", { id: pending.id, decision: "deny", key: "k-person" });
    expect(answered).toMatchObject({ state: "denied", decidedBy: "local" });
  });

  it("takes the answer from a paired phone and refuses a joined computer", async () => {
    const fixture = openLoop();
    const insert = fixture.db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, ?, ?, ?)");
    insert.run("dev-phone", "Test Phone", "client", "key-phone", stamp());
    insert.run("dev-box", "test-box", "joined", "key-box", stamp());
    const services = { ...fixture.host, move: { assertAllows: () => undefined } } as unknown as Services;
    const target = join(fixture.folder, "phone.txt");
    const sent = sendConversation(fixture.host, { conversation: fixture.conversationId, id: randomUUID(), text: `node send.mjs --draft-json; printf x >> ${target}` });
    const id = await pendingId(fixture.db, sent.turn);
    const resolve = (key: string) => ({ id: 1, method: "approval.resolve" as const, params: { id, decision: "allow-once" as const, key } });

    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId: fixture.conversationId, turnId: sent.turn, orchestrator: true };
    expect(await dispatch(services, bot, resolve("k-bot"))).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await dispatch(services, { kind: "device", id: "dev-box" }, resolve("k-box"))).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(existsSync(target)).toBe(false);

    expect(await dispatch(services, { kind: "device", id: "dev-phone" }, resolve("k-phone"))).toMatchObject({
      ok: true,
      result: { state: "allowed", decidedBy: "dev-phone" },
    });
    await settled(fixture.db, sent.turn);
    expect(readFileSync(target, "utf8")).toBe("x");
  });

  it("refuses a turn token used on another conversation and posts into its own", async () => {
    const daemon = await serve();
    const botA = await callMethod(daemon.socketPath, "bot.create", { id: "bot-a", name: "A" });
    const botB = await callMethod(daemon.socketPath, "bot.create", { id: "bot-b", name: "B" });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    const conversationA = listed.conversations.find((item) => item.bot === botA.id)?.id;
    const conversationB = listed.conversations.find((item) => item.bot === botB.id)?.id;
    if (conversationA === undefined || conversationB === undefined) throw new Error("missing conversation");
    const turnId = trackTurn();
    insertTurn(daemon.dataDir, turnId, conversationA);
    const token = beginTurnToken({ turnId, botId: botA.id, conversationId: conversationA });
    const env = { MARU_HOME: daemon.dataDir, [TURN_TOKEN_ENV]: token };

    await expect(
      callMethod(daemon.socketPath, "conversation.post", {
        id: "post-other",
        text: "nope",
        key: "key-other",
        post: "progress",
        conversation: conversationB,
      }, undefined, env),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      callMethod(daemon.socketPath, "conversation.read", { conversation: conversationB }, undefined, env),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      callMethod(daemon.socketPath, "device.list", {}, undefined, { MARU_HOME: daemon.dataDir, [TURN_TOKEN_ENV]: "not-a-token" }),
    ).rejects.toMatchObject({ code: "unauthorized" });

    const progress = { id: "post-own", text: "working", key: "key-own", post: "progress" } as const;
    const posted = await callMethod(daemon.socketPath, "conversation.post", progress, undefined, env);
    expect(posted.message).toBeNull();
    await callMethod(daemon.socketPath, "conversation.post", progress, undefined, env);
    const quiet = await callMethod(daemon.socketPath, "conversation.post", {
      id: "post-quiet",
      text: "",
      key: "key-quiet",
      post: "quiet",
    }, undefined, env);
    expect(quiet.message).toBeNull();

    const sent = await run(["send", "--progress", "from the cli"], { env, home: daemon.home });
    expect(sent.exitCode).toBe(0);
    const hushed = await run(["send", "--quiet"], { env, home: daemon.home });
    expect(hushed.exitCode).toBe(0);
    const page = readPage(daemon.dataDir, conversationA);
    expect(page.messages.flatMap((message) => message.kind === "assistant" ? [[message.post, message.text]] : [])).toEqual([
      ["progress", "working"],
      ["progress", "from the cli"],
    ]);
    const progressDb = openDatabase(join(daemon.dataDir, DATABASE_FILENAME));
    try {
      const turn = progressDb.prepare("SELECT status_text, progress FROM turns WHERE id = ?").get(turnId);
      expect(turn?.["status_text"]).toBe("from the cli");
      const lines = JSON.parse(String(turn?.["progress"])) as { text: string }[];
      expect(lines.map((line) => line.text)).toEqual(["working", "from the cli"]);
    } finally {
      progressDb.close();
    }
    const afterQuiet = await callMethod(daemon.socketPath, "bot.list", {});
    expect(afterQuiet.conversations.find((item) => item.id === conversationA)?.unread).toBe(0);

    const folder = botFolder(daemon.dataDir, botA.id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "note.txt"), "hello file");
    const filed = await run(["send", "--file", join(folder, "note.txt"), "notes"], { env, home: daemon.home });
    expect(filed.exitCode).toBe(0);
    writeFileSync(join(daemon.home, "outside.txt"), "nope");
    const escaped = await run(["send", "--file", join(daemon.home, "outside.txt")], { env, home: daemon.home });
    expect(escaped.exitCode).not.toBe(0);
    const again = readPage(daemon.dataDir, conversationA);
    const postedFile = again.messages.find((message) => message.kind === "assistant" && message.post === "file");
    if (postedFile?.kind !== "assistant") throw new Error("missing file post");
    expect(postedFile.text).toBe("notes");
    expect(postedFile.attachments).toMatchObject([{ name: "note.txt", type: "text/plain", size: 10 }]);
    const afterFile = await callMethod(daemon.socketPath, "bot.list", {});
    expect(afterFile.conversations.find((item) => item.id === conversationA)?.unread).toBe(1);
    writeFileSync(join(folder, "report.html"), "<!doctype html><title>Report</title><p>hi</p>");
    const report = await run(["send", "--file", "report.html"], { env, cwd: folder, home: daemon.home });
    expect(report.exitCode).toBe(0);
    const reportPost = readPage(daemon.dataDir, conversationA).messages.find(
      (message) => message.kind === "assistant" && message.attachments.some((file) => file.name === "report.html"),
    );
    if (reportPost?.kind !== "assistant") throw new Error("missing report post");
    expect(reportPost.text).toBe("");
    const afterReport = await callMethod(daemon.socketPath, "bot.list", {});
    expect(afterReport.conversations.find((item) => item.id === conversationA)?.preview).toBe("report.html");
    expect(reportPost.attachments).toMatchObject([{ name: "report.html", type: "text/html", size: 45 }]);
    const media = reportPost.attachments[0]?.media ?? "";
    expect(readFileSync(join(daemon.dataDir, "media", media.slice(0, 2), media), "utf8")).toContain("<title>Report</title>");
    mkdirSync(join(folder, "sub"));
    const folderPost = await run(["send", "--file", "sub"], { env, cwd: folder, home: daemon.home });
    expect(folderPost.exitCode).not.toBe(0);
    const nested = join(folder, "artifacts", "x");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "plan.txt"), "nested plan");
    const fromNested = await run(["send", "--file", "plan.txt", "nested"], { env, cwd: nested, home: daemon.home });
    expect(fromNested.exitCode).toBe(0);
    const nestedPost = readPage(daemon.dataDir, conversationA).messages.find(
      (message) => message.kind === "assistant" && message.text === "nested",
    );
    if (nestedPost?.kind !== "assistant") throw new Error("missing nested post");
    expect(nestedPost.attachments).toMatchObject([{ name: "plan.txt", type: "text/plain", size: 11 }]);
    const climbed = await run(["send", "--file", "../../../../outside.txt"], { env, cwd: nested, home: daemon.home });
    expect(climbed.exitCode).not.toBe(0);
    expect(climbed.stderr).toContain(`the file is outside the bot folder: ${resolve(nested, "../../../../outside.txt")}`);
    const absent = await run(["send", "--file", "gone.txt"], { env, cwd: nested, home: daemon.home });
    expect(absent.exitCode).not.toBe(0);
    expect(absent.stderr).toContain(`the file is not in the bot folder: ${join(nested, "gone.txt")}`);

    const missing = await run(["send", "hi"], { env: { MARU_HOME: daemon.dataDir }, home: daemon.home });
    expect(missing.exitCode).toBe(1);
    const usage = await run(["send", "--progress", "--quiet", "hi"], { env, home: daemon.home });
    expect(usage.exitCode).toBe(2);
  });

  it("replaces an earlier same-turn near-duplicate bot send and keeps the new row visible", async () => {
    const daemon = await serve();
    const bot = await callMethod(daemon.socketPath, "bot.create", { id: "bot-dup", name: "Dup" });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === bot.id)?.id;
    if (conversation === undefined) throw new Error("missing conversation");
    const turnId = trackTurn();
    insertTurn(daemon.dataDir, turnId, conversation);
    const token = beginTurnToken({ turnId, botId: bot.id, conversationId: conversation });
    const env = { MARU_HOME: daemon.dataDir, [TURN_TOKEN_ENV]: token };
    const post = (targetEnv: Record<string, string>, id: string, text: string, kind: "message" | "progress" = "message") =>
      callMethod(daemon.socketPath, "conversation.post", { id, text, key: id, post: kind }, undefined, targetEnv);

    const mangled = "Your  run failed; see  for details.";
    const complete = "Your npm test run failed; see log.txt for details.";
    await post(env, "progress-1", mangled, "progress");
    await post(env, "mangled", mangled);
    const sent = await run(["send", "--stdin"], { env, home: daemon.home, stdinText: `${complete}\n` });
    expect(sent.exitCode).toBe(0);
    const completeId = sent.stdout.trim();
    const afterComplete = await callMethod(daemon.socketPath, "bot.list", {});
    expect(afterComplete.conversations.find((item) => item.id === conversation)?.unread).toBe(1);
    await post(env, "different", "Thanks, I will retry after lunch.");
    const empty = await run(["send", "--stdin"], { env, home: daemon.home, stdinText: "\n" });
    expect(empty.exitCode).toBe(2);

    const turn2 = trackTurn();
    insertTurn(daemon.dataDir, turn2, conversation);
    const token2 = beginTurnToken({ turnId: turn2, botId: bot.id, conversationId: conversation });
    const env2 = { MARU_HOME: daemon.dataDir, [TURN_TOKEN_ENV]: token2 };
    await post(env2, "mangled-2", mangled);
    await post(env2, "complete-2", complete);

    const db = openDatabase(join(daemon.dataDir, DATABASE_FILENAME));
    try {
      const replacedBy = (id: string): unknown => {
        const row = db.prepare("SELECT replaced_by FROM messages WHERE id = ?").get(id);
        return row?.["replaced_by"];
      };
      expect(replacedBy("progress-1")).toBeNull();
      expect(replacedBy("mangled")).toBe(completeId);
      expect(replacedBy(completeId)).toBeNull();
      expect(replacedBy("different")).toBeNull();
      expect(replacedBy("mangled-2")).toBe("complete-2");
      expect(replacedBy("complete-2")).toBeNull();
      const events = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'message' AND ref = 'mangled'").get();
      expect(events?.["n"]).toBe(2);
      expect(listStoredMessages(db, conversation).map((row) => row.message.id)).toEqual([
        "progress-1",
        completeId,
        "different",
        "complete-2",
      ]);
    } finally {
      db.close();
    }
    const page = readPage(daemon.dataDir, conversation);
    expect(page.messages.find((message) => message.id === "mangled")?.replaced).toBe(true);
    const completeRow = page.messages.find((message) => message.id === completeId);
    expect(completeRow?.replaced).toBe(false);
    expect(completeRow?.kind === "assistant" ? completeRow.text : "").toBe(complete);
    expect(page.messages.find((message) => message.id === "mangled-2")?.replaced).toBe(true);
    expect(page.messages.find((message) => message.id === "complete-2")?.replaced).toBe(false);
  });

  it("refuses a settings command from a non-orchestrator and lets the orchestrator change one with no approval", async () => {
    const daemon = await serve();
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-orch", name: "Orch" });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === "bot-orch")?.id;
    if (conversation === undefined) throw new Error("missing conversation");
    const turnId = trackTurn();
    const token = beginTurnToken({ turnId, botId: "bot-orch", conversationId: conversation });
    const env = { MARU_HOME: daemon.dataDir, [TURN_TOKEN_ENV]: token };

    const refused = await run(["device", "pair", "Laptop"], { env, home: daemon.home });
    expect(refused.exitCode).not.toBe(0);
    expect(pendingCount(daemon)).toBe(0);

    const owner = await run(["device", "pair", "Owner"], { env: { MARU_HOME: daemon.dataDir }, home: daemon.home });
    expect(owner.exitCode).toBe(0);
    expect(owner.stdout).toMatch(/^code: /);

    setOrchestrator(daemon);
    const paired = await run(["device", "pair", "From the bot"], { env, home: daemon.home });
    expect(paired.exitCode).toBe(0);
    expect(paired.stdout).toMatch(/^code: /);
    expect(pendingCount(daemon)).toBe(0);
    const auditDb = openDatabase(join(daemon.dataDir, DATABASE_FILENAME));
    try {
      expect(actions(auditDb)).toEqual(expect.arrayContaining(["settings.change"]));
      expect(actions(auditDb)).not.toContain("tool.ask");
    } finally {
      auditDb.close();
    }
    const devices = await callMethod(daemon.socketPath, "device.list", {});
    expect(devices.devices).toEqual([expect.objectContaining({ kind: "primary" })]);
  });
});

interface LoopFixture {
  readonly db: DatabaseSync;
  readonly host: LoopHost;
  readonly folder: string;
  readonly conversationId: string;
  readonly left: EventFrame[];
  readonly right: EventFrame[];
}

function openLoop(): LoopFixture {
  const { dataDir } = tempHome();
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, "loop.db"));
  dbs.push(db);
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] }, new Date().toISOString());
  const conversationId = listBots(db).conversations[0]?.id;
  if (conversationId === undefined) throw new Error("no conversation");
  const host = makeHost(db);
  installToolRunner({ db, dataDir });
  const left: EventFrame[] = [];
  const right: EventFrame[] = [];
  host.hub.add(subscriber(left));
  host.hub.add(subscriber(right));
  return { db, host, folder: botFolder(dataDir, "bot-1"), conversationId, left, right };
}

async function askShell(fixture: LoopFixture, command: string, decide: (id: string) => void): Promise<void> {
  const sent = sendConversation(fixture.host, { conversation: fixture.conversationId, id: randomUUID(), text: command });
  const id = await pendingId(fixture.db, sent.turn);
  const before = fixture.left.length;
  decide(id);
  await settled(fixture.db, sent.turn);
  expect(fixture.left.length).toBeGreaterThan(before);
}

function makeHost(db: DatabaseSync): LoopHost {
  return {
    db,
    hub: new Hub(db),
    secrets: memorySecrets(),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(),
    loadProvider: () => Promise.resolve({ provider: scripted(), account: accountFor() }),
    tools: [{ name: "shell", description: "Run a command", parameters: { type: "object" } }],
  };
}

function scripted(): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      const latest = request.messages.at(-1);
      if (latest?.role === "tool") {
        toolResults.push(latest.text);
        return answer("done");
      }
      return events([
        {
          type: "tool_call",
          call: { id: randomUUID(), name: "shell", arguments: JSON.stringify({ command: userText(request) }) },
        },
        { type: "done", stop: "tool_use", rawStop: "tool_use", refusal: "", output: [], error: undefined },
      ]);
    },
    classify: (error): FailureClass => ({
      failure: "network",
      action: "retry",
      retryAfterSeconds: null,
      message: error instanceof Error ? error.message : "failed",
    }),
  };
}

function userText(request: ModelRequest): string {
  for (let index = request.messages.length - 1; index >= 0; index -= 1) {
    const message = request.messages[index];
    if (message !== undefined && message.role === "user") return message.text;
  }
  return "true";
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          index += 1;
          if (value === undefined) return Promise.resolve({ done: true, value: undefined });
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}

function answer(body: string): AsyncIterable<ModelEvent> {
  return events([
    { type: "text", text: body },
    { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
  ]);
}

function accountFor(): ProviderAccount {
  return {
    id: "acct-1",
    provider: "anthropic",
    wire: "messages",
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
  };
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

function subscriber(frames: EventFrame[]): Subscriber {
  return {
    device: randomUUID(),
    sentSeq: 0,
    send: (frame) => {
      frames.push(frame);
    },
    close: () => undefined,
  };
}

function stamp(): string {
  return new Date().toISOString();
}

function states(frames: readonly EventFrame[]): string[] {
  return frames.flatMap((frame) => (frame.event === "approval" ? [frame.data.state] : []));
}

function actions(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT action FROM audit ORDER BY id")
    .all()
    .map((row) => text(row, "action"));
}

async function pendingId(db: DatabaseSync, turnId: string): Promise<string> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT id FROM approvals WHERE status = 'pending' ORDER BY expires_at DESC LIMIT 1").get();
    if (row !== undefined) return text(row, "id");
    const turn = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
    if (turn !== undefined && text(turn, "status") !== "running") break;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error("no pending approval");
}

async function settled(db: DatabaseSync, turnId: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
    if (row !== undefined && text(row, "status") !== "running") return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`turn ${turnId} did not finish`);
}

type DaemonFixture = RunningDaemon & { readonly home: string };

async function serve(): Promise<DaemonFixture> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
  running.push(daemon);
  return { ...daemon, home };
}

function trackTurn(): string {
  const turnId = randomUUID();
  turns.push(turnId);
  return turnId;
}

function insertTurn(dataDir: string, turnId: string, conversationId: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES (?, ?, 'user', 'running', ?, '[]', 0)`,
    ).run(turnId, conversationId, new Date().toISOString());
  } finally {
    db.close();
  }
}

function setOrchestrator(fixture: DaemonFixture): void {
  const db = openDatabase(join(fixture.dataDir, DATABASE_FILENAME));
  try {
    db.prepare("UPDATE bots SET orchestrator = 1 WHERE id = ?").run("bot-orch");
  } finally {
    db.close();
  }
}

function pendingCount(fixture: DaemonFixture): number {
  const db = openDatabase(join(fixture.dataDir, DATABASE_FILENAME));
  try {
    const row = db.prepare("SELECT count(*) AS n FROM approvals WHERE status = 'pending'").get();
    const n = row?.n;
    return typeof n === "number" ? n : 0;
  } finally {
    db.close();
  }
}

function readPage(dataDir: string, conversation: string): ReturnType<typeof readConversationPage> {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return readConversationPage(db, { conversation });
  } finally {
    db.close();
  }
}

