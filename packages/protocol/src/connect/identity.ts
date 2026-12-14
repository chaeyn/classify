import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { base64url, equalBytes, fromBase64url, fromUtf8, utf8 } from "./bytes.js";
import type { NoiseKeypair } from "./noise.js";

const CONNECT_PROLOGUE_PREFIX = "maru-connect-v1";
const CONNECT_BINDING_PREFIX = "maru-connect-v1:";

export interface ConnectIdentity {
  readonly ed25519PublicKey: Uint8Array;
  readonly ed25519PrivateKey: KeyObject;
  readonly noise: NoiseKeypair;
}

export interface PeerIdentity {
  readonly ed25519PublicKey: Uint8Array;
  readonly noiseStaticPublicKey: Uint8Array;
}

export function connectPrologue(serverId: string): Uint8Array {
  return utf8(`${CONNECT_PROLOGUE_PREFIX}${serverId}`);
}

function connectBindingText(noiseStaticPublicKey: Uint8Array): string {
  return `${CONNECT_BINDING_PREFIX}${base64url(noiseStaticPublicKey)}`;
}

function signConnectBinding(identity: ConnectIdentity): string {
  const message = utf8(connectBindingText(identity.noise.publicKey));
  return base64url(sign(null, message, identity.ed25519PrivateKey));
}

export function connectHandshakePayload(identity: ConnectIdentity): Uint8Array {
  return utf8(JSON.stringify({ key: base64url(identity.ed25519PublicKey), sig: signConnectBinding(identity) }));
}

export function verifyConnectHandshakePayload(payload: Uint8Array, noiseStaticPublicKey: Uint8Array): PeerIdentity {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(payload));
  } catch {
    throw new Error("connect: the handshake payload is not JSON");
  }
  if (typeof parsed !== "object" || parsed === null) throw new Error("connect: the handshake payload is not an object");
  const key = "key" in parsed ? parsed.key : undefined;
  const sig = "sig" in parsed ? parsed.sig : undefined;
  if (typeof key !== "string" || typeof sig !== "string") throw new Error("connect: the handshake payload is missing its key");
  const ed25519PublicKey = fromBase64url(key);
  if (ed25519PublicKey.length !== 32) throw new Error("connect: the Ed25519 key is not 32 bytes");
  const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key }, format: "jwk" });
  const message = utf8(connectBindingText(noiseStaticPublicKey));
  if (!verify(null, message, publicKey, fromBase64url(sig))) {
    throw new Error("connect: the identity binding signature does not match the Noise key");
  }
  return { ed25519PublicKey, noiseStaticPublicKey };
}

export function samePublicKey(left: Uint8Array, right: Uint8Array): boolean {
  return equalBytes(left, right);
}