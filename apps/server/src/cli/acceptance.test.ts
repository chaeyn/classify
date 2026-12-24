import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { freePort } from "../daemon/temp-home.test-util.js";
import { SOCKET_MODE, permissionBits } from "../daemon/paths.js";
import { KEYCHAIN_GUARD_ENV, KEYCHAIN_RESOLUTION_ENV, TEST_PLATFORM_ENV } from "../secrets/keychain.js";
import { STOP_DEADLINE_MS } from "../daemon/serve.js";
import { CLOSE_GOING_AWAY } from "../daemon/websocket.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const bin = join(root, "apps/server/dist/cli/bin.js");

beforeAll(() => {
  const tsc = join(root, "node_modules/typescript/lib/tsc.js");
  execFileSync(process.execPath, [tsc, "-p", "apps/server/tsconfig.build.json"], {
    cwd: root,
    stdio: "inherit",
  });
}, 60_000);

const homes: string[] = [];

afterAll(async () => {
  for (const home of homes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

it("starts a daemon in MARU_HOME, answers status, keeps the socket private, and refuses a public bind", async () => {
  const home = await mkdtemp(join(tmpdir(), "classify-accept-"));
  homes.push(home);
  const env = cliEnv(home);
  const port = await freePort();

  const helpStarted = performance.now();
  const help = spawnSync(process.execPath, [bin, "--help"], { env, encoding: "utf8" });
  const cliMs = performance.now() - helpStarted;
  expect(help.status).toBe(0);

  const refused = spawnSync(process.execPath, [bin, "serve", "--host", "0.0.0.0", "--port", String(port)], {
    env,
    encoding: "utf8",
  });
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toMatch(/loopback/);
  await expect(stat(join(home, "server.sock"))).rejects.toThrow();

  const daemonStarted = performance.now();
  const child = spawn(process.execPath, [bin, "serve", "--port", String(port)], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  const stderrStream = child.stderr;
  stderrStream.setEncoding("utf8");
  stderrStream.on("data", (chunk: string) => {
    stderr += chunk;
  });
  try {
    await waitForListening(child, () => stderr);
    const daemonMs = performance.now() - daemonStarted;

    expect(permissionBits((await stat(join(home, "server.sock"))).mode)).toBe(SOCKET_MODE);

    const statusStarted = performance.now();
    const status = spawnSync(process.execPath, [bin, "status"], { env, encoding: "utf8" });
    const statusMs = performance.now() - statusStarted;
    expect(status.status).toBe(0);
    expect(status.stdout).toContain("status: running");
    expect(status.stdout).toContain(`http: 127.0.0.1:${String(port)}`);

    const doctor = spawnSync(process.execPath, [bin, "doctor"], { env, encoding: "utf8" });
    expect(doctor.status).toBe(0);
    expect(doctor.stdout).toContain("ok healthz: ok");

    const health = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
    expect(health.status).toBe(200);

    console.log(
      `cold start: cli ${cliMs.toFixed(1)} ms (phase 1 target 100 ms), daemon ${daemonMs.toFixed(1)} ms (phase 1 target 1000 ms), status ${statusMs.toFixed(1)} ms`,
    );
  } finally {
    await stop(child);
  }

  await expect(stat(join(home, "server.sock"))).rejects.toThrow();
}, 30_000);

it("exits on SIGTERM while a client that finished hello is connected", async () => {
  const home = await mkdtemp(join(tmpdir(), "classify-accept-"));
  homes.push(home);
  const env = cliEnv(home);
  const port = await freePort();
  const child = spawn(process.execPath, [bin, "serve", "--port", String(port)], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  const stderrStream = child.stderr;
  stderrStream.setEncoding("utf8");
  stderrStream.on("data", (chunk: string) => {
    stderr += chunk;
  });
  let client: TestClient | undefined;
  try {
    await waitForListening(child, () => stderr);
    const paired = spawnSync(process.execPath, [bin, "device", "pair", "Test laptop"], { env, encoding: "utf8" });
    expect(paired.status).toBe(0);
    const code = /^code: (\S+)$/m.exec(paired.stdout)?.[1];
    if (code === undefined) throw new Error(`no pairing code\n${paired.stderr}`);
    const key = newKey();
    const response = await pairOver(port, code, key);
    expect(response.status).toBe(200);
    const connected = await TestClient.connect(port);
    client = connected;
    const hello = await connected.hello(deviceId(await response.json()), key, null);
    expect(hello.ok).toBe(true);

    const exited = childExit(child);
    const closed = connected.closed;
    const deadline = wait(STOP_DEADLINE_MS);
    const started = performance.now();
    child.kill("SIGTERM");
    const winner = await Promise.race([
      exited.then(() => "exit" as const),
      deadline.promise.then(() => "timeout" as const),
    ]);
    deadline.cancel();
    if (winner !== "exit") {
      throw new Error(`daemon still running after ${String(STOP_DEADLINE_MS)} ms\n${stderr}`);
    }
    const outcome = await exited;
    const closeCode = await closed;
    expect(performance.now() - started).toBeLessThan(STOP_DEADLINE_MS);
    expect(closeCode).toBe(CLOSE_GOING_AWAY);
    expect(outcome.code).toBe(0);
    expect(outcome.signal).toBeNull();

    const log = await readFile(join(home, "logs", "daemon.log"), "utf8");
    expect(log).toContain('"event":"stopping"');
    expect(log).toContain('"event":"stopped"');
    await expect(stat(join(home, "server.sock"))).rejects.toThrow();
  } finally {
    client?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}, 30_000);

function cliEnv(home: string): NodeJS.ProcessEnv {
  const resolution = process.env[KEYCHAIN_RESOLUTION_ENV];
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    MARU_HOME: home,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    LANG: process.env.LANG ?? "C.UTF-8",
    VITEST: "true",
    [KEYCHAIN_GUARD_ENV]: "1",
    [TEST_PLATFORM_ENV]: "linux",
    ...(resolution === undefined || resolution.length === 0 ? {} : { [KEYCHAIN_RESOLUTION_ENV]: resolution }),
  };
}

async function waitForListening(child: ChildProcess, stderr: () => string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!stderr().includes('"event":"listening"')) {
    if (child.exitCode !== null) {
      throw new Error(`daemon exited ${String(child.exitCode)} before listening\n${stderr()}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`daemon did not listen\n${stderr()}`);
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

function deviceId(value: unknown): string {
  if (typeof value !== "object" || value === null || !("device" in value)) {
    throw new Error("pair response has no device");
  }
  const device = value.device;
  if (typeof device !== "string" || device.length === 0) throw new Error("pair response has no device");
  return device;
}

function childExit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      resolve({ code, signal });
    });
  });
}

function wait(ms: number): { promise: Promise<void>; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return {
    promise,
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  const exited = once(child, "exit");
  const killer = setTimeout(() => {
    child.kill("SIGKILL");
  }, 2_000);
  await exited;
  clearTimeout(killer);
}
