import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { runDeviceWork } from "../cli/device-work.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { systemPath } from "../test/system-path.test-util.js";

const SECRET = "piped-test-value-7f3a9c";
const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

interface World {
  readonly primary: RunningDaemon;
  readonly primaryHome: string;
  readonly device: string;
  readonly home: string;
  readonly dataDir: string;
  readonly logs: string[];
  readonly events: EventFrame[];
  joined: RunningDaemon;
}

async function world(): Promise<World> {
  const server = tempHome();
  const logs: string[] = [];
  const events: EventFrame[] = [];
  const primary = await startDaemon({
    dataDir: server.dataDir,
    home: server.home,
    port: 0,
    platform: "linux",
    env: {},
    runEnv: { HOME: server.home, PATH: systemPath() },
    stderr: (line) => logs.push(line),
  });
  running.push(primary);
  const issued = await callMethod(primary.socketPath, "device.add", { name: "test-mac", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const mac = tempHome();
  const made: World = { primary, primaryHome: server.home, device: "", home: mac.home, dataDir: mac.dataDir, logs, events, joined: primary };
  made.joined = await startJoined(made, issued.code);
  const { devices } = await callMethod(primary.socketPath, "device.list", {});
  const device = devices.find((item) => item.kind === "joined")?.id;
  if (device === undefined) throw new Error("the joined device was not registered");
  await until(() => online(primary, device), "the joined device to connect");
  return { ...made, device };
}

async function startJoined(made: World, code?: string): Promise<RunningDaemon> {
  const daemon = await startDaemon({
    dataDir: made.dataDir,
    home: made.home,
    port: 0,
    join: `http://127.0.0.1:${String(made.primary.port)}`,
    retryMs: 20,
    runEnv: { HOME: made.home, PATH: systemPath() },
    stderr: (line) => made.logs.push(line),
    onJoinEvent: (frame) => made.events.push(frame),
    ...(code === undefined ? {} : { code }),
  });
  running.push(daemon);
  return daemon;
}

async function online(primary: RunningDaemon, device: string): Promise<boolean> {
  try {
    await callMethod(primary.socketPath, "device.find", { device, glob: "~/classify-test-none" });
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    const found = statSync(path, { throwIfNoEntry: false });
    if (found === undefined) return [];
    if (found.isDirectory()) return filesUnder(path);
    return found.isFile() ? [path] : [];
  });
}

function filesHolding(folder: string, values: readonly string[]): string[] {
  return filesUnder(folder).filter((path) => {
    const bytes = readFileSync(path);
    return values.some((value) => bytes.includes(value));
  });
}

function auditRows(dataDir: string): { actor: string; action: string; target: string }[] {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return db.prepare("SELECT actor, action, target FROM audit ORDER BY id").all() as { actor: string; action: string; target: string }[];
  } finally {
    db.close();
  }
}

