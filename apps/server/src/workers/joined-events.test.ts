import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { Params } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { openDatabase } from "../db/database.js";
import { dataPaths } from "../daemon/paths.js";
import { runEnvOf } from "../daemon/run-env.js";
import { tempHome } from "../daemon/temp-home.test-util.js";
import { deviceAsks } from "../join/ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import { readWorkerEvents } from "../join/worker-events.js";
import { readWorker, settleWorker, startWorker } from "../workers/workers.js";
import { devicesWithRunningWorker, pullWorkerEvents, readWorkerCursor } from "./joined-events.js";
import { AGENT_SCRIPT, bootTmuxWorld, closeTmuxWorlds, killTestTmux, registerTestTmuxDir, tmuxWindows, until, type TmuxWorld } from "./tmux-world.test-util.js";
import { roomyReading } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";

interface Joined {
  readonly device: string;
  readonly dataDir: string;
  readonly home: string;
  readonly work: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly daemon: JoinedDaemon;
}

const daemons: JoinedDaemon[] = [];
const tmuxEnvs: NodeJS.ProcessEnv[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
  for (const env of tmuxEnvs.splice(0)) killTestTmux(env);
  await closeTmuxWorlds();
});

function fastTimer(run: () => void): () => void {
  const timer = setInterval(run, 100);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}

