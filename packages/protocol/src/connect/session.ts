import { createCipheriv, createDecipheriv, hkdfSync, randomBytes as nodeRandomBytes } from "node:crypto";
import { base64url, concatBytes, fromUtf8, readU64be, u64be } from "./bytes.js";
import {
  connectHandshakePayload,
  connectPrologue,
  samePublicKey,
  verifyConnectHandshakePayload,
  type ConnectIdentity,
  type PeerIdentity,
} from "./identity.js";
import { NoiseHandshake, NOISE_TAG_BYTES } from "./noise.js";
import type { ConnectStream } from "./stream.js";

export const CHANNEL_IDS = [0, 1, 2, 3, 4] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];
type ChannelName = "control" | "terminal" | "screen" | "files" | "signal";

const CHANNEL_NAMES: readonly ChannelName[] = ["control", "terminal", "screen", "files", "signal"];
const RELIABLE_CHANNELS: readonly boolean[] = [true, true, false, true, true];

const MAX_RESEND_BYTES = 8 * 1024 * 1024;
const ACK_INTERVAL_MS = 100;
const ACK_FRAMES = 64;
const REKEY_AFTER_MS = 24 * 60 * 60 * 1000;
const REKEY_AFTER_FRAMES = 2 ** 32;
const SESSION_ID_BYTES = 16;

const INTERNAL_PREFIX = 0x00;
const INTERNAL_SESSION = 0x01;
const INTERNAL_ACK = 0x02;
const INTERNAL_ATTACH = 0x03;
const INTERNAL_ATTACHED = 0x04;
const INTERNAL_RESET = 0x05;
const INTERNAL_PING = 0x06;
const INTERNAL_PONG = 0x07;
const INTERNAL_CLOSE = 0x08;

export class ReplayWindow {
  readonly #seen = new Set<bigint>();
  readonly #size: bigint;
  #highest = -1n;

  constructor(size = 1024) {
    this.#size = BigInt(size);
  }

  accept(counter: bigint): boolean {
    if (counter < 0n) return false;
    if (counter <= this.#highest - this.#size) return false;
    if (this.#seen.has(counter)) return false;
    this.#seen.add(counter);
    if (counter > this.#highest) this.#highest = counter;
    const oldest = this.#highest - this.#size;
    for (const seen of this.#seen) {
      if (seen <= oldest) this.#seen.delete(seen);
    }
    return true;
  }
}

interface SessionKeys {
  readonly send: readonly Uint8Array[];
  readonly receive: readonly Uint8Array[];
  readonly attach: Uint8Array;
}

export interface ConnectSessionOptions {
  readonly identity: ConnectIdentity;
  readonly serverId: string;
  readonly expectedPeerKey?: Uint8Array;
  readonly verifyPeer?: (peer: PeerIdentity) => boolean | Promise<boolean>;
  readonly maxResendBytes?: number;
  readonly ackIntervalMs?: number;
  readonly ackFrameCount?: number;
  readonly rekeyAfterMs?: number;
  readonly rekeyAfterFrames?: number;
  readonly now?: () => number;
  readonly randomBytes?: (length: number) => Uint8Array;
}

interface ResolvedOptions {
  readonly maxResendBytes: number;
  readonly ackIntervalMs: number;
  readonly ackFrameCount: number;
  readonly rekeyAfterMs: number;
  readonly rekeyAfterFrames: number;
  readonly now: () => number;
  readonly randomBytes: (length: number) => Uint8Array;
}

interface Path {
  readonly stream: ConnectStream;
}

interface Unacked {
  readonly counter: bigint;
  readonly frame: Uint8Array;
}

class Inbox {
  readonly #queue: Uint8Array[] = [];
  readonly #waiters: ((result: Uint8Array | null) => void)[] = [];
  #closed = false;

  readonly onmessage = (data: Uint8Array): void => {
    const waiter = this.#waiters.shift();
    if (waiter !== undefined) waiter(data);
    else this.#queue.push(data);
  };

  readonly onclose = (): void => {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter(null);
  };

  next(): Promise<Uint8Array> {
    const queued = this.#queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.#closed) return Promise.reject(new Error("connect: the path closed during the handshake"));
    return new Promise<Uint8Array>((resolve, reject) => {
      this.#waiters.push((result) => {
        if (result === null) reject(new Error("connect: the path closed during the handshake"));
        else resolve(result);
      });
    });
  }

  detach(): Uint8Array[] {
    return this.#queue.splice(0);
  }
}

function resolveOptions(options: ConnectSessionOptions): ResolvedOptions {
  return {
    maxResendBytes: options.maxResendBytes ?? MAX_RESEND_BYTES,
    ackIntervalMs: options.ackIntervalMs ?? ACK_INTERVAL_MS,
    ackFrameCount: options.ackFrameCount ?? ACK_FRAMES,
    rekeyAfterMs: options.rekeyAfterMs ?? REKEY_AFTER_MS,
    rekeyAfterFrames: options.rekeyAfterFrames ?? REKEY_AFTER_FRAMES,
    now: options.now ?? Date.now,
    randomBytes: options.randomBytes ?? ((length) => new Uint8Array(nodeRandomBytes(length))),
  };
}

function deriveKey(chainingKey: Uint8Array, info: string): Uint8Array {
  return new Uint8Array(hkdfSync("sha256", chainingKey, new Uint8Array(0), new TextEncoder().encode(info), 32));
}

function deriveSessionKeys(chainingKey: Uint8Array, role: "client" | "server"): SessionKeys {
  const c2s = CHANNEL_NAMES.map((name) => deriveKey(chainingKey, `maru-connect-v1 c2s ${name}`));
  const s2c = CHANNEL_NAMES.map((name) => deriveKey(chainingKey, `maru-connect-v1 s2c ${name}`));
  return {
    send: role === "client" ? c2s : s2c,
    receive: role === "client" ? s2c : c2s,
    attach: deriveKey(chainingKey, "maru-connect-v1 attach"),
  };
}

function frameNonce(counter: bigint): Uint8Array {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, counter, false);
  return nonce;
}

