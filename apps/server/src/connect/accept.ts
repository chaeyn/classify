import {
  isDeviceFrame,
  parse,
  parseJson,
  parseRequestFrame,
  pairFrame,
  type PairRequest,
} from "@chaeyn/classify-protocol";
import {
  attachWebRtc,
  base64url,
  ConnectMux,
  ConnectSession,
  fromBase64url,
  PATH_RANK,
  SESSION_ID_BYTES,
  type ConnectStream,
} from "@chaeyn/classify-protocol/connect";
import { findDeviceByPublicKey } from "../devices/devices.js";
import type { Services } from "../protocol/dispatch.js";
import { Session } from "../protocol/session.js";
import type { ServerIdentity } from "./keys.js";
import { pairFromConnect } from "./pair.js";
import type { ConnectSessionRegistry } from "./sessions.js";
import { createWebRtcPeer } from "./webrtc.js";

type ConnectLog = (
  level: "info" | "error",
  event: string,
  fields: Record<string, string | number>,
) => void;

function controlStream(session: ConnectSession, mux: ConnectMux): ConnectStream {
  const stream: ConnectStream = {
    onmessage: null,
    onclose: null,
    send(data) {
      mux.send(0, data);
    },
    close(code, reason) {
      mux.close(code, reason);
    },
  };
  session.subscribe(0, (data) => {
    stream.onmessage?.(data);
  });
  session.addCloseListener((code, reason) => {
    stream.onclose?.(code, reason);
  });
  return stream;
}

function startProtocol(
  services: Services,
  stream: ConnectStream,
  log: ConnectLog,
  sendFile: (data: Uint8Array) => void,
): Session {
  const session = new Session(services, {
    send: (text) => {
      stream.send(new TextEncoder().encode(text));
    },
    sendFile,
    close: (code, reason) => {
      stream.close(code, reason);
    },
    buffered: () => 0,
  });
  stream.onmessage = (data) => {
    const json = parseJson(new TextDecoder().decode(data));
    if (!json.ok) return;
    if (isDeviceFrame(json.value)) {
      session.deviceFrame(json.value);
      return;
    }
    const request = parseRequestFrame(json.value);
    if (!request.ok) return;
    session.receive(request.value);
  };
  stream.onclose = (code, reason) => {
    const device = session.closed();
    if (device !== null) log("info", "connect-device-dropped", { device, code, reason });
  };
  return session;
}

export const SESSION_RESUME_WINDOW_MS = 30_000;
const NOISE_FIRST_MESSAGE_BYTES = 32;

export interface AcceptConnectOptions {
  readonly resumeWindowMs?: number;
}

interface BufferedInput {
  first(): Promise<Uint8Array | null>;
  replay(): ConnectStream;
  close(code: number, reason: string): void;
}

function bufferedStream(stream: ConnectStream): BufferedInput {
  let listener: ((data: Uint8Array) => void) | null = null;
  let closeListener: ((code: number, reason: string) => void) | null = null;
  const queue: Uint8Array[] = [];
  let closed: { readonly code: number; readonly reason: string } | null = null;
  let waiter: ((data: Uint8Array | null) => void) | null = null;
  stream.onmessage = (data) => {
    if (listener !== null) {
      listener(data);
      return;
    }
    queue.push(data);
    if (waiter !== null) {
      const next = waiter;
      waiter = null;
      next(data);
    }
  };
  stream.onclose = (code, reason) => {
    closed = { code, reason };
    if (listener === null && waiter !== null) {
      const next = waiter;
      waiter = null;
      next(null);
    }
    closeListener?.(code, reason);
  };
  return {
    first() {
      const queued = queue[0];
      if (queued !== undefined) return Promise.resolve(queued);
      if (closed !== null) return Promise.resolve(null);
      return new Promise((resolve) => {
        waiter = resolve;
      });
    },
    replay() {
      return {
        get onmessage() {
          return listener;
        },
        set onmessage(next) {
          listener = next;
          if (next === null) return;
          for (const data of queue.splice(0)) next(data);
        },
        get onclose() {
          return closeListener;
        },
        set onclose(next) {
          closeListener = next;
          if (next !== null && closed !== null) next(closed.code, closed.reason);
        },
        send(data) {
          stream.send(data);
        },
        close(code, reason) {
          stream.close(code, reason);
        },
      };
    },
    close(code, reason) {
      stream.close(code, reason);
    },
  };
}

