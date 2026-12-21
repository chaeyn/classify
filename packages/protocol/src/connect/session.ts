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
export const SESSION_ID_BYTES = 16;
const PING_INTERVAL_MS = 1_000;
const MIN_PING_TIMEOUT_MS = 300;
const MIN_RELAY_PING_TIMEOUT_MS = 1_500;
const DEFAULT_PING_RTT_MS = 300;
const RELAY_STALE_MISSES = 2;
const DEFAULT_STALE_LIMIT_MS = 30_000;
const MAX_RECENT_PROBES = 16;

const INTERNAL_PREFIX = 0x00;
const INTERNAL_SESSION = 0x01;
const INTERNAL_ACK = 0x02;
const INTERNAL_ATTACH = 0x03;
const INTERNAL_ATTACHED = 0x04;
const INTERNAL_RESET = 0x05;
const INTERNAL_PING = 0x06;
const INTERNAL_PONG = 0x07;
const INTERNAL_CLOSE = 0x08;
const INTERNAL_FALLBACK = 0x09;

export const PATH_RANK = { direct: 1, relay: 2, legacy: 3 } as const;
export const PATH_CUTOVER: Readonly<{ joinedLinks: boolean }> = { joinedLinks: false };
export type ConnectPathKind = keyof typeof PATH_RANK;

export interface ConnectPathInfo {
  readonly id: number;
  readonly rank: number;
  readonly kind: string;
  readonly rtt: number | null;
  readonly stale?: boolean;
}

export interface ConnectPathOptions {
  readonly rank?: number;
  readonly kind?: string;
}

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
  readonly pathRank?: number;
  readonly pathKind?: string;
  readonly pingIntervalMs?: number;
  readonly pingTimeoutMs?: number;
  readonly staleLimitMs?: number;
  readonly now?: () => number;
  readonly randomBytes?: (length: number) => Uint8Array;
}

interface ResolvedOptions {
  readonly maxResendBytes: number;
  readonly ackIntervalMs: number;
  readonly ackFrameCount: number;
  readonly rekeyAfterMs: number;
  readonly rekeyAfterFrames: number;
  readonly pathRank: number;
  readonly pathKind: string;
  readonly pingIntervalMs: number;
  readonly pingTimeoutMs: number | null;
  readonly staleLimitMs: number;
  readonly now: () => number;
  readonly randomBytes: (length: number) => Uint8Array;
}

interface PathProbe {
  readonly token: string;
  readonly sentAt: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface Path {
  readonly id: number;
  readonly stream: ConnectStream;
  readonly rank: number;
  readonly kind: string;
  readonly token: string | null;
  rtt: number | null;
  probe: PathProbe | null;
  missedPings: number;
  staleSince: number | null;
  readonly recentProbes: Map<string, number>;
}

interface Unacked {
  readonly counter: bigint;
  readonly frame: Uint8Array;
}

class Inbox {
  readonly #queue: Uint8Array[] = [];
  readonly #waiters: ((result: Uint8Array | null) => void)[] = [];
  #closed = false;
  #closeCode: number | null = null;
  #closeReason = "";

  readonly onmessage = (data: Uint8Array): void => {
    const waiter = this.#waiters.shift();
    if (waiter !== undefined) waiter(data);
    else this.#queue.push(data);
  };

