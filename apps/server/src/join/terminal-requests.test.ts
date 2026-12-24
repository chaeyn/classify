import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DevicePart, DeviceRequestName } from "@chaeyn/classify-protocol";
import type { Pty, SpawnPty } from "@chaeyn/classify-runner";
import { runEnvOf } from "../daemon/run-env.js";
import { MethodError } from "../protocol/errors.js";
import { until } from "../workers/tmux-world.test-util.js";
import type { DeviceRequestContext } from "./requests.js";
import { terminalRequestHandlers } from "./terminal-requests.js";

const boxes: { readonly home: string; readonly runEnv: NodeJS.ProcessEnv }[] = [];

function box(): { readonly home: string; readonly runEnv: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), "classify-home-"));
  const tmuxDir = join(home, "tmux");
  mkdirSync(tmuxDir, { recursive: true });
  const runEnv = runEnvOf({ ...process.env, HOME: home, TMUX_TMPDIR: tmuxDir });
  execFileSync("tmux", ["-u", "new-session", "-d", "-s", "work", "-n", "term"], {
    env: runEnv,
    timeout: 5_000,
    stdio: "ignore",
  });
  const world = { home, runEnv };
  boxes.push(world);
  return world;
}

function windows(env: NodeJS.ProcessEnv): string[] {
  try {
    const stdout = execFileSync("tmux", ["-u", "list-windows", "-a", "-F", "#{session_name}:#{window_name}"], {
      env,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return stdout.split("\n").filter((line) => line !== "");
  } catch {
    return [];
  }
}

interface FakePty {
  readonly spawnPty: SpawnPty;
  readonly calls: { readonly file: string; readonly args: string[] }[];
  readonly writes: string[];
  readonly resizes: { readonly cols: number; readonly rows: number }[];
  readonly killed: () => boolean;
  emit: (data: string) => void;
  exit: (exitCode: number) => void;
}

function fakePty(): FakePty {
  const calls: { file: string; args: string[] }[] = [];
  const writes: string[] = [];
  const resizes: { cols: number; rows: number }[] = [];
  const dataListeners: ((data: string) => void)[] = [];
  const exitListeners: ((event: { exitCode: number }) => void)[] = [];
  let killed = false;
  const pty: Pty = {
    pid: 1,
    onData: (listener) => {
      dataListeners.push(listener);
      return { dispose: () => undefined };
    },
    onExit: (listener) => {
      exitListeners.push(listener);
      return { dispose: () => undefined };
    },
    write: (data) => {
      writes.push(data);
    },
    resize: (cols, rows) => {
      resizes.push({ cols, rows });
    },
    kill: () => {
      killed = true;
    },
  };
  return {
    spawnPty: (file, args) => {
      calls.push({ file, args });
      return pty;
    },
    calls,
    writes,
    resizes,
    killed: () => killed,
    emit: (data) => {
      for (const listener of dataListeners) listener(data);
    },
    exit: (exitCode) => {
      for (const listener of exitListeners) listener({ exitCode });
    },
  };
}

function viewerOf(fake: FakePty): string {
  const call = fake.calls[0];
  const at = call?.args.indexOf("-t") ?? -1;
  return (call?.args[at + 1] ?? "").replace(/^=/, "");
}

function context(parts: DevicePart<"terminal.attach">[] = [], signal = new AbortController().signal): DeviceRequestContext<"terminal.attach"> {
  return { signal, part: (data) => parts.push(data) };
}

function quiet<N extends DeviceRequestName>(): DeviceRequestContext<N> {
  return { signal: new AbortController().signal, part: () => undefined };
}

afterEach(() => {
  for (const world of boxes.splice(0)) {
    try {
      execFileSync("tmux", ["-u", "kill-server"], { env: world.runEnv, timeout: 5_000, stdio: "ignore" });
    } catch {
      rmSync(world.home, { recursive: true, force: true });
      continue;
    }
    rmSync(world.home, { recursive: true, force: true });
  }
});

describe("terminal requests on a joined device", () => {
  it("links a viewer session to the window and spawns an attach in control mode", async () => {
    const world = box();
    const fake = fakePty();
    const handlers = terminalRequestHandlers({ dataDir: world.home, runEnv: world.runEnv, loadPty: () => Promise.resolve(fake.spawnPty) });
    const asking = handlers["terminal.attach"]?.(
      { terminal: "term-1", tmux: "work:term", mode: "control", cols: 120, rows: 40 },
      context(),
    );
    await until(() => fake.calls.length, (count) => count > 0, "the pty spawn");
    const viewer = viewerOf(fake);
    expect(viewer).toMatch(/^maru-view-/);
    expect(windows(world.runEnv)).toContain(`${viewer}:term`);
    expect(fake.calls[0]?.file).toBe("tmux");
    expect(fake.calls[0]?.args).toEqual(["-u", "attach-session", "-t", `=${viewer}`]);
    fake.exit(0);
    await expect(asking).resolves.toEqual({ exitCode: 0 });
  });

  it("streams the bytes the pty emits as base64 parts in order", async () => {
    const world = box();
    const fake = fakePty();
    const handlers = terminalRequestHandlers({ dataDir: world.home, runEnv: world.runEnv, loadPty: () => Promise.resolve(fake.spawnPty) });
    const parts: DevicePart<"terminal.attach">[] = [];
    const asking = handlers["terminal.attach"]?.(
      { terminal: "term-1", tmux: "work:term", mode: "control", cols: 80, rows: 24 },
      context(parts),
    );
    await until(() => fake.calls.length, (count) => count > 0, "the pty spawn");
    fake.emit("hello\n");
    fake.emit("world\n");
    await until(() => parts.length, (count) => count === 2, "two parts");
    expect(parts.map((part) => Buffer.from(part.data, "base64").toString("utf8"))).toEqual(["hello\n", "world\n"]);
    fake.exit(0);
    await asking;
  });

  it("writes input in control mode and refuses it in watch mode", async () => {
    const world = box();
    const fake = fakePty();
    const handlers = terminalRequestHandlers({ dataDir: world.home, runEnv: world.runEnv, loadPty: () => Promise.resolve(fake.spawnPty) });
    const asking = handlers["terminal.attach"]?.(
      { terminal: "term-1", tmux: "work:term", mode: "control", cols: 80, rows: 24 },
      context(),
    );
    await until(() => fake.calls.length, (count) => count > 0, "the pty spawn");
    expect(
      handlers["terminal.write"]?.(
        { terminal: "term-1", data: Buffer.from("ls -la\n", "utf8").toString("base64") },
        quiet(),
      ),
    ).toEqual({});
    expect(fake.writes).toEqual(["ls -la\n"]);
    fake.exit(0);
    await asking;

    const watching = fakePty();
    const watchingHandlers = terminalRequestHandlers({ dataDir: world.home, runEnv: world.runEnv, loadPty: () => Promise.resolve(watching.spawnPty) });
    const waiting = watchingHandlers["terminal.attach"]?.(
      { terminal: "term-2", tmux: "work:term", mode: "watch", cols: 80, rows: 24 },
      context(),
    );
    await until(() => watching.calls.length, (count) => count > 0, "the watch pty spawn");
    expect(watching.calls[0]?.args).toEqual(["-u", "attach-session", "-r", "-t", `=${viewerOf(watching)}`]);
    expect(() => watchingHandlers["terminal.write"]?.({ terminal: "term-2", data: "bHMK" }, quiet())).toThrow(MethodError);
    expect(() => watchingHandlers["terminal.write"]?.({ terminal: "term-2", data: "bHMK" }, quiet())).toThrow(
      expect.objectContaining({ code: "forbidden" }),
    );
    watching.exit(0);
    await waiting;
  });

  it("resizes the pty and refuses an unknown terminal", async () => {
    const world = box();
    const fake = fakePty();
    const handlers = terminalRequestHandlers({ dataDir: world.home, runEnv: world.runEnv, loadPty: () => Promise.resolve(fake.spawnPty) });
    const asking = handlers["terminal.attach"]?.(
      { terminal: "term-1", tmux: "work:term", mode: "control", cols: 80, rows: 24 },
      context(),
    );
    await until(() => fake.calls.length, (count) => count > 0, "the pty spawn");
    expect(handlers["terminal.resize"]?.({ terminal: "term-1", cols: 132, rows: 43 }, quiet())).toEqual({});
    expect(fake.resizes).toEqual([{ cols: 132, rows: 43 }]);
    expect(() => handlers["terminal.resize"]?.({ terminal: "term-9", cols: 132, rows: 43 }, quiet())).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    fake.exit(0);
    await asking;
  });

  it("kills the pty and removes the viewer session when the ask aborts", async () => {
    const world = box();
    const fake = fakePty();
    const handlers = terminalRequestHandlers({ dataDir: world.home, runEnv: world.runEnv, loadPty: () => Promise.resolve(fake.spawnPty) });
    const controller = new AbortController();
    const asking = handlers["terminal.attach"]?.(
      { terminal: "term-1", tmux: "work:term", mode: "control", cols: 80, rows: 24 },
      context([], controller.signal),
    );
    await until(() => fake.calls.length, (count) => count > 0, "the pty spawn");
    const viewer = viewerOf(fake);
    expect(windows(world.runEnv)).toContain(`${viewer}:term`);
    controller.abort();
    await expect(asking).resolves.toEqual({ exitCode: null });
    expect(fake.killed()).toBe(true);
    await until(() => windows(world.runEnv), (list) => !list.some((line) => line.startsWith(`${viewer}:`)), "the viewer session to close");
  });

  it("refuses a second attach with the same terminal id", async () => {
    const world = box();
    const fake = fakePty();
    const handlers = terminalRequestHandlers({ dataDir: world.home, runEnv: world.runEnv, loadPty: () => Promise.resolve(fake.spawnPty) });
    const asking = handlers["terminal.attach"]?.(
      { terminal: "term-1", tmux: "work:term", mode: "control", cols: 80, rows: 24 },
      context(),
    );
    await until(() => fake.calls.length, (count) => count > 0, "the pty spawn");
    await expect(
      handlers["terminal.attach"]?.(
        { terminal: "term-1", tmux: "work:term", mode: "control", cols: 80, rows: 24 },
        context(),
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    fake.exit(0);
    await asking;
  });
});
