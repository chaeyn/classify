import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createServer, connect, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { openDatabase } from "../db/database.js";
import { run } from "../cli/run.js";
import { permissionBits } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import type { DaemonStatus, JoinState } from "../daemon/status.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { newDeviceKey } from "./files.js";
import type { ReportTimer } from "./report.js";

const quiet = () => undefined;
const running: RunningDaemon[] = [];
const proxies: Proxy[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  for (const proxy of proxies.splice(0)) await proxy.close();
  removeTempHomes();
});

type Joined = RunningDaemon & { status(): DaemonStatus };

interface Proxy {
  readonly port: number;
  down(): void;
  up(): void;
  silence(): void;
  close(): Promise<void>;
}

async function startProxy(target: number): Promise<Proxy> {
  const open = new Set<Socket>();
  const pairs = new Set<readonly [Socket, Socket]>();
  let refusing = false;
  const server: Server = createServer((inbound) => {
    if (refusing) {
      inbound.destroy();
      return;
    }
    const outbound = connect(target, "127.0.0.1");
    open.add(inbound);
    open.add(outbound);
    pairs.add([inbound, outbound]);
    inbound.pipe(outbound);
    outbound.pipe(inbound);
    const drop = () => {
      inbound.destroy();
      outbound.destroy();
      open.delete(inbound);
      open.delete(outbound);
    };
    inbound.on("error", drop);
    outbound.on("error", drop);
    inbound.on("close", drop);
    outbound.on("close", drop);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const proxy: Proxy = {
    port: address.port,
    down: () => {
      refusing = true;
      for (const socket of open) socket.destroy();
      open.clear();
    },
    up: () => {
      refusing = false;
    },
    silence: () => {
      for (const [inbound, outbound] of pairs) {
        inbound.unpipe(outbound);
        outbound.unpipe(inbound);
        inbound.pause();
        outbound.pause();
      }
      pairs.clear();
    },
    close: () =>
      new Promise((resolve) => {
        proxy.down();
        server.close(() => {
          resolve();
        });
      }),
  };
  proxies.push(proxy);
  return proxy;
}

async function startPrimary(pingIntervalMs?: number, machineId?: string): Promise<RunningDaemon> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    stderr: quiet,
    readMachineId: () => Promise.resolve(machineId ?? null),
    ...(pingIntervalMs === undefined ? {} : { pingIntervalMs }),
  });
  running.push(daemon);
  return daemon;
}

async function joinCode(primary: RunningDaemon, kind: "joined" | "client" = "joined"): Promise<string> {
  const issued = await callMethod(primary.socketPath, "device.add", { name: "test-box", kind, key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  return issued.code;
}

async function startJoined(
  dataDir: string,
  home: string,
  primary: string,
  extra: { readonly code?: string; readonly events?: EventFrame[]; readonly reportTimer?: ReportTimer; readonly idleMs?: number; readonly machineId?: string } = {},
): Promise<Joined> {
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    join: primary,
    retryMs: 20,
    stderr: quiet,
    readMachineId: () => Promise.resolve(extra.machineId ?? null),
    ...(extra.code === undefined ? {} : { code: extra.code }),
    ...(extra.reportTimer === undefined ? {} : { reportTimer: extra.reportTimer }),
    ...(extra.idleMs === undefined ? {} : { idleMs: extra.idleMs }),
    ...(extra.events === undefined ? {} : { onJoinEvent: (frame: EventFrame) => extra.events?.push(frame) }),
  });
  running.push(daemon);
  if (!("status" in daemon)) throw new Error("not a joined daemon");
  return daemon as Joined;
}

async function stop(daemon: RunningDaemon): Promise<void> {
  running.splice(running.indexOf(daemon), 1);
  await daemon.close();
}

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function linkState(daemon: Joined): JoinState | undefined {
  return daemon.status().join?.state;
}

async function createBot(primary: RunningDaemon, id: string): Promise<void> {
  await callMethod(primary.socketPath, "bot.create", { id, name: id });
}