  readonly onclose = (code: number, reason: string): void => {
    this.#closed = true;
    this.#closeCode = code;
    this.#closeReason = reason;
    for (const waiter of this.#waiters.splice(0)) waiter(null);
  };

  #error(): Error {
    const error = new Error("connect: the path closed during the handshake") as Error & {
      code?: number;
      reason?: string;
    };
    if (this.#closeCode !== null) error.code = this.#closeCode;
    if (this.#closeReason !== "") error.reason = this.#closeReason;
    return error;
  }

  next(): Promise<Uint8Array> {
    const queued = this.#queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.#closed) return Promise.reject(this.#error());
    return new Promise<Uint8Array>((resolve, reject) => {
      this.#waiters.push((result) => {
        if (result === null) reject(this.#error());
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
    pathRank: options.pathRank ?? PATH_RANK.relay,
    pathKind: options.pathKind ?? "relay",
    pingIntervalMs: options.pingIntervalMs ?? PING_INTERVAL_MS,
    pingTimeoutMs: options.pingTimeoutMs ?? null,
    staleLimitMs: options.staleLimitMs ?? DEFAULT_STALE_LIMIT_MS,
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
  readonly #paths = new Map<number, Path>();
  #activePathId: number | null = null;
  #probeTimer: ReturnType<typeof setTimeout> | null = null;
  #nextPathId = 1;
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
  readonly #attachWaiters = new Map<
    number,
    { readonly resolve: () => void; readonly reject: (error: Error) => void }
  >();
  readonly #channelListeners = new Map<ChannelId, Set<(data: Uint8Array) => void>>();
  readonly #closeListeners = new Set<(code: number, reason: string) => void>();
  readonly #pathListeners = new Set<(path: ConnectPathInfo | null) => void>();
  readonly #pongListeners = new Set<(token: Uint8Array) => void>();
  readonly #sendableListeners = new Set<() => void>();
  readonly #pongWaiters = new Map<string, () => void>();

  private constructor(
    role: "client" | "server",
    keys: SessionKeys,
    peer: PeerIdentity,
    stream: ConnectStream,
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
    this.#addPath(stream, options.pathRank, options.pathKind, true);
    if (sessionId !== null) {
      this.#sendInternal(INTERNAL_SESSION, sessionId);
      this.#resolveReady();
    }
    for (const data of pending) this.#onFrame(data);
  }

  static async connect(stream: ConnectStream, options: ConnectSessionOptions): Promise<ConnectSession> {
    const result = await performHandshake(stream, "client", options);
    const session = new ConnectSession("client", result.keys, result.peer, stream, result.pending, resolveOptions(options), null);
    await session.ready;
    return session;
  }

  static async accept(stream: ConnectStream, options: ConnectSessionOptions): Promise<ConnectSession> {
    const result = await performHandshake(stream, "server", options);
    const sessionId = (options.randomBytes ?? ((length) => new Uint8Array(nodeRandomBytes(length))))(SESSION_ID_BYTES);
    if (sessionId.length !== SESSION_ID_BYTES) throw new Error("connect: a session id is 16 bytes");
    return new ConnectSession("server", result.keys, result.peer, stream, result.pending, resolveOptions(options), sessionId);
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
    return this.#activePathId !== null;
  }

  get path(): ConnectPathInfo | null {
    const path = this.#activePath();
    return path === null
      ? null
      : { id: path.id, rank: path.rank, kind: path.kind, rtt: path.rtt, stale: path.staleSince !== null };
  }

  get paths(): readonly ConnectPathInfo[] {
    return [...this.#paths.values()].map((path) => ({
      id: path.id,
      rank: path.rank,
      kind: path.kind,
      rtt: path.rtt,
      stale: path.staleSince !== null,
    }));
  }

  get unackedBytes(): number {
    return this.#unackedBytes;
  }

  bufferedAmount(channel: ChannelId): number | null {
    const stream = this.#activePath()?.stream;
    if (stream?.bufferedAmount === undefined) return null;
    return stream.bufferedAmount(channel);
  }

  addBufferedAmountLowListener(channel: ChannelId, listener: () => void): () => void {
    const stream = this.#activePath()?.stream;
    if (stream?.addBufferedAmountLowListener === undefined) return () => undefined;
    return stream.addBufferedAmountLowListener(channel, listener);
  }

  subscribe(channel: ChannelId, listener: (data: Uint8Array) => void): () => void {
    let listeners = this.#channelListeners.get(channel);
    if (listeners === undefined) {
      listeners = new Set();
      this.#channelListeners.set(channel, listeners);
    }
    const first = listeners.size === 0;
    listeners.add(listener);
    if (first) {
      const pending = this.#pendingMessages.filter((message) => message.channel === channel);
      for (let index = this.#pendingMessages.length - 1; index >= 0; index -= 1) {
        if (this.#pendingMessages[index]?.channel === channel) this.#pendingMessages.splice(index, 1);
      }
      for (const message of pending) listener(message.data);
    }
    return () => {
      listeners.delete(listener);
    };
  }

  addCloseListener(listener: (code: number, reason: string) => void): () => void {
    this.#closeListeners.add(listener);
    return () => {
      this.#closeListeners.delete(listener);
    };
  }

  addPathListener(listener: (path: ConnectPathInfo | null) => void): () => void {
    this.#pathListeners.add(listener);
    return () => {
      this.#pathListeners.delete(listener);
    };
  }

  addPongListener(listener: (token: Uint8Array) => void): () => void {
    this.#pongListeners.add(listener);
    return () => {
      this.#pongListeners.delete(listener);
    };
  }

  addSendableListener(listener: () => void): () => void {
    this.#sendableListeners.add(listener);
    return () => {
      this.#sendableListeners.delete(listener);
    };
  }

  waitForPong(token: Uint8Array, timeoutMs: number): Promise<boolean> {
    const key = base64url(token);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.#pongWaiters.delete(key);
        resolve(false);
      }, timeoutMs);
      timer.unref();
      this.#pongWaiters.set(key, () => {
        clearTimeout(timer);
        this.#pongWaiters.delete(key);
        resolve(true);
      });
    });
  }