function sealFrame(key: Uint8Array, channel: ChannelId, counter: bigint, plaintext: Uint8Array): Uint8Array {
  const cipher = createCipheriv("chacha20-poly1305", key, frameNonce(counter), { authTagLength: NOISE_TAG_BYTES });
  cipher.setAAD(new Uint8Array([channel]), { plaintextLength: plaintext.length });
  return concatBytes(
    new Uint8Array([channel]),
    u64be(counter),
    cipher.update(plaintext),
    cipher.final(),
    cipher.getAuthTag(),
  );
}

interface OpenedFrame {
  readonly channel: ChannelId;
  readonly counter: bigint;
  readonly plaintext: Uint8Array;
}

function isChannelId(value: number): value is ChannelId {
  return value === 0 || value === 1 || value === 2 || value === 3 || value === 4;
}

function openFrame(key: Uint8Array, frame: Uint8Array): OpenedFrame {
  if (frame.length < 1 + 8 + NOISE_TAG_BYTES) throw new Error("connect: a frame is truncated");
  const rawChannel = frame[0] ?? -1;
  if (!isChannelId(rawChannel)) throw new Error("connect: a frame names an unknown channel");
  const counter = readU64be(frame, 1);
  const body = frame.subarray(9, frame.length - NOISE_TAG_BYTES);
  const decipher = createDecipheriv("chacha20-poly1305", key, frameNonce(counter), { authTagLength: NOISE_TAG_BYTES });
  decipher.setAAD(new Uint8Array([rawChannel]), { plaintextLength: body.length });
  decipher.setAuthTag(frame.subarray(frame.length - NOISE_TAG_BYTES));
  try {
    return { channel: rawChannel, counter, plaintext: concatBytes(decipher.update(body), decipher.final()) };
  } catch {
    throw new Error("connect: frame authentication failed");
  }
}

function internal(type: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  return concatBytes(new Uint8Array([INTERNAL_PREFIX, type]), payload);
}

function closePayload(code: number, reason: string): Uint8Array {
  return concatBytes(new Uint8Array([(code >>> 8) & 0xff, code & 0xff]), new TextEncoder().encode(reason));
}

function parseClosePayload(payload: Uint8Array): { readonly code: number; readonly reason: string } {
  return {
    code: ((payload[0] ?? 0) << 8) | (payload[1] ?? 0),
    reason: fromUtf8(payload.subarray(2)),
  };
}

function isInternal(data: Uint8Array, type: number): boolean {
  return data.length >= 2 && data[0] === INTERNAL_PREFIX && data[1] === type;
}

