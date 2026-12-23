import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { run } from "../cli/run.js";
import { callMethod } from "../cli/client.js";
import { openDatabase, type StoredEvent } from "../db/database.js";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { runEnvOf } from "../daemon/run-env.js";
import { DaemonError } from "../daemon/errors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { Hub } from "../protocol/hub.js";
import { renderEvent } from "../protocol/events.js";
import { systemPath } from "../test/system-path.test-util.js";

const PROMPT = "Please say hello now extra";
const CALL_TIMEOUT_MS = 60_000;

const running: RunningDaemon[] = [];
const scratch: string[] = [];
const tmuxEnvs: NodeJS.ProcessEnv[] = [];
const turns: string[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const env of tmuxEnvs.splice(0)) killTmux(env);
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

describe("runs", () => {
  it("starts one run on the primary, stops it once, and renders it after restart", async () => {
    const { home, dataDir } = tempHome();
    const box = mkdtempSync(join(tmpdir(), "test-box-"));
    scratch.push(box);
    const work = join(box, "work");
    const bin = join(box, "bin");
    const tmuxDir = join(box, "tmux");
    mkdirSync(work, { recursive: true });
    mkdirSync(tmuxDir, { recursive: true });
    writeExecutable(join(bin, "claude"), "#!/bin/sh\nsleep 30\n");
    const runEnv = runEnvOf({
      ...process.env,
      HOME: home,
      PATH: `${bin}${delimiter}${systemPath()}`,
      TMUX_TMPDIR: tmuxDir,
    });
    tmuxEnvs.push(runEnv);
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      env: {},
      stderr: () => undefined,
      runEnv,
    });
    running.push(daemon);
    const cli = (argv: string[]) => run(argv, { home, env: { MARU_HOME: dataDir } });
    insertDevice(dataDir, "dev-joined", "joined", false);
    insertDevice(dataDir, "dev-client", "client", false);
    insertDevice(dataDir, "dev-revoked", "ssh", true);

    expect((await refusal(() => callMethod(daemon.socketPath, "run.list", { device: "missing-device" }))).code).toBe("not_found");
    expect((await refusal(() => callMethod(daemon.socketPath, "run.start", startParams("missing-device", work, "k-miss")))).code).toBe(
      "not_found",
    );
    expect((await refusal(() => callMethod(daemon.socketPath, "run.list", { device: "dev-revoked" }))).code).toBe("forbidden");
    expect((await refusal(() => callMethod(daemon.socketPath, "run.stop", { device: "dev-revoked", id: "missing-run", key: "k-rev" }))).code).toBe(
      "forbidden",
    );
    expect((await refusal(() => callMethod(daemon.socketPath, "run.list", { device: "dev-joined" }))).code).toBe("invalid_params");
    expect((await refusal(() => callMethod(daemon.socketPath, "run.start", startParams("dev-client", work, "k-client")))).code).toBe(
      "invalid_params",
    );

    const device = await primaryId(daemon.socketPath);
    const missingFolder = await cli(["run", "start", "--folder", join(box, "missing"), "--engine", "claude-code", "--prompt", PROMPT]);
    expect(missingFolder.exitCode).toBe(1);
    expect(missingFolder.stderr).toContain("does not exist");
    expect(missingFolder.stdout).not.toContain(PROMPT);
    expect(missingFolder.stderr).not.toContain(PROMPT);
    const missingEngine = await refusal(() => callMethod(daemon.socketPath, "run.start", {
      ...startParams(device, work, "k-cursor"),
      engine: "cursor",
    }));
    expect(missingEngine.code).toBe("unavailable");
    expect(missingEngine.message).toContain("not installed");
    expect(missingEngine.message).not.toContain(PROMPT);
    expect(runEventCount(dataDir)).toBe(0);

    const started = await callMethod(daemon.socketPath, "run.start", startParams(device, work, "k-start"), CALL_TIMEOUT_MS);
    expect(Object.keys(started.run).sort()).toEqual(["device", "endedAt", "engine", "id", "live", "name", "startedAt", "state"]);
    expect(started.run).toMatchObject({
      device,
      name: "please-say-hello-now-extra",
      state: "running",
      engine: "claude-code",
      live: true,
      endedAt: null,
    });
    expect(JSON.stringify(started.run)).not.toContain(PROMPT);
    expect(runDirectories(dataDir)).toEqual([started.run.id]);
    expect(runEventCount(dataDir)).toBe(1);

    const again = await callMethod(daemon.socketPath, "run.start", startParams(device, work, "k-start"), CALL_TIMEOUT_MS);
    expect(again.run.id).toBe(started.run.id);
    expect(runDirectories(dataDir)).toEqual([started.run.id]);
    expect(runEventCount(dataDir)).toBe(1);

    const listed = await cli(["run", "ls"]);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain(started.run.id);
    expect(listed.stdout).toContain("running");
    expect(listed.stdout).not.toContain(PROMPT);

    const bot = await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Ada" });
    const conversations = await callMethod(daemon.socketPath, "bot.list", {});
    const conversation = conversations.conversations.find((item) => item.bot === bot.id)?.id;
    if (conversation === undefined) throw new Error("missing conversation");
    const turnId = randomUUID();
    turns.push(turnId);
    const token = beginTurnToken({ turnId, botId: bot.id, conversationId: conversation });
    const botEnv = { [TURN_TOKEN_ENV]: token };
    const visible = await callMethod(daemon.socketPath, "run.list", {}, CALL_TIMEOUT_MS, botEnv);
    expect(visible.runs.map((run) => run.id)).toContain(started.run.id);
    const botStart = await refusal(() => callMethod(daemon.socketPath, "run.start", startParams(device, work, "k-bot"), CALL_TIMEOUT_MS, botEnv));
    expect(botStart.code).toBe("forbidden");
    expect(botStart.message).toBe("a bot cannot call this");
    const botStop = await refusal(() => callMethod(
      daemon.socketPath,
      "run.stop",
      { device, id: started.run.id, key: "k-bot-stop" },
      CALL_TIMEOUT_MS,
      botEnv,
    ));
    expect(botStop.code).toBe("forbidden");
    expect(botStop.message).toBe("a bot cannot call this");
    expect(runEventCount(dataDir)).toBe(1);

    const stopped = await cli(["run", "stop", started.run.id]);
    expect(stopped.exitCode).toBe(0);
    expect(stopped.stdout).toBe(`stopped ${started.run.id}\n`);
    expect(stopped.stdout).not.toContain(PROMPT);
    expect(runEventCount(dataDir)).toBe(2);
    const after = await callMethod(daemon.socketPath, "run.list", { device }, CALL_TIMEOUT_MS);
    expect(after.runs.map((run) => ({ id: run.id, state: run.state }))).toEqual([{ id: started.run.id, state: "stopped" }]);
    expect(after.problems).toBeUndefined();

    const second = await callMethod(
      daemon.socketPath,
      "run.stop",
      { device, id: started.run.id, key: "k-stop-2" },
      CALL_TIMEOUT_MS,
    );
    expect(second.run.state).toBe("stopped");
    expect(runEventCount(dataDir)).toBe(2);
    const unknown = await refusal(() => callMethod(
      daemon.socketPath,
      "run.stop",
      { device, id: "missing-run", key: "k-unknown" },
      CALL_TIMEOUT_MS,
    ));
    expect(unknown.code).toBe("not_found");
    expect(auditRows(dataDir)).toEqual([
      { actor: "local", action: "run.start", target: started.run.id },
      { actor: "local", action: "run.stop", target: started.run.id },
    ]);
    expect(JSON.stringify(auditRows(dataDir))).not.toContain(PROMPT);

    await daemon.close();
    running.splice(running.indexOf(daemon), 1);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    try {
      const stored = runEvents(db);
      expect(stored).toHaveLength(2);
      expect(stored[0]?.ref).toBe(`${device}\t${started.run.id}`);
      const first = stored[0];
      if (first === undefined) throw new Error("missing run event");
      expect(renderEvent(db, first)).toBeNull();
      const seen: EventFrame[] = [];
      const hub = new Hub(db, { dataDir, runEnv });
      hub.add({
        device,
        sentSeq: 0,
        send(frame) {
          seen.push(frame);
        },
        close() {
          return undefined;
        },
      });
      const frames = seen.filter((frame) => frame.event === "run");
      expect(frames).toHaveLength(2);
      for (const frame of frames) {
        expect(frame.data).toMatchObject({ id: started.run.id, state: "stopped", device });
        expect(JSON.stringify(frame.data)).not.toContain(PROMPT);
      }
    } finally {
      db.close();
    }
  }, 60_000);

  it("lists a dead ssh host as a problem and still returns the primary", async () => {
    const { home, dataDir } = tempHome();
    const box = mkdtempSync(join(tmpdir(), "test-box-"));
    scratch.push(box);
    const bin = join(box, "bin");
    const tmuxDir = join(box, "tmux");
    mkdirSync(tmuxDir, { recursive: true });
    const sshFile = join(bin, "ssh");
    writeExecutable(sshFile, `#!/bin/sh
cat >/dev/null
printf '%s\\n' 'maru-runs 1'
exit 0
`);
    const runEnv = runEnvOf({
      ...process.env,
      HOME: home,
      PATH: `${bin}${delimiter}${systemPath()}`,
      TMUX_TMPDIR: tmuxDir,
    });
    tmuxEnvs.push(runEnv);
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      env: {},
      stderr: () => undefined,
      runEnv,
    });
    running.push(daemon);
    const added = await callMethod(
      daemon.socketPath,
      "device.add",
      { kind: "ssh", name: "Box", host: "test-box", key: "k-ssh" },
      CALL_TIMEOUT_MS,
    );
    if (added.kind !== "ssh") throw new Error("expected an ssh device");
    writeExecutable(sshFile, `#!/bin/sh
cat >/dev/null
echo 'Host key verification failed.' >&2
exit 255
`);
    const listed = await callMethod(daemon.socketPath, "run.list", {}, CALL_TIMEOUT_MS);
    expect(listed.runs).toEqual([]);
    expect(listed.problems?.map((item) => item.device)).toEqual([added.device.id]);
    const one = await callMethod(daemon.socketPath, "run.list", { device: added.device.id }, CALL_TIMEOUT_MS);
    expect(one.runs).toEqual([]);
    expect(one.problems?.[0]?.device).toBe(added.device.id);
    const failed = await refusal(() => callMethod(
      daemon.socketPath,
      "run.start",
      startParams(added.device.id, "/srv/work", "k-ssh-start"),
      CALL_TIMEOUT_MS,
    ));
    expect(failed.code).toBe("unavailable");
    expect(runEventCount(dataDir)).toBe(0);
  });
});

