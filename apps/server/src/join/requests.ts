import {
  parsePrimaryFrame,
  type AnswerFrame,
  type DeviceParams,
  type DevicePart,
  type DeviceRequestName,
  type DeviceResult,
  type ErrorCode,
  type PartFrame,
} from "@chaeyn/classify-protocol";
import {
  decodeFileFrame,
  encodeFileFrame,
  FILES_FRAME_END,
  FILES_FRAME_PULL,
  FILES_PIECE_BYTES,
} from "@chaeyn/classify-protocol/connect";
import { MethodError } from "../protocol/errors.js";

interface DeviceBinaryChannel {
  send(piece: Uint8Array): void;
  read(): Promise<Buffer>;
}

export interface DeviceRequestContext<N extends DeviceRequestName> {
  readonly signal: AbortSignal;
  readonly part: (data: DevicePart<N>) => void;
  readonly binary?: DeviceBinaryChannel;
}

export type DeviceRequestHandler<N extends DeviceRequestName> = (
  params: DeviceParams<N>,
  context: DeviceRequestContext<N>,
) => DeviceResult<N> | Promise<DeviceResult<N>>;

export type DeviceRequestHandlers = { readonly [N in DeviceRequestName]?: DeviceRequestHandler<N> };

type SendToPrimary = (frame: PartFrame | AnswerFrame) => void;
type SendBinary = (data: Uint8Array) => void;

interface DeviceRequestTable {
  readonly register: <N extends DeviceRequestName>(name: N, handler: DeviceRequestHandler<N>) => void;
  readonly receive: (value: unknown, send: SendToPrimary, sendBinary?: SendBinary) => void;
  readonly receiveBinary: (data: Uint8Array) => void;
  readonly dropped: () => void;
  readonly names: () => string[];
}

type AnyHandler = (params: unknown, context: DeviceRequestContext<DeviceRequestName>) => unknown;

const MAX_BINARY_ASK_BYTES = 4 * 1024 * 1024;

interface BinaryInbox {
  readonly chunks: Uint8Array[];
  total: number;
  ended: boolean;
  error: string | null;
  readonly waiters: { readonly resolve: () => void; readonly reject: (error: Error) => void }[];
}

function isBinaryParams(params: unknown): boolean {
  return typeof params === "object" && params !== null && (params as { binary?: unknown }).binary === true;
}

