import { randomUUID } from "node:crypto";
import {
  VOICE_SAMPLE_RATE,
  VOICE_SESSION_MAX_BYTES,
  VOICE_TTS_READ_MAX_BYTES,
  type SttPartial,
  type TtsPiece,
  type VoiceInstallTarget,
  type VoiceStatus,
} from "@chaeyn/classify-protocol";
import type { AccountLog } from "../accounts/accounts.js";
import { MethodError } from "../protocol/errors.js";
import {
  engineStates,
  noEngineError,
  readyEngines,
  speak,
  survey,
  transcribe,
  type SttEngine,
  type Transcript,
  type TtsEngine,
} from "./registry.js";
import { PcmSegmenter } from "./segment.js";
import { speakableSentences } from "./speakable.js";

export const VOICE_IDLE_MS = 30_000;
export const INTERIM_MIN_NEW_SECONDS = 1;
export const INTERIM_MAX_WINDOW_SECONDS = 12;
export const INTERIM_MIN_SPEECH_SECONDS = 0.2;

const INTERIM_MIN_NEW_BYTES = INTERIM_MIN_NEW_SECONDS * VOICE_SAMPLE_RATE * 2;
const INTERIM_MIN_SPEECH_BYTES = INTERIM_MIN_SPEECH_SECONDS * VOICE_SAMPLE_RATE * 2;

export type After = (ms: number, run: () => void) => () => void;

interface VoiceOptions {
  readonly stt: readonly SttEngine[];
  readonly tts?: readonly TtsEngine[];
  readonly chosen?: () => ReadonlySet<string>;
  readonly settings?: () => Promise<Omit<VoiceStatus, "stt" | "tts">>;
  readonly install?: (target: VoiceInstallTarget) => void;
  readonly onPartial?: (connection: object, partial: SttPartial) => void;
  readonly after?: After;
  readonly log?: AccountLog;
}

export interface Voice {
  status(): Promise<VoiceStatus>;
  install(target: VoiceInstallTarget): Promise<VoiceStatus>;
  open(connection: object, language: string | null): Promise<{ session: string }>;
  push(connection: object, session: string, audio: Uint8Array): void;
  close(connection: object, session: string): Promise<Transcript>;
  cancel(connection: object, session: string): void;
  speakOpen(connection: object, text: string): Promise<{ session: string }>;
  speakRead(connection: object, session: string): Promise<TtsPiece>;
  speakCancel(connection: object, session: string): void;
  drop(connection: object): void;
}

interface Speaking {
  readonly id: string;
  readonly sentences: readonly string[];
  readonly abort: AbortController;
  next: number;
  waiting: Uint8Array;
  rate: number;
  reading: boolean;
  stopIdle: () => void;
}

interface LiveDecode {
  readonly engine: SttEngine;
  readonly segmenter: PcmSegmenter;
  readonly release: () => void;
  queue: Promise<void>;
  readonly texts: string[];
  failure: Error | undefined;
  interim: string;
  generation: number;
  segmentPending: number;
  interimInFlight: boolean;
  pushedBytes: number;
  lastInterimBytes: number;
}

interface LiveSession {
  readonly id: string;
  readonly language: string | null;
  readonly chunks: Uint8Array[];
  readonly abort: AbortController;
  bytes: number;
  state: "open" | "transcribing";
  stopIdle: () => void;
  live: LiveDecode | null;
}

type Live = LiveSession;

const cancelled = (session: Live): boolean => session.abort.signal.aborted;
const isOpen = (session: Live): boolean => session.state === "open";

const joinNonEmpty = (parts: readonly string[]): string => parts.filter((part) => part.length > 0).join(" ");

const realAfter: After = (ms, run) => {
  const timer = setTimeout(run, ms);
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
};

