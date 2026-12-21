import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { concatBytes } from "./bytes.js";
import {
  connectHandshakePayload,
  connectPrologue,
  verifyConnectHandshakePayload,
  type ConnectIdentity,
} from "./identity.js";
import { generateNoiseKeypair } from "./noise.js";
import {
  acceptSessionPath,
  ConnectSession,
  ReplayWindow,
  type ChannelId,
  type ConnectSessionOptions,
} from "./session.js";
import { memoryStreamPair, type ConnectStream } from "./stream.js";

const SERVER_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_SERVER_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbb";

function makeIdentity(): ConnectIdentity {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("the Ed25519 key has no public part");
  return {
    ed25519PublicKey: new Uint8Array(Buffer.from(jwk.x, "base64url")),
    ed25519PrivateKey: privateKey,
    noise: generateNoiseKeypair(),
  };
}

interface PairOptions {
  readonly client?: Partial<ConnectSessionOptions>;
  readonly server?: Partial<ConnectSessionOptions>;
  readonly wrapClient?: (stream: ConnectStream) => ConnectStream;
  readonly wrapServer?: (stream: ConnectStream) => ConnectStream;
}

async function connectPair(options: PairOptions = {}) {
  const serverIdentity = makeIdentity();
  const clientIdentity = makeIdentity();
  const streams = memoryStreamPair();
  const clientStream = options.wrapClient === undefined ? streams.a : options.wrapClient(streams.a);
  const serverStream = options.wrapServer === undefined ? streams.b : options.wrapServer(streams.b);
  const serverPromise = ConnectSession.accept(serverStream, {
    identity: serverIdentity,
    serverId: SERVER_ID,
    ...options.server,
  });
  const clientPromise = ConnectSession.connect(clientStream, {
    identity: clientIdentity,
    serverId: SERVER_ID,
    expectedPeerKey: serverIdentity.ed25519PublicKey,
    ...options.client,
  });
  const [server, client] = await Promise.all([serverPromise, clientPromise]);
  return { server, client, serverIdentity, clientIdentity, streams };
}

function intercept(stream: ConnectStream, send: (data: Uint8Array) => Uint8Array | null): ConnectStream {
  return {
    send(data) {
      const forwarded = send(data);
      if (forwarded !== null) stream.send(forwarded);
    },
    close: (code, reason) => {
      stream.close(code, reason);
    },
    get onmessage() {
      return stream.onmessage;
    },
    set onmessage(value) {
      stream.onmessage = value;
    },
    get onclose() {
      return stream.onclose;
    },
    set onclose(value) {
      stream.onclose = value;
    },
  };
}

interface Received {
  readonly channel: ChannelId;
  readonly data: Uint8Array;
}

function collector(session: ConnectSession) {
  const messages: Received[] = [];
  const waiters: (() => void)[] = [];
  session.onmessage = (channel, data) => {
    messages.push({ channel, data });
    for (const wake of waiters.splice(0)) wake();
  };
  return {
    messages,
    async waitFor(count: number, timeoutMs = 3000): Promise<void> {
      const started = Date.now();
      while (messages.length < count) {
        if (Date.now() - started > timeoutMs) throw new Error(`timed out with ${String(messages.length)} of ${String(count)}`);
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 25);
        });
      }
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