export function createDeviceRequests(initial: DeviceRequestHandlers = {}): DeviceRequestTable {
  const handlers = new Map<string, AnyHandler>(Object.entries(initial) as [string, AnyHandler][]);
  const running = new Map<number, AbortController>();
  const inbox = new Map<number, BinaryInbox>();

  const inboxFor = (id: number): BinaryInbox => {
    const known = inbox.get(id);
    if (known !== undefined) return known;
    const created: BinaryInbox = { chunks: [], total: 0, ended: false, error: null, waiters: [] };
    inbox.set(id, created);
    return created;
  };

  const readInbox = (id: number, signal: AbortSignal): Promise<Buffer> => {
    const entry = inboxFor(id);
    const collect = (): Buffer => Buffer.concat(entry.chunks.map((chunk) => Buffer.from(chunk)));
    if (entry.error !== null) return Promise.reject(new MethodError("invalid_params", entry.error));
    if (entry.ended) return Promise.resolve(collect());
    return new Promise<Buffer>((resolve, reject) => {
      const waiter = {
        resolve: () => {
          if (entry.error !== null) reject(new MethodError("invalid_params", entry.error));
          else resolve(collect());
        },
        reject,
      };
      entry.waiters.push(waiter);
      signal.addEventListener(
        "abort",
        () => {
          const at = entry.waiters.indexOf(waiter);
          if (at >= 0) entry.waiters.splice(at, 1);
          reject(new MethodError("unavailable", "the copy was cancelled"));
        },
        { once: true },
      );
    });
  };

  const run = async (
    id: number,
    name: DeviceRequestName,
    handler: AnyHandler,
    params: unknown,
    send: SendToPrimary,
    sendBinary: SendBinary | undefined,
  ): Promise<void> => {
    const controller = new AbortController();
    running.set(id, controller);
    const { signal } = controller;
    const part = (data: PartFrame["data"]): void => {
      if (!signal.aborted) send({ part: id, data });
    };
    const binary =
      sendBinary !== undefined && isBinaryParams(params)
        ? {
            send: (piece: Uint8Array) => {
              if (signal.aborted) return;
              if (piece.length > FILES_PIECE_BYTES) throw new MethodError("invalid_params", "a file piece is over 64 KiB");
              sendBinary(encodeFileFrame(FILES_FRAME_PULL, id, piece));
            },
            read: (): Promise<Buffer> => readInbox(id, signal),
          }
        : undefined;
    try {
      const result = await handler(params, { signal, part, ...(binary === undefined ? {} : { binary }) });
      if (!signal.aborted) {
        if (binary !== undefined && name === "device.pull") sendBinary?.(encodeFileFrame(FILES_FRAME_END, id));
        send({ answer: id, ok: true, result } as AnswerFrame);
      }
    } catch (error) {
      if (!signal.aborted) send({ answer: id, ok: false, error: errorOf(error) });
    } finally {
      if (running.get(id) === controller) running.delete(id);
      inbox.delete(id);
    }
  };

  return {
    register: (name, handler) => {
      handlers.set(name, handler as AnyHandler);
    },
    receive: (value, send, sendBinary) => {
      const parsed = parsePrimaryFrame(value);
      if (!parsed.ok) {
        if (parsed.id === null) return;
        const message = parsed.issues.map((issue) => `${issue.path} ${issue.message}`.trim()).join("; ");
        send({ answer: parsed.id, ok: false, error: { code: parsed.code, message: message.slice(0, 2000) } });
        return;
      }
      if (parsed.value.kind === "cancel") {
        running.get(parsed.value.frame.cancel)?.abort();
        running.delete(parsed.value.frame.cancel);
        return;
      }
      const { ask, name, params } = parsed.value.frame;
      if (running.has(ask)) return;
      const handler = handlers.get(name);
      if (handler === undefined) {
        send({ answer: ask, ok: false, error: { code: "unknown_method", message: `this device does not answer ${name}` } });
        return;
      }
      void run(ask, name, handler, params, send, sendBinary);
    },
    receiveBinary: (data) => {
      const frame = decodeFileFrame(data);
      if (frame === null || frame.kind === FILES_FRAME_PULL) return;
      const entry = inboxFor(frame.ask);
      if (entry.error !== null) return;
      if (frame.kind === FILES_FRAME_END) {
        entry.ended = true;
        for (const waiter of entry.waiters.splice(0)) waiter.resolve();
        return;
      }
      if (entry.ended) return;
      if (entry.total + frame.payload.length > MAX_BINARY_ASK_BYTES) {
        entry.error = "the file piece is too large";
        for (const waiter of entry.waiters.splice(0)) waiter.reject(new MethodError("invalid_params", entry.error));
        entry.chunks.length = 0;
        return;
      }
      entry.chunks.push(frame.payload);
      entry.total += frame.payload.length;
    },
    dropped: () => {
      for (const controller of running.values()) controller.abort();
      running.clear();
      for (const entry of inbox.values()) {
        for (const waiter of entry.waiters.splice(0)) waiter.reject(new MethodError("unavailable", "the link dropped"));
      }
      inbox.clear();
    },
    names: () => [...handlers.keys()],
  };
}

export function pingHandler(device: string, now: () => Date = () => new Date()): DeviceRequestHandler<"device.ping"> {
  return (params, context) => {
    for (let index = 0; index < (params.count ?? 0); index += 1) context.part({ index });
    return { device, time: now().toISOString() };
  };
}

function errorOf(error: unknown): { readonly code: ErrorCode; readonly message: string } {
  if (error instanceof MethodError) return { code: error.code, message: error.message.slice(0, 2000) };
  return { code: "internal", message: "internal error" };
}
