import { VOICE_SAMPLE_RATE } from "@chaeyn/classify-protocol";
import type { FetchLike } from "../providers/types.js";
import type { EngineCheck, SttChunk, SttEngine, TtsEngine } from "./registry.js";
import { readWav, wavHeader } from "./wav.js";

export function sentenceLanguage(sentence: string): "ko" | "ja" | "en" {
  if (/[\p{Script=Hangul}]/u.test(sentence)) return "ko";
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(sentence)) return "ja";
  return "en";
}

const CHECK_TIMEOUT_MS = 3_000;
const STT_BASE_TIMEOUT_MS = 60_000;
const TTS_TIMEOUT_MS = 60_000;
const BYTES_PER_SECOND = VOICE_SAMPLE_RATE * 2;
const PCM_RATE = 24_000;

const STT_HINT = /asr|whisper|transcri/i;
const TTS_HINT = /tts|speech|omni/i;
const QWEN = /qwen/i;

export interface ExternalEndpoint {
  readonly url: string;
  readonly apiKey: string | null;
}

interface ExternalOptions {
  readonly endpoint: () => Promise<ExternalEndpoint | null>;
  readonly fetch?: FetchLike;
  readonly checkTimeoutMs?: number;
  readonly sttBaseTimeoutMs?: number;
  readonly ttsTimeoutMs?: number;
}

type Kind = "stt" | "tts";

type Resolved =
  | { readonly ok: true; readonly base: string; readonly headers: Record<string, string>; readonly model: string }
  | { readonly ok: false; readonly reason: "unreachable" | "no_model" };

export function externalEngines(options: ExternalOptions): { readonly stt: SttEngine; readonly tts: TtsEngine } {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const checkTimeoutMs = options.checkTimeoutMs ?? CHECK_TIMEOUT_MS;

  const resolve = async (kind: Kind, signal: AbortSignal): Promise<Resolved> => {
    const endpoint = await options.endpoint();
    if (endpoint === null) return { ok: false, reason: "unreachable" };
    const base = endpoint.url.replace(/\/+$/, "");
    const headers: Record<string, string> = endpoint.apiKey === null ? {} : { Authorization: `Bearer ${endpoint.apiKey}` };
    let ids: string[];
    try {
      const response = await fetchFn(`${base}/v1/models`, { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(checkTimeoutMs)]) });
      if (!response.ok) return { ok: false, reason: "unreachable" };
      ids = modelIds(await response.json());
    } catch {
      return { ok: false, reason: "unreachable" };
    }
    const model = pickModel(kind, ids);
    return model === undefined ? { ok: false, reason: "no_model" } : { ok: true, base, headers, model };
  };

  const ready = async (kind: Kind, signal: AbortSignal): Promise<Extract<Resolved, { ok: true }>> => {
    const resolved = await resolve(kind, signal);
    if (resolved.ok) return resolved;
    throw new Error(resolved.reason === "no_model" ? `the external server serves no ${kind === "stt" ? "speech-to-text" : "text-to-speech"} model` : "the external server is unreachable");
  };

  const check = async (kind: Kind): Promise<EngineCheck> => {
    const resolved = await resolve(kind, new AbortController().signal);
    return resolved.ok ? { ready: true } : { ready: false, reason: resolved.reason };
  };

  const sttBaseTimeoutMs = options.sttBaseTimeoutMs ?? STT_BASE_TIMEOUT_MS;
  const ttsTimeoutMs = options.ttsTimeoutMs ?? TTS_TIMEOUT_MS;

  return {
    stt: {
      id: "external",
      backend: "external",
      remote: true,
      check: () => check("stt"),
      async *stream(audio, { language, signal }) {
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        for await (const chunk of audio) {
          chunks.push(chunk);
          bytes += chunk.byteLength;
        }
        const server = await ready("stt", signal);
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(Buffer.concat([wavHeader(bytes), ...chunks]))], { type: "audio/wav" }), "speech.wav");
        form.append("model", server.model);
        form.append("temperature", "0");
        form.append("response_format", "json");
        if (language !== null) form.append("language", language);
        const response = await fetchFn(`${server.base}/v1/audio/transcriptions`, {
          method: "POST",
          headers: server.headers,
          body: form,
          signal: AbortSignal.any([signal, AbortSignal.timeout(sttBaseTimeoutMs + Math.ceil((bytes / BYTES_PER_SECOND) * 1000))]),
        });
        if (!response.ok) throw new Error(`the external server answered ${String(response.status)}`);
        if ((response.headers.get("content-type") ?? "").includes("text/event-stream") && response.body !== null) {
          yield* readSseTranscript(response.body);
          return;
        }
        const body: unknown = await response.json();
        if (typeof body !== "object" || body === null || !("text" in body) || typeof body.text !== "string") {
          throw new Error("the external server sent no transcript");
        }
        yield { text: body.text, final: true };
      },
    },
    tts: {
      id: "external",
      backend: "external",
      remote: true,
      check: () => check("tts"),
      async *stream(text, { signal }) {
        const server = await ready("tts", signal);
        const voice = QWEN.test(server.model) ? "vivian" : "alloy";
        for await (const sentence of text) {
          const response = await fetchFn(`${server.base}/v1/audio/speech`, {
            method: "POST",
            headers: { ...server.headers, "Content-Type": "application/json" },
            body: JSON.stringify({ model: server.model, input: sentence, voice, language: languageName(sentence), response_format: "wav" }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(ttsTimeoutMs)]),
          });
          if (!response.ok) throw new Error(`the external server answered ${String(response.status)}`);
          const file = Buffer.from(await response.arrayBuffer());
          if (file.length < 2) throw new Error("the external server sent no speech audio");
          if (file.length >= 12 && file.toString("ascii", 0, 4) === "RIFF" && file.toString("ascii", 8, 12) === "WAVE") {
            yield readWav(file);
          } else {
            yield { audio: new Uint8Array(file.buffer, file.byteOffset, file.length - (file.length % 2)), rate: PCM_RATE };
          }
        }
      },
    },
  };
}

