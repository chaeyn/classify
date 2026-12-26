import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { closeAgentProcesses, setAgentRuntime } from "../providers/agent/index.js";

const FAKE = fileURLToPath(new URL("../providers/agent/fake-agent.ts", import.meta.url));
const PASSPHRASE = "a synthetic test passphrase";

const running: RunningDaemon[] = [];
const dirs: string[] = [];

afterEach(async () => {
  setAgentRuntime(null);
  await closeAgentProcesses();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

describe("engine chat accounts", () => {
  it("adds the first Antigravity account on the shared login with a free id and removes it with its process", async () => {
    const booted = await boot({ CLASSIFY_FAKE_AUTH: "oauth-personal" });
    const socket = booted.daemon.socketPath;
    const added = await callMethod(socket, "account.add", {
      kind: "subscription",
      id: "my-antigravity",
      label: "My Antigravity",
      engine: "antigravity",
    });
    expect(added).toMatchObject({ id: "my-antigravity", kind: "subscription", engine: "antigravity", label: "My Antigravity", status: "signed-in" });
    expect(added.identity).toBeUndefined();
    expect(existsSync(join(booted.dataDir, "antigravity-accounts", "my-antigravity"))).toBe(false);
    expect(lines(booted.fakeDir, "methods.log")).not.toContain("auth/status");

    writeFileSync(join(booted.fakeDir, "signed-out"), "");
    const tested = await callMethod(socket, "account.test", { id: "my-antigravity" });
    expect(tested.outcome).toBe("failed");
    expect(await account(socket, "my-antigravity")).toMatchObject({ status: "signed-out" });
    const pid = Number(readFileSync(join(booted.fakeDir, "pid"), "utf8"));
    expect(alive(pid)).toBe(true);

    expect((await run(["unlock"], booted.options)).exitCode).toBe(0);
    await callMethod(socket, "account.remove", { id: "my-antigravity", key: "remove-antigravity" });
    expect(await account(socket, "my-antigravity")).toBeUndefined();
    expect(alive(pid)).toBe(false);
  });

  it("keeps classify account add --engine antigravity working without an id, then requires an id", async () => {
    const booted = await boot({ CLASSIFY_FAKE_AUTH: "oauth-personal" });
    const added = await run(["account", "add", "--engine", "antigravity"], booted.options);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain("added engine:antigravity");
    expect(await account(booted.daemon.socketPath, "engine:antigravity")).toMatchObject({
      kind: "subscription",
      engine: "antigravity",
      label: "Antigravity",
      status: "signed-in",
    });

    const again = await run(["account", "add", "--engine", "antigravity"], booted.options);
    expect(again.exitCode).toBe(2);
    expect(again.stderr).toContain("account add <id> --engine antigravity");

    const second = await run(["account", "add", "antigravity-2", "--engine", "antigravity"], booted.options);
    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain("added antigravity-2");
  });

  it("gives a second Antigravity account its own gemini dir, reads its own identity, and removes only its folder", async () => {
    const booted = await boot({ CLASSIFY_FAKE_AUTH: "oauth-personal" });
    const socket = booted.daemon.socketPath;
    await callMethod(socket, "account.add", {
      kind: "subscription",
      id: "antigravity-1",
      label: "Antigravity 1",
      engine: "antigravity",
    });
    const defaultToken = join(booted.home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    mkdirSync(dirname(defaultToken), { recursive: true });
    const defaultText = JSON.stringify({
      token: { access_token: "synthetic-default", refresh_token: "synthetic-default-refresh", expiry: "2099-01-01T00:00:00.000000000Z" },
      id_token_email: "default@example.com",
    });
    writeFileSync(defaultToken, defaultText);

    const second = await callMethod(socket, "account.add", {
      kind: "subscription",
      id: "antigravity-2",
      label: "Antigravity 2",
      engine: "antigravity",
    });
    expect(second).toMatchObject({ id: "antigravity-2", status: "signed-in" });
    expect(second.identity).toBeUndefined();
    const folder = join(booted.dataDir, "antigravity-accounts", "antigravity-2");
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(await argvWith(booted, folder)).toEqual(expect.arrayContaining(["--gemini-dir", folder]));

    const tokenPath = join(folder, "antigravity-cli", "antigravity-oauth-token");
    mkdirSync(dirname(tokenPath), { recursive: true });
    writeFileSync(
      tokenPath,
      JSON.stringify({
        token: { access_token: "synthetic-second", refresh_token: "synthetic-second-refresh", expiry: "2099-01-01T00:00:00.000000000Z" },
        id_token_email: "second@example.com",
      }),
    );
    const tested = await callMethod(socket, "account.test", { id: "antigravity-2" });
    expect(tested.outcome).toBe("ok");
    expect(await account(socket, "antigravity-2")).toMatchObject({ identity: "second@example.com" });
    expect(await argvWith(booted, folder)).toEqual(expect.arrayContaining(["--gemini-dir", folder]));

    expect((await run(["unlock"], booted.options)).exitCode).toBe(0);
    await callMethod(socket, "account.remove", { id: "antigravity-2", key: "remove-second" });
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(defaultToken, "utf8")).toBe(defaultText);
    expect(await account(socket, "antigravity-1")).toMatchObject({ kind: "subscription", engine: "antigravity", status: "signed-in" });
    for (const args of argvHistory(booted.fakeDir)) expect(args).not.toContain("logout");
    const still = await callMethod(socket, "account.test", { id: "antigravity-1" });
    expect(still.outcome).toBe("ok");
  });

  it("authenticates Antigravity with oauth-personal before it opens a session", async () => {
    const booted = await boot({ CLASSIFY_FAKE_AUTH: "oauth-personal" });
    const added = await callMethod(booted.daemon.socketPath, "account.add", {
      kind: "subscription",
      id: "engine:antigravity",
      label: "Antigravity",
      engine: "antigravity",
    });
    expect(added).toMatchObject({ engine: "antigravity", status: "signed-in" });
    expect(lines(booted.fakeDir, "methods.log").slice(0, 3)).toEqual(["initialize", "authenticate", "session/new"]);
  });
});

async function boot(env: Readonly<Record<string, string>>): Promise<{
  readonly daemon: RunningDaemon;
  readonly fakeDir: string;
  readonly home: string;
  readonly dataDir: string;
  readonly options: { readonly env: NodeJS.ProcessEnv; readonly home: string; readonly stdinText: string };
}> {
  const fakeDir = mkdtempSync(join(tmpdir(), "classify-fake-"));
  dirs.push(fakeDir);
  setAgentRuntime({ command: [process.execPath, FAKE], env: { CLASSIFY_FAKE_DIR: fakeDir, ...env }, idleMs: 60_000 });
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({ dataDir, home, port: 0, env: {}, platform: "linux", runEnv: { HOME: home } });
  running.push(daemon);
  return { daemon, fakeDir, home, dataDir, options: { env: { MARU_HOME: dataDir }, home, stdinText: PASSPHRASE } };
}

async function account(socket: string, id: string): Promise<unknown> {
  const { accounts } = await callMethod(socket, "account.list", {});
  return accounts.find((item) => item.id === id);
}

function lines(fakeDir: string, name: string): string[] {
  const path = join(fakeDir, name);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0);
}

function argvHistory(fakeDir: string): string[][] {
  const path = join(fakeDir, "argv.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as string[]);
}

async function argvWith(booted: { readonly fakeDir: string }, folder: string): Promise<string[]> {
  const deadline = Date.now() + 2_000;
  for (;;) {
    const found = argvHistory(booted.fakeDir).find((args) => args.includes("--gemini-dir") && args.includes(folder));
    if (found !== undefined) return found;
    if (Date.now() > deadline) return [];
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
