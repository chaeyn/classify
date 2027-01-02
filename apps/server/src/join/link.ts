import { sign, type KeyObject } from "node:crypto";
import {
  helloSignedText,
  isPrimaryFrame,
  parseJson,
  parseServerFrame,
  PROTOCOL_VERSION,
  type EventFrame,
  type MethodName,
  type MovedTo,
  type ResponseFrame,
} from "@chaeyn/classify-protocol";
import { WebSocket, type RawData } from "ws";
import type { JoinState } from "../daemon/status.js";
import { HeartbeatDiagnostics, readBufferedBytes, type HeartbeatOverrides } from "../heartbeat.js";

const RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const IDLE_MS = 60_000;
const CLOSE_GOING_AWAY = 1001;
const CLOSE_UNSUPPORTED = 1003;
const CLOSE_ABNORMAL = 1006;
export const UNREADABLE_REASON = "this joined build cannot read the main device; update Classify Server on this device";
const CLOSE_REFUSED = 4401;
const CLOSE_REVOKED = 4403;
const CLOSE_WAIT_MS = 1_000;
const HELLO_ID = 1;

export type LinkLog = (level: "info" | "warn" | "error", event: string, fields?: Readonly<Record<string, string | number>>) => void;

interface LinkOptions {
  readonly socketUrl: string;
  readonly device: string;
  readonly privateKey: KeyObject;
  readonly lastSeq: number | null;
  readonly log: LinkLog;
  readonly onSeq: (seq: number) => void;
  readonly onEvent?: (frame: EventFrame) => boolean | undefined;
  readonly onConnected?: (resumed: boolean) => void;
  readonly onAsk?: (value: unknown, send: (frame: object) => void) => void;
  readonly onBinary?: (data: Uint8Array) => void;
  readonly onDropped?: () => void;
  readonly onHalted?: (state: JoinState, moved: MovedTo | null) => void;
  readonly headers?: (url: string) => Readonly<Record<string, string>> | undefined;
  readonly retryMs?: number;
  readonly maxRetryMs?: number;
  readonly idleMs?: number;
  readonly heartbeat?: HeartbeatOverrides;
}

export class PrimaryLink {
  readonly #options: LinkOptions;
  #socketUrl: string;
  #state: JoinState = "connecting";
  #lastSeq: number | null;
  #socket: WebSocket | null = null;
  #retry: NodeJS.Timeout | null = null;
  #idle: NodeJS.Timeout | null = null;
  #delay: number;
  #stopped = false;
  #halted = false;
  #nextId = 2;
  #pending = new Map<number, { method: MethodName; resolve: (frame: ResponseFrame) => void; reject: (error: Error) => void }>();
  #heartbeat: { readonly socket: WebSocket; readonly diagnostics: HeartbeatDiagnostics } | null = null;

  constructor(options: LinkOptions) {
    this.#options = options;
    this.#socketUrl = options.socketUrl;
    this.#lastSeq = options.lastSeq;
    this.#delay = options.retryMs ?? RETRY_MS;
  }

  state(): JoinState {
    return this.#state;
  }

  lastSeq(): number | null {
    return this.#lastSeq;
  }

  call(method: MethodName, params: unknown): Promise<ResponseFrame> {
    const socket = this.#socket;
    if (this.#state !== "connected" || socket === null || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("primary unreachable"));
    }
    const id = this.#nextId;
    this.#nextId += 1;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { method, resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  sendBinary(data: Uint8Array): void {
    const socket = this.#socket;
    if (this.#state !== "connected" || socket === null || socket.readyState !== WebSocket.OPEN) {
      throw new Error("primary unreachable");
    }
    socket.send(Buffer.from(data));
  }

