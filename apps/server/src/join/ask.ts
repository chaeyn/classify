import type { DatabaseSync } from "node:sqlite";
import {
  DEVICE_CHUNK_BYTES,
  DEVICE_FILES_FEATURE,
  featureMissingText,
  isAppDeviceRequest,
  parseDeviceFrame,
  type DeviceParams,
  type DevicePart,
  type DeviceRequestName,
  type DeviceResult,
  type ErrorCode,
} from "@chaeyn/classify-protocol";
import {
  decodeFileFrame,
  encodeFileFrame,
  FILES_FRAME_END,
  FILES_FRAME_PULL,
  FILES_FRAME_PUSH,
  FILES_PIECE_BYTES,
  type FileFrame,
} from "@chaeyn/classify-protocol/connect";
import { readDevice } from "../devices/devices.js";
import { MethodError } from "../protocol/errors.js";

export const ASK_TIMEOUT_MS = 30_000;
const MAX_PULL_BYTES = DEVICE_CHUNK_BYTES + FILES_PIECE_BYTES;

export interface DeviceConnection {
  readonly device: string;
  send(text: string): void;
  sendFile?(data: Uint8Array): void;
}

interface AskOptions<N extends DeviceRequestName> {
  readonly timeoutMs?: number | null;
  readonly signal?: AbortSignal;
  readonly onPart?: (part: DevicePart<N>) => void;
}

export interface DeviceAsks {
  ask<N extends DeviceRequestName>(
    device: string,
    name: N,
    params: DeviceParams<N>,
    options?: AskOptions<N>,
  ): Promise<DeviceResult<N>>;
  online(device: string): boolean;
  appOnline(device: string): boolean;
  supports(device: string, name: DeviceRequestName): boolean;
  advertise(device: string, deviceRequests: readonly string[]): void;
  onConnect(listener: (device: string) => void): () => void;
  onDisconnect(listener: (device: string) => void): () => void;
  attach(connection: DeviceConnection): void;
  detach(connection: DeviceConnection): void;
  receive(connection: DeviceConnection, value: unknown): void;
  receiveFile(connection: DeviceConnection, data: Uint8Array): void;
}

interface PullBinary {
  readonly offset: number;
  readonly chunks: Uint8Array[];
  total: number;
  ended: boolean;
  answer: { readonly size: number } | null;
}

interface OpenAsk {
  readonly id: number;
  readonly connection: DeviceConnection;
  readonly name: DeviceRequestName;
  readonly binary: PullBinary | undefined;
  readonly part: (data: unknown) => void;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly touch: () => void;
  readonly release: () => void;
}

const registries = new WeakMap<DatabaseSync, DeviceAsks>();

export function deviceAsks(db: DatabaseSync): DeviceAsks {
  const known = registries.get(db);
  if (known !== undefined) return known;
  const created = createDeviceAsks(db);
  registries.set(db, created);
  return created;
}

