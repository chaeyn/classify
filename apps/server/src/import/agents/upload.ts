import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, open, readdir, rm, type FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  MEDIA_DEVICE_HEADER,
  MEDIA_EXPIRES_HEADER,
  MEDIA_SIGNATURE_HEADER,
  type ErrorCode,
  type ImportSourceName,
} from "@chaeyn/classify-protocol";
import { DIRECTORY_MODE, FILE_MODE } from "../../daemon/paths.js";
import { ASK_TIMEOUT_MS } from "../../join/ask.js";
import { authorizeMedia } from "../../media/auth.js";
import { isInsideDirectory } from "../model.js";
import { MethodError } from "../../protocol/errors.js";
import { agentSource, type AllowRule } from "./registry.js";
import { unpackTarFile, unsafeTarMember } from "./remote.js";
import { dataPath, listAllowlisted, makePrivateDir, removeIfEmpty } from "./stage.js";

export const IMPORT_UPLOAD_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;

export const IMPORT_UPLOAD_TTL_MS = 10 * 60 * 1000;

const UPLOAD_DEVICE_PREFIX = "upload:";

export const UPLOAD_BUNDLE_NAME = "bundle.zip";

export const UPLOAD_EXPORT_DIR = "export";

const UPLOAD_EXPORT_FILE = /^export\/grok-bot-export-[^/]+\.json$/;

export function keptUploadPath(relativePath: string): boolean {
  return relativePath === UPLOAD_BUNDLE_NAME || UPLOAD_EXPORT_FILE.test(relativePath);
}

const TICKET = /^[A-Za-z0-9_-]{43}$/;
const SWEEP_MS = 60_000;
const LIST_LIMIT_BYTES = 32 * 1024 * 1024;

const UNKNOWN = "unknown upload ticket";
const EXPIRED = "the upload ticket has expired";
const REUSED = "the upload ticket was already used";
const WAITING = "the upload has not arrived";
const OTHER_SOURCE = "the upload is for another source";

type State = "open" | "receiving" | "staged" | "reading" | "spent" | "expired";

interface Entry {
  readonly source: ImportSourceName;
  readonly expiresAt: number;
  state: State;
}

type BeginPut =
  | { readonly ok: true; readonly source: ImportSourceName; readonly dir: string; readonly temp: string }
  | { readonly ok: false; readonly message: string };

interface StagedUpload {
  readonly dir: string;
  readonly relativeDir: string;
}

export interface UploadImport {
  readonly kind: "upload";
  readonly relativeDir: string;
  begin(): void;
  finish(): Promise<void>;
}

export interface UploadStore {
  start(source: ImportSourceName): Promise<{ ticket: string; path: string; expiresAt: string }>;
  beginPut(ticket: string): Promise<BeginPut>;
  commit(ticket: string): "ok" | "expired" | "reused";
  abort(ticket: string): Promise<void>;
  staged(ticket: string, source: ImportSourceName): Promise<StagedUpload>;
  beginRead(ticket: string): void;
  finish(ticket: string): Promise<void>;
  sweep(): Promise<void>;
  close(): void;
}

export function uploadTicketOf(device: string | undefined): string | null {
  if (device === undefined || !device.startsWith(UPLOAD_DEVICE_PREFIX)) return null;
  return device.slice(UPLOAD_DEVICE_PREFIX.length);
}

export function uploadDevice(ticket: string): string {
  return `${UPLOAD_DEVICE_PREFIX}${ticket}`;
}

