import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { ConnectSession, generateNoiseKeypair, memoryStreamPair, type ConnectIdentity } from "@chaeyn/classify-protocol/connect";
import { startLocalBridge, type LocalBridge } from "./bridge.js";

const SERVER_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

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

function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error("timed out"));
      }
    }, 5);
  });
}

describe("local bridge", () => {
  it("forwards text on channel 0 and binary frames on channel 3", async () => {
    const serverIdentity = makeIdentity();
    const clientIdentity = makeIdentity();
    const streams = memoryStreamPair();
    const [server, client] = await Promise.all([
      ConnectSession.accept(streams.b, {
        identity: serverIdentity,
        serverId: SERVER_ID,
      }),
      ConnectSession.connect(streams.a, {
        identity: clientIdentity,
        serverId: SERVER_ID,
        expectedPeerKey: serverIdentity.ed25519PublicKey,
      }),
    ]);
    cleanups.push(() => {
      server.close();
    });
    const bridge: LocalBridge = await startLocalBridge(client);
    cleanups.push(() => bridge.close());
    const socket = new WebSocket(bridge.url);
    cleanups.push(() => {
      socket.terminate();
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => {
        resolve();
      });
      socket.once("error", reject);
    });
    const textFromServer: string[] = [];
    const binaryFromServer: Uint8Array[] = [];
    socket.on("message", (data, isBinary) => {
      if (isBinary) binaryFromServer.push(new Uint8Array(data as Buffer));
      else textFromServer.push(Buffer.from(data as Buffer).toString("utf8"));
    });
    const channel0: string[] = [];
    const channel3: Uint8Array[] = [];
    server.subscribe(0, (data) => channel0.push(new TextDecoder().decode(data)));
    server.subscribe(3, (data) => channel3.push(new Uint8Array(data)));

    server.send(0, new TextEncoder().encode("hello"));
    await waitFor(() => textFromServer.includes("hello"));
    socket.send("world");
    await waitFor(() => channel0.includes("world"));

    server.send(3, new Uint8Array([1, 2, 3]));
    await waitFor(() => binaryFromServer.length === 1);
    expect([...binaryFromServer[0] ?? []]).toEqual([1, 2, 3]);
    socket.send(Buffer.from([4, 5, 6]));
    await waitFor(() => channel3.length === 1);
    expect([...channel3[0] ?? []]).toEqual([4, 5, 6]);
    socket.close();
  });

  it("sends control text before a queued file burst", async () => {
    const serverIdentity = makeIdentity();
    const clientIdentity = makeIdentity();
    const streams = memoryStreamPair();
    const [server, client] = await Promise.all([
      ConnectSession.accept(streams.b, {
        identity: serverIdentity,
        serverId: SERVER_ID,
      }),
      ConnectSession.connect(streams.a, {
        identity: clientIdentity,
        serverId: SERVER_ID,
        expectedPeerKey: serverIdentity.ed25519PublicKey,
      }),
    ]);
    cleanups.push(() => {
      server.close();
    });
    const bridge: LocalBridge = await startLocalBridge(client);
    cleanups.push(() => bridge.close());
    const socket = new WebSocket(bridge.url);
    cleanups.push(() => {
      socket.terminate();
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => {
        resolve();
      });
      socket.once("error", reject);
    });
    const order: string[] = [];
    server.subscribe(0, (data) => order.push(`text:${new TextDecoder().decode(data)}`));
    server.subscribe(3, (data) => order.push(`file:${String(data.length)}`));
    const piece = new Uint8Array(64 * 1024).fill(1);
    for (let index = 0; index < 8; index += 1) socket.send(piece);
    socket.send("chat");
    await waitFor(() => order.length === 9);
    expect(order.at(-1)).not.toBe("text:chat");
    socket.close();
  });
});