describe("work on a joined device", () => {
  it("runs a command on the joined device, not on the primary", async () => {
    const made = await world();
    writeFileSync(join(made.home, "where.txt"), "the joined device\n");
    const ran = await callMethod(made.primary.socketPath, "device.exec", {
      device: made.device,
      command: ["cat", join(made.home, "where.txt")],
    });
    expect(ran).toEqual({ exitCode: 0, stdout: "the joined device\n", stderr: "" });
    const echoed = await callMethod(made.primary.socketPath, "device.exec", { device: made.device, command: ["echo", "ok"] });
    expect(echoed.stdout).toBe("ok\n");
  });

  it("lists the version a joined device reports, and keeps it when the device goes offline", async () => {
    const made = await world();
    const version = (await callMethod(made.primary.socketPath, "app.version", { version: "0.1.0", minServer: "0.1.0" })).version;
    const listed = async () => (await callMethod(made.primary.socketPath, "device.list", {})).devices;
    await until(async () => (await listed()).find((item) => item.id === made.device)?.version === version, "the device version");
    await made.joined.close();
    const after = (await listed()).find((item) => item.id === made.device);
    expect(after?.version).toBe(version);
    expect((await listed()).find((item) => item.kind === "primary")?.version).toBe(version);
  });

  it("finds and reads files on the joined device", async () => {
    const made = await world();
    mkdirSync(join(made.home, "Downloads"));
    writeFileSync(join(made.home, "Downloads", "AuthKey_TEST.p8"), "-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMG\n-----END PRIVATE KEY-----\n");
    writeFileSync(join(made.home, "Downloads", "notes.txt"), "plain notes\n");
    const found = await callMethod(made.primary.socketPath, "device.find", { device: made.device, glob: "~/Downloads/AuthKey_*.p8" });
    expect(found).toEqual({ paths: [join(made.home, "Downloads", "AuthKey_TEST.p8")], truncated: false });
    const notes = await callMethod(made.primary.socketPath, "device.read", { device: made.device, path: "~/Downloads/notes.txt" });
    expect(notes).toEqual({ text: "plain notes\n", bytes: 12, truncated: false });
    const key = await callMethod(made.primary.socketPath, "device.read", { device: made.device, path: found.paths[0] ?? "" });
    expect(key.text).toBe("[redacted]\n");
  });

  it("pipes a secret between two commands on the device and keeps it out of everything else", async () => {
    const made = await world();
    writeFileSync(join(made.home, "secret.txt"), `${SECRET}\n`);
    const encoded = Buffer.from(`${SECRET}\n`).toString("base64");
    const fromFile = await callMethod(made.primary.socketPath, "device.exec", {
      device: made.device,
      command: ["sh", "-c", "read line; echo \"set $line\"; echo \"$line\" >&2; printf %s \"$line\" | wc -c"],
      stdinFrom: "~/secret.txt",
    });
    expect(fromFile.exitCode).toBe(0);
    expect(fromFile.stdout).toContain("set [redacted]");
    expect(fromFile.stdout).toContain(String(SECRET.length));
    const fromCommand = await callMethod(made.primary.socketPath, "device.exec", {
      device: made.device,
      command: ["cat"],
      stdinFrom: "base64 < ~/secret.txt",
    });
    expect(fromCommand.stdout.trim()).toBe("[redacted]");
    await expect(
      callMethod(made.primary.socketPath, "device.exec", {
        device: made.device,
        command: ["cat"],
        stdinFrom: "cat ~/secret.txt; cat ~/secret.txt >&2; exit 4",
      }),
    ).rejects.toMatchObject({ code: "unavailable" });

    const values = [SECRET, encoded.replace(/=+$/, "")];
    const answers = JSON.stringify([fromFile, fromCommand]);
    for (const value of values) {
      expect(answers).not.toContain(value);
      expect(made.logs.join("\n")).not.toContain(value);
      expect(JSON.stringify(made.events)).not.toContain(value);
      expect(JSON.stringify(auditRows(made.primary.dataDir))).not.toContain(value);
    }
    expect(filesHolding(made.primary.dataDir, values)).toEqual([]);
    expect(filesHolding(made.dataDir, values)).toEqual([]);
    expect(filesHolding(made.primaryHome, values)).toEqual([]);
    expect(filesHolding(made.home, values)).toEqual([join(made.home, "secret.txt")]);
  });

  it("writes an audit row that names the device and the command", async () => {
    const made = await world();
    await callMethod(made.primary.socketPath, "device.exec", { device: made.device, command: ["echo", "ok"] });
    await callMethod(made.primary.socketPath, "device.read", { device: made.device, path: "~/absent.txt" }).catch(() => undefined);
    const rows = auditRows(made.primary.dataDir).filter((row) => row.action.startsWith("device."));
    expect(rows.map((row) => [row.actor, row.action, row.target])).toEqual(
      expect.arrayContaining([
        ["local", "device.exec", `${made.device} echo ok exit 0`],
        ["local", "device.read", `${made.device} ~/absent.txt`],
      ]),
    );
  });

  it("passes on the device's own errors", async () => {
    const made = await world();
    await expect(
      callMethod(made.primary.socketPath, "device.exec", { device: made.device, command: ["classify-test-no-such-command"] }),
    ).rejects.toMatchObject({ code: "not_found", message: "command not found on the device: classify-test-no-such-command" });
    await expect(
      callMethod(made.primary.socketPath, "device.exec", {
        device: made.device,
        command: ["sleep", "30"],
        timeout: 1,
      }),
    ).rejects.toMatchObject({ code: "unavailable", message: "the command timed out after 1 s and was stopped" });
  });

  it("says a device is offline, and waits for it when asked to", async () => {
    const made = await world();
    running.splice(running.indexOf(made.joined), 1);
    await made.joined.close();
    await until(async () => !(await online(made.primary, made.device)), "the joined device to go offline");
    await expect(
      callMethod(made.primary.socketPath, "device.exec", { device: made.device, command: ["echo", "ok"] }),
    ).rejects.toMatchObject({
      code: "unavailable",
      message: "device test-mac is offline. Classify must be running on it. Ask whether to wait, then run this again with --wait <seconds>.",
    });
    await expect(
      callMethod(made.primary.socketPath, "device.find", { device: made.device, glob: "*.txt", waitSeconds: 1 }),
    ).rejects.toMatchObject({ code: "unavailable", message: "device test-mac is still offline after 1 seconds" });

    const waiting = callMethod(made.primary.socketPath, "device.exec", {
      device: made.device,
      command: ["echo", "back"],
      waitSeconds: 30,
    });
    made.joined = await startJoined(made);
    expect((await waiting).stdout).toBe("back\n");
  });
});

