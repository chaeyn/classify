import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import {
  acceptSessionPath,
  attachPath,
  attachWebRtc,
  ConnectSession,
  generateNoiseKeypair,
  memoryStreamPair,
  PATH_RANK,
  type ConnectIdentity,
  type ConnectStream,
} from "@chaeyn/classify-protocol/connect";
import {
  loadNodeDataChannel,
  type NativeDataChannel,
  type NativeDataChannelModule,
  type NativePeerConnection,
} from "./datachannel.js";
import { createWebRtcPeer } from "./webrtc.js";

const SERVER_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const native = loadNodeDataChannel();

afterAll(() => {
  native.cleanup();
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

async function relayPair(): Promise<{ client: ConnectSession; server: ConnectSession }> {
  const serverIdentity = makeIdentity();
  const clientIdentity = makeIdentity();
  const streams = memoryStreamPair();
  const [server, client] = await Promise.all([
    ConnectSession.accept(streams.b, {
      identity: serverIdentity,
      serverId: SERVER_ID,
      pathRank: PATH_RANK.relay,
      pathKind: "relay",
      ackIntervalMs: 5,
    }),
    ConnectSession.connect(streams.a, {
      identity: clientIdentity,
      serverId: SERVER_ID,
      expectedPeerKey: serverIdentity.ed25519PublicKey,
      pathRank: PATH_RANK.relay,
      pathKind: "relay",
      ackIntervalMs: 5,
    }),
  ]);
  return { client, server };
}

async function directLinks(client: ConnectSession, server: ConnectSession) {
  const sessions = new Map([[server.id ?? "", server]]);
  const serverLink = attachWebRtc({
    session: server,
    role: "answerer",
    createPeer: () => createWebRtcPeer("server-test", []),
    onStream: async (stream) => {
      await acceptSessionPath(stream, sessions, { rank: PATH_RANK.direct, kind: "direct" });
    },
  });
  const clientLink = attachWebRtc({
    session: client,
    role: "offerer",
    createPeer: () => createWebRtcPeer("client-test", []),
    onStream: async (stream) => {
      await attachPath(client, stream, { rank: PATH_RANK.direct, kind: "direct" });
    },
  });
  await clientLink.start();
  return { clientLink, serverLink };
}

async function waitFor(predicate: () => boolean, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("WebRTC send queue", () => {
  it("accepts a queued data channel send while the channel is open", () => {
    const channel: NativeDataChannel = {
      getLabel: () => "files",
      isOpen: () => true,
      sendMessageBinary: () => false,
      bufferedAmount: () => 64 * 1024,
      setBufferedAmountLowThreshold: () => undefined,
      onBufferedAmountLow: () => undefined,
      close: () => undefined,
      onOpen: () => undefined,
      onClosed: () => undefined,
      onError: () => undefined,
      onMessage: () => undefined,
    };
    class FakePeerConnection implements NativePeerConnection {
      createDataChannel(): NativeDataChannel {
        return channel;
      }
      setLocalDescription(): void {}
      setRemoteDescription(): void {}
      addRemoteCandidate(): void {}
      onLocalDescription(): void {}
      onLocalCandidate(): void {}
      onStateChange(): void {}
      close(): void {}
      state(): string {
        return "connected";
      }
    }
    const fakeNative: NativeDataChannelModule = {
      PeerConnection: FakePeerConnection,
      getLibraryVersion: () => "0.0.0",
      cleanup: () => undefined,
    };
    const peer = createWebRtcPeer("server-fake", [], { native: fakeNative });
    const created = peer.createDataChannel(3, "files", {
      negotiated: true,
      id: 3,
      ordered: true,
    });
    expect(() => {
      created.send(new Uint8Array([1, 2, 3]));
    }).not.toThrow();
    peer.close();
  });
});

describe("WebRTC paths", () => {
  it("takes over from the relay, carries channels 0, 2 and 3, and falls back", async () => {
    const { client, server } = await relayPair();
    const { clientLink, serverLink } = await directLinks(client, server);
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    const received: { channel: number; data: number[] }[] = [];
    const subscriptions = [
      server.subscribe(0, (data) => received.push({ channel: 0, data: [...data] })),
      server.subscribe(2, (data) => received.push({ channel: 2, data: [...data] })),
      server.subscribe(3, (data) => received.push({ channel: 3, data: [...data] })),
    ];
    client.send(0, new TextEncoder().encode("control"));
    client.send(2, new Uint8Array([1, 2, 3]));
    client.send(3, new Uint8Array([4, 5]));
    await waitFor(() => received.length === 3);
    expect(received).toEqual(
      expect.arrayContaining([
        { channel: 0, data: [...new TextEncoder().encode("control")] },
        { channel: 2, data: [1, 2, 3] },
        { channel: 3, data: [4, 5] },
      ]),
    );

    clientLink.transport()?.close();
    await waitFor(() => client.path?.kind === "relay" && server.path?.kind === "relay");
    client.send(0, new TextEncoder().encode("after"));
    await waitFor(() => received.some((entry) => entry.channel === 0 && entry.data.length === 5));
    for (const unsubscribe of subscriptions) unsubscribe();
    clientLink.close();
    serverLink.close();
    client.close();
    server.close();
  }, 60_000);

  it("restarts ICE with a fresh peer and keeps the session on direct", async () => {
    const { client, server } = await relayPair();
    const { clientLink, serverLink } = await directLinks(client, server);
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    const firstClient = clientLink.transport();
    const firstServer = serverLink.transport();
    const firstClientPath = client.path?.id;
    const firstServerPath = server.path?.id;
    expect(firstClient).not.toBeNull();
    expect(firstServer).not.toBeNull();

    await clientLink.restart();
    await waitFor(
      () =>
        clientLink.transport() !== firstClient &&
        serverLink.transport() !== firstServer &&
        client.path?.kind === "direct" &&
        server.path?.kind === "direct" &&
        client.path.id !== firstClientPath &&
        server.path.id !== firstServerPath &&
        firstClient?.stream === null &&
        firstServer?.stream === null,
      25_000,
    );
    const received: string[] = [];
    const unsubscribe = server.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    client.send(0, new TextEncoder().encode("after restart"));
    await waitFor(() => received.length === 1);
    expect(received).toEqual(["after restart"]);
    unsubscribe();
    clientLink.close();
    serverLink.close();
    client.close();
    server.close();
  }, 60_000);

  it("keeps the direct path when the data channel queues a file burst", async () => {
    const { client, server } = await relayPair();
    const { clientLink, serverLink } = await directLinks(client, server);
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    let received = 0;
    const unsubscribe = server.subscribe(3, () => {
      received += 1;
    });
    const piece = new Uint8Array(64 * 1024).fill(5);
    for (let index = 0; index < 64; index += 1) client.send(3, piece);
    expect(client.path?.kind).toBe("direct");
    await waitFor(() => received === 64);
    expect(server.path?.kind).toBe("direct");
    unsubscribe();
    clientLink.close();
    serverLink.close();
    client.close();
    server.close();
  }, 60_000);

  it("stays on the relay when direct cannot start", async () => {
    const { client, server } = await relayPair();
    const sessions = new Map([[server.id ?? "", server]]);
    const serverLink = attachWebRtc({
      session: server,
      role: "answerer",
      createPeer: () => createWebRtcPeer("server-test", []),
      onStream: async (stream: ConnectStream) => {
        await acceptSessionPath(stream, sessions, { rank: PATH_RANK.direct, kind: "direct" });
      },
    });
    const clientLink = attachWebRtc({
      session: client,
      role: "offerer",
      createPeer: () => {
        throw new Error("UDP is blocked");
      },
      onStream: () => undefined,
    });
    await clientLink.start().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.path?.kind).toBe("relay");
    const received: string[] = [];
    const unsubscribe = server.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    client.send(0, new TextEncoder().encode("still relayed"));
    await waitFor(() => received.length === 1);
    expect(received).toEqual(["still relayed"]);
    unsubscribe();
    clientLink.close();
    serverLink.close();
    client.close();
    server.close();
  }, 60_000);
});