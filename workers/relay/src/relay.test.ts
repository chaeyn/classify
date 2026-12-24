import { spawn } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, sign as edSign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serverIdFromDigest } from "@chaeyn/classify-protocol";
import {
  ConnectSession,
  generateNoiseKeypair,
  type ConnectIdentity,
  type ConnectStream,
} from "@chaeyn/classify-protocol/connect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const wranglerBin = join(dirname(require.resolve("wrangler/package.json")), "bin", "wrangler.js");
const workerDir = join(dirname(fileURLToPath(import.meta.url)), "..");

type Message = string | ArrayBuffer;

interface TestIdentity extends ConnectIdentity {
  readonly serverId: string;
}

interface Relay {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

interface Mailbox {
  readonly ws: WebSocket;
  readonly pending: number;
  next(): Promise<Message>;
  closed(): Promise<{ readonly code: number; readonly reason: string }>;
  onMessage(handler: (data: Message) => void): void;
}

function testIdentity(): TestIdentity {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("the Ed25519 key has no public part");
  const publicKey = fromBase64url(jwk.x);
  return {
    ed25519PublicKey: publicKey,
    ed25519PrivateKey: privateKey,
    noise: generateNoiseKeypair(),
    serverId: serverIdFromDigest(createHash("sha256").update(publicKey).digest()),
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("no port"));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error !== undefined) reject(error);
        else resolve(port);
      });
    });
  });
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function kill(child: ReturnType<typeof spawn>, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    return;
  }
}

async function startRelay(vars: Record<string, string> = {}): Promise<Relay> {
  const port = await freePort();
  const inspector = await freePort();
  const home = mkdtempSync(join(tmpdir(), "classify-relay-home-"));
  const args = [
    wranglerBin,
    "dev",
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--inspector-port",
    String(inspector),
    "--persist-to",
    join(home, "state"),
  ];
  for (const [key, value] of Object.entries(vars)) args.push("--var", `${key}:${value}`);
  const child = spawn(process.execPath, args, {
    cwd: workerDir,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      WRANGLER_SEND_METRICS: "false",
      CI: "1",
      NO_COLOR: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let output = "";
  child.stdout.on("data", (chunk: Uint8Array) => {
    output += new TextDecoder().decode(chunk);
  });
  child.stderr.on("data", (chunk: Uint8Array) => {
    output += new TextDecoder().decode(chunk);
  });
  const url = `http://127.0.0.1:${String(port)}`;
  try {
    await waitFor(
      async () => {
        if (child.exitCode !== null) throw new Error(`wrangler exited ${String(child.exitCode)}:\n${output}`);
        try {
          const response = await fetch(`${url}/`);
          return response.status === 200;
        } catch {
          return false;
        }
      },
      90_000,
      `wrangler dev:\n${output}`,
    );
  } catch (error) {
    kill(child, "SIGKILL");
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
  return {
    url: `ws://127.0.0.1:${String(port)}`,
    port,
    close: async () => {
      kill(child, "SIGTERM");
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        child.once("exit", () => { resolve(); });
        setTimeout(() => { resolve(); }, 10_000);
      });
      rmSync(home, { recursive: true, force: true });
    },
  };
}

function useRelay(vars: Record<string, string> = {}): () => Relay {
  let relay: Relay | undefined;
  beforeAll(async () => {
    relay = await startRelay(vars);
  });
  afterAll(async () => {
    if (relay !== undefined) await relay.close();
  });
  return () => {
    if (relay === undefined) throw new Error("the relay did not start");
    return relay;
  };
}

function mailbox(ws: WebSocket): Mailbox {
  const queue: Message[] = [];
  const waiters: ((message: Message) => void)[] = [];
  const closeWaiters: ((result: { readonly code: number; readonly reason: string }) => void)[] = [];
  let closed: { readonly code: number; readonly reason: string } | null = null;
  let handler: ((data: Message) => void) | null = null;
  ws.binaryType = "arraybuffer";
  ws.onmessage = (event) => {
    const data = event.data as Message;
    if (handler !== null) {
      handler(data);
      return;
    }
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter(data);
    else queue.push(data);
  };
  ws.onclose = (event) => {
    closed = { code: event.code, reason: event.reason };
    for (const waiter of closeWaiters.splice(0)) waiter(closed);
  };
  ws.onerror = () => null;
  return {
    ws,
    get pending() {
      return queue.length;
    },
    onMessage(next) {
      handler = next;
    },
    next() {
      const queued = queue.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      if (closed !== null) return Promise.reject(new Error(`socket closed ${String(closed.code)} ${closed.reason}`));
      return new Promise<Message>((resolve, reject) => {
        const timer = setTimeout(() => { reject(new Error("message timed out")); }, 10_000);
        waiters.push((message) => {
          clearTimeout(timer);
          resolve(message);
        });
      });
    },
    closed() {
      if (closed !== null) return Promise.resolve(closed);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { reject(new Error("close timed out")); }, 10_000);
        closeWaiters.push((result) => {
          clearTimeout(timer);
          resolve(result);
        });
      });
    },
  };
}

