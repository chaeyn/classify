import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { loadOrCreateServerIdentity, type ServerIdentity } from "./keys.js";
import { startRelayLinks, type RelayHub } from "./relay.js";

const roots: string[] = [];
const hubs: RelayHub[] = [];
const servers: WebSocketServer[] = [];
const httpServers: HttpServer[] = [];

afterEach(async () => {
  for (const hub of hubs.splice(0)) hub.close();
  for (const server of servers.splice(0)) {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
  for (const http of httpServers.splice(0)) {
    await new Promise<void>((resolve) => {
      http.close(() => {
        resolve();
      });
    });
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function identity(): Promise<ServerIdentity> {
  const root = mkdtempSync(join(tmpdir(), "classify-relay-link-"));
  roots.push(root);
  return loadOrCreateServerIdentity(root);
}

async function listen(http: HttpServer): Promise<number> {
  await new Promise<void>((resolve) => {
    http.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function text(data: RawData): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

function bytes(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function validSignature(key: string, nonce: string, signature: string): boolean {
  const publicKey = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: key },
    format: "jwk",
  });
  return verify(null, Buffer.from(nonce, "utf8"), publicKey, Buffer.from(signature, "base64url"));
}

function tagged(id: number, payload: string): Buffer {
  const frame = Buffer.alloc(4 + Buffer.byteLength(payload));
  frame.writeUInt32BE(id, 0);
  frame.write(payload, 4);
  return frame;
}

function relayUrl(port: number): string {
  return `ws://127.0.0.1:${String(port)}`;
}

describe("server relay links", () => {
  it("registers with the server key and reconnects after a drop", async () => {
    const serverIdentity = await identity();
    let connections = 0;
    let registered = 0;
    const http = createServer();
    const wss = new WebSocketServer({ server: http, maxPayload: 1_048_576, perMessageDeflate: false });
    servers.push(wss);
    httpServers.push(http);
    const port = await listen(http);
    wss.on("connection", (socket, request) => {
      connections += 1;
      expect(request.url).toBe(`/s/${serverIdentity.serverId}?role=server`);
      socket.send(JSON.stringify({ nonce: "test-nonce" }));
      socket.on("message", (data, isBinary) => {
        if (isBinary) return;
        const parsed = JSON.parse(text(data)) as { key: string; sig: string };
        expect(parsed.key).toBe(serverIdentity.publicKey);
        expect(validSignature(parsed.key, "test-nonce", parsed.sig)).toBe(true);
        registered += 1;
        socket.send(JSON.stringify({ ok: true }));
      });
    });
    const hub = startRelayLinks({
      identity: serverIdentity,
      readRelays: () => Promise.resolve([relayUrl(port)]),
      pollMs: 20,
    });
    hubs.push(hub);
    await waitFor(() => registered === 1);
    for (const client of wss.clients) client.close();
    await waitFor(() => registered === 2);
    expect(connections).toBeGreaterThanOrEqual(2);
  });

  it("hands a tagged client stream to the server and routes frames back", async () => {
    const serverIdentity = await identity();
    let serverSocket: WebSocket | undefined;
    let registered = false;
    const binary: Buffer[] = [];
    const http = createServer();
    const wss = new WebSocketServer({ server: http, maxPayload: 1_048_576, perMessageDeflate: false });
    servers.push(wss);
    httpServers.push(http);
    const port = await listen(http);
    wss.on("connection", (socket) => {
      serverSocket = socket;
      socket.send(JSON.stringify({ nonce: "test-nonce" }));
      socket.on("message", (data, isBinary) => {
        if (isBinary) {
          binary.push(bytes(data));
          return;
        }
        const parsed = JSON.parse(text(data)) as { key: string; sig: string };
        expect(validSignature(parsed.key, "test-nonce", parsed.sig)).toBe(true);
        registered = true;
        socket.send(JSON.stringify({ ok: true }));
      });
    });
    const received: string[] = [];
    let clientId = 0;
    const hub = startRelayLinks({
      identity: serverIdentity,
      readRelays: () => Promise.resolve([relayUrl(port)]),
      pollMs: 20,
    });
    hubs.push(hub);
    hub.onconnection = (stream, id) => {
      clientId = id;
      stream.onmessage = (data) => {
        received.push(new TextDecoder().decode(data));
        stream.send(new TextEncoder().encode("pong"));
      };
    };
    await waitFor(() => registered);
    const socket = serverSocket;
    if (socket === undefined) throw new Error("the relay server did not connect");
    socket.send(tagged(7, "ping"));
    await waitFor(() => received.length === 1);
    expect(received).toEqual(["ping"]);
    expect(clientId).toBe(7);
    await waitFor(() => binary.length === 1);
    const reply = binary[0];
    if (reply === undefined) throw new Error("no reply");
    expect(reply.readUInt32BE(0)).toBe(7);
    expect(reply.subarray(4).toString()).toBe("pong");
  });

  it("closes the socket when the relay is removed from the list", async () => {
    const serverIdentity = await identity();
    let urls = [""];
    let closed = 0;
    const http = createServer();
    const wss = new WebSocketServer({ server: http, maxPayload: 1_048_576, perMessageDeflate: false });
    servers.push(wss);
    httpServers.push(http);
    const port = await listen(http);
    urls = [relayUrl(port)];
    wss.on("connection", (socket) => {
      socket.on("close", () => {
        closed += 1;
      });
      socket.send(JSON.stringify({ nonce: "test-nonce" }));
      socket.on("message", (data, isBinary) => {
        if (isBinary) return;
        const parsed = JSON.parse(text(data)) as { key: string; sig: string };
        if (!validSignature(parsed.key, "test-nonce", parsed.sig)) return;
        socket.send(JSON.stringify({ ok: true }));
      });
    });
    const hub = startRelayLinks({
      identity: serverIdentity,
      readRelays: () => Promise.resolve(urls),
      pollMs: 20,
    });
    hubs.push(hub);
    await waitFor(() => wss.clients.size === 1);
    urls = [];
    await waitFor(() => closed === 1);
    expect(wss.clients.size).toBe(0);
  });

  it("drops 20 late frames for a closed client id without creating a new connection while still accepting a new id", async () => {
    const serverIdentity = await identity();
    let serverSocket: WebSocket | undefined;
    let registered = false;
    const binary: Buffer[] = [];
    const http = createServer();
    const wss = new WebSocketServer({ server: http, maxPayload: 1_048_576, perMessageDeflate: false });
    servers.push(wss);
    httpServers.push(http);
    const port = await listen(http);
    wss.on("connection", (socket) => {
      serverSocket = socket;
      socket.send(JSON.stringify({ nonce: "test-nonce" }));
      socket.on("message", (data, isBinary) => {
        if (isBinary) {
          binary.push(bytes(data));
          return;
        }
        const parsed = JSON.parse(text(data)) as { key: string; sig: string };
        if (!validSignature(parsed.key, "test-nonce", parsed.sig)) return;
        registered = true;
        socket.send(JSON.stringify({ ok: true }));
      });
    });
    const connections: number[] = [];
    const receivedByNew: string[] = [];
    let firstStream: { close: (code?: number, reason?: string) => void } | null = null;
    const hub = startRelayLinks({
      identity: serverIdentity,
      readRelays: () => Promise.resolve([relayUrl(port)]),
      pollMs: 20,
    });
    hubs.push(hub);
    hub.onconnection = (stream, id) => {
      connections.push(id);
      if (id === 42) {
        firstStream = stream;
      } else {
        stream.onmessage = (data) => {
          receivedByNew.push(new TextDecoder().decode(data));
        };
      }
    };
    await waitFor(() => registered);
    const socket = serverSocket;
    if (socket === undefined) throw new Error("the relay server did not connect");
    socket.send(tagged(42, "hello"));
    await waitFor(() => firstStream !== null);
    (firstStream as { close: (code?: number, reason?: string) => void } | null)?.close(1006, "dropped");
    await waitFor(() => binary.length === 1);
    for (let index = 0; index < 20; index += 1) {
      socket.send(tagged(42, `late-${String(index)}`));
    }
    socket.send(tagged(43, "fresh"));
    await waitFor(() => receivedByNew.length === 1);
    expect(connections).toEqual([42, 43]);
    expect(receivedByNew).toEqual(["fresh"]);
    const closesFor42 = binary.filter((frame) => frame.length === 4 && frame.readUInt32BE(0) === 42);
    expect(closesFor42).toHaveLength(2);
  });
});