  advance(seq: number): void {
    if (this.#lastSeq !== null && seq <= this.#lastSeq) return;
    this.#moveTo(seq);
  }

  commit(seq: number): void {
    if (this.#lastSeq === seq) return;
    this.#moveTo(seq);
  }

  start(): void {
    this.#dial();
  }

  retarget(url: string): void {
    this.#socketUrl = url;
    if (this.#stopped) return;
    this.#halted = false;
    this.#delay = this.#options.retryMs ?? RETRY_MS;
    if (this.#retry !== null) clearTimeout(this.#retry);
    this.#retry = null;
    const socket = this.#socket;
    if (socket === null) this.#dial();
    else socket.terminate();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#clearTimers();
    this.#closeHeartbeat();
    const socket = this.#socket;
    this.#socket = null;
    this.#options.onDropped?.();
    if (socket === null || socket.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        socket.terminate();
        resolve();
      }, CLOSE_WAIT_MS);
      socket.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else socket.close(CLOSE_GOING_AWAY, "going away");
    });
  }

  #dial(): void {
    if (this.#stopped || this.#halted) return;
    this.#retry = null;
    if (this.#state !== "offline") this.#state = "connecting";
    const headers = this.#options.headers?.(this.#socketUrl);
    const socket = new WebSocket(this.#socketUrl, {
      perMessageDeflate: false,
      handshakeTimeout: 10_000,
      ...(headers === undefined ? {} : { headers }),
    });
    this.#socket = socket;
    this.#openHeartbeat(socket);
    this.#touch(socket);
    socket.on("message", (data, isBinary) => {
      this.#touch(socket);
      if (isBinary) {
        this.#binary(socket, data);
        return;
      }
      this.#receive(socket, data);
    });
    socket.on("ping", () => {
      this.#touch(socket);
      this.#heartbeatFor(socket)?.pingReceived(socketOpen(socket), readBufferedBytes(socket));
    });
    socket.on("error", (error: Error) => {
      this.#options.log("error", "join-socket", { message: error.message });
    });
    socket.on("close", (code, reason) => {
      this.#closed(socket, code, reason.length > 0 ? reason.toString("utf8") : "the connection closed");
    });
  }

  #touch(socket: WebSocket): void {
    if (socket !== this.#socket) return;
    if (this.#idle !== null) clearTimeout(this.#idle);
    const idleMs = this.#options.idleMs ?? IDLE_MS;
    this.#idle = setTimeout(() => {
      this.#heartbeatFor(socket)?.missingPing(readBufferedBytes(socket));
      this.#drop(socket, `no frame or ping from the main device for ${String(idleMs)} ms`);
    }, idleMs);
    this.#idle.unref();
  }

