import type { ConnectSession } from "./session.js";
import type { ConnectStream } from "./stream.js";

export const WEBRTC_CHANNEL_IDS = [0, 1, 2, 3, 4] as const;
export const WEBRTC_CHANNEL_LABELS = ["control", "terminal", "screen", "files", "signal"] as const;

export interface WebRtcChannel {
  send(data: Uint8Array): void;
  close(): void;
  isOpen(): boolean;
  bufferedAmount(): number;
  setBufferedAmountLowThreshold(bytes: number): void;
  onBufferedAmountLow(listener: () => void): void;
  onOpen(listener: () => void): void;
  onClosed(listener: () => void): void;
  onError(listener: (error: string) => void): void;
  onMessage(listener: (data: Uint8Array) => void): void;
}

export interface WebRtcChannelInit {
  readonly negotiated: boolean;
  readonly id: number;
  readonly ordered: boolean;
  readonly maxRetransmits?: number;
}

export interface WebRtcPeer {
  createDataChannel(id: number, label: string, init: WebRtcChannelInit): WebRtcChannel;
  createOffer(): Promise<string>;
  acceptOffer(sdp: string): Promise<string>;
  acceptAnswer(sdp: string): void;
  addRemoteCandidate(candidate: string, mid: string): void;
  onLocalCandidate(listener: (candidate: string, mid: string) => void): void;
  onStateChange(listener: (state: string) => void): void;
  close(): void;
}

export type ConnectSignal =
  | { readonly v: 1; readonly type: "offer"; readonly sdp: string; readonly restart: boolean }
  | { readonly v: 1; readonly type: "answer"; readonly sdp: string }
  | { readonly v: 1; readonly type: "candidate"; readonly candidate: string; readonly mid: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeSignal(signal: ConnectSignal): Uint8Array {
  return encoder.encode(JSON.stringify(signal));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function decodeSignal(data: Uint8Array): ConnectSignal | null {
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(data));
  } catch {
    return null;
  }
  if (!isRecord(value) || value.v !== 1 || typeof value.type !== "string") return null;
  if (value.type === "offer") {
    if (typeof value.sdp !== "string" || typeof value.restart !== "boolean") return null;
    return { v: 1, type: "offer", sdp: value.sdp, restart: value.restart };
  }
  if (value.type === "answer") {
    if (typeof value.sdp !== "string") return null;
    return { v: 1, type: "answer", sdp: value.sdp };
  }
  if (value.type === "candidate") {
    if (typeof value.candidate !== "string" || typeof value.mid !== "string") return null;
    return { v: 1, type: "candidate", candidate: value.candidate, mid: value.mid };
  }
  return null;
}

export interface WebRtcTransportOptions {
  readonly peer: WebRtcPeer;
  readonly sendSignal: (signal: ConnectSignal) => void;
}

export class WebRtcTransport {
  onstream: ((stream: ConnectStream) => void) | null = null;
  onclose: ((reason: string) => void) | null = null;

  readonly #peer: WebRtcPeer;
  readonly #sendSignal: (signal: ConnectSignal) => void;
  readonly #channels = new Map<number, WebRtcChannel>();
  readonly #lowListeners = new Map<number, Set<() => void>>();
  readonly #open = new Set<number>();
  readonly #queuedMessages: Uint8Array[] = [];
  #pendingCandidates: { readonly candidate: string; readonly mid: string }[] = [];
  #remoteSet = false;
  #stream: ConnectStream | null = null;
  #closed = false;