describe("copying files to and from a joined device", () => {
  const BYTES = randomBytes(1_300_000);

  it("pulls a binary file byte for byte, to a file and to a stream", async () => {
    const made = await world();
    mkdirSync(join(made.home, "out"));
    writeFileSync(join(made.home, "out", "report.pdf"), BYTES);
    const said = await runDeviceWork(
      { action: "pull", device: made.device, path: "~/out/report.pdf", out: "report.pdf" },
      made.primary.socketPath,
      {},
      { cwd: made.primaryHome },
    );
    expect(said).toBe("pulled 1300000 bytes to report.pdf\n");
    expect(readFileSync(join(made.primaryHome, "report.pdf")).equals(BYTES)).toBe(true);
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", (chunk: Buffer) => chunks.push(chunk));
    await runDeviceWork({ action: "pull", device: made.device, path: "~/out/report.pdf" }, made.primary.socketPath, {}, { output });
    expect(Buffer.concat(chunks).equals(BYTES)).toBe(true);
    expect(readdirSync(made.primaryHome).filter((name) => name.endsWith(".part"))).toEqual([]);
  });

  it("pushes a local file into the device's home folder", async () => {
    const made = await world();
    writeFileSync(join(made.primaryHome, "upload.bin"), BYTES);
    writeFileSync(join(made.primaryHome, "empty.bin"), "");
    const said = await runDeviceWork(
      { action: "push", device: made.device, local: "upload.bin", path: "~/upload.bin" },
      made.primary.socketPath,
      {},
      { cwd: made.primaryHome },
    );
    expect(said).toBe(`pushed 1300000 bytes to ~/upload.bin on ${made.device}\n`);
    expect(readFileSync(join(made.home, "upload.bin")).equals(BYTES)).toBe(true);
    await runDeviceWork({ action: "push", device: made.device, local: "empty.bin", path: "empty.bin" }, made.primary.socketPath, {}, { cwd: made.primaryHome });
    expect(readFileSync(join(made.home, "empty.bin")).length).toBe(0);
    expect(readdirSync(made.home).filter((name) => name.endsWith(".part"))).toEqual([]);
    const rows = auditRows(made.primary.dataDir).filter((row) => row.action === "device.push");
    expect(rows.map((row) => row.target)).toEqual([`${made.device} ~/upload.bin`, `${made.device} empty.bin`]);
  });

  it("refuses a path outside the device's home folder", async () => {
    const made = await world();
    for (const path of ["/etc/hostname", "~/../escape.bin", "~"]) {
      await expect(
        callMethod(made.primary.socketPath, "device.pull", { device: made.device, path, offset: 0 }),
      ).rejects.toMatchObject({ code: "forbidden", message: `${path} is outside the home folder on this device` });
      await expect(
        callMethod(made.primary.socketPath, "device.push", { device: made.device, transfer: "t-1", path, offset: 0, data: "", end: "last" }),
      ).rejects.toMatchObject({ code: "forbidden" });
    }
    await expect(
      callMethod(made.primary.socketPath, "device.pull", { device: made.device, path: "~/absent.bin", offset: 0 }),
    ).rejects.toMatchObject({ code: "not_found", message: "no file ~/absent.bin on this device" });
  });

  it("leaves no partial file when a push or a pull stops part way", async () => {
    const made = await world();
    const first = await callMethod(made.primary.socketPath, "device.push", {
      device: made.device,
      transfer: "t-stop",
      path: "~/half.bin",
      offset: 0,
      data: BYTES.subarray(0, 1000).toString("base64"),
      end: "more",
    });
    expect(first).toEqual({ bytes: 1000 });
    expect(readdirSync(made.home).filter((name) => name.endsWith(".part"))).toHaveLength(1);
    await callMethod(made.primary.socketPath, "device.push", { device: made.device, transfer: "t-stop", path: "~/half.bin", offset: 1000, data: "", end: "abort" });
    expect(readdirSync(made.home).filter((name) => name.endsWith(".part"))).toEqual([]);
    expect(existsSync(join(made.home, "half.bin"))).toBe(false);

    writeFileSync(join(made.home, "big.bin"), BYTES);
    const stopped = new AbortController();
    stopped.abort();
    await expect(
      runDeviceWork({ action: "pull", device: made.device, path: "~/big.bin", out: "stopped.bin" }, made.primary.socketPath, {}, { cwd: made.primaryHome, signal: stopped.signal }),
    ).rejects.toMatchObject({ message: "the copy was stopped" });
    expect(readdirSync(made.primaryHome).filter((name) => name.startsWith(".stopped.bin") || name === "stopped.bin")).toEqual([]);
  });

  it("names an offline device", async () => {
    const made = await world();
    running.splice(running.indexOf(made.joined), 1);
    await made.joined.close();
    await until(async () => !(await online(made.primary, made.device)), "the joined device to go offline");
    await expect(
      callMethod(made.primary.socketPath, "device.pull", { device: made.device, path: "~/a.bin", offset: 0 }),
    ).rejects.toMatchObject({
      code: "unavailable",
      message: "device test-mac is offline. Classify must be running on it. Ask whether to wait, then run this again with --wait <seconds>.",
    });
  });
});
