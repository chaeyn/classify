import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExecResult } from "@chaeyn/maru-protocol";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { DaemonError } from "../daemon/errors.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { NOT_PROGRAM, runBindingOf } from "../conversations/run-command.js";
import { deviceAsks } from "../join/ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import type { Services } from "../protocol/dispatch.js";
import { systemPath } from "../test/system-path.test-util.js";
import { fakeTmux, readsOneLine, type FakeTmux } from "./fake-tmux.test-util.js";
import { localHost } from "./host.js";
import { execRequestHandlers } from "./requests.js";

const SECRET = "test-secret-value";
const quiet = () => undefined;
const running: { close(): Promise<void> }[] = [];
const turns: string[] = [];

afterEach(async () => {
  for (const turn of turns.splice(0)) endTurnToken(turn);
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

interface Primary {
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly url: string;
}

interface Joined {
  readonly daemon: JoinedDaemon;
  readonly device: string;
}

async function startPrimary(): Promise<Primary> {
  const { home, dataDir } = tempHome();
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    runEnv: { HOME: home, SHELL: "/bin/sh", PATH: systemPath() },
    stderr: quiet,
    ready: (services) => {
      held.services = services;
    },
  });
  running.push(daemon);
  if (held.services === undefined) throw new Error("the primary did not start");
  return { daemon, services: held.services, url: `http://127.0.0.1:${String(daemon.port)}` };
}

async function startJoined(primary: Primary, tmux?: FakeTmux): Promise<Joined> {
  const { home, dataDir } = tempHome();
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "fake-gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const runEnv = { HOME: home, SHELL: "/bin/sh", PATH: [bin, systemPath()].join(delimiter) };
  const issued = await callMethod(primary.daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const deviceRequests =
    tmux === undefined ? {} : execRequestHandlers({ runEnv, host: async () => ({ ...(await localHost(runEnv)), tmux: tmux.tmux }) });
  const daemon = await startJoinedDaemon({
    dataDir,
    home,
    port: 0,
    join: primary.url,
    code: issued.code,
    retryMs: 20,
    stderr: quiet,
    runEnv,
    deviceRequests,
  });
  running.push(daemon);
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  await until(() => deviceAsks(primary.services.db).online(device));
  return { daemon, device };
}

async function botEnv(primary: Primary): Promise<NodeJS.ProcessEnv> {
  await callMethod(primary.daemon.socketPath, "bot.create", { id: "bot-ops", name: "Ops", permission: "full", confirm: "full-access" });
  const listed = await callMethod(primary.daemon.socketPath, "bot.list", {});
  const conversationId = listed.conversations.find((item) => item.bot === "bot-ops")?.id;
  if (conversationId === undefined) throw new Error("no conversation");
  const turnId = randomUUID();
  turns.push(turnId);
  primary.services.db
    .prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES (?, ?, 'user', 'done', ?)")
    .run(turnId, conversationId, new Date().toISOString());
  return { [TURN_TOKEN_ENV]: beginTurnToken({ turnId, botId: "bot-ops", conversationId }) };
}

function exec(primary: Primary, env: NodeJS.ProcessEnv, params: { device: string; command: string[]; timeout?: number; interactive?: boolean }): Promise<ExecResult> {
  return callMethod(primary.daemon.socketPath, "device.exec", params, 30_000, env);
}

async function refusal(promise: Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> {
  const error: unknown = await promise.then(
    () => new Error("it succeeded"),
    (reason: unknown) => reason,
  );
  if (!(error instanceof DaemonError)) throw error;
  return { code: error.code, message: error.message };
}

function auditTargets(primary: Primary): string[] {
  return primary.services.db
    .prepare("SELECT target FROM audit WHERE action = 'device.exec' ORDER BY rowid")
    .all()
    .map((row) => String(row["target"]));
}

function storedText(primary: Primary): string {
  const tables = ["messages", "events", "audit", "approvals", "turns"];
  return tables
    .map((table) => JSON.stringify(primary.services.db.prepare(`SELECT * FROM ${table}`).all()))
    .join("\n");
}

describe("a bot runs a command on a joined device", () => {
  it("gets the output of echo ok, with no approval, and leaves an audit row", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary);
    const env = await botEnv(primary);
    expect(await exec(primary, env, { device: joined.device, command: ["echo", "ok"] })).toEqual({ exitCode: 0, stdout: "ok\n", stderr: "" });
    expect(primary.services.db.prepare("SELECT count(*) AS n FROM approvals").get()?.["n"]).toBe(0);
    expect(auditTargets(primary)).toEqual([`${joined.device} echo ok exit 0`]);
  });

  it("gives clear errors for a missing command, a timeout, and an offline device", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary);
    const env = await botEnv(primary);
    expect(await refusal(exec(primary, env, { device: joined.device, command: ["no-such-program-for-maru"] }))).toEqual({
      code: "not_found",
      message: "command not found on the device: no-such-program-for-maru",
    });
    expect(await refusal(exec(primary, env, { device: joined.device, command: ["sleep", "5"], timeout: 1 }))).toEqual({
      code: "unavailable",
      message: "the command timed out after 1 s and was stopped",
    });
    running.splice(running.indexOf(joined.daemon), 1);
    await joined.daemon.close();
    await until(() => !deviceAsks(primary.services.db).online(joined.device));
    expect(await refusal(exec(primary, env, { device: joined.device, command: ["echo", "ok"] }))).toEqual({
      code: "unavailable",
      message: "device test-box is offline. Maru must be running on it. Ask whether to wait, then run this again with --wait <seconds>.",
    });
    expect(await refusal(exec(primary, env, { device: "no-such-device", command: ["echo", "ok"] }))).toEqual({
      code: "not_found",
      message: "no device no-such-device",
    });
  });

  it("runs on the primary itself", async () => {
    const primary = await startPrimary();
    const env = await botEnv(primary);
    const { devices } = await callMethod(primary.daemon.socketPath, "device.list", {});
    const self = devices.find((device) => device.kind === "primary");
    if (self === undefined) throw new Error("no primary device");
    expect(await exec(primary, env, { device: self.id, command: ["echo", "ok"] })).toEqual({ exitCode: 0, stdout: "ok\n", stderr: "" });
  });
});

