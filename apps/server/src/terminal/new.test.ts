import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { parseTerminalArgs } from "../cli/terminal.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { deviceAsks } from "../join/ask.js";
import type { Services } from "../protocol/dispatch.js";
import { newKey, pairOver, TestClient, type TestAsk } from "../protocol/test-client.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";

const quiet = () => undefined;
const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const turns: string[] = [];

const FAKE_TERMINAL = `#!/bin/sh
printf '%s\\n' "$@" > "$HOME/x-terminal-args.log"
if [ -f "$3" ]; then
  cat "$3" > "$HOME/x-terminal-script.tmp" && mv "$HOME/x-terminal-script.tmp" "$HOME/x-terminal-script.log"
  rm -f "$3"
fi
`;

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const turn of turns.splice(0)) endTurnToken(turn);
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

interface World {
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly home: string;
  readonly dataDir: string;
}

async function startWorld(machineId?: string): Promise<World> {
  const { home, dataDir } = tempHome();
  const bin = join(home, "bin");
  const tmp = join(home, "tmp");
  mkdirSync(bin, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(bin, "x-terminal-emulator"), FAKE_TERMINAL, { mode: 0o755 });
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    runEnv: { HOME: home, SHELL: "/bin/sh", PATH: [bin, systemPath()].join(":"), TMPDIR: tmp },
    stderr: quiet,
    ...(machineId === undefined ? {} : { readMachineId: () => Promise.resolve(machineId) }),
    ready: (services) => {
      held.services = services;
    },
  });
  running.push(daemon);
  if (held.services === undefined) throw new Error("the primary did not start");
  return { daemon, services: held.services, home, dataDir };
}

async function primaryId(world: World): Promise<string> {
  const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary");
  if (primary === undefined) throw new Error("no primary device");
  return primary.id;
}

async function botEnv(world: World, permission: "full" | "guarded" = "full"): Promise<NodeJS.ProcessEnv> {
  await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-ops", name: "Ops", permission: "full", confirm: "full-access" });
  if (permission !== "full") {
    world.services.db.prepare("UPDATE bots SET permission_mode = ? WHERE id = 'bot-ops'").run(permission);
  }
  const listed = await callMethod(world.daemon.socketPath, "bot.list", {});
  const conversationId = listed.conversations.find((item) => item.bot === "bot-ops")?.id;
  if (conversationId === undefined) throw new Error("no conversation");
  const turnId = randomUUID();
  turns.push(turnId);
  world.services.db
    .prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES (?, ?, 'user', 'done', ?)")
    .run(turnId, conversationId, new Date().toISOString());
  return { [TURN_TOKEN_ENV]: beginTurnToken({ turnId, botId: "bot-ops", conversationId }) };
}

async function connectApp(
  world: World,
  machineId: string,
  asks: readonly TestAsk[],
  options: { readonly advertise?: boolean } = {},
): Promise<string> {
  const issued = await callMethod(world.daemon.socketPath, "device.add", {
    name: "Maru (desktop)",
    kind: "client",
    key: randomUUID(),
  });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const key = newKey();
  const paired = await pairOver(world.daemon.port, issued.code, key);
  const { device } = (await paired.json()) as { device: string };
  const client = await TestClient.connect(world.daemon.port, (ask) => {
    (asks as TestAsk[]).push(ask);
    return { ok: true, result: {} };
  });
  clients.push(client);
  expect((await client.hello(device, key, null)).ok).toBe(true);
  if (options.advertise !== false) {
    expect((await client.call("features.report", { deviceRequests: ["terminal.new"] })).ok).toBe(true);
  }
  expect((await client.call("machine.report", { machineId })).ok).toBe(true);
  await until(() => deviceAsks(world.services.db).appOnline(device));
  return device;
}

