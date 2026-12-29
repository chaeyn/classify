const RATE = 16_000;
const WINDOW = RATE / 5;
const MIN_SEGMENT = 15 * RATE;
const MAX_SEGMENT = 35 * RATE;
const FORCED_LO = 20 * RATE;
const SILENCE_RMS = 0.01;
const MIN_SILENCE_RMS = 0.0005;
const SILENCE_PEAK_RATIO = 0.05;
const TRIM_FRAME = RATE / 50;
const TRIM_PAD = RATE / 5;
const PEEK_MAX_SECONDS = 12;

interface SegmenterOptions {
  readonly minSeconds?: number;
  readonly maxSeconds?: number;
  readonly silenceRms?: number;
}

function concat(left: Int16Array, right: Int16Array): Int16Array {
  const joined = new Int16Array(left.length + right.length);
  joined.set(left);
  joined.set(right, left.length);
  return joined;
}

function bytesToSamples(pcm: Uint8Array, carry: number | null): { samples: Int16Array; carry: number | null } {
  const offset = carry === null ? 0 : 1;
  const length = Math.floor((pcm.byteLength + offset) / 2);
  const samples = new Int16Array(length);
  let at = 0;
  if (carry !== null && pcm.byteLength > 0) {
    samples[0] = (carry | ((pcm[0] ?? 0) << 8)) << 16 >> 16;
    at = 1;
  }
  for (let i = at; i < length; i++) {
    const low = pcm[i * 2 - offset] ?? 0;
    const high = pcm[i * 2 - offset + 1] ?? 0;
    samples[i] = (low | (high << 8)) << 16 >> 16;
  }
  const used = offset + (length - offset) * 2;
  const rest = pcm.byteLength - used;
  return { samples, carry: rest === 1 ? (pcm[pcm.byteLength - 1] ?? 0) : null };
}

function samplesToBytes(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i] ?? 0, true);
  return bytes;
}

function silenceThreshold(samples: Int16Array, silenceRms: number): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i] ?? 0) / 32768);
  return Math.min(silenceRms, Math.max(peak * SILENCE_PEAK_RATIO, MIN_SILENCE_RMS));
}

function trimSilence(samples: Int16Array, silenceRms: number): Int16Array {
  if (samples.length === 0) return samples;
  const threshold = silenceThreshold(samples, silenceRms);
  const frames = Math.ceil(samples.length / TRIM_FRAME);
  const voiced: number[] = [];
  for (let frame = 0; frame < frames; frame++) {
    let energy = 0;
    const start = frame * TRIM_FRAME;
    const end = Math.min(start + TRIM_FRAME, samples.length);
    for (let i = start; i < end; i++) energy += ((samples[i] ?? 0) / 32768) ** 2;
    if (Math.sqrt(energy / (end - start)) >= threshold) voiced.push(frame);
  }
  const first = voiced[0];
  const last = voiced.at(-1);
  if (first === undefined || last === undefined) return new Int16Array(0);
  const pad = Math.ceil(TRIM_PAD / TRIM_FRAME);
  const start = Math.max(0, (first - pad) * TRIM_FRAME);
  const end = Math.min(samples.length, (last + pad + 1) * TRIM_FRAME);
  return samples.slice(start, end);
}

export class PcmSegmenter {
  readonly #min: number;
  readonly #max: number;
  readonly #silence: number;
  #pending: Int16Array = new Int16Array(0);
  #carry: number | null = null;

  constructor(options: SegmenterOptions = {}) {
    this.#min = Math.max(1, Math.round((options.minSeconds ?? MIN_SEGMENT / RATE) * RATE));
    this.#max = Math.max(this.#min + 1, Math.round((options.maxSeconds ?? MAX_SEGMENT / RATE) * RATE));
    this.#silence = options.silenceRms ?? SILENCE_RMS;
  }

  push(pcm: Uint8Array): Uint8Array[] {
    if (pcm.byteLength > 0) {
      const { samples, carry } = bytesToSamples(pcm, this.#carry);
      this.#pending = concat(this.#pending, samples);
      this.#carry = carry;
    }
    return this.#cut(false);
  }

  finish(): Uint8Array[] {
    return this.#cut(true);
  }

  peek(options: { readonly maxSeconds?: number } = {}): Uint8Array {
    const maxSamples = Math.round((options.maxSeconds ?? PEEK_MAX_SECONDS) * RATE);
    if (!(maxSamples > 0) || this.#pending.length === 0) return new Uint8Array(0);
    const recent = this.#pending.length > maxSamples ? this.#pending.slice(this.#pending.length - maxSamples) : this.#pending;
    const trimmed = trimSilence(recent, this.#silence);
    return trimmed.length === 0 ? new Uint8Array(0) : samplesToBytes(trimmed);
  }

  #quietCut(): number | null {
    const samples = this.#pending.length;
    const lo = Math.max(0, this.#min - Math.floor(WINDOW / 2));
    const hi = samples - WINDOW;
    if (hi < lo) return null;
    let energy = 0;
    for (let i = lo; i < lo + WINDOW; i++) energy += ((this.#pending[i] ?? 0) / 32768) ** 2;
    const limit = silenceThreshold(this.#pending, this.#silence) ** 2 * WINDOW;
    if (energy < limit) return lo + WINDOW / 2;
    for (let start = lo + 1; start <= hi; start++) {
      energy += ((this.#pending[start + WINDOW - 1] ?? 0) / 32768) ** 2 - ((this.#pending[start - 1] ?? 0) / 32768) ** 2;
      if (energy < limit) return start + WINDOW / 2;
    }
    return null;
  }

  #forcedCut(): number {
    const hi = this.#max;
    const lo = Math.max(0, Math.min(FORCED_LO, hi - WINDOW));
    if (hi - lo < WINDOW) return Math.max(1, hi);
    let energy = 0;
    for (let i = lo; i < lo + WINDOW; i++) energy += ((this.#pending[i] ?? 0) / 32768) ** 2;
    let best = energy;
    let quietest = lo;
    for (let start = lo + 1; start + WINDOW <= hi; start++) {
      energy += ((this.#pending[start + WINDOW - 1] ?? 0) / 32768) ** 2 - ((this.#pending[start - 1] ?? 0) / 32768) ** 2;
      if (energy < best) {
        best = energy;
        quietest = start;
      }
    }
    return quietest + WINDOW / 2;
  }

  #cut(final: boolean): Uint8Array[] {
    const out: Uint8Array[] = [];
    while (this.#pending.length >= this.#min) {
      const cut = this.#pending.length > this.#max ? this.#forcedCut() : this.#quietCut();
      if (cut === null) break;
      const trimmed = trimSilence(this.#pending.slice(0, cut), this.#silence);
      this.#pending = this.#pending.slice(cut);
      if (trimmed.length > 0) out.push(samplesToBytes(trimmed));
    }
    if (final && this.#pending.length > 0) {
      const trimmed = trimSilence(this.#pending, this.#silence);
      this.#pending = new Int16Array(0);
      if (trimmed.length > 0) out.push(samplesToBytes(trimmed));
    }
    return out;
  }
}