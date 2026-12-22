import { execFile, fork, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const IDLE_MS = 5 * 60_000;
const POLL_MS = 500;
const STDERR_KEEP = 2_000;

interface ResidentOptions {
  readonly script: string;
  readonly args: readonly string[];
  readonly memoryCapBytes: number;
  readonly idleMs?: number;
  readonly pollMs?: number;
  readonly rss?: (pid: number) => Promise<number | null>;
  readonly env?: NodeJS.ProcessEnv;
}

interface Warm {
  readonly ready: Promise<void>;
  release(): void;
}

interface Resident<Request extends object, Reply extends object> {
  ask(request: Request, timeoutMs: number, signal: AbortSignal): Promise<Reply>;
  warm(): Warm;
  pid(): number | null;
  stop(): void;
}

type Answer = { readonly id: number; readonly error: string } | ({ readonly id: number } & Record<string, unknown>);
type Message = Answer | { readonly ready: true };

interface Waiting {
  resolve(reply: object): void;
  reject(error: Error): void;
}

interface Worker {
  readonly child: ChildProcess;
  readonly waiting: Map<number, Waiting>;
  readonly ready: Promise<void>;
  readonly markReady: () => void;
  readonly failReady: (error: Error) => void;
  stderr: string;
  death: string | null;
}

export function workerScript(name: string): string {
  const here = fileURLToPath(import.meta.url);
  return join(dirname(here), `${name}${here.endsWith(".ts") ? ".ts" : ".js"}`);
}

export async function processRss(pid: number): Promise<number | null> {
  if (process.platform === "linux") {
    try {
      const line = (await readFile(`/proc/${String(pid)}/status`, "utf8")).split("\n").find((entry) => entry.startsWith("VmRSS:"));
      return line === undefined ? null : Number.parseInt(line.split(/\s+/)[1] ?? "", 10) * 1024;
    } catch {
      return null;
    }
  }
  return new Promise((resolve) => {
    execFile("ps", ["-o", "rss=", "-p", String(pid)], (error, stdout) => {
      const kb = Number.parseInt(stdout.trim(), 10);
      resolve(error === null && Number.isFinite(kb) ? kb * 1024 : null);
    });
  });
}

export function resident<Request extends object, Reply extends object>(options: ResidentOptions): Resident<Request, Reply> {
  const idleMs = options.idleMs ?? IDLE_MS;
  const pollMs = options.pollMs ?? POLL_MS;
  const rss = options.rss ?? processRss;
  const cap = options.memoryCapBytes;
  let worker: Worker | null = null;
  let next = 0;
  let idle: NodeJS.Timeout | null = null;
  let leases = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const kill = (current: Worker, reason: string): void => {
    current.death ??= reason;
    current.child.kill("SIGKILL");
  };

  const spawn = (): Worker => {
    const child = fork(options.script, [...options.args], {
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      ...(options.env === undefined ? {} : { env: options.env }),
    });
    let markReady: () => void = () => undefined;
    let failReady: (error: Error) => void = () => undefined;
    const ready = new Promise<void>((resolve, reject) => {
      markReady = resolve;
      failReady = reject;
    });
    void ready.catch(() => undefined);
    const current: Worker = { child, waiting: new Map(), ready, markReady, failReady, stderr: "", death: null };
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (text: string) => {
      current.stderr = (current.stderr + text).slice(-STDERR_KEEP);
    });
    child.on("message", (message: Message) => {
      if ("ready" in message) {
        current.markReady();
        return;
      }
      const waiting = current.waiting.get(message.id);
      if (waiting === undefined) return;
      current.waiting.delete(message.id);
      if (typeof message.error === "string") waiting.reject(new Error(`the built-in engine failed: ${message.error.slice(0, 200)}`));
      else waiting.resolve(message);
    });
    const ended = (): void => {
      if (worker === current) worker = null;
      const last = current.stderr.trim().split("\n").at(-1)?.slice(0, 200);
      const message = current.death ?? (last === undefined || last.length === 0 ? "the built-in engine stopped" : `the built-in engine stopped: ${last}`);
      current.failReady(new Error(message));
      for (const waiting of current.waiting.values()) waiting.reject(new Error(message));
      current.waiting.clear();
    };
    child.on("exit", ended);
    child.on("error", ended);
    return current;
  };

  const stopIdle = (): void => {
    if (idle !== null) clearTimeout(idle);
    idle = null;
  };

  const scheduleIdle = (): void => {
    stopIdle();
    if (worker === null || leases > 0 || worker.waiting.size > 0) return;
    const current = worker;
    idle = setTimeout(() => {
      if (worker === current && leases === 0 && current.waiting.size === 0) kill(current, "unloaded after idle");
    }, idleMs);
    idle.unref();
  };

  const ensure = (): Worker => {
    if (worker !== null && worker.death !== null) worker = null;
    worker ??= spawn();
    return worker;
  };

  const once = async (request: Request, timeoutMs: number, signal: AbortSignal): Promise<Reply> => {
    stopIdle();
    const current = ensure();
    const id = (next += 1);
    const watch = setInterval(() => {
      const pid = current.child.pid;
      if (pid === undefined) return;
      void rss(pid).then((bytes) => {
        if (bytes !== null && bytes > cap) kill(current, `the built-in engine used more than ${String(Math.round(cap / 1024 ** 3))} GB of memory and was stopped`);
      });
    }, pollMs);
    const timer = setTimeout(() => {
      kill(current, `the built-in engine took longer than ${String(Math.ceil(timeoutMs / 1000))} seconds`);
    }, timeoutMs);
    let onAbort: () => void = () => undefined;
    try {
      return await new Promise<Reply>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("cancelled"));
          return;
        }
        current.waiting.set(id, {
          resolve: (reply) => {
            resolve(reply as Reply);
          },
          reject,
        });
        onAbort = () => {
          current.waiting.delete(id);
          reject(new Error("cancelled"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        current.child.send({ ...request, id });
      });
    } finally {
      signal.removeEventListener("abort", onAbort);
      clearInterval(watch);
      clearTimeout(timer);
      if (worker === current) scheduleIdle();
    }
  };

  return {
    ask(request, timeoutMs, signal) {
      const run = queue.then(() => once(request, timeoutMs, signal));
      queue = run.catch(() => undefined);
      return run;
    },
    warm() {
      stopIdle();
      const current = ensure();
      leases += 1;
      let released = false;
      return {
        ready: current.ready,
        release: () => {
          if (released) return;
          released = true;
          leases = Math.max(0, leases - 1);
          if (worker === current) scheduleIdle();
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
