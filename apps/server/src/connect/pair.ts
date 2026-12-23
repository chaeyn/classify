import type { PairRequest } from "@chaeyn/classify-protocol";
import { pairDevice, parsePublicKey } from "../devices/devices.js";
import { MethodError } from "../protocol/errors.js";
import type { Services } from "../protocol/dispatch.js";

export function pairFromConnect(services: Services, peerPublicKey: Uint8Array, request: PairRequest): string {
  const peer = Buffer.from(peerPublicKey).toString("base64url");
  if (request.publicKey !== peer) {
    throw new MethodError("forbidden", "the pairing key does not match the secure session");
  }
  parsePublicKey(request.publicKey);
  const found = services.pairing.find(request.code);
  if (found === null) throw new MethodError("unauthorized", "the pairing code is unknown, used, or expired");
  if (request.kind !== undefined && request.kind !== found.kind) {
    throw new MethodError("conflict", `this code was issued for a ${found.kind} device`);
  }
  const pending = services.pairing.redeem(request.code);
  if (pending === null) throw new MethodError("unauthorized", "the pairing code is unknown, used, or expired");
  const device = pairDevice(services.db, pending, request.publicKey, services.now().toISOString());
  services.hub.flush();
  return device;
}