import { createPublicKey, type KeyObject } from "node:crypto";
import type { Reach } from "@chaeyn/maru-protocol";
import {
  ConnectSession,
  fromBase64url,
  type ConnectStream,
  type NoiseKeypair,
} from "@chaeyn/maru-protocol/connect";
import { WebSocket, type RawData } from "ws";

function rawEd25519PublicKey(privateKey: KeyObject): Uint8Array {
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("the device key has no public part");
  return fromBase64url(jwk.x);
}

function relaySocketUrl(relay: string, server: string): string {
  const base = relay.replace(/\/+$/, "").replace(/^http:/, "ws:").replace(/^https:/, "wss:");
  return `${base}/s/${server}`;
}

function bytesOf(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return new Uint8Array(data);
}

function webSocketStream(ws: WebSocket): ConnectStream {
  const stream: ConnectStream = {
    onmessage: null,
    onclose: null,
    send(data) {
      ws.send(Buffer.from(data));
    },
    close(code, reason) {
      ws.close(code, reason);
    },
  };
  ws.on("message", (data, isBinary) => {
    if (!isBinary) return;
    stream.onmessage?.(bytesOf(data));
  });
  ws.on("close", (code, reason) => {
    stream.onclose?.(code, reason.toString("utf8"));
  });
  ws.on("error", () => undefined);
  return stream;
}

async function openRelayStream(
  relay: string,
  server: string,
): Promise<{ readonly stream: ConnectStream; readonly close: () => void }> {
  const ws = new WebSocket(relaySocketUrl(relay, server));
  const stream = webSocketStream(ws);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error("the relay did not answer")); }, 15_000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return { stream, close: () => { ws.close(); } };
}

export async function dialKeyReach(
  reach: Extract<Reach, { kind: "key" }>,
  privateKey: KeyObject,
  noise: NoiseKeypair,
): Promise<ConnectSession> {
  const relay = reach.relays[0];
  if (relay === undefined) throw new Error("the key reach has no relay");
  const { stream } = await openRelayStream(relay, reach.server);
  return ConnectSession.connect(stream, {
    identity: {
      ed25519PublicKey: rawEd25519PublicKey(privateKey),
      ed25519PrivateKey: privateKey,
      noise,
    },
    serverId: reach.server,
    expectedPeerKey: fromBase64url(reach.publicKey),
  });
}