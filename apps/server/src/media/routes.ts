import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import {
  ATTACHMENT_MAX_BYTES,
  MEDIA_DEVICE_HEADER,
  MEDIA_DISK_RESERVE_BYTES,
  MEDIA_EXPIRES_HEADER,
  MEDIA_NAME_HEADER,
  MEDIA_PART_BYTES,
  MEDIA_QUERY_DEVICE,
  MEDIA_QUERY_EXPIRES,
  MEDIA_QUERY_SIGNATURE,
  MEDIA_SIGNATURE_HEADER,
  MEDIA_SIZE_HEADER,
  MEDIA_UPLOADS_PATH,
  contentDispositionInline,
  decodeMediaName,
  type ErrorCode,
} from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { authorizeMedia } from "./auth.js";
import {
  isMediaId,
  mediaFreeBytes,
  mediaLabel,
  mediaPath,
  mediaTempDir,
  mediaTypeOf,
  MediaLimitError,
  overLimitText,
  readMedia,
  sizeText,
  storeStream,
  type FreeBytes,
  type StoredMedia,
} from "./store.js";
import type { MediaUpload, MediaUploads, PartResult } from "./uploads.js";

export interface MediaRouteContext {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly now: () => Date;
  readonly limit?: number;
  readonly partBytes?: number;
  readonly freeBytes?: FreeBytes;
  readonly uploads?: MediaUploads;
}

const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PART = /^(0|[1-9][0-9]{0,8})$/;
const BYTE_COUNT = /^[0-9]{1,16}$/;
const NO_UPLOAD = "no such upload";

export async function putMedia(req: IncomingMessage, res: ServerResponse, ctx: MediaRouteContext): Promise<void> {
  const auth = authorizeMedia(ctx.db, {
    method: "PUT",
    pathname: "/media",
    ...credentials(req, false),
    now: ctx.now(),
  });
  if (!auth.ok) {
    refuse(res, 401, auth.code, auth.message);
    return;
  }
  const limit = ctx.limit ?? ATTACHMENT_MAX_BYTES;
  try {
    const name = mediaLabel(decodeMediaName(header(req, MEDIA_NAME_HEADER) ?? ""), "name");
    const type = mediaTypeOf(header(req, "content-type"));
    const length = byteCount(req, "content-length");
    const size = byteCount(req, MEDIA_SIZE_HEADER);
    const declared = Math.max(length ?? 0, size ?? 0);
    if (declared > limit) {
      refuse(res, 413, "bad_frame", overLimitText(limit));
      return;
    }
    const space = await spaceRefusal(ctx, length === null && size === null ? limit : declared);
    if (space !== null) {
      refuse(res, 507, "unavailable", space);
      return;
    }
    const stored = await storeStream({
      db: ctx.db,
      dataDir: ctx.dataDir,
      body: req,
      name,
      type,
      now: ctx.now().toISOString(),
      limit,
    });
    sendStored(res, stored);
  } catch (error) {
    if (!refuseKnown(res, error)) throw error;
  }
}

export async function putMediaPart(req: IncomingMessage, res: ServerResponse, ctx: MediaRouteContext): Promise<void> {
  const pathname = pathnameOf(req.url) ?? "";
  const target = uploadPathOf(pathname);
  if (target === null || target.part === null) {
    refuse(res, 404, "not_found", NO_UPLOAD);
    return;
  }
  const auth = authorizeMedia(ctx.db, { method: "PUT", pathname, ...credentials(req, false), now: ctx.now() });
  if (!auth.ok) {
    refuse(res, 401, auth.code, auth.message);
    return;
  }
  const uploads = ctx.uploads;
  if (uploads === undefined) {
    refuse(res, 404, "not_found", "chunked upload is not available");
    return;
  }
  const partBytes = ctx.partBytes ?? MEDIA_PART_BYTES;
  try {
    const length = byteCount(req, "content-length");
    const partRefusal =
      length === null
        ? { status: 411, message: "a part needs content-length" }
        : length > partBytes
          ? { status: 413, message: `a part is at most ${sizeText(partBytes)}` }
          : null;
    if (target.part > 0) {
      const upload = uploads.find(target.upload, auth.deviceId);
      if (upload === null) {
        refuse(res, 404, "not_found", NO_UPLOAD);
        return;
      }
      if (partRefusal !== null) {
        await uploads.drop(upload);
        refuse(res, partRefusal.status, "bad_frame", partRefusal.message);
        return;
      }
      await receivePart(req, res, uploads, upload, target.part);
      return;
    }
    if (partRefusal !== null) {
      refuse(res, partRefusal.status, "bad_frame", partRefusal.message);
      return;
    }
    const name = mediaLabel(decodeMediaName(header(req, MEDIA_NAME_HEADER) ?? ""), "name");
    const type = mediaTypeOf(header(req, "content-type"));
    const total = byteCount(req, MEDIA_SIZE_HEADER);
    if (total === null) throw new MethodError("invalid_params", `part 0 needs ${MEDIA_SIZE_HEADER}`);
    const limit = ctx.limit ?? ATTACHMENT_MAX_BYTES;
    if (total > limit) {
      refuse(res, 413, "bad_frame", overLimitText(limit));
      return;
    }
    const space = await spaceRefusal(ctx, total);
    if (space !== null) {
      refuse(res, 507, "unavailable", space);
      return;
    }
    const upload = await uploads.begin({ id: target.upload, device: auth.deviceId, total, name, type });
    if (upload === null) {
      refuse(res, 409, "conflict", "that upload already started");
      return;
    }
    await receivePart(req, res, uploads, upload, 0);
  } catch (error) {
    if (!refuseKnown(res, error)) throw error;
  }
}

export async function deleteMediaUpload(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: MediaRouteContext,
): Promise<void> {
  const pathname = pathnameOf(req.url) ?? "";
  const target = uploadPathOf(pathname);
  if (target === null || target.part !== null) {
    refuse(res, 404, "not_found", NO_UPLOAD);
    return;
  }
  const auth = authorizeMedia(ctx.db, { method: "DELETE", pathname, ...credentials(req, false), now: ctx.now() });
  if (!auth.ok) {
    refuse(res, 401, auth.code, auth.message);
    return;
  }
  const upload = ctx.uploads?.find(target.upload, auth.deviceId) ?? null;
  if (upload !== null) await ctx.uploads?.drop(upload);
  res.statusCode = 204;
  res.setHeader("cache-control", "no-store");
  res.end();
}

async function receivePart(
  req: IncomingMessage,
  res: ServerResponse,
  uploads: MediaUploads,
  upload: MediaUpload,
  part: number,
): Promise<void> {
  let result: PartResult;
  try {
    result = await uploads.receive({
      upload,
      part,
      body: req,
      stop: () => {
        req.destroy();
      },
    });
  } catch (error) {
    if (!(error instanceof MediaLimitError)) throw error;
    refuse(res, 413, "bad_frame", `the parts are longer than ${MEDIA_SIZE_HEADER}; the upload was cancelled`);
    return;
  }
  if (result.kind === "received") sendJson(res, 202, { received: result.received });
  else if (result.kind === "stored") sendStored(res, result.media);
  else if (result.kind === "out-of-order") refuse(res, 409, "conflict", "parts must arrive in order; the upload was cancelled");
  else refuse(res, 404, "not_found", NO_UPLOAD);
}

async function spaceRefusal(ctx: MediaRouteContext, bytes: number): Promise<string | null> {
  const free = await (ctx.freeBytes ?? mediaFreeBytes)(await mediaTempDir(ctx.dataDir));
  const need = bytes + MEDIA_DISK_RESERVE_BYTES;
  if (free >= need) return null;
  return `the server has ${sizeText(free)} of free disk space and this file needs ${sizeText(need)}`;
}

function sendStored(res: ServerResponse, stored: StoredMedia): void {
  sendJson(res, stored.created ? 201 : 200, { id: stored.id, name: stored.name, type: stored.type, size: stored.size });
}