function createDeviceAsks(db: DatabaseSync): DeviceAsks {
  const live = new Map<string, DeviceConnection>();
  const apps = new Map<string, DeviceConnection>();
  const open = new Map<number, OpenAsk>();
  const listeners = new Set<(device: string) => void>();
  const disconnectListeners = new Set<(device: string) => void>();
  const advertised = new Map<string, ReadonlySet<string>>();
  let nextId = 1;

  const take = (id: number): OpenAsk | undefined => {
    const ask = open.get(id);
    if (ask === undefined) return undefined;
    open.delete(id);
    ask.release();
    return ask;
  };
  const fail = (id: number, error: Error): void => {
    take(id)?.reject(error);
  };
  const abandon = (id: number, error: Error): void => {
    const ask = take(id);
    if (ask === undefined) return;
    trySend(ask.connection, { cancel: id });
    ask.reject(error);
  };

  const completeBinaryPull = (ask: OpenAsk): void => {
    const state = ask.binary;
    if (state === undefined || !state.ended || state.answer === null) return;
    const taken = take(ask.id);
    if (taken === undefined) return;
    const expected = Math.min(DEVICE_CHUNK_BYTES, state.answer.size - state.offset);
    if (state.total !== expected) {
      taken.reject(new MethodError("internal", "the device sent the wrong number of file bytes"));
      return;
    }
    const data = Buffer.concat(state.chunks.map((chunk) => Buffer.from(chunk))).toString("base64");
    taken.resolve({ data, size: state.answer.size });
  };

  const answerError = (ask: OpenAsk, code: ErrorCode, message: string): void => {
    const taken = take(ask.id);
    if (taken === undefined) return;
    if (code === "unknown_method") taken.reject(missingOn(db, ask.connection.device, ask.name));
    else taken.reject(new MethodError(code, message));
  };

  return {
    ask: (device, name, params, options = {}) => {
      const refusal = refusalOf(db, device, name);
      if (refusal !== null) return Promise.reject(refusal);
      const joined = live.get(device);
      const app = apps.get(device);
      const connection = joined ?? app;
      if (connection === undefined) return Promise.reject(unavailable(`device ${device} is offline`));
      const listed = advertised.get(device);
      if (joined !== undefined) {
        if (listed?.has(name) === false) return Promise.reject(missingOn(db, device, name));
      } else if (listed?.has(name) !== true) {
        return Promise.reject(missingOn(db, device, name));
      }
      const signal = options.signal;
      if (signal?.aborted === true) return Promise.reject(unavailable("the ask was cancelled"));
      const id = nextId;
      nextId += 1;
      const timeoutMs = options.timeoutMs === undefined ? ASK_TIMEOUT_MS : options.timeoutMs;
      const binaryFiles =
        (name === "device.pull" || name === "device.push") &&
        connection.sendFile !== undefined &&
        advertised.get(device)?.has(DEVICE_FILES_FEATURE) === true;
      return new Promise((resolve, reject) => {
        let timer: NodeJS.Timeout | null = null;
        const onAbort = (): void => {
          abandon(id, unavailable("the ask was cancelled"));
        };
        const touch = (): void => {
          if (timeoutMs === null) return;
          if (timer !== null) clearTimeout(timer);
          timer = setTimeout(() => {
            abandon(id, unavailable(`device ${device} did not answer in time`));
          }, timeoutMs);
          timer.unref();
        };
        const binary: PullBinary | undefined =
          binaryFiles && name === "device.pull"
            ? {
                offset: typeof (params as { offset?: unknown }).offset === "number" ? (params as { offset: number }).offset : 0,
                chunks: [],
                total: 0,
                ended: false,
                answer: null,
              }
            : undefined;
        open.set(id, {
          id,
          connection,
          name,
          binary,
          part: (data) => options.onPart?.(data as DevicePart<typeof name>),
          resolve: (result) => {
            resolve(result as DeviceResult<typeof name>);
          },
          reject,
          touch,
          release: () => {
            if (timer !== null) clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
          },
        });
        signal?.addEventListener("abort", onAbort, { once: true });
        touch();
        const wireParams = binaryFiles
          ? {
              ...(params as Record<string, unknown>),
              ...(name === "device.push" ? { data: "" } : {}),
              binary: true,
            }
          : params;
        if (!trySend(connection, { ask: id, name, params: wireParams })) {
          fail(id, unavailable(`device ${device} is offline`));
          return;
        }
        if (
          binaryFiles &&
          name === "device.push" &&
          connection.sendFile !== undefined &&
          (params as { end?: unknown }).end !== "abort"
        ) {
          const data = Buffer.from(
            typeof (params as { data?: unknown }).data === "string" ? (params as { data: string }).data : "",
            "base64",
          );
          try {
            for (let start = 0; start < data.length; start += FILES_PIECE_BYTES) {
              connection.sendFile(encodeFileFrame(FILES_FRAME_PUSH, id, data.subarray(start, start + FILES_PIECE_BYTES)));
            }
            connection.sendFile(encodeFileFrame(FILES_FRAME_END, id));
          } catch {
            abandon(id, unavailable(`device ${device} did not take the file pieces`));
          }
        }
      });
    },
    online: (device) => live.has(device),
    appOnline: (device) => apps.has(device),
    supports: (device, name) => advertised.get(device)?.has(name) === true,
    advertise: (device, deviceRequests) => {
      if (live.has(device) || apps.has(device)) advertised.set(device, new Set(deviceRequests));
    },
    onConnect: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onDisconnect: (listener) => {
      disconnectListeners.add(listener);
      return () => {
        disconnectListeners.delete(listener);
      };
    },
    attach: (connection) => {
      const device = readDevice(db, connection.device);
      if (device === null || device.revoked) return;
      if (device.kind === "client") {
        apps.set(connection.device, connection);
        advertised.delete(connection.device);
        return;
      }
      if (device.kind !== "joined") return;
      live.set(connection.device, connection);
      advertised.delete(connection.device);
      for (const listener of listeners) {
        try {
          listener(connection.device);
        } catch {
          continue;
        }
      }
    },
    detach: (connection) => {
      let attached = false;
      if (live.get(connection.device) === connection) {
        live.delete(connection.device);
        advertised.delete(connection.device);
        attached = true;
      }
      if (apps.get(connection.device) === connection) {
        apps.delete(connection.device);
        advertised.delete(connection.device);
        attached = true;
      }
      for (const [id, ask] of open) {
        if (ask.connection === connection) fail(id, unavailable(`device ${connection.device} disconnected`));
      }
      if (attached) {
        for (const listener of disconnectListeners) {
          try {
            listener(connection.device);
          } catch {
            continue;
          }
        }
      }
    },
    receive: (connection, value) => {
      const parsed = parseDeviceFrame(value, (id) => {
        const ask = open.get(id);
        return ask?.connection === connection ? ask.name : undefined;
      }, "open");
      if (!parsed.ok) {
        if (parsed.id === null || open.get(parsed.id)?.connection !== connection) return;
        abandon(parsed.id, new MethodError("internal", `device ${connection.device} sent an answer this build cannot read`));
        return;
      }
      if (parsed.value.kind === "part") {
        const { part, data } = parsed.value.frame;
        const ask = open.get(part);
        if (ask === undefined) return;
        ask.touch();
        try {
          ask.part(data);
        } catch (error) {
          abandon(part, error instanceof Error ? error : new MethodError("internal", "the part could not be used"));
        }
        return;
      }
      const frame = parsed.value.frame;
      const ask = open.get(frame.answer);
      if (ask === undefined) return;
      if (ask.binary !== undefined) {
        if (!frame.ok) {
          answerError(ask, frame.error.code, frame.error.message);
          return;
        }
        ask.binary.answer = { size: (frame.result as DeviceResult<"device.pull">).size };
        ask.touch();
        completeBinaryPull(ask);
        return;
      }
      take(frame.answer);
      if (frame.ok) ask.resolve(frame.result);
      else if (frame.error.code === "unknown_method") ask.reject(missingOn(db, connection.device, ask.name));
      else ask.reject(new MethodError(frame.error.code, frame.error.message));
    },
    receiveFile: (connection, data) => {
      const frame: FileFrame | null = decodeFileFrame(data);
      if (frame === null) return;
      if (frame.kind !== FILES_FRAME_PULL && frame.kind !== FILES_FRAME_END) return;
      const ask = open.get(frame.ask);
      if (ask === undefined || ask.connection !== connection || ask.binary === undefined) return;
      const state = ask.binary;
      if (frame.kind === FILES_FRAME_PULL) {
        if (state.ended) return;
        if (state.total + frame.payload.length > MAX_PULL_BYTES) {
          fail(frame.ask, new MethodError("internal", "the device sent too many file bytes"));
          return;
        }
        state.chunks.push(frame.payload);
        state.total += frame.payload.length;
        ask.touch();
        return;
      }
      state.ended = true;
      ask.touch();
      completeBinaryPull(ask);
    },
  };
}

function refusalOf(db: DatabaseSync, id: string, name?: DeviceRequestName): MethodError | null {
  const device = readDevice(db, id);
  if (device === null) return new MethodError("not_found", `no device ${id}`);
  if (device.revoked) return new MethodError("conflict", `device ${id} is revoked`);
  if (device.kind === "joined") return null;
  if (device.kind === "client" && name !== undefined && isAppDeviceRequest(name)) return null;
  return new MethodError("forbidden", `device ${id} is not a joined device`);
}

function missingOn(db: DatabaseSync, device: string, feature: string): MethodError {
  const deviceName = readDevice(db, device)?.name ?? device;
  return unavailable(featureMissingText({ side: "device", feature, deviceName }));
}

function unavailable(message: string): MethodError {
  return new MethodError("unavailable", message);
}

function trySend(connection: DeviceConnection, frame: object): boolean {
  try {
    connection.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}
