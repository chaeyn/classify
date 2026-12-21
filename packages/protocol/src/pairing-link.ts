import { base64url, relayUrl, serverId } from "./model.js";
import { parse } from "./schema.js";

export interface PairingLink {
  readonly server: string;
  readonly publicKey: string;
  readonly relay: string;
  readonly code: string;
}

const PAIRING_LINK_PROTOCOLS = new Set(["maru:", "classify:"]);

export function formatPairingLink(link: PairingLink): string {
  const url = new URL("maru://pair");
  url.searchParams.set("s", link.server);
  url.searchParams.set("k", link.publicKey);
  url.searchParams.set("r", link.relay);
  url.searchParams.set("c", link.code);
  return url.toString();
}

export function parsePairingLink(text: string): PairingLink | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (!PAIRING_LINK_PROTOCOLS.has(url.protocol) || url.hostname !== "pair") return null;
  const server = url.searchParams.get("s") ?? "";
  const publicKey = url.searchParams.get("k") ?? "";
  const relay = url.searchParams.get("r") ?? "";
  const code = url.searchParams.get("c") ?? "";
  if (!parse(serverId, server).ok) return null;
  if (!parse(base64url, publicKey).ok) return null;
  if (!parse(relayUrl, relay).ok) return null;
  if (code.length < 6 || code.length > 64) return null;
  return { server, publicKey, relay, code };
}
