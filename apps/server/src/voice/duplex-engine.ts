import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VOICE_CALL_DUPLEX_FRAME_SAMPLES, VOICE_CALL_DUPLEX_SPEECH_RATE } from "@chaeyn/classify-protocol";
import type { GpuProbe } from "./gpu.js";
import type { DuplexOutputFrame, DuplexSpeechEngine } from "./duplex-lifecycle.js";
import { DUPLEX_RUNTIME_DIR, DUPLEX_SOURCE_DIR, DUPLEX_WEIGHTS_DIR } from "./pinned.js";
import { voiceDir } from "./install.js";
import { processRss } from "./resident.js";

const DUPLEX_MEMORY_CAP_BYTES = 24 * 1024 ** 3;
const DUPLEX_FRAME_TIMEOUT_MS = 10_000;
const DUPLEX_PROMPT_TIMEOUT_MS = 30_000;
const DUPLEX_STOP_TIMEOUT_MS = 5_000;
const STDERR_KEEP = 2_000;
const POLL_MS = 500;
const MIC_RATE = 16_000;
const RESAMPLE_STEP = MIC_RATE / VOICE_CALL_DUPLEX_SPEECH_RATE;

export interface DuplexCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}

export interface DuplexEngineOptions {
  readonly dataDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly gpu?: GpuProbe;
  readonly command?: DuplexCommand;
  readonly worker?: string;
  readonly memoryCapBytes?: number;
  readonly frameTimeoutMs?: number;
  readonly promptTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
  readonly stopKill?: (child: ChildProcess) => void;
  readonly pollMs?: number;
  readonly rss?: (pid: number) => Promise<number | null>;
  readonly log?: (level: "info" | "error", event: string, fields: Record<string, string>) => void;
}

export interface DuplexEngineFactory {
  start(card: string, signal: AbortSignal, onSpawn?: (pid: number) => Promise<void>): Promise<DuplexSpeechEngine>;
}

function workerAsset(name: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), name);
}

export function duplexCommand(options: Pick<DuplexEngineOptions, "dataDir" | "gpu" | "worker" | "env" | "command">): Promise<DuplexCommand> {
  if (options.command !== undefined) return Promise.resolve(options.command);
  return Promise.resolve(options.gpu === undefined ? { available: false, name: null, index: 0 } : options.gpu()).then((info) => {
    const root = voiceDir(options.dataDir);
    return {
      command: join(root, DUPLEX_RUNTIME_DIR, "venv", "bin", "python"),
      args: [
        "-B",
        options.worker ?? workerAsset("duplex-worker.py"),
        join(root, DUPLEX_WEIGHTS_DIR),
        join(root, DUPLEX_SOURCE_DIR),
      ],
      env: {
        ...process.env,
        ...options.env,
        CUDA_VISIBLE_DEVICES: String(info.index),
        PYTHONDONTWRITEBYTECODE: "1",
        PYTHONUNBUFFERED: "1",
        HF_HUB_OFFLINE: "1",
        TRANSFORMERS_OFFLINE: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
        TOKENIZERS_PARALLELISM: "false",
      },
    };
  });
}

function int16ToFloat(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(count);
  for (let index = 0; index < count; index += 1) out[index] = view.getInt16(index * 2, true) / 32768;
  return out;
}

export class Upsampler {
  readonly #pending: number[] = [];
  #position = 0;