export async function acceptConnect(
  services: Services,
  stream: ConnectStream,
  identity: ServerIdentity,
  log: ConnectLog,
  sessions: ConnectSessionRegistry,
  options: AcceptConnectOptions = {},
): Promise<void> {
  const resumeWindowMs = options.resumeWindowMs ?? SESSION_RESUME_WINDOW_MS;
  const input = bufferedStream(stream);
  const first = await input.first();
  if (first === null) return;
  if (first.length >= SESSION_ID_BYTES && first.length !== NOISE_FIRST_MESSAGE_BYTES) {
    if (sessions.get(base64url(first.subarray(0, SESSION_ID_BYTES))) !== undefined) {
      const attached = await sessions.accept(input.replay(), { rank: PATH_RANK.relay, kind: "relay" });
      if (attached === null) input.close(4403, "attach refused");
      return;
    }
    input.close(4404, "no session");
    return;
  }
  const session = await ConnectSession.accept(input.replay(), {
    identity: {
      ed25519PublicKey: fromBase64url(identity.publicKey),
      ed25519PrivateKey: identity.privateKey,
      noise: identity.noise,
    },
    serverId: identity.serverId,
    pathRank: PATH_RANK.relay,
    pathKind: "relay",
    verifyPeer: (peer) => {
      const device = findDeviceByPublicKey(services.db, base64url(peer.ed25519PublicKey));
      return device === null || !device.revoked;
    },
  });
  sessions.add(session);
  const mux = new ConnectMux(session);
  const webrtc = attachWebRtc({
    session,
    role: "answerer",
    createPeer: () => createWebRtcPeer(`classify-server-${session.id ?? "session"}`),
    onStream: async (direct) => {
      const accepted = await sessions.accept(direct, {
        rank: PATH_RANK.direct,
        kind: "direct",
      });
      if (accepted === null) direct.close(4403, "attach refused");
    },
  });
  let pathLostTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelPathLost = () => {
    if (pathLostTimer === null) return;
    clearTimeout(pathLostTimer);
    pathLostTimer = null;
  };
  session.addCloseListener(() => {
    cancelPathLost();
    webrtc.close();
  });
  const peerKey = base64url(session.peer.ed25519PublicKey);
  const known = findDeviceByPublicKey(services.db, peerKey);
  log("info", "connect-peer", { known: known === null ? 0 : 1, revoked: known?.revoked === true ? 1 : 0 });
  const control = controlStream(session, mux);
  session.addPathListener((path) => {
    if (path !== null) cancelPathLost();
  });
  session.onpathlost = (code, reason) => {
    if (pathLostTimer !== null) return;
    pathLostTimer = setTimeout(() => {
      pathLostTimer = null;
      if (session.closed || session.hasPath) return;
      control.close(code, reason);
    }, resumeWindowMs);
    pathLostTimer.unref();
  };
  let protocol: Session | null = null;
  session.subscribe(3, (data) => {
    protocol?.deviceFile(data);
  });
  const sendFile = (data: Uint8Array): void => {
    mux.send(3, data);
  };
  if (known !== null && !known.revoked) {
    protocol = startProtocol(services, control, log, sendFile);
    return;
  }
  let paired = false;
  control.onmessage = (data) => {
    if (paired) return;
    const json = parseJson(new TextDecoder().decode(data));
    const frame = json.ok ? parsePairFrame(json.value) : null;
    if (frame === null) {
      control.close(4403, "pair first");
      return;
    }
    try {
      const device = pairFromConnect(services, session.peer.ed25519PublicKey, frame);
      paired = true;
      control.send(new TextEncoder().encode(JSON.stringify({ pair: { device } })));
      protocol = startProtocol(services, control, log, sendFile);
    } catch (error) {
      const message = error instanceof Error ? error.message : "pairing failed";
      control.send(new TextEncoder().encode(JSON.stringify({ pair: { error: message } })));
      control.close(4403, "pairing refused");
    }
  };
}

function parsePairFrame(value: unknown): PairRequest | null {
  const parsed = parse(pairFrame, value);
  return parsed.ok ? parsed.value.pair : null;
}