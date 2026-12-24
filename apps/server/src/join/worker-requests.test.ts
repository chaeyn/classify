import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { runEnvOf } from "../daemon/run-env.js";
import { MethodError } from "../protocol/errors.js";
import { killTestTmux, registerTestTmuxDir, tmuxWindows as windows, until } from "../workers/tmux-world.test-util.js";
import { workerRequestHandlers } from "./worker-requests.js";
import { systemPath } from "../test/system-path.test-util.js";

const AGENT_SCRIPT = `#!/bin/sh
prompt=""
for prompt in "$@"; do :; done
dir=$(printf '%s\\n' "$prompt" | sed -n 's/^Classify run folder: //p')
printf '%s' "\${CLASSIFY_TEST_VALUE-unset}" > seen_env.txt
printf 'ready\\n'
while IFS= read -r line; do
  printf '%s\\n' "$line" >> "$dir/input.log"
done
`;

const SECRET = "test-value-2f8c";

const boxes: string[] = [];

function box(): { readonly home: string; readonly dataDir: string; readonly work: string; readonly runEnv: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), "classify-home-"));
  boxes.push(home);
  const work = join(home, "work");
  const bin = join(home, "bin");
  const tmuxDir = join(home, "tmux");
  for (const dir of [work, bin, tmuxDir]) mkdirSync(dir, { recursive: true });
  registerTestTmuxDir(tmuxDir);
  writeFileSync(join(bin, "claude"), AGENT_SCRIPT);
  chmodSync(join(bin, "claude"), 0o755);
  const runEnv = runEnvOf({
    ...process.env,
    HOME: home,
    PATH: `${bin}${delimiter}${systemPath()}`,
    TMUX_TMPDIR: tmuxDir,
  });
  return { home, dataDir: join(home, "maru"), work, runEnv };
}

function store(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, "maru.db"));
  migrate(db);
  return db;
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

afterEach(() => {
  for (const home of boxes.splice(0)) {
    killTestTmux(runEnvOf({ ...process.env, HOME: home, TMUX_TMPDIR: join(home, "tmux") }));
    rmSync(home, { recursive: true, force: true });
  }
});

