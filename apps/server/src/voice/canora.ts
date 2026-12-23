import { join } from "node:path";
import type { VoiceTtsVoice } from "@chaeyn/classify-protocol";
import { CANORA_VOCAB, phonemize } from "./canora/g2p.js";
import { voiceDir } from "./install.js";
import { CANORA_DIR, RUNTIME_DIR } from "./pinned.js";
import type { TtsEngine } from "./registry.js";
import { resident, workerScript } from "./resident.js";

const CANORA_RATE = 24_000;
const CANORA_MEMORY_CAP_BYTES = 1024 ** 3;
export const CANORA_MAX_PHONEMES = 500;
const TIMEOUT_MS = 60_000;

interface CanoraOptions {
  readonly dataDir: string;
  readonly installed: () => Promise<boolean>;
  readonly voice: () => VoiceTtsVoice;
  readonly worker?: string;
  readonly memoryCapBytes?: number;
  readonly idleMs?: number;
  readonly timeoutMs?: number;
}

export interface CanoraEngine extends TtsEngine {
  readonly pid: () => number | null;
  stop(): void;
}

export function phonemeIds(phonemes: string, max = CANORA_MAX_PHONEMES): number[][] {
  const pieces: number[][] = [];
  let rest = phonemes.trim();
  while (rest.length > 0) {
    let cut = rest.length;
    if (cut > max) {
      const space = rest.lastIndexOf(" ", max);
      cut = space > 0 ? space : max;
    }
    const ids = Array.from(rest.slice(0, cut)).flatMap((symbol) => {
      const id = CANORA_VOCAB[symbol];
      return id === undefined ? [] : [id];
    });
    if (ids.length > 0) pieces.push(ids);
    rest = rest.slice(cut).trim();
  }
  return pieces;
}

export function canora(options: CanoraOptions): CanoraEngine {
  const root = voiceDir(options.dataDir);
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const worker = resident<{ ids: readonly number[]; voice: VoiceTtsVoice }, { audio: Uint8Array }>({
    script: options.worker ?? workerScript("canora-worker"),
    args: [join(root, CANORA_DIR), join(root, RUNTIME_DIR)],
    memoryCapBytes: options.memoryCapBytes ?? CANORA_MEMORY_CAP_BYTES,
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
  });
  return {
    id: "canora-korean",
    backend: "builtin",
    remote: false,
    async check() {
      return (await options.installed()) ? { ready: true } : { ready: false, reason: "not_installed" };
    },
    async *stream(text, { signal }) {
      for await (const sentence of text) {
        const voice = options.voice();
        const parts: Uint8Array[] = [];
        for (const ids of phonemeIds(phonemize(sentence))) {
          parts.push((await worker.ask({ ids, voice }, timeoutMs, signal)).audio);
        }
        yield { audio: Buffer.concat(parts), rate: CANORA_RATE };
      }
    },
    pid: () => worker.pid(),
    stop: () => {
      worker.stop();
    },
  };
}