export function createVoice(options: VoiceOptions): Voice {
  const chosen = options.chosen ?? (() => new Set<string>());
  const tts = options.tts ?? [];
  const after = options.after ?? realAfter;
  const live = new Map<object, Live>();
  const speaking = new Map<object, Speaking>();

  const stopSpeaking = (connection: object): void => {
    const session = speaking.get(connection);
    if (session === undefined) return;
    speaking.delete(connection);
    session.stopIdle();
    session.abort.abort();
  };

  const speakingIdle = (connection: object, id: string): (() => void) =>
    after(VOICE_IDLE_MS, () => {
      if (speaking.get(connection)?.id === id) stopSpeaking(connection);
    });

  const readyTts = async (): Promise<readonly TtsEngine[]> => {
    const surveyed = await survey(tts, chosen());
    const engines = readyEngines(surveyed);
    if (engines.length === 0) throw noEngineError(surveyed, "text-to-speech");
    return engines;
  };

  const fill = async (session: Speaking): Promise<void> => {
    while (session.waiting.byteLength === 0 && session.next < session.sentences.length) {
      const engines = await readyTts();
      const sentence = session.sentences[session.next] ?? "";
      const chunks = await speak(engines, sentence, { signal: session.abort.signal }, options.log);
      if (session.abort.signal.aborted) throw new MethodError("conflict", "the voice session was cancelled");
      session.next += 1;
      const rates = new Set(chunks.map((chunk) => chunk.rate));
      if (rates.size > 1) throw new MethodError("internal", "the engine changed its sample rate inside a sentence");
      const rate = chunks[0]?.rate;
      if (rate !== undefined) session.rate = rate;
      session.waiting = Buffer.concat(chunks.map((chunk) => chunk.audio));
    }
  };

  const end = (connection: object): void => {
    const session = live.get(connection);
    if (session === undefined) return;
    live.delete(connection);
    session.stopIdle();
    session.abort.abort();
    session.live?.release();
  };

  const idle = (connection: object, id: string): (() => void) =>
    after(VOICE_IDLE_MS, () => {
      if (live.get(connection)?.id === id) end(connection);
    });

  const owned = (connection: object, id: string): Live => {
    const session = live.get(connection);
    if (session?.id !== id) throw new MethodError("not_found", `no voice session ${id} on this connection`);
    return session;
  };

  const openSession = (connection: object, id: string): Live => {
    const session = owned(connection, id);
    if (session.state !== "open") throw new MethodError("conflict", "the voice session is transcribing");
    return session;
  };

  const scheduleInterim = (connection: object, session: Live, decode: LiveDecode): void => {
    if (!isOpen(session) || cancelled(session) || live.get(connection) !== session) return;
    if (decode.failure !== undefined || decode.segmentPending > 0 || decode.interimInFlight) return;
    if (decode.pushedBytes - decode.lastInterimBytes < INTERIM_MIN_NEW_BYTES) return;
    const pcm = decode.segmenter.peek({ maxSeconds: INTERIM_MAX_WINDOW_SECONDS });
    if (pcm.byteLength < INTERIM_MIN_SPEECH_BYTES || pcm.byteLength === 0) return;
    decode.lastInterimBytes = decode.pushedBytes;
    decode.interimInFlight = true;
    const generation = decode.generation;
    const started = performance.now();
    decode.queue = decode.queue.then(async () => {
      try {
        if (decode.failure !== undefined || cancelled(session) || !isOpen(session)) return;
        if (generation !== decode.generation || live.get(connection) !== session) return;
        const result = await transcribe(
          [decode.engine],
          [pcm],
          { language: session.language, signal: session.abort.signal },
        );
        if (cancelled(session) || !isOpen(session) || generation !== decode.generation || live.get(connection) !== session) return;
        decode.interim = result.text.trim();
        const text = joinNonEmpty([decode.texts.join(" "), decode.interim]);
        if (text.length > 0) options.onPartial?.(connection, { session: session.id, text, engine: decode.engine.id });
      } catch {
        decode.interim = "";
        options.log?.("info", "voice-stt", {
          engine: decode.engine.id,
          ms: String(Math.round(performance.now() - started)),
          outcome: cancelled(session) ? "cancelled" : "interim_failed",
        });
      } finally {
        decode.interimInFlight = false;
        scheduleInterim(connection, session, decode);
      }
    });
  };

  const enqueue = (connection: object, session: Live, decode: LiveDecode, segment: Uint8Array): void => {
    decode.segmentPending += 1;
    decode.queue = decode.queue.then(async () => {
      try {
        if (decode.failure !== undefined || cancelled(session)) return;
        try {
          const result = await transcribe(
            [decode.engine],
            [segment],
            { language: session.language, signal: session.abort.signal },
            options.log,
          );
          const text = result.text.trim();
          if (cancelled(session)) return;
          decode.interim = "";
          if (text.length === 0) return;
          decode.texts.push(text);
          options.onPartial?.(connection, { session: session.id, text: decode.texts.join(" "), engine: decode.engine.id });
        } catch (error) {
          decode.failure ??= error instanceof Error ? error : new Error(String(error));
        }
      } finally {
        decode.segmentPending -= 1;
      }
    });
  };

  return {
    async status() {
      const picked = chosen();
      const [stt, speech, settings] = await Promise.all([
        survey(options.stt, picked),
        survey(tts, picked),
        options.settings?.() ?? Promise.resolve({ gpuServer: null }),
      ]);
      return { stt: engineStates(stt), tts: engineStates(speech), ...settings };
    },

    install(target) {
      options.install?.(target);
      return this.status();
    },

    async open(connection, language) {
      const surveyed = await survey(options.stt, chosen());
      const engines = readyEngines(surveyed);
      const first = engines[0];
      if (first === undefined) throw noEngineError(surveyed);
      end(connection);
      const id = `stt-${randomUUID()}`;
      const session: Live = {
        id,
        language,
        chunks: [],
        abort: new AbortController(),
        bytes: 0,
        state: "open",
        stopIdle: () => undefined,
        live: null,
      };
      if (first.live === true && first.warm !== undefined) {
        const warm = first.warm();
        session.live = {
          engine: first,
          segmenter: new PcmSegmenter(),
          release: () => {
            warm.release();
          },
          queue: Promise.resolve(),
          texts: [],
          failure: undefined,
          interim: "",
          generation: 0,
          segmentPending: 0,
          interimInFlight: false,
          pushedBytes: 0,
          lastInterimBytes: 0,
        };
        void warm.ready.catch(() => undefined);
      }
      live.set(connection, session);
      session.stopIdle = idle(connection, id);
      return { session: id };
    },

    push(connection, id, audio) {
      const session = openSession(connection, id);
      if (session.bytes + audio.byteLength > VOICE_SESSION_MAX_BYTES) {
        throw new MethodError("conflict", "a voice session holds at most 5 minutes of audio");
      }
      session.chunks.push(audio);
      session.bytes += audio.byteLength;
      const decode = session.live;
      if (decode !== null) {
        decode.pushedBytes += audio.byteLength;
        const segments = decode.segmenter.push(audio);
        if (segments.length > 0) {
          decode.generation += 1;
          for (const segment of segments) enqueue(connection, session, decode, segment);
        }
        scheduleInterim(connection, session, decode);
      }
      session.stopIdle();
      session.stopIdle = idle(connection, id);
    },

    async close(connection, id) {
      const session = openSession(connection, id);
      session.stopIdle();
      session.state = "transcribing";
      const decode = session.live;
      if (decode !== null) decode.generation += 1;
      try {
        const surveyed = await survey(options.stt, chosen());
        const engines = readyEngines(surveyed);
        const first = engines[0];
        if (first === undefined) throw noEngineError(surveyed);
        if (cancelled(session)) throw new MethodError("conflict", "the voice session was cancelled");
        if (session.bytes === 0) return { text: "", engine: first.id };
        if (decode !== null) {
          for (const segment of decode.segmenter.finish()) enqueue(connection, session, decode, segment);
          await decode.queue;
          if (cancelled(session)) throw new MethodError("conflict", "the voice session was cancelled");
          if (decode.failure !== undefined) {
            const remaining = engines.filter((engine) => engine.id !== decode.engine.id);
            if (remaining.length === 0) throw decode.failure;
            return await transcribe(
              remaining,
              session.chunks,
              { language: session.language, signal: session.abort.signal },
              options.log,
              options.onPartial === undefined
                ? undefined
                : (partial) => {
                    if (!session.abort.signal.aborted) {
                      options.onPartial?.(connection, { session: id, text: partial.text, engine: partial.engine });
                    }
                  },
            );
          }
          return { text: decode.texts.join(" ").trim(), engine: decode.engine.id };
        }
        return await transcribe(
          engines,
          session.chunks,
          { language: session.language, signal: session.abort.signal },
          options.log,
          options.onPartial === undefined
            ? undefined
            : (partial) => {
                if (!session.abort.signal.aborted) {
                  options.onPartial?.(connection, { session: id, text: partial.text, engine: partial.engine });
                }
              },
        );
      } finally {
        decode?.release();
        if (live.get(connection) === session) live.delete(connection);
      }
    },

    cancel(connection, id) {
      if (live.get(connection)?.id === id) end(connection);
    },

    async speakOpen(connection, text) {
      const sentences = speakableSentences(text);
      if (sentences.length === 0) throw new MethodError("invalid_params", "the text has nothing to read aloud");
      await readyTts();
      stopSpeaking(connection);
      const id = `tts-${randomUUID()}`;
      speaking.set(connection, {
        id,
        sentences,
        abort: new AbortController(),
        next: 0,
        waiting: new Uint8Array(0),
        rate: VOICE_SAMPLE_RATE,
        reading: false,
        stopIdle: speakingIdle(connection, id),
      });
      return { session: id };
    },

    async speakRead(connection, id) {
      const session = speaking.get(connection);
      if (session?.id !== id) throw new MethodError("not_found", `no speech session ${id} on this connection`);
      if (session.reading) throw new MethodError("conflict", "the speech session is already reading");
      session.reading = true;
      session.stopIdle();
      try {
        await fill(session);
      } catch (error) {
        if (speaking.get(connection) === session) stopSpeaking(connection);
        throw error;
      } finally {
        session.reading = false;
      }
      const piece = session.waiting.subarray(0, VOICE_TTS_READ_MAX_BYTES);
      session.waiting = session.waiting.subarray(piece.byteLength);
      const done = session.waiting.byteLength === 0 && session.next >= session.sentences.length;
      if (speaking.get(connection) === session) {
        if (done) speaking.delete(connection);
        else session.stopIdle = speakingIdle(connection, id);
      }
      return { audio: Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength).toString("base64"), rate: session.rate, done };
    },

    speakCancel(connection, id) {
      if (speaking.get(connection)?.id === id) stopSpeaking(connection);
    },

    drop(connection) {
      end(connection);
      stopSpeaking(connection);
    },
  };
}
