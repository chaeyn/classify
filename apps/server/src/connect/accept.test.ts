import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectInfo,
  DEVICE_CHUNK_BYTES,
  DEVICE_FILES_FEATURE,
  helloSignedText,
  parse,
  PROTOCOL_VERSION,
  type PairRequest,
} from "@chaeyn/classify-protocol";
import {
  ConnectSession,
  fromBase64url,
  generateNoiseKeypair,
  memoryStreamPair,
  PATH_RANK,
  type ConnectIdentity,
} from "@chaeyn/classify-protocol/connect";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { findDeviceByPublicKey, pairDevice } from "../devices/devices.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { deviceAsks } from "../join/ask.js";
import type { Services } from "../protocol/dispatch.js";
import { acceptConnect, SESSION_RESUME_WINDOW_MS } from "./accept.js";
import { loadOrCreateServerIdentity, type ServerIdentity } from "./keys.js";
import { ConnectSessionRegistry } from "./sessions.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

function makeClientIdentity(): ConnectIdentity {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("no public key");
  return {
    ed25519PublicKey: fromBase64url(jwk.x),
    ed25519PrivateKey: privateKey,
    noise: generateNoiseKeypair(),
  };
}

function publicKeyOf(identity: ConnectIdentity): string {
  return Buffer.from(identity.ed25519PublicKey).toString("base64url");
}

async function serve(): Promise<{ daemon: RunningDaemon; services: Services; identity: ServerIdentity }> {
  const { home, dataDir } = tempHome();
  let services: Services | undefined;
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    stderr: () => undefined,
    ready: (live) => {
      services = live;
    },
  });
  running.push(daemon);
  if (services === undefined) throw new Error("services were not ready");
  return { daemon, services, identity: await loadOrCreateServerIdentity(dataDir) };
}

async function connectClient(
  stream: ReturnType<typeof memoryStreamPair>["a"],
  identity: ConnectIdentity,
  server: ServerIdentity,
): Promise<ConnectSession> {
  return ConnectSession.connect(stream, {
    identity,
    serverId: server.serverId,
    expectedPeerKey: fromBase64url(server.publicKey),
  });
}

function pairRequest(identity: ConnectIdentity, code: string): PairRequest {
  return { code, publicKey: publicKeyOf(identity), name: "test-box", kind: "joined" };
}