async function connect(url: string): Promise<Mailbox> {
  const ws = new WebSocket(url);
  const box = mailbox(ws);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`connect timed out: ${url}`)); }, 10_000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`connect failed: ${url}`));
    };
  });
  return box;
}

function asBytes(message: Message): Uint8Array {
  if (typeof message === "string") throw new Error("expected a binary message");
  return new Uint8Array(message);
}

function fromBase64url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function includesBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    for (let index = 0; index < needle.length; index += 1) {
      if (haystack[start + index] !== needle[index]) continue outer;
    }
    return true;
  }
  return false;
}

function taggedFrame(id: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  new DataView(out.buffer).setUint32(0, id, false);
  out.set(payload, 4);
  return out;
}

function frameId(frame: Uint8Array): number {
  return new DataView(frame.buffer, frame.byteOffset, 4).getUint32(0, false);
}

async function register(url: string, identity: TestIdentity): Promise<Mailbox> {
  const box = await connect(`${url}/s/${identity.serverId}?role=server`);
  const nonceMessage = await box.next();
  if (typeof nonceMessage !== "string") throw new Error("expected a nonce");
  const { nonce } = JSON.parse(nonceMessage) as { nonce: string };
  const signature = edSign(null, new TextEncoder().encode(nonce), identity.ed25519PrivateKey).toString("base64url");
  box.ws.send(
    JSON.stringify({ key: base64url(identity.ed25519PublicKey), sig: signature }),
  );
  expect(await box.next()).toBe(JSON.stringify({ ok: true }));
  return box;
}

function relayServerStream(box: Mailbox): ConnectStream {
  let clientId: number | null = null;
  const stream: ConnectStream = {
    onmessage: null,
    onclose: null,
    send(data) {
      if (clientId === null) throw new Error("no client has spoken");
      box.ws.send(taggedFrame(clientId, data));
    },
    close(code, reason) {
      box.ws.close(code, reason);
    },
  };
  box.onMessage((message) => {
    if (typeof message === "string") return;
    const bytes = new Uint8Array(message);
    if (bytes.length < 4) return;
    const id = frameId(bytes);
    if (clientId === null) clientId = id;
    if (id !== clientId) return;
    const payload = bytes.subarray(4);
    if (payload.length === 0) {
      stream.onclose?.(1000, "closed");
      return;
    }
    stream.onmessage?.(payload);
  });
  return stream;
}

function relayClientStream(box: Mailbox): ConnectStream {
  const stream: ConnectStream = {
    onmessage: null,
    onclose: null,
    send(data) {
      box.ws.send(data);
    },
    close(code, reason) {
      box.ws.close(code, reason);
    },
  };
  box.onMessage((message) => {
    if (typeof message === "string") return;
    stream.onmessage?.(new Uint8Array(message));
  });
  return stream;
}

async function startLoggingProxy(targetPort: number): Promise<{
  readonly url: string;
  readonly bytes: Uint8Array[];
  close(): Promise<void>;
}> {
  const bytes: Uint8Array[] = [];
  const server = createNetServer((socket) => {
    const upstream = netConnect(targetPort, "127.0.0.1");
    socket.on("data", (chunk: Uint8Array) => bytes.push(new Uint8Array(chunk)));
    upstream.on("data", (chunk: Uint8Array) => bytes.push(new Uint8Array(chunk)));
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { resolve(); });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no proxy port");
  return {
    url: `ws://127.0.0.1:${String(address.port)}`,
    bytes,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => { resolve(); });
      }),
  };
}

describe("relay registration", () => {
  const relay = useRelay();

  it("accepts a server that signs the nonce with the key for its id", async () => {
    const identity = testIdentity();
    const box = await register(relay().url, identity);
    expect(box.pending).toBe(0);
    box.ws.close();
  });

  it("refuses a signature made by another key", async () => {
    const identity = testIdentity();
    const other = testIdentity();
    const box = await connect(`${relay().url}/s/${identity.serverId}?role=server`);
    const nonceMessage = await box.next();
    if (typeof nonceMessage !== "string") throw new Error("expected a nonce");
    const { nonce } = JSON.parse(nonceMessage) as { nonce: string };
    const signature = edSign(null, new TextEncoder().encode(nonce), other.ed25519PrivateKey).toString("base64url");
    box.ws.send(
      JSON.stringify({ key: base64url(identity.ed25519PublicKey), sig: signature }),
    );
    expect((await box.closed()).code).toBe(4403);
  });

  it("refuses a key that does not hash to the server id in the path", async () => {
    const identity = testIdentity();
    const other = testIdentity();
    const box = await connect(`${relay().url}/s/${identity.serverId}?role=server`);
    const nonceMessage = await box.next();
    if (typeof nonceMessage !== "string") throw new Error("expected a nonce");
    const { nonce } = JSON.parse(nonceMessage) as { nonce: string };
    const signature = edSign(null, new TextEncoder().encode(nonce), other.ed25519PrivateKey).toString("base64url");
    box.ws.send(
      JSON.stringify({ key: base64url(other.ed25519PublicKey), sig: signature }),
    );
    expect((await box.closed()).code).toBe(4403);
  });
});