  push(pcm16k: Uint8Array): Float32Array[] {
    const samples = int16ToFloat(pcm16k);
    for (const sample of samples) this.#pending.push(sample);
    const frames: Float32Array[] = [];
    for (;;) {
      const frame = new Float32Array(VOICE_CALL_DUPLEX_FRAME_SAMPLES);
      let produced = 0;
      let position = this.#position;
      while (produced < VOICE_CALL_DUPLEX_FRAME_SAMPLES) {
        const low = Math.floor(position);
        if (low + 1 >= this.#pending.length) break;
        const fraction = position - low;
        const left = this.#pending[low] ?? 0;
        const right = this.#pending[low + 1] ?? 0;
        frame[produced] = left + (right - left) * fraction;
        produced += 1;
        position += RESAMPLE_STEP;
      }
      if (produced < VOICE_CALL_DUPLEX_FRAME_SAMPLES) {
        this.#position = position;
        break;
      }
      const drop = Math.max(0, Math.floor(position) - 1);
      if (drop > 0) this.#pending.splice(0, drop);
      this.#position = position - drop;
      frames.push(frame);
    }
    return frames;
  }
}

function floatFrameToBase64(frame: Float32Array): string {
  const bytes = Buffer.alloc(frame.length * 4);
  for (let index = 0; index < frame.length; index += 1) bytes.writeFloatLE(frame[index] ?? 0, index * 4);
  return bytes.toString("base64");
}

interface Spawned {
  readonly child: ChildProcess;
  ready: Promise<void>;
  readonly waiting: Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>;
  stderr: string;
  dead: string | null;
}

export function duplexEngine(options: DuplexEngineOptions): DuplexEngineFactory {
  const frameTimeoutMs = options.frameTimeoutMs ?? DUPLEX_FRAME_TIMEOUT_MS;
  const promptTimeoutMs = options.promptTimeoutMs ?? DUPLEX_PROMPT_TIMEOUT_MS;
  const stopTimeoutMs = options.stopTimeoutMs ?? DUPLEX_STOP_TIMEOUT_MS;
  const memoryCapBytes = options.memoryCapBytes ?? DUPLEX_MEMORY_CAP_BYTES;
  const pollMs = options.pollMs ?? POLL_MS;
  const rss = options.rss ?? processRss;
  return {
    async start(card: string, signal: AbortSignal, onSpawn?: (pid: number) => Promise<void>): Promise<DuplexSpeechEngine> {
      const command = await duplexCommand(options);
      const child = spawn(command.command, [...command.args], {
        stdio: ["pipe", "pipe", "pipe"] as const,
        ...(command.env === undefined ? {} : { env: command.env }),
      });
      const waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
      let buffer = "";
      let next = 0;
      let stderr = "";
      const spawned: Spawned = {
        child,
        ready: Promise.resolve(),
        waiting,
        stderr: "",
        dead: null,
      };
      let markReady: () => void = () => undefined;
      let failReady: (error: Error) => void = () => undefined;
      spawned.ready = new Promise<void>((resolve, reject) => {
        markReady = resolve;
        failReady = reject;
      });
      void spawned.ready.catch(() => undefined);
      const failAll = (message: string): void => {
        spawned.dead ??= message;
        failReady(new Error(message));
        for (const waiter of waiting.values()) waiter.reject(new Error(message));
        waiting.clear();
      };
      const dispatch = (line: string): void => {
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (typeof message !== "object" || message === null) return;
        const record = message as Record<string, unknown>;
        if (record["ready"] === true) {
          markReady();
          return;
        }
        if (record["error"] === true) {
          failAll(typeof record["message"] === "string" ? record["message"].slice(0, 200) : "the duplex speech model failed");
          return;
        }
        if (typeof record["id"] !== "number") return;
        const waiter = waiting.get(record["id"]);
        if (waiter === undefined) return;
        waiting.delete(record["id"]);
        if (typeof record["error"] === "string") waiter.reject(new Error(record["error"].slice(0, 200)));
        else waiter.resolve(record);
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (text: string) => {
        buffer += text;
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line.length > 0) dispatch(line);
          newline = buffer.indexOf("\n");
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (text: string) => {
        stderr = (stderr + text).slice(-STDERR_KEEP);
        spawned.stderr = stderr;
      });
      child.stdin.on("error", () => undefined);
      let watch: NodeJS.Timeout | undefined;
      let closed = false;
      let stopPromise: Promise<void> | null = null;
      let resolveClosed: () => void = () => undefined;
      const closedPromise = new Promise<void>((resolve) => {
        resolveClosed = resolve;
      });
      const ended = (reason?: string): void => {
        if (watch !== undefined) clearInterval(watch);
        const last = stderr.trim().split("\n").at(-1)?.slice(0, 200);
        const message = spawned.dead ?? reason ?? (last === undefined || last.length === 0 ? "the duplex speech model stopped" : `the duplex speech model stopped: ${last}`);
        failAll(message);
      };
      child.on("close", (code, signal) => {
        closed = true;
        resolveClosed();
        if (code === null) ended(signal === null ? undefined : `the duplex speech model stopped by ${signal}`);
        else ended(code === 0 ? undefined : `the duplex speech model exited with code ${String(code)}`);
      });
      child.on("error", (error) => {
        closed = true;
        resolveClosed();
        ended(`the duplex speech model could not start: ${error.message.slice(0, 200)}`);
      });
      const stop = (): Promise<void> => {
        if (watch !== undefined) {
          clearInterval(watch);
          watch = undefined;
        }
        failAll("the duplex speech model stopped");
        if (closed) return Promise.resolve();
        if (stopPromise !== null) return stopPromise;
        stopPromise = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error("the duplex speech model did not stop"));
          }, stopTimeoutMs);
          timer.unref();
          void closedPromise.then(() => {
            clearTimeout(timer);
            resolve();
          });
          try {
            if (options.stopKill === undefined) child.kill("SIGKILL");
            else options.stopKill(child);
          } catch {} // oxlint-disable-line no-empty
          if (closed) {
            clearTimeout(timer);
            resolve();
          }
        });
        return stopPromise;
      };
      const stopQuietly = (): void => {
        void stop().catch(() => undefined);
      };
      const onAbort = (): void => {
        stopQuietly();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const request = (payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> => {
        if (spawned.dead !== null) return Promise.reject(new Error(spawned.dead));
        const id = (next += 1);
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => {
            waiting.delete(id);
            stopQuietly();
            reject(new Error("the duplex speech model took too long"));
          }, timeoutMs);
          timer.unref();
          waiting.set(id, {
            resolve: (value) => {
              clearTimeout(timer);
              resolve(value);
            },
            reject: (error) => {
              clearTimeout(timer);
              reject(error);
            },
          });
          try {
            child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`);
          } catch {
            waiting.delete(id);
            clearTimeout(timer);
            reject(new Error("the duplex speech model could not be reached"));
          }
        });
      };
      const aborted = (): boolean => signal.aborted;
      try {
        const spawnedPid = child.pid;
        if (spawnedPid !== undefined && onSpawn !== undefined) await onSpawn(spawnedPid);
        await spawned.ready;
        if (aborted()) throw new Error("the duplex speech model was cancelled");
        const started = await request({ type: "start", card }, promptTimeoutMs);
        if (aborted()) throw new Error("the duplex speech model was cancelled");
        signal.removeEventListener("abort", onAbort);
        const pid = child.pid;
        if (pid !== undefined) {
          watch = setInterval(() => {
            void rss(pid).then((bytes) => {
              if (bytes !== null && bytes > memoryCapBytes) {
                spawned.dead = "the duplex speech model used more memory than allowed";
                stopQuietly();
              }
            });
          }, pollMs);
          watch.unref();
        }
        const upsampler = new Upsampler();
        const frameOf = (reply: Record<string, unknown>): DuplexOutputFrame => ({
          audio: typeof reply["audio"] === "string" ? new Uint8Array(Buffer.from(reply["audio"], "base64")) : new Uint8Array(0),
          text: typeof reply["text"] === "string" ? reply["text"] : "",
        });
        const initial = [frameOf(started)];
        let first = true;
        return {
          async push(pcm16k: Uint8Array): Promise<readonly DuplexOutputFrame[]> {
            const frames = upsampler.push(pcm16k);
            const outputs: DuplexOutputFrame[] = [];
            if (first) {
              first = false;
              outputs.push(...initial);
            }
            for (const frame of frames) {
              const reply = await request({ type: "frame", audio: floatFrameToBase64(frame) }, frameTimeoutMs);
              if (reply["done"] === true) throw new Error("the duplex speech model reached its frame limit");
              outputs.push(frameOf(reply));
            }
            return outputs;
          },
          stop,
          pid: () => child.pid ?? null,
        };
      } catch (error) {
        signal.removeEventListener("abort", onAbort);
        const stopped = await stop().then(
          () => true,
          () => false,
        );
        if (!stopped) {
          throw Object.assign(new Error("the duplex speech model did not stop"), { stopFailed: true });
        }
        throw error;
      }
    },
  };
}