describe("connect session", () => {
  it("carries every channel in both directions", async () => {
    const { client, server } = await connectPair();
    const fromClient = collector(server);
    const fromServer = collector(client);
    for (const channel of [0, 1, 2, 3, 4] as const) {
      client.send(channel, new TextEncoder().encode(`c${String(channel)}`));
      server.send(channel, new TextEncoder().encode(`s${String(channel)}`));
    }
    await fromClient.waitFor(5);
    await fromServer.waitFor(5);
    expect(fromClient.messages.map((message) => [message.channel, text(message.data)])).toEqual([
      [0, "c0"],
      [1, "c1"],
      [2, "c2"],
      [3, "c3"],
      [4, "c4"],
    ]);
    expect(fromServer.messages.map((message) => [message.channel, text(message.data)])).toEqual([
      [0, "s0"],
      [1, "s1"],
      [2, "s2"],
      [3, "s3"],
      [4, "s4"],
    ]);
    client.close();
    server.close();
  });

  it("drops a replayed reliable frame", async () => {
    let capture = false;
    const captured: Uint8Array[] = [];
    const { client, server, streams } = await connectPair({
      wrapClient: (stream) =>
        intercept(stream, (data) => {
          if (capture) captured.push(new Uint8Array(data));
          return data;
        }),
    });
    const received = collector(server);
    capture = true;
    client.send(0, new TextEncoder().encode("once"));
    await received.waitFor(1);
    const replay = captured[0];
    if (replay === undefined) throw new Error("no frame was captured");
    streams.a.send(replay);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received.messages.map((message) => text(message.data))).toEqual(["once"]);
    client.close();
    server.close();
  });

  it("recovers a reordered reliable frame after the session moves to a new path", async () => {
    let hold = false;
    const held: Uint8Array[] = [];
    const { client, server, streams } = await connectPair({
      client: { ackIntervalMs: 5 },
      wrapClient: (stream) =>
        intercept(stream, (data) => {
          if (!hold) return data;
          held.push(new Uint8Array(data));
          return null;
        }),
    });
    const received = collector(server);
    hold = true;
    client.send(0, new TextEncoder().encode("one"));
    client.send(0, new TextEncoder().encode("two"));
    expect(held).toHaveLength(2);
    const first = held[0];
    const second = held[1];
    if (first === undefined || second === undefined) throw new Error("frames were not held");
    streams.a.send(second);
    streams.a.send(first);
    await received.waitFor(1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(received.messages.map((message) => text(message.data))).toEqual(["one"]);

    const moved = memoryStreamPair();
    const accepted = acceptSessionPath(moved.b, new Map([[server.id ?? "", server]]));
    await client.attach(moved.a);
    expect(await accepted).toBe(server);
    await received.waitFor(2);
    await waitFor(() => client.unackedBytes === 0);
    expect(received.messages.map((message) => text(message.data))).toEqual(["one", "two"]);
    client.close();
    server.close();
  });

  it("moves a session mid-transfer with no lost or duplicated reliable frame", async () => {
    let drop = false;
    let count = 0;
    const { client, server } = await connectPair({
      client: { ackIntervalMs: 5 },
      wrapClient: (stream) =>
        intercept(stream, (data) => {
          if (!drop) return data;
          count += 1;
          return count % 3 === 0 ? null : data;
        }),
    });
    const received = collector(server);
    drop = true;
    const total = 60;
    for (let index = 0; index < total; index += 1) {
      client.send(0, new TextEncoder().encode(`m${String(index)}`));
    }
    await waitFor(() => received.messages.length > 0);
    const moved = memoryStreamPair();
    const accepted = acceptSessionPath(moved.b, new Map([[server.id ?? "", server]]));
    await client.attach(moved.a);
    expect(await accepted).toBe(server);
    await received.waitFor(total);
    await waitFor(() => client.unackedBytes === 0);
    expect(received.messages.map((message) => text(message.data))).toEqual(
      Array.from({ length: total }, (_, index) => `m${String(index)}`),
    );
    client.close();
    server.close();
  });

  it("does not ack a reliable frame after the message handler closes the session", async () => {
    const { client, server } = await connectPair({ server: { ackIntervalMs: 5 } });
    const sends = vi.spyOn(server, "send");
    const closed = new Promise<number>((resolve) => {
      server.onclose = (code) => {
        resolve(code);
      };
    });
    server.onmessage = () => {
      server.close(4403, "pair first");
    };
    client.send(0, new TextEncoder().encode("hello"));
    expect(await closed).toBe(4403);
    const afterClose = sends.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.closed).toBe(true);
    expect(sends.mock.calls.length).toBe(afterClose);
    client.close();
  });

  it("resets the session past 8 MiB of unacknowledged reliable frames", async () => {
    const { client, server } = await connectPair({
      client: { ackIntervalMs: 10_000 },
    });
    const closed = new Promise<number>((resolve) => {
      server.onclose = (code) => {
        resolve(code);
      };
    });
    expect(() => {
      for (let index = 0; index < 200; index += 1) {
        client.send(0, new Uint8Array(64 * 1024).fill(index));
      }
    }).toThrow("resend buffer");
    expect(await closed).toBe(4000);
    expect(client.closed).toBe(true);
    server.close();
  });

  it("refuses an attach frame encrypted with another session's key", async () => {
    const first = await connectPair();
    const second = await connectPair();
    const wires: Uint8Array[] = [];
    const capture: ConnectStream = {
      onmessage: null,
      onclose: null,
      send(data) {
        wires.push(new Uint8Array(data));
      },
      close() {},
    };
    const attaching = second.client.attach(capture);
    await waitFor(() => wires.length > 0);
    second.client.close();
    await attaching.catch(() => undefined);
    const wire = wires[0];
    if (wire === undefined) throw new Error("no attach frame was captured");
    const id = first.server.idBytes;
    if (id === null) throw new Error("the server session has no id");
    const foreign = concatBytes(id, wire.subarray(16));

    const incoming = memoryStreamPair();
    const accepted = acceptSessionPath(incoming.a, new Map([[first.server.id ?? "", first.server]]));
    incoming.b.send(foreign);
    expect(await accepted).toBeNull();
    expect(first.server.closed).toBe(false);
    first.client.close();
    first.server.close();
    second.server.close();
  });

  it("starts a fresh handshake after the frame limit", async () => {
    const { client, server } = await connectPair({ client: { rekeyAfterFrames: 3 } });
    const rekey = new Promise<number>((resolve) => {
      client.onclose = (code) => {
        resolve(code);
      };
    });
    for (let index = 0; index < 3; index += 1) client.send(1, new Uint8Array([index]));
    expect(() => {
      client.send(1, new Uint8Array([3]));
    }).toThrow("rekeying");
    expect(await rekey).toBe(4001);
    server.close();
  });

  it("keeps the only path open through a 5 s stall and delivers every frame when it answers again", async () => {
    vi.useFakeTimers();
    try {
      let stalled = false;
      const { client, server } = await connectPair({
        client: { pathKind: "relay", now: () => Date.now() },
        server: { pathKind: "relay", now: () => Date.now() },
        wrapClient: (stream) =>
          intercept(stream, (data) => (stalled ? null : data)),
        wrapServer: (stream) =>
          intercept(stream, (data) => (stalled ? null : data)),
      });
      const receivedByServer: string[] = [];
      const receivedByClient: string[] = [];
      server.onmessage = (_channel, data) => {
        receivedByServer.push(text(data));
      };
      client.onmessage = (_channel, data) => {
        receivedByClient.push(text(data));
      };
      let lost = 0;
      client.onpathlost = () => {
        lost += 1;
      };
      server.onpathlost = () => {
        lost += 1;
      };
      await vi.advanceTimersByTimeAsync(100);
      stalled = true;
      client.send(0, new TextEncoder().encode("during-stall-c2s"));
      server.send(0, new TextEncoder().encode("during-stall-s2c"));
      await vi.advanceTimersByTimeAsync(5_500);
      expect(client.closed).toBe(false);
      expect(server.closed).toBe(false);
      expect(client.hasPath).toBe(true);
      expect(server.hasPath).toBe(true);
      expect(lost).toBe(0);
      stalled = false;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(receivedByServer).toEqual(["during-stall-c2s"]);
      expect(receivedByClient).toEqual(["during-stall-s2c"]);
      expect(client.closed).toBe(false);
      expect(server.closed).toBe(false);
      client.close();
      server.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a stalled path in under 1 s when a second path exists", async () => {
    vi.useFakeTimers();
    try {
      const { client, server } = await connectPair({
        client: { pathKind: "relay", pathRank: 2, now: () => Date.now() },
        server: { pathKind: "relay", pathRank: 2, now: () => Date.now() },
      });
      const direct = memoryStreamPair();
      const accepted = acceptSessionPath(direct.b, new Map([[server.id ?? "", server]]), {
        rank: 1,
        kind: "direct",
      });
      await client.attach(direct.a, { rank: 1, kind: "direct" });
      await accepted;
      expect(client.path?.kind).toBe("direct");
      direct.a.send = () => undefined;
      direct.b.send = () => undefined;
      await vi.advanceTimersByTimeAsync(950);
      expect(client.path?.kind).toBe("relay");
      client.close();
      server.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the only path after the stale limit and propagates attach close codes", async () => {
    vi.useFakeTimers();
    try {
      let stalled = false;
      const { client, server } = await connectPair({
        client: { pathKind: "relay", staleLimitMs: 10_000, now: () => Date.now() },
        server: { pathKind: "relay", staleLimitMs: 10_000, now: () => Date.now() },
        wrapClient: (stream) => intercept(stream, (data) => (stalled ? null : data)),
        wrapServer: (stream) => intercept(stream, (data) => (stalled ? null : data)),
      });
      let lost = 0;
      server.onpathlost = () => {
        lost += 1;
      };
      await vi.advanceTimersByTimeAsync(100);
      stalled = true;
      await vi.advanceTimersByTimeAsync(17_000);
      expect(lost).toBe(1);
      expect(server.hasPath).toBe(false);

      const bad = memoryStreamPair();
      bad.b.onmessage = () => {
        bad.b.close(4404, "no session");
      };
      let errorCode: number | undefined;
      try {
        await client.attach(bad.a);
      } catch (error) {
        errorCode = (error as { code?: number }).code;
      }
      expect(errorCode).toBe(4404);
      client.close();
      server.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ReplayWindow", () => {
  it("accepts a counter once inside its window and drops a window miss", () => {
    const window = new ReplayWindow(4);
    expect(window.accept(0n)).toBe(true);
    expect(window.accept(0n)).toBe(false);
    expect(window.accept(2n)).toBe(true);
    expect(window.accept(1n)).toBe(true);
    expect(window.accept(10n)).toBe(true);
    expect(window.accept(5n)).toBe(false);
    expect(window.accept(6n)).toBe(false);
    expect(window.accept(7n)).toBe(true);
    expect(window.accept(-1n)).toBe(false);
  });
});

describe("connect identity", () => {
  it("binds a Noise static key to the Ed25519 device key", () => {
    const identity = makeIdentity();
    const peer = verifyConnectHandshakePayload(connectHandshakePayload(identity), identity.noise.publicKey);
    expect(peer.ed25519PublicKey).toEqual(identity.ed25519PublicKey);
    expect(peer.noiseStaticPublicKey).toEqual(identity.noise.publicKey);
  });

  it("refuses a binding signature from another key", () => {
    const identity = makeIdentity();
    const other = makeIdentity();
    const payload = connectHandshakePayload(identity);
    expect(() => verifyConnectHandshakePayload(payload, other.noise.publicKey)).toThrow("binding signature");
  });

  it("names the server in the prologue", () => {
    expect(new TextDecoder().decode(connectPrologue(SERVER_ID))).toBe(`maru-connect-v1${SERVER_ID}`);
    expect(new TextDecoder().decode(connectPrologue(OTHER_SERVER_ID))).not.toBe(
      new TextDecoder().decode(connectPrologue(SERVER_ID)),
    );
  });
});