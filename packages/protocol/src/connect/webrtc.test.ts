import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ConnectIdentity } from "./identity.js";
import { generateNoiseKeypair } from "./noise.js";
import { ConnectMux } from "./mux.js";
import { attachPath } from "./race.js";
import { acceptSessionPath, ConnectSession, PATH_RANK } from "./session.js";
import { memoryStreamPair, type ConnectStream } from "./stream.js";
import {
  attachWebRtc,
  WebRtcTransport,
  type ConnectSignal,
  type WebRtcChannel,
  type WebRtcChannelInit,
  type WebRtcPeer,
} from "./webrtc.js";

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

async function sessionPair(): Promise<{
  client: ConnectSession;
  server: ConnectSession;
  streams: ReturnType<typeof memoryStreamPair>;
}> {
  const serverIdentity = makeIdentity();
  const clientIdentity = makeIdentity();
  const streams = memoryStreamPair();
  const [server, client] = await Promise.all([
    ConnectSession.accept(streams.b, {
      identity: serverIdentity,
      serverId: SERVER_ID,
      pathRank: PATH_RANK.relay,
      pathKind: "relay",
    }),
    ConnectSession.connect(streams.a, {
      identity: clientIdentity,
      serverId: SERVER_ID,
      expectedPeerKey: serverIdentity.ed25519PublicKey,
      pathRank: PATH_RANK.relay,
      pathKind: "relay",
    }),
  ]);
  return { client, server, streams };
}

class FakeChannel implements WebRtcChannel {
  readonly sent: Uint8Array[] = [];
  readonly #openListeners = new Set<() => void>();
  readonly #closedListeners = new Set<() => void>();
  readonly #messageListeners = new Set<(data: Uint8Array) => void>();
  readonly #lowListeners = new Set<() => void>();
  #open = false;
  #buffered = 0;
  #lowThreshold = 0;

  constructor(
    readonly id: number,
    readonly label: string,
    readonly init: WebRtcChannelInit,
    private readonly peer: FakePeer,
  ) {}

