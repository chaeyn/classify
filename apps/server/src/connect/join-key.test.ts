import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { DEVICE_CHUNK_BYTES } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import type { DaemonStatus } from "../daemon/status.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { readJoin } from "../join/files.js";

const quiet = () => undefined;
const running: RunningDaemon[] = [];
const relays: Relay[] = [];

type JoinedDaemon = RunningDaemon & { status(): DaemonStatus };

interface Relay {
  readonly url: string;
  readonly registered: Promise<void>;
  close(): Promise<void>;
}

function bytes(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

async function startRelay(): Promise<Relay> {
  const http: Server = createServer();
  const wss = new WebSocketServer({ server: http, maxPayload: 1_048_576, perMessageDeflate: false });
  let serverSocket: WebSocket | null = null;
  const clients = new Map<number, WebSocket>();
  let nextClientId = 1;
  let markRegistered: () => void = () => undefined;
  const registered = new Promise<void>((resolve) => {
    markRegistered = resolve;
  });
  wss.on("connection", (socket, request) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.searchParams.get("role") === "server") {
      serverSocket = socket;
      socket.send(JSON.stringify({ nonce: "test-nonce" }));
      socket.on("message", (data, isBinary) => {
        if (!isBinary) {
          const frame = JSON.parse(bytes(data).toString("utf8")) as { key?: string; sig?: string };
          if (typeof frame.key === "string" && typeof frame.sig === "string") {
            socket.send(JSON.stringify({ ok: true }));
            markRegistered();
          }
          return;
        }
        const frame = bytes(data);
        if (frame.length < 4) return;
        const id = frame.readUInt32BE(0);
        const payload = frame.subarray(4);
        const client = clients.get(id);
        if (payload.length === 0) {
          client?.close();
          return;
        }
        if (client !== undefined && client.readyState === WebSocket.OPEN) client.send(payload);
      });
      socket.on("close", () => {
        if (serverSocket === socket) serverSocket = null;
        for (const client of clients.values()) client.terminate();
        clients.clear();
      });
      return;
    }
    const id = nextClientId;
    nextClientId += 1;
    clients.set(id, socket);
    socket.on("message", (data, isBinary) => {
      if (!isBinary) return;
      if (serverSocket === null || serverSocket.readyState !== WebSocket.OPEN) return;
      const payload = bytes(data);
      const frame = Buffer.allocUnsafe(4 + payload.length);
      frame.writeUInt32BE(id, 0);
      frame.set(payload, 4);
      serverSocket.send(frame);
    });
    socket.on("close", () => {
      clients.delete(id);
      if (serverSocket === null || serverSocket.readyState !== WebSocket.OPEN) return;
      const frame = Buffer.alloc(4);
      frame.writeUInt32BE(id, 0);
      serverSocket.send(frame);
    });
  });
  await new Promise<void>((resolve) => {
    http.listen(0, "127.0.0.1", resolve);
  });
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const relay: Relay = {
    url: `http://127.0.0.1:${String(address.port)}`,
    registered,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => {
        wss.close(() => {
          resolve();
        });
      });
      http.closeAllConnections();
      await new Promise<void>((resolve) => {
        http.close(() => {
          resolve();
        });
      });
    },
  };
  relays.push(relay);
  return relay;
}

async function until(check: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

afterEach(async () => {
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  for (const relay of relays.splice(0).reverse()) await relay.close();
  removeTempHomes();
});

describe("joined devices over Connect", () => {
  it("pairs by link and connects by server key with no URL, then copies files on channel 3", async () => {
    const relay = await startRelay();
    const primary = tempHome();
    mkdirSync(primary.dataDir, { recursive: true });
    writeFileSync(join(primary.dataDir, "relays.json"), `${JSON.stringify({ relays: [relay.url] })}\n`);
    const main = await startDaemon({
      dataDir: primary.dataDir,
      home: primary.home,
      port: 0,
      platform: "linux",
      env: {},
      stderr: quiet,
    });
    running.push(main);
    await relay.registered;

    const paired = await run(["device", "pair", "Joined laptop", "--joined"], {
      env: { MARU_HOME: primary.dataDir },
      home: primary.home,
    });
    expect(paired.exitCode, paired.stderr).toBe(0);
    const link = /^link: (\S+)$/m.exec(paired.stdout)?.[1];
    if (link === undefined) throw new Error("device pair printed no link");

    const joined = tempHome();
    const joinedCli = await run(["join", link], {
      env: { MARU_HOME: joined.dataDir },
      home: joined.home,
    });
    expect(joinedCli.exitCode, joinedCli.stderr).toBe(0);
    const record = await readJoin(joined.dataDir);
    expect(record?.primary).toMatch(/^maru:\/\//);
    expect(record?.primary).not.toMatch(/^https?:/);
    expect(record?.reaches?.some((reach) => reach.kind === "key")).toBe(true);
    expect(record?.reaches?.some((reach) => reach.kind !== "key")).toBe(false);
    const device = record?.device;
    if (device === undefined) throw new Error("join record has no device");

    const daemon = await startDaemon({
      dataDir: joined.dataDir,
      home: joined.home,
      port: 0,
      join: record?.primary ?? "",
      retryMs: 20,
      stderr: quiet,
    });
    running.push(daemon);
    if (!("status" in daemon)) throw new Error("not a joined daemon");
    const joinedDaemon = daemon as JoinedDaemon;
    await until(() => joinedDaemon.status().join?.state === "connected", "the joined link to connect by key");

    const content = Buffer.alloc(DEVICE_CHUNK_BYTES + 1234);
    for (let index = 0; index < content.length; index += 1) content[index] = index % 251;
    writeFileSync(join(joined.home, "source.bin"), content);

    const first = await callMethod(main.socketPath, "device.pull", { device, path: "~/source.bin", offset: 0 });
    expect(first.size).toBe(content.length);
    expect(Buffer.from(first.data, "base64")).toEqual(content.subarray(0, DEVICE_CHUNK_BYTES));
    const second = await callMethod(main.socketPath, "device.pull", {
      device,
      path: "~/source.bin",
      offset: DEVICE_CHUNK_BYTES,
    });
    expect(second.size).toBe(content.length);
    expect(Buffer.from(second.data, "base64")).toEqual(content.subarray(DEVICE_CHUNK_BYTES));

    const pushed = await callMethod(main.socketPath, "device.push", {
      device,
      transfer: "t-key",
      path: "~/dest.bin",
      offset: 0,
      data: content.subarray(0, DEVICE_CHUNK_BYTES).toString("base64"),
      end: "more",
    });
    expect(pushed.bytes).toBe(DEVICE_CHUNK_BYTES);
    const pushedLast = await callMethod(main.socketPath, "device.push", {
      device,
      transfer: "t-key",
      path: "~/dest.bin",
      offset: DEVICE_CHUNK_BYTES,
      data: content.subarray(DEVICE_CHUNK_BYTES).toString("base64"),
      end: "last",
    });
    expect(pushedLast.bytes).toBe(content.length);
    expect(readFileSync(join(joined.home, "dest.bin")).equals(content)).toBe(true);
  }, 20_000);
});
