import { VOICE_SAMPLE_RATE } from "@chaeyn/classify-protocol";
import type { AccountLog } from "../accounts/accounts.js";
import { transcribe, type SttEngine, type SttWarm } from "./registry.js";
import { PcmSegmenter } from "./segment.js";

export const INTERIM_MIN_NEW_SECONDS = 1;
export const INTERIM_MAX_WINDOW_SECONDS = 12;
const INTERIM_MIN_SPEECH_SECONDS = 0.2;

const INTERIM_MIN_NEW_BYTES = INTERIM_MIN_NEW_SECONDS * VOICE_SAMPLE_RATE * 2;
const INTERIM_MIN_SPEECH_BYTES = INTERIM_MIN_SPEECH_SECONDS * VOICE_SAMPLE_RATE * 2;

const joinNonEmpty = (parts: readonly string[]): string => parts.filter((part) => part.length > 0).join(" ");

export type LiveSttEngine = SttEngine & { readonly live: true; warm(): SttWarm };

export function liveEngineOf(engines: readonly SttEngine[]): LiveSttEngine | null {
  const first = engines[0];
  if (first === undefined || first.live !== true || first.warm === undefined) return null;
  return first as LiveSttEngine;
}

export interface LiveDecoderOptions {
  readonly engine: SttEngine;
  readonly language: string | null;
  readonly signal: AbortSignal;
  readonly onPartial?: (text: string) => void;
  readonly log?: AccountLog | undefined;
}

export type LiveFinish =
  | { readonly ok: true; readonly text: string; readonly engine: string }
  | { readonly ok: false; readonly error: Error };

export class LiveDecoder {
  readonly engine: SttEngine;
  readonly #language: string | null;
  readonly #signal: AbortSignal;
  readonly #onPartial: ((text: string) => void) | undefined;
  readonly #log: AccountLog | undefined;
  readonly #segmenter = new PcmSegmenter();
  readonly #texts: string[] = [];
  #queue: Promise<void> = Promise.resolve();
  #failure: Error | undefined;
  #interim = "";
  #generation = 0;
  #segmentPending = 0;
  #interimInFlight = false;
  #pushedBytes = 0;
  #lastInterimBytes = 0;
  #accepting = true;

  constructor(options: LiveDecoderOptions) {
    this.engine = options.engine;
    this.#language = options.language;
    this.#signal = options.signal;
    this.#onPartial = options.onPartial;
    this.#log = options.log;
  }

  seal(): void {
    if (!this.#accepting) return;
    this.#accepting = false;
    this.#generation += 1;
  }

  push(audio: Uint8Array): void {
    if (!this.#accepting) return;
    this.#pushedBytes += audio.byteLength;
    const segments = this.#segmenter.push(audio);
    if (segments.length > 0) {
      this.#generation += 1;
      for (const segment of segments) this.#enqueue(segment);
    }
    this.#scheduleInterim();
  }

  async finish(): Promise<LiveFinish> {
    this.seal();
    for (const segment of this.#segmenter.finish()) this.#enqueue(segment);
    await this.#queue;
    if (this.#failure !== undefined) return { ok: false, error: this.#failure };
    return { ok: true, text: this.#texts.join(" ").trim(), engine: this.engine.id };
  }

  #cancelled(): boolean {
    return this.#signal.aborted;
  }

  #isAccepting(): boolean {
    return this.#accepting;
  }

  #scheduleInterim(): void {
    if (!this.#accepting || this.#cancelled()) return;
    if (this.#failure !== undefined || this.#segmentPending > 0 || this.#interimInFlight) return;
    if (this.#pushedBytes - this.#lastInterimBytes < INTERIM_MIN_NEW_BYTES) return;
    const pcm = this.#segmenter.peek({ maxSeconds: INTERIM_MAX_WINDOW_SECONDS });
    if (pcm.byteLength < INTERIM_MIN_SPEECH_BYTES) return;
    this.#lastInterimBytes = this.#pushedBytes;
    this.#interimInFlight = true;
    const generation = this.#generation;
    const started = performance.now();
    this.#queue = this.#queue.then(async () => {
      try {
        if (this.#failure !== undefined || this.#cancelled() || !this.#isAccepting()) return;
        if (generation !== this.#generation) return;
        const result = await transcribe([this.engine], [pcm], { language: this.#language, signal: this.#signal });
        if (this.#cancelled() || !this.#isAccepting() || generation !== this.#generation) return;
        this.#interim = result.text.trim();
        const text = joinNonEmpty([this.#texts.join(" "), this.#interim]);
        if (text.length > 0) this.#onPartial?.(text);
      } catch {
        this.#interim = "";
        this.#log?.("info", "voice-stt", {
          engine: this.engine.id,
          ms: String(Math.round(performance.now() - started)),
          outcome: this.#cancelled() ? "cancelled" : "interim_failed",
        });
      } finally {
        this.#interimInFlight = false;
        this.#scheduleInterim();
      }
    });
  }

  #enqueue(segment: Uint8Array): void {
    this.#segmentPending += 1;
    this.#queue = this.#queue.then(async () => {
      try {
        if (this.#failure !== undefined || this.#cancelled()) return;
        try {
          const result = await transcribe(
            [this.engine],
            [segment],
            { language: this.#language, signal: this.#signal },
            this.#log,
          );
          const text = result.text.trim();
          if (this.#cancelled()) return;
          this.#interim = "";
          if (text.length === 0) return;
          this.#texts.push(text);
          this.#onPartial?.(this.#texts.join(" "));
        } catch (error) {
          this.#failure ??= error instanceof Error ? error : new Error(String(error));
        }
      } finally {
        this.#segmentPending -= 1;
      }
    });
  }
}