function sendJson(session: ConnectSession, value: unknown): void {
  session.send(0, new TextEncoder().encode(JSON.stringify(value)));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function inbox(session: ConnectSession): string[] {
  const messages: string[] = [];
  session.onmessage = (channel, data) => {
    if (channel === 0) messages.push(new TextDecoder().decode(data));
  };
  return messages;
}

function hello(session: ConnectSession, device: string, identity: ConnectIdentity, nonce: string): void {
  const signature = sign(null, Buffer.from(helloSignedText(nonce), "utf8"), identity.ed25519PrivateKey).toString(
    "base64url",
  );
  sendJson(session, {
    id: 1,
    method: "hello",
    params: { protocol: PROTOCOL_VERSION, device, signature, lastSeq: null },
  });
}

describe("connect sessions", () => {
  it("pairs an unknown device key with a pair frame, then runs hello on channel 0", async () => {
    const { services, identity } = await serve();
    const pending = services.pairing.issue("test-box", "joined", "test-key");
    const clientIdentity = makeClientIdentity();
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, new ConnectSessionRegistry());
    const client = await connectClient(streams.a, clientIdentity, identity);
    await accepted;
    const messages = inbox(client);
    sendJson(client, { pair: pairRequest(clientIdentity, pending.code) });
    await waitFor(() => messages.some((message) => message.includes('"pair"')));
    const paired = JSON.parse(messages.find((message) => message.includes('"pair"')) ?? "{}") as {
      pair: { device: string };
    };
    expect(paired.pair.device).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
    expect(findDeviceByPublicKey(services.db, publicKeyOf(clientIdentity))?.revoked).toBe(false);

    await waitFor(() => messages.some((message) => message.includes("challenge")));
    const challenge = JSON.parse(messages.find((message) => message.includes("challenge")) ?? "{}") as {
      data: { nonce: string };
    };
    hello(client, paired.pair.device, clientIdentity, challenge.data.nonce);
    await waitFor(() => messages.some((message) => message.includes('"id":1')));
    const answer = JSON.parse(messages.find((message) => message.includes('"id":1')) ?? "{}") as {
      ok: boolean;
      result: { device: string };
    };
    expect(answer.ok).toBe(true);
    expect(answer.result.device).toBe(paired.pair.device);
    client.close();
  });

  it("lets a known device start hello without a pair frame", async () => {
    const { services, identity } = await serve();
    const clientIdentity = makeClientIdentity();
    const pending = services.pairing.issue("test-box", "joined", "test-key");
    const device = pairDeviceForTest(services, clientIdentity, pending.code);
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, new ConnectSessionRegistry());
    const client = await connectClient(streams.a, clientIdentity, identity);
    const messages = inbox(client);
    await accepted;
    await waitFor(() => messages.some((message) => message.includes("challenge")));
    const challenge = JSON.parse(messages.find((message) => message.includes("challenge")) ?? "{}") as {
      data: { nonce: string };
    };
    hello(client, device, clientIdentity, challenge.data.nonce);
    await waitFor(() => messages.some((message) => message.includes('"id":1')));
    const answer = JSON.parse(messages.find((message) => message.includes('"id":1')) ?? "{}") as {
      ok: boolean;
    };
    expect(answer.ok).toBe(true);
    client.close();
  });

  it("closes the protocol session when the last path drops", async () => {
    const { services, identity } = await serve();
    const clientIdentity = makeClientIdentity();
    const pending = services.pairing.issue("test-box", "joined", "test-key");
    const device = pairDeviceForTest(services, clientIdentity, pending.code);
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, new ConnectSessionRegistry(), {
      resumeWindowMs: 50,
    });
    const client = await connectClient(streams.a, clientIdentity, identity);
    const messages = inbox(client);
    await accepted;
    await waitFor(() => messages.some((message) => message.includes("challenge")));
    const challenge = JSON.parse(messages.find((message) => message.includes("challenge")) ?? "{}") as {
      data: { nonce: string };
    };
    hello(client, device, clientIdentity, challenge.data.nonce);
    await waitFor(() => messages.some((message) => message.includes('"id":1')));
    expect(deviceAsks(services.db).online(device)).toBe(true);
    streams.a.close(1006, "path lost");
    await waitFor(() => !deviceAsks(services.db).online(device));
    client.close();
  });

  it("survives 10 s with no path, accepts an attach afterwards, and closes after the resume window", async () => {
    const { services, identity } = await serve();
    const clientIdentity = makeClientIdentity();
    const pending = services.pairing.issue("test-box", "joined", "test-key");
    const device = pairDeviceForTest(services, clientIdentity, pending.code);
    const sessions = new ConnectSessionRegistry();
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, sessions);
    const client = await connectClient(streams.a, clientIdentity, identity);
    const messages = inbox(client);
    await accepted;
    await waitFor(() => messages.some((message) => message.includes("challenge")));
    const challenge = JSON.parse(messages.find((message) => message.includes("challenge")) ?? "{}") as {
      data: { nonce: string };
    };
    hello(client, device, clientIdentity, challenge.data.nonce);
    await waitFor(() => messages.some((message) => message.includes('"id":1')));
    const serverSession = sessions.get(client.id ?? "");
    expect(serverSession).toBeDefined();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      streams.a.close(1006, "path lost");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(serverSession?.hasPath).toBe(false);
      expect(serverSession?.closed).toBe(false);
      expect(sessions.size).toBe(1);
      expect(deviceAsks(services.db).online(device)).toBe(true);

      const reconnected = memoryStreamPair();
      const attaching = acceptConnect(services, reconnected.b, identity, () => undefined, sessions);
      const attached = await client.attach(reconnected.a, { rank: PATH_RANK.relay, kind: "relay" });
      await attaching;
      expect(attached).toBeGreaterThan(0);
      expect(serverSession?.hasPath).toBe(true);
      expect(sessions.size).toBe(1);

      client.send(0, new TextEncoder().encode(JSON.stringify({ id: 2, method: "features.report", params: {} })));
      await vi.advanceTimersByTimeAsync(10);
      expect(messages.some((message) => message.includes('"id":2'))).toBe(true);

      reconnected.a.close(1006, "path lost again");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(serverSession?.closed).toBe(false);
      expect(sessions.size).toBe(1);

      await vi.advanceTimersByTimeAsync(SESSION_RESUME_WINDOW_MS - 10_000 + 1);
      expect(serverSession?.closed).toBe(true);
      expect(sessions.size).toBe(0);
      expect(deviceAsks(services.db).online(device)).toBe(false);
    } finally {
      vi.useRealTimers();
      client.close();
    }
  });

  it("attaches a new relay path to an existing session", async () => {
    const { services, identity } = await serve();
    const clientIdentity = makeClientIdentity();
    const pending = services.pairing.issue("test-box", "joined", "test-key");
    const device = pairDeviceForTest(services, clientIdentity, pending.code);
    const sessions = new ConnectSessionRegistry();
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, sessions);
    const client = await connectClient(streams.a, clientIdentity, identity);
    const messages = inbox(client);
    await accepted;
    await waitFor(() => messages.some((message) => message.includes("challenge")));
    const challenge = JSON.parse(messages.find((message) => message.includes("challenge")) ?? "{}") as {
      data: { nonce: string };
    };
    hello(client, device, clientIdentity, challenge.data.nonce);
    await waitFor(() => messages.some((message) => message.includes('"id":1')));

    const reconnected = memoryStreamPair();
    const attaching = acceptConnect(services, reconnected.b, identity, () => undefined, sessions);
    const attached = await Promise.race([
      client.attach(reconnected.a, { rank: PATH_RANK.relay, kind: "relay" }),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new Error("attach timed out"));
        }, 1000);
      }),
    ]);
    expect(attached).toBeGreaterThan(0);
    expect(sessions.size).toBe(1);
    client.send(0, new TextEncoder().encode(JSON.stringify({ id: 2, method: "features.report", params: {} })));
    await waitFor(() => messages.some((message) => message.includes('"id":2')));
    expect(messages.some((message) => message.includes('"id":2'))).toBe(true);
    await attaching.catch(() => undefined);
    client.close();
  });

  it("accepts a relay reattach after the last path drops", async () => {
    const { services, identity } = await serve();
    const clientIdentity = makeClientIdentity();
    const pending = services.pairing.issue("test-box", "joined", "test-key");
    const device = pairDeviceForTest(services, clientIdentity, pending.code);
    const sessions = new ConnectSessionRegistry();
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, sessions);
    const client = await connectClient(streams.a, clientIdentity, identity);
    const messages = inbox(client);
    await accepted;
    await waitFor(() => messages.some((message) => message.includes("challenge")));
    const challenge = JSON.parse(messages.find((message) => message.includes("challenge")) ?? "{}") as {
      data: { nonce: string };
    };
    hello(client, device, clientIdentity, challenge.data.nonce);
    await waitFor(() => messages.some((message) => message.includes('"id":1')));
    const serverSession = sessions.get(client.id ?? "");
    expect(serverSession).toBeDefined();
    streams.a.close(1006, "path lost");
    await waitFor(() => serverSession?.hasPath === false);

    const reconnected = memoryStreamPair();
    const attaching = acceptConnect(services, reconnected.b, identity, () => undefined, sessions);
    const attached = await Promise.race([
      client.attach(reconnected.a, { rank: PATH_RANK.relay, kind: "relay" }),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new Error("attach timed out"));
        }, 1000);
      }),
    ]);
    expect(attached).toBeGreaterThan(0);
    expect(sessions.size).toBe(1);
    client.send(0, new TextEncoder().encode(JSON.stringify({ id: 2, method: "features.report", params: {} })));
    await waitFor(() => messages.some((message) => message.includes('"id":2')));
    expect(messages.some((message) => message.includes('"id":2'))).toBe(true);
    await attaching.catch(() => undefined);
    client.close();
  });

  it("closes an attach frame for a session it does not know", async () => {
    const { services, identity } = await serve();
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, new ConnectSessionRegistry());
    const closed = new Promise<number>((resolve) => {
      streams.a.onclose = (code) => {
        resolve(code);
      };
    });
    const frame = new Uint8Array(67).fill(7);
    streams.a.send(frame);
    const code = await Promise.race([
      closed,
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new Error("the attach was not closed"));
        }, 500);
      }),
    ]);
    expect(code).toBe(4404);
    await accepted;
  });

  it("refuses an unknown key that sends hello first", async () => {
    const { services, identity } = await serve();
    const clientIdentity = makeClientIdentity();
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, new ConnectSessionRegistry());
    const client = await connectClient(streams.a, clientIdentity, identity);
    await accepted;
    const closed = new Promise<number>((resolve) => {
      client.onclose = (code) => {
        resolve(code);
      };
    });
    sendJson(client, { id: 1, method: "hello", params: {} });
    expect(await closed).toBe(4403);
  });

  it("reports the server key through connect.info", async () => {
    const { services, identity } = await serve();
    const info = parse(connectInfo, {
      server: identity.serverId,
      publicKey: identity.publicKey,
      relays: [],
    });
    expect(info.ok).toBe(true);
    expect(services.connect?.identity.serverId).toBe(identity.serverId);
  });

  it("sends a control event before queued file pieces", async () => {
    const { services, identity } = await serve();
    const clientIdentity = makeClientIdentity();
    const pending = services.pairing.issue("test-box", "joined", "test-key");
    const device = pairDeviceForTest(services, clientIdentity, pending.code);
    const streams = memoryStreamPair();
    const accepted = acceptConnect(services, streams.b, identity, () => undefined, new ConnectSessionRegistry());
    const client = await connectClient(streams.a, clientIdentity, identity);
    const messages: string[] = [];
    const order: string[] = [];
    client.subscribe(0, (data) => {
      const text = new TextDecoder().decode(data);
      messages.push(text);
      order.push(text.includes("account.signIn") ? "control:event" : "control");
    });
    client.subscribe(3, (data) => order.push(`file:${String(data.length)}`));
    await accepted;
    await waitFor(() => messages.some((message) => message.includes("challenge")));
    const challenge = JSON.parse(messages.find((message) => message.includes("challenge")) ?? "{}") as {
      data: { nonce: string };
    };
    hello(client, device, clientIdentity, challenge.data.nonce);
    await waitFor(() => messages.some((message) => message.includes('"id":1')));
    deviceAsks(services.db).advertise(device, ["device.push", DEVICE_FILES_FEATURE]);
    const pushing = deviceAsks(services.db)
      .ask(device, "device.push", {
        path: "~/out.bin",
        transfer: "transfer-1",
        offset: 0,
        data: Buffer.alloc(DEVICE_CHUNK_BYTES).toString("base64"),
        end: "last",
      })
      .catch(() => undefined);
    services.hub.pass({
      event: "account.signIn",
      seq: 0,
      data: { signIn: "sgn-test-1", account: "acct-claude", engine: "claude", phase: "done" },
    });
    await waitFor(() => order.includes("control:event") && order.some((entry) => entry.startsWith("file:")));
    expect(order.indexOf("control:event")).toBeLessThan(order.findIndex((entry) => entry.startsWith("file:")));
    client.close();
    await pushing;
  });
});

function pairDeviceForTest(services: Services, identity: ConnectIdentity, code: string): string {
  const pending = services.pairing.find(code);
  if (pending === null) throw new Error("no pending pairing");
  return pairDevice(services.db, pending, publicKeyOf(identity), services.now().toISOString());
}