function pickModel(kind: Kind, ids: readonly string[]): string | undefined {
  if (kind === "stt") return ids.find((id) => STT_HINT.test(id)) ?? ids.find((id) => !TTS_HINT.test(id));
  return ids.find((id) => TTS_HINT.test(id)) ?? ids.find((id) => !STT_HINT.test(id));
}

function languageName(sentence: string): "Korean" | "Japanese" | "English" {
  const language = sentenceLanguage(sentence);
  return language === "ko" ? "Korean" : language === "ja" ? "Japanese" : "English";
}

function modelIds(body: unknown): string[] {
  if (typeof body !== "object" || body === null || !("data" in body) || !Array.isArray(body.data)) return [];
  return (body.data as unknown[]).flatMap((item) =>
    typeof item === "object" && item !== null && "id" in item && typeof item.id === "string" && item.id.length > 0 ? [item.id] : [],
  );
}

async function* readSseTranscript(body: ReadableStream<Uint8Array>): AsyncIterable<SttChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let partial = "";
  let ended = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split = buffer.indexOf("\n");
      while (split !== -1) {
        const line = buffer.slice(0, split).trim();
        buffer = buffer.slice(split + 1);
        split = buffer.indexOf("\n");
        if (!line.startsWith("data:")) continue;
        const chunk = ssePayload(line.slice("data:".length).trim());
        if (chunk === undefined) continue;
        if (chunk.final) {
          ended = true;
          yield chunk;
        } else {
          partial += chunk.text;
          yield { text: partial, final: false };
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (!ended) yield { text: partial, final: true };
}

function ssePayload(payload: string): SttChunk | undefined {
  if (payload === "" || payload === "[DONE]") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.type === "transcript.text.done" && typeof record.text === "string") return { text: record.text, final: true };
  if (typeof record.delta === "string") return { text: record.delta, final: false };
  if (typeof record.text === "string") return { text: record.text, final: record.type !== "transcript.text.delta" };
  return undefined;
}