describe("relay forwarding", () => {
  const relay = useRelay();

  it("tags each client with a 4-byte number and routes server frames back", async () => {
    const identity = testIdentity();
    const server = await register(relay().url, identity);
    const first = await connect(`${relay().url}/s/${identity.serverId}`);
    first.ws.send(new Uint8Array([1, 2, 3]));
    const firstFrame = asBytes(await server.next());
    const firstId = frameId(firstFrame);
    expect([...firstFrame.subarray(4)]).toEqual([1, 2, 3]);

    server.ws.send(taggedFrame(firstId, new Uint8Array([4, 5])));
    expect([...asBytes(await first.next())]).toEqual([4, 5]);

    const second = await connect(`${relay().url}/s/${identity.serverId}`);
    second.ws.send(new Uint8Array([9]));
    const secondFrame = asBytes(await server.next());
    const secondId = frameId(secondFrame);
    expect(secondId).not.toBe(firstId);
    expect([...secondFrame.subarray(4)]).toEqual([9]);

    second.ws.close();
    const closedFrame = asBytes(await server.next());
    expect(frameId(closedFrame)).toBe(secondId);
    expect(closedFrame).toHaveLength(4);

    first.ws.close();
    server.ws.close();
  });

  it("answers keepalive pings without forwarding them", async () => {
    const identity = testIdentity();
    const server = await register(relay().url, identity);
    const client = await connect(`${relay().url}/s/${identity.serverId}`);
    client.ws.send("ping");
    expect(await client.next()).toBe("pong");
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(server.pending).toBe(0);
    client.ws.close();
    server.ws.close();
  });
});

describe("relay daily cap", () => {
  const relay = useRelay({ RELAY_DAILY_MS: "1" });

  it("closes the server and client with 4429 and the reset time", async () => {
    const identity = testIdentity();
    const server = await register(relay().url, identity);
    const client = await connect(`${relay().url}/s/${identity.serverId}`);
    client.ws.send(new Uint8Array([1]));
    await server.next();
    await new Promise((resolve) => setTimeout(resolve, 25));
    client.ws.send(new Uint8Array([2]));
    const clientClosed = await client.closed();
    expect(clientClosed.code).toBe(4429);
    expect(clientClosed.reason).toContain("resets at");
    const serverClosed = await server.closed();
    expect(serverClosed.code).toBe(4429);
  });
});

describe("relay allow list", () => {
  const allowed = testIdentity();
  const relay = useRelay({ ALLOWED_SERVERS: allowed.serverId });

  it("accepts a listed server", async () => {
    const box = await register(relay().url, allowed);
    box.ws.close();
  });

  it("refuses a server id that is not listed", async () => {
    const other = testIdentity();
    const box = await connect(`${relay().url}/s/${other.serverId}?role=server`);
    const nonceMessage = await box.next();
    if (typeof nonceMessage !== "string") throw new Error("expected a nonce");
    const { nonce } = JSON.parse(nonceMessage) as { nonce: string };
    const signature = edSign(null, new TextEncoder().encode(nonce), other.ed25519PrivateKey).toString("base64url");
    box.ws.send(
      JSON.stringify({ key: base64url(other.ed25519PublicKey), sig: signature }),
    );
    expect((await box.closed()).code).toBe(4403);
  });
});

describe("relay ciphertext", () => {
  const relay = useRelay();

  it("carries a Noise session while a logging relay sees no plaintext marker", async () => {
    const proxy = await startLoggingProxy(relay().port);
    const serverIdentity = testIdentity();
    const clientIdentity = testIdentity();
    const serverBox = await register(proxy.url, serverIdentity);
    const clientBox = await connect(`${proxy.url}/s/${serverIdentity.serverId}`);
    const serverStream = relayServerStream(serverBox);
    const clientStream = relayClientStream(clientBox);
    const serverSessionPromise = ConnectSession.accept(serverStream, {
      identity: serverIdentity,
      serverId: serverIdentity.serverId,
    });
    const clientSession = await ConnectSession.connect(clientStream, {
      identity: clientIdentity,
      serverId: serverIdentity.serverId,
      expectedPeerKey: serverIdentity.ed25519PublicKey,
    });
    const serverSession = await serverSessionPromise;
    const marker = `relay-plaintext-marker-${Math.random().toString(36).slice(2)}`;
    const received: string[] = [];
    serverSession.onmessage = (channel, data) => {
      if (channel === 0) received.push(new TextDecoder().decode(data));
    };
    clientSession.send(0, new TextEncoder().encode(marker));
    await waitFor(() => received.length === 1, 10_000, "the marker to arrive");
    expect(received).toEqual([marker]);
    const logged = concatBytes(proxy.bytes);
    expect(logged.length).toBeGreaterThan(0);
    expect(includesBytes(logged, new TextEncoder().encode(marker))).toBe(false);
    clientSession.close();
    serverSession.close();
    clientBox.ws.close();
    serverBox.ws.close();
    await proxy.close();
  });
});