import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MEDIA_UPLOADS_PATH, object, pairRequest, parse, parseJson, parseRequestFrame, PROTOCOL_VERSION, string, type ErrorCode } from "@chaeyn/classify-protocol";
import { callerFromToken, TURN_TOKEN_HEADER } from "../approvals/token.js";
import { primaryWorkers } from "../devices/capacity.js";
import { pairDevice, parsePublicKey } from "../devices/devices.js";
import { HOOK_ROUTE_PREFIX, postHook } from "../hooks/route.js";
import { isImportUploadPath, putImport, type ImportRouteContext } from "../import/agents/upload.js";
import { deleteMediaUpload, getMedia, putMedia, putMediaPart, type MediaRouteContext } from "../media/routes.js";
import { proxyDesktopHttp } from "../desktop/proxy.js";
import { handleNotesMcp } from "../vault/mcp/http.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { serverVersion } from "../release/version.js";
import { DaemonError } from "./errors.js";
import type { DaemonStatus } from "./status.js";

const MAX_BODY_BYTES = 1_000_000;

const MAX_UNLOCK_BYTES = 4096;

const MOVE_RETRY_AFTER_S = 60;

const unlockBody = object({
  passphrase: string({ min: 8, max: 256 }),
});

export type Listener = "tcp" | "unix";

type UnlockOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

export function healthBody(workers: number): { ok: true; protocol: number; version: string; workers: number } {
  return { ok: true, protocol: PROTOCOL_VERSION, version: serverVersion(), workers };
}

export function handleHttp(
  snapshot: () => DaemonStatus,
  services: Services,
  listener: Listener,
  unlock?: (passphrase: string) => Promise<UnlockOutcome>,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    respond(req, res, snapshot, services, listener, unlock).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "internal error";
      sendError(res, 500, "internal", message);
    });
  };
}

async function respond(
  req: IncomingMessage,
  res: ServerResponse,
  snapshot: () => DaemonStatus,
  services: Services,
  listener: Listener,
  unlock: ((passphrase: string) => Promise<UnlockOutcome>) | undefined,
): Promise<void> {
  const route = `${req.method ?? ""} ${pathnameOf(req.url) ?? ""}`;
  if (route === "GET /healthz") {
    sendJson(res, 200, healthBody(primaryWorkers(services.db)));
    return;
  }
  if (listener === "unix" && route === "GET /status") {
    sendJson(res, 200, { ok: true, ...snapshot() });
    return;
  }
  if (listener === "unix" && route === "POST /rpc") {
    await rpc(req, res, services);
    return;
  }
  if (listener === "tcp" && route === "POST /pair") {
    if (refuseWhileMoving(res, services)) return;
    await pair(req, res, services);
    return;
  }
  if (listener === "tcp" && route === "PUT /media") {
    await putMedia(req, res, mediaContext(services));
    return;
  }
  if (listener === "tcp" && (pathnameOf(req.url) ?? "").startsWith(`${MEDIA_UPLOADS_PATH}/`)) {
    if (req.method === "PUT") {
      await putMediaPart(req, res, mediaContext(services));
      return;
    }
    if (req.method === "DELETE") {
      await deleteMediaUpload(req, res, mediaContext(services));
      return;
    }
  }
  if (
    listener === "tcp" &&
    (req.method === "GET" || req.method === "HEAD") &&
    (pathnameOf(req.url) ?? "").startsWith("/desktop/")
  ) {
    await proxyDesktopHttp(req, res, services.dataDir);
    return;
  }
  if (listener === "tcp" && req.method === "GET" && (pathnameOf(req.url) ?? "").startsWith("/media/")) {
    await getMedia(req, res, mediaContext(services));
    return;
  }
  if (listener === "tcp" && req.method === "PUT" && isImportUploadPath(pathnameOf(req.url))) {
    const ctx = importContext(services);
    if (ctx === null) {
      sendError(res, 404, "not_found", "import upload is not available");
      return;
    }
    await putImport(req, res, ctx);
    return;
  }
  if (listener === "tcp" && req.method === "GET" && MOVE_BUNDLE.test(pathnameOf(req.url) ?? "")) {
    getBundle(req, res, services, pathnameOf(req.url) ?? "");
    return;
  }
  if (listener === "tcp" && isMcp(req)) {
    await handleNotesMcp(req, res, services);
    return;
  }
  if (listener === "tcp" && req.method === "POST" && (pathnameOf(req.url) ?? "").startsWith(HOOK_ROUTE_PREFIX)) {
    if (refuseWhileMoving(res, services)) return;
    await postHook(req, res, services, pathnameOf(req.url) ?? "");
    return;
  }
  if (route === "POST /unlock") {
    if (listener !== "unix" || unlock === undefined) {
      sendError(res, 404, "not_found", "unlock is only accepted on the Unix socket");
      return;
    }
    await postUnlock(req, res, unlock);
    return;
  }
  const routes = listener === "unix"
    ? "GET /healthz, GET /status, POST /rpc, POST /unlock"
    : "GET /healthz, POST /pair, PUT /media, PUT /media/uploads/<upload>/<n>, DELETE /media/uploads/<upload>, GET /media/<id>, PUT /import/<ticket>, POST /hooks/<id>, GET /move/<id>/bundle, GET/POST/DELETE /mcp";
  sendError(res, 404, "not_found", `only ${routes}`);
}