export function createUploadStore(dataDir: string, now: () => Date): UploadStore {
  const entries = new Map<string, Entry>();
  let closed = false;
  const sweep = async (): Promise<void> => {
    if (closed) return;
    await removePaths(expire(entries, now().getTime(), dataDir));
  };
  const timer = setInterval(() => {
    void sweep().catch(() => undefined);
  }, SWEEP_MS);
  timer.unref();
  return {
    async start(source) {
      const doomed = expire(entries, now().getTime(), dataDir);
      const ticket = randomBytes(32).toString("base64url");
      const expiresAt = now().getTime() + IMPORT_UPLOAD_TTL_MS;
      entries.set(ticket, { source, expiresAt, state: "open" });
      await removePaths(doomed);
      return { ticket, path: `/import/${ticket}`, expiresAt: new Date(expiresAt).toISOString() };
    },
    async beginPut(ticket) {
      const doomed = expire(entries, now().getTime(), dataDir);
      const result = reserve(entries, ticket, dataDir);
      await removePaths(doomed);
      return result;
    },
    commit(ticket) {
      const entry = entries.get(ticket);
      if (entry === undefined || entry.state !== "receiving") return "reused";
      if (now().getTime() >= entry.expiresAt) {
        entry.state = "expired";
        return "expired";
      }
      entry.state = "staged";
      return "ok";
    },
    abort(ticket) {
      const entry = entries.get(ticket);
      if (entry !== undefined && entry.state === "receiving") entry.state = "open";
      return removeTicketFiles(dataDir, ticket);
    },
    async staged(ticket, source) {
      const doomed = expire(entries, now().getTime(), dataDir);
      const entry = entries.get(ticket);
      const refusal = refusalOf(entry, source);
      await removePaths(doomed);
      if (refusal !== null) throw new MethodError("invalid_params", refusal);
      return { dir: ticketPaths(dataDir, ticket).dir, relativeDir: relativeDirOf(ticket) };
    },
    beginRead(ticket) {
      const entry = entries.get(ticket);
      if (entry === undefined || entry.state !== "staged") throw new MethodError("invalid_params", REUSED);
      entry.state = "reading";
    },
    async finish(ticket) {
      const entry = entries.get(ticket);
      if (entry !== undefined) entry.state = "spent";
      await removeTicketFiles(dataDir, ticket);
    },
    sweep,
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}

export async function removeUploadRoot(dataDir: string): Promise<void> {
  await rm(join(dataDir, "import", "upload"), { recursive: true, force: true });
  await removeIfEmpty(join(dataDir, "import"));
}

export function isImportUploadPath(pathname: string | null): boolean {
  if (pathname === null || !pathname.startsWith("/import/")) return false;
  const rest = pathname.slice("/import/".length);
  return rest.length > 0 && !rest.includes("/");
}

export interface ImportRouteContext {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly uploads: UploadStore;
  readonly now: () => Date;
  readonly env: NodeJS.ProcessEnv;
  readonly limit?: number;
}

class UploadLimitError extends Error {
  constructor() {
    super("upload is over the limit");
    this.name = "UploadLimitError";
  }
}

export async function putImport(req: IncomingMessage, res: ServerResponse, ctx: ImportRouteContext): Promise<void> {
  const pathname = pathnameOf(req.url);
  if (pathname === null) {
    sendError(res, 404, "not_found", UNKNOWN);
    return;
  }
  const auth = authorizeMedia(ctx.db, {
    method: "PUT",
    pathname,
    device: header(req, MEDIA_DEVICE_HEADER),
    expires: header(req, MEDIA_EXPIRES_HEADER),
    signature: header(req, MEDIA_SIGNATURE_HEADER),
    now: ctx.now(),
  });
  if (!auth.ok) {
    sendError(res, 401, auth.code, auth.message);
    return;
  }
  const ticket = ticketOf(pathname);
  if (ticket === null) {
    sendError(res, 401, "unauthorized", UNKNOWN);
    return;
  }
  const limit = ctx.limit ?? IMPORT_UPLOAD_LIMIT_BYTES;
  const declared = declaredLength(req);
  if (declared !== null && declared > limit) {
    sendError(res, 413, "bad_frame", "upload is over the limit");
    req.destroy();
    return;
  }
  const slot = await ctx.uploads.beginPut(ticket);
  if (!slot.ok) {
    sendError(res, 401, "unauthorized", slot.message);
    return;
  }
  let committed = false;
  try {
    await makePrivateDir(ctx.dataDir, "import/upload");
    const bytes = await writeLimited(req, slot.temp, limit);
    await makePrivateDir(ctx.dataDir, relativeDirOf(ticket));
    await assertArchive(slot.temp, ctx.env);
    await unpackTarFile(slot.temp, slot.dir, ctx.env);
    const files = await keepAllowlist(slot.dir, agentSource(slot.source).allow);
    await rm(slot.temp, { force: true });
    const outcome = ctx.uploads.commit(ticket);
    if (outcome !== "ok") {
      await ctx.uploads.abort(ticket);
      sendError(res, 401, "unauthorized", outcome === "expired" ? EXPIRED : REUSED);
      return;
    }
    committed = true;
    sendJson(res, 201, { files, bytes });
  } catch (error) {
    if (!committed) await ctx.uploads.abort(ticket);
    if (error instanceof UploadLimitError) {
      sendError(res, 413, "bad_frame", error.message);
      req.destroy();
      return;
    }
    if (error instanceof MethodError) {
      const status = error.code === "unavailable" ? 503 : 400;
      sendError(res, status, error.code, error.message);
      return;
    }
    throw error;
  }
}

function reserve(entries: Map<string, Entry>, ticket: string, dataDir: string): BeginPut {
  if (!TICKET.test(ticket)) return { ok: false, message: UNKNOWN };
  const entry = entries.get(ticket);
  if (entry === undefined) return { ok: false, message: UNKNOWN };
  if (entry.state === "expired") return { ok: false, message: EXPIRED };
  if (entry.state !== "open") return { ok: false, message: REUSED };
  entry.state = "receiving";
  const paths = ticketPaths(dataDir, ticket);
  return { ok: true, source: entry.source, dir: paths.dir, temp: paths.temp };
}

function refusalOf(entry: Entry | undefined, source: ImportSourceName): string | null {
  if (entry === undefined) return UNKNOWN;
  if (entry.state === "expired") return EXPIRED;
  if (entry.state === "open" || entry.state === "receiving") return WAITING;
  if (entry.state !== "staged") return REUSED;
  if (entry.source !== source) return OTHER_SOURCE;
  return null;
}

function expire(entries: Map<string, Entry>, at: number, dataDir: string): string[] {
  const doomed: string[] = [];
  for (const [ticket, entry] of entries) {
    if (at < entry.expiresAt) continue;
    if (entry.state !== "open" && entry.state !== "staged") continue;
    entry.state = "expired";
    if (!TICKET.test(ticket)) continue;
    const paths = ticketPaths(dataDir, ticket);
    doomed.push(paths.dir, paths.temp);
  }
  return doomed;
}

function relativeDirOf(ticket: string): string {
  return `import/upload/${ticket}`;
}

function ticketPaths(dataDir: string, ticket: string): { dir: string; temp: string } {
  return {
    dir: dataPath(dataDir, relativeDirOf(ticket)),
    temp: dataPath(dataDir, `import/upload/.partial-${ticket}.tar`),
  };
}

function ticketOf(pathname: string): string | null {
  const slash = pathname.lastIndexOf("/");
  const ticket = slash < 0 ? "" : pathname.slice(slash + 1);
  return TICKET.test(ticket) ? ticket : null;
}

async function removeTicketFiles(dataDir: string, ticket: string): Promise<void> {
  if (!TICKET.test(ticket)) return;
  const paths = ticketPaths(dataDir, ticket);
  await rm(paths.dir, { recursive: true, force: true });
  await rm(paths.temp, { force: true });
  await removeIfEmpty(parentOf(paths.dir));
}

async function removePaths(paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    await rm(path, { recursive: true, force: true });
    await removeIfEmpty(parentOf(path));
  }
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf(sep);
  return slash <= 0 ? path : path.slice(0, slash);
}

