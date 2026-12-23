import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DaemonError } from "../daemon/errors.js";
import { putEnvSetting } from "../envsettings/env-settings.js";
import { bootTmuxWorld, closeTmuxWorlds, killWindow, tmuxWindows, until, type TmuxWorld } from "./tmux-world.test-util.js";

const PAIRED_AT = "2026-01-02T03:04:05.000Z";
const TIMEOUT = 60_000;

afterEach(async () => {
  await closeTmuxWorlds();
});

describe("command Workers", () => {
  it("runs a shell command in the folder, exports the command environment, and ends done on exit 0", async () => {
    const world = await bootTmuxWorld([], 60);
    const command = `printf 'started\\n'
pwd > pwd.txt
printf '%s\\n%s\\n%s\\n' "$CLASSIFY_WORKER_PROGRESS" "$CLASSIFY_WORKER_ID" "$CLASSIFY_RUN_DIR" > "$CLASSIFY_RUN_DIR/env.txt"
echo ok`;
    const started = await startCommand(world, {
      id: "wrk-command",
      title: "Echo",
      command,
      folder: world.work,
      progressEverySeconds: 1,
    });
    expect(started).toMatchObject({
      id: "wrk-command",
      bot: "bot-1",
      kind: "command",
      status: "running",
      engine: null,
      command,
      progressFile: ".classify-progress.md",
      progressEverySeconds: 1,
      prompt: `Run command: ${command}`,
      device: world.primary,
      folder: world.work,
      capabilities: ["stop", "rerun", "terminal"],
    });
    expect(started.tmux).toMatch(/^maru-w-wrk-command:\d{8}-\d{4}-/);
    const runId = runIdOf(started);
    const runDir = join(world.dataDir, "runs", runId);
    const done = await until(() => read(world, "wrk-command"), (worker) => worker.status !== "running", "the command exit");
    expect(done).toMatchObject({
      status: "done",
      capabilities: ["rerun"],
      tmux: started.tmux,
      links: { logPath: join(runDir, "output.log") },
    });
    expect(readFileSync(join(runDir, "command.txt"), "utf8")).toContain(command);
    expect(readFileSync(join(runDir, "exit_code"), "utf8").trim()).toBe("0");
    expect(existsSync(join(runDir, "ended_at"))).toBe(true);
    expect(readFileSync(join(runDir, "output.log"), "utf8")).toContain("started");
    expect(readFileSync(join(world.work, "pwd.txt"), "utf8").trim()).toBe(world.work);
    expect(readFileSync(join(runDir, "env.txt"), "utf8").trim().split("\n")).toEqual([
      join(world.work, ".classify-progress.md"),
      "wrk-command",
      runDir,
    ]);
    expect(done.progress).toContain("started");
    expect(done.progress?.startsWith("```")).toBe(true);
    expect(done.activity).toBe("started");
    expect(workerWakes(world)).toHaveLength(1);
  }, TIMEOUT);

  it("uses a custom progress file and leaves the last report after a non-zero exit", async () => {
    const world = await bootTmuxWorld([], 60);
    const reportFile = join(world.work, "reports", "progress.md");
    const command = `mkdir -p reports
printf '%s\\n%s\\n' '# Run' 'step 2/5' > "$CLASSIFY_WORKER_PROGRESS"
exit 3`;
    await startCommand(world, {
      id: "wrk-failed",
      title: "Report",
      command,
      folder: world.work,
      progressFile: "reports/progress.md",
      progressEverySeconds: 1,
    });
    const failed = await until(() => read(world, "wrk-failed"), (worker) => worker.status !== "running", "the non-zero exit");
    expect(failed).toMatchObject({ status: "failed", capabilities: ["rerun"], progressFile: "reports/progress.md" });
    expect(failed.progress).toBe("# Run\nstep 2/5\n\nFailed with exit code 3");
    expect(failed.activity).toBe("Run");
    expect(readFileSync(reportFile, "utf8")).toContain("# Run");

    await startCommand(world, { id: "wrk-exit", title: "Exit", command: "exit 7" });
    const exited = await until(() => read(world, "wrk-exit"), (worker) => worker.status !== "running", "exit code 7");
    expect(exited).toMatchObject({ status: "failed", progress: "exit code 7" });
  }, TIMEOUT);

  it("settles a dead window without an exit code as failed and stops a running command as cancelled", async () => {
    const world = await bootTmuxWorld([], 60);
    const sleeping = await startCommand(world, { id: "wrk-dead", title: "Dead", command: "sleep 30" });
    killWindow(world.runEnv, sleeping.tmux ?? "");
    const dead = await until(() => read(world, "wrk-dead"), (worker) => worker.status !== "running", "the dead window");
    expect(dead).toMatchObject({ status: "failed", capabilities: ["rerun"] });
    expect(dead.progress).toBe("terminal closed without an exit code");

    const stopped = await startCommand(world, { id: "wrk-stop", title: "Stop", command: "sleep 30" });
    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-stop", key: "k-stop" });
    const cancelled = await until(() => read(world, "wrk-stop"), (worker) => worker.status === "cancelled", "the stop");
    expect(cancelled).toMatchObject({ status: "cancelled", stopRequested: true, capabilities: ["rerun"], tmux: stopped.tmux });
    await until(() => tmuxWindows(world.runEnv), (windows) => !windows.includes(stopped.tmux ?? ""), "the window to close");
  }, TIMEOUT);

  it("reruns into a new run folder and clears the old report first", async () => {
    const world = await bootTmuxWorld([], 60);
    const command = `if [ -f first-marker ]; then
  if [ -f "$CLASSIFY_WORKER_PROGRESS" ]; then echo stale; else echo clean; fi
else
  touch first-marker
  printf '%s\\n' '# Old' > "$CLASSIFY_WORKER_PROGRESS"
  echo first
fi`;
    const started = await startCommand(world, {
      id: "wrk-rerun",
      title: "Rerun",
      command,
      progressEverySeconds: 1,
    });
    const first = await until(() => read(world, "wrk-rerun"), (worker) => worker.status === "done", "the first run");
    expect(first.progress).toBe("# Old");
    const rerun = await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-rerun", key: "k-rerun" });
    expect(rerun).toMatchObject({ status: "running", progress: null, activity: null, capabilities: ["stop", "rerun", "terminal"] });
    expect(rerun.tmux).not.toBe(started.tmux);
    const done = await until(() => read(world, "wrk-rerun"), (worker) => worker.status === "done", "the rerun");
    expect(runIdOf(done)).not.toBe(runIdOf(started));
    expect(done.progress).toContain("clean");
    expect(done.progress).not.toContain("# Old");
  }, TIMEOUT);

  it("refuses foreign fields, a joined device, a busy folder, and steer", async () => {
    const world = await bootTmuxWorld([], 60);
    const base = {
      id: "wrk-bad",
      bot: "bot-1",
      title: "Bad",
      kind: "command",
      command: "true",
      folder: world.work,
    } as const;
    expect((await refusal(() => callMethod(world.daemon.socketPath, "worker.start", { ...base, command: undefined } as never))).code).toBe(
      "invalid_params",
    );
    for (const field of [
      { engine: "claude" },
      { model: "model-a" },
      { account: "claude-2" },
      { worktree: true },
      { adapter: { name: "cursor-cloud" as const, agentId: "agent-1" } },
    ]) {
      expect((await refusal(() => callMethod(world.daemon.socketPath, "worker.start", { ...base, ...field }))).code).toBe(
        "invalid_params",
      );
    }
    expect(
      (await refusal(() =>
        callMethod(world.daemon.socketPath, "worker.start", { ...base, kind: "local-agent", prompt: "p", engine: "claude" }),
      )).code,
    ).toBe("invalid_params");
    for (const progressFile of ["/abs.md", "../out.md", "a/../../out.md", "bad\nname", "bad\u0000name"]) {
      expect(
        (await refusal(() => callMethod(world.daemon.socketPath, "worker.start", { ...base, progressFile }))).code,
        progressFile,
      ).toBe("invalid_params");
    }
    expect(
      (await refusal(() => callMethod(world.daemon.socketPath, "worker.start", { ...base, progressEverySeconds: 301 }))).code,
    ).toBe("invalid_params");

    world.services.db
      .prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-joined', 'Joined', 'joined', ?)")
      .run(PAIRED_AT);
    const joined = await refusal(() =>
      callMethod(world.daemon.socketPath, "worker.start", { ...base, id: "wrk-joined", device: "dev-joined" }),
    );
    expect(joined.code).toBe("conflict");
    expect(joined.message).toContain("command Workers run on the primary or an ssh device");

    const running = await startCommand(world, { id: "wrk-hold", title: "Hold", command: "sleep 30", folder: world.work });
    const busy = await refusal(() =>
      callMethod(world.daemon.socketPath, "worker.start", { ...base, id: "wrk-second", command: "sleep 30" }),
    );
    expect(busy.code).toBe("conflict");
    expect(busy.message).toContain("already running in");
    const steer = await refusal(() =>
      callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-hold", key: "k-steer", text: "hello" }),
    );
    expect(steer).toEqual({ code: "forbidden", message: "this Worker does not take steer" });
    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-hold", key: "k-stop" });
    await until(() => read(world, "wrk-hold"), (worker) => worker.status === "cancelled", "the stop");
    expect(running.tmux).not.toBeNull();
  }, TIMEOUT);

  it("passes a lent env setting to the command without storing its value", async () => {
    const world = await bootTmuxWorld([], 60);
    const unlocked = await run(["unlock"], { env: { MARU_HOME: world.dataDir }, home: world.home, stdinText: "passphrase-test", platform: "linux" });
    expect(unlocked.exitCode).toBe(0);
    const value = "test-lent-value-1234";
    await putEnvSetting(world.services.db, world.services.secrets, "TEST_TOKEN", "bot-1", value, new Date().toISOString());
    const started = await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-env",
      bot: "bot-1",
      title: "Env",
      kind: "command",
      command: 'printf "%s" "$TEST_TOKEN" > token.txt',
      folder: world.work,
      env: ["TEST_TOKEN"],
    });
    const done = await until(() => read(world, "wrk-env"), (worker) => worker.status === "done", "the env command");
    expect(readFileSync(join(world.work, "token.txt"), "utf8")).toBe(value);
    expect(JSON.stringify(started)).not.toContain(value);
    expect(JSON.stringify(done)).not.toContain(value);
    const rows = world.services.db.prepare("SELECT * FROM workers WHERE id = 'wrk-env'").all();
    expect(JSON.stringify(rows)).not.toContain(value);
    const runDir = join(world.dataDir, "runs", runIdOf(started));
    expect(readFileSync(join(runDir, "command.txt"), "utf8")).not.toContain(value);
    expect(readFileSync(join(runDir, "meta.txt"), "utf8")).not.toContain(value);
  }, TIMEOUT);

  it("keeps a silent command Worker running past 10 minutes while its window is alive", async () => {
    let nowMs = Date.parse("2026-01-02T03:04:05.000Z");
    const world = await bootTmuxWorld([], 60, () => new Date(nowMs));
    await startCommand(world, { id: "wrk-quiet", title: "Quiet", command: "sleep 30", folder: world.work });
    nowMs += 11 * 60 * 1000;
    for (let round = 0; round < 5; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect((await read(world, "wrk-quiet")).status).toBe("running");
    }
    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-quiet", key: "k-stop-quiet" });
    await until(() => read(world, "wrk-quiet"), (worker) => worker.status === "cancelled", "the stop");
  }, TIMEOUT);

  it("launches, reports, and finishes a command Worker on an ssh device", async () => {
    const world = await bootTmuxWorld([], 60);
    const box = dirname(world.work);
    const remoteHome = join(box, "remote-home");
    const remoteWork = join(remoteHome, "work");
    mkdirSync(remoteWork, { recursive: true });
    installFakeSsh(world, remoteHome);
    world.services.db
      .prepare("INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES ('dev-ssh', 'test-box', 'ssh', 'test-box', ?)")
      .run(PAIRED_AT);
    const command = `mkdir -p "$(dirname "$CLASSIFY_WORKER_PROGRESS")"
printf '%s\\n%s\\n' '# SSH Report' '- [x] one' > "$CLASSIFY_WORKER_PROGRESS"
printf '%s\\n' "$CLASSIFY_WORKER_PROGRESS" > progress-path.txt
sleep 2
echo ssh-ok`;
    const started = await startCommand(world, {
      id: "wrk-ssh",
      title: "SSH",
      command,
      folder: remoteWork,
      device: "dev-ssh",
      progressEverySeconds: 1,
    });
    expect(started).toMatchObject({ device: "dev-ssh", folder: remoteWork, status: "running" });
    const runId = runIdOf(started);
    expect(started.links?.logPath).toBe(`~/.maru/runs/${runId}/output.log`);
    const live = await until(
      () => read(world, "wrk-ssh"),
      (worker) => worker.status === "running" && worker.progress?.startsWith("# SSH Report") === true,
      "the ssh progress report",
    );
    expect(live.activity).toBe("SSH Report");
    const done = await until(() => read(world, "wrk-ssh"), (worker) => worker.status !== "running", "the ssh exit");
    expect(done).toMatchObject({ status: "done", capabilities: ["rerun"], links: { logPath: `~/.maru/runs/${runId}/output.log` } });
    expect(done.progress).toBe("# SSH Report\n- [x] one");
    const remoteRun = join(remoteHome, ".maru", "runs", runId);
    expect(readFileSync(join(remoteRun, "output.log"), "utf8")).toContain("ssh-ok");
    expect(readFileSync(join(remoteWork, "progress-path.txt"), "utf8").trim()).toBe(join(remoteWork, ".classify-progress.md"));
  }, TIMEOUT);
});