interface HandshakeResult {
  readonly keys: SessionKeys;
  readonly peer: PeerIdentity;
  readonly pending: Uint8Array[];
}

async function performHandshake(
  stream: ConnectStream,
  role: "client" | "server",
  options: ConnectSessionOptions,
): Promise<HandshakeResult> {
  const inbox = new Inbox();
  stream.onmessage = inbox.onmessage;
  stream.onclose = inbox.onclose;
  const handshake = new NoiseHandshake({
    initiator: role === "client",
    prologue: connectPrologue(options.serverId),
    staticKey: options.identity.noise,
  });
  const ownPayload = connectHandshakePayload(options.identity);
  let peer: PeerIdentity;
  if (role === "client") {
    stream.send(handshake.writeMessage(new Uint8Array(0)));
    const serverPayload = handshake.readMessage(await inbox.next());
    const remoteStatic = handshake.remoteStatic;
    if (remoteStatic === null) throw new Error("connect: the server did not send its Noise key");
    peer = verifyConnectHandshakePayload(serverPayload, remoteStatic);
    if (options.expectedPeerKey !== undefined && !samePublicKey(peer.ed25519PublicKey, options.expectedPeerKey)) {
      throw new Error(`The key of ${options.serverId} changed. Pair again.`);
    }
    if (options.verifyPeer !== undefined && !(await options.verifyPeer(peer))) {
      throw new Error("connect: the server refused this device");
    }
    stream.send(handshake.writeMessage(ownPayload));
  } else {
    handshake.readMessage(await inbox.next());
    stream.send(handshake.writeMessage(ownPayload));
    const clientPayload = handshake.readMessage(await inbox.next());
    const remoteStatic = handshake.remoteStatic;
    if (remoteStatic === null) throw new Error("connect: the client did not send its Noise key");
    peer = verifyConnectHandshakePayload(clientPayload, remoteStatic);
    if (options.verifyPeer !== undefined && !(await options.verifyPeer(peer))) {
      const error = new Error("connect: this server does not know the device");
      (error as Error & { code?: number }).code = 4403;
      throw error;
    }
  }
  const chainingKey = handshake.chainingKey;
  return { keys: deriveSessionKeys(chainingKey, role), peer, pending: inbox.detach() };
}

export class ConnectSession {
  readonly role: "client" | "server";
  readonly peer: PeerIdentity;
  readonly ready: Promise<void>;
  #messageHandler: ((channel: ChannelId, data: Uint8Array) => void) | null = null;
  readonly #pendingMessages: { readonly channel: ChannelId; readonly data: Uint8Array }[] = [];
  onclose: ((code: number, reason: string) => void) | null = null;
  onpathlost: ((code: number, reason: string) => void) | null = null;
  onrekey: (() => void) | null = null;
  onpong: ((token: Uint8Array) => void) | null = null;

  readonly #keys: SessionKeys;
  readonly #options: ResolvedOptions;
  readonly #startedAt: number;
  #path: Path | null = null;
  #id: Uint8Array | null;
  #sendCounters: bigint[] = [0n, 0n, 0n, 0n, 0n];
  #receiveCounters: bigint[] = [0n, 0n, 0n, 0n, 0n];
  readonly #replay = new ReplayWindow();
  #unacked: Unacked[][] = [[], [], [], [], []];
  #unackedBytes = 0;
  #framesSinceAck: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  #ackTimer: ReturnType<typeof setTimeout> | null = null;
  #totalFrames = 0;
  #closed = false;
  #closeEmitted = false;
  #rekeyNotified = false;
  #readyResolve: (() => void) | null = null;
  #readyReject: ((error: Error) => void) | null = null;
  #attachWaiter: { resolve: () => void; reject: (error: Error) => void } | null = null;

  private constructor(
    role: "client" | "server",
    keys: SessionKeys,
    peer: PeerIdentity,
    path: Path,
    pending: readonly Uint8Array[],
    options: ResolvedOptions,
    sessionId: Uint8Array | null,
  ) {
    this.role = role;
    this.peer = peer;
    this.#keys = keys;
    this.#options = options;
    this.#startedAt = options.now();
    this.#id = sessionId;
    this.ready = new Promise<void>((resolve, reject) => {
      this.#readyResolve = resolve;
      this.#readyReject = reject;
    });
    this.#setPath(path.stream);
    if (sessionId !== null) {
      this.#sendInternal(INTERNAL_SESSION, sessionId);
      this.#resolveReady();
    }
    for (const data of pending) this.#onFrame(data);
  }