async function assertArchive(file: string, env: NodeJS.ProcessEnv): Promise<void> {
  const names = linesOf(await runTar(["-t", "-P", "-f", file], env));
  const verbose = linesOf(await runTar(["-tv", "-P", "-f", file], env));
  if (names.length !== verbose.length) {
    throw new MethodError("invalid_params", "the archive could not be read");
  }
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index] ?? "";
    const line = verbose[index] ?? "";
    if (unsafeTarMember(name)) {
      throw new MethodError("invalid_params", "the archive has a member outside the staging folder");
    }
    const kind = line[0] ?? "";
    if (kind !== "-" && kind !== "d") {
      throw new MethodError("invalid_params", "the archive has a member that is not a regular file");
    }
  }
}

async function keepAllowlist(root: string, rules: readonly AllowRule[]): Promise<number> {
  const allowed = new Set(await listAllowlisted(root, rules));
  const kept = await prune(root, root, allowed);
  await chmod(root, DIRECTORY_MODE);
  return kept;
}

async function prune(root: string, dir: string, allowed: ReadonlySet<string>): Promise<number> {
  let kept = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const absolute = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      await rm(absolute, { force: true });
      continue;
    }
    if (entry.isDirectory()) {
      kept += await prune(root, absolute, allowed);
      await chmod(absolute, DIRECTORY_MODE);
      await removeIfEmpty(absolute);
      continue;
    }
    const rel = relativePosix(root, absolute);
    if (!entry.isFile() || rel === null || (!allowed.has(rel) && !keptUploadPath(rel))) {
      await rm(absolute, { force: true });
      continue;
    }
    await chmod(absolute, FILE_MODE);
    kept += 1;
  }
  return kept;
}

