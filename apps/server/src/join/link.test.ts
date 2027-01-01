import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@chaeyn/classify-protocol";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { PrimaryLink, UNREADABLE_REASON } from "./link.js";

interface FakePrimary {
  readonly url: string;
  readonly hellos: number;
  readonly pongs: number;
  readonly upgradeHeaders: readonly Record<string, string | string[] | undefined>[];
  readonly closes: { readonly code: number; readonly reason: string }[];
  send(frame: object): void;
  ping(): void;
  cut(): void;
  close(): Promise<void>;
}

interface Logged {
  readonly level: string;
  readonly event: string;
  readonly fields?: Readonly<Record<string, string | number>>;
}

const JOINED_FIELDS = [
  "autoPongHandled",
  "autoPongSkipped",
  "maxBufferedBytes",
  "maxEventLoopDelayMs",
  "maxOutstandingMs",
  "maxPingIntervalMs",
  "missing",
  "pings",
  "side",
  "trigger",
  "windowMs",
];

const primaries: FakePrimary[] = [];
const links: PrimaryLink[] = [];

afterEach(async () => {
  for (const link of links.splice(0)) await link.stop();
  for (const primary of primaries.splice(0)) await primary.close();
});

async function startPrimary(helloResult: object): Promise<FakePrimary> {
  const http = createServer();
  const server = new WebSocketServer({ server: http, maxPayload: 1_048_576, perMessageDeflate: false });
  await new Promise<void>((resolve) => {
    http.listen(0, "127.0.0.1", resolve);
  });
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  let current: WebSocket | null = null;
  let hellos = 0;
  let pongs = 0;
  const upgradeHeaders: Record<string, string | string[] | undefined>[] = [];
  const closes: { code: number; reason: string }[] = [];
  server.on("connection", (socket, request) => {
    current = socket;
    upgradeHeaders.push({ ...request.headers });
    socket.on("pong", () => {
      pongs += 1;
    });
    socket.on("close", (code, reason) => {
      closes.push({ code, reason: reason.toString("utf8") });
    });
    socket.on("message", (data: RawData) => {
      if (!Buffer.isBuffer(data)) return;
      const frame = JSON.parse(data.toString("utf8")) as { id: number; method: string };
      if (frame.method !== "hello") return;
      hellos += 1;
      socket.send(JSON.stringify({ id: frame.id, ok: true, result: helloResult }));
    });
    socket.send(JSON.stringify({ event: "challenge", seq: 0, data: { nonce: "bm9uY2U", protocol: PROTOCOL_VERSION } }));
  });
  const primary: FakePrimary = {
    url: `ws://127.0.0.1:${String(address.port)}/`,
    get hellos() {
      return hellos;
    },
    get pongs() {
      return pongs;
    },
    upgradeHeaders,
    closes,
    send: (frame) => {
      current?.send(JSON.stringify(frame));
    },
    ping: () => {
      current?.ping();
    },
    cut: () => {
      current?.terminate();
    },
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => {
          http.close(() => {
            resolve();
          });
        });
      }),
  };
  primaries.push(primary);
  return primary;
}

