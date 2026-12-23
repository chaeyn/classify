import { isIP } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import type { Connector, ConnectorTarget } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { textOrNull } from "../db/rows.js";
import type { FetchLike } from "../providers/types.js";

export interface DeclaredIcon {
  readonly src: string;
  readonly theme?: "light" | "dark" | undefined;
}

export const ICON_MAX_BYTES = 64 * 1024;
const ICON_LOOKUP_MS = 3_000;
const ICON_RETRY_MS = 24 * 60 * 60 * 1000;

const SVG_SCAN_BYTES = 1024;

interface IconState {
  readonly plugin: string | null;
  readonly icon: string | null;
  readonly checkedAt: string | null;
}

export function iconCandidates(target: ConnectorTarget, declared: readonly DeclaredIcon[]): string[] {
  const url = targetUrl(target);
  const ordered = [...declared].sort((left, right) => darkRank(left) - darkRank(right));
  const found = ordered.flatMap((icon) => (acceptedSource(icon.src, url) ? [icon.src] : []));
  if (url !== null) found.push(...siteFavicons(url));
  return [...new Set(found)];
}

export function sniff(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a") return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
  if (looksLikeSvg(bytes)) return "image/svg+xml";
  return null;
}

function iconDue(state: IconState | null, now: string): boolean {
  if (state === null || state.plugin !== null || state.icon !== null) return false;
  if (state.checkedAt === null) return true;
  return Date.parse(now) - Date.parse(state.checkedAt) >= ICON_RETRY_MS;
}

export async function refreshConnectorIcon(
  db: DatabaseSync,
  connector: Pick<Connector, "id" | "target">,
  declared: readonly DeclaredIcon[],
  fetchImpl: FetchLike | undefined,
  now: string,
): Promise<void> {
  if (!iconDue(readIconState(db, connector.id), now)) return;
  const origin = targetUrl(connector.target)?.origin ?? null;
  const icon = await findIcon(iconCandidates(connector.target, declared), origin, fetchImpl);
  withTransaction(db, () => {
    if (!iconDue(readIconState(db, connector.id), now)) return;
    db.prepare("UPDATE connectors SET icon = ?, icon_checked_at = ? WHERE id = ?").run(icon, now, connector.id);
    if (icon !== null) appendEvent(db, { type: "connector", ref: connector.id, createdAt: now });
  });
}

function readIconState(db: DatabaseSync, id: string): IconState | null {
  const row = db.prepare("SELECT plugin_id, icon, icon_checked_at FROM connectors WHERE id = ?").get(id);
  if (row === undefined) return null;
  return {
    plugin: textOrNull(row, "plugin_id"),
    icon: textOrNull(row, "icon"),
    checkedAt: textOrNull(row, "icon_checked_at"),
  };
}

async function findIcon(
  candidates: readonly string[],
  origin: string | null,
  fetchImpl: FetchLike | undefined,
): Promise<string | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ICON_LOOKUP_MS);
  });
  try {
    return await Promise.race([firstImage(candidates, origin, fetchImpl, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function firstImage(
  candidates: readonly string[],
  origin: string | null,
  fetchImpl: FetchLike | undefined,
  signal: AbortSignal,
): Promise<string | null> {
  for (const candidate of candidates) {
    if (signal.aborted) return null;
    const bytes = await candidateBytes(candidate, origin, fetchImpl, signal);
    if (bytes === null) continue;
    const type = sniff(bytes);
    if (type !== null) return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
  }
  return null;
}

async function candidateBytes(
  candidate: string,
  origin: string | null,
  fetchImpl: FetchLike | undefined,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  if (candidate.startsWith("data:")) return dataBytes(candidate);
  if (fetchImpl === undefined || origin === null) return null;
  return fetchBytes(candidate, origin, fetchImpl, signal).catch(() => null);
}

async function fetchBytes(url: string, origin: string, fetchImpl: FetchLike, signal: AbortSignal): Promise<Uint8Array | null> {
  const response = await fetchImpl(url, { headers: { Accept: "image/*" }, credentials: "omit", signal });
  const final = new URL(response.url === "" ? url : response.url);
  const length = Number(response.headers.get("content-length") ?? "0");
  if (!response.ok || (final.protocol !== "https:" && final.origin !== origin) || length > ICON_MAX_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  return readCapped(response);
}

async function readCapped(response: Response): Promise<Uint8Array | null> {
  if (response.body === null) return new Uint8Array();
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    total += value.byteLength;
    if (total > ICON_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}

function dataBytes(uri: string): Uint8Array | null {
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const header = uri.slice("data:".length, comma);
  const body = uri.slice(comma + 1);
  let bytes: Buffer;
  try {
    bytes = header.endsWith(";base64") ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body), "utf8");
  } catch {
    return null;
  }
  return bytes.byteLength > ICON_MAX_BYTES ? null : bytes;
}

function targetUrl(target: ConnectorTarget): URL | null {
  if (target.transport !== "http") return null;
  try {
    return new URL(target.url);
  } catch {
    return null;
  }
}

function acceptedSource(src: string, url: URL | null): boolean {
  if (src.startsWith("data:")) return true;
  if (url === null) return false;
  try {
    return new URL(src).origin === url.origin;
  } catch {
    return false;
  }
}

function siteFavicons(url: URL): string[] {
  const own = `${url.origin}/favicon.ico`;
  const labels = url.hostname.split(".");
  if (labels.length < 3 || isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) return [own];
  return [own, `https://${labels.slice(1).join(".")}/favicon.ico`];
}

function darkRank(icon: DeclaredIcon): number {
  return icon.theme === "dark" ? 1 : 0;
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((value, index) => bytes[index] === value);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return Buffer.from(bytes.subarray(start, end)).toString("latin1");
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, SVG_SCAN_BYTES)).toString("utf8").toLowerCase();
  const svg = head.indexOf("<svg");
  if (svg < 0) return false;
  const before = head.slice(0, svg);
  return !["<html", "<head", "<body", "<!doctype html"].some((tag) => before.includes(tag));
}