const MOVE_BUNDLE = /^\/move\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/bundle$/;

function getBundle(req: IncomingMessage, res: ServerResponse, services: Services, path: string): void {
  const move = MOVE_BUNDLE.exec(path)?.[1] ?? "";
  const bundle = services.carry?.bundle;
  if (bundle === undefined || services.move.current()?.phase !== "locked" || !bundle.has(move)) {
    sendError(res, 404, "not_found", "no bundle for that move");
    return;
  }
  const token = /^Bearer (\S+)$/.exec(headerValue(req, "authorization") ?? "")?.[1] ?? "";
  const file = bundle.take(move, token);
  if (file === null) {
    sendError(res, 401, "unauthorized", "the bundle token is wrong");
    return;
  }
  res.writeHead(200, { "content-type": "application/x-tar", "cache-control": "no-store" });
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

function refuseWhileMoving(res: ServerResponse, services: Services): boolean {
  const refusal = services.move.refusal();
  if (refusal === null) return false;
  res.setHeader("retry-after", String(MOVE_RETRY_AFTER_S));
  sendError(res, 503, "unavailable", refusal);
  return true;
}

async function rpc(req: IncomingMessage, res: ServerResponse, services: Services): Promise<void> {
  const body = await readJson(req, res);
  if (body === undefined) return;
  const request = parseRequestFrame(body);
  if (!request.ok) {
    const message = request.issues.map((issue) => issue.message).join("; ");
    sendJson(res, 200, { id: request.id ?? 0, ok: false, error: { code: request.code, message: clip(message) } });
    return;
  }
  let caller: Caller;
  try {
    caller = callerFromToken(services.db, headerValue(req, TURN_TOKEN_HEADER));
  } catch (error) {
    if (error instanceof MethodError) {
      sendJson(res, 200, { id: request.value.id, ok: false, error: { code: error.code, message: error.message } });
      return;
    }
    throw error;
  }
  sendJson(res, 200, await dispatch(services, caller, request.value));
  services.hub.flush();
}

function headerValue(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  if (value === undefined) return null;
  return Array.isArray(value) ? value[0] ?? "" : value;
}

async function pair(req: IncomingMessage, res: ServerResponse, services: Services): Promise<void> {
  const body = await readJson(req, res);
  if (body === undefined) return;
  const request = parse(pairRequest, body);
  if (!request.ok) {
    sendError(res, 400, "invalid_params", request.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
    return;
  }
  try {
    parsePublicKey(request.value.publicKey);
    const found = services.pairing.find(request.value.code);
    if (found === null) {
      sendError(res, 401, "unauthorized", "the pairing code is unknown, used, or expired");
      return;
    }
    const kind = request.value.kind;
    if (kind !== undefined && kind !== found.kind) {
      sendError(res, 409, "conflict", `this code was issued for a ${found.kind} device`);
      return;
    }
    const pending = services.pairing.redeem(request.value.code);
    if (pending === null) {
      sendError(res, 401, "unauthorized", "the pairing code is unknown, used, or expired");
      return;
    }
    const device = pairDevice(services.db, pending, request.value.publicKey, services.now().toISOString());
    sendJson(res, 200, { device });
    services.hub.flush();
  } catch (error) {
    if (!(error instanceof MethodError)) throw error;
    sendError(res, error.code === "conflict" ? 409 : 400, error.code, error.message);
  }
}

async function postUnlock(
  req: IncomingMessage,
  res: ServerResponse,
  unlock: (passphrase: string) => Promise<UnlockOutcome>,
): Promise<void> {
  let passphrase: string;
  try {
    passphrase = await readPassphrase(req);
  } catch (error) {
    const message = error instanceof DaemonError ? error.message : "the unlock body must be JSON";
    sendJson(res, 400, { ok: false, error: { code: "invalid_params", message } });
    return;
  }
  let outcome: UnlockOutcome;
  try {
    outcome = await unlock(passphrase);
  } catch (error) {
    const message = error instanceof DaemonError && !error.message.includes(passphrase) ? error.message : "unlock failed";
    sendJson(res, 500, { ok: false, error: { code: "internal", message } });
    return;
  }
  if (outcome.ok) {
    sendJson(res, 200, { ok: true, source: "unlock" });
    return;
  }
  const message = outcome.message.includes(passphrase) ? "unlock failed" : outcome.message;
  sendJson(res, unlockStatus(outcome.code), { ok: false, error: { code: outcome.code, message } });
}

async function readPassphrase(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = bodyChunk(chunk);
    total += buffer.length;
    if (total > MAX_UNLOCK_BYTES) {
      req.destroy();
      throw new DaemonError("invalid-params", "the unlock body is too large");
    }
    chunks.push(buffer);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    throw new DaemonError("invalid-params", "the unlock body must be JSON", { cause: error });
  }
  const parsed = parse(unlockBody, value);
  if (!parsed.ok) {
    throw new DaemonError("invalid-params", "a passphrase must be 8 to 256 characters");
  }
  return parsed.value.passphrase;
}

function bodyChunk(chunk: unknown): Buffer {
  if (typeof chunk === "string") return Buffer.from(chunk);
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.subarray(0));
  throw new DaemonError("invalid-params", "the unlock body must be JSON");
}