  static async connect(stream: ConnectStream, options: ConnectSessionOptions): Promise<ConnectSession> {
    const result = await performHandshake(stream, "client", options);
    const session = new ConnectSession("client", result.keys, result.peer, { stream }, result.pending, resolveOptions(options), null);
    await session.ready;
    return session;
  }

  static async accept(stream: ConnectStream, options: ConnectSessionOptions): Promise<ConnectSession> {
    const result = await performHandshake(stream, "server", options);
    const sessionId = (options.randomBytes ?? ((length) => new Uint8Array(nodeRandomBytes(length))))(SESSION_ID_BYTES);
    if (sessionId.length !== SESSION_ID_BYTES) throw new Error("connect: a session id is 16 bytes");
    return new ConnectSession("server", result.keys, result.peer, { stream }, result.pending, resolveOptions(options), sessionId);
  }

  get onmessage(): ((channel: ChannelId, data: Uint8Array) => void) | null {
    return this.#messageHandler;
  }

  set onmessage(handler: ((channel: ChannelId, data: Uint8Array) => void) | null) {
    this.#messageHandler = handler;
    if (handler === null) return;
    for (const message of this.#pendingMessages.splice(0)) handler(message.channel, message.data);
  }

  get id(): string | null {
    return this.#id === null ? null : base64url(this.#id);
  }

  get idBytes(): Uint8Array | null {
    return this.#id === null ? null : new Uint8Array(this.#id);
  }

  get closed(): boolean {
    return this.#closed;
  }

  get hasPath(): boolean {
    return this.#path !== null;
  }

  get unackedBytes(): number {
    return this.#unackedBytes;
  }

  unackedFrames(channel: ChannelId): number {
    return this.#unacked[channel]?.length ?? 0;
  }

  needsRekey(now: number = this.#options.now()): boolean {
    return now - this.#startedAt >= this.#options.rekeyAfterMs || this.#totalFrames >= this.#options.rekeyAfterFrames;
  }

  send(channel: ChannelId, data: Uint8Array): void {
    if (this.#closed) throw new Error("connect: the session is closed");
    if (!isChannelId(channel)) throw new Error("connect: unknown channel");
    if (this.#path === null) throw new Error("connect: the session has no path");
    this.#checkRekey();
    const counter = this.#sendCounters[channel] ?? 0n;
    const key = this.#keys.send[channel];
    if (key === undefined) throw new Error("connect: no key for the channel");
    const frame = sealFrame(key, channel, counter, data);
    const reliable = RELIABLE_CHANNELS[channel] === true;
    if (reliable && this.#unackedBytes + frame.length > this.#options.maxResendBytes) {
      this.reset("resend buffer full");
      throw new Error("connect: the resend buffer passed its limit");
    }
    this.#sendCounters[channel] = counter + 1n;
    this.#totalFrames += 1;
    this.#write(frame);
    if (reliable) {
      this.#unacked[channel]?.push({ counter, frame });
      this.#unackedBytes += frame.length;
    }
  }

  ping(token: Uint8Array = new Uint8Array(0)): void {
    this.#sendInternal(INTERNAL_PING, token);
  }

  async attach(stream: ConnectStream): Promise<void> {
    if (this.#closed) throw new Error("connect: the session is closed");
    if (this.#id === null) throw new Error("connect: the session has no id yet");
    if (this.#attachWaiter !== null) throw new Error("connect: an attach is already running");
    const nonce = this.#options.randomBytes(16);
    const frame = sealFrame(this.#keys.attach, 0, 0n, internal(INTERNAL_ATTACH, nonce));
    const wire = concatBytes(this.#id, frame);
    const attached = new Promise<void>((resolve, reject) => {
      this.#attachWaiter = { resolve, reject };
    });
    this.#setPath(stream);
    stream.send(wire);
    await attached;
    this.#resend();
  }

  acceptAttach(stream: ConnectStream, frame: Uint8Array, pending: readonly Uint8Array[] = []): boolean {
    if (this.#closed || this.#id === null) return false;
    let opened: OpenedFrame;
    try {
      opened = openFrame(this.#keys.attach, frame);
    } catch {
      return false;
    }
    if (opened.channel !== 0 || opened.counter !== 0n || !isInternal(opened.plaintext, INTERNAL_ATTACH)) return false;
    this.#setPath(stream);
    this.#sendInternal(INTERNAL_ATTACHED);
    this.#resend();
    for (const data of pending) this.#onFrame(data);
    return true;
  }

  close(code = 1000, reason = ""): void {
    if (this.#closed) return;
    try {
      this.#writeInternalRaw(INTERNAL_CLOSE, closePayload(code, reason));
    } catch {
      this.#terminate(code, reason);
      return;
    }
    this.#terminate(code, reason);
  }

  reset(reason = "reset"): void {
    if (this.#closed) return;
    this.#clearAckTimer();
    try {
      this.#writeInternalRaw(INTERNAL_RESET, new TextEncoder().encode(reason));
    } catch {
      this.#terminate(4000, reason);
      return;
    }
    this.#terminate(4000, reason);
  }

  #terminate(code: number, reason: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#clearAckTimer();
    this.#attachWaiter?.reject(new Error("connect: the session closed while attaching"));
    this.#attachWaiter = null;
    this.#readyReject?.(new Error("connect: the session closed before it was ready"));
    const path = this.#path;
    this.#path = null;
    if (path !== null) {
      path.stream.onmessage = null;
      path.stream.onclose = null;
      path.stream.close(code, reason);
    }
    this.#emitClose(code, reason);
  }

  #writeInternalRaw(type: number, payload: Uint8Array): void {
    const counter = this.#sendCounters[0] ?? 0n;
    const key = this.#keys.send[0];
    if (key === undefined) return;
    const frame = sealFrame(key, 0, counter, internal(type, payload));
    this.#sendCounters[0] = counter + 1n;
    this.#totalFrames += 1;
    this.#write(frame);
  }

  #setPath(stream: ConnectStream): void {
    const previous = this.#path;
    const path: Path = { stream };
    this.#path = path;
    stream.onmessage = (data) => {
      if (this.#path === path) this.#onFrame(data);
    };
    stream.onclose = (code, reason) => {
      if (this.#path === path) this.#handleClose(code, reason);
    };
    if (previous !== null) {
      previous.stream.onmessage = null;
      previous.stream.onclose = null;
      previous.stream.close(1000, "moved");
    }
  }

  #write(frame: Uint8Array): void {
    const path = this.#path;
    if (path === null) throw new Error("connect: the session has no path");
    path.stream.send(frame);
  }

  #onFrame(frame: Uint8Array): void {
    if (this.#closed) return;
    let opened: OpenedFrame;
    try {
      const key = this.#keys.receive[frame[0] ?? -1];
      if (key === undefined) return;
      opened = openFrame(key, frame);
    } catch {
      return;
    }
    if (RELIABLE_CHANNELS[opened.channel] === true) {
      const expected = this.#receiveCounters[opened.channel] ?? 0n;
      if (opened.counter < expected) {
        this.#noteReceived(opened.channel);
        return;
      }
      if (opened.counter > expected) return;
      this.#receiveCounters[opened.channel] = expected + 1n;
    } else if (!this.#replay.accept(opened.counter)) {
      return;
    }
    if (opened.channel === 0 && opened.plaintext.length >= 2 && opened.plaintext[0] === INTERNAL_PREFIX) {
      this.#handleInternal(opened.plaintext[1] ?? -1, opened.plaintext.subarray(2));
      return;
    }
    if (this.#messageHandler === null) {
      this.#pendingMessages.push({ channel: opened.channel, data: opened.plaintext });
    } else {
      this.#messageHandler(opened.channel, opened.plaintext);
    }
    this.#noteReceived(opened.channel);
  }

  #handleInternal(type: number, payload: Uint8Array): void {
    switch (type) {
      case INTERNAL_SESSION: {
        if (this.role !== "client" || this.#id !== null || payload.length !== SESSION_ID_BYTES) return;
        this.#id = new Uint8Array(payload);
        this.#resolveReady();
        return;
      }
      case INTERNAL_ACK: {
        const channel = payload[0] ?? -1;
        if (!isChannelId(channel) || payload.length !== 9) return;
        this.#applyAck(channel, readU64be(payload, 1));
        return;
      }
      case INTERNAL_ATTACHED: {
        const waiter = this.#attachWaiter;
        this.#attachWaiter = null;
        waiter?.resolve();
        return;
      }
      case INTERNAL_RESET: {
        const reason = fromUtf8(payload);
        this.#terminate(4000, reason.length > 0 ? reason : "reset");
        return;
      }
      case INTERNAL_CLOSE: {
        const { code, reason } = parseClosePayload(payload);
        this.#terminate(code, reason);
        return;
      }
      case INTERNAL_PING:
        this.#sendInternal(INTERNAL_PONG, payload);
        return;
      case INTERNAL_PONG:
        this.onpong?.(payload);
        return;
      default:
        return;
    }
  }

  #noteReceived(channel: ChannelId): void {
    if (this.#closed) return;
    if (RELIABLE_CHANNELS[channel] !== true) return;
    this.#framesSinceAck[channel] += 1;
    if (this.#framesSinceAck[channel] >= this.#options.ackFrameCount) {
      this.#sendAck(channel);
      return;
    }
    if (this.#ackTimer === null) {
      this.#ackTimer = setTimeout(() => {
        this.#ackTimer = null;
        for (const id of CHANNEL_IDS) {
          if (this.#framesSinceAck[id] > 0) this.#sendAck(id);
        }
      }, this.#options.ackIntervalMs);
      this.#ackTimer.unref();
    }
  }

  #sendAck(channel: ChannelId): void {
    if (this.#closed) return;
    this.#framesSinceAck[channel] = 0;
    const received = this.#receiveCounters[channel] ?? 0n;
    if (received === 0n) return;
    this.#sendInternal(INTERNAL_ACK, concatBytes(new Uint8Array([channel]), u64be(received - 1n)));
  }

  #applyAck(channel: ChannelId, counter: bigint): void {
    const queue = this.#unacked[channel];
    if (queue === undefined) return;
    while (queue.length > 0) {
      const first = queue[0];
      if (first === undefined || first.counter > counter) break;
      queue.shift();
      this.#unackedBytes -= first.frame.length;
    }
  }

  #resend(): void {
    for (const channel of [0, 4, 1, 3] as const) {
      for (const entry of this.#unacked[channel] ?? []) {
        this.#totalFrames += 1;
        this.#write(entry.frame);
      }
    }
  }

  #sendInternal(type: number, payload: Uint8Array = new Uint8Array(0)): void {
    this.send(0, internal(type, payload));
  }

  #checkRekey(): void {
    if (this.#rekeyNotified || !this.needsRekey()) return;
    this.#rekeyNotified = true;
    this.onrekey?.();
    this.close(4001, "rekey");
    throw new Error("connect: the session is rekeying");
  }

  #resolveReady(): void {
    this.#readyResolve?.();
    this.#readyResolve = null;
    this.#readyReject = null;
  }

  #clearAckTimer(): void {
    if (this.#ackTimer !== null) {
      clearTimeout(this.#ackTimer);
      this.#ackTimer = null;
    }
  }

  #handleClose(code: number, reason: string): void {
    if (this.#closed) return;
    this.#clearAckTimer();
    this.#attachWaiter?.reject(new Error("connect: the path closed while attaching"));
    this.#attachWaiter = null;
    this.#readyReject?.(new Error("connect: the path closed before the session was ready"));
    this.#readyReject = null;
    const path = this.#path;
    this.#path = null;
    if (path !== null) {
      path.stream.onmessage = null;
      path.stream.onclose = null;
    }
    this.onpathlost?.(code, reason);
  }

  #emitClose(code: number, reason: string): void {
    if (this.#closeEmitted) return;
    this.#closeEmitted = true;
    this.onclose?.(code, reason);
  }
}

export async function acceptSessionPath(
  stream: ConnectStream,
  sessions: ReadonlyMap<string, ConnectSession>,
): Promise<ConnectSession | null> {
  const inbox = new Inbox();
  stream.onmessage = inbox.onmessage;
  stream.onclose = inbox.onclose;
  let first: Uint8Array;
  try {
    first = await inbox.next();
  } catch {
    return null;
  }
  if (first.length < SESSION_ID_BYTES) {
    stream.close(4400, "bad attach");
    return null;
  }
  const id = base64url(first.subarray(0, SESSION_ID_BYTES));
  const session = sessions.get(id);
  if (session === undefined) {
    stream.close(4404, "no session");
    return null;
  }
  const pending = inbox.detach();
  if (!session.acceptAttach(stream, first.subarray(SESSION_ID_BYTES), pending)) {
    stream.close(4403, "attach refused");
    return null;
  }
  return session;
}