async function pairJoined(world: TmuxWorld): Promise<Joined> {
  const { home, dataDir } = tempHome();
  const work = join(home, "work");
  const bin = join(home, "bin");
  const tmuxDir = join(home, "tmux");
  for (const dir of [work, bin, tmuxDir]) mkdirSync(dir, { recursive: true });
  registerTestTmuxDir(tmuxDir);
  writeFileSync(join(bin, "claude"), AGENT_SCRIPT);
  chmodSync(join(bin, "claude"), 0o755);
  const runEnv = runEnvOf({ ...process.env, HOME: home, PATH: `${bin}${delimiter}${systemPath()}`, TMUX_TMPDIR: tmuxDir });
  const issued = await callMethod(world.daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const daemon = await startJoinedDaemon({
    dataDir,
    readCapacity: roomyReading,
    home,
    port: 0,
    join: `http://127.0.0.1:${String(world.daemon.port)}`,
    code: issued.code,
    retryMs: 20,
    stderr: () => undefined,
    runEnv,
    watchTimer: (run) => fastTimer(run),
  });
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  daemons.push(daemon);
  tmuxEnvs.push(runEnv);
  await until(() => deviceAsks(world.services.db).online(device), (online) => online, "the joined device to connect");
  await until(
    async () => (await callMethod(world.daemon.socketPath, "agent.list", {})).agents,
    (agents) => agents.some((agent) => agent.device === device && agent.name === "claude"),
    "the joined device to report its agent",
  );
  await callMethod(world.daemon.socketPath, "agent.connect", { device, name: "claude", key: randomUUID() });
  return { device, dataDir, home, work, runEnv, daemon };
}

async function restartJoined(joined: Joined, world: TmuxWorld): Promise<JoinedDaemon> {
  const daemon = await startJoinedDaemon({
    dataDir: joined.dataDir,
    readCapacity: roomyReading,
    home: joined.home,
    port: 0,
    join: `http://127.0.0.1:${String(world.daemon.port)}`,
    retryMs: 20,
    stderr: () => undefined,
    runEnv: joined.runEnv,
    watchTimer: (run) => fastTimer(run),
  });
  daemons.push(daemon);
  return daemon;
}

function quitWindow(env: NodeJS.ProcessEnv, tmux: string): void {
  const [session = "", window = ""] = tmux.split(":");
  const socket = session.startsWith("maru-w-") ? ["-L", session] : [];
  execFileSync("tmux", ["-u", ...socket, "send-keys", "-t", `=${session}:=${window}`, "quit", "Enter"], {
    env,
    timeout: 5_000,
    stdio: "ignore",
  });
}

function tmuxScreen(env: NodeJS.ProcessEnv, tmux: string): string {
  const [session = "", window = ""] = tmux.split(":");
  const socket = session.startsWith("maru-w-") ? ["-L", session] : [];
  return execFileSync("tmux", ["-u", ...socket, "capture-pane", "-p", "-t", `=${session}:=${window}`], { env, timeout: 5_000, encoding: "utf8" });
}

const BYPASS_SCRIPT = `#!/bin/sh
case " $* " in *" --version "*) echo 1.0.0; exit 0 ;; *" --dangerously-skip-permissions "*) ;; *) exit 3 ;; esac
printf ' WARNING: Claude Code running in Bypass Permissions mode\\n ❯ 1. No, exit\\n   2. Yes, I accept\\n Enter to confirm\\n'
IFS= read -r answer
printf '%s\\n' "$answer" > bypass.log
printf '\\033[2J\\033[Hready\\n'
while IFS= read -r line; do :; done
`;

const TRUST_THEN_BYPASS_SCRIPT = `#!/bin/sh
case " $* " in *" --version "*) echo 1.0.0; exit 0 ;; esac
printf ' Quick safety check: Is this a project you created or one you trust?\\n ❯ No, exit\\n   Yes, I trust this folder\\n'
IFS= read -r answer
printf 'trust %s\\n' "$answer" >> answers.log
printf '\\033[2J\\033[H WARNING: Claude Code running in Bypass Permissions mode\\n ❯ 1. No, exit\\n   2. Yes, I accept\\n'
IFS= read -r answer
printf 'bypass %s\\n' "$answer" >> answers.log
printf '\\033[2J\\033[Hready\\n'
while IFS= read -r line; do :; done
`;

const QUESTION_SCRIPT = `#!/bin/sh
case " $* " in *" --version "*) echo 1.0.0; exit 0 ;; esac
printf ' Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'
IFS= read -r answer
printf '\\033[2J\\033[Hready\\n'
while IFS= read -r line; do :; done
`;

function deviceDb(joined: Joined): DatabaseSync {
  return openDatabase(dataPaths(joined.dataDir).databasePath);
}

const startParams = (joined: Joined, id: string): Params<"worker.start"> => ({
  id,
  title: "Far",
  kind: "local-agent",
  prompt: "Say hello",
  bot: "bot-1",
  engine: "claude",
  folder: joined.work,
  device: joined.device,
});

describe("the primary applies a joined device's Worker events", () => {
  it("ends the Worker when the run on the device ends, with no client call", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    const started = await callMethod(world.daemon.socketPath, "worker.start", startParams(joined, "wrk-far"));
    expect(started.status).toBe("running");
    const tmux = started.tmux ?? "";

    quitWindow(joined.runEnv, tmux);

    const settled = await until(
      () => readWorker(world.services.db, "wrk-far"),
      (worker) => worker?.status === "done",
      "the primary to apply the run end",
    );
    expect(settled).toMatchObject({ status: "done", device: joined.device, tmux, capabilities: ["rerun"] });
    await until(
      () => {
        const db = deviceDb(joined);
        try {
          return readWorkerEvents(db, null, 50).length;
        } finally {
          db.close();
        }
      },
      (count) => count === 0,
      "the device outbox to empty",
    );
  }, 60_000);

  it("accepts Claude Code's Bypass Permissions warning on the device and keeps the Worker running", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    writeFileSync(join(joined.home, "bin", "claude"), BYPASS_SCRIPT, { mode: 0o755 });
    const started = await callMethod(world.daemon.socketPath, "worker.start", startParams(joined, "wrk-bypass"));
    expect(started.status).toBe("running");
    const log = join(joined.work, "bypass.log");
    const answer = await until(
      () => (existsSync(log) ? readFileSync(log, "utf8") : ""),
      (text) => text !== "",
      "the device to answer the warning",
    );
    expect(answer).toContain("[B");
    await until(() => tmuxScreen(joined.runEnv, started.tmux ?? ""), (screen) => screen.includes("ready"), "the CLI to move on");
    await pullWorkerEvents(world.services, joined.device);
    expect(readWorker(world.services.db, "wrk-bypass")).toMatchObject({ status: "running", progress: null, tmux: started.tmux });
  }, 60_000);

  it("answers two different screens in a row on the device", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    writeFileSync(join(joined.home, "bin", "claude"), TRUST_THEN_BYPASS_SCRIPT, { mode: 0o755 });
    const started = await callMethod(world.daemon.socketPath, "worker.start", startParams(joined, "wrk-two"));
    const log = join(joined.work, "answers.log");
    await until(
      () => (existsSync(log) ? readFileSync(log, "utf8") : ""),
      (text) => text.includes("bypass"),
      "the device to answer both screens",
    );
    await until(() => tmuxScreen(joined.runEnv, started.tmux ?? ""), (screen) => screen.includes("ready"), "the CLI to move on");
    await pullWorkerEvents(world.services, joined.device);
    expect(readWorker(world.services.db, "wrk-two")).toMatchObject({ status: "running", progress: null });
  }, 60_000);

  it("reports a permission question on the device as needs-input and clears it when the screen moves on", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    writeFileSync(join(joined.home, "bin", "claude"), QUESTION_SCRIPT, { mode: 0o755 });
    const started = await callMethod(world.daemon.socketPath, "worker.start", startParams(joined, "wrk-ask"));
    const tmux = started.tmux ?? "";
    const asked = await until(
      () => readWorker(world.services.db, "wrk-ask"),
      (worker) => worker?.status === "needs-input",
      "the primary to show the question",
    );
    expect(asked?.progress).toBe("Claude Code asks for permission. Open the terminal and answer it.");
    quitWindow(joined.runEnv, tmux);
    const cleared = await until(
      () => readWorker(world.services.db, "wrk-ask"),
      (worker) => worker?.status === "running",
      "the primary to clear the question",
    );
    expect(cleared).toMatchObject({ status: "running", progress: null });
  }, 60_000);

  it("applies the same event twice to the row once", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    const started = await callMethod(world.daemon.socketPath, "worker.start", startParams(joined, "wrk-once"));
    const tmux = started.tmux ?? "";
    quitWindow(joined.runEnv, tmux);
    await until(
      () => readWorker(world.services.db, "wrk-once"),
      (worker) => worker?.status === "done",
      "the primary to apply the run end",
    );

    const before = "2026-01-01T00:00:00.000Z";
    world.services.db
      .prepare("UPDATE workers SET status = 'running', capabilities = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(["steer", "stop", "rerun"]), before, "wrk-once");
    const event = { id: 9_000, worker: "wrk-once", tmux, time: "2026-01-02T03:04:05.000Z", run: "succeeded", turnEnded: false };
    const write = (): void => {
      const db = deviceDb(joined);
      try {
        db.prepare("DELETE FROM worker_outbox WHERE id = ?").run(event.id);
        db.prepare("INSERT INTO worker_outbox (id, worker, tmux, time, run, turn_ended) VALUES (?, ?, ?, ?, ?, ?)").run(
          event.id,
          event.worker,
          event.tmux,
          event.time,
          event.run,
          0,
        );
      } finally {
        db.close();
      }
    };

    world.services.db.prepare("DELETE FROM device_cursors WHERE device = ?").run(joined.device);
    world.services.db.prepare("INSERT INTO device_cursors (device, worker_event) VALUES (?, ?)").run(joined.device, event.id);
    write();
    await pullWorkerEvents(world.services, joined.device);
    expect(readWorker(world.services.db, "wrk-once")?.status).toBe("running");
    expect(readWorkerCursor(world.services.db, joined.device)).toBe(event.id);

    world.services.db.prepare("DELETE FROM device_cursors WHERE device = ?").run(joined.device);
    write();
    await pullWorkerEvents(world.services, joined.device);
    const once = readWorker(world.services.db, "wrk-once");
    expect(once).toMatchObject({ status: "done", capabilities: ["rerun"] });
    expect(once?.updatedAt).not.toBe(before);

    world.services.db.prepare("DELETE FROM device_cursors WHERE device = ?").run(joined.device);
    write();
    await pullWorkerEvents(world.services, joined.device);
    expect(readWorker(world.services.db, "wrk-once")?.updatedAt).toBe(once?.updatedAt);
  }, 60_000);

  it("catches up after the device goes offline while its run ends", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    const started = await callMethod(world.daemon.socketPath, "worker.start", startParams(joined, "wrk-cut"));
    const tmux = started.tmux ?? "";
    expect(tmuxWindows(joined.runEnv)).toContain(tmux);

    daemons.splice(daemons.indexOf(joined.daemon), 1);
    await joined.daemon.close();
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => !online, "the joined device to drop");

    quitWindow(joined.runEnv, tmux);
    await until(() => tmuxWindows(joined.runEnv), (list) => !list.includes(tmux), "the run window to close");
    expect(readWorker(world.services.db, "wrk-cut")?.status).toBe("running");

    await restartJoined(joined, world);
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => online, "the joined device to reconnect");
    const settled = await until(
      () => readWorker(world.services.db, "wrk-cut"),
      (worker) => worker?.status === "done",
      "the primary to catch up after the reconnect",
    );
    expect(settled).toMatchObject({ status: "done", tmux, capabilities: ["rerun"] });
    await until(
      () => {
        const db = deviceDb(joined);
        try {
          return readWorkerEvents(db, null, 50).length;
        } finally {
          db.close();
        }
      },
      (count) => count === 0,
      "the device outbox to empty",
    );
  }, 90_000);

  it("keeps polling a joined device with a stale worker even without stop capability", async () => {
    const world = await bootTmuxWorld();
    world.services.db
      .prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES (?, ?, 'joined', ?)")
      .run("dev-stale", "StaleBox", "2026-01-02T03:04:05.000Z");
    startWorker(
      world.services,
      { kind: "local" },
      { id: "wrk-joined-stale", title: "Stale", kind: "local-agent", prompt: "SLOW", bot: "bot-1", engine: "grok", folder: world.work },
    );
    settleWorker(world.services, "wrk-joined-stale", { device: "dev-stale", tmux: "acp-stale", status: "stale", capabilities: ["rerun"] });
    expect(devicesWithRunningWorker(world.services.db)).toEqual(["dev-stale"]);
    settleWorker(world.services, "wrk-joined-stale", { status: "done", capabilities: ["rerun"] });
    expect(devicesWithRunningWorker(world.services.db)).toEqual([]);
  }, 30_000);
});
