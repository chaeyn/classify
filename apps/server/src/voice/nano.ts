import { execFile } from "node:child_process";
import { join } from "node:path";
import { VOICE_SAMPLE_RATE } from "@chaeyn/classify-protocol";
import { voiceDir } from "./install.js";
import { NANO_DIR, RUNTIME_DIR } from "./pinned.js";
import type { SttEngine, SttWarm } from "./registry.js";
import { resident, workerScript } from "./resident.js";

const PREPARE_TIMEOUT_MS = 600_000;

const NANO_MEMORY_CAP_BYTES = 2 * 1024 ** 3;
const BASE_TIMEOUT_MS = 120_000;
const BYTES_PER_SECOND = VOICE_SAMPLE_RATE * 2;
const MALLOC_MMAP_THRESHOLD = String(1024 * 1024);

export interface NanoOptions {
  readonly dataDir: string;
  readonly installed: () => Promise<boolean>;
  readonly worker?: string;
  readonly memoryCapBytes?: number;
  readonly idleMs?: number;
  readonly pollMs?: number;
  readonly baseTimeoutMs?: number;
  readonly rss?: (pid: number) => Promise<number | null>;
}

export interface NanoEngine extends SttEngine {
  readonly pid: () => number | null;
  warm(): SttWarm;
  stop(): void;
}

export async function prepareNano(options: { readonly dataDir: string; readonly worker?: string }): Promise<void> {
  const root = voiceDir(options.dataDir);
  const script = options.worker ?? workerScript("nano-worker");
  await new Promise<void>((resolve, reject) => {
    execFile(
      process.execPath,
      [script, join(root, NANO_DIR), join(root, RUNTIME_DIR), "prepare"],
      { timeout: PREPARE_TIMEOUT_MS, windowsHide: true },
      (error, _stdout, stderr) => {
        if (error === null) resolve();
        else {
          const last = stderr.trim().split("\n").at(-1)?.slice(0, 200);
          reject(new Error(last === undefined || last.length === 0 ? "the prepare step failed" : last));
        }
      },
    );
  });
}

export function cohereNano(options: NanoOptions): NanoEngine {
  const baseTimeoutMs = options.baseTimeoutMs ?? BASE_TIMEOUT_MS;
  const root = voiceDir(options.dataDir);
  const worker = resident<{ audio: Uint8Array; language: string | null }, { text: string }>({
    script: options.worker ?? workerScript("nano-worker"),
    args: [join(root, NANO_DIR), join(root, RUNTIME_DIR)],
    memoryCapBytes: options.memoryCapBytes ?? NANO_MEMORY_CAP_BYTES,
    env: { ...process.env, MALLOC_MMAP_THRESHOLD_: MALLOC_MMAP_THRESHOLD },
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
    ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
    ...(options.rss === undefined ? {} : { rss: options.rss }),
  });

  return {
    id: "cohere-nano",
    backend: "builtin",
    remote: false,
    live: true,
    check() {
      return options.installed().then((installed) => (installed ? { ready: true } : { ready: false, reason: "not_installed" }));
    },
    warm: () => worker.warm(),
    async *stream(audio, { language, signal }) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of audio) chunks.push(chunk);
      const pcm = Buffer.concat(chunks);
      const timeoutMs = baseTimeoutMs + Math.ceil((pcm.byteLength / BYTES_PER_SECOND) * 2000);
      const { text } = await worker.ask({ audio: pcm, language }, timeoutMs, signal);
      yield { text, final: true };
    },
    pid: () => worker.pid(),
    stop: () => {
      worker.stop();
    },
  };
}
