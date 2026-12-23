import type { IncomingMessage, ServerResponse } from "node:http";
import { parseRequestFrame, type MethodName, type RequestFrame } from "@chaeyn/classify-protocol";
import { healthBody, pathnameOf, readJson, sendError, sendJson, type Listener } from "../daemon/http.js";
import type { DaemonStatus } from "../daemon/status.js";
import { MethodError } from "../protocol/errors.js";
import { cachedMethod, UNREACHABLE, type SettingsCache } from "./cache.js";
import type { PrimaryLink } from "./link.js";
import { NO_SECRETS } from "./secrets.js";

const SECRET_METHODS: ReadonlySet<MethodName> = new Set(["account.add", "connection.add", "connection.update"]);

interface JoinGate {
  readonly link: PrimaryLink;
  readonly cache: () => SettingsCache | null;
  readonly workers: () => number;
}

export function handleJoinedHttp(
  snapshot: () => DaemonStatus,
  listener: Listener,
  gate: JoinGate,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    respond(req, res, snapshot, listener, gate).catch((error: unknown) => {
      sendError(res, 500, "internal", error instanceof Error ? error.message : "internal error");
    });
  };
}

async function respond(
  req: IncomingMessage,
  res: ServerResponse,
  snapshot: () => DaemonStatus,
  listener: Listener,
  gate: JoinGate,
): Promise<void> {
  const route = `${req.method ?? ""} ${pathnameOf(req.url) ?? ""}`;
  if (route === "GET /healthz") {
    sendJson(res, 200, healthBody(gate.workers()));
    return;
  }
  if (listener === "unix" && route === "GET /status") {
    sendJson(res, 200, { ok: true, ...snapshot() });
    return;
  }
  if (listener === "unix" && route === "POST /unlock") {
    req.resume();
    sendError(res, 403, "forbidden", NO_SECRETS);
    return;
  }
  if (listener === "unix" && route === "POST /rpc") {
    await rpc(req, res, gate);
    return;
  }
  sendError(res, 404, "not_found", listener === "unix" ? "only GET /healthz, GET /status, POST /rpc" : "only GET /healthz");
}

async function rpc(req: IncomingMessage, res: ServerResponse, gate: JoinGate): Promise<void> {
  const body = await readJson(req, res);
  if (body === undefined) return;
  const request = parseRequestFrame(body);
  if (!request.ok) {
    const message = request.issues.map((issue) => issue.message).join("; ");
    sendJson(res, 200, { id: request.id ?? 0, ok: false, error: { code: request.code, message } });
    return;
  }
  const { id, method } = request.value;
  if (SECRET_METHODS.has(method)) {
    sendJson(res, 200, { id, ok: false, error: { code: "forbidden", message: NO_SECRETS } });
    return;
  }
  const cache = gate.cache();
  if (cache !== null && cachedMethod(method)) {
    if (!cache.filled()) {
      if (gate.link.state() !== "connected") {
        refuse(res, id);
        return;
      }
      try {
        await cache.wait();
      } catch {
        if (!cache.filled()) {
          refuse(res, id);
          return;
        }
      }
    }
    answer(res, id, request.value, cache);
    return;
  }
  if (gate.link.state() !== "connected") {
    refuse(res, id);
    return;
  }
  try {
    const frame = await gate.link.call(method, request.value.params);
    if (frame.ok) sendJson(res, 200, { id, ok: true, result: frame.result });
    else sendJson(res, 200, { id, ok: false, error: frame.error });
  } catch {
    refuse(res, id);
  }
}

function answer(res: ServerResponse, id: number, request: RequestFrame, cache: SettingsCache): void {
  try {
    sendJson(res, 200, { id, ok: true, result: cache.answer(request) });
  } catch (error) {
    if (error instanceof MethodError) {
      sendJson(res, 200, { id, ok: false, error: { code: error.code, message: error.message } });
      return;
    }
    const message = error instanceof Error ? error.message : "internal error";
    sendJson(res, 200, { id, ok: false, error: { code: "internal", message } });
  }
}

function refuse(res: ServerResponse, id: number): void {
  sendJson(res, 200, { id, ok: false, error: { code: "unavailable", message: UNREACHABLE } });
}
