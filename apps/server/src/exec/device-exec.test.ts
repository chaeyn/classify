import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExecResult } from "@chaeyn/classify-protocol";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { DaemonError } from "../daemon/errors.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { NOT_PROGRAM, runBindingOf } from "../conversations/run-command.js";
import { deviceAsks } from "../join/ask.js";
import { newKey, pairOver, TestClient, type TestAsk, type TestAskReply } from "../protocol/test-client.test-util.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import type { Services } from "../protocol/dispatch.js";
import { systemPath } from "../test/system-path.test-util.js";
import { fakeTmux, readsOneLine, type FakeTmux } from "./fake-tmux.test-util.js";
import { localHost } from "./host.js";
import { execRequestHandlers } from "./requests.js";

const SECRET = "test-secret-value";
const quiet = () => undefined;
const running: { close(): Promise<void> }[] = [];
const clients: TestClient[] = [];
const turns: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const client of clients.splice(0)) client.close();
  for (const turn of turns.splice(0)) endTurnToken(turn);
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

interface Primary {
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly url: string;
  readonly home: string;
}

interface Joined {
  readonly daemon: JoinedDaemon;
  readonly device: string;
  readonly home: string;
}

const FAKE_TERMINAL = `#!/bin/sh
printf '%s\\n' "$@" > "$HOME/x-terminal-args.log"
if [ -f "$3" ]; then
  cat "$3" > "$HOME/x-terminal-script.tmp" && mv "$HOME/x-terminal-script.tmp" "$HOME/x-terminal-script.log"
  rm -f "$3"
fi
`;

const FAKE_FAIL = `#!/bin/sh
printf 'token=test-secret-value\\n'
i=0
while [ $i -lt 200 ]; do
  printf 'line %s\\n' "$i"
  i=$((i + 1))
done
exit 7
`;

function linkTools(bin: string): void {
  for (const name of ["uname", "mktemp", "chmod", "rm"]) {
    const from = ["/usr/bin", "/bin"].map((dir) => join(dir, name)).find((path) => existsSync(path));
    if (from !== undefined) symlinkSync(from, join(bin, name));
  }
}

function fakeTerminalEnv(
  home: string,
  options: { readonly terminal?: boolean } = {},
): { readonly bin: string; readonly env: NodeJS.ProcessEnv } {
  const bin = join(home, "bin");
  const tmp = join(home, "tmp");
  mkdirSync(bin, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  if (options.terminal === false) {
    linkTools(bin);
    writeFileSync(join(bin, "sudo"), '#!/bin/sh\n: > "$HOME/ran-sudo"\nexit 99\n', { mode: 0o755 });
  } else {
    writeFileSync(join(bin, "x-terminal-emulator"), FAKE_TERMINAL, { mode: 0o755 });
  }
  writeFileSync(join(bin, "fake-gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "fake-print"), '#!/bin/sh\nprintf "listening on port 8080\\n"\n', { mode: 0o755 });
  writeFileSync(join(bin, "fake-echo"), '#!/bin/sh\nprintf "%s\\n" "$*"\n', { mode: 0o755 });
  writeFileSync(join(bin, "fake-fail"), FAKE_FAIL, { mode: 0o755 });
  const path = options.terminal === false ? bin : [bin, systemPath()].join(delimiter);
  return { bin, env: { HOME: home, SHELL: "/bin/sh", PATH: path, TMPDIR: tmp } };
}

async function startPrimary(options: { readonly machineId?: string; readonly terminal?: boolean } = {}): Promise<Primary> {
  const { home, dataDir } = tempHome();
  const { env } = fakeTerminalEnv(home, options.terminal === undefined ? {} : { terminal: options.terminal });
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    runEnv: env,
    stderr: quiet,
    ...(options.machineId === undefined ? {} : { readMachineId: () => Promise.resolve(options.machineId ?? null) }),
    ready: (services) => {
      held.services = services;
    },
  });
  running.push(daemon);
  if (held.services === undefined) throw new Error("the primary did not start");
  return { daemon, services: held.services, url: `http://127.0.0.1:${String(daemon.port)}`, home };
}

async function startJoined(
  primary: Primary,
  tmux?: FakeTmux,
  options: { readonly machineId?: string; readonly terminal?: boolean } = {},
): Promise<Joined> {
  const { home, dataDir } = tempHome();
  const { env: runEnv } = fakeTerminalEnv(home, options.terminal === undefined ? {} : { terminal: options.terminal });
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
    ...(options.machineId === undefined ? {} : { readMachineId: () => Promise.resolve(options.machineId ?? null) }),
  });
  running.push(daemon);
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  await until(() => deviceAsks(primary.services.db).online(device));
  return { daemon, device, home };
}