function botEvents(events: readonly EventFrame[], id: string): EventFrame[] {
  return events.filter((frame) => frame.event === "bot" && frame.data.change === "upsert" && frame.data.bot.id === id);
}

function storedSeqs(events: readonly EventFrame[]): number[] {
  return events.filter((frame) => frame.event !== "message.delta").map((frame) => frame.seq);
}

function expectOnceInOrder(events: readonly EventFrame[]): void {
  const seqs = storedSeqs(events);
  expect(new Set(seqs).size).toBe(seqs.length);
  expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
}

describe("maru serve --join", () => {
  it("joins, drops, and resumes with every event once", async () => {
    const primary = await startPrimary();
    const proxy = await startProxy(primary.port);
    const url = `http://127.0.0.1:${String(proxy.port)}`;
    const { home, dataDir } = tempHome();
    const events: EventFrame[] = [];
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary), events });

    await until(() => linkState(joined) === "connected", "connected");
    const device = joined.status().join?.device;
    const { devices } = await callMethod(primary.socketPath, "device.list", {});
    expect(devices.find((item) => item.id === device)).toMatchObject({ kind: "joined", name: "test-box", revoked: false });
    expect(devices.find((item) => item.id === device)?.lastSeenAt).not.toBeNull();

    expect(permissionBits((await stat(join(dataDir, "join.json"))).mode)).toBe(0o600);
    expect(permissionBits((await stat(join(dataDir, "device.key"))).mode)).toBe(0o600);
    await until(async () => {
      const saved = JSON.parse(await readFile(join(dataDir, "join.json"), "utf8")) as { reaches?: unknown[] };
      return Array.isArray(saved.reaches) && saved.reaches.some((reach) => (reach as { kind?: string }).kind === "key");
    }, "the key reach to be written");
    await until(() => joined.status().join?.lastSeq !== null, "the first cache fill");
    expect((await readdir(dataDir)).sort()).toEqual(["config.json", "device-noise.key", "device.key", "join.json", "logs", "maru.db", "maru.db-shm", "maru.db-wal", "runs", "server.sock", "ssh"].sort());

    await createBot(primary, "bot-a");
    await until(() => botEvents(events, "bot-a").length > 0, "bot-a");

    proxy.down();
    await until(() => linkState(joined) === "offline", "offline");
    await createBot(primary, "bot-b");
    await createBot(primary, "bot-c");
    proxy.up();
    await until(() => botEvents(events, "bot-c").length > 0 && linkState(joined) === "connected", "resume");

    for (const id of ["bot-a", "bot-b", "bot-c"]) expect(botEvents(events, id)).toHaveLength(1);
    expectOnceInOrder(events);
    const newest = Math.max(...storedSeqs(events));
    expect(joined.status().join?.lastSeq).toBe(newest);

    await stop(joined);
    const saved = JSON.parse(await readFile(join(dataDir, "join.json"), "utf8")) as { lastSeq: number };
    expect(saved.lastSeq).toBe(newest);

    await createBot(primary, "bot-d");
    const after: EventFrame[] = [];
    const again = await startJoined(dataDir, home, url, { events: after });
    await until(() => botEvents(after, "bot-d").length > 0, "bot-d after restart");
    expect(botEvents(after, "bot-d")).toHaveLength(1);
    expect(Math.min(...storedSeqs(after))).toBeGreaterThan(newest);
    expectOnceInOrder(after);
    expect(linkState(again)).toBe("connected");

    const status = await run(["status"], { env: { MARU_HOME: dataDir }, home });
    expect(status.stdout).toContain(`joined: ${url}`);
    expect(status.stdout).toContain("link: connected");
  });

  it("disconnects a revoked joined device and does not dial again", async () => {
    const primary = await startPrimary();
    const url = `http://127.0.0.1:${String(primary.port)}`;
    const { home, dataDir } = tempHome();
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary) });
    await until(() => linkState(joined) === "connected", "connected");
    const device = joined.status().join?.device ?? "";

    await callMethod(primary.socketPath, "device.revoke", { id: device, key: randomUUID() });
    await until(() => linkState(joined) === "revoked", "revoked");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(linkState(joined)).toBe("revoked");

    await stop(joined);
    const again = await startJoined(dataDir, home, url);
    await until(() => linkState(again) === "revoked", "refused at hello");
    const log = await readFile(join(dataDir, "logs", "daemon.log"), "utf8");
    expect(log).toContain('"event":"join-stopped"');
  });

  it("reports the machine id, lists the daemon as a machine, and cuts it when the machine is revoked", async () => {
    const machineId = "c".repeat(64);
    const primary = await startPrimary(undefined, "d".repeat(64));
    const url = `http://127.0.0.1:${String(primary.port)}`;
    const { home, dataDir } = tempHome();
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary), machineId });
    await until(() => linkState(joined) === "connected", "connected");
    const device = joined.status().join?.device ?? "";

    const find = async () => (await callMethod(primary.socketPath, "machine.list", {})).machines.find((entry) => entry.id === machineId);
    await until(async () => (await find()) !== undefined, "machine listed");
    expect(await find()).toMatchObject({ merged: false, app: null, daemon: { id: device, kind: "joined" } });
    const primaryMachine = (await callMethod(primary.socketPath, "machine.list", {})).machines.find((entry) => entry.id === "d".repeat(64));
    expect(primaryMachine).toMatchObject({ daemon: { kind: "primary" }, state: "online" });

    await callMethod(primary.socketPath, "machine.revoke", { id: machineId, key: randomUUID() });
    await until(() => linkState(joined) === "revoked", "revoked with its machine");
    expect(await find()).toBeUndefined();
  });

  it("cuts the daemon when only the daemon is stopped", async () => {
    const machineId = "e".repeat(64);
    const primary = await startPrimary();
    const url = `http://127.0.0.1:${String(primary.port)}`;
    const { home, dataDir } = tempHome();
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary), machineId });
    await until(() => linkState(joined) === "connected", "connected");
    await until(
      async () => (await callMethod(primary.socketPath, "machine.list", {})).machines.some((entry) => entry.id === machineId),
      "machine listed",
    );

    await callMethod(primary.socketPath, "machine.daemon.stop", { id: machineId, key: randomUUID() });
    await until(() => linkState(joined) === "revoked", "daemon cut");
    const { devices } = await callMethod(primary.socketPath, "device.list", {});
    expect(devices.find((entry) => entry.kind === "joined")?.revoked).toBe(true);
  });

  it("refuses to store a secret", async () => {
    const primary = await startPrimary();
    const url = `http://127.0.0.1:${String(primary.port)}`;
    const { home, dataDir } = tempHome();
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary) });
    await until(() => linkState(joined) === "connected", "connected");

    await expect(joined.secrets.put("acct-1", "sk-test-canary")).rejects.toThrow(/stores no secrets/);
    await expect(joined.secrets.unlock("a passphrase")).rejects.toThrow(/stores no secrets/);
    await expect(
      callMethod(joined.socketPath, "account.add", {
        kind: "api-key",
        id: "acct-1",
        label: "Test",
        provider: "anthropic",
        apiKey: "sk-test-canary",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(callMethod(joined.socketPath, "bot.list", {})).resolves.toMatchObject({ bots: [], conversations: [] });

    const unlock = await run(["unlock"], { env: { MARU_HOME: dataDir }, home, stdinText: "a long passphrase\n" });
    expect(unlock.exitCode).toBe(1);
    expect(unlock.stderr).toContain("stores no secrets");

    const pair = await fetch(`http://127.0.0.1:${String(joined.port)}/pair`, { method: "POST", body: "{}" });
    expect(pair.status).toBe(404);
    const idle = await fetch(`http://127.0.0.1:${String(joined.port)}/healthz`);
    expect(idle.status).toBe(200);
    expect(await idle.json()).toMatchObject({ ok: true, workers: 0 });
    const db = openDatabase(join(dataDir, "maru.db"));
    try {
      db.prepare("INSERT INTO device_workers (worker, tmux, run, turn_ended) VALUES ('wrk-1', 'not-a-target', 'running', 0)").run();
    } finally {
      db.close();
    }
    expect(await (await fetch(`http://127.0.0.1:${String(joined.port)}/healthz`)).json()).toMatchObject({ workers: 1 });

    expect(await readdir(dataDir)).not.toContain("secrets.enc");
    const files = await Promise.all((await readdir(dataDir)).filter((name) => name.endsWith(".json")).map((name) => readFile(join(dataDir, name), "utf8")));
    expect(files.join("")).not.toContain("sk-test-canary");
  });

  it("serves the settings cache offline and refuses a turn", async () => {
    const primary = await startPrimary();
    const proxy = await startProxy(primary.port);
    const url = `http://127.0.0.1:${String(proxy.port)}`;
    const { home, dataDir } = tempHome();
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary) });
    await until(() => linkState(joined) === "connected", "connected");
    await createBot(primary, "bot-a");
    await until(async () => {
      try {
        const listed = await callMethod(joined.socketPath, "bot.list", {});
        return listed.bots.some((bot) => bot.id === "bot-a") && listed.conversations.some((item) => item.bot === "bot-a");
      } catch {
        return false;
      }
    }, "cached bot");

    const primaryList = await callMethod(primary.socketPath, "bot.list", {});
    const joinedList = await callMethod(joined.socketPath, "bot.list", {});
    expect(joinedList.bots).toEqual(primaryList.bots);
    expect(joinedList.conversations).toEqual(primaryList.conversations);
    const conversation = joinedList.conversations.find((item) => item.bot === "bot-a");
    if (conversation === undefined) throw new Error("no conversation");
    const primaryPage = await callMethod(primary.socketPath, "conversation.read", { conversation: conversation.id });
    const joinedPage = await callMethod(joined.socketPath, "conversation.read", { conversation: conversation.id });
    expect(joinedPage.messages).toEqual(primaryPage.messages);
    expect(joinedPage.turns).toEqual(primaryPage.turns);
    expect(joinedPage.more).toBe(primaryPage.more);

    await callMethod(primary.socketPath, "settings.update", { key: randomUUID(), permission: "read-only", effort: "high" });
    await until(async () => {
      const current = await callMethod(joined.socketPath, "settings.get", {});
      return current.permission === "full" && current.effort === "high";
    }, "settings");
    expect((await callMethod(joined.socketPath, "account.list", {})).accounts).toEqual(
      (await callMethod(primary.socketPath, "account.list", {})).accounts,
    );
    expect(await callMethod(joined.socketPath, "model.list", {})).toMatchObject({ accounts: [] });
    const stable = (item: { id: string; name: string; kind: string; revoked: boolean }) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      revoked: item.revoked,
    });
    const byId = (left: { id: string }, right: { id: string }) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    const primaryDevices = (await callMethod(primary.socketPath, "device.list", {})).devices.map(stable).sort(byId);
    const joinedDevices = (await callMethod(joined.socketPath, "device.list", {})).devices.map(stable).sort(byId);
    expect(joinedDevices).toEqual(primaryDevices);

    await callMethod(joined.socketPath, "bot.update", { id: "bot-a", key: randomUUID(), name: "Renamed" });
    await until(async () => {
      const listed = await callMethod(joined.socketPath, "bot.list", {});
      return listed.bots.some((bot) => bot.name === "Renamed");
    }, "forwarded rename");

    proxy.down();
    await until(() => linkState(joined) === "offline", "offline");
    const offline = await callMethod(joined.socketPath, "bot.list", {});
    expect(offline.bots.map((bot) => bot.id)).toContain("bot-a");
    await expect(
      callMethod(joined.socketPath, "conversation.send", { conversation: conversation.id, id: "msg-1", text: "hi" }),
    ).rejects.toMatchObject({ code: "unavailable", message: "primary unreachable" });
    await expect(
      callMethod(joined.socketPath, "settings.update", { key: randomUUID(), permission: "guarded" }),
    ).rejects.toMatchObject({ code: "unavailable", message: "primary unreachable" });
    await expect(
      callMethod(joined.socketPath, "bot.update", { id: "bot-a", key: randomUUID(), name: "Nope" }),
    ).rejects.toMatchObject({ code: "unavailable", message: "primary unreachable" });
    await expect(
      callMethod(joined.socketPath, "account.add", {
        kind: "api-key",
        id: "acct-1",
        label: "Test",
        provider: "anthropic",
        apiKey: "sk-test-canary",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    proxy.up();
    await until(() => linkState(joined) === "connected", "reconnected");
    await callMethod(primary.socketPath, "bot.update", { id: "bot-a", key: randomUUID(), name: "Final" });
    await until(async () => {
      const listed = await callMethod(joined.socketPath, "bot.list", {});
      return listed.bots.some((bot) => bot.name === "Final");
    }, "resumed rename");
    const againPrimary = await callMethod(primary.socketPath, "bot.list", {});
    const againJoined = await callMethod(joined.socketPath, "bot.list", {});
    expect(againJoined.bots).toEqual(againPrimary.bots);
    expect(againJoined.conversations).toEqual(againPrimary.conversations);

    await stop(joined);
    const restarted = await startJoined(dataDir, home, url);
    await until(async () => {
      try {
        const listed = await callMethod(restarted.socketPath, "bot.list", {});
        return listed.bots.some((bot) => bot.name === "Final");
      } catch {
        return false;
      }
    }, "restarted cache");
  });

  it("keeps a client code and a joined code apart", async () => {
    const primary = await startPrimary();
    const url = `http://127.0.0.1:${String(primary.port)}`;
    const { home, dataDir } = tempHome();
    const code = await joinCode(primary, "client");

    await expect(startJoined(dataDir, home, url, { code })).rejects.toThrow(/issued for a client device/);
    expect(await readdir(dataDir)).not.toContain("join.json");
    const reused = await fetch(`${url}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, publicKey: newDeviceKey().publicKey, name: "test-box", kind: "client" }),
    });
    expect(reused.status).toBe(200);

    await expect(startJoined(dataDir, home, url, { code: "ABCDE-23456" })).rejects.toThrow(/unknown, used, or expired/);
    expect(await readdir(dataDir)).not.toContain("join.json");
  });

  it("keeps a primary's data directory and a joined one apart", async () => {
    const primary = await startPrimary();
    const url = `http://127.0.0.1:${String(primary.port)}`;
    await expect(startJoined(primary.dataDir, tempHome().home, url, { code: await joinCode(primary) })).rejects.toThrow(/belongs to a main device/);

    const { home, dataDir } = tempHome();
    await expect(startJoined(dataDir, home, url)).rejects.toThrow(/has not joined a main device/);
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary) });
    await stop(joined);

    await expect(startJoined(dataDir, home, url, { code: await joinCode(primary) })).rejects.toThrow(/already joined/);
    await expect(startJoined(dataDir, home, "http://127.0.0.1:1")).rejects.toThrow(/join another primary/);
    await expect(startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: quiet })).rejects.toThrow(/run classify serve --join/);
    await expect(startJoined(dataDir, home, "http://127.0.0.1:1/path")).rejects.toThrow(/no path/);
  });

  it("reports its capacity to the primary, and device.list returns it", async () => {
    const primary = await startPrimary();
    const url = `http://127.0.0.1:${String(primary.port)}`;
    const { home, dataDir } = tempHome();
    const events: EventFrame[] = [];
    const ticks: (() => void)[] = [];
    const intervals: number[] = [];
    const joined = await startJoined(dataDir, home, url, {
      code: await joinCode(primary),
      events,
      reportTimer: (tick, intervalMs) => {
        ticks.push(tick);
        intervals.push(intervalMs);
        return () => undefined;
      },
    });
    const id = joined.status().join?.device;
    const listed = async (socketPath: string) =>
      (await callMethod(socketPath, "device.list", {})).devices.find((device) => device.id === id);

    await until(async () => (await listed(primary.socketPath))?.state === "online", "the first report");
    expect(intervals).toEqual([30_000]);
    const first = await listed(primary.socketPath);
    expect(first?.capacity).toMatchObject({ workers: 0 });
    expect(first?.capacity?.cores).toBeGreaterThan(0);
    expect(first?.capacity?.totalMemory).toBeGreaterThanOrEqual(first?.capacity?.freeMemory ?? 0);
    await until(async () => (await listed(joined.socketPath))?.state === "online", "the state in the joined cache");

    const online = () => events.filter((frame) => frame.event === "device" && frame.data.id === id && frame.data.state === "online");
    await until(() => online().length >= 1, "the device event for the change of state");
    await createBot(primary, "before-report");
    await until(() => botEvents(events, "before-report").length === 1, "an event before the second report");
    const settled = online().length;
    for (const tick of ticks) tick();
    await until(
      async () => (await listed(primary.socketPath))?.capacity?.reportedAt !== first?.capacity?.reportedAt,
      "the second report",
    );
    await createBot(primary, "after-report");
    await until(() => botEvents(events, "after-report").length === 1, "an event after the second report");
    expect(online()).toHaveLength(settled);

    const cli = await run(["device", "report"], { env: { MARU_HOME: dataDir }, home });
    expect(cli.exitCode).toBe(0);
    expect(cli.stdout).toMatch(/^reported {2}\d+ cores? {2}load \d+\.\d{2} {2}free \d+\.\d of \d+\.\d GB {2}0 workers\n$/);
    const ls = await run(["device", "ls"], { env: { MARU_HOME: primary.dataDir }, home });
    expect(ls.stdout).toMatch(/joined {2}test-box {2}last seen \S+ {2}online {2}\d+ cores?/);

    await expect(
      callMethod(primary.socketPath, "device.report", { cores: 1, load: 0, totalMemory: 1, freeMemory: 1, workers: 0 }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("keeps the event loop running while a capacity probe is slow", async () => {
    const bin = mkdtempSync(join(tmpdir(), "slow-gpu-"));
    const pids = join(bin, "pids");
    await writeFile(join(bin, "nvidia-smi"), "#!/bin/sh\ntrap '' TERM\necho $$ >> \"$SLOW_PIDS\"\nexec sleep 4\n", { mode: 0o755 });
    const previousPath = process.env.PATH;
    const previousPids = process.env.SLOW_PIDS;
    process.env.SLOW_PIDS = pids;
    process.env.PATH = `${bin}:${previousPath ?? ""}`;
    let worst = 0;
    let at = Date.now();
    const probe = setInterval(() => {
      const now = Date.now();
      worst = Math.max(worst, now - at);
      at = now;
    }, 20);
    try {
      const primary = await startPrimary();
      const url = `http://127.0.0.1:${String(primary.port)}`;
      const { home, dataDir } = tempHome();
      const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary) });
      await until(() => linkState(joined) === "connected", "connected");
      await new Promise((resolve) => setTimeout(resolve, 4_500));
      clearInterval(probe);
      process.env.PATH = previousPath;
      expect(worst).toBeLessThan(2_000);
      expect(linkState(joined)).toBe("connected");
      expect(await readFile(join(dataDir, "logs", "daemon.log"), "utf8")).not.toContain("heartbeat-anomaly");
      const id = joined.status().join?.device;
      const listed = (await callMethod(primary.socketPath, "device.list", {})).devices.find((device) => device.id === id);
      expect(listed?.state).toBe("online");
      await stop(joined);
    } finally {
      clearInterval(probe);
      process.env.PATH = previousPath;
      if (previousPids === undefined) delete process.env.SLOW_PIDS;
      else process.env.SLOW_PIDS = previousPids;
      const written = await readFile(pids, "utf8").catch(() => "");
      for (const line of written.split("\n")) {
        const pid = Number(line.trim());
        if (Number.isSafeInteger(pid) && pid > 0) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            continue;
          }
        }
      }
      rmSync(bin, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("a dead link to the primary", () => {
  const noTimer: ReportTimer = () => () => undefined;

  async function reportedAt(primary: RunningDaemon, device: string | undefined): Promise<string | undefined> {
    const { devices } = await callMethod(primary.socketPath, "device.list", {});
    return devices.find((item) => item.id === device)?.capacity?.reportedAt;
  }

  async function logOf(dataDir: string): Promise<string> {
    return readFile(join(dataDir, "logs", "daemon.log"), "utf8");
  }

  it("reconnects and reports again when the primary closes the socket after hello", async () => {
    const primary = await startPrimary();
    const url = `http://127.0.0.1:${String(primary.port)}`;
    const { home, dataDir } = tempHome();
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary), reportTimer: noTimer });
    const device = joined.status().join?.device;
    await until(async () => (await reportedAt(primary, device)) !== undefined, "the first report");
    const first = await reportedAt(primary, device);

    primary.dropClients?.();

    await until(async () => (await reportedAt(primary, device)) !== first, "a fresh report after the reconnect");
    expect(linkState(joined)).toBe("connected");
    await until(async () => (await logOf(dataDir)).includes('"event":"join-dropped"'), "the drop in the joined log");
    expect(await logOf(dataDir)).toMatch(/"event":"join-dropped","state":"connected","code":1006/);
    await until(async () => (await logOf(primary.dataDir)).includes('"event":"device-dropped"'), "the drop in the primary log");
    expect(await logOf(primary.dataDir)).toContain(`"device":"${device ?? ""}","code":1006,"reason":"the server dropped its clients"`);
  });

  it("reconnects and reports again when the primary stops answering", async () => {
    // The primary drops a link after two unanswered pings and the joined side after idleMs of silence. Keep the
    // ping interval wide so a pong delayed by load cannot drop the link before the proxy goes silent.
    const primary = await startPrimary(250);
    const proxy = await startProxy(primary.port);
    const url = `http://127.0.0.1:${String(proxy.port)}`;
    const { home, dataDir } = tempHome();
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary), reportTimer: noTimer, idleMs: 1_000 });
    const device = joined.status().join?.device;
    await until(async () => (await reportedAt(primary, device)) !== undefined, "the first report");
    const first = await reportedAt(primary, device);

    proxy.silence();

    await until(async () => (await reportedAt(primary, device)) !== first, "a fresh report after the reconnect");
    expect(linkState(joined)).toBe("connected");
    // The logger writes through a stream, so a line may land after the reconnect is already visible.
    await until(
      async () => (await logOf(dataDir)).includes('"reason":"no frame or ping from the main device for 1000 ms"'),
      "the idle drop in the joined log",
    );
    await until(async () => (await logOf(primary.dataDir)).includes("no pong within 250 ms"), "the drop in the primary log");
    await until(
      async () => (await logOf(primary.dataDir)).includes(`"event":"device-dropped","device":"${device ?? ""}"`),
      "the device drop in the primary log",
    );
  });

  it("keeps the legacy reach first when a key reach is stored too", async () => {
    const primary = await startPrimary();
    const url = `http://127.0.0.1:${String(primary.port)}`;
    const { home, dataDir } = tempHome();
    const joined = await startJoined(dataDir, home, url, { code: await joinCode(primary) });
    await until(() => linkState(joined) === "connected", "connected");
    await stop(joined);
    const file = join(dataDir, "join.json");
    const record = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    record.reaches = [
      { kind: "address", url: `ws://127.0.0.1:${String(primary.port)}/` },
      {
        kind: "key",
        server: "a".repeat(26),
        publicKey: Buffer.alloc(32, 1).toString("base64url"),
        relays: ["http://127.0.0.1:1"],
      },
    ];
    await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);

    const again = await startJoined(dataDir, home, url);
    await until(() => linkState(again) === "connected", "connected over the legacy reach");
    expect(await logOf(dataDir)).not.toContain('"event":"join-key-reach"');
  });
});

describe("maru serve --join arguments", () => {
  it("needs --join for --code", async () => {
    const scratch = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "maru-args-"));
    try {
      const result = await run(["serve", "--code", "ABCDE-23456"], { env: { MARU_HOME: join(scratch, "maru") }, home: scratch });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("--code needs --join");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