  send(data: Uint8Array): void {
    if (!this.#open) throw new Error("channel is not open");
    this.sent.push(new Uint8Array(data));
    if (!this.peer.hold) {
      this.peer.deliver(this.id, data);
      return;
    }
    this.#buffered += data.length;
    this.peer.queue.push({ channel: this.id, data });
  }

  drain(bytes: number): void {
    const previous = this.#buffered;
    this.#buffered -= bytes;
    if (previous > this.#lowThreshold && this.#buffered <= this.#lowThreshold) {
      for (const listener of this.#lowListeners) listener();
    }
  }

  setBufferedAmountLowThreshold(bytes: number): void {
    this.#lowThreshold = bytes;
  }

  onBufferedAmountLow(listener: () => void): void {
    this.#lowListeners.add(listener);
  }

  close(): void {
    this.#open = false;
    for (const listener of this.#closedListeners) listener();
  }

  isOpen(): boolean {
    return this.#open;
  }

  bufferedAmount(): number {
    return this.#buffered;
  }

  onOpen(listener: () => void): void {
    this.#openListeners.add(listener);
  }

  onClosed(listener: () => void): void {
    this.#closedListeners.add(listener);
  }

  onError(): void {}

  onMessage(listener: (data: Uint8Array) => void): void {
    this.#messageListeners.add(listener);
  }

  open(): void {
    this.#open = true;
    for (const listener of this.#openListeners) listener();
  }

  deliver(data: Uint8Array): void {
    for (const listener of this.#messageListeners) listener(new Uint8Array(data));
  }
}

class FakePeer implements WebRtcPeer {
  readonly channels = new Map<number, FakeChannel>();
  readonly queue: { readonly channel: number; readonly data: Uint8Array }[] = [];
  readonly remoteCandidates: { candidate: string; mid: string }[] = [];
  other: FakePeer | null = null;
  closed = false;
  hold = false;
  remoteOffer: string | null = null;
  remoteAnswer: string | null = null;
  #candidate: ((candidate: string, mid: string) => void) | null = null;
  #state: ((state: string) => void) | null = null;

  createDataChannel(id: number, label: string, init: WebRtcChannelInit): WebRtcChannel {
    const channel = new FakeChannel(id, label, init, this);
    this.channels.set(id, channel);
    return channel;
  }

  createOffer(): Promise<string> {
    return Promise.resolve("offer-sdp");
  }

  acceptOffer(sdp: string): Promise<string> {
    this.remoteOffer = sdp;
    return Promise.resolve("answer-sdp");
  }

  acceptAnswer(sdp: string): void {
    this.remoteAnswer = sdp;
  }

  addRemoteCandidate(candidate: string, mid: string): void {
    this.remoteCandidates.push({ candidate, mid });
  }

  onLocalCandidate(listener: (candidate: string, mid: string) => void): void {
    this.#candidate = listener;
  }

  onStateChange(listener: (state: string) => void): void {
    this.#state = listener;
  }

  close(): void {
    this.closed = true;
    this.#state?.("closed");
  }

  openAll(): void {
    for (const channel of this.channels.values()) channel.open();
  }

  deliver(id: number, data: Uint8Array): void {
    this.other?.channels.get(id)?.deliver(data);
  }

  drainOne(): boolean {
    const next = this.queue.shift();
    if (next === undefined) return false;
    this.channels.get(next.channel)?.drain(next.data.length);
    this.other?.channels.get(next.channel)?.deliver(next.data);
    return true;
  }

  emitCandidate(candidate: string, mid: string): void {
    this.#candidate?.(candidate, mid);
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function heldDirectSessions() {
  const { client: clientSession, server: serverSession } = await sessionPair();
  const clientPeers: FakePeer[] = [];
  const serverPeers: FakePeer[] = [];
  const clientAttach: Promise<number | null>[] = [];
  const serverAttach: Promise<unknown>[] = [];
  const clientLink = attachWebRtc({
    session: clientSession,
    role: "offerer",
    createPeer: () => {
      const peer = new FakePeer();
      clientPeers.push(peer);
      return peer;
    },
    onStream: (stream) => {
      clientAttach.push(attachPath(clientSession, stream, { rank: PATH_RANK.direct, kind: "direct" }));
    },
  });
  const serverLink = attachWebRtc({
    session: serverSession,
    role: "answerer",
    createPeer: () => {
      const peer = new FakePeer();
      serverPeers.push(peer);
      return peer;
    },
    onStream: (stream) => {
      serverAttach.push(
        acceptSessionPath(stream, new Map([[serverSession.id ?? "", serverSession]]), {
          rank: PATH_RANK.direct,
          kind: "direct",
        }),
      );
    },
  });
  await clientLink.start();
  await waitFor(() => clientPeers.length === 1 && serverPeers.length === 1);
  const clientPeer = clientPeers[0];
  const serverPeer = serverPeers[0];
  if (clientPeer === undefined || serverPeer === undefined) throw new Error("no peers");
  clientPeer.other = serverPeer;
  serverPeer.other = clientPeer;
  clientPeer.openAll();
  serverPeer.openAll();
  await waitFor(() => clientAttach.length === 1 && serverAttach.length === 1);
  const attachedClient = clientAttach[0];
  const attachedServer = serverAttach[0];
  if (attachedClient === undefined || attachedServer === undefined) throw new Error("no attach");
  expect(await attachedClient).not.toBeNull();
  expect(await attachedServer).toBe(serverSession);
  clientPeer.hold = true;
  for (;;) {
    if (!clientPeer.drainOne()) break;
  }
  return {
    clientSession,
    serverSession,
    clientPeer,
    close() {
      clientLink.close();
      serverLink.close();
      clientSession.close();
      serverSession.close();
    },
  };
}

describe("WebRtcTransport", () => {
  it("signals an offer and answer and routes encrypted frames by channel", async () => {
    const aPeer = new FakePeer();
    const bPeer = new FakePeer();
    aPeer.other = bPeer;
    bPeer.other = aPeer;
    const aSignals: ConnectSignal[] = [];
    const bSignals: ConnectSignal[] = [];
    const link: { a?: WebRtcTransport; b?: WebRtcTransport } = {};
    const a = new WebRtcTransport({
      peer: aPeer,
      sendSignal: (signal) => {
        aSignals.push(signal);
        if (link.b !== undefined) void link.b.receive(signal);
      },
    });
    const b = new WebRtcTransport({
      peer: bPeer,
      sendSignal: (signal) => {
        bSignals.push(signal);
        if (link.a !== undefined) void link.a.receive(signal);
      },
    });
    link.a = a;
    link.b = b;
    const aStreams: ConnectStream[] = [];
    const bStreams: ConnectStream[] = [];
    a.onstream = (stream) => aStreams.push(stream);
    b.onstream = (stream) => bStreams.push(stream);
    await a.start();
    await waitFor(() => bSignals.length === 1 && aSignals.length === 1);
    expect(aSignals[0]).toMatchObject({ type: "offer", sdp: "offer-sdp", restart: false });
    expect(bSignals[0]).toMatchObject({ type: "answer", sdp: "answer-sdp" });
    aPeer.openAll();
    bPeer.openAll();
    await waitFor(() => aStreams.length === 1 && bStreams.length === 1);
    const aStream = aStreams[0];
    const bStream = bStreams[0];
    if (aStream === undefined || bStream === undefined) throw new Error("no stream");
    const received: Uint8Array[] = [];
    bStream.onmessage = (data) => received.push(data);
    aStream.sendFrame?.(new Uint8Array([2, 9]));
    await waitFor(() => received.length === 1);
    expect([...(received[0] ?? [])]).toEqual([2, 9]);
    expect(aPeer.channels.get(2)?.sent).toHaveLength(1);
    aStream.send(new Uint8Array([7]));
    await waitFor(() => received.length === 2);
    expect(aPeer.channels.get(0)?.sent).toHaveLength(1);
    a.close();
    b.close();
  });

  it("sends a chat frame ahead of file pieces buffered in the data channel", async () => {
    const sessions = await heldDirectSessions();
    const { clientSession, serverSession, clientPeer } = sessions;
    const pieces: Uint8Array[] = [];
    const chat: string[] = [];
    serverSession.subscribe(3, (data) => pieces.push(data));
    serverSession.subscribe(0, (data) => {
      const text = new TextDecoder().decode(data);
      if (text === "chat") chat.push(text);
    });
    const mux = new ConnectMux(clientSession);
    const piece = new Uint8Array(64 * 1024).fill(7);
    for (let index = 0; index < 8; index += 1) mux.send(3, piece);
    for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve));
    mux.send(0, new TextEncoder().encode("chat"));
    for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve));

    let filePiecesBeforeChat = 0;
    let foundChat = false;
    for (const entry of clientPeer.queue) {
      if (entry.channel === 0) {
        foundChat = true;
        break;
      }
      if (entry.channel === 3) filePiecesBeforeChat += 1;
    }
    expect(foundChat).toBe(true);
    expect(filePiecesBeforeChat).toBeLessThanOrEqual(1);

    for (let turn = 0; turn < 100 && (pieces.length < 8 || chat.length === 0); turn += 1) {
      for (;;) {
        if (!clientPeer.drainOne()) break;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(pieces).toHaveLength(8);
    expect(pieces.every((data) => data.length === piece.length)).toBe(true);
    expect(chat).toEqual(["chat"]);
    sessions.close();
  });

  it("holds queued file pieces while the data channel buffer is not drained", async () => {
    const sessions = await heldDirectSessions();
    const { clientSession, serverSession, clientPeer } = sessions;
    const pieces: Uint8Array[] = [];
    serverSession.subscribe(3, (data) => pieces.push(data));
    const mux = new ConnectMux(clientSession);
    const piece = new Uint8Array(64 * 1024).fill(3);
    for (let index = 0; index < 8; index += 1) mux.send(3, piece);
    for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(clientPeer.queue.filter((entry) => entry.channel === 3)).toHaveLength(1);

    for (let turn = 0; turn < 100 && pieces.length < 8; turn += 1) {
      for (;;) {
        if (!clientPeer.drainOne()) break;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(pieces).toHaveLength(8);
    sessions.close();
  });

  it("queues candidates until the remote description is set", async () => {
    const peer = new FakePeer();
    const transport = new WebRtcTransport({ peer, sendSignal: () => undefined });
    await transport.receive({ v: 1, type: "candidate", candidate: "c1", mid: "0" });
    expect(peer.remoteCandidates).toEqual([]);
    await transport.receive({ v: 1, type: "offer", sdp: "sdp", restart: false });
    expect(peer.remoteCandidates).toEqual([{ candidate: "c1", mid: "0" }]);
    transport.close();
  });

  it("delivers a message that arrives before every channel is open", async () => {
    const aPeer = new FakePeer();
    const bPeer = new FakePeer();
    aPeer.other = bPeer;
    bPeer.other = aPeer;
    const a = new WebRtcTransport({ peer: aPeer, sendSignal: () => undefined });
    const b = new WebRtcTransport({ peer: bPeer, sendSignal: () => undefined });
    const aStreams: ConnectStream[] = [];
    const received: Uint8Array[] = [];
    a.onstream = (stream) => aStreams.push(stream);
    b.onstream = (stream) => {
      stream.onmessage = (data) => received.push(data);
    };
    aPeer.openAll();
    await waitFor(() => aStreams.length === 1);
    const aStream = aStreams[0];
    if (aStream === undefined) throw new Error("no stream");
    bPeer.channels.get(0)?.open();
    aStream.send(new Uint8Array([7, 8]));
    expect(received).toEqual([]);
    bPeer.openAll();
    expect(received.map((data) => [...data])).toEqual([[7, 8]]);
    a.close();
    b.close();
  });

  it("ignores a candidate that arrives after the transport closed", () => {
    const peer = new FakePeer();
    const signals: ConnectSignal[] = [];
    const transport = new WebRtcTransport({ peer, sendSignal: (signal) => signals.push(signal) });
    transport.close();
    peer.emitCandidate("c1", "0");
    expect(signals).toEqual([]);
  });
});

describe("attachWebRtc", () => {
  it("starts direct on both peers and restarts with a fresh peer", async () => {
    const { client, server } = await sessionPair();
    const clientPeers: FakePeer[] = [];
    const serverPeers: FakePeer[] = [];
    const clientStreams: ConnectStream[] = [];
    const serverStreams: ConnectStream[] = [];
    const clientLink = attachWebRtc({
      session: client,
      role: "offerer",
      createPeer: () => {
        const peer = new FakePeer();
        clientPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        clientStreams.push(stream);
      },
    });
    const serverLink = attachWebRtc({
      session: server,
      role: "answerer",
      createPeer: () => {
        const peer = new FakePeer();
        serverPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        serverStreams.push(stream);
      },
    });
    await clientLink.start();
    await waitFor(() => clientPeers.length === 1 && serverPeers.length === 1);
    const firstClient = clientPeers[0];
    const firstServer = serverPeers[0];
    if (firstClient === undefined || firstServer === undefined) throw new Error("no peers");
    firstClient.other = firstServer;
    firstServer.other = firstClient;
    firstClient.openAll();
    firstServer.openAll();
    await waitFor(() => clientStreams.length === 1 && serverStreams.length === 1);

    await clientLink.restart();
    await waitFor(() => clientPeers.length === 2 && serverPeers.length === 2);
    const secondClient = clientPeers[1];
    const secondServer = serverPeers[1];
    if (secondClient === undefined || secondServer === undefined) throw new Error("no peers");
    secondClient.other = secondServer;
    secondServer.other = secondClient;
    secondClient.openAll();
    secondServer.openAll();
    await waitFor(() => clientStreams.length === 2 && serverStreams.length === 2);
    await waitFor(() => firstClient.closed && firstServer.closed);
    expect(clientLink.transport()).not.toBeNull();
    clientLink.close();
    serverLink.close();
    client.close();
    server.close();
  });

  it("moves both peers to the relay at once while an ICE restart is pending", async () => {
    const { client, server } = await sessionPair();
    const clientPeers: FakePeer[] = [];
    const serverPeers: FakePeer[] = [];
    const clientLink = attachWebRtc({
      session: client,
      role: "offerer",
      createPeer: () => {
        const peer = new FakePeer();
        clientPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        void attachPath(client, stream, { rank: PATH_RANK.direct, kind: "direct" });
      },
    });
    const serverLink = attachWebRtc({
      session: server,
      role: "answerer",
      createPeer: () => {
        const peer = new FakePeer();
        serverPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        void acceptSessionPath(stream, new Map([[server.id ?? "", server]]), {
          rank: PATH_RANK.direct,
          kind: "direct",
        });
      },
    });
    await clientLink.start();
    await waitFor(() => clientPeers.length === 1 && serverPeers.length === 1);
    const firstClient = clientPeers[0];
    const firstServer = serverPeers[0];
    if (firstClient === undefined || firstServer === undefined) throw new Error("no peers");
    firstClient.other = firstServer;
    firstServer.other = firstClient;
    firstClient.openAll();
    firstServer.openAll();
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    const firstPathId = client.path?.id;
    firstClient.hold = true;
    firstServer.hold = true;
    const encoder = new TextEncoder();
    const clientGot: string[] = [];
    const serverGot: string[] = [];
    const decoder = new TextDecoder();
    client.subscribe(0, (data) => clientGot.push(decoder.decode(data)));
    server.subscribe(0, (data) => serverGot.push(decoder.decode(data)));
    client.send(0, encoder.encode("pending"));
    await clientLink.restart();
    await waitFor(() => client.path?.kind === "relay" && server.path?.kind === "relay");
    expect(serverGot).toContain("pending");
    client.send(0, encoder.encode("during"));
    await waitFor(() => serverGot.includes("during"));
    server.send(0, encoder.encode("reply"));
    await waitFor(() => clientGot.includes("reply"));

    await waitFor(() => clientPeers.length === 2 && serverPeers.length === 2);
    const secondClient = clientPeers[1];
    const secondServer = serverPeers[1];
    if (secondClient === undefined || secondServer === undefined) throw new Error("no second peers");
    secondClient.other = secondServer;
    secondServer.other = secondClient;
    secondClient.openAll();
    secondServer.openAll();
    await waitFor(
      () =>
        client.path?.kind === "direct" &&
        server.path?.kind === "direct" &&
        client.path.id !== firstPathId,
    );
    clientLink.close();
    serverLink.close();
    client.close();
    server.close();
  });

  it("answers over the relay after two ICE restarts that never attach", async () => {
    const { client, server } = await sessionPair();
    const clientPeers: FakePeer[] = [];
    const serverPeers: FakePeer[] = [];
    const clientLink = attachWebRtc({
      session: client,
      role: "offerer",
      createPeer: () => {
        const peer = new FakePeer();
        clientPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        void attachPath(client, stream, { rank: PATH_RANK.direct, kind: "direct" });
      },
    });
    const serverLink = attachWebRtc({
      session: server,
      role: "answerer",
      createPeer: () => {
        const peer = new FakePeer();
        serverPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        void acceptSessionPath(stream, new Map([[server.id ?? "", server]]), {
          rank: PATH_RANK.direct,
          kind: "direct",
        });
      },
    });
    await clientLink.start();
    await waitFor(() => clientPeers.length === 1 && serverPeers.length === 1);
    const firstClient = clientPeers[0];
    const firstServer = serverPeers[0];
    if (firstClient === undefined || firstServer === undefined) throw new Error("no peers");
    firstClient.other = firstServer;
    firstServer.other = firstClient;
    firstClient.openAll();
    firstServer.openAll();
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const clientGot: string[] = [];
    const serverGot: string[] = [];
    client.subscribe(0, (data) => clientGot.push(decoder.decode(data)));
    server.subscribe(0, (data) => serverGot.push(decoder.decode(data)));

    await clientLink.restart();
    await waitFor(() => clientPeers.length === 2 && serverPeers.length === 2);
    await clientLink.restart();
    await waitFor(() => clientPeers.length === 3 && serverPeers.length === 3);

    expect(client.path?.kind).toBe("relay");
    expect(server.path?.kind).toBe("relay");
    const started = Date.now();
    client.send(0, encoder.encode("request"));
    await waitFor(() => serverGot.includes("request"), 2000);
    server.send(0, encoder.encode("answer"));
    await waitFor(() => clientGot.includes("answer"), 2000);
    expect(Date.now() - started).toBeLessThan(2000);
    clientLink.close();
    serverLink.close();
    client.close();
    server.close();
  });

  it("answers over the relay after the direct path closes and two ICE restarts never attach", async () => {
    const { client, server } = await sessionPair();
    const clientPeers: FakePeer[] = [];
    const serverPeers: FakePeer[] = [];
    const clientLink = attachWebRtc({
      session: client,
      role: "offerer",
      createPeer: () => {
        const peer = new FakePeer();
        clientPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        void attachPath(client, stream, { rank: PATH_RANK.direct, kind: "direct" });
      },
    });
    const serverLink = attachWebRtc({
      session: server,
      role: "answerer",
      createPeer: () => {
        const peer = new FakePeer();
        serverPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        void acceptSessionPath(stream, new Map([[server.id ?? "", server]]), {
          rank: PATH_RANK.direct,
          kind: "direct",
        });
      },
    });
    await clientLink.start();
    await waitFor(() => clientPeers.length === 1 && serverPeers.length === 1);
    const firstClient = clientPeers[0];
    const firstServer = serverPeers[0];
    if (firstClient === undefined || firstServer === undefined) throw new Error("no peers");
    firstClient.other = firstServer;
    firstServer.other = firstClient;
    firstClient.openAll();
    firstServer.openAll();
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const clientGot: string[] = [];
    const serverGot: string[] = [];
    client.subscribe(0, (data) => clientGot.push(decoder.decode(data)));
    server.subscribe(0, (data) => serverGot.push(decoder.decode(data)));

    firstClient.close();
    await waitFor(() => client.path?.kind === "relay");
    await clientLink.restart();
    await waitFor(() => clientPeers.length === 2 && serverPeers.length === 2);
    await clientLink.restart();
    await waitFor(() => clientPeers.length === 3 && serverPeers.length === 3);

    expect(client.path?.kind).toBe("relay");
    const started = Date.now();
    client.send(0, encoder.encode("request"));
    await waitFor(() => serverGot.includes("request"), 2000);
    server.send(0, encoder.encode("answer"));
    await waitFor(() => clientGot.includes("answer"), 2000);
    expect(Date.now() - started).toBeLessThan(2000);
    clientLink.close();
    serverLink.close();
    client.close();
    server.close();
  });

  it("answers an RPC within 2 s after a silent relay loss and repeated interface changes", async () => {
    const { client, server, streams: relay } = await sessionPair();
    const clientPeers: FakePeer[] = [];
    const serverPeers: FakePeer[] = [];
    const clientLink = attachWebRtc({
      session: client,
      role: "offerer",
      createPeer: () => {
        const peer = new FakePeer();
        clientPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        void attachPath(client, stream, { rank: PATH_RANK.direct, kind: "direct" });
      },
    });
    const serverLink = attachWebRtc({
      session: server,
      role: "answerer",
      createPeer: () => {
        const peer = new FakePeer();
        serverPeers.push(peer);
        return peer;
      },
      onStream: (stream) => {
        void acceptSessionPath(stream, new Map([[server.id ?? "", server]]), {
          rank: PATH_RANK.direct,
          kind: "direct",
        });
      },
    });
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const answers: string[] = [];
    try {
      await clientLink.start();
      await waitFor(() => clientPeers.length === 1 && serverPeers.length === 1);
      const firstClient = clientPeers[0];
      const firstServer = serverPeers[0];
      if (firstClient === undefined || firstServer === undefined) throw new Error("no peers");
      firstClient.other = firstServer;
      firstServer.other = firstClient;
      firstClient.openAll();
      firstServer.openAll();
      await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
      client.subscribe(0, (data) => answers.push(decoder.decode(data)));
      server.subscribe(0, (data) => {
        if (decoder.decode(data) === "rpc") server.send(0, encoder.encode("answer"));
      });
      firstClient.other = null;
      firstServer.other = null;
      relay.a.send = () => undefined;
      relay.b.send = () => undefined;

      let attaching = false;
      const stopListening = client.addPathListener(() => {
        if (attaching || client.pathIdFor("relay") !== null) return;
        attaching = true;
        const reconnected = memoryStreamPair();
        void acceptSessionPath(reconnected.b, new Map([[server.id ?? "", server]]), {
          rank: PATH_RANK.relay,
          kind: "relay",
        });
        void client
          .attach(reconnected.a, { rank: PATH_RANK.relay, kind: "relay" })
          .catch(() => undefined);
      });

      const started = performance.now();
      await clientLink.restart();
      await clientLink.restart();
      await clientLink.restart();
      client.send(0, encoder.encode("rpc"));
      await waitFor(() => answers.includes("answer"), 2000);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(attaching).toBe(true);
      stopListening();
    } finally {
      clientLink.close();
      serverLink.close();
      client.close();
      server.close();
    }
  });

  it("ignores a candidate from an old peer after the session closes", async () => {
    const { client, server } = await sessionPair();
    const peers: FakePeer[] = [];
    const link = attachWebRtc({
      session: client,
      role: "offerer",
      createPeer: () => {
        const peer = new FakePeer();
        peers.push(peer);
        return peer;
      },
      onStream: () => undefined,
    });
    await link.start();
    const peer = peers[0];
    if (peer === undefined) throw new Error("no peer");
    client.close();
    expect(() => {
      peer.emitCandidate("c1", "0");
    }).not.toThrow();
    link.close();
    server.close();
  });

  it("drops a candidate when the session has no path left", async () => {
    const { client, server } = await sessionPair();
    const peers: FakePeer[] = [];
    const link = attachWebRtc({
      session: client,
      role: "offerer",
      createPeer: () => {
        const peer = new FakePeer();
        peers.push(peer);
        return peer;
      },
      onStream: () => undefined,
    });
    await link.start();
    const peer = peers[0];
    if (peer === undefined) throw new Error("no peer");
    const path = client.path;
    if (path === null) throw new Error("no path");
    client.dropPath(path.id, 1006, "lost");
    expect(() => {
      peer.emitCandidate("c1", "0");
    }).not.toThrow();
    link.close();
    client.close();
    server.close();
  });
});