describe("a bot runs an interactive command the person answers in a terminal", () => {
  it("passes the typed line to the command, and keeps it out of the bot's result, the event log, and the transcript", async () => {
    const primary = await startPrimary();
    const tmux = fakeTmux(readsOneLine);
    const joined = await startJoined(primary, tmux);
    const env = await botEnv(primary);
    const result = exec(primary, env, { device: joined.device, command: ["fake-gh", "secret", "set", "TEST_KEY"], interactive: true });

    const execId = await cardExec(primary);
    expect(await refusal(callMethod(primary.daemon.socketPath, "terminal.open", { target: { kind: "exec", id: execId }, mode: "watch" }, undefined, env))).toMatchObject({
      code: "forbidden",
    });
    const opened = await callMethod(primary.daemon.socketPath, "terminal.open", { target: { kind: "exec", id: execId }, mode: "control" });
    const grant = primary.services.tickets.redeem(opened.ticket);
    expect(grant).toMatchObject({ device: joined.device, tmuxTarget: "maru-exec:@1", joined: true, mode: "control" });

    for (const chunk of [...SECRET.split(""), "\r"]) {
      grant?.typed?.(chunk);
      tmux.panes.get("maru-exec:@1")?.input(chunk);
    }
    expect(tmux.panes.get("maru-exec:@1")?.screen).toContain(`read ${String(SECRET.length)} characters: ${SECRET}`);

    const answered = await result;
    expect(answered.exitCode).toBe(0);
    expect(answered.stdout).toContain("read 17 characters: [typed]");
    expect(answered.stdout).toContain("Done.");
    expect(JSON.stringify(answered)).not.toContain(SECRET);
    expect(storedText(primary)).not.toContain(SECRET);
    expect(tmux.panes.get("maru-exec:@1")?.killed).toBe(true);

    const card = primary.services.db.prepare("SELECT data FROM messages WHERE id = ?").get(execId);
    expect(runOfData(card?.["data"])).toMatchObject({ device: joined.device, exec: execId, outcome: { by: "ran", exitCode: 0 } });
    expect(await refusal(callMethod(primary.daemon.socketPath, "terminal.open", { target: { kind: "exec", id: execId }, mode: "control" }))).toMatchObject({
      code: "not_found",
    });
  });

  it("cancels the wait when the person replies in chat, hands the bot the reply, and does not queue it", async () => {
    const primary = await startPrimary();
    const tmux = fakeTmux(() => () => undefined);
    const joined = await startJoined(primary, tmux);
    const env = await botEnv(primary);
    const conversation = botConversation(primary);
    runTurn(primary, conversation);
    const result = exec(primary, env, { device: joined.device, command: ["fake-gh", "auth", "login"], interactive: true });
    const execId = await cardExec(primary);

    const sent = await callMethod(primary.daemon.socketPath, "conversation.send", {
      conversation,
      id: randomUUID(),
      text: "I do not have an account",
    });

    const answered = await result;
    expect(answered.exitCode).toBe(1);
    expect(answered.stderr).toBe("cancelled: the person replied in chat: I do not have an account");
    await until(() => tmux.panes.get("maru-exec:@1")?.killed === true);
    expect(turnRow(primary, sent.turn)).toEqual({ status: "done", queued: 0 });
    const card = primary.services.db.prepare("SELECT data FROM messages WHERE id = ?").get(execId);
    expect(runOfData(card?.["data"])).toMatchObject({ outcome: { by: "failed", exitCode: 1 } });
  });

  it("skips the wait when the person presses Skip, and a bot cannot skip", async () => {
    const primary = await startPrimary();
    const tmux = fakeTmux(() => () => undefined);
    const joined = await startJoined(primary, tmux);
    const env = await botEnv(primary);
    const result = exec(primary, env, { device: joined.device, command: ["fake-gh", "auth", "login"], interactive: true });
    const execId = await cardExec(primary);

    expect(await refusal(callMethod(primary.daemon.socketPath, "device.exec.skip", { exec: execId, key: randomUUID() }, undefined, env))).toMatchObject({
      code: "forbidden",
    });
    await callMethod(primary.daemon.socketPath, "device.exec.skip", { exec: execId, key: randomUUID() });

    const answered = await result;
    expect(answered.exitCode).toBe(1);
    expect(answered.stderr).toContain("cancelled: the person skipped this terminal step");
    await until(() => tmux.panes.get("maru-exec:@1")?.killed === true);
    expect(await refusal(callMethod(primary.daemon.socketPath, "device.exec.skip", { exec: execId, key: randomUUID() }))).toMatchObject({
      code: "not_found",
    });
  });

  it("tells the bot to ask in chat when nobody answers before the timeout", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary, fakeTmux(() => () => undefined));
    const env = await botEnv(primary);
    const refused = await refusal(exec(primary, env, { device: joined.device, command: ["fake-gh", "auth", "login"], interactive: true, timeout: 1 }));
    expect(refused.code).toBe("unavailable");
    expect(refused.message).toContain("timed out after 1 s");
    expect(refused.message).toContain("Ask them in chat instead of opening the terminal again");
  });

  it("still queues a chat message while a turn runs without waiting on a terminal", async () => {
    const primary = await startPrimary();
    await botEnv(primary);
    const conversation = botConversation(primary);
    runTurn(primary, conversation);
    const sent = await callMethod(primary.daemon.socketPath, "conversation.send", {
      conversation,
      id: randomUUID(),
      text: "are you there",
    });
    expect(turnRow(primary, sent.turn)).toEqual({ status: "running", queued: 1 });
  });

  it("refuses --interactive outside a bot turn", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary, fakeTmux(readsOneLine));
    expect(await refusal(exec(primary, {}, { device: joined.device, command: ["fake-gh"], interactive: true }))).toMatchObject({
      code: "invalid_params",
    });
  });
});