function unlockStatus(code: string): number {
  if (code === "wrong-key") return 401;
  if (code === "refused" || code === "no-key") return 409;
  return 400;
}

export async function readJson(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      sendError(res, 413, "bad_frame", "body is too large");
      req.destroy();
      return undefined;
    }
    chunks.push(buffer);
  }
  const json = parseJson(Buffer.concat(chunks).toString("utf8"));
  if (!json.ok) {
    sendError(res, 400, "bad_frame", "body is not JSON");
    return undefined;
  }
  return json.value;
}

export function pathnameOf(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    return new URL(url, "http://127.0.0.1").pathname;
  } catch {
    return null;
  }
}

function isMcp(req: IncomingMessage): boolean {
  const method = req.method ?? "";
  if (method !== "GET" && method !== "POST" && method !== "DELETE") return false;
  return pathnameOf(req.url) === "/mcp";
}

export function sendError(res: ServerResponse, status: number, code: ErrorCode, message: string): void {
  sendJson(res, status, { ok: false, error: { code, message: clip(message) } });
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-length", Buffer.byteLength(payload));
  res.end(payload);
}

function clip(message: string): string {
  return message.length > 2000 ? message.slice(0, 2000) : message;
}

function mediaContext(services: Services): MediaRouteContext {
  return {
    db: services.db,
    dataDir: services.dataDir,
    now: services.now,
    ...(services.mediaLimitBytes === undefined ? {} : { limit: services.mediaLimitBytes }),
    ...(services.mediaPartBytes === undefined ? {} : { partBytes: services.mediaPartBytes }),
    ...(services.mediaFreeBytes === undefined ? {} : { freeBytes: services.mediaFreeBytes }),
    ...(services.mediaUploads === undefined ? {} : { uploads: services.mediaUploads }),
  };
}

function importContext(services: Services): ImportRouteContext | null {
  if (services.uploads === undefined) return null;
  return {
    db: services.db,
    dataDir: services.dataDir,
    uploads: services.uploads,
    now: services.now,
    env: services.runEnv,
    ...(services.importUploadLimitBytes === undefined ? {} : { limit: services.importUploadLimitBytes }),
  };
}