async function startCommand(
  world: TmuxWorld,
  input: {
    readonly id: string;
    readonly title: string;
    readonly command: string;
    readonly folder?: string;
    readonly device?: string;
    readonly progressFile?: string;
    readonly progressEverySeconds?: number;
  },
): Promise<Worker> {
  return await callMethod(world.daemon.socketPath, "worker.start", {
    id: input.id,
    bot: "bot-1",
    title: input.title,
    kind: "command",
    command: input.command,
    ...(input.folder === undefined ? {} : { folder: input.folder }),
    ...(input.device === undefined ? {} : { device: input.device }),
    ...(input.progressFile === undefined ? {} : { progressFile: input.progressFile }),
    ...(input.progressEverySeconds === undefined ? {} : { progressEverySeconds: input.progressEverySeconds }),
  });
}

async function read(world: TmuxWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

function runIdOf(worker: Worker): string {
  if (worker.tmux === null) throw new Error("no tmux target");
  return worker.tmux.slice(worker.tmux.lastIndexOf(":") + 1);
}

function workerWakes(world: TmuxWorld): string[] {
  return world.services.db
    .prepare("SELECT prompt FROM turns WHERE trigger = 'worker' ORDER BY rowid")
    .all()
    .map((row) => String(row["prompt"]));
}

async function refusal(attempt: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await attempt();
  } catch (error) {
    if (error instanceof DaemonError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected a refusal");
}

function installFakeSsh(world: TmuxWorld, remoteHome: string): void {
  const bin = (world.runEnv["PATH"] ?? "").split(":")[0] ?? "";
  const script = join(dirname(world.work), "fake-ssh.mjs");
  writeFileSync(
    script,
    `import { spawn } from "node:child_process";
const args = process.argv.slice(2);
const command = args.at(-1) ?? "";
const env = { ...process.env, HOME: ${JSON.stringify(remoteHome)}, SHELL: "/bin/sh" };
delete env.TMUX;
delete env.TMUX_PANE;
const shellArgs = command === "sh -s" ? ["-s"] : ["-c", command];
const child = spawn("sh", shellArgs, { env, stdio: ["pipe", "inherit", "inherit"] });
process.stdin.on("error", () => undefined);
process.stdin.pipe(child.stdin);
child.on("error", () => process.exit(1));
child.on("exit", (code) => process.exit(code ?? 1));
`,
    { mode: 0o755 },
  );
  const launcher = join(bin, "ssh");
  writeFileSync(launcher, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, { mode: 0o755 });
  chmodSync(launcher, 0o755);
}