describe("a run card with a device", () => {
  it("posts any command for that device, and Run opens it in a terminal whose typed line stays out of the transcript", async () => {
    const primary = await startPrimary();
    const tmux = fakeTmux(readsOneLine);
    const joined = await startJoined(primary, tmux);
    const env = await botEnv(primary);
    const command = "fake-gh secret set TEST_KEY --env release";
    await callMethod(
      primary.daemon.socketPath,
      "conversation.post",
      { id: randomUUID(), text: "", key: randomUUID(), post: "run", run: { command, reason: "Store the release key", device: joined.device } },
      undefined,
      env,
    );
    const row = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.device') IS NOT NULL").get();
    const posted = runOfData(row?.["data"]) as { approval: string; binding: string };
    expect(posted).toMatchObject({ command, device: joined.device, binding: runBindingOf(command, joined.device) });

    await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    expect(await cardExec(primary)).toBe(posted.approval);
    const opened = await callMethod(primary.daemon.socketPath, "terminal.open", { target: { kind: "exec", id: posted.approval }, mode: "control" });
    const grant = primary.services.tickets.redeem(opened.ticket);
    expect(tmux.panes.get("maru-exec:@1")?.args.join(" ")).toContain("exec fake-gh secret set TEST_KEY --env release");
    for (const chunk of [SECRET, "\r"]) {
      grant?.typed?.(chunk);
      tmux.panes.get("maru-exec:@1")?.input(chunk);
    }
    await until(() => {
      const card = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(posted.approval);
      return runOfData(card?.["data"]).outcome !== undefined;
    });
    const reply = primary.services.db.prepare("SELECT text FROM messages WHERE kind = 'user' ORDER BY rowid DESC LIMIT 1").get();
    expect(String(reply?.["text"])).toContain("read 17 characters: [typed]");
    const locked = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(posted.approval);
    const outcome = runOfData(locked?.["data"]).outcome as { by: string; output?: string };
    expect(outcome.by).toBe("ran");
    expect(outcome.output).toContain("read 17 characters: [typed]");
    expect(storedText(primary)).not.toContain(SECRET);
  });

  it("refuses a device card for a device that cannot run commands", async () => {
    const primary = await startPrimary();
    const env = await botEnv(primary);
    const post = callMethod(
      primary.daemon.socketPath,
      "conversation.post",
      { id: randomUUID(), text: "", key: randomUUID(), post: "run", run: { command: "gh auth login", reason: "Sign in", device: "no-such-device" } },
      undefined,
      env,
    );
    expect(await refusal(post)).toEqual({ code: "invalid_params", message: "no device no-such-device" });
  });
});

