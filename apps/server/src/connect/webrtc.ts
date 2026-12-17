import { networkInterfaces } from "node:os";
import {
  attachPath,
  attachWebRtc,
  PATH_RANK,
  type ConnectPathInfo,
  type ConnectSession,
  type WebRtcChannel,
  type WebRtcChannelInit,
  type WebRtcLink,
  type WebRtcPeer,
} from "@chaeyn/maru-protocol/connect";
import { loadNodeDataChannel, type NativeDataChannel, type NativePeerConnection } from "./datachannel.js";

const CONNECT_ICE_SERVERS = [
  "stun:stun.cloudflare.com:3478",
  "stun:stun.l.google.com:19302",
] as const;

class NativeWebRtcChannel implements WebRtcChannel {
  readonly #channel: NativeDataChannel;

  constructor(channel: NativeDataChannel) {
    this.#channel = channel;
  }

  send(data: Uint8Array): void {
    if (!this.#channel.sendMessageBinary(Buffer.from(data))) {
      throw new Error("connect: the data channel did not accept the frame");
    }
  }

  close(): void {
    this.#channel.close();
  }

  isOpen(): boolean {
    return this.#channel.isOpen();
  }

  bufferedAmount(): number {
    return this.#channel.bufferedAmount();
  }

  onOpen(listener: () => void): void {
    this.#channel.onOpen(listener);
  }

  onClosed(listener: () => void): void {
    this.#channel.onClosed(listener);
  }

  onError(listener: (error: string) => void): void {
    this.#channel.onError(listener);
  }

  onMessage(listener: (data: Uint8Array) => void): void {
    this.#channel.onMessage((data) => {
      listener(typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data));
    });
  }
}

class NativeWebRtcPeer implements WebRtcPeer {
  readonly #pc: NativePeerConnection;
  #candidate: ((candidate: string, mid: string) => void) | null = null;
  #state: ((state: string) => void) | null = null;

  constructor(label: string, iceServers: readonly string[]) {
    const native = loadNodeDataChannel();
    this.#pc = new native.PeerConnection(label, {
      iceServers: [...iceServers],
      disableAutoNegotiation: true,
    });
    this.#pc.onLocalCandidate((candidate, mid) => {
      this.#candidate?.(candidate, mid);
    });
    this.#pc.onStateChange((state) => {
      this.#state?.(state);
    });
  }

  createDataChannel(id: number, label: string, init: WebRtcChannelInit): WebRtcChannel {
    return new NativeWebRtcChannel(
      this.#pc.createDataChannel(label, {
        negotiated: init.negotiated,
        id,
        unordered: !init.ordered,
        ...(init.maxRetransmits === undefined ? {} : { maxRetransmits: init.maxRetransmits }),
      }),
    );
  }

  async createOffer(): Promise<string> {
    const pc = this.#pc;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("connect: the WebRTC offer timed out"));
      }, 15_000);
      pc.onLocalDescription((sdp, type) => {
        if (type !== "offer") return;
        clearTimeout(timer);
        resolve(sdp);
      });
      pc.setLocalDescription("offer");
    });
  }

  async acceptOffer(sdp: string): Promise<string> {
    const pc = this.#pc;
    const answer = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("connect: the WebRTC answer timed out"));
      }, 15_000);
      pc.onLocalDescription((localSdp, type) => {
        if (type !== "answer") return;
        clearTimeout(timer);
        resolve(localSdp);
      });
    });
    pc.setRemoteDescription(sdp, "offer");
    pc.setLocalDescription("answer");
    return answer;
  }

  acceptAnswer(sdp: string): void {
    this.#pc.setRemoteDescription(sdp, "answer");
  }

  addRemoteCandidate(candidate: string, mid: string): void {
    this.#pc.addRemoteCandidate(candidate, mid);
  }

  onLocalCandidate(listener: (candidate: string, mid: string) => void): void {
    this.#candidate = listener;
  }

  onStateChange(listener: (state: string) => void): void {
    this.#state = listener;
  }

  close(): void {
    this.#pc.close();
  }
}

export function createWebRtcPeer(
  label: string,
  iceServers: readonly string[] = CONNECT_ICE_SERVERS,
): WebRtcPeer {
  return new NativeWebRtcPeer(label, iceServers);
}

function networkSignature(): string {
  const rows: string[] = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const address of addresses ?? []) {
      rows.push(`${name}|${address.family}|${address.address}|${address.internal ? "1" : "0"}`);
    }
  }
  return rows.sort().join("\n");
}

function watchNetwork(onChange: () => void, intervalMs = 1_000): () => void {
  let previous = networkSignature();
  const timer = setInterval(() => {
    const next = networkSignature();
    if (next === previous) return;
    previous = next;
    onChange();
  }, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}

interface DirectPathOptions {
  readonly label?: string;
  readonly iceServers?: readonly string[];
  readonly onPath?: (path: ConnectPathInfo | null) => void;
  readonly networkPollMs?: number;
}

export interface DirectPath extends WebRtcLink {
  close(): void;
}

export function startDirectPath(
  session: ConnectSession,
  options: DirectPathOptions = {},
): DirectPath {
  const link = attachWebRtc({
    session,
    role: "offerer",
    createPeer: () =>
      createWebRtcPeer(
        options.label ?? `maru-${session.id ?? "client"}`,
        options.iceServers ?? CONNECT_ICE_SERVERS,
      ),
    onStream: async (stream) => {
      const id = await attachPath(session, stream, {
        rank: PATH_RANK.direct,
        kind: "direct",
      });
      if (id === null) {
        stream.close(1006, "direct path refused");
        return;
      }
      options.onPath?.(session.path);
    },
  });
  const stopWatching = watchNetwork(() => {
    void link.restart().catch(() => undefined);
  }, options.networkPollMs ?? 1_000);
  const unsubscribe = session.addPathListener((path) => {
    options.onPath?.(path);
  });
  void link.start().catch(() => undefined);
  return {
    start: () => link.start(),
    restart: () => link.restart(),
    transport: () => link.transport(),
    close() {
      stopWatching();
      unsubscribe();
      link.close();
    },
  };
}