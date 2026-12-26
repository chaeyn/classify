import { readFileSync } from "node:fs";
import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "../daemon/errors.js";
import { FILE_MODE } from "../daemon/paths.js";

export interface CloudflareAccess {
  readonly clientId: string;
  readonly clientSecret: string;
}

export const CLOUDFLARE_ACCESS_FILENAME = "cloudflare-access.json";

export const CLOUDFLARE_ACCESS_ENV_NAMES = [
  "CLASSIFY_CF_ACCESS_CLIENT_ID",
  "CLASSIFY_CF_ACCESS_CLIENT_SECRET",
  "MARU_CF_ACCESS_CLIENT_ID",
  "MARU_CF_ACCESS_CLIENT_SECRET",
] as const;

const LOOPBACK_HOSTS = new Set(["localhost", "[::1]", "::1"]);
const UNSAFE_HEADER_VALUE = /[\r\n\0]/;
const CF_ACCESS_SECRET_TEXT =
  /((?:(?:classify|maru)_cf_access_client_(?:id|secret)|cf-access-client-(?:id|secret))(?:"?\s*[:=]\s*"?))[^\s",}]+/gi;

function cloudflareAccessFile(root: string): string {
  return join(root, CLOUDFLARE_ACCESS_FILENAME);
}

function trimmed(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  return text.length > 0 ? text : undefined;
}

function validPair(
  rawId: unknown,
  rawSecret: unknown,
): { readonly kind: "valid"; readonly access: CloudflareAccess } | { readonly kind: "empty" } | { readonly kind: "invalid" } {
  const id = typeof rawId === "string" ? trimmed(rawId) : undefined;
  const secret = typeof rawSecret === "string" ? trimmed(rawSecret) : undefined;
  if (id === undefined && secret === undefined) {
    if ((rawId !== undefined && rawId !== null && rawId !== "") || (rawSecret !== undefined && rawSecret !== null && rawSecret !== "")) {
      return { kind: "invalid" };
    }
    return { kind: "empty" };
  }
  if (id === undefined || secret === undefined) return { kind: "invalid" };
  if (UNSAFE_HEADER_VALUE.test(id) || UNSAFE_HEADER_VALUE.test(secret)) return { kind: "invalid" };
  return { kind: "valid", access: { clientId: id, clientSecret: secret } };
}

export function cloudflareAccessFromEnv(
  env: NodeJS.ProcessEnv,
  warn?: (message: string) => void,
): { readonly source: "env" | "none"; readonly access: CloudflareAccess | undefined } {
  const rawId = trimmed(env["CLASSIFY_CF_ACCESS_CLIENT_ID"]) ?? trimmed(env["MARU_CF_ACCESS_CLIENT_ID"]);
  const rawSecret = trimmed(env["CLASSIFY_CF_ACCESS_CLIENT_SECRET"]) ?? trimmed(env["MARU_CF_ACCESS_CLIENT_SECRET"]);
  const checked = validPair(rawId, rawSecret);
  if (checked.kind === "empty") return { source: "none", access: undefined };
  if (checked.kind === "invalid") {
    warn?.(
      "ignoring incomplete or invalid Cloudflare Access credentials from environment; set both CLASSIFY_CF_ACCESS_CLIENT_ID and CLASSIFY_CF_ACCESS_CLIENT_SECRET",
    );
    return { source: "env", access: undefined };
  }
  return { source: "env", access: checked.access };
}

export function readCloudflareAccessSync(
  root: string,
  warn?: (message: string) => void,
): CloudflareAccess | undefined {
  let text: string;
  try {
    text = readFileSync(cloudflareAccessFile(root), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    warn?.("could not read cloudflare-access.json, so Cloudflare Access headers are omitted");
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    warn?.("cloudflare-access.json is not valid JSON, so Cloudflare Access headers are omitted");
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    warn?.("cloudflare-access.json is invalid, so Cloudflare Access headers are omitted");
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  const checked = validPair(record["clientId"], record["clientSecret"]);
  if (checked.kind === "valid") return checked.access;
  if (checked.kind === "invalid") {
    warn?.("ignoring incomplete or invalid cloudflare-access.json; both clientId and clientSecret are required");
  }
  return undefined;
}

export function resolveCloudflareAccessSync(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  warn?: (message: string) => void,
): CloudflareAccess | undefined {
  const fromEnv = cloudflareAccessFromEnv(env, warn);
  if (fromEnv.source === "env") return fromEnv.access;
  return readCloudflareAccessSync(root, warn);
}

export async function writeCloudflareAccess(root: string, access: CloudflareAccess): Promise<void> {
  const checked = validPair(access.clientId, access.clientSecret);
  if (checked.kind !== "valid") return;
  const target = cloudflareAccessFile(root);
  const temporary = `${target}.${String(process.pid)}.tmp`;
  await rm(temporary, { force: true });
  await writeFile(
    temporary,
    `${JSON.stringify({ clientId: checked.access.clientId, clientSecret: checked.access.clientSecret }, null, 2)}\n`,
    { mode: FILE_MODE },
  );
  await chmod(temporary, FILE_MODE);
  await rename(temporary, target);
}

export function cloudflareAccessHeaders(
  url: string,
  access: CloudflareAccess | undefined,
): Readonly<Record<string, string>> | undefined {
  if (access === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "wss:") return undefined;
  const host = parsed.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host) || /^127(\.\d{1,3}){3}$/.test(host)) return undefined;
  return {
    "CF-Access-Client-Id": access.clientId,
    "CF-Access-Client-Secret": access.clientSecret,
  };
}

export function cloudflareAccessHeaderProvider(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  warn?: (message: string) => void,
): (url: string) => Readonly<Record<string, string>> | undefined {
  let lastWarning: string | null = null;
  const report =
    warn === undefined
      ? undefined
      : (message: string): void => {
          if (message === lastWarning) return;
          lastWarning = message;
          warn(message);
        };
  return (url) => {
    const access = resolveCloudflareAccessSync(root, env, report);
    if (access !== undefined) lastWarning = null;
    return cloudflareAccessHeaders(url, access);
  };
}

export function redactCloudflareAccessText(text: string): string {
  return text.replace(CF_ACCESS_SECRET_TEXT, "$1[redacted]");
}

export function hasCloudflareAccessSecret(text: string): boolean {
  CF_ACCESS_SECRET_TEXT.lastIndex = 0;
  return CF_ACCESS_SECRET_TEXT.test(text);
}