describe("a run card without a device", () => {
  it("posts any program for the main device, and Run runs it there in a terminal", async () => {
    const primary = await startPrimary();
    const env = await botEnv(primary);
    const { devices } = await callMethod(primary.daemon.socketPath, "device.list", {});
    const main = devices.find((device) => device.kind === "primary");
    if (main === undefined) throw new Error("no primary device");
    const command = "echo ok-from-card";
    await callMethod(
      primary.daemon.socketPath,
      "conversation.post",
      { id: randomUUID(), text: "", key: randomUUID(), post: "run", run: { command, reason: "Say ok" } },
      undefined,
      env,
    );
    const row = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.command') = ?").get(command);
    const posted = runOfData(row?.["data"]) as { approval: string };
    expect(posted).toMatchObject({ command, device: main.id, binding: runBindingOf(command, main.id) });

    await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    await until(() => {
      const card = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(posted.approval);
      return runOfData(card?.["data"]).outcome !== undefined;
    }, 20_000);
    const locked = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(posted.approval);
    const outcome = runOfData(locked?.["data"]).outcome as { by: string; output?: string };
    expect(outcome).toMatchObject({ by: "ran" });
    expect(outcome.output).toContain("ok-from-card");
    expect(auditTargets(primary).some((target) => target.startsWith(`${main.id} echo ok-from-card exit 0`))).toBe(true);
  });

  it("refuses shell operators on a card for the main device", async () => {
    const primary = await startPrimary();
    const env = await botEnv(primary);
    const post = callMethod(
      primary.daemon.socketPath,
      "conversation.post",
      { id: randomUUID(), text: "", key: randomUUID(), post: "run", run: { command: "crontab -l | grep backup", reason: "Find it" } },
      undefined,
      env,
    );
    expect(await refusal(post)).toEqual({ code: "invalid_params", message: NOT_PROGRAM });
  });
});

function botConversation(primary: Primary): string {
  const row = primary.services.db.prepare("SELECT id FROM conversations WHERE bot_id = 'bot-ops' AND kind = 'main'").get();
  if (row === undefined) throw new Error("no conversation");
  return String(row["id"]);
}

function runTurn(primary: Primary, conversation: string): void {
  primary.services.db.prepare("UPDATE turns SET status = 'running' WHERE conversation_id = ?").run(conversation);
}

function turnRow(primary: Primary, turn: string): { status: string; queued: number } {
  const row = primary.services.db.prepare("SELECT status, queued FROM turns WHERE id = ?").get(turn);
  if (row === undefined) throw new Error("no turn");
  return { status: String(row["status"]), queued: Number(row["queued"]) };
}

function runOfData(data: unknown): Record<string, unknown> {
  const parsed: unknown = JSON.parse(String(data));
  if (typeof parsed !== "object" || parsed === null || !("run" in parsed)) throw new Error("no run card");
  return parsed.run as Record<string, unknown>;
}

async function cardExec(primary: Primary): Promise<string> {
  const read = (): string | null => {
    const row = primary.services.db
      .prepare("SELECT json_extract(data, '$.run.exec') AS exec FROM messages WHERE json_extract(data, '$.run.exec') IS NOT NULL")
      .get();
    return row === undefined ? null : String(row["exec"]);
  };
  await until(() => read() !== null);
  const found = read();
  if (found === null) throw new Error("no card");
  return found;
}

async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