  #drop(socket: WebSocket, reason: string): void {
    socket.terminate();
    this.#closed(socket, CLOSE_ABNORMAL, reason);
  }

  #unreadable(socket: WebSocket, issue: string): void {
    this.#options.log("error", "join-unreadable", { issue: issue.slice(0, 200) });
    this.#halt("version-mismatch");
    this.#socket = null;
    this.#failPending();
    this.#options.onDropped?.();
    socket.close(CLOSE_UNSUPPORTED, UNREADABLE_REASON);
  }

  #binary(socket: WebSocket, data: RawData): void {
    if (socket !== this.#socket) return;
    if (this.#state !== "connected") return;
    const bytes =
      Buffer.isBuffer(data)
        ? new Uint8Array(data)
        : Array.isArray(data)
          ? new Uint8Array(Buffer.concat(data))
          : new Uint8Array(data);
    this.#options.onBinary?.(bytes);
  }

  #receive(socket: WebSocket, data: RawData): void {
    if (socket !== this.#socket || !Buffer.isBuffer(data)) return;
    const json = parseJson(data.toString("utf8"));
    if (json.ok && isPrimaryFrame(json.value)) {
      this.#ask(socket, json.value);
      return;
    }
    const parsed = json.ok ? parseServerFrame(json.value, (frameId) => this.#methodOf(frameId), "open") : null;
    if (parsed === null || !parsed.ok) {
      const issue = parsed?.issues[0];
      this.#unreadable(socket, issue === undefined ? "not JSON" : `${issue.path} ${issue.message}`);
      return;
    }
    if (parsed.value.kind === "unknown event") return;
    if (parsed.value.kind === "response") {
      const frame = parsed.value.frame;
      if (frame.id === HELLO_ID) this.#helloAnswered(socket, frame);
      else this.#answered(frame);
      return;
    }
    this.#event(socket, parsed.value.frame);
  }

  #ask(socket: WebSocket, value: unknown): void {
    if (this.#state !== "connected") return;
    this.#options.onAsk?.(value, (frame) => {
      if (socket === this.#socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
    });
  }

  #methodOf(frameId: number): MethodName | undefined {
    if (frameId === HELLO_ID) return "hello";
    return this.#pending.get(frameId)?.method;
  }

  #answered(frame: ResponseFrame): void {
    const pending = this.#pending.get(frame.id);
    if (pending === undefined) return;
    this.#pending.delete(frame.id);
    pending.resolve(frame);
  }

  #event(socket: WebSocket, frame: EventFrame): void {
    if (frame.event === "challenge") {
      this.#sendHello(socket, frame.data.nonce);
      return;
    }
    const held = this.#options.onEvent?.(frame) === false;
    if (frame.event === "message.delta" || frame.event === "account.signIn" || frame.event === "import" || frame.event === "document.update" || frame.event === "usage") return;
    if (held) return;
    this.#moveTo(frame.seq);
  }

  #sendHello(socket: WebSocket, nonce: string): void {
    const signature = sign(null, Buffer.from(helloSignedText(nonce), "utf8"), this.#options.privateKey).toString("base64url");
    const params = { protocol: PROTOCOL_VERSION, device: this.#options.device, signature, lastSeq: this.#lastSeq };
    socket.send(JSON.stringify({ id: HELLO_ID, method: "hello", params }));
  }

  #helloAnswered(socket: WebSocket, frame: ResponseFrame): void {
    if (frame.ok) {
      this.#state = "connected";
      this.#delay = this.#options.retryMs ?? RETRY_MS;
      this.#options.log("info", "join-connected", { lastSeq: this.#lastSeq ?? -1 });
      this.#options.onConnected?.(this.#lastSeq !== null);
      return;
    }
    const code = frame.error.code;
    if (code === "moved") this.#halt("moved", frame.error.moved ?? null);
    else if (code === "revoked") this.#halt("revoked");
    else if (code === "unauthorized") this.#halt("unauthorized");
    else if (code === "version_mismatch") this.#halt("version-mismatch");
    else this.#drop(socket, `hello refused: ${code}`);
  }

  #moveTo(seq: number): void {
    this.#lastSeq = seq;
    this.#options.onSeq(seq);
  }

  #halt(state: JoinState, moved: MovedTo | null = null): void {
    if (this.#halted) return;
    this.#halted = true;
    this.#state = state;
    this.#clearTimers();
    this.#closeHeartbeat();
    this.#options.log(
      "error",
      "join-stopped",
      moved === null ? { state } : { state, movedTo: moved.name },
    );
    this.#options.onHalted?.(state, moved);
  }

  #closed(socket: WebSocket, code: number, reason: string): void {
    if (socket !== this.#socket) return;
    this.#socket = null;
    this.#closeHeartbeat(socket);
    this.#failPending();
    this.#options.onDropped?.();
    if (this.#idle !== null) clearTimeout(this.#idle);
    this.#idle = null;
    if (this.#stopped) return;
    if (code === CLOSE_REVOKED) this.#halt("revoked");
    if (this.#halted) return;
    if (code === CLOSE_REFUSED) {
      this.#halt("unauthorized");
      return;
    }
    const max = this.#options.maxRetryMs ?? MAX_RETRY_MS;
    const wait = Math.round(this.#delay * (1 + Math.random() * 0.2));
    this.#delay = Math.min(this.#delay * 2, max);
    this.#options.log("info", "join-dropped", { state: this.#state, code, reason, retryMs: wait });
    this.#state = "offline";
    this.#retry = setTimeout(() => {
      this.#dial();
    }, wait);
  }

  #failPending(): void {
    const pending = this.#pending;
    this.#pending = new Map();
    const error = new Error("primary unreachable");
    for (const item of pending.values()) item.reject(error);
  }

  #clearTimers(): void {
    if (this.#retry !== null) clearTimeout(this.#retry);
    if (this.#idle !== null) clearTimeout(this.#idle);
    this.#retry = null;
    this.#idle = null;
  }

  #openHeartbeat(socket: WebSocket): void {
    this.#closeHeartbeat();
    try {
      this.#heartbeat = {
        socket,
        diagnostics: new HeartbeatDiagnostics({
          ...(this.#options.heartbeat ?? {}),
          side: "joined",
          log: (_level, event, fields) => {
            this.#options.log("warn", event, fields);
          },
        }),
      };
    } catch {
      this.#heartbeat = null;
    }
  }

  #heartbeatFor(socket: WebSocket): HeartbeatDiagnostics | null {
    const current = this.#heartbeat;
    if (current === null || current.socket !== socket) return null;
    return current.diagnostics;
  }

  #closeHeartbeat(socket?: WebSocket): void {
    const current = this.#heartbeat;
    if (current === null) return;
    if (socket !== undefined && current.socket !== socket) return;
    this.#heartbeat = null;
    current.diagnostics.close();
  }
}

function socketOpen(socket: WebSocket): boolean {
  try {
    return socket.readyState === WebSocket.OPEN;
  } catch {
    return false;
  }
}
