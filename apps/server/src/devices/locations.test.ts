import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../cli/run.js";
import { callMethod } from "../cli/client.js";
import { openDatabase } from "../db/database.js";
import { DaemonError } from "../daemon/errors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";

const running: RunningDaemon[] = [];
const scratch: string[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

describe("devices as locations", () => {
  it("refuses an unknown host key, then adds test-box once", async () => {
    const { home, dataDir } = tempHome();
    const bin = mkdtempSync(join(tmpdir(), "classify-ssh-"));
    scratch.push(bin);
    const argvFile = join(home, "ssh-argv.txt");
    writeSsh(
      bin,
      `#!/bin/sh
cat >/dev/null
printf '%s\\n' "$@" >> "$SSH_ARGV"
echo 'Host key verification failed.' >&2
exit 255
`,
    );
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      env: {},
      stderr: () => undefined,
      runEnv: sshEnv(bin, argvFile),
    });
    running.push(daemon);

    try {
      await callMethod(
        daemon.socketPath,
        "device.add",
        { kind: "ssh", name: "Box", host: "test-box", key: "k-ssh-fail" },
        60_000,
      );
      throw new Error("expected device.add to fail");
    } catch (error) {
      if (!(error instanceof DaemonError)) throw error;
      expect(error.code).toBe("unavailable");
      expect(error.message).toContain("host-key-unknown");
    }
    const refused = argvText(argvFile);
    expect(refused).toContain("StrictHostKeyChecking=yes");
    expect(refused).not.toContain("accept-new");
    expect(probeCount(argvFile)).toBe(1);

    writeSsh(
      bin,
      `#!/bin/sh
cat >/dev/null
printf '%s\\n' "$@" >> "$SSH_ARGV"
printf '%s\\n' 'maru-runs 1' 'E\tno-tmux'
exit 0
`,
    );
    const added = await callMethod(
      daemon.socketPath,
      "device.add",
      { kind: "ssh", name: "Box", host: "test-box", key: "k-ssh-ok" },
      60_000,
    );
    expect(added.kind).toBe("ssh");
    if (added.kind !== "ssh") throw new Error("expected an ssh device");
    expect(added.device).toMatchObject({ kind: "ssh", name: "Box", sshAlias: "test-box", revoked: false });
    const listed = await callMethod(daemon.socketPath, "device.list", {});
    expect(listed.devices.find((device) => device.id === added.device.id)).toMatchObject({
      kind: "ssh",
      sshAlias: "test-box",
    });
    const shown = await run(["device", "ls"], { home, env: { MARU_HOME: dataDir } });
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain(`${added.device.id}  ssh  Box  test-box`);

    const again = await callMethod(
      daemon.socketPath,
      "device.add",
      { kind: "ssh", name: "Other", host: "test-box", key: "k-ssh-ok" },
      60_000,
    );
    expect(again).toEqual(added);
    const conflict = await run(["device", "add", "Other", "test-box"], { home, env: { MARU_HOME: dataDir } });
    expect(conflict.exitCode).toBe(1);
    expect(conflict.stderr).toMatch(/already exists/);
    try {
      await callMethod(
        daemon.socketPath,
        "device.add",
        { kind: "ssh", name: "Dash", host: "-box", key: "k-ssh-dash" },
        60_000,
      );
      throw new Error("expected a leading dash to be refused");
    } catch (error) {
      if (!(error instanceof DaemonError)) throw error;
      expect(error.code).toBe("invalid_params");
    }
    await vi.waitFor(() => {
      expect(probeCount(argvFile)).toBe(3);
    });
    expect(argvText(argvFile)).not.toContain("accept-new");
    expect(count(dataDir, "SELECT count(*) AS n FROM events WHERE type = 'device'")).toBe(2);
  });

  it("keeps one primary row and one device event across a restart", async () => {
    const { home, dataDir } = tempHome();
    const first = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    running.push(first);
    expect(statSync(join(dataDir, "runs")).mode & 0o777).toBe(0o700);
    expect(statSync(join(dataDir, "ssh")).mode & 0o777).toBe(0o700);
    expect(count(dataDir, "SELECT count(*) AS n FROM devices WHERE kind = 'primary' AND revoked_at IS NULL")).toBe(1);
    expect(count(dataDir, "SELECT count(*) AS n FROM events WHERE type = 'device'")).toBe(1);
    await first.close();
    running.splice(running.indexOf(first), 1);

    const second = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    running.push(second);
    expect(count(dataDir, "SELECT count(*) AS n FROM devices WHERE kind = 'primary' AND revoked_at IS NULL")).toBe(1);
    expect(count(dataDir, "SELECT count(*) AS n FROM events WHERE type = 'device'")).toBe(1);
  });

  it("emits one device event for a new name and none for the same name or key", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    running.push(daemon);
    const { devices } = await callMethod(daemon.socketPath, "device.list", {});
    const primary = devices.find((device) => device.kind === "primary");
    if (primary === undefined) throw new Error("missing primary");
    const before = count(dataDir, "SELECT count(*) AS n FROM events WHERE type = 'device'");

    const renamed = await callMethod(daemon.socketPath, "device.rename", { id: primary.id, name: "Home", key: "k-rename" });
    expect(renamed).toMatchObject({ id: primary.id, name: "Home", kind: "primary" });
    expect(count(dataDir, "SELECT count(*) AS n FROM events WHERE type = 'device'")).toBe(before + 1);

    const same = await callMethod(daemon.socketPath, "device.rename", { id: primary.id, name: "Home", key: "k-same" });
    expect(same.name).toBe("Home");
    expect(count(dataDir, "SELECT count(*) AS n FROM events WHERE type = 'device'")).toBe(before + 1);

    const replay = await callMethod(daemon.socketPath, "device.rename", { id: primary.id, name: "Away", key: "k-rename" });
    expect(replay.name).toBe("Home");
    expect(count(dataDir, "SELECT count(*) AS n FROM events WHERE type = 'device'")).toBe(before + 1);

    try {
      await callMethod(daemon.socketPath, "device.rename", { id: "missing-device", name: "Nope", key: "k-miss" });
      throw new Error("expected a missing device to be refused");
    } catch (error) {
      if (!(error instanceof DaemonError)) throw error;
      expect(error.code).toBe("not_found");
    }
  });
});

function sshEnv(bin: string, argvFile: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    SSH_ARGV: argvFile,
  };
}

function writeSsh(bin: string, body: string): void {
  mkdirSync(bin, { recursive: true });
  const file = join(bin, "ssh");
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
}

function argvText(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function probeCount(file: string): number {
  return argvText(file)
    .split("\n")
    .filter((line) => line === "sh -s").length;
}

function count(dataDir: string, sql: string): number {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    const row = db.prepare(sql).get();
    const value = row?.n;
    return typeof value === "number" ? value : 0;
  } finally {
    db.close();
  }
}
