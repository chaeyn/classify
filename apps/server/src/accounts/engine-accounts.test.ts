import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  it("adds Antigravity under its own id, reads a refused session as signed out, and removes it with its process", async () => {
    const booted = await boot({ CLASSIFY_FAKE_AUTH: "oauth-personal" });
    const socket = booted.daemon.socketPath;
    const refused = await callMethod(socket, "account.add", { kind: "subscription", id: "my-antigravity", label: "Antigravity", engine: "antigravity" }).then(
      () => "added",
      (error: unknown) => (error instanceof Error ? error.message : "failed"),
    );
    expect(refused).toContain("engine:antigravity");

    const added = await run(["account", "add", "--engine", "antigravity"], booted.options);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain("added engine:antigravity");
    expect(await account(socket, "engine:antigravity")).toMatchObject({ kind: "subscription", engine: "antigravity", label: "Antigravity", status: "signed-in" });
    expect(lines(booted.fakeDir, "methods.log")).not.toContain("auth/status");

    writeFileSync(join(booted.fakeDir, "signed-out"), "");
    const tested = await callMethod(socket, "account.test", { id: "engine:antigravity" });
    expect(tested.outcome).toBe("failed");
    expect(await account(socket, "engine:antigravity")).toMatchObject({ status: "signed-out" });
    const pid = Number(readFileSync(join(booted.fakeDir, "pid"), "utf8"));
    expect(alive(pid)).toBe(true);

    expect((await run(["unlock"], booted.options)).exitCode).toBe(0);
    await callMethod(socket, "account.remove", { id: "engine:antigravity", key: "remove-antigravity" });
    expect(await account(socket, "engine:antigravity")).toBeUndefined();
    expect(alive(pid)).toBe(false);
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
  readonly options: { readonly env: NodeJS.ProcessEnv; readonly home: string; readonly stdinText: string };
}> {
  const fakeDir = mkdtempSync(join(tmpdir(), "classify-fake-"));
  dirs.push(fakeDir);
  setAgentRuntime({ command: [process.execPath, FAKE], env: { CLASSIFY_FAKE_DIR: fakeDir, ...env }, idleMs: 60_000 });
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({ dataDir, home, port: 0, env: {}, platform: "linux" });
  running.push(daemon);
  return { daemon, fakeDir, options: { env: { MARU_HOME: dataDir }, home, stdinText: PASSPHRASE } };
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