function startParams(device: string, folder: string, key: string) {
  return { device, folder, prompt: PROMPT, engine: "claude-code" as const, key };
}

async function primaryId(socketPath: string): Promise<string> {
  const { devices } = await callMethod(socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary");
  if (primary === undefined) throw new Error("missing primary");
  return primary.id;
}

async function refusal(attempt: () => Promise<unknown>): Promise<DaemonError> {
  try {
    await attempt();
  } catch (error) {
    if (error instanceof DaemonError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

function insertDevice(dataDir: string, id: string, kind: "joined" | "client" | "ssh", revoked: boolean): void {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    db.prepare(
      "INSERT INTO devices (id, name, kind, public_key, ssh_alias, paired_at, revoked_at) VALUES (?, ?, ?, NULL, ?, ?, ?)",
    ).run(id, kind, kind, kind === "ssh" ? "old-box" : null, new Date().toISOString(), revoked ? new Date().toISOString() : null);
  } finally {
    db.close();
  }
}

function runDirectories(dataDir: string): string[] {
  return readdirSync(join(dataDir, "runs"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function runEventCount(dataDir: string): number {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'run'").get();
    const value = row?.n;
    return typeof value === "number" ? value : 0;
  } finally {
    db.close();
  }
}

function auditRows(dataDir: string): { actor: string; action: string; target: string | null }[] {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return db.prepare(
      "SELECT actor, action, target FROM audit WHERE action IN ('run.start', 'run.stop') ORDER BY id",
    ).all().map((row) => ({
      actor: text(row, "actor"),
      action: text(row, "action"),
      target: textOrNull(row, "target"),
    }));
  } finally {
    db.close();
  }
}

function runEvents(db: ReturnType<typeof openDatabase>): StoredEvent[] {
  return db.prepare("SELECT seq, type, ref, created_at FROM events WHERE type = 'run' ORDER BY seq").all().map((row) => toStored(row));
}

function toStored(row: Row): StoredEvent {
  return {
    seq: int(row, "seq"),
    type: text(row, "type"),
    ref: textOrNull(row, "ref"),
    createdAt: text(row, "created_at"),
  };
}

function writeExecutable(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
}

function killTmux(env: NodeJS.ProcessEnv): void {
  try {
    execFileSync("tmux", ["-u", "kill-server"], { env, timeout: 5_000, stdio: "ignore" });
  } catch {
    return;
  }
}