async function connectApp(
  primary: Primary,
  machineId: string,
  onAsk: (ask: TestAsk) => TestAskReply | Promise<TestAskReply> = () => ({ ok: true, result: {} }),
  advertise = true,
): Promise<{ readonly device: string; readonly client: TestClient }> {
  const issued = await callMethod(primary.daemon.socketPath, "device.add", {
    name: "Classify (desktop)",
    kind: "client",
    key: randomUUID(),
  });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const key = newKey();
  const paired = await pairOver(primary.daemon.port, issued.code, key);
  const { device } = (await paired.json()) as { device: string };
  const client = await TestClient.connect(primary.daemon.port, onAsk);
  clients.push(client);
  expect((await client.hello(device, key, null)).ok).toBe(true);
  if (advertise) {
    expect((await client.call("features.report", { deviceRequests: ["terminal.new"] })).ok).toBe(true);
  }
  expect((await client.call("machine.report", { machineId })).ok).toBe(true);
  await until(() => deviceAsks(primary.services.db).appOnline(device));
  return { device, client };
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
      message: "device test-box is offline. Classify must be running on it. Ask whether to wait, then run this again with --wait <seconds>.",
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
    const machineId = "1".repeat(64);
    const primary = await startPrimary({ machineId });
    const tmux = fakeTmux(readsOneLine);
    const joined = await startJoined(primary, tmux, { machineId });
    await connectApp(primary, machineId);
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
    const machineId = "2".repeat(64);
    const primary = await startPrimary({ machineId });
    const tmux = fakeTmux(() => () => undefined);
    const joined = await startJoined(primary, tmux, { machineId });
    await connectApp(primary, machineId);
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
    const machineId = "3".repeat(64);
    const primary = await startPrimary({ machineId });
    const tmux = fakeTmux(() => () => undefined);
    const joined = await startJoined(primary, tmux, { machineId });
    await connectApp(primary, machineId);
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
    const machineId = "4".repeat(64);
    const primary = await startPrimary({ machineId });
    const joined = await startJoined(primary, fakeTmux(() => () => undefined), { machineId });
    await connectApp(primary, machineId);
    const env = await botEnv(primary);
    const refused = await refusal(exec(primary, env, { device: joined.device, command: ["fake-gh", "auth", "login"], interactive: true, timeout: 1 }));
    expect(refused.code).toBe("unavailable");
    expect(refused.message).toContain("timed out after 1 s");
    expect(refused.message).toContain("Ask them in chat instead of opening the terminal again");
  });

  it("fails closed before touching tmux when the selected device has no connected app", async () => {
    const primary = await startPrimary();
    const tmux = fakeTmux(readsOneLine);
    const joined = await startJoined(primary, tmux);
    const env = await botEnv(primary);
    const refused = await refusal(exec(primary, env, { device: joined.device, command: ["fake-gh", "auth", "login"], interactive: true }));
    expect(refused).toEqual({
      code: "unavailable",
      message: "No Classify app is connected on test-box. Open Classify on that computer, connect it to this server, and try again.",
    });
    expect(tmux.calls).toEqual([]);
    expect(auditTargets(primary)).toContain(`${joined.device} fake-gh auth login error unavailable`);
    const cards = primary.services.db.prepare("SELECT count(*) AS n FROM messages WHERE json_extract(data, '$.run.exec') IS NOT NULL").get();
    expect(cards?.["n"]).toBe(0);
  });

  it("fails closed when the selected device app did not advertise terminal.new", async () => {
    const machineId = "5".repeat(64);
    const primary = await startPrimary({ machineId });
    const tmux = fakeTmux(readsOneLine);
    const joined = await startJoined(primary, tmux, { machineId });
    await connectApp(primary, machineId, () => ({ ok: true, result: {} }), false);
    const env = await botEnv(primary);
    const refused = await refusal(exec(primary, env, { device: joined.device, command: ["fake-gh", "auth", "login"], interactive: true }));
    expect(refused).toEqual({
      code: "unavailable",
      message: "This needs a newer Classify on Classify (desktop). Update Classify there.",
    });
    expect(tmux.calls).toEqual([]);
    expect(auditTargets(primary)).toContain(`${joined.device} fake-gh auth login error unavailable`);
  });

  it("fails closed on an ssh device with no connected Classify app before running ssh", async () => {
    const primary = await startPrimary();
    const env = await botEnv(primary);
    primary.services.db
      .prepare("INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES (?, ?, 'ssh', ?, ?)")
      .run("dev-ssh", "Box", "test-box", new Date().toISOString());
    const refused = await refusal(exec(primary, env, { device: "dev-ssh", command: ["echo", "ok"], interactive: true }));
    expect(refused.code).toBe("unavailable");
    expect(refused.message).toContain("No Classify app is connected on Box");
    expect(refused.message).toContain("ssh device has no connected app");
    expect(auditTargets(primary)).toContain("dev-ssh echo ok error unavailable");
  });

  it("fails with an unknown outcome and does not retry when the selected app disconnects while waiting", async () => {
    const machineId = "6".repeat(64);
    const primary = await startPrimary({ machineId });
    const tmux = fakeTmux(() => () => undefined);
    const joined = await startJoined(primary, tmux, { machineId });
    const app = await connectApp(primary, machineId);
    const env = await botEnv(primary);
    const result = exec(primary, env, { device: joined.device, command: ["fake-gh", "auth", "login"], interactive: true });
    await cardExec(primary);
    app.client.cut();
    const refused = await refusal(result);
    expect(refused.code).toBe("unavailable");
    expect(refused.message).toContain("disconnected before the command ended");
    expect(refused.message).toContain("Execution is unknown");
    expect(refused.message).toContain("Check the Classify terminal on test-box before trying again");
    expect(refused.message).toContain("It will not be retried automatically");
    await until(() => tmux.panes.get("maru-exec:@1")?.killed === true);
    expect(tmux.calls.filter((call) => call[0] === "respawn-pane")).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(tmux.calls.filter((call) => call[0] === "respawn-pane")).toHaveLength(1);
    expect(auditTargets(primary)).toContain(`${joined.device} fake-gh auth login error unavailable`);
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
  it("opens the Classify terminal tab once when a supported app is connected on that machine, and never the system terminal", async () => {
    const machineId = "a".repeat(64);
    const primary = await startPrimary({ machineId });
    const joined = await startJoined(primary, undefined, { machineId });
    const asks: TestAsk[] = [];
    const app = await connectApp(primary, machineId, (ask) => {
      asks.push(ask);
      return { ok: true, result: {} };
    });
    const env = await botEnv(primary);
    const command = "gh auth login --web";
    await callMethod(
      primary.daemon.socketPath,
      "conversation.post",
      { id: randomUUID(), text: "", key: randomUUID(), post: "run", run: { command, reason: "Sign in", device: joined.device } },
      undefined,
      env,
    );
    const row = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.device') IS NOT NULL").get();
    const posted = runOfData(row?.["data"]) as { approval: string; binding: string };
    expect(posted).toMatchObject({ command, device: joined.device, binding: runBindingOf(command, joined.device) });

    await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    await until(() => {
      const card = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(posted.approval);
      return runOfData(card?.["data"]).outcome !== undefined;
    });
    expect(asks).toEqual([
      { ask: expect.any(Number) as number, name: "terminal.new", params: { folder: "~", command: ["gh", "auth", "login", "--web"] } },
    ]);
    const locked = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(posted.approval);
    const card = runOfData(locked?.["data"]);
    expect(card.exec).toBeUndefined();
    expect(card.outcome).toMatchObject({ by: "ran", output: "Opened in Classify Terminal on test-box." });
    expect(existsSync(join(joined.home, "x-terminal-args.log"))).toBe(false);
    expect(existsSync(join(primary.home, "x-terminal-args.log"))).toBe(false);
    expect(auditTargets(primary)).toContain(`${joined.device} ${command} opened app`);
    expect(app.device).toBeTruthy();
  });

  it("does not redispatch or write a second outcome on duplicate approval resolve", async () => {
    const machineId = "b".repeat(64);
    const primary = await startPrimary({ machineId });
    const asks: TestAsk[] = [];
    await connectApp(primary, machineId, (ask) => {
      asks.push(ask);
      return { ok: true, result: {} };
    });
    const env = await botEnv(primary);
    const device = await primaryId(primary);
    const posted = await postDeviceCard(primary, env, device, "gh auth login");
    const first = callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    const second = callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    await Promise.all([first, second]);
    const card = await waitForOutcome(primary, posted.approval);
    expect(card.outcome).toMatchObject({ by: "ran", exitCode: 0, output: "Opened in Classify Terminal on primary." });
    expect(asks).toHaveLength(1);
    const after = await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    expect(after.state).toBe("allowed");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(asks).toHaveLength(1);
    const results = primary.services.db.prepare("SELECT count(*) AS n FROM messages WHERE json_extract(data, '$.runResult') = ?").get(posted.approval);
    expect(results?.["n"]).toBe(1);
    const cards = primary.services.db.prepare("SELECT count(*) AS n FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(posted.approval);
    expect(cards?.["n"]).toBe(1);
  });

  it("fails closed with connection guidance when no app is connected on the selected joined device and never runs the command directly", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary);
    const env = await botEnv(primary);
    const posted = await postDeviceCard(primary, env, joined.device, "fake-echo ok-from-joined");
    await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    const card = await waitForOutcome(primary, posted.approval);
    expect(card.exec).toBeUndefined();
    const outcome = card.outcome as { by: string; exitCode: number; output: string };
    expect(outcome.by).toBe("failed");
    expect(outcome.exitCode).toBe(1);
    expect(outcome.output).toContain("No Classify app is connected on test-box");
    expect(outcome.output).toContain("Open Classify on that computer, connect it to this server, and try again.");
    expect(outcome.output).toContain("Nothing ran.");
    expect(outcome.output).not.toContain("ok-from-joined");
    expect(existsSync(join(joined.home, "x-terminal-args.log"))).toBe(false);
    expect(existsSync(join(joined.home, "x-terminal-script.log"))).toBe(false);
    expect(auditTargets(primary)).toContain(`${joined.device} fake-echo ok-from-joined error unavailable`);
  });

  it("fails closed on a headless primary with no app and never runs the command directly", async () => {
    const primary = await startPrimary({ terminal: false });
    const env = await botEnv(primary);
    const device = await primaryId(primary);
    const posted = await postDeviceCard(primary, env, device, "fake-print --port 8080");
    await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    const card = await waitForOutcome(primary, posted.approval);
    expect(card.exec).toBeUndefined();
    const outcome = card.outcome as { by: string; exitCode: number; output: string };
    expect(outcome.by).toBe("failed");
    expect(outcome.exitCode).toBe(1);
    expect(outcome.output).toContain("No Classify app is connected on primary");
    expect(outcome.output).toContain("Nothing ran.");
    expect(outcome.output).not.toContain("listening on port 8080");
    expect(existsSync(join(primary.home, "x-terminal-args.log"))).toBe(false);
    expect(auditTargets(primary)).toContain(`${device} fake-print --port 8080 error unavailable`);
  });

  it("locks a failed card with update guidance when the connected app did not advertise terminal.new", async () => {
    const machineId = "c".repeat(64);
    const primary = await startPrimary({ machineId });
    const joined = await startJoined(primary, undefined, { machineId });
    const asks: TestAsk[] = [];
    await connectApp(
      primary,
      machineId,
      (ask) => {
        asks.push(ask);
        return { ok: true, result: {} };
      },
      false,
    );
    const env = await botEnv(primary);
    const posted = await postDeviceCard(primary, env, joined.device, "fake-fail");
    await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    const card = await waitForOutcome(primary, posted.approval);
    expect(card.exec).toBeUndefined();
    const outcome = card.outcome as { by: string; exitCode: number; output: string };
    expect(outcome.by).toBe("failed");
    expect(outcome.exitCode).toBe(1);
    expect(outcome.output).toContain("This needs a newer Classify on Classify (desktop). Update Classify there.");
    expect(outcome.output).toContain("Nothing ran.");
    expect(outcome.output).not.toContain("test-secret-value");
    expect(asks).toEqual([]);
    expect(storedText(primary)).not.toContain("test-secret-value");
    expect(auditTargets(primary)).toContain(`${joined.device} fake-fail error unavailable`);
  });

  it("reports an unknown outcome, never claims nothing ran, and does not retry or run directly after a disconnect", async () => {
    const machineId = "d".repeat(64);
    const primary = await startPrimary({ machineId });
    const joined = await startJoined(primary, undefined, { machineId });
    const asks: TestAsk[] = [];
    const app = await connectApp(primary, machineId, (ask) => {
      asks.push(ask);
      return new Promise<TestAskReply>(() => undefined);
    });
    const env = await botEnv(primary);
    const posted = await postDeviceCard(primary, env, joined.device, "fake-echo ok-from-joined");
    await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    await until(() => asks.length === 1);
    app.client.cut();
    const card = await waitForOutcome(primary, posted.approval);
    expect(card.exec).toBeUndefined();
    const outcome = card.outcome as { by: string; exitCode: number; output: string };
    expect(outcome.by).toBe("failed");
    expect(outcome.exitCode).toBe(1);
    expect(outcome.output).toContain("disconnected before answering");
    expect(outcome.output).toContain("Execution is unknown");
    expect(outcome.output).toContain("Check the Classify terminal on test-box before trying again");
    expect(outcome.output).toContain("It will not be retried automatically");
    expect(outcome.output).not.toContain("Nothing ran");
    expect(outcome.output).not.toContain("ok-from-joined");
    expect(asks).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(asks).toHaveLength(1);
    expect(existsSync(join(joined.home, "x-terminal-args.log"))).toBe(false);
    expect(auditTargets(primary)).toContain(`${joined.device} fake-echo ok-from-joined error unavailable`);
  });

  it("reports an unknown outcome and does not retry when the app ask times out", async () => {
    const machineId = "f".repeat(64);
    const primary = await startPrimary({ machineId });
    const joined = await startJoined(primary, undefined, { machineId });
    const asks: TestAsk[] = [];
    let markAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => {
      markAsked = resolve;
    });
    await connectApp(primary, machineId, (ask) => {
      asks.push(ask);
      markAsked();
      return new Promise<TestAskReply>(() => undefined);
    });
    const env = await botEnv(primary);
    const posted = await postDeviceCard(primary, env, joined.device, "fake-echo ok-from-joined");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await callMethod(primary.daemon.socketPath, "approval.resolve", { id: posted.approval, decision: "allow-once", key: randomUUID() });
    await asked;
    await vi.advanceTimersByTimeAsync(30_000);
    vi.useRealTimers();
    const card = await waitForOutcome(primary, posted.approval);
    expect(card.exec).toBeUndefined();
    const outcome = card.outcome as { by: string; exitCode: number; output: string };
    expect(outcome.by).toBe("failed");
    expect(outcome.exitCode).toBe(1);
    expect(outcome.output).toContain("did not answer in time");
    expect(outcome.output).toContain("Execution is unknown");
    expect(outcome.output).toContain("Check the Classify terminal on test-box before trying again");
    expect(outcome.output).toContain("It will not be retried automatically");
    expect(outcome.output).not.toContain("Nothing ran");
    expect(outcome.output).not.toContain("ok-from-joined");
    expect(asks).toHaveLength(1);
    expect(existsSync(join(joined.home, "x-terminal-args.log"))).toBe(false);
    expect(auditTargets(primary)).toContain(`${joined.device} fake-echo ok-from-joined error unavailable`);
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
  it("posts any program for the main device, and Run opens one tab in the supported app there", async () => {
    const machineId = "e".repeat(64);
    const primary = await startPrimary({ machineId });
    const asks: TestAsk[] = [];
    await connectApp(primary, machineId, (ask) => {
      asks.push(ask);
      return { ok: true, result: {} };
    });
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
    expect(asks).toEqual([
      { ask: expect.any(Number) as number, name: "terminal.new", params: { folder: "~", command: ["echo", "ok-from-card"] } },
    ]);
    const locked = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(posted.approval);
    const outcome = runOfData(locked?.["data"]).outcome as { by: string; output?: string };
    expect(outcome).toEqual({
      by: "ran",
      exitCode: 0,
      output: "Opened in Classify Terminal on primary.",
      result: expect.any(String) as string,
    });
    expect(existsSync(join(primary.home, "x-terminal-args.log"))).toBe(false);
    expect(auditTargets(primary).some((target) => target.startsWith(`${main.id} echo ok-from-card opened app`))).toBe(true);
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

async function primaryId(primary: Primary): Promise<string> {
  const { devices } = await callMethod(primary.daemon.socketPath, "device.list", {});
  const self = devices.find((device) => device.kind === "primary");
  if (self === undefined) throw new Error("no primary device");
  return self.id;
}

async function postDeviceCard(
  primary: Primary,
  env: NodeJS.ProcessEnv,
  device: string,
  command: string,
): Promise<{ approval: string; binding: string }> {
  await callMethod(
    primary.daemon.socketPath,
    "conversation.post",
    { id: randomUUID(), text: "", key: randomUUID(), post: "run", run: { command, reason: "Run it", device } },
    undefined,
    env,
  );
  const row = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.command') = ?").get(command);
  if (row === undefined) throw new Error("no posted card");
  return runOfData(row["data"]) as { approval: string; binding: string };
}

async function waitForOutcome(primary: Primary, approval: string): Promise<Record<string, unknown>> {
  await until(() => {
    const card = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(approval);
    return card !== undefined && runOfData(card["data"]).outcome !== undefined;
  });
  const locked = primary.services.db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.run.approval') = ?").get(approval);
  if (locked === undefined) throw new Error("no card");
  return runOfData(locked["data"]);
}

async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
