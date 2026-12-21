import { spawn, type ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import { processRss } from "./resident.js";

const IDLE_MS = 5 * 60_000;
const POLL_MS = 500;
const STDERR_KEEP = 2_000;

export interface LineCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}

export interface LineChunk {
  readonly audio: Uint8Array;
  readonly rate: number;
}

export interface LineResidentOptions {
  readonly command: () => Promise<LineCommand>;
  readonly memoryCapBytes: number;
  readonly idleMs?: number;
  readonly pollMs?: number;
  readonly rss?: (pid: number) => Promise<number | null>;
}

interface LineResident<Request extends object> {
  stream(request: Request, timeoutMs: number, signal: AbortSignal): AsyncIterable<LineChunk>;
  pid(): number | null;
  stop(): void;
}

interface Reply {
  readonly id?: unknown;
  readonly audio?: unknown;
  readonly rate?: unknown;
  readonly done?: unknown;
  readonly error?: unknown;
}

interface Waiter {
  push(chunk: LineChunk): void;
  done(): void;
  fail(error: Error): void;
}

interface Worker {
  readonly child: ChildProcess;
  readonly stdin: Writable;
  readonly waiting: Map<number, Waiter>;
  stderr: string;
  death: string | null;
}

export function lineResident<Request extends object>(options: LineResidentOptions): LineResident<Request> {
  const idleMs = options.idleMs ?? IDLE_MS;
  const pollMs = options.pollMs ?? POLL_MS;
  const rss = options.rss ?? processRss;
  const cap = options.memoryCapBytes;
  let worker: Worker | null = null;
  let next = 0;
  let idle: NodeJS.Timeout | null = null;
  let queue: Promise<void> = Promise.resolve();

  const kill = (current: Worker, reason: string): void => {
    current.death ??= reason;
    current.child.kill("SIGKILL");
  };

  const ended = (current: Worker, extra?: string): void => {
    if (worker === current) worker = null;
    const last = current.stderr.trim().split("\n").at(-1)?.slice(0, 200);
    const tail = extra ?? (last === undefined || last.length === 0 ? null : last);
    const message = current.death ?? (tail === null ? "the built-in engine stopped" : `the built-in engine stopped: ${tail}`);
    for (const waiter of current.waiting.values()) waiter.fail(new Error(message));
    current.waiting.clear();
  };

  const dispatch = (current: Worker, line: string): void => {
    let reply: Reply;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null) return;
      reply = parsed;
    } catch {
      return;
    }
    if (typeof reply.id !== "number") return;
    const waiter = current.waiting.get(reply.id);
    if (waiter === undefined) return;
    if (typeof reply.error === "string") {
      current.waiting.delete(reply.id);
      waiter.fail(new Error(`the built-in engine failed: ${reply.error.slice(0, 200)}`));
      return;
    }
    if (typeof reply.audio === "string" && reply.audio.length > 0) {
      if (typeof reply.rate !== "number" || !Number.isInteger(reply.rate)) {
        current.waiting.delete(reply.id);
        waiter.fail(new Error("the built-in engine sent audio without a sample rate"));
        return;
      }
      waiter.push({ audio: Buffer.from(reply.audio, "base64"), rate: reply.rate });
    }
    if (reply.done === true) {
      current.waiting.delete(reply.id);
      waiter.done();
    }
  };

  const spawnWorker = async (): Promise<Worker> => {
    const command = await options.command();
    const child = spawn(command.command, [...command.args], {
      stdio: ["pipe", "pipe", "pipe"] as const,
      ...(command.env === undefined ? {} : { env: command.env }),
    });
    const { stdin, stdout, stderr } = child;
    const current: Worker = { child, stdin, waiting: new Map(), stderr: "", death: null };
    let buffered = "";
    stdout.setEncoding("utf8");
    stdout.on("data", (text: string) => {
      buffered += text;
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (line.length > 0) dispatch(current, line);
        newline = buffered.indexOf("\n");
      }
    });
    stderr.setEncoding("utf8");
    stderr.on("data", (text: string) => {
      current.stderr = (current.stderr + text).slice(-STDERR_KEEP);
    });
    stdin.on("error", () => undefined);
    child.on("exit", () => {
      ended(current);
    });
    child.on("error", (error) => {
      ended(current, error.message);
    });
    return current;
  };

  const ensure = (): Promise<Worker> => {
    if (worker !== null && worker.death !== null) worker = null;
    if (worker !== null) return Promise.resolve(worker);
    return spawnWorker().then((started) => {
      if (worker === null) worker = started;
      return worker;
    });
  };

  const stopIdle = (): void => {
    if (idle !== null) clearTimeout(idle);
    idle = null;
  };

  const scheduleIdle = (): void => {
    stopIdle();
    if (worker === null || worker.waiting.size > 0) return;
    const current = worker;
    idle = setTimeout(() => {
      if (worker === current && current.waiting.size === 0) kill(current, "unloaded after idle");
    }, idleMs);
    idle.unref();
  };

  const isAborted = (signal: AbortSignal): boolean => signal.aborted;

  async function* once(request: Request, timeoutMs: number, signal: AbortSignal): AsyncGenerator<LineChunk> {
    if (isAborted(signal)) throw new Error("cancelled");
    stopIdle();
    const current = await ensure();
    if (isAborted(signal)) {
      scheduleIdle();
      throw new Error("cancelled");
    }
    const id = (next += 1);
    const chunks: LineChunk[] = [];
    const status: { state: "open" | "done" | "error" | "cancelled"; failure: Error | null } = { state: "open", failure: null };
    let wake: (() => void) | null = null;
    const notify = (): void => {
      wake?.();
      wake = null;
    };
    current.waiting.set(id, {
      push: (chunk) => {
        chunks.push(chunk);
        notify();
      },
      done: () => {
        status.state = "done";
        notify();
      },
      fail: (error) => {
        status.state = "error";
        status.failure = error;
        notify();
      },
    });
    const watch = setInterval(() => {
      const pid = current.child.pid;
      if (pid === undefined) return;
      void rss(pid).then((bytes) => {
        if (bytes !== null && bytes > cap) {
          kill(current, `the built-in engine used more than ${String(Math.round(cap / 1024 ** 3))} GB of memory and was stopped`);
        }
      });
    }, pollMs);
    const timer = setTimeout(() => {
      kill(current, `the built-in engine took longer than ${String(Math.ceil(timeoutMs / 1000))} seconds`);
    }, timeoutMs);
    const onAbort = (): void => {
      if (status.state !== "open") return;
      status.state = "cancelled";
      current.waiting.delete(id);
      kill(current, "Classify Server cancelled the read");
      notify();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    let finished = false;
    try {
      current.stdin.write(`${JSON.stringify({ ...request, id })}\n`);
      for (;;) {
        while (chunks.length > 0) {
          const chunk = chunks.shift();
          if (chunk !== undefined) yield chunk;
        }
        if (status.state === "done") {
          finished = true;
          return;
        }
        if (status.state === "error") {
          finished = true;
          throw status.failure ?? new Error("the built-in engine failed");
        }
        if (status.state === "cancelled") {
          finished = true;
          throw new Error("cancelled");
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      clearInterval(watch);
      clearTimeout(timer);
      if (current.waiting.has(id)) {
        current.waiting.delete(id);
        if (!finished && current.death === null) kill(current, "Classify Server cancelled the read");
      }
      if (worker === current) scheduleIdle();
    }
  }

  return {
    stream(request, timeoutMs, signal) {
      let release: () => void = () => undefined;
      const turn = new Promise<void>((resolve) => {
        release = resolve;
      });
      const previous = queue;
      queue = previous.then(() => turn);
      return {
        async *[Symbol.asyncIterator]() {
          await previous;
          try {
            yield* once(request, timeoutMs, signal);
          } finally {
            release();
          }
        },
      };
    },
    pid: () => worker?.child.pid ?? null,
    stop() {
      stopIdle();
      if (worker !== null) kill(worker, "Classify Server stopped");
    },
  };
}
