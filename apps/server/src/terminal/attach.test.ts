import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, describe } from "vitest";
import type { SpawnPty } from "@chaeyn/maru-runner";
import {
  applyFrame,
  createScreen,
  decodeFrame,
  encodeFrame,
  type ScreenState,
} from "@chaeyn/maru-protocol/terminal-state";
import { WebSocket, type RawData } from "ws";
import { openDatabase } from "../db/database.js";
import { runEnvOf } from "../daemon/run-env.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { attachTerminals } from "./attach.js";
import { createTicketStore, type TerminalGrant, type TicketStore } from "./tickets.js";

const PANE = 'echo ready; while read line; do echo "got:$line"; [ "$line" = bye ] && exit 0; done';

const REPLY_TIMEOUT_MS = 15_000;

const QUIET_MS = 500;

interface Harness {
  readonly daemon: RunningDaemon;
  readonly env: NodeJS.ProcessEnv;
  readonly tickets: TicketStore;
}

const scratch: string[] = [];

let harness: Harness | undefined;
let panes = 0;

function harnessOf(): Harness {
  if (harness === undefined) throw new Error("the harness is not ready");
  return harness;
}

function available(file: string, args: readonly string[]): boolean {
  try {
    execFileSync(file, [...args], { stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

function startPane(): string {
  const { env } = harnessOf();
  const session = `maru-test-${String(++panes)}`;
  execFileSync("tmux", ["-u", "new-session", "-d", "-s", session, "-n", "w", "sh", "-c", PANE], {
    env,
    stdio: "ignore",
  });
  return `${session}:w`;
}

function viewers(): string[] {
  const out = execFileSync("tmux", ["-u", "list-sessions", "-F", "#{session_name}"], {
    env: harnessOf().env,
    encoding: "utf8",
  });
  return out.split("\n").filter((name) => name.startsWith("maru-view-"));
}

function grantOf(target: string, mode: TerminalGrant["mode"]): TerminalGrant {
  return { mode, device: "dev-test", tmuxTarget: target, sshAlias: null, actor: "local", joined: false };
}

function terminalUrl(ticket: string): string {
  return `ws://127.0.0.1:${String(harnessOf().daemon.port)}/terminal/${ticket}`;
}

function bufferText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return "";
}

function rawBytes(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function screenText(screen: ScreenState): string {
  const lines: string[] = [];
  for (let row = 0; row < screen.rows; row++) {
    let line = "";
    for (let x = 0; x < screen.cols; x++) {
      line += screen.cells[row * screen.cols + x]?.char ?? " ";
    }
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}

interface Attached {
  readonly socket: WebSocket;
  text(): string;
  waitForText(pattern: string, timeoutMs: number): Promise<void>;
  closed(): Promise<{ readonly code: number; readonly reason: string }>;
}

function attach(url: string): Promise<Attached> {
  const socket = new WebSocket(url);
  let accumulated = "";
  const waiters = new Set<{ readonly pattern: string; readonly done: () => void }>();
  const closed = new Promise<{ readonly code: number; readonly reason: string }>((resolve) => {
    socket.on("close", (code, reason) => {
      resolve({ code, reason: Buffer.from(reason).toString("utf8") });
    });
  });
  socket.on("message", (data, isBinary) => {
    if (isBinary) accumulated += bufferText(data);
    for (const waiter of [...waiters]) {
      if (!accumulated.includes(waiter.pattern)) continue;
      waiters.delete(waiter);
      waiter.done();
    }
  });
  return new Promise((resolve, reject) => {
    socket.on("open", () => {
      resolve({
        socket,
        text: () => accumulated,
        waitForText: (pattern, timeoutMs) =>
          new Promise<void>((done, fail) => {
            if (accumulated.includes(pattern)) {
              done();
              return;
            }
            const entry = {
              pattern,
              done: () => {
                clearTimeout(timer);
                done();
              },
            };
            const timer = setTimeout(() => {
              waiters.delete(entry);
              fail(new Error(`no ${pattern} within ${String(timeoutMs)} ms`));
            }, timeoutMs);
            waiters.add(entry);
          }),
        closed: () => closed,
      });
    });
    socket.on("error", reject);
    socket.on("unexpected-response", (_request, response) => {
      reject(new Error(`unexpected response ${String(response.statusCode)}`));
    });
  });
}

function settle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function refusal(url: string): Promise<number> {
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    socket.on("unexpected-response", (_request, response) => {
      const status = response.statusCode ?? 0;
      response.destroy();
      socket.terminate();
      resolve(status);
    });
    socket.on("error", reject);
  });
}

function quote(value: string): string {
  return `'${value.split("'").join(`'\\''`)}'`;
}

const spawnScript: SpawnPty = (file, args, options) => {
  const command = [file, ...args].map(quote).join(" ");
  const child = spawn("script", ["-qfec", command, "/dev/null"], {
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const dataListeners: ((data: string) => void)[] = [];
  const exitListeners: ((event: { exitCode: number }) => void)[] = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    for (const listener of dataListeners) listener(chunk);
  });
  child.on("exit", (code) => {
    for (const listener of exitListeners) listener({ exitCode: code ?? 0 });
  });
  return {
    pid: child.pid ?? 0,
    onData(listener) {
      dataListeners.push(listener);
      return {
        dispose: () => {
          const at = dataListeners.indexOf(listener);
          if (at >= 0) dataListeners.splice(at, 1);
        },
      };
    },
    onExit(listener) {
      exitListeners.push(listener);
      return {
        dispose: () => {
          const at = exitListeners.indexOf(listener);
          if (at >= 0) exitListeners.splice(at, 1);
        },
      };
    },
    write: (data) => {
      child.stdin.write(data);
    },
    resize: () => undefined,
    kill: () => {
      child.kill();
    },
  };
};

interface Stub {
  readonly url: (ticket: string) => string;
  readonly store: TicketStore;
  readonly advance: (ms: number) => void;
  readonly close: () => Promise<void>;
}

async function stubServer(spawnPty?: SpawnPty): Promise<Stub> {
  let offset = 0;
  const store = createTicketStore(() => new Date(Date.now() + offset), 1_000);
  const runEnv = harness === undefined ? process.env : harness.env;
  const terminals = attachTerminals({ tickets: store, dataDir: tmpdir(), runEnv, db: openDatabase(":memory:") }, () =>
    spawnPty === undefined ? Promise.reject(new Error("the stub has no pty")) : Promise.resolve(spawnPty),
  );
  const server = createServer();
  server.on("upgrade", (request, socket, head) => {
    terminals.handle(request, socket, head);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the stub has no port");
  return {
    url: (ticket) => `ws://127.0.0.1:${String(address.port)}/terminal/${ticket}`,
    store,
    advance: (ms) => {
      offset += ms;
    },
    close: async () => {
      await terminals.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}

describe.skipIf(!available("script", ["--version"]) || !available("tmux", ["-V"]))("terminal attach", () => {
  beforeAll(async () => {
    const { home, dataDir } = tempHome();
    const box = mkdtempSync(join(tmpdir(), "mt-"));
    scratch.push(box);
    const tmuxDir = join(box, "tmux");
    mkdirSync(tmuxDir, { recursive: true });
    const env = runEnvOf({ ...process.env, HOME: home, TMUX_TMPDIR: tmuxDir });
    let store: TicketStore | undefined;
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      env: {},
      stderr: () => undefined,
      runEnv: env,
      loadPty: () => Promise.resolve(spawnScript),
      ready: (services) => {
        store = services.tickets;
      },
    });
    if (store === undefined) throw new Error("the daemon is not ready");
    harness = { daemon, env, tickets: store };
  });

  afterAll(async () => {
    if (harness !== undefined) {
      await harness.daemon.close();
      try {
        execFileSync("tmux", ["-u", "kill-server"], { env: harness.env, timeout: 5_000, stdio: "ignore" });
      } catch {
        harness = undefined;
      }
    }
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
    removeTempHomes();
  });

  it("sends the pane output to a watch client", async () => {
    const target = startPane();
    const ticket = harnessOf().tickets.issue(grantOf(target, "watch")).ticket;
    const client = await attach(terminalUrl(ticket));
    await client.waitForText("ready", REPLY_TIMEOUT_MS);
    client.socket.close();
  });

  it("writes control input and drops watch input", async () => {
    const control = await attach(
      terminalUrl(harnessOf().tickets.issue(grantOf(startPane(), "control")).ticket),
    );
    await control.waitForText("ready", REPLY_TIMEOUT_MS);
    control.socket.send(Buffer.from("hello\r"), { binary: true });
    await control.waitForText("got:hello", REPLY_TIMEOUT_MS);
    control.socket.close();

    const watch = await attach(
      terminalUrl(harnessOf().tickets.issue(grantOf(startPane(), "watch")).ticket),
    );
    await watch.waitForText("ready", REPLY_TIMEOUT_MS);
    watch.socket.send(Buffer.from("hello\r"), { binary: true });
    await settle(QUIET_MS);
    expect(watch.text()).not.toContain("got:");
    watch.socket.close();
  });

  it("refuses a used ticket and an expired ticket", async () => {
    const used = harnessOf().tickets.issue(grantOf(startPane(), "watch")).ticket;
    const first = await attach(terminalUrl(used));
    await first.waitForText("ready", REPLY_TIMEOUT_MS);
    expect(await refusal(terminalUrl(used))).toBe(403);
    first.socket.close();
    expect(await refusal(terminalUrl("unknown"))).toBe(403);

    const stub = await stubServer();
    try {
      const late = stub.store.issue(grantOf("maru-test:w", "watch")).ticket;
      stub.advance(2_000);
      expect(await refusal(stub.url(late))).toBe(403);
    } finally {
      await stub.close();
    }
  });

  it("answers 503 when the pty cannot be loaded", async () => {
    const stub = await stubServer();
    try {
      const ticket = stub.store.issue(grantOf("maru-test:w", "watch")).ticket;
      expect(await refusal(stub.url(ticket))).toBe(503);
    } finally {
      await stub.close();
    }
  });

  it("opens at 80x24 and applies only valid resize frames", async () => {
    const sizes: string[] = [];
    const written: string[] = [];
    const fake: SpawnPty = (_file, _args, options) => {
      sizes.push(`${String(options.cols)}x${String(options.rows)}`);
      return {
        pid: 0,
        onData: (listener) => {
          listener("open");
          return { dispose: () => undefined };
        },
        onExit: () => ({ dispose: () => undefined }),
        write: (data) => {
          written.push(data);
        },
        resize: (cols, rows) => {
          sizes.push(`${String(cols)}x${String(rows)}`);
        },
        kill: () => undefined,
      };
    };
    const stub = await stubServer(fake);
    try {
      const client = await attach(stub.url(stub.store.issue(grantOf(startPane(), "watch")).ticket));
      await client.waitForText("open", REPLY_TIMEOUT_MS);
      client.socket.send(JSON.stringify({ type: "resize", cols: 1, rows: 40 }));
      client.socket.send(JSON.stringify({ type: "resize", cols: 120, rows: 501 }));
      client.socket.send(JSON.stringify({ type: "resize", cols: 120.5, rows: 40 }));
      client.socket.send("not json");
      client.socket.send(Buffer.from("typed"), { binary: true });
      client.socket.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
      await expect.poll(() => sizes, { timeout: REPLY_TIMEOUT_MS, interval: 20 }).toEqual(["80x24", "120x40"]);
      expect(written).toEqual([]);
      client.socket.close();
      await client.closed();
    } finally {
      await stub.close();
    }
  });

  it("removes the viewer session when the client leaves", async () => {
    const client = await attach(terminalUrl(harnessOf().tickets.issue(grantOf(startPane(), "watch")).ticket));
    await client.waitForText("ready", REPLY_TIMEOUT_MS);
    expect(viewers()).toHaveLength(1);
    client.socket.close();
    await client.closed();
    await expect.poll(viewers, { timeout: REPLY_TIMEOUT_MS, interval: 50 }).toHaveLength(0);
  });

  it("closes with the exit code when the pane ends", async () => {
    const client = await attach(
      terminalUrl(harnessOf().tickets.issue(grantOf(startPane(), "control")).ticket),
    );
    await client.waitForText("ready", REPLY_TIMEOUT_MS);
    client.socket.send(Buffer.from("bye\r"), { binary: true });
    const closed = await client.closed();
    expect(closed.code).toBe(1000);
    expect(closed.reason.startsWith("exit:")).toBe(true);
  });

  it("sends state frames to a state ticket and keeps the raw stream for a raw ticket", async () => {
    const stateTicket = harnessOf().tickets.issue({
      ...grantOf(startPane(), "control"),
      state: true,
    }).ticket;
    const client = await attach(terminalUrl(stateTicket));
    let screen = createScreen(80, 24);
    const states: number[] = [];
    client.socket.on("message", (data, isBinary) => {
      if (!isBinary) return;
      const frame = decodeFrame(rawBytes(data));
      if (frame.kind !== "screen") return;
      screen = applyFrame(screen, frame);
      states.push(frame.state);
      client.socket.send(
        Buffer.from(encodeFrame({ kind: "ack", stream: 0, state: frame.state })),
        { binary: true },
      );
    });
    await expect
      .poll(() => screenText(screen), { timeout: REPLY_TIMEOUT_MS, interval: 20 })
      .toContain("ready");
    client.socket.send(
      Buffer.from(
        encodeFrame({
          kind: "input",
          stream: 0,
          seq: 1,
          bytes: Buffer.from("hello\r"),
        }),
      ),
      { binary: true },
    );
    await expect
      .poll(() => screenText(screen), { timeout: REPLY_TIMEOUT_MS, interval: 20 })
      .toContain("got:hello");
    expect(states.length).toBeGreaterThan(1);
    client.socket.close();

    const raw = await attach(
      terminalUrl(harnessOf().tickets.issue(grantOf(startPane(), "control")).ticket),
    );
    await raw.waitForText("ready", REPLY_TIMEOUT_MS);
    raw.socket.send(Buffer.from("hello\r"), { binary: true });
    await raw.waitForText("got:hello", REPLY_TIMEOUT_MS);
    raw.socket.close();
  });

  it("still answers a protocol client with the challenge", async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${String(harnessOf().daemon.port)}`);
    const first = await new Promise<string>((resolve, reject) => {
      socket.on("message", (data) => {
        resolve(bufferText(data));
      });
      socket.on("error", reject);
    });
    expect(JSON.parse(first)).toMatchObject({ event: "challenge" });
    socket.close();
  });
});
