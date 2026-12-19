import {
  isDeviceFrame,
  parse,
  parseJson,
  parseRequestFrame,
  pairFrame,
  type PairRequest,
} from "@chaeyn/maru-protocol";
import {
  attachWebRtc,
  base64url,
  ConnectMux,
  ConnectSession,
  fromBase64url,
  PATH_RANK,
  type ConnectStream,
} from "@chaeyn/maru-protocol/connect";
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

export async function acceptConnect(
  services: Services,
  stream: ConnectStream,
  identity: ServerIdentity,
  log: ConnectLog,
  sessions: ConnectSessionRegistry,
): Promise<void> {
  const session = await ConnectSession.accept(stream, {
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
    createPeer: () => createWebRtcPeer(`maru-server-${session.id ?? "session"}`),
    onStream: async (direct) => {
      const accepted = await sessions.accept(direct, {
        rank: PATH_RANK.direct,
        kind: "direct",
      });
      if (accepted === null) direct.close(4403, "attach refused");
    },
  });
  session.addCloseListener(() => {
    webrtc.close();
  });
  const peerKey = base64url(session.peer.ed25519PublicKey);
  const known = findDeviceByPublicKey(services.db, peerKey);
  log("info", "connect-peer", { known: known === null ? 0 : 1, revoked: known?.revoked === true ? 1 : 0 });
  const control = controlStream(session, mux);
  session.onpathlost = (code, reason) => {
    control.close(code, reason);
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