describe("worker requests on a joined device", () => {
  it("names the engine and every path checked when the engine is not installed", async () => {
    const world = box();
    rmSync(join(world.home, "bin", "claude"));
    const handlers = workerRequestHandlers({ db: store(world.dataDir), dataDir: world.dataDir, runEnv: world.runEnv });
    const started = await handlers["worker.start"]?.(
      { worker: "wrk-1", engine: "claude-code", folder: world.work, prompt: "say hello", env: {} },
      { signal: new AbortController().signal, part: () => undefined },
    );
    expect(started?.tmux).toBeNull();
    expect(started?.problem).toContain("is not installed on this device. Checked: ");
    expect(started?.problem).toContain(join(world.home, "bin", "claude"));
    expect(started?.problem).toContain(join(world.home, ".claude", "local", "claude"));
    expect(windows(world.runEnv)).toEqual([]);
  });

  it("starts a run, keeps env out of the data dir, steers it and stops it", async () => {
    const world = box();
    const handlers = workerRequestHandlers({ db: store(world.dataDir), dataDir: world.dataDir, runEnv: world.runEnv });

    const started = await handlers["worker.start"]?.(
      { worker: "wrk-1", engine: "claude-code", folder: world.work, prompt: "say hello", env: { CLASSIFY_TEST_VALUE: SECRET } },
      { signal: new AbortController().signal, part: () => undefined },
    );
    const tmux = started?.tmux ?? "";
    expect(tmux).toMatch(/^maru-w-wrk-1:/);
    expect(started?.problem).toBeNull();
    await until(() => windows(world.runEnv), (list) => list.includes(tmux), "the run window");

    const runDir = join(world.dataDir, "runs", tmux.slice(tmux.lastIndexOf(":") + 1));
    const seenFile = join(world.work, "seen_env.txt");
    await until(
      () => (existsSync(seenFile) ? readFileSync(seenFile, "utf8") : ""),
      (seen) => seen !== "",
      "the agent to record its environment",
    );
    expect(readFileSync(seenFile, "utf8")).toBe(SECRET);
    for (const path of filesUnder(world.dataDir)) {
      expect(readFileSync(path, "utf8")).not.toContain(SECRET);
    }

    await handlers["worker.steer"]?.(
      { tmux, text: "keep going" },
      { signal: new AbortController().signal, part: () => undefined },
    );
    await until(
      () => (existsSync(join(runDir, "input.log")) ? readFileSync(join(runDir, "input.log"), "utf8") : ""),
      (log) => log.includes("keep going"),
      "the agent to record the steer text",
    );

    expect(
      await handlers["worker.stop"]?.({ tmux }, { signal: new AbortController().signal, part: () => undefined }),
    ).toEqual({});
    await until(() => windows(world.runEnv), (list) => !list.includes(tmux), "the run window to close");
    expect(statSync(runDir).isDirectory()).toBe(true);
  });

  it("adds the missing-session note and logs why when a joined resume cannot find its run or session", async () => {
    const world = box();
    const older = "20260102-0304-old";
    const dir = join(world.dataDir, "runs", older);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "started_at"), "2026-01-02T03:04:00Z\n");
    writeFileSync(join(dir, "tmux_target"), `maru-runs:${older}\n`);
    const logs: string[] = [];
    const handlers = workerRequestHandlers({
      db: store(world.dataDir),
      dataDir: world.dataDir,
      runEnv: world.runEnv,
      log: (_level, event, fields) => logs.push(JSON.stringify({ event, ...fields })),
    });
    const context = { signal: new AbortController().signal, part: () => undefined };

    const gone = await handlers["worker.resume"]?.(
      { worker: "wrk-gone", engine: "claude-code", folder: world.work, prompt: "say hello", env: {}, previous: "maru-runs:20260102-0305-gone" },
      context,
    );
    expect(gone?.tmux).not.toBeNull();
    expect(logs.some((line) => line.includes('"event":"worker-rerun"') && line.includes('"worker":"wrk-gone"') && line.includes("gone"))).toBe(true);
    if (gone?.tmux === null || gone?.tmux === undefined) throw new Error("no tmux target");
    expect(readFileSync(join(world.dataDir, "runs", gone.tmux.slice(gone.tmux.lastIndexOf(":") + 1), "prompt.txt"), "utf8")).toContain("could not be found");

    const missing = await handlers["worker.resume"]?.(
      { worker: "wrk-nosession", engine: "claude-code", folder: world.work, prompt: "say hello", env: {}, previous: `maru-runs:${older}` },
      context,
    );
    expect(missing?.tmux).not.toBeNull();
    expect(logs.some((line) => line.includes('"event":"worker-rerun"') && line.includes('"worker":"wrk-nosession"') && line.includes("session not found"))).toBe(true);
  });

  it("refuses a tmux target that names no run and a bad env name, and answers a launch that cannot start with its problem", async () => {
    const world = box();
    const handlers = workerRequestHandlers({ db: store(world.dataDir), dataDir: world.dataDir, runEnv: world.runEnv });
    const context = { signal: new AbortController().signal, part: () => undefined };

    await expect(handlers["worker.steer"]?.({ tmux: "not a target", text: "hello" }, context)).rejects.toBeInstanceOf(
      MethodError,
    );
    await expect(handlers["worker.steer"]?.({ tmux: "maru-runs:20260102-0304-gone", text: "hello" }, context)).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(
      handlers["worker.start"]?.(
        { worker: "wrk-2", engine: "claude-code", folder: world.work, prompt: "say hello", env: { "BAD NAME": SECRET } },
        context,
      ),
    ).rejects.toMatchObject({ code: "invalid_params", message: "env has a name that is not an environment variable name" });
    const missing = await handlers["worker.start"]?.(
      { worker: "wrk-2", engine: "claude-code", folder: join(world.work, "missing"), prompt: "say hello", env: { CLASSIFY_TEST_VALUE: SECRET } },
      context,
    );
    expect(missing?.tmux).toBeNull();
    expect(missing?.problem).not.toContain(SECRET);
    expect(missing?.problem).not.toBe("");
    expect(windows(world.runEnv)).toEqual([]);
  });
});