  dropPath(id: number, code = 1000, reason = "dropped"): void {
    const path = this.#paths.get(id);
    if (path === undefined) return;
    if (this.#removePath(path, code, reason, true)) this.#resend();
    this.#announceAbandoned(path);
  }

  abandonPaths(kind: string, code = 1006, reason = "abandoned"): void {
    if (this.#closed) return;
    const targets = [...this.#paths.values()].filter((path) => path.kind === kind);
    if (targets.length === 0) return;
    if (![...this.#paths.values()].some((path) => path.kind !== kind)) return;
    for (const path of targets) {
      if (this.#paths.get(path.id) === path) this.#removePath(path, code, reason, true);
    }
    this.#resend();
    const encoder = new TextEncoder();
    for (const path of targets) {
      try {
        this.#sendInternal(INTERNAL_FALLBACK, encoder.encode(`${kind}:${path.token ?? ""}`));
      } catch {
        return;
      }
    }
  }

  probe(): void {
    if (this.#closed) return;
    const path = this.#activePath();
    if (path === null || path.probe !== null) return;
    this.#startProbe(path);
  }

  unackedFrames(channel: ChannelId): number {
    return this.#unacked[channel]?.length ?? 0;
  }

  needsRekey(now: number = this.#options.now()): boolean {
    return now - this.#startedAt >= this.#options.rekeyAfterMs || this.#totalFrames >= this.#options.rekeyAfterFrames;
  }

  send(channel: ChannelId, data: Uint8Array): void {
    const path = this.#activePath();
    if (path === null) throw new Error("connect: the session has no path");
    this.#sendOn(path, channel, data);
  }

  sendOnPath(id: number, channel: ChannelId, data: Uint8Array): void {
    const path = this.#paths.get(id);
    if (path === undefined) throw new Error("connect: the path is gone");
    this.#sendOn(path, channel, data);
  }

  pathIdFor(kind: string): number | null {
    let found: Path | null = null;
    for (const path of this.#paths.values()) {
      if (path.kind !== kind) continue;
      if (found === null || path.id > found.id) found = path;
    }
    return found?.id ?? null;
  }

  #sendOn(path: Path, channel: ChannelId, data: Uint8Array): void {
    if (this.#closed) throw new Error("connect: the session is closed");
    if (!isChannelId(channel)) throw new Error("connect: unknown channel");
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
    let target: Path = path;
    for (;;) {
      try {
        this.#write(frame, target);
        break;
      } catch (error) {
        if (this.#paths.get(target.id) !== target) throw error;
        const active = this.#activePathId === target.id;
        const switched = this.#removePath(target, 1006, "write failed", true);
        this.#announceAbandoned(target);
        if (active && switched) this.#resend();
        const next = active ? this.#activePath() : null;
        if (next === null) throw error;
        target = next;
      }
    }
    this.#sendCounters[channel] = counter + 1n;
    this.#totalFrames += 1;
    if (reliable) {
      this.#unacked[channel]?.push({ counter, frame });
      this.#unackedBytes += frame.length;
    }
  }

  ping(token: Uint8Array = new Uint8Array(0)): void {
    this.#sendInternal(INTERNAL_PING, token);
  }

  async attach(stream: ConnectStream, options: ConnectPathOptions = {}): Promise<number> {
    if (this.#closed) throw new Error("connect: the session is closed");
    if (this.#id === null) throw new Error("connect: the session has no id yet");
    const nonce = this.#options.randomBytes(16);
    const tokenBytes = this.#options.randomBytes(8);
    const token = base64url(tokenBytes);
    const frame = sealFrame(this.#keys.attach, 0, 0n, internal(INTERNAL_ATTACH, concatBytes(nonce, tokenBytes)));
    const wire = concatBytes(this.#id, frame);
    const path = this.#addPath(stream, options.rank ?? PATH_RANK.relay, options.kind ?? "relay", false, token);
    const started = this.#options.now();
    const attached = new Promise<void>((resolve, reject) => {
      this.#attachWaiters.set(path.id, { resolve, reject });
    });
    try {
      stream.send(wire);
      await attached;
    } catch (error) {
      this.#attachWaiters.delete(path.id);
      this.#removePath(path, 1006, "attach failed", false);
      this.#announceAbandoned(path);
      throw error;
    }
    path.rtt = this.#options.now() - started;
    this.#activateIfBest(path);
    if (this.#activePathId === path.id) this.#resend();
    return path.id;
  }

  acceptAttach(
    stream: ConnectStream,
    frame: Uint8Array,
    pending: readonly Uint8Array[] = [],
    options: ConnectPathOptions = {},
  ): boolean {
    if (this.#closed || this.#id === null) return false;
    let opened: OpenedFrame;
    try {
      opened = openFrame(this.#keys.attach, frame);
    } catch {
      return false;
    }
    if (opened.channel !== 0 || opened.counter !== 0n || !isInternal(opened.plaintext, INTERNAL_ATTACH)) return false;
    const payload = opened.plaintext.subarray(2);
    const token = payload.length >= 24 ? base64url(payload.subarray(16, 24)) : null;
    const path = this.#addPath(stream, options.rank ?? PATH_RANK.relay, options.kind ?? "relay", false, token);
    try {
      this.#sendInternalOn(path, INTERNAL_ATTACHED);
    } catch {
      return false;
    }
    if (this.#paths.get(path.id) !== path) return false;
    this.#activateIfBest(path);
    if (this.#activePathId === path.id) this.#resend();
    for (const data of pending) this.#onFrame(data, path);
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
    this.#clearProbeTimer();
    for (const waiter of this.#attachWaiters.values()) {
      waiter.reject(new Error("connect: the session closed while attaching"));
    }
    this.#attachWaiters.clear();
    this.#readyReject?.(new Error("connect: the session closed before it was ready"));
    const paths = [...this.#paths.values()];
    for (const path of paths) this.#clearPathProbe(path);
    this.#paths.clear();
    this.#activePathId = null;
    for (const path of paths) {
      path.stream.onmessage = null;
      path.stream.onclose = null;
      path.stream.close(code, reason);
    }
    this.#emitPathChange();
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

  #addPath(stream: ConnectStream, rank: number, kind: string, activate: boolean, token: string | null = null): Path {
    const path: Path = {
      id: this.#nextPathId,
      stream,
      rank,
      kind,
      token,
      rtt: null,
      probe: null,
      missedPings: 0,
      staleSince: null,
      recentProbes: new Map(),
    };
    this.#nextPathId += 1;
    this.#paths.set(path.id, path);
    stream.onmessage = (data) => {
      if (this.#paths.get(path.id) === path) this.#onFrame(data, path);
    };
    stream.onclose = (code, reason) => {
      if (this.#paths.get(path.id) === path) this.#handlePathClose(path, code, reason);
    };
    if (activate) this.#activatePath(path.id);
    return path;
  }

  #activatePath(id: number): void {
    if (!this.#paths.has(id)) return;
    if (this.#activePathId === id) return;
    this.#activePathId = id;
    this.#emitPathChange();
    this.#scheduleProbe(0);
  }

  #activateIfBest(path: Path): boolean {
    const active = this.#activePath();
    if (active === null || path.rank < active.rank || (path.rank === active.rank && path.id > active.id)) {
      if (this.#activePathId === path.id) return false;
      this.#activatePath(path.id);
      return true;
    }
    this.#emitPathChange();
    return false;
  }

  #scheduleProbe(delayMs: number): void {
    this.#clearProbeTimer();
    if (this.#closed || this.#activePath() === null) return;
    const timer = setTimeout(() => {
      this.#probeTimer = null;
      const path = this.#activePath();
      if (path === null || path.probe !== null) return;
      this.#startProbe(path);
    }, delayMs);
    timer.unref();
    this.#probeTimer = timer;
  }

  #startProbe(path: Path): void {
    if (this.#closed || this.#paths.get(path.id) !== path) return;
    this.#clearProbeTimer();
    this.#clearPathProbe(path);
    const payload = this.#options.randomBytes(8);
    const token = base64url(payload);
    const sentAt = this.#options.now();
    path.recentProbes.set(token, sentAt);
    while (path.recentProbes.size > MAX_RECENT_PROBES) {
      const oldest = path.recentProbes.keys().next().value;
      if (oldest === undefined) break;
      path.recentProbes.delete(oldest);
    }
    const minTimeout = path.kind === "relay" ? MIN_RELAY_PING_TIMEOUT_MS : MIN_PING_TIMEOUT_MS;
    const timeoutMs =
      this.#options.pingTimeoutMs ??
      Math.max(3 * (path.rtt ?? DEFAULT_PING_RTT_MS), minTimeout);
    const timer = setTimeout(() => {
      if (path.probe?.token !== token) return;
      path.probe = null;
      this.#handleProbeTimeout(path);
    }, timeoutMs);
    timer.unref();
    path.probe = { token, sentAt, timer };
    try {
      this.#sendInternalOn(path, INTERNAL_PING, payload);
    } catch {
      this.#clearPathProbe(path);
    }
  }

  #handleProbeTimeout(path: Path): void {
    if (this.#closed || this.#paths.get(path.id) !== path) return;
    path.missedPings += 1;
    const hasAlternative = this.#paths.size > 1;
    if (hasAlternative) {
      this.dropPath(path.id, 1006, "ping timed out");
      return;
    }
    const staleMisses = path.kind === "relay" ? RELAY_STALE_MISSES : 1;
    if (path.missedPings >= staleMisses) {
      const now = this.#options.now();
      if (path.staleSince === null) {
        path.staleSince = now;
        this.#emitPathChange();
      } else if (now - path.staleSince >= this.#options.staleLimitMs) {
        this.dropPath(path.id, 1006, "ping timed out");
        return;
      }
    }
    if (this.#activePathId === path.id) this.#scheduleProbe(this.#options.pingIntervalMs);
  }

  #clearPathProbe(path: Path): void {
    if (path.probe === null) return;
    clearTimeout(path.probe.timer);
    path.probe = null;
  }

  #clearProbeTimer(): void {
    if (this.#probeTimer !== null) {
      clearTimeout(this.#probeTimer);
      this.#probeTimer = null;
    }
  }

  #activePath(): Path | null {
    if (this.#activePathId === null) return null;
    return this.#paths.get(this.#activePathId) ?? null;
  }

  #bestPath(): Path | null {
    let best: Path | null = null;
    for (const path of this.#paths.values()) {
      if (best === null || path.rank < best.rank || (path.rank === best.rank && path.id > best.id)) best = path;
    }
    return best;
  }

  #removePath(path: Path, code: number, reason: string, notify: boolean): boolean {
    if (this.#paths.get(path.id) !== path) return false;
    this.#paths.delete(path.id);
    this.#clearPathProbe(path);
    path.stream.onmessage = null;
    path.stream.onclose = null;
    path.stream.close(code, reason);
    const attachWaiter = this.#attachWaiters.get(path.id);
    if (attachWaiter !== undefined) {
      this.#attachWaiters.delete(path.id);
      const error = new Error("connect: the path closed while attaching") as Error & {
        code?: number;
        reason?: string;
      };
      error.code = code;
      if (reason !== "") error.reason = reason;
      attachWaiter.reject(error);
    }
    let switched = false;
    if (this.#activePathId === path.id) {
      this.#activePathId = null;
      const next = this.#bestPath();
      if (next !== null) {
        this.#activatePath(next.id);
        switched = true;
      } else {
        this.#clearAckTimer();
        this.#clearProbeTimer();
        this.#readyReject?.(new Error("connect: the path closed before the session was ready"));
        this.#readyReject = null;
        if (notify) this.onpathlost?.(code, reason);
      }
    }
    this.#emitPathChange();
    return switched;
  }

  #handlePathClose(path: Path, code: number, reason: string): void {
    if (this.#removePath(path, code, reason, true)) this.#resend();
    this.#announceAbandoned(path);
  }

  #announceAbandoned(path: Path): void {
    const kind = path.kind;
    const token = path.token ?? "";
    queueMicrotask(() => {
      if (this.#closed || this.#paths.size === 0) return;
      try {
        this.#sendInternal(INTERNAL_FALLBACK, new TextEncoder().encode(`${kind}:${token}`));
      } catch {
        return;
      }
    });
  }

  #write(frame: Uint8Array, path: Path | null = this.#activePath()): void {
    if (path === null) throw new Error("connect: the session has no path");
    const send = path.stream.sendFrame?.bind(path.stream) ?? path.stream.send.bind(path.stream);
    send(frame);
  }

  #emitPathChange(): void {
    if (this.#closed) return;
    const info = this.path;
    for (const listener of this.#pathListeners) listener(info);
  }

  #onFrame(frame: Uint8Array, path?: Path): void {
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
      if (opened.counter > expected) {
        if (opened.channel === 0 && opened.plaintext.length >= 2 && opened.plaintext[0] === INTERNAL_PREFIX) {
          const type = opened.plaintext[1] ?? -1;
          if (type === INTERNAL_ATTACHED || type === INTERNAL_PING || type === INTERNAL_PONG) {
            this.#handleInternal(type, opened.plaintext.subarray(2), path);
          }
        }
        return;
      }
      this.#receiveCounters[opened.channel] = expected + 1n;
    } else if (!this.#replay.accept(opened.counter)) {
      return;
    }
    if (opened.channel === 0 && opened.plaintext.length >= 2 && opened.plaintext[0] === INTERNAL_PREFIX) {
      this.#handleInternal(opened.plaintext[1] ?? -1, opened.plaintext.subarray(2), path);
      return;
    }
    this.#emitMessage(opened.channel, opened.plaintext);
    this.#noteReceived(opened.channel);
  }

  #emitMessage(channel: ChannelId, data: Uint8Array): void {
    const listeners = this.#channelListeners.get(channel);
    const hasListeners = listeners !== undefined && listeners.size > 0;
    if (this.#messageHandler === null && !hasListeners) {
      this.#pendingMessages.push({ channel, data });
    } else {
      this.#messageHandler?.(channel, data);
    }
    if (listeners !== undefined) {
      for (const listener of listeners) listener(data);
    }
  }

  #handleInternal(type: number, payload: Uint8Array, path?: Path): void {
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
        if (path !== undefined) {
          const waiter = this.#attachWaiters.get(path.id);
          if (waiter !== undefined) {
            this.#attachWaiters.delete(path.id);
            waiter.resolve();
          }
          return;
        }
        if (this.#attachWaiters.size === 1) {
          const first = this.#attachWaiters.entries().next().value;
          if (first !== undefined) {
            this.#attachWaiters.delete(first[0]);
            first[1].resolve();
          }
        }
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
      case INTERNAL_FALLBACK: {
        const text = fromUtf8(payload);
        const separator = text.indexOf(":");
        if (separator <= 0) return;
        const kind = text.slice(0, separator);
        if (!Object.prototype.hasOwnProperty.call(PATH_RANK, kind)) return;
        const rawToken = text.slice(separator + 1);
        const token = rawToken === "" ? null : rawToken;
        let dropped = false;
        for (const path of [...this.#paths.values()]) {
          if (path.kind !== kind || path.token !== token) continue;
          if (this.#paths.get(path.id) !== path) continue;
          this.#removePath(path, 1006, "peer abandoned path", true);
          dropped = true;
        }
        if (dropped) this.#resend();
        return;
      }
      case INTERNAL_PING: {
        try {
          if (path !== undefined && this.#paths.get(path.id) === path) this.#sendInternalOn(path, INTERNAL_PONG, payload);
          else this.#sendInternal(INTERNAL_PONG, payload);
        } catch {
          return;
        }
        return;
      }
      case INTERNAL_PONG: {
        const token = base64url(payload);
        for (const candidate of this.#paths.values()) {
          const currentProbe = candidate.probe?.token === token ? candidate.probe : null;
          const recentSentAt = currentProbe !== null ? currentProbe.sentAt : candidate.recentProbes.get(token);
          if (recentSentAt === undefined) continue;
          candidate.recentProbes.delete(token);
          if (candidate.probe !== null) {
            clearTimeout(candidate.probe.timer);
            candidate.probe = null;
          }
          const wasStale = candidate.missedPings > 0 || candidate.staleSince !== null;
          const hadStaleFlag = candidate.staleSince !== null;
          candidate.missedPings = 0;
          candidate.staleSince = null;
          const measured = Math.max(0, this.#options.now() - recentSentAt);
          candidate.rtt =
            candidate.rtt === null ? measured : Math.round(candidate.rtt * 0.75 + measured * 0.25);
          if (hadStaleFlag) this.#emitPathChange();
          if (this.#activePathId === candidate.id) {
            this.#scheduleProbe(this.#options.pingIntervalMs);
            if (wasStale && this.#unackedBytes > 0) this.#resend();
          }
          break;
        }
        this.onpong?.(payload);
        for (const listener of this.#pongListeners) listener(payload);
        const waiter = this.#pongWaiters.get(token);
        waiter?.();
        return;
      }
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
    const before = this.#unackedBytes;
    while (queue.length > 0) {
      const first = queue[0];
      if (first === undefined || first.counter > counter) break;
      queue.shift();
      this.#unackedBytes -= first.frame.length;
    }
    if (this.#unackedBytes < before) {
      for (const listener of this.#sendableListeners) listener();
    }
  }

  #resend(): void {
    for (;;) {
      const path = this.#activePath();
      if (path === null) return;
      try {
        for (const channel of [0, 4, 1, 3] as const) {
          for (const entry of this.#unacked[channel] ?? []) {
            this.#totalFrames += 1;
            this.#write(entry.frame, path);
          }
        }
        return;
      } catch {
        if (this.#paths.get(path.id) === path) {
          this.#removePath(path, 1006, "write failed", true);
          this.#announceAbandoned(path);
        } else if (this.#activePathId === path.id) this.#activePathId = null;
        if (this.#activePathId === null) return;
      }
    }
  }

  #sendInternal(type: number, payload: Uint8Array = new Uint8Array(0)): void {
    this.send(0, internal(type, payload));
  }

  #sendInternalOn(path: Path, type: number, payload: Uint8Array = new Uint8Array(0)): void {
    this.#sendOn(path, 0, internal(type, payload));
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

  #emitClose(code: number, reason: string): void {
    if (this.#closeEmitted) return;
    this.#closeEmitted = true;
    this.onclose?.(code, reason);
    for (const listener of this.#closeListeners) listener(code, reason);
  }
}

export async function acceptSessionPath(
  stream: ConnectStream,
  sessions: ReadonlyMap<string, ConnectSession>,
  options: ConnectPathOptions = {},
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
  if (!session.acceptAttach(stream, first.subarray(SESSION_ID_BYTES), pending, options)) {
    stream.close(4403, "attach refused");
    return null;
  }
  return session;
}

