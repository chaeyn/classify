import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GpuProbe } from "./gpu.js";
import { lineResident, type LineCommand, type LineResidentOptions } from "./gpu-process.js";
import { voiceDir } from "./install.js";
import { GPU_RUNTIME_DIR, GPU_TTS_DIR } from "./pinned.js";
import type { TtsEngine } from "./registry.js";

const GPU_MEMORY_CAP_BYTES = 6 * 1024 ** 3;
const TIMEOUT_MS = 120_000;

export type GpuLanguage = "korean" | "english";

export interface GpuTtsOptions {
  readonly dataDir: string;
  readonly gpu: GpuProbe;
  readonly installed: () => Promise<boolean>;
  readonly worker?: LineCommand;
  readonly memoryCapBytes?: number;
  readonly idleMs?: number;
  readonly pollMs?: number;
  readonly timeoutMs?: number;
  readonly rss?: LineResidentOptions["rss"];
  readonly env?: NodeJS.ProcessEnv;
}

export interface GpuEngine extends TtsEngine {
  readonly pid: () => number | null;
  stop(): void;
}

export function gpuLanguage(sentence: string): GpuLanguage {
  return /\p{Script=Hangul}/u.test(sentence) ? "korean" : "english";
}

function workerAsset(name: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), name);
}

export function gpuTts(options: GpuTtsOptions): GpuEngine {
  const root = voiceDir(options.dataDir);
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const command = async (): Promise<LineCommand> => {
    if (options.worker !== undefined) return options.worker;
    const info = await options.gpu();
    const device = info.available ? info.index : 0;
    return {
      command: join(root, GPU_RUNTIME_DIR, "venv", "bin", "python"),
      args: ["-B", workerAsset("gpu-tts-worker.py"), join(root, GPU_TTS_DIR), join(root, GPU_RUNTIME_DIR)],
      env: {
        ...process.env,
        ...options.env,
        CUDA_VISIBLE_DEVICES: String(device),
        PYTHONDONTWRITEBYTECODE: "1",
        PYTHONUNBUFFERED: "1",
        HF_HUB_OFFLINE: "1",
        TRANSFORMERS_OFFLINE: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
        TOKENIZERS_PARALLELISM: "false",
      },
    };
  };
  const worker = lineResident<{ readonly text: string; readonly language: GpuLanguage }>({
    command,
    memoryCapBytes: options.memoryCapBytes ?? GPU_MEMORY_CAP_BYTES,
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
    ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
    ...(options.rss === undefined ? {} : { rss: options.rss }),
  });
  return {
    id: "gpu-tts",
    backend: "builtin",
    remote: false,
    async check() {
      const info = await options.gpu();
      if (!info.available) return { ready: false, reason: "no_gpu" };
      return (await options.installed()) ? { ready: true } : { ready: false, reason: "not_installed" };
    },
    async *stream(text, { signal }) {
      for await (const sentence of text) {
        for await (const chunk of worker.stream({ text: sentence, language: gpuLanguage(sentence) }, timeoutMs, signal)) {
          yield { audio: chunk.audio, rate: chunk.rate };
        }
      }
    },
    pid: () => worker.pid(),
    stop: () => {
      worker.stop();
    },
  };
}
