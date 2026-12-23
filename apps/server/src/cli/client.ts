import {
  boolean,
  integer,
  nullable,
  object,
  oneOf,
  parse,
  parseServerFrame,
  string,
  type MethodName,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { APPROVAL_WAIT_MS, TURN_TOKEN_ENV, TURN_TOKEN_HEADER } from "../approvals/constants.js";
import { JOIN_STATES, type DaemonStatus } from "../daemon/status.js";
import { DaemonError } from "../daemon/errors.js";

const REQUEST_TIMEOUT_MS = 2_000;
const LAUNCH_TIMEOUT_MS = 30_000;
const LAUNCH_METHODS = new Set<MethodName>(["worker.start", "worker.rerun"]);

const joinSchema = object({
  primary: string({ min: 1, max: 2048 }),
  device: string({ min: 1, max: 128 }),
  state: oneOf(JOIN_STATES),
  lastSeq: nullable(integer({ min: 0 })),
}, { movedTo: string({ min: 1, max: 200 }) });

const statusSchema = object({
  ok: boolean,
  pid: integer({ min: 1 }),
  dataDir: string({ min: 1, max: 4096 }),
  host: string({ min: 1, max: 255 }),
  port: integer({ min: 1, max: 65535 }),
  socketPath: string({ min: 1, max: 4096 }),
  protocol: integer({ min: 1 }),
  schemaVersion: integer({ min: 0 }),
  startedAt: string({ min: 1, max: 40 }),
}, { join: joinSchema });

interface DaemonResponse {
  readonly statusCode: number;
  readonly body: unknown;
}

export function requestDaemon(
  socketPath: string,
  pathname: string,
  body?: unknown,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
  headers?: Readonly<Record<string, string>>,
): Promise<DaemonResponse> {
  const { request: httpRequest } = process.getBuiltinModule("node:http");
  return new Promise((resolve, reject) => {
    const method = body === undefined ? "GET" : "POST";
    const req = httpRequest({ socketPath, path: pathname, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        try {
          resolve({ statusCode: res.statusCode ?? 0, body: JSON.parse(text) as unknown });
        } catch (error) {
          reject(new DaemonError("bad-response", "the daemon returned non-JSON", { cause: error }));
        }
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new DaemonError("unreachable", "the daemon did not answer in time"));
    });
    req.on("error", (error) => {
      if (error instanceof DaemonError) {
        reject(error);
        return;
      }
      reject(new DaemonError("unreachable", "the daemon is not running", { cause: error }));
    });
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

export async function callMethod<M extends MethodName>(
  socketPath: string,
  method: M,
  params: Params<M>,
  timeoutMs?: number,
  env?: NodeJS.ProcessEnv,
): Promise<Result<M>> {
  const token = env?.[TURN_TOKEN_ENV];
  const headed = typeof token === "string" && token.length > 0;
  const base = LAUNCH_METHODS.has(method) ? LAUNCH_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
  const timeout = headed ? Math.max(timeoutMs ?? 0, APPROVAL_WAIT_MS) : timeoutMs ?? base;
  const headers = headed ? { [TURN_TOKEN_HEADER]: token } : undefined;
  const response = await requestDaemon(socketPath, "/rpc", { id: 1, method, params }, timeout, headers);
  const parsed = parseServerFrame(response.body, () => method, "open");
  if (!parsed.ok || parsed.value.kind !== "response") {
    throw new DaemonError("bad-response", `the daemon answered ${method} with an unexpected frame`);
  }
  const frame = parsed.value.frame;
  if (!frame.ok) throw new DaemonError(frame.error.code, frame.error.message);
  return frame.result as Result<M>;
}

export async function fetchStatus(socketPath: string): Promise<DaemonStatus> {
  let response: DaemonResponse;
  try {
    response = await requestDaemon(socketPath, "/status");
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unreachable") {
      throw new DaemonError("unreachable", "the daemon is not running", { cause: error });
    }
    throw error;
  }
  if (response.statusCode !== 200) {
    throw new DaemonError("bad-response", `the daemon answered GET /status with ${String(response.statusCode)}`);
  }
  const parsed = parse(statusSchema, response.body);
  if (!parsed.ok || !parsed.value.ok) {
    throw new DaemonError("bad-response", "the daemon returned an unexpected status");
  }
  const value = parsed.value;
  return {
    pid: value.pid,
    dataDir: value.dataDir,
    host: value.host,
    port: value.port,
    socketPath: value.socketPath,
    protocol: value.protocol,
    schemaVersion: value.schemaVersion,
    startedAt: value.startedAt,
    ...(value.join === undefined ? {} : { join: value.join }),
  };
}

export function formatStatus(status: DaemonStatus): string {
  return [
    "status: running",
    `pid: ${String(status.pid)}`,
    `data: ${status.dataDir}`,
    `http: ${status.host}:${String(status.port)}`,
    `socket: ${status.socketPath}`,
    `protocol: ${String(status.protocol)}`,
    `schema: ${String(status.schemaVersion)}`,
    `started: ${status.startedAt}`,
    ...(status.join === undefined ? [] : [
      `joined: ${status.join.primary}`,
      `device: ${status.join.device}`,
      `link: ${status.join.state}`,
      `last seq: ${status.join.lastSeq === null ? "none" : String(status.join.lastSeq)}`,
      ...(status.join.movedTo === undefined ? [] : [`the main device moved to ${status.join.movedTo}. Run classify primary follow <reach> to follow it.`]),
    ]),
    "",
  ].join("\n");
}
