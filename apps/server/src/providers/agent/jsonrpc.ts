import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

export class RpcTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RpcTransportError";
  }
}

type RpcHandlers = {
  readonly request?: (method: string, params: unknown) => Promise<unknown>;
  readonly notify?: (method: string, params: unknown) => void;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

type RpcId = number | string;

export function field(value: unknown, ...keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export class Peer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closedWith: Error | undefined;
  private readonly output: Writable;

  constructor(input: Readable, output: Writable, handlers: RpcHandlers = {}) {
    this.output = output;
    const onError = (error: unknown): void => {
      this.fail(streamError(error));
    };
    output.on("error", onError);
    input.on("error", onError);
    const lines = createInterface({ input });
    lines.on("error", onError);
    lines.on("line", (line) => {
      if (line.trim() === "") return;
      let message: unknown;
      try {
        message = JSON.parse(line) as unknown;
      } catch {
        return;
      }
      this.receive(message, handlers);
    });
    lines.on("close", () => {
      this.fail(new RpcTransportError("the other side closed the stream"));
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.closedWith !== undefined) return Promise.reject(this.closedWith);
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  fail(error: Error): void {
    if (this.closedWith === undefined) this.closedWith = error;
    for (const pending of this.pending.values()) pending.reject(this.closedWith);
    this.pending.clear();
  }

  private write(message: unknown): void {
    if (this.closedWith !== undefined) return;
    if (!this.output.writable) {
      this.fail(new RpcTransportError("the stream is closed"));
      return;
    }
    try {
      this.output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.fail(streamError(error));
    }
  }

  private receive(message: unknown, handlers: RpcHandlers): void {
    const method = text(field(message, "method"));
    const id = rpcId(field(message, "id"));
    if (method !== undefined) {
      const params = field(message, "params");
      if (id === undefined) {
        handlers.notify?.(method, params);
        return;
      }
      const answer = handlers.request?.(method, params) ?? Promise.reject(new RpcError(-32601, `no handler for ${method}`));
      void answer.then(
        (result) => {
          this.write({ jsonrpc: "2.0", id, result: result ?? null });
        },
        (error: unknown) => {
          const code = error instanceof RpcError ? error.code : -32603;
          const messageText = error instanceof Error ? error.message : "the request failed";
          this.write({ jsonrpc: "2.0", id, error: { code, message: messageText } });
        },
      ).catch((error: unknown) => {
        this.fail(streamError(error));
      });
      return;
    }
    if (id === undefined || typeof id !== "number") return;
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    this.pending.delete(id);
    const error = field(message, "error");
    if (error === undefined) {
      pending.resolve(field(message, "result"));
      return;
    }
    const code = field(error, "code");
    pending.reject(new RpcError(typeof code === "number" ? code : -32603, text(field(error, "message")) ?? "error", field(error, "data")));
  }
}

function streamError(error: unknown): Error {
  if (errnoOf(error) === "EPIPE") return new RpcTransportError("the agent exited");
  return error instanceof Error ? new RpcTransportError(error.message) : new RpcTransportError("the stream failed");
}

function errnoOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" ? code : undefined;
}

function rpcId(value: unknown): RpcId | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.length > 0) return value;
  return undefined;
}