  constructor(options: WebRtcTransportOptions) {
    this.#peer = options.peer;
    this.#sendSignal = options.sendSignal;
    this.#peer.onLocalCandidate((candidate, mid) => {
      if (this.#closed) return;
      this.#sendSignal({ v: 1, type: "candidate", candidate, mid });
    });
    this.#peer.onStateChange((state) => {
      if (state === "failed" || state === "closed") this.close(state);
    });
    for (const id of WEBRTC_CHANNEL_IDS) {
      const channel = this.#peer.createDataChannel(id, WEBRTC_CHANNEL_LABELS[id], {
        negotiated: true,
        id,
        ordered: id !== 2,
        ...(id === 2 ? { maxRetransmits: 0 } : {}),
      });
      this.#channels.set(id, channel);
      if (id === 3) {
        channel.setBufferedAmountLowThreshold(0);
        channel.onBufferedAmountLow(() => {
          const listeners = this.#lowListeners.get(id);
          if (listeners === undefined) return;
          for (const listener of [...listeners]) listener();
        });
      }
      channel.onOpen(() => {
        this.#open.add(id);
        this.#maybeOpen();
      });
      channel.onClosed(() => {
        this.#open.delete(id);
        this.close("data channel closed");
      });
      channel.onError(() => undefined);
      channel.onMessage((data) => {
        this.#deliver(data);
      });
      if (channel.isOpen()) this.#open.add(id);
    }
    queueMicrotask(() => {
      this.#maybeOpen();
    });
  }

  get stream(): ConnectStream | null {
    return this.#stream;
  }

  async start(): Promise<void> {
    if (this.#closed) throw new Error("connect: the WebRTC transport is closed");
    const sdp = await this.#peer.createOffer();
    this.#sendSignal({ v: 1, type: "offer", sdp, restart: false });
  }

  async restart(): Promise<void> {
    if (this.#closed) throw new Error("connect: the WebRTC transport is closed");
    const sdp = await this.#peer.createOffer();
    this.#sendSignal({ v: 1, type: "offer", sdp, restart: true });
  }

  async receive(signal: ConnectSignal): Promise<void> {
    if (this.#closed) return;
    if (signal.type === "offer") {
      const answer = await this.#peer.acceptOffer(signal.sdp);
      this.#remoteSet = true;
      this.#flushCandidates();
      this.#sendSignal({ v: 1, type: "answer", sdp: answer });
      return;
    }
    if (signal.type === "answer") {
      this.#peer.acceptAnswer(signal.sdp);
      this.#remoteSet = true;
      this.#flushCandidates();
      return;
    }
    if (!this.#remoteSet) {
      this.#pendingCandidates.push({ candidate: signal.candidate, mid: signal.mid });
      return;
    }
    this.#peer.addRemoteCandidate(signal.candidate, signal.mid);
  }

  close(reason = "closed"): void {
    if (this.#closed) return;
    this.#closed = true;
    const stream = this.#stream;
    this.#stream = null;
    for (const channel of this.#channels.values()) {
      try {
        channel.close();
      } catch {
        continue;
      }
    }
    this.#channels.clear();
    this.#lowListeners.clear();
    this.#open.clear();
    this.#queuedMessages.length = 0;
    try {
      this.#peer.close();
    } catch {
      // the native peer may already be closed
    }
    if (stream !== null) stream.onclose?.(1006, reason);
    this.onclose?.(reason);
  }

  #flushCandidates(): void {
    const pending = this.#pendingCandidates;
    this.#pendingCandidates = [];
    for (const entry of pending) this.#peer.addRemoteCandidate(entry.candidate, entry.mid);
  }

  #deliver(data: Uint8Array): void {
    if (this.#closed) return;
    const stream = this.#stream;
    if (stream === null || stream.onmessage === null) {
      this.#queuedMessages.push(data);
      return;
    }
    stream.onmessage(data);
  }

  #maybeOpen(): void {
    if (this.#stream !== null || this.#closed) return;
    for (const id of WEBRTC_CHANNEL_IDS) {
      if (!this.#open.has(id)) return;
    }
    const channels = this.#channels;
    const lowListeners = this.#lowListeners;
    const queued = this.#queuedMessages;
    let onmessage: ((data: Uint8Array) => void) | null = null;
    const stream: ConnectStream = {
      get onmessage() {
        return onmessage;
      },
      set onmessage(listener) {
        onmessage = listener;
        if (listener === null) return;
        for (const data of queued.splice(0)) listener(data);
      },
      onclose: null,
      send(data) {
        const channel = channels.get(0);
        if (channel === undefined || !channel.isOpen()) throw new Error("connect: the control channel is not open");
        channel.send(data);
      },
      sendFrame(frame) {
        const channel = channels.get(frame[0] ?? -1);
        if (channel === undefined || !channel.isOpen()) throw new Error("connect: the data channel is not open");
        channel.send(frame);
      },
      bufferedAmount(channel) {
        return channels.get(channel)?.bufferedAmount() ?? 0;
      },
      addBufferedAmountLowListener(channel, listener) {
        let listeners = lowListeners.get(channel);
        if (listeners === undefined) {
          listeners = new Set();
          lowListeners.set(channel, listeners);
        }
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      close: (_code = 1000, reason = "") => {
        this.close(reason);
      },
    };
    this.#stream = stream;
    this.onstream?.(stream);
  }
}

export interface AttachWebRtcOptions {
  readonly session: ConnectSession;
  readonly createPeer: () => WebRtcPeer;
  readonly role: "offerer" | "answerer";
  readonly onStream: (stream: ConnectStream) => void | Promise<void>;
}

export interface WebRtcLink {
  start(): Promise<void>;
  restart(): Promise<void>;
  close(): void;
  transport(): WebRtcTransport | null;
}

export function attachWebRtc(options: AttachWebRtcOptions): WebRtcLink {
  let transport: WebRtcTransport | null = null;
  let closed = false;
  const sendSignal = (signal: ConnectSignal): void => {
    if (closed) return;
    const data = encodeSignal(signal);
    try {
      const relay = options.session.pathIdFor("relay");
      if (relay !== null) options.session.sendOnPath(relay, 4, data);
      else options.session.send(4, data);
    } catch (error) {
      if (signal.type === "candidate") return;
      throw error;
    }
  };
  const make = (): WebRtcTransport => {
    const next = new WebRtcTransport({ peer: options.createPeer(), sendSignal });
    const previous = transport;
    transport = next;
    next.onstream = (stream) => {
      void Promise.resolve(options.onStream(stream)).finally(() => {
        previous?.close();
      });
    };
    return next;
  };
  const unsubscribe = options.session.subscribe(4, (data) => {
    const signal = decodeSignal(data);
    if (signal === null || closed) return;
    if (signal.type === "offer" && signal.restart) {
      void make().receive(signal).catch(() => undefined);
      return;
    }
    if (transport === null) {
      if (signal.type !== "offer") return;
      void make().receive(signal).catch(() => undefined);
      return;
    }
    void transport.receive(signal).catch(() => undefined);
  });
  const close = (): void => {
    if (closed) return;
    closed = true;
    unsubscribe();
    transport?.close();
    transport = null;
  };
  options.session.addCloseListener(close);
  return {
    async start() {
      if (closed) throw new Error("connect: the WebRTC link is closed");
      await make().start();
    },
    async restart() {
      if (closed) throw new Error("connect: the WebRTC link is closed");
      options.session.abandonPaths("direct", 1006, "ice restart");
      options.session.probe();
      await make().restart();
    },
    close,
    transport: () => transport,
  };
}