import type { IncomingMessage, ServerResponse } from "node:http";
import type { ErrorCode, Hook } from "@chaeyn/classify-protocol";
import type { AccountLog } from "../accounts/accounts.js";
import type { LoopHost } from "../loop/engine.js";
import { eventAllowed, readEvent } from "./event.js";
import { hookState, readHook, readHookSecret } from "./hooks.js";
import { acceptDelivery } from "./runs.js";
import { verifySignature, type HookHeaders } from "./verify.js";

export const HOOK_BODY_LIMIT = 262_144;
const HOOK_DISCARD_LIMIT = 1_048_576;
export const HOOK_ROUTE_PREFIX = "/hooks/";

const HOOK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

type HookHost = LoopHost & { readonly log?: AccountLog };

export type HookReply =
  | { readonly status: number; readonly json: unknown; readonly retryAfterSeconds?: number }
  | { readonly status: number; readonly text: string };

export async function postHook(req: IncomingMessage, res: ServerResponse, host: HookHost, pathname: string): Promise<void> {
  const hook = liveHook(host, pathname);
  if (hook === null) {
    send(res, refusal(404, "not_found", "no hook"));
    return;
  }
  const body = await readBody(req);
  if (body === null) {
    send(res, refusal(413, "bad_frame", "body is too large"));
    return;
  }
  send(res, await receiveHook(host, hook, req.headers, body));
}

export function liveHook(host: HookHost, pathname: string): Hook | null {
  const id = hookIdOf(pathname);
  if (id === null) return null;
  const row = host.db.prepare("SELECT enabled FROM hooks WHERE id = ?").get(id);
  if (row === undefined || row["enabled"] !== 1) return null;
  return readHook(host.db, id);
}

export async function receiveHook(host: HookHost, hook: Hook, headers: HookHeaders, body: Buffer): Promise<HookReply> {
  if (body.length > HOOK_BODY_LIMIT) return refusal(413, "bad_frame", "body is too large");
  const secret = await readHookSecret(host, hook.id);
  if (secret === null) return refusal(503, "unavailable", "the hook's secret cannot be read");
  const now = host.now();
  if (!verifySignature({ kind: hook.kind, secret, headers, body, nowMs: now.getTime() })) {
    return refusal(401, "unauthorized", "the signature does not match");
  }
  const limits = hookState(host.db).limits;
  const admitted = limits.admit(hook.id, now.getTime());
  if (!admitted.ok) {
    return { ...refusal(429, "unavailable", "too many deliveries"), retryAfterSeconds: admitted.retryAfterSeconds };
  }
  const event = readEvent(hook.kind, headers, body);
  if (event.kind === "invalid") return refusal(400, "invalid_params", event.message);
  if (event.kind === "challenge") return { status: 200, text: event.challenge };
  if (event.kind === "ping") return done(200, "pong");
  if (!eventAllowed(hook.events, event.name)) return noted(host, hook.id, event.name, 200, "filtered");
  if (event.delivery !== null && limits.seen(hook.id, event.delivery, now.getTime())) {
    return noted(host, hook.id, event.name, 200, "duplicate");
  }
  const accepted = acceptDelivery(host, hook.id, event, now);
  if (accepted === "gone") return refusal(404, "not_found", "no hook");
  if (accepted === "dropped") return noted(host, hook.id, event.name, 200, "dropped");
  if (event.delivery !== null) limits.remember(hook.id, event.delivery, now.getTime());
  return noted(host, hook.id, event.name, 202, "queued");
}

function hookIdOf(pathname: string): string | null {
  if (!pathname.startsWith(HOOK_ROUTE_PREFIX)) return null;
  let id: string;
  try {
    id = decodeURIComponent(pathname.slice(HOOK_ROUTE_PREFIX.length));
  } catch {
    return null;
  }
  return HOOK_ID.test(id) ? id : null;
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const declared = Number(req.headers["content-length"] ?? "0");
  let over = Number.isFinite(declared) && declared > HOOK_BODY_LIMIT;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > HOOK_DISCARD_LIMIT) {
      req.destroy();
      return null;
    }
    if (over || size > HOOK_BODY_LIMIT) {
      over = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(buffer);
  }
  return over ? null : Buffer.concat(chunks);
}

function noted(host: HookHost, hookId: string, event: string, status: number, result: string): HookReply {
  host.log?.("info", "hook.delivery", { hook: hookId, name: event, result });
  return done(status, result);
}

function done(status: number, result: string): HookReply {
  return { status, json: { ok: true, result } };
}

function refusal(status: number, code: ErrorCode, message: string): { readonly status: number; readonly json: unknown } {
  return { status, json: { ok: false, error: { code, message } } };
}

function send(res: ServerResponse, reply: HookReply): void {
  if (res.headersSent) return;
  const text = "text" in reply;
  const payload = text ? reply.text : JSON.stringify(reply.json);
  res.statusCode = reply.status;
  res.setHeader("content-type", text ? "text/plain; charset=utf-8" : "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-length", Buffer.byteLength(payload));
  if (!text && reply.retryAfterSeconds !== undefined) res.setHeader("retry-after", String(reply.retryAfterSeconds));
  res.end(payload);
}