function startLink(
  primary: FakePrimary,
  logged: string[],
  headers?: (url: string) => Readonly<Record<string, string>> | undefined,
): PrimaryLink {
  const link = new PrimaryLink({
    socketUrl: primary.url,
    device: "dev-1",
    privateKey: generateKeyPairSync("ed25519").privateKey,
    lastSeq: null,
    log: (_level, event) => logged.push(event),
    onSeq: () => undefined,
    ...(headers === undefined ? {} : { headers }),
    retryMs: 10,
  });
  links.push(link);
  link.start();
  return link;
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("a joined link reading a newer primary", () => {
  it("stays connected when the hello result and events carry fields it does not know", async () => {
    const primary = await startPrimary({ device: "dev-1", eventSeq: 4, dataId: "data-1", region: "later" });
    const logged: string[] = [];
    const link = startLink(primary, logged);
    await until(() => link.state() === "connected", "the link to connect");
    primary.send({ event: "later.thing", seq: 5, data: { any: 1 } });
    primary.send({ event: "read", seq: 6, data: { conversation: "c", readSeq: 1, unread: 0, later: true } });
    await until(() => link.lastSeq() === 6, "the read event");
    expect(link.state()).toBe("connected");
    expect(primary.hellos).toBe(1);
    expect(logged).not.toContain("join-dropped");
  });

  it("stops dialing and tells the primary why when a frame still cannot be read", async () => {
    const primary = await startPrimary({ device: "dev-1", eventSeq: 4 });
    const logged: string[] = [];
    const link = startLink(primary, logged);
    await until(() => link.state() === "connected", "the link to connect");
    primary.send({ event: "read", seq: 5, data: { conversation: "c", readSeq: -1, unread: 0 } });
    await until(() => primary.closes.length === 1, "the link to close");
    expect(primary.closes[0]).toEqual({ code: 1003, reason: UNREADABLE_REASON });
    expect(link.state()).toBe("version-mismatch");
    expect(logged).toEqual(expect.arrayContaining(["join-unreadable", "join-stopped"]));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(primary.hellos).toBe(1);
    expect(logged).not.toContain("join-dropped");
  });

  it("records joined ping handling and observable auto-pong without claiming receipt", async () => {
    const primary = await startPrimary({ device: "dev-1", eventSeq: 1 });
    const logs: Logged[] = [];
    const listeners = new Set<(delayMs: number) => void>();
    let current = 1_000;
    const link = new PrimaryLink({
      socketUrl: primary.url,
      device: "dev-1",
      privateKey: generateKeyPairSync("ed25519").privateKey,
      lastSeq: null,
      log: (level, event, fields) => {
        logs.push({ level, event, ...(fields === undefined ? {} : { fields }) });
      },
      onSeq: () => undefined,
      retryMs: 10,
      heartbeat: {
        now: () => current,
        sampler: {
          subscribe(listener) {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        },
        eventLoopDelayMs: 1_000,
        rateLimitMs: 10_000,
      },
    });
    links.push(link);
    link.start();
    await until(() => link.state() === "connected", "the link to connect");
    primary.ping();
    await until(() => primary.pongs === 1, "the first auto-pong");
    current += 25_000;
    primary.ping();
    await until(() => primary.pongs === 2, "the second auto-pong");
    expect(logs.filter((entry) => entry.event === "heartbeat-anomaly")).toEqual([]);
    current += 1_000;
    for (const listener of [...listeners]) listener(1_500);
    const summaries = logs.filter((entry) => entry.event === "heartbeat-anomaly");
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.level).toBe("warn");
    expect(summaries[0]?.fields).toMatchObject({
      side: "joined",
      trigger: "event-loop-delay",
      windowMs: 26_000,
      pings: 2,
      autoPongHandled: 2,
      autoPongSkipped: 0,
      missing: 0,
      maxPingIntervalMs: 25_000,
      maxEventLoopDelayMs: 1_500,
    });
    expect(summaries[0]?.fields).not.toHaveProperty("pongs");
    expect(summaries[0]?.fields).not.toHaveProperty("maxPongTurnaroundMs");
    expect(Object.keys(summaries[0]?.fields ?? {}).sort()).toEqual(JOINED_FIELDS);
  });

  it("clears joined diagnostics on reconnect", async () => {
    const primary = await startPrimary({ device: "dev-1", eventSeq: 1 });
    const logs: Logged[] = [];
    const listeners = new Set<(delayMs: number) => void>();
    let current = 0;
    const link = new PrimaryLink({
      socketUrl: primary.url,
      device: "dev-1",
      privateKey: generateKeyPairSync("ed25519").privateKey,
      lastSeq: null,
      log: (level, event, fields) => {
        logs.push({ level, event, ...(fields === undefined ? {} : { fields }) });
      },
      onSeq: () => undefined,
      retryMs: 10,
      heartbeat: {
        now: () => current,
        sampler: {
          subscribe(listener) {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        },
        eventLoopDelayMs: 1_000,
        rateLimitMs: 10_000,
      },
    });
    links.push(link);
    link.start();
    await until(() => link.state() === "connected", "the link to connect");
    primary.ping();
    await until(() => primary.pongs === 1, "the first auto-pong");
    current += 1_000;
    for (const listener of [...listeners]) listener(1_500);
    expect(logs.filter((entry) => entry.event === "heartbeat-anomaly")).toHaveLength(1);
    expect(listeners.size).toBe(1);
    primary.cut();
    await until(() => primary.hellos >= 2, "the reconnect hello");
    await until(() => link.state() === "connected", "the reconnected link");
    expect(listeners.size).toBe(1);
    primary.ping();
    await until(() => primary.pongs === 2, "the second auto-pong");
    current += 1_000;
    for (const listener of [...listeners]) listener(1_500);
    const summaries = logs.filter((entry) => entry.event === "heartbeat-anomaly");
    expect(summaries).toHaveLength(2);
    expect(summaries[1]?.fields).toMatchObject({
      side: "joined",
      trigger: "event-loop-delay",
      windowMs: 1_000,
      pings: 1,
      autoPongHandled: 1,
      autoPongSkipped: 0,
      maxPingIntervalMs: 0,
    });
  });

  it("records a joined missing ping on the idle timeout and clears it on stop", async () => {
    const primary = await startPrimary({ device: "dev-1", eventSeq: 1 });
    const logs: Logged[] = [];
    const link = new PrimaryLink({
      socketUrl: primary.url,
      device: "dev-1",
      privateKey: generateKeyPairSync("ed25519").privateKey,
      lastSeq: null,
      log: (level, event, fields) => {
        logs.push({ level, event, ...(fields === undefined ? {} : { fields }) });
      },
      onSeq: () => undefined,
      retryMs: 1_000,
      idleMs: 100,
    });
    links.push(link);
    link.start();
    await until(() => link.state() === "connected", "the link to connect");
    await until(
      () => logs.some((entry) => entry.event === "heartbeat-anomaly"),
      "the joined heartbeat summary",
    );
    const summaries = logs.filter((entry) => entry.event === "heartbeat-anomaly");
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.level).toBe("warn");
    expect(summaries[0]?.fields).toMatchObject({
      side: "joined",
      trigger: "missing-ping",
      pings: 0,
      autoPongHandled: 0,
      autoPongSkipped: 0,
      missing: 1,
    });
    expect(Object.keys(summaries[0]?.fields ?? {}).sort()).toEqual(JOINED_FIELDS);
    await link.stop();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(logs.filter((entry) => entry.event === "heartbeat-anomaly")).toHaveLength(1);
  });

  it("attaches dynamic upgrade headers on initial connect and reconnect, and omits them when unset", async () => {
    const primary = await startPrimary({ device: "dev-1", eventSeq: 1 });
    const logged: string[] = [];
    let currentHeaders: Readonly<Record<string, string>> | undefined = {
      "CF-Access-Client-Id": "id-v1.access",
      "CF-Access-Client-Secret": "secret-v1",
    };
    const seenUrls: string[] = [];
    const link = startLink(primary, logged, (url) => {
      seenUrls.push(url);
      return currentHeaders;
    });
    await until(() => primary.hellos === 1, "first hello");
    expect(primary.upgradeHeaders[0]?.["cf-access-client-id"]).toBe("id-v1.access");
    expect(primary.upgradeHeaders[0]?.["cf-access-client-secret"]).toBe("secret-v1");

    currentHeaders = {
      "CF-Access-Client-Id": "id-v2.access",
      "CF-Access-Client-Secret": "secret-v2",
    };
    primary.cut();
    await until(() => primary.hellos === 2, "second hello after rotation");
    expect(primary.upgradeHeaders[1]?.["cf-access-client-id"]).toBe("id-v2.access");
    expect(primary.upgradeHeaders[1]?.["cf-access-client-secret"]).toBe("secret-v2");

    currentHeaders = undefined;
    primary.cut();
    await until(() => primary.hellos === 3, "third hello after clear");
    expect(primary.upgradeHeaders[2]?.["cf-access-client-id"]).toBeUndefined();
    expect(primary.upgradeHeaders[2]?.["cf-access-client-secret"]).toBeUndefined();
    expect(seenUrls).toEqual([primary.url, primary.url, primary.url]);
    expect(link.state()).toBe("connected");
  });
});