function relativePosix(root: string, target: string): string | null {
  if (!isInsideDirectory(root, target)) return null;
  const rel = relative(root, target);
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

async function writeLimited(req: IncomingMessage, file: string, limit: number): Promise<number> {
  let handle: FileHandle | undefined;
  let size = 0;
  let over = false;
  try {
    handle = await open(file, "wx", FILE_MODE);
    await chmod(file, FILE_MODE);
    for await (const chunk of req) {
      const buffer = asBuffer(chunk);
      size += buffer.length;
      if (size > limit) {
        over = true;
        break;
      }
      await handle.write(buffer);
    }
  } catch (error) {
    if (handle !== undefined) await handle.close().catch(() => undefined);
    await rm(file, { force: true });
    throw error;
  }
  await handle.close();
  if (over) {
    await rm(file, { force: true });
    req.destroy();
    throw new UploadLimitError();
  }
  return size;
}

function asBuffer(chunk: unknown): Buffer {
  if (typeof chunk === "string") return Buffer.from(chunk);
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.subarray(0));
  throw new MethodError("invalid_params", "the upload body could not be read");
}

function declaredLength(req: IncomingMessage): number | null {
  const raw = req.headers["content-length"];
  if (typeof raw !== "string" || !/^[0-9]+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) return null;
  return value;
}

function runTar(args: readonly string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", [...args], { stdio: ["ignore", "pipe", "ignore"], env });
    const out: Buffer[] = [];
    let size = 0;
    let settled = false;
    let timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, ASK_TIMEOUT_MS);
    timer.unref();
    const touch = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        child.kill("SIGKILL");
      }, ASK_TIMEOUT_MS);
      timer.unref();
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(error);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      touch();
      size += chunk.length;
      if (size > LIST_LIMIT_BYTES) {
        fail(new MethodError("invalid_params", "the archive could not be read"));
        return;
      }
      out.push(chunk);
    });
    child.on("error", (error) => {
      fail(new MethodError("unavailable", "Could not start tar.", { cause: error }));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new MethodError("invalid_params", "the archive could not be read"));
        return;
      }
      resolve(Buffer.concat(out).toString("utf8"));
    });
  });
}

function linesOf(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\n$/, "").split("\n");
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function pathnameOf(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    return new URL(url, "http://127.0.0.1").pathname;
  } catch {
    return null;
  }
}

function sendError(res: ServerResponse, status: number, code: ErrorCode, message: string): void {
  sendJson(res, status, { ok: false, error: { code, message } });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-length", Buffer.byteLength(payload));
  res.end(payload);
}
