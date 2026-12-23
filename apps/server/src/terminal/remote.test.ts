import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Pty, SpawnPty } from "@chaeyn/classify-runner";
import { WebSocket, type RawData } from "ws";
import { callMethod } from "../cli/client.js";
import { runEnvOf } from "../daemon/run-env.js";
import { tempHome } from "../daemon/temp-home.test-util.js";
import { deviceAsks } from "../join/ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import { AGENT_SCRIPT, bootTmuxWorld, closeTmuxWorlds, killTestTmux, registerTestTmuxDir, until, type TmuxWorld } from "../workers/tmux-world.test-util.js";
import { roomyReading } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";

const REPLY_TIMEOUT_MS = 20_000;

interface FakePty {
  readonly spawnPty: SpawnPty;
  readonly writes: string[];
  readonly resizes: { readonly cols: number; readonly rows: number }[];
  readonly killed: () => boolean;
  emit: (data: string) => void;
  exit: (exitCode: number) => void;
}

function fakePty(): FakePty {
  const writes: string[] = [];
  const resizes: { cols: number; rows: number }[] = [];
  const dataListeners: ((data: string) => void)[] = [];
  const exitListeners: ((event: { exitCode: number }) => void)[] = [];
  const pending: string[] = [];
  let killed = false;
  const pty: Pty = {
    pid: 1,
    onData: (listener) => {
      dataListeners.push(listener);
      for (const chunk of pending.splice(0)) listener(chunk);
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
    spawnPty: () => pty,
    writes,
    resizes,
    killed: () => killed,
    emit: (data) => {
      if (dataListeners.length === 0) {
        pending.push(data);
        return;
      }
      for (const listener of dataListeners) listener(data);
    },
    exit: (exitCode) => {
      for (const listener of exitListeners) listener({ exitCode });
    },
  };
}

interface Joined {
  readonly device: string;
  readonly work: string;
  readonly daemon: JoinedDaemon;
}

const daemons: JoinedDaemon[] = [];
const tmuxEnvs: NodeJS.ProcessEnv[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
  for (const env of tmuxEnvs.splice(0)) killTestTmux(env);
  await closeTmuxWorlds();
});

async function pairJoined(world: TmuxWorld, fake: FakePty): Promise<Joined> {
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
    loadPty: () => Promise.resolve(fake.spawnPty),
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
  return { device, work, daemon };
}

async function startWorker(world: TmuxWorld, joined: Joined): Promise<string> {
  const started = await callMethod(world.daemon.socketPath, "worker.start", {
    id: "wrk-far",
    title: "Far",
    kind: "local-agent",
    prompt: "Say hello",
    bot: "bot-1",
    engine: "claude",
    folder: joined.work,
    device: joined.device,
  });
  if (started.status !== "running") throw new Error(`the worker is ${started.status}`);
  return started.id;
}

function bufferText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return "";
}

interface Client {
  readonly socket: WebSocket;
  readonly text: () => string;
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>;
}

function attach(url: string): Promise<Client> {
  const socket = new WebSocket(url);
  let accumulated = "";
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.on("close", (code, reason) => {
      resolve({ code, reason: Buffer.from(reason).toString("utf8") });
    });
  });
  socket.on("message", (data, isBinary) => {
    if (isBinary) accumulated += bufferText(data);
  });
  return new Promise((resolve, reject) => {
    socket.on("open", () => {
      resolve({ socket, text: () => accumulated, closed });
    });
    socket.on("error", reject);
    socket.on("unexpected-response", (_request, response) => {
      reject(new Error(`unexpected response ${String(response.statusCode)}`));
    });
  });
}

function terminalUrl(port: number, ticket: string): string {
  return `ws://127.0.0.1:${String(port)}/terminal/${ticket}`;
}

describe("a terminal on a joined device", () => {
  it("relays the device's pty through the primary", async () => {
    const world = await bootTmuxWorld();
    const fake = fakePty();
    const joined = await pairJoined(world, fake);
    const worker = await startWorker(world, joined);

    const opened = await callMethod(world.daemon.socketPath, "terminal.open", {
      target: { kind: "worker", id: worker },
      mode: "control",
    });
    const client = await attach(terminalUrl(world.daemon.port, opened.ticket));

    fake.emit("ready\n");
    await expect.poll(() => client.text(), { timeout: REPLY_TIMEOUT_MS, interval: 20 }).toContain("ready");

    client.socket.send(Buffer.from("typed", "utf8"), { binary: true });
    await expect.poll(() => fake.writes, { timeout: REPLY_TIMEOUT_MS, interval: 20 }).toContain("typed");

    client.socket.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
    await expect.poll(() => fake.resizes, { timeout: REPLY_TIMEOUT_MS, interval: 20 }).toContainEqual({ cols: 120, rows: 40 });

    client.socket.close();
    await expect.poll(() => fake.killed(), { timeout: REPLY_TIMEOUT_MS, interval: 20 }).toBe(true);
  }, 60_000);

  it("closes the client with exit code 1 when the device goes away", async () => {
    const world = await bootTmuxWorld();
    const fake = fakePty();
    const joined = await pairJoined(world, fake);
    const worker = await startWorker(world, joined);

    const opened = await callMethod(world.daemon.socketPath, "terminal.open", {
      target: { kind: "worker", id: worker },
      mode: "control",
    });
    const client = await attach(terminalUrl(world.daemon.port, opened.ticket));
    fake.emit("ready\n");
    await expect.poll(() => client.text(), { timeout: REPLY_TIMEOUT_MS, interval: 20 }).toContain("ready");

    daemons.splice(daemons.indexOf(joined.daemon), 1);
    await joined.daemon.close();
    const closed = await client.closed;
    expect(closed.code).toBe(1000);
    expect(closed.reason).toBe("exit:1");
  }, 60_000);

  it("drops watch-mode input and refuses a terminal upgrade on the device", async () => {
    const world = await bootTmuxWorld();
    const fake = fakePty();
    const joined = await pairJoined(world, fake);
    const worker = await startWorker(world, joined);

    const opened = await callMethod(world.daemon.socketPath, "terminal.open", {
      target: { kind: "worker", id: worker },
      mode: "watch",
    });
    const client = await attach(terminalUrl(world.daemon.port, opened.ticket));
    fake.emit("ready\n");
    await expect.poll(() => client.text(), { timeout: REPLY_TIMEOUT_MS, interval: 20 }).toContain("ready");
    client.socket.send(Buffer.from("typed", "utf8"), { binary: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fake.writes).toEqual([]);
    client.socket.close();

    const upgraded = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(terminalUrl(joined.daemon.port, "whatever"));
      socket.on("open", () => {
        socket.terminate();
        resolve(true);
      });
      socket.on("unexpected-response", (_request, response) => {
        response.destroy();
        socket.terminate();
        resolve(false);
      });
      socket.on("error", () => {
        resolve(false);
      });
    });
    expect(upgraded).toBe(false);
  }, 60_000);
});
