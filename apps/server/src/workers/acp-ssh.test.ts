import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { runEnvOf } from "../daemon/run-env.js";
import { putEnvSetting } from "../envsettings/env-settings.js";
import { systemPath } from "../test/system-path.test-util.js";
import { filesHolding } from "../test/files-holding.test-util.js";
import { ACP_RESTART_PROGRESS, watchAcpProgress } from "./acp-workers.js";
import { STALL_MS } from "./stall.js";
import { readWorker, settleWorker, startWorker } from "./workers.js";
import {
  bootCopilotWorld,
  closeCopilotWorlds,
  restartCopilotWorld,
  until,
  type CopilotWorld,
} from "./copilot-world.test-util.js";

const LIVE = ["steer", "stop", "rerun"];

const DUMMY_SSH = `import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const fake = process.env.CLASSIFY_FAKE_DIR ?? "";
const marks = process.env.ACP_FAKE_MARK ?? "";
const remoteHome = join(dirname(fake), "remote-home");
const args = process.argv.slice(2);
appendFileSync(join(fake, "ssh-argv"), args.join("\\n") + "\\n---\\n");
const command = args.at(-1) ?? "";
const tmuxDir = join(fake, "tmux");
const remoteEnv = {
  HOME: remoteHome,
  SHELL: join(remoteHome, "login-shell"),
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  CLASSIFY_FAKE_DIR: fake,
  ACP_FAKE_MARK: marks,
  TMUX_TMPDIR: tmuxDir,
  ...(process.env.ACP_FAKE_STREAM === undefined ? {} : { ACP_FAKE_STREAM: process.env.ACP_FAKE_STREAM }),
  ...(process.env.ACP_FAKE_ENV === undefined ? {} : { ACP_FAKE_ENV: process.env.ACP_FAKE_ENV }),
};

if (command === "sh -s") {
  const child = spawn("sh", ["-s"], { stdio: ["pipe", "inherit", "inherit"], env: remoteEnv });
  child.stdin.on("error", () => undefined);
  process.stdin.pipe(child.stdin);
  child.on("exit", (code) => process.exit(code ?? 1));
} else if (command.startsWith("kill ")) {
  appendFileSync(join(fake, "ssh-kill"), command + "\\n");
  const result = spawnSync("sh", ["-c", command], { env: remoteEnv });
  appendFileSync(join(fake, "ssh-kill-done"), command + "\\n");
  process.exit(result.status ?? 1);
} else {
  if (existsSync(join(fake, "ssh-down"))) {
    process.stderr.write("Connection timed out\\n");
    process.exit(255);
  }
  if (existsSync(join(fake, "ssh-drop"))) {
    process.stderr.write("Connection reset by peer\\n");
    process.exit(255);
  }
  if (existsSync(join(fake, "ssh-eof"))) {
    process.exit(0);
  }
  appendFileSync(join(fake, "ssh-pids"), String(process.pid) + "\\n");
  const child = spawn("sh", ["-c", command], { env: remoteEnv, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => undefined);
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  const timer = setInterval(() => {
    if (existsSync(join(fake, "ssh-down"))) {
      clearInterval(timer);
      process.stderr.write("Connection timed out\\n");
      child.kill("SIGKILL");
      process.exit(255);
    }
    if (existsSync(join(fake, "ssh-drop"))) {
      clearInterval(timer);
      process.stderr.write("Connection reset by peer\\n");
      child.kill("SIGKILL");
      process.exit(255);
    }
    if (existsSync(join(fake, "ssh-eof"))) {
      clearInterval(timer);
      child.kill("SIGKILL");
      process.exit(0);
    }
  }, 30);
  timer.unref();
  process.on("SIGTERM", () => {
    try {
      child.kill("SIGTERM");
    } catch {
      process.exit(143);
    }
  });
  child.on("exit", (code) => {
    process.exit(code ?? 1);
  });
}
`;

const tmuxDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmuxDirs.splice(0)) {
    spawnSync("tmux", ["-f", "/dev/null", "-u", "kill-server"], {
      env: runEnvOf({ ...process.env, TMUX_TMPDIR: dir }),
    });
  }
  await closeCopilotWorlds();
});

function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function installSsh(world: CopilotWorld, grok: boolean): void {
  const home = join(world.box, "remote-home");
  const loginBin = join(home, "login-bin");
  const nodeBin = join(home, ".nvm/versions/node/v24.0.0/bin");
  mkdirSync(loginBin, { recursive: true });
  mkdirSync(nodeBin, { recursive: true });
  writeFileSync(
    join(home, "login-shell"),
    `#!/bin/sh
echo welcome
printf 'CLASSIFY_PATH:%s\\n' "${systemPath()}:$HOME/login-bin"
exit 0
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(nodeBin, "node"),
    `#!/bin/sh
exec ${shQuote(process.execPath)} "$@"
`,
    { mode: 0o755 },
  );
  if (grok) {
    const agent = join(world.fakeDir, "fake-acp-agent.mjs");
    writeFileSync(
      join(loginBin, "grok"),
      `#!/bin/sh
echo "$0" > "$CLASSIFY_FAKE_DIR/grok-path"
printf %s "$PATH" > "$CLASSIFY_FAKE_DIR/agent-path"
echo "$@" >> "$CLASSIFY_FAKE_DIR/argv"
if [ "$1" = "agent" ] && [ "$2" = "stdio" ]; then
  exec node ${shQuote(agent)}
fi
echo unexpected >&2
exit 2
`,
      { mode: 0o755 },
    );
  }
  const tmuxDir = join(world.fakeDir, "tmux");
  mkdirSync(tmuxDir, { recursive: true });
  tmuxDirs.push(tmuxDir);
  const bin = (world.runEnv["PATH"] ?? "").split(":")[0] ?? "";
  const script = join(world.fakeDir, "ssh.mjs");
  writeFileSync(script, DUMMY_SSH);
  writeFileSync(
    join(bin, "ssh"),
    `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(script)} "$@"\n`,
    { mode: 0o755 },
  );
  chmodSync(script, 0o755);
  world.services.db
    .prepare(
      "INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES (?, ?, 'ssh', ?, ?)",
    )
    .run("dev-ssh", "test-box", "test-box", "2026-01-02T03:04:05.000Z");
}

async function read(world: CopilotWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", {
    bot: "bot-1",
  });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

function settled(
  world: CopilotWorld,
  id: string,
  done: (worker: Worker) => boolean,
  what: string,
): Promise<Worker> {
  return until(() => read(world, id), done, what);
}

async function transcript(
  world: CopilotWorld,
  id: string,
): Promise<readonly Message[]> {
  const worker = await read(world, id);
  if (worker.transcript === null) return [];
  return (
    await callMethod(world.daemon.socketPath, "conversation.read", {
      conversation: worker.transcript,
    })
  ).messages;
}

async function page(world: CopilotWorld, id: string) {
  const worker = await read(world, id);
  if (worker.transcript === null)
    return { messages: [] as Message[], turns: [] };
  return callMethod(world.daemon.socketPath, "conversation.read", {
    conversation: worker.transcript,
  });
}

function mark(world: CopilotWorld, name: string): string | null {
  const path = join(world.marks, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function tmuxWindows(dir: string): string {
  const listed = spawnSync(
    "tmux",
    [
      "-f",
      "/dev/null",
      "-u",
      "list-windows",
      "-t",
      "maru-runs",
      "-F",
      "#{window_name}",
    ],
    {
      env: runEnvOf({ ...process.env, TMUX_TMPDIR: dir }),
      encoding: "utf8",
    },
  );
  return listed.stdout;
}

function promptLog(world: CopilotWorld): string {
  const path = join(world.marks, "prompt-log");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function endLog(
  world: CopilotWorld,
  id: string,
  signal: string,
  detail: string,
): boolean {
  return world.logs.some(
    (line) =>
      line.includes(`"event":"worker-end"`) &&
      line.includes(`"worker":"${id}"`) &&
      line.includes(`"signal":"${signal}"`) &&
      line.includes(`"detail":"${detail}"`),
  );
}

function killSsh(world: CopilotWorld): void {
  const path = join(world.fakeDir, "ssh-pids");
  const pids = existsSync(path) ? readFileSync(path, "utf8").split("\n") : [];
  for (const pid of pids) {
    if (!/^[1-9][0-9]*$/.test(pid)) continue;
    try {
      process.kill(Number(pid), "SIGTERM");
    } catch {
      continue;
    }
  }
}

async function startSsh(
  world: CopilotWorld,
  id: string,
  prompt: string,
): Promise<void> {
  const folder = join(world.work, id);
  mkdirSync(folder, { recursive: true });
  await callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: id,
    kind: "local-agent",
    prompt,
    bot: "bot-1",
    engine: "grok",
    folder,
    device: "dev-ssh",
  });
}

function noticeCount(world: CopilotWorld, id: string): number {
  const value = world.services.db
    .prepare(
      "SELECT COUNT(*) AS n FROM events WHERE type = 'worker-notice' AND ref = ?",
    )
    .get(id)?.n;
  return typeof value === "number" ? value : 0;
}

describe("ACP Workers on an ssh device", () => {
  it("lends an env setting named with --env to the remote agent and leaves it in no remote file", async () => {
    const value = "test-lent-canary-8b3f-27ac";
    const world = await bootCopilotWorld(false, "hang", "grok", {
      ACP_FAKE_ENV: "TEST_TOKEN",
    });
    installSsh(world, true);
    expect(
      (
        await run(["unlock"], {
          ...world.cli,
          stdinText: "passphrase-canary-0d9e-61f3",
        })
      ).exitCode,
    ).toBe(0);
    await putEnvSetting(
      world.services.db,
      world.services.secrets,
      "TEST_TOKEN",
      "bot-1",
      value,
      new Date().toISOString(),
    );
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-ssh-env",
      title: "Lent over ssh",
      kind: "local-agent",
      prompt: "TOOL please",
      bot: "bot-1",
      engine: "grok",
      folder: world.work,
      device: "dev-ssh",
      env: ["TEST_TOKEN"],
    });
    await until(
      () => mark(world, "env"),
      (seen) => seen !== null,
      "the remote agent to read its environment",
    );
    expect(mark(world, "env")).toBe(value);
    expect(world.services.db.prepare("SELECT count(*) AS n FROM worker_tokens").get()).toEqual({ n: 0 });
    const done = await settled(
      world,
      "wrk-ssh-env",
      (worker) => worker.status === "done",
      "the turn to end",
    );
    expect(
      JSON.stringify([
        done,
        await transcript(world, "wrk-ssh-env"),
        world.logs,
      ]),
    ).not.toContain(value);
    expect(
      JSON.stringify(world.services.db.prepare("SELECT * FROM workers").all()),
    ).not.toContain(value);
    expect(filesHolding(join(world.box, "remote-home"), value)).toEqual([]);
  }, 60_000);

  it("runs grok over ssh, stores the transcript, and steers, stops, and reruns", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok");
    installSsh(world, true);
    const result = await run(
      [
        "worker",
        "start",
        "--bot",
        "bot-1",
        "--title",
        "Grok on ssh",
        "--kind",
        "local-agent",
        "--prompt",
        "TOOL please",
        "--engine",
        "grok",
        "--folder",
        world.work,
        "--device",
        "test-box",
        "--id",
        "wrk-ssh",
      ],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    const started = await read(world, "wrk-ssh");
    expect(started).toMatchObject({
      engine: "grok",
      device: "dev-ssh",
      folder: world.work,
      tmux: null,
      capabilities: LIVE,
    });
    expect(readFileSync(join(world.fakeDir, "ssh-argv"), "utf8")).toContain(
      "BatchMode=yes",
    );
    expect(readFileSync(join(world.fakeDir, "grok-path"), "utf8")).toContain(
      "login-bin",
    );
    expect(
      readFileSync(join(world.fakeDir, "agent-path"), "utf8").split(":"),
    ).toContain(
      join(world.box, "remote-home", ".nvm/versions/node/v24.0.0/bin"),
    );
    expect(mark(world, "cwd")).toBe(world.work);

    const done = await settled(
      world,
      "wrk-ssh",
      (worker) => worker.status === "done",
      "the first turn to end",
    );
    const rows = await until(
      () => transcript(world, "wrk-ssh"),
      (messages) => messages.length === 4,
      "the transcript rows",
    );
    expect(rows.map((message) => message.kind)).toEqual([
      "user",
      "assistant",
      "step",
      "assistant",
    ]);
    expect(rows[0]).toMatchObject({ kind: "user", text: "TOOL please" });
    expect(rows[3]).toMatchObject({ kind: "assistant", text: "done" });
    expect(done.capabilities).toEqual(LIVE);

    await callMethod(world.daemon.socketPath, "worker.steer", {
      id: "wrk-ssh",
      key: "k-steer-1",
      text: "SLOW",
    });
    expect((await read(world, "wrk-ssh")).status).toBe("running");
    await until(
      () => mark(world, "prompts"),
      (value) => value === "2",
      "the steer to reach the agent",
    );

    const pid = mark(world, "pid") ?? "";
    await callMethod(world.daemon.socketPath, "worker.stop", {
      id: "wrk-ssh",
      key: "k-stop-1",
    });
    const cancelled = await settled(
      world,
      "wrk-ssh",
      (worker) => worker.status === "cancelled",
      "the stop",
    );
    expect(cancelled.capabilities).toEqual(["rerun"]);
    const killed = existsSync(join(world.fakeDir, "ssh-kill-done"))
      ? readFileSync(join(world.fakeDir, "ssh-kill-done"), "utf8")
      : "";
    expect(killed).toContain(`kill -TERM -${pid}`);
    expect(killed).toContain("kill-window");
    expect(spawnSync("kill", ["-0", pid]).status).not.toBe(0);
    expect(tmuxWindows(join(world.fakeDir, "tmux"))).not.toContain(
      "acp-wrk-ssh",
    );

    const rerun = await callMethod(world.daemon.socketPath, "worker.rerun", {
      id: "wrk-ssh",
      key: "k-rerun-1",
    });
    expect(rerun).toMatchObject({
      status: "running",
      progress: null,
      device: "dev-ssh",
      capabilities: LIVE,
    });
    expect(
      (
        await settled(
          world,
          "wrk-ssh",
          (worker) => worker.status === "done",
          "the rerun to end",
        )
      ).capabilities,
    ).toEqual(LIVE);
  }, 60_000);

  it("marks an ssh ACP Worker stale after ten quiet minutes and wakes its owner bot", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok");
    installSsh(world, true);
    await startSsh(world, "wrk-quiet", "SLOW");
    await until(
      () => mark(world, "prompts"),
      (value) => value === "1",
      "the prompt to reach the agent",
    );
    await until(
      () => transcript(world, "wrk-quiet"),
      (rows) => rows.some((row) => row.kind === "user"),
      "the prompt row",
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    const worker = await read(world, "wrk-quiet");
    expect(worker.device).toBe("dev-ssh");
    const status = (): string | undefined =>
      readWorker(world.services.db, "wrk-quiet")?.status;
    const wakes = (): number =>
      Number(
        world.services.db
          .prepare(
            "SELECT COUNT(*) AS n FROM turns WHERE conversation_id = ? AND trigger = 'worker'",
          )
          .get(worker.conversation)?.["n"],
      );
    let at = Date.now();
    const host = { ...world.services, now: () => new Date(at) };
    watchAcpProgress(host);
    at += STALL_MS / 2;
    watchAcpProgress(host);
    expect(status()).toBe("running");
    expect(wakes()).toBe(0);
    at += STALL_MS;
    watchAcpProgress(host);
    expect(status()).toBe("stale");
    expect(wakes()).toBe(1);
    expect(noticeCount(world, "wrk-quiet")).toBe(0);
    watchAcpProgress(host);
    expect(wakes()).toBe(1);
    at += 1000;
    settleWorker(host, "wrk-quiet", { progress: "reading the notes" });
    watchAcpProgress(host);
    expect(status()).toBe("running");
  }, 30_000);

  it("moves running and stale ssh ACP Workers out of running when the daemon restarts", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok");
    installSsh(world, true);
    for (const id of ["wrk-restart", "wrk-restart-stale"]) {
      await startSsh(world, id, "SLOW");
      await until(
        () => transcript(world, id),
        (rows) => rows.some((row) => row.kind === "user"),
        `the prompt row of ${id}`,
      );
    }
    let at = Date.now();
    const host = { ...world.services, now: () => new Date(at) };
    watchAcpProgress(host);
    at += STALL_MS;
    settleWorker(host, "wrk-restart", { progress: "still moving" });
    watchAcpProgress(host);
    expect(readWorker(world.services.db, "wrk-restart")?.status).toBe(
      "running",
    );
    expect(readWorker(world.services.db, "wrk-restart-stale")?.status).toBe(
      "stale",
    );
    await restartCopilotWorld(world);
    for (const id of ["wrk-restart", "wrk-restart-stale"]) {
      await settled(
        world,
        id,
        (worker) => worker.progress === ACP_RESTART_PROGRESS,
        `the restart progress of ${id}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (const id of ["wrk-restart", "wrk-restart-stale"]) {
      expect(readWorker(world.services.db, id)).toMatchObject({
        device: "dev-ssh",
        status: "done",
        capabilities: ["rerun"],
        progress: ACP_RESTART_PROGRESS,
      });
    }
  }, 60_000);

  it("settles pre-stuck ACP and SDK Workers without stop capability on daemon restart", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok");
    installSsh(world, true);
    world.services.db
      .prepare(
        "INSERT INTO devices (id, name, kind, paired_at) VALUES (?, ?, 'joined', ?)",
      )
      .run("dev-joined", "Joined", "2026-01-02T03:04:05.000Z");
    const seed = (
      id: string,
      engine: string,
      device: string,
      status: Worker["status"],
      capabilities: Worker["capabilities"],
      progress: string | null,
    ): Worker => {
      startWorker(
        world.services,
        { kind: "local" },
        {
          id,
          title: id,
          kind: "local-agent",
          prompt: "SLOW",
          bot: "bot-1",
          engine,
          folder: world.work,
        },
      );
      return settleWorker(world.services, id, {
        device,
        tmux: null,
        status,
        capabilities,
        progress,
      });
    };
    seed(
      "wrk-stuck-running",
      "grok",
      "dev-ssh",
      "running",
      ["rerun"],
      ACP_RESTART_PROGRESS,
    );
    seed(
      "wrk-stuck-stale",
      "grok",
      "dev-ssh",
      "stale",
      ["rerun"],
      ACP_RESTART_PROGRESS,
    );
    seed(
      "wrk-stuck-sdk",
      "claude-sdk",
      world.primary,
      "stale",
      ["rerun"],
      ACP_RESTART_PROGRESS,
    );
    seed(
      "wrk-idle-done",
      "grok",
      "dev-ssh",
      "done",
      ["steer", "stop", "rerun"],
      null,
    );
    const alreadyDone = seed(
      "wrk-already-done",
      "grok",
      "dev-ssh",
      "done",
      ["rerun"],
      "finished earlier",
    );
    const joinedOffline = seed(
      "wrk-joined-offline",
      "grok",
      "dev-joined",
      "needs-input",
      [],
      "the device Joined is offline",
    );

    await restartCopilotWorld(world);
    for (const id of [
      "wrk-stuck-running",
      "wrk-stuck-stale",
      "wrk-stuck-sdk",
    ]) {
      await settled(
        world,
        id,
        (worker) => worker.status === "done",
        `${id} to settle to done`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));

    for (const id of [
      "wrk-stuck-running",
      "wrk-stuck-stale",
      "wrk-stuck-sdk",
      "wrk-idle-done",
    ]) {
      expect(readWorker(world.services.db, id)).toMatchObject({
        status: "done",
        capabilities: ["rerun"],
        progress: ACP_RESTART_PROGRESS,
      });
    }
    expect(readWorker(world.services.db, "wrk-already-done")).toMatchObject({
      status: "done",
      capabilities: ["rerun"],
      progress: "finished earlier",
      updatedAt: alreadyDone.updatedAt,
    });
    expect(readWorker(world.services.db, "wrk-joined-offline")).toMatchObject({
      status: "needs-input",
      capabilities: [],
      progress: "the device Joined is offline",
      updatedAt: joinedOffline.updatedAt,
    });
  }, 60_000);

  it("keeps a running worker across an ssh drop and leaves a finished one unchanged", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok", {
      CLASSIFY_ACP_RECONNECT_MIN_MS: "400",
      CLASSIFY_ACP_RECONNECT_MAX_MS: "800",
    });
    installSsh(world, true);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-done",
      title: "Finished",
      kind: "local-agent",
      prompt: "say hello",
      bot: "bot-1",
      engine: "grok",
      folder: world.work,
      device: "dev-ssh",
    });
    const finished = await settled(
      world,
      "wrk-done",
      (worker) => worker.status === "done",
      "the finished worker",
    );
    const updatedAt = finished.updatedAt;
    const notices = noticeCount(world, "wrk-done");
    rmSync(join(world.marks, "prompts"), { force: true });
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-drop",
      title: "Dropped",
      kind: "local-agent",
      prompt: "SLOW",
      bot: "bot-1",
      engine: "grok",
      folder: world.work,
      device: "dev-ssh",
    });
    await until(
      () => mark(world, "prompts"),
      (value) => value === "1",
      "the slow prompt to reach the agent",
    );
    const pid = mark(world, "pid") ?? "";
    writeFileSync(join(world.fakeDir, "ssh-drop"), "");
    const reconnecting = await settled(
      world,
      "wrk-drop",
      (worker) =>
        worker.status === "running" &&
        worker.progress === "reconnecting to test-box…",
      "the reconnecting progress",
    );
    expect(reconnecting.capabilities).toEqual(LIVE);
    const same = await read(world, "wrk-done");
    expect(same.status).toBe("done");
    expect(same.updatedAt).toBe(updatedAt);
    expect(noticeCount(world, "wrk-done")).toBe(notices);
    expect(spawnSync("kill", ["-0", pid]).status).toBe(0);
    rmSync(join(world.fakeDir, "ssh-drop"), { force: true });
    await settled(
      world,
      "wrk-drop",
      (worker) => worker.status === "running" && worker.progress === null,
      "the bridge to return",
    );
    await callMethod(world.daemon.socketPath, "worker.steer", {
      id: "wrk-drop",
      key: "k-next",
      text: "next",
    });
    await settled(
      world,
      "wrk-drop",
      (worker) => worker.status === "done",
      "the steered turn to end",
    );
    const rows = await transcript(world, "wrk-drop");
    const users = rows
      .filter((message) => message.kind === "user")
      .map((message) => message.text);
    const assistants = rows
      .filter((message) => message.kind === "assistant")
      .map((message) => message.text);
    expect(users.filter((text) => text === "SLOW")).toHaveLength(1);
    expect(users.filter((text) => text === "next")).toHaveLength(1);
    expect(assistants.join("\n")).toContain("waiting");
    expect(assistants.filter((text) => text.includes("done"))).toHaveLength(1);
    expect(assistants.join("\n").split("working waiting").length - 1).toBe(1);
    expect(await read(world, "wrk-done")).toMatchObject({
      status: "done",
      updatedAt,
      progress: finished.progress,
    });
    expect(noticeCount(world, "wrk-done")).toBe(notices);
  }, 60_000);

  it("ends the worker failed when the device stays unreachable", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok", {
      CLASSIFY_ACP_RECONNECT_MIN_MS: "50",
      CLASSIFY_ACP_RECONNECT_MAX_MS: "100",
      CLASSIFY_ACP_RECONNECT_LIMIT_MS: "400",
    });
    installSsh(world, true);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-down",
      title: "Unreachable",
      kind: "local-agent",
      prompt: "SLOW",
      bot: "bot-1",
      engine: "grok",
      folder: world.work,
      device: "dev-ssh",
    });
    await until(
      () => mark(world, "prompts"),
      (value) => value === "1",
      "the prompt to reach the agent",
    );
    writeFileSync(join(world.fakeDir, "ssh-down"), "");
    const failed = await settled(
      world,
      "wrk-down",
      (worker) => worker.status === "failed",
      "the unreachable device",
    );
    expect(failed.progress).toBe(
      "ssh to test-box failed: Connection timed out.",
    );
    expect(
      endLog(world, "wrk-down", "transport-close", "transport-close"),
    ).toBe(true);
  }, 30_000);

  it("keeps three workers running when ssh is killed and lets them continue", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok", {
      CLASSIFY_ACP_RECONNECT_MIN_MS: "300",
      CLASSIFY_ACP_RECONNECT_MAX_MS: "600",
    });
    installSsh(world, true);
    const ids = ["wrk-a", "wrk-b", "wrk-c"] as const;
    const prompts = ["SLOW one", "SLOW two", "SLOW three"] as const;
    for (const [index, id] of ids.entries()) {
      const prompt = prompts[index] ?? id;
      await startSsh(world, id, prompt);
      await until(
        () => promptLog(world),
        (text) => text.includes(prompt),
        `${id} to reach the agent`,
      );
    }
    killSsh(world);
    const reconnecting = new Set<string>();
    await until(
      async () => {
        const rows = await Promise.all(
          ids.map(async (id) => ({ id, worker: await read(world, id) })),
        );
        for (const row of rows) {
          if (
            row.worker.status === "running" &&
            row.worker.progress === "reconnecting to test-box…"
          )
            reconnecting.add(row.id);
        }
        return rows.map((row) => ({
          id: row.id,
          status: row.worker.status,
          progress: row.worker.progress,
          saw: reconnecting.has(row.id),
        }));
      },
      (rows) => rows.every((row) => row.status === "running" && row.saw),
      "all three workers to reconnect",
    );
    await until(
      async () => Promise.all(ids.map((id) => read(world, id))),
      (workers) =>
        workers.every(
          (worker) => worker.status === "running" && worker.progress === null,
        ),
      "all three bridges to return",
    );
    for (const id of ids) {
      expect(
        world.logs.some(
          (line) =>
            line.includes(`"event":"worker-end"`) &&
            line.includes(`"worker":"${id}"`),
        ),
      ).toBe(false);
      await callMethod(world.daemon.socketPath, "worker.steer", {
        id,
        key: `k-${id}`,
        text: `next ${id}`,
      });
    }
    for (const [index, id] of ids.entries()) {
      const prompt = prompts[index] ?? id;
      await settled(
        world,
        id,
        (worker) => worker.status === "done",
        `${id} to finish after the steer`,
      );
      const rows = await transcript(world, id);
      const users = rows
        .filter((message) => message.kind === "user")
        .map((message) => message.text);
      expect(users.filter((text) => text === prompt)).toHaveLength(1);
      expect(users.filter((text) => text === `next ${id}`)).toHaveLength(1);
      expect(endLog(world, id, "turn-end", "prompt")).toBe(true);
    }
  }, 90_000);

  it("fails a worker whose agent exits before the turn ends", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok");
    installSsh(world, true);
    await startSsh(world, "wrk-exit", "EXIT0");
    const failed = await settled(
      world,
      "wrk-exit",
      (worker) => worker.status === "failed",
      "the agent exit",
    );
    expect(failed.progress).toBe("Grok Build exited with code 0");
    expect(endLog(world, "wrk-exit", "agent-exit", "0")).toBe(true);
  }, 30_000);

  it("logs relay-eof when the bridge ends without an agent exit", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok", {
      CLASSIFY_ACP_RECONNECT_MIN_MS: "50",
      CLASSIFY_ACP_RECONNECT_MAX_MS: "100",
      CLASSIFY_ACP_RECONNECT_LIMIT_MS: "400",
    });
    installSsh(world, true);
    await startSsh(world, "wrk-eof", "SLOW");
    await until(
      () => promptLog(world),
      (text) => text.includes("SLOW"),
      "the prompt to reach the agent",
    );
    writeFileSync(join(world.fakeDir, "ssh-eof"), "");
    const failed = await settled(
      world,
      "wrk-eof",
      (worker) => worker.status === "failed",
      "the relay end",
    );
    expect(failed.progress).toBe("the ssh connection to test-box dropped");
    expect(endLog(world, "wrk-eof", "relay-eof", "relay-eof")).toBe(true);
  }, 30_000);

  it("reports a CLI the ssh device does not have", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok");
    installSsh(world, false);
    const absent = await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-absent",
      title: "Absent",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "grok",
      folder: world.work,
      device: "dev-ssh",
    });
    expect(absent).toMatchObject({
      status: "failed",
      progress: "Grok Build is not installed on the device test-box",
    });
  }, 30_000);

  it("streams the reply before it ends and stores one assistant row", async () => {
    const world = await bootCopilotWorld(false, "hang", "grok", {
      ACP_FAKE_STREAM: "20",
    });
    installSsh(world, true);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-stream",
      title: "Stream",
      kind: "local-agent",
      prompt: "say hello",
      bot: "bot-1",
      engine: "grok",
      folder: world.work,
      device: "dev-ssh",
    });
    const live = await until(
      async () => {
        const read = await page(world, "wrk-stream");
        const assistants = read.messages.filter(
          (message) => message.kind === "assistant",
        );
        const partial =
          read.turns.find((turn) => turn.state === "running")?.partial?.text ??
          "";
        const deltaCount = world.frames.filter(
          (frame) => frame.event === "message.delta",
        ).length;
        return { assistants: assistants.length, partial, deltaCount };
      },
      (state) =>
        state.deltaCount > 0 &&
        state.assistants === 0 &&
        state.partial.length > 0,
      "a live delta and the text so far",
    );
    const done = await until(
      () => page(world, "wrk-stream"),
      (read) =>
        read.messages.some(
          (message) =>
            message.kind === "assistant" &&
            message.text.includes("c19") &&
            message.text.includes("done"),
        ),
      "the stored assistant row",
    );
    const texts = done.messages.flatMap((message) =>
      message.kind === "assistant" ? [message.text] : [],
    );
    expect(texts).toHaveLength(1);
    expect(texts[0]?.startsWith(live.partial)).toBe(true);
    expect(texts[0]).toContain("c0 ");
    const row = world.services.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'message.delta'")
      .get();
    expect(Number(row && typeof row === "object" ? row["n"] : 0)).toBe(0);
  }, 60_000);
});
