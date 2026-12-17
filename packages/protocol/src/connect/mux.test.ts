import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type ConnectIdentity } from "./identity.js";
import { ConnectMux } from "./mux.js";
import { generateNoiseKeypair } from "./noise.js";
import { acceptSessionPath, ConnectSession, type ChannelId } from "./session.js";
import { memoryStreamPair } from "./stream.js";

const SERVER_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaa";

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

async function muxPair(options: { ackIntervalMs?: number } = {}) {
  const serverIdentity = makeIdentity();
  const clientIdentity = makeIdentity();
  const streams = memoryStreamPair();
  const [serverSession, clientSession] = await Promise.all([
    ConnectSession.accept(streams.b, {
      identity: serverIdentity,
      serverId: SERVER_ID,
      ...(options.ackIntervalMs === undefined ? {} : { ackIntervalMs: options.ackIntervalMs }),
    }),
    ConnectSession.connect(streams.a, {
      identity: clientIdentity,
      serverId: SERVER_ID,
      expectedPeerKey: serverIdentity.ed25519PublicKey,
      ...(options.ackIntervalMs === undefined ? {} : { ackIntervalMs: options.ackIntervalMs }),
    }),
  ]);
  return {
    client: new ConnectMux(clientSession),
    server: new ConnectMux(serverSession),
    clientSession,
    serverSession,
    streams,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function frame(stream: number, fill: number): Uint8Array {
  const data = new Uint8Array(16).fill(fill);
  new DataView(data.buffer).setUint32(0, stream, false);
  data[0] = 0x7b;
  return data;
}

describe("ConnectMux", () => {
  it("writes control and signal before terminal, screen, and files", async () => {
    const { client, server, clientSession, serverSession } = await muxPair();
    const order: ChannelId[] = [];
    server.onmessage = (channel) => {
      order.push(channel);
    };
    client.send(3, frame(1, 1));
    client.send(2, frame(1, 2));
    client.send(1, frame(1, 3));
    client.send(0, frame(1, 4));
    client.send(4, frame(1, 5));
    await waitFor(() => order.length === 5);
    expect(order).toEqual([0, 4, 1, 2, 3]);
    clientSession.close();
    serverSession.close();
  });

  it("keeps only the newest screen frame of a stream", async () => {
    const { client, server, clientSession, serverSession } = await muxPair();
    const received: Uint8Array[] = [];
    server.onmessage = (channel, data) => {
      if (channel === 2) received.push(data);
    };
    client.send(2, frame(7, 1));
    client.send(2, frame(7, 2));
    client.send(2, frame(8, 3));
    await waitFor(() => received.length === 2);
    expect(received.map((data) => data[4])).toEqual([2, 3]);
    clientSession.close();
    serverSession.close();
  });

  it("holds frames while the path is down and sends them after an attach", async () => {
    const { client, server, clientSession, serverSession, streams } = await muxPair();
    const received: number[] = [];
    server.onmessage = (channel, data) => {
      if (channel === 0) received.push(data[4] ?? -1);
    };
    streams.a.onclose?.(1006, "lost");
    streams.b.onclose?.(1006, "lost");
    await waitFor(() => !clientSession.hasPath && !serverSession.hasPath);
    client.send(0, frame(1, 9));
    await waitFor(() => client.pendingFrames === 1);
    const moved = memoryStreamPair();
    const accepted = acceptSessionPath(moved.b, new Map([[serverSession.id ?? "", serverSession]]));
    await client.attach(moved.a);
    expect(await accepted).toBe(serverSession);
    await waitFor(() => received.length === 1);
    expect(received).toEqual([9]);
    clientSession.close();
    serverSession.close();
  });

  it("refuses to send after close", async () => {
    const { client, clientSession, serverSession } = await muxPair();
    client.close();
    expect(() => {
      client.send(0, frame(1, 1));
    }).toThrow("mux is closed");
    clientSession.close();
    serverSession.close();
  });

  it("keeps messages queued before a mux is created", async () => {
    const { clientSession, serverSession } = await muxPair();
    serverSession.send(0, frame(1, 7));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const mux = new ConnectMux(clientSession);
    const received: number[] = [];
    clientSession.subscribe(0, (data) => received.push(data[4] ?? -1));
    expect(received).toEqual([7]);
    const next = new ConnectMux(clientSession);
    const viaHandler: number[] = [];
    next.onmessage = (channel, data) => {
      if (channel === 0) viaHandler.push(data[4] ?? -1);
    };
    serverSession.send(0, frame(1, 8));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(viaHandler).toEqual([8]);
    mux.close();
    serverSession.close();
  });

  it("keeps a streamed chat responsive during a 100 MB pull on channel 3", async () => {
    const { client, server, clientSession, serverSession } = await muxPair({ ackIntervalMs: 5 });
    const total = 100 * 1024 * 1024;
    const piece = 64 * 1024;
    let receivedBytes = 0;
    let chatCount = 0;
    const gaps: number[] = [];
    server.onmessage = (channel, data) => {
      if (channel === 3) receivedBytes += data.length;
    };
    let previous = Date.now();
    const chat = setInterval(() => {
      const now = Date.now();
      gaps.push(now - previous);
      previous = now;
      client.send(0, new TextEncoder().encode(`chat-${String(chatCount)}`));
      chatCount += 1;
    }, 10);
    for (let offset = 0; offset < total; offset += piece) {
      client.send(3, new Uint8Array(piece));
    }
    await waitFor(() => receivedBytes === total, 55_000);
    clearInterval(chat);
    expect(receivedBytes).toBe(total);
    expect(chatCount).toBeGreaterThan(5);
    expect(Math.max(...gaps)).toBeLessThan(500);
    clientSession.close();
    serverSession.close();
  }, 60_000);
});