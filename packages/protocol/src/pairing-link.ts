import { base64url, reach, relayUrl, serverId } from "./model.js";
import { parse } from "./schema.js";

export interface KeyPairingLink {
  readonly kind: "key";
  readonly server: string;
  readonly publicKey: string;
  readonly relay: string;
  readonly code: string;
  readonly name?: string;
}

export interface AddressPairingLink {
  readonly kind: "address";
  readonly address: string;
  readonly code: string;
  readonly name?: string;
}

export type PairingLink = KeyPairingLink | AddressPairingLink;

const PAIRING_LINK_PROTOCOLS = new Set(["maru:", "classify:"]);
const MAX_LINK_LENGTH = 2048;
const MIN_CODE_LENGTH = 6;
const MAX_CODE_LENGTH = 64;
const MIN_NAME_LENGTH = 1;
const MAX_NAME_LENGTH = 64;

type FormatOptions = { readonly scheme?: "maru" | "classify" };

function appendName(url: URL, name: string | undefined): void {
  const value = name?.trim();
  if (value !== undefined && value !== "") url.searchParams.set("n", value);
}

function parseAddress(raw: string): string | null {
  const address = raw.trim();
  if (address === "") return null;
  if (address.includes("#")) return null;
  if (/^wss?:\/\/[^/?#]*@/.test(address)) return null;
  if (!parse(reach, { kind: "address", url: address }).ok) return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return null;
  if (url.hostname === "") return null;
  if (url.username !== "" || url.password !== "") return null;
  return address;
}

export function formatPairingLink(
  link: KeyPairingLink | Omit<KeyPairingLink, "kind">,
  options: FormatOptions = {},
): string {
  const url = new URL(`${options.scheme ?? "maru"}://pair`);
  url.searchParams.set("s", link.server);
  url.searchParams.set("k", link.publicKey);
  url.searchParams.set("r", link.relay);
  url.searchParams.set("c", link.code);
  appendName(url, link.name);
  return url.toString();
}

export function formatAddressPairingLink(
  link: AddressPairingLink | Omit<AddressPairingLink, "kind">,
  options: FormatOptions = {},
): string {
  const url = new URL(`${options.scheme ?? "classify"}://pair`);
  url.searchParams.set("u", link.address);
  url.searchParams.set("c", link.code);
  appendName(url, link.name);
  return url.toString();
}

export function parsePairingLink(text: string): PairingLink | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_LINK_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (!PAIRING_LINK_PROTOCOLS.has(url.protocol) || url.hostname !== "pair") return null;
  const params = url.searchParams;
  const hasAddress = params.has("u");
  const hasKey = params.has("s") || params.has("k") || params.has("r");
  if (hasAddress === hasKey) return null;
  const code = (params.get("c") ?? "").trim();
  if (code.length < MIN_CODE_LENGTH || code.length > MAX_CODE_LENGTH) return null;
  let name: string | undefined;
  if (params.has("n")) {
    const value = (params.get("n") ?? "").trim();
    if (value.length < MIN_NAME_LENGTH || value.length > MAX_NAME_LENGTH) return null;
    name = value;
  }
  if (hasAddress) {
    const address = parseAddress(params.get("u") ?? "");
    if (address === null) return null;
    return name === undefined
      ? { kind: "address", address, code }
      : { kind: "address", address, code, name };
  }
  const server = params.get("s") ?? "";
  const publicKey = params.get("k") ?? "";
  const relay = params.get("r") ?? "";
  if (!parse(serverId, server).ok) return null;
  if (!parse(base64url, publicKey).ok) return null;
  if (!parse(relayUrl, relay).ok) return null;
  return name === undefined
    ? { kind: "key", server, publicKey, relay, code }
    : { kind: "key", server, publicKey, relay, code, name };
}