function refuseKnown(res: ServerResponse, error: unknown): boolean {
  if (error instanceof MediaLimitError) {
    refuse(res, 413, "bad_frame", error.message);
    return true;
  }
  if (error instanceof MethodError) {
    refuse(res, 400, error.code, error.message);
    return true;
  }
  return false;
}

function uploadPathOf(pathname: string): { upload: string; part: number | null } | null {
  const prefix = `${MEDIA_UPLOADS_PATH}/`;
  if (!pathname.startsWith(prefix)) return null;
  const [upload = "", part, ...rest] = pathname.slice(prefix.length).split("/");
  if (!UPLOAD_ID.test(upload) || rest.length > 0) return null;
  if (part === undefined) return { upload, part: null };
  return PART.test(part) ? { upload, part: Number(part) } : null;
}

function byteCount(req: IncomingMessage, name: string): number | null {
  const value = header(req, name);
  if (value === undefined) return null;
  if (!BYTE_COUNT.test(value)) throw new MethodError("invalid_params", `${name} must be a byte count`);
  return Number(value);
}

export async function getMedia(req: IncomingMessage, res: ServerResponse, ctx: MediaRouteContext): Promise<void> {
  const pathname = pathnameOf(req.url);
  if (pathname === null) {
    sendError(res, 404, "not_found", "no media");
    return;
  }
  const auth = authorizeMedia(ctx.db, {
    method: "GET",
    pathname,
    ...credentials(req, true),
    now: ctx.now(),
  });
  if (!auth.ok) {
    sendError(res, 401, auth.code, auth.message);
    return;
  }
  const id = mediaIdOf(pathname);
  if (id === null) {
    sendError(res, 404, "not_found", "no media");
    return;
  }
  const row = readMedia(ctx.db, id);
  const path = mediaPath(ctx.dataDir, id);
  if (row === null || !(await sameFile(path, row.size))) {
    sendError(res, 404, "not_found", `no media ${id}`);
    return;
  }
  res.statusCode = 200;
  res.setHeader("content-type", row.type);
  res.setHeader("content-length", String(row.size));
  res.setHeader("content-disposition", contentDispositionInline(row.name));
  res.setHeader("cache-control", "private, max-age=31536000, immutable");
  try {
    await pipeline(createReadStream(path), res);
  } catch (error) {
    if (res.headersSent) {
      res.destroy(error instanceof Error ? error : undefined);
      return;
    }
    throw error;
  }
}

function credentials(
  req: IncomingMessage,
  allowQuery: boolean,
): { device: string | undefined; expires: string | undefined; signature: string | undefined } {
  const device = header(req, MEDIA_DEVICE_HEADER);
  const expires = header(req, MEDIA_EXPIRES_HEADER);
  const signature = header(req, MEDIA_SIGNATURE_HEADER);
  if (device !== undefined || expires !== undefined || signature !== undefined || !allowQuery) {
    return { device, expires, signature };
  }
  return {
    device: queryValue(req.url, MEDIA_QUERY_DEVICE),
    expires: queryValue(req.url, MEDIA_QUERY_EXPIRES),
    signature: queryValue(req.url, MEDIA_QUERY_SIGNATURE),
  };
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function queryValue(url: string | undefined, name: string): string | undefined {
  if (url === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url, "http://127.0.0.1");
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return undefined;
  }
  const value = parsed.searchParams.get(name);
  if (value === null) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function pathnameOf(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    return new URL(url, "http://127.0.0.1").pathname;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return null;
  }
}

function mediaIdOf(pathname: string): string | null {
  const parts = pathname.split("/");
  const id = parts[2];
  if (parts.length !== 3 || parts[0] !== "" || parts[1] !== "media" || id === undefined || !isMediaId(id)) return null;
  return id;
}

async function sameFile(path: string, size: number): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size === size;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return false;
  }
}

function sendError(res: ServerResponse, status: number, code: ErrorCode, message: string): void {
  sendJson(res, status, { ok: false, error: { code, message } });
}

function refuse(res: ServerResponse, status: number, code: ErrorCode, message: string): void {
  if (!res.headersSent) res.setHeader("connection", "close");
  sendError(res, status, code, message);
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