async function approvalId(world: World, tool: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const listed = await callMethod(world.daemon.socketPath, "approval.list", {});
    const approval = listed.approvals.find((entry) => entry.tool === tool && entry.state === "pending");
    if (approval !== undefined) return approval.id;
    if (Date.now() > deadline) throw new Error("no approval");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function refusal(promise: Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> {
  const error: unknown = await promise.then(
    () => new Error("it succeeded"),
    (reason: unknown) => reason,
  );
  if (!(error instanceof DaemonError)) throw error;
  return { code: error.code, message: error.message };
}

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function auditRows(world: World): { readonly actor: string; readonly action: string; readonly target: string }[] {
  return world.services.db
    .prepare("SELECT actor, action, target FROM audit WHERE action = 'terminal.new' ORDER BY rowid")
    .all()
    .map((row) => ({
      actor: String(row["actor"]),
      action: String(row["action"]),
      target: String(row["target"]),
    }));
}

describe("maru terminal new arguments", () => {
  it("parses the device, folder, and argv after --", () => {
    expect(parseTerminalArgs(["new", "--device", "test-box", "--folder", "~/work", "--", "gh", "auth", "login"])).toEqual({
      action: "new",
      device: "test-box",
      folder: "~/work",
      command: ["gh", "auth", "login"],
    });
    expect(parseTerminalArgs(["new", "--device=test-box", "--", "echo", "ok"])).toEqual({
      action: "new",
      device: "test-box",
      folder: "~",
      command: ["echo", "ok"],
    });
  });

  it("refuses a missing device or command, a bad folder, shell operators, and sudo", () => {
    expect(() => parseTerminalArgs(["new", "--", "echo", "ok"])).toThrow(UsageError);
    expect(() => parseTerminalArgs(["new", "--device", "test-box"])).toThrow(UsageError);
    expect(() => parseTerminalArgs(["new", "--device", "test-box", "--"])).toThrow(UsageError);
    expect(() => parseTerminalArgs(["new", "--device", "test-box", "--folder", "relative", "--", "echo", "ok"])).toThrow(
      "starts with / or ~",
    );
    expect(() => parseTerminalArgs(["new", "--device", "test-box", "--", "echo", "a;rm"])).toThrow("no shell operators");
    expect(() => parseTerminalArgs(["new", "--device", "test-box", "--", "sudo", "ls"])).toThrow("sudo");
  });
});

describe("terminal.new", () => {
  it("refuses invalid arguments before asking for approval", async () => {
    const world = await startWorld();
    const env = await botEnv(world, "guarded");
    const device = await primaryId(world);
    const cases: { readonly params: Record<string, unknown>; readonly code: string; readonly message: string }[] = [
      { params: { device, command: ["echo", "a;rm"] }, code: "invalid_params", message: "no shell operators" },
      { params: { device, command: ["sudo", "ls"] }, code: "invalid_params", message: "sudo" },
      { params: { device, folder: "relative", command: ["echo", "ok"] }, code: "invalid_params", message: "starts with / or ~" },
      { params: { device: "no-such-device", command: ["echo", "ok"] }, code: "not_found", message: "no device no-such-device" },
    ];
    for (const entry of cases) {
      const refused = await refusal(callMethod(world.daemon.socketPath, "terminal.new", entry.params as never, 10_000, env));
      expect(refused.code).toBe(entry.code);
      expect(refused.message).toContain(entry.message);
    }
    const listed = await callMethod(world.daemon.socketPath, "approval.list", {});
    expect(listed.approvals).toEqual([]);
    expect(existsSync(join(world.home, "x-terminal-args.log"))).toBe(false);
  });

  it("refuses a client device and a revoked device before asking for approval", async () => {
    const world = await startWorld();
    const env = await botEnv(world, "guarded");
    const issued = await callMethod(world.daemon.socketPath, "device.add", {
      name: "Maru (desktop)",
      kind: "client",
      key: randomUUID(),
    });
    if (issued.kind === "ssh") throw new Error("expected a pairing code");
    const paired = await pairOver(world.daemon.port, issued.code, newKey());
    const { device: client } = (await paired.json()) as { device: string };
    const second = await callMethod(world.daemon.socketPath, "device.add", {
      name: "Old Mac",
      kind: "client",
      key: randomUUID(),
    });
    if (second.kind === "ssh") throw new Error("expected a pairing code");
    const secondPaired = await pairOver(world.daemon.port, second.code, newKey());
    const { device: revoked } = (await secondPaired.json()) as { device: string };
    await callMethod(world.daemon.socketPath, "device.revoke", { id: revoked, key: randomUUID() });
    expect(await refusal(callMethod(world.daemon.socketPath, "terminal.new", { device: client, command: ["echo", "ok"] }, 10_000, env))).toMatchObject({
      code: "forbidden",
    });
    expect(await refusal(callMethod(world.daemon.socketPath, "terminal.new", { device: revoked, command: ["echo", "ok"] }, 10_000, env))).toMatchObject({
      code: "conflict",
    });
    expect((await callMethod(world.daemon.socketPath, "approval.list", {})).approvals).toEqual([]);
  });

  it("asks a lower-access bot's approval, then opens the system terminal when no app is connected", async () => {
    const world = await startWorld();
    const env = await botEnv(world, "guarded");
    const device = await primaryId(world);
    const pending = callMethod(
      world.daemon.socketPath,
      "terminal.new",
      { device, folder: "~/work", command: ["echo", "ok"] },
      30_000,
      env,
    );
    const id = await approvalId(world, "terminal.new");
    const listed = await callMethod(world.daemon.socketPath, "approval.list", {});
    expect(listed.approvals.find((entry) => entry.id === id)).toMatchObject({
      kind: "ask",
      tool: "terminal.new",
      summary: "Open the system terminal on primary in ~/work: echo ok",
      detail: "Device: primary\nFolder: ~/work\nOpens in: system terminal\nCommand: echo ok",
      state: "pending",
    });
    expect(existsSync(join(world.home, "x-terminal-args.log"))).toBe(false);

    await callMethod(world.daemon.socketPath, "approval.resolve", { id, decision: "allow-once", key: randomUUID() });
    expect(await pending).toEqual({ opened: "os" });
    await until(() => existsSync(join(world.home, "x-terminal-script.log")));
    expect(readFileSync(join(world.home, "x-terminal-script.log"), "utf8")).toContain("echo ok");
    expect(auditRows(world)).toEqual([
      { actor: "bot:bot-ops", action: "terminal.new", target: `${device} echo ok opened os` },
    ]);
  });

  it("does not open a terminal when the person denies the approval", async () => {
    const world = await startWorld();
    const env = await botEnv(world, "guarded");
    const device = await primaryId(world);
    const pending = refusal(callMethod(world.daemon.socketPath, "terminal.new", { device, command: ["echo", "ok"] }, 30_000, env));
    const id = await approvalId(world, "terminal.new");
    await callMethod(world.daemon.socketPath, "approval.resolve", { id, decision: "deny", key: randomUUID() });
    expect(await pending).toEqual({ code: "forbidden", message: "the approval was denied" });
    expect(existsSync(join(world.home, "x-terminal-args.log"))).toBe(false);
  });

  it("does not open a terminal when the approval expires", async () => {
    const world = await startWorld();
    const env = await botEnv(world, "guarded");
    const device = await primaryId(world);
    const pending = refusal(callMethod(world.daemon.socketPath, "terminal.new", { device, command: ["echo", "ok"] }, 30_000, env));
    const id = await approvalId(world, "terminal.new");
    world.services.db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", id);
    await callMethod(world.daemon.socketPath, "approval.list", {});
    const expired = await pending;
    expect(expired.code).toBe("forbidden");
    expect(expired.message).toContain("expired");
    expect(existsSync(join(world.home, "x-terminal-args.log"))).toBe(false);
  });

  it("opens the terminal directly for a Full access bot without an approval card", async () => {
    const machineId = "b".repeat(64);
    const world = await startWorld(machineId);
    const asks: TestAsk[] = [];
    await connectApp(world, machineId, asks);
    const env = await botEnv(world);
    const device = await primaryId(world);
    const result = await callMethod(
      world.daemon.socketPath,
      "terminal.new",
      { device, folder: "~/work", command: ["echo", "ok"] },
      30_000,
      env,
    );
    expect(result).toEqual({ opened: "app" });
    expect((await callMethod(world.daemon.socketPath, "approval.list", {})).approvals).toEqual([]);
    expect(asks).toEqual([
      { ask: expect.any(Number) as number, name: "terminal.new", params: { folder: "~/work", command: ["echo", "ok"] } },
    ]);
    expect(existsSync(join(world.home, "x-terminal-args.log"))).toBe(false);
    expect(auditRows(world)).toEqual([
      { actor: "bot:bot-ops", action: "terminal.new", target: `${device} echo ok opened app` },
    ]);
  });

  it("shows the device, folder, and app terminal tab on a lower-access bot's approval card, then opens it", async () => {
    const machineId = "d".repeat(64);
    const world = await startWorld(machineId);
    const asks: TestAsk[] = [];
    await connectApp(world, machineId, asks);
    const env = await botEnv(world, "guarded");
    const device = await primaryId(world);
    const pending = callMethod(
      world.daemon.socketPath,
      "terminal.new",
      { device, folder: "~/work", command: ["gh", "auth", "login"] },
      30_000,
      env,
    );
    const id = await approvalId(world, "terminal.new");
    const listed = await callMethod(world.daemon.socketPath, "approval.list", {});
    expect(listed.approvals.find((entry) => entry.id === id)).toMatchObject({
      kind: "ask",
      tool: "terminal.new",
      summary: "Open a Classify Terminal tab on primary in ~/work: gh auth login",
      detail: "Device: primary\nFolder: ~/work\nOpens in: Classify Terminal tab\nCommand: gh auth login",
      state: "pending",
    });
    await callMethod(world.daemon.socketPath, "approval.resolve", { id, decision: "allow-once", key: randomUUID() });
    expect(await pending).toEqual({ opened: "app" });
    expect(asks).toEqual([
      { ask: expect.any(Number) as number, name: "terminal.new", params: { folder: "~/work", command: ["gh", "auth", "login"] } },
    ]);
    expect(existsSync(join(world.home, "x-terminal-args.log"))).toBe(false);
    expect(auditRows(world)).toEqual([
      { actor: "bot:bot-ops", action: "terminal.new", target: `${device} gh auth login opened app` },
    ]);
  });

  it("still asks a Full access bot before a command that sends to another person", async () => {
    const world = await startWorld();
    const env = await botEnv(world);
    const device = await primaryId(world);
    const pending = refusal(callMethod(
      world.daemon.socketPath,
      "terminal.new",
      { device, command: ["maru-mail-send", "--to", "test@example.com"] },
      30_000,
      env,
    ));
    const id = await approvalId(world, "terminal.new");
    const listed = await callMethod(world.daemon.socketPath, "approval.list", {});
    expect(listed.approvals.find((entry) => entry.id === id)).toMatchObject({
      kind: "ask",
      tool: "terminal.new",
      summary: "Open the system terminal on primary: maru-mail-send --to test@example.com",
    });
    await callMethod(world.daemon.socketPath, "approval.resolve", { id, decision: "deny", key: randomUUID() });
    expect(await pending).toEqual({ code: "forbidden", message: "the approval was denied" });
    expect(existsSync(join(world.home, "x-terminal-args.log"))).toBe(false);
  });

  it("refuses a connected app that did not advertise terminal.new and does not use the system terminal", async () => {
    const machineId = "c".repeat(64);
    const world = await startWorld(machineId);
    const asks: TestAsk[] = [];
    await connectApp(world, machineId, asks, { advertise: false });
    const env = await botEnv(world);
    const device = await primaryId(world);
    expect(
      await refusal(callMethod(world.daemon.socketPath, "terminal.new", { device, command: ["echo", "ok"] }, 30_000, env)),
    ).toMatchObject({
      code: "unavailable",
      message: "This needs a newer Classify on Maru (desktop). Update Classify there.",
    });
    expect((await callMethod(world.daemon.socketPath, "approval.list", {})).approvals).toEqual([]);
    expect(asks).toEqual([]);
    expect(existsSync(join(world.home, "x-terminal-args.log"))).toBe(false);
  });

  it("removes the temporary launcher script when the system terminal starts it", async () => {
    const world = await startWorld();
    await run(["terminal", "new", "--device", "primary", "--", "echo", "ok"], {
      env: { MARU_HOME: world.dataDir },
      home: world.home,
    });
    await until(() => existsSync(join(world.home, "x-terminal-script.log")));
    const launcher = join(world.home, "launcher.sh");
    writeFileSync(launcher, readFileSync(join(world.home, "x-terminal-script.log"), "utf8"), { mode: 0o700 });
    const ran = spawnSync("/bin/sh", [launcher], {
      env: { HOME: world.home, SHELL: "/bin/sh", PATH: systemPath(), TMPDIR: join(world.home, "tmp") },
      input: "",
      timeout: 5000,
    });
    expect(ran.status).toBe(0);
    expect(existsSync(launcher)).toBe(false);
  });

  it("opens a terminal for the person without approval and prints where it opened", async () => {
    const world = await startWorld();
    const result = await run(["terminal", "new", "--device", "primary", "--folder", "~", "--", "echo", "ok"], {
      env: { MARU_HOME: world.dataDir },
      home: world.home,
    });
    expect(result).toEqual({ exitCode: 0, stdout: "Opened in the system terminal on primary.\n", stderr: "" });
    await until(() => existsSync(join(world.home, "x-terminal-script.log")));
    expect(readFileSync(join(world.home, "x-terminal-script.log"), "utf8")).toContain("echo ok");
  });
});
