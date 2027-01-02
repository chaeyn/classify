export type VoiceCallVadMode = 'listen' | 'barge-in';

export type VoiceCallVadConfig = {
  readonly sampleRate: number;
  readonly frameMs: number;
  readonly preRollMs: number;
  readonly minSpeechMs: number;
  readonly endSilenceMs: number;
  readonly maxUtteranceMs: number;
  readonly bargeInMinSpeechMs: number;
  readonly noiseFloorInitial: number;
  readonly noiseFloorMin: number;
  readonly noiseFloorMax: number;
  readonly noiseAdaptUp: number;
  readonly noiseAdaptDown: number;
  readonly speechMargin: number;
  readonly speechThresholdMin: number;
  readonly bargeInMargin: number;
  readonly bargeInThresholdMin: number;
  readonly candidateGapMs: number;
};

export const VOICE_CALL_VAD_DEFAULTS: VoiceCallVadConfig = {
  sampleRate: 16_000,
  frameMs: 20,
  preRollMs: 300,
  minSpeechMs: 240,
  endSilenceMs: 700,
  maxUtteranceMs: 30_000,
  bargeInMinSpeechMs: 360,
  noiseFloorInitial: 0.005,
  noiseFloorMin: 0.0005,
  noiseFloorMax: 0.02,
  noiseAdaptUp: 0.02,
  noiseAdaptDown: 0.1,
  speechMargin: 3,
  speechThresholdMin: 0.012,
  bargeInMargin: 4,
  bargeInThresholdMin: 0.05,
  candidateGapMs: 60,
};

export type VoiceCallVadEvent =
  | { readonly type: 'start'; readonly audio: Uint8Array; readonly mode: VoiceCallVadMode }
  | { readonly type: 'audio'; readonly audio: Uint8Array }
  | { readonly type: 'end'; readonly durationMs: number; readonly speechMs: number };

export type VoiceCallVad = {
  readonly mode: VoiceCallVadMode;
  push(pcm: Uint8Array): VoiceCallVadEvent[];
  setMode(mode: VoiceCallVadMode): void;
  reset(): void;
};

function frameRms(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.byteLength / 2;
  let sum = 0;
  for (let index = 0; index < count; index += 1) {
    const sample = view.getInt16(index * 2, true) / 0x8000;
    sum += sample * sample;
  }
  return Math.sqrt(sum / count);
}

function concatFrames(frames: readonly Uint8Array[]): Uint8Array {
  const size = frames.reduce((sum, frame) => sum + frame.byteLength, 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const frame of frames) {
    out.set(frame, at);
    at += frame.byteLength;
  }
  return out;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function createVoiceCallVad(overrides: Partial<VoiceCallVadConfig> = {}): VoiceCallVad {
  const config: VoiceCallVadConfig = { ...VOICE_CALL_VAD_DEFAULTS, ...overrides };
  const frameSamples = Math.max(1, Math.round((config.sampleRate * config.frameMs) / 1_000));
  const frameBytes = frameSamples * 2;
  const preRollFrames = Math.max(1, Math.ceil(config.preRollMs / config.frameMs));
  const gapFrameLimit = Math.max(0, Math.floor(config.candidateGapMs / config.frameMs));
  const endSilenceFrames = Math.max(1, Math.ceil(config.endSilenceMs / config.frameMs));
  const maxUtteranceFrames = Math.max(1, Math.floor(config.maxUtteranceMs / config.frameMs));

  let mode: VoiceCallVadMode = 'listen';
  let noiseFloor = config.noiseFloorInitial;
  let phase: 'silence' | 'speech' = 'silence';
  let preRoll: Uint8Array[] = [];
  let candidate: Uint8Array[] = [];
  let candidatePreRoll: Uint8Array[] = [];
  let candidateVoicedFrames = 0;
  let candidateGapFrames = 0;
  let utteranceFrames = 0;
  let utteranceSpeechFrames = 0;
  let silenceFrames = 0;
  let carry: Uint8Array | null = null;

  const minSpeechFrames = () =>
    Math.max(
      1,
      Math.ceil(
        (mode === 'barge-in' ? config.bargeInMinSpeechMs : config.minSpeechMs) / config.frameMs,
      ),
    );

  const threshold = () => {
    const margin = mode === 'barge-in' ? config.bargeInMargin : config.speechMargin;
    const floor = mode === 'barge-in' ? config.bargeInThresholdMin : config.speechThresholdMin;
    return Math.max(floor, noiseFloor * margin);
  };

  const clearUtterance = () => {
    phase = 'silence';
    preRoll = [];
    candidate = [];
    candidatePreRoll = [];
    candidateVoicedFrames = 0;
    candidateGapFrames = 0;
    utteranceFrames = 0;
    utteranceSpeechFrames = 0;
    silenceFrames = 0;
  };

  const pushFrame = (frame: Uint8Array, events: VoiceCallVadEvent[]) => {
    const rms = frameRms(frame);
    const voiced = rms >= threshold();
    if (phase === 'silence') {
      if (voiced) {
        if (candidate.length === 0) candidatePreRoll = preRoll.slice();
        candidate.push(frame);
        candidateVoicedFrames += 1;
        candidateGapFrames = 0;
        preRoll.push(frame);
        if (preRoll.length > preRollFrames) preRoll.shift();
        if (candidateVoicedFrames >= minSpeechFrames()) {
          events.push({
            type: 'start',
            audio: concatFrames([...candidatePreRoll, ...candidate]),
            mode,
          });
          phase = 'speech';
          utteranceFrames = candidatePreRoll.length + candidate.length;
          utteranceSpeechFrames = candidateVoicedFrames;
          silenceFrames = 0;
          preRoll = [];
          candidate = [];
          candidatePreRoll = [];
          candidateVoicedFrames = 0;
          candidateGapFrames = 0;
        }
        return;
      }
      noiseFloor +=
        (rms - noiseFloor) * (rms < noiseFloor ? config.noiseAdaptDown : config.noiseAdaptUp);
      noiseFloor = clamp(noiseFloor, config.noiseFloorMin, config.noiseFloorMax);
      if (candidate.length > 0) {
        candidate.push(frame);
        candidateGapFrames += 1;
        if (candidateGapFrames > gapFrameLimit) {
          candidate = [];
          candidatePreRoll = [];
          candidateVoicedFrames = 0;
          candidateGapFrames = 0;
        }
      }
      preRoll.push(frame);
      if (preRoll.length > preRollFrames) preRoll.shift();
      return;
    }
    utteranceFrames += 1;
    if (voiced) {
      utteranceSpeechFrames += 1;
      silenceFrames = 0;
    } else {
      silenceFrames += 1;
    }
    events.push({ type: 'audio', audio: frame });
    if (silenceFrames >= endSilenceFrames || utteranceFrames >= maxUtteranceFrames) {
      events.push({
        type: 'end',
        durationMs: utteranceFrames * config.frameMs,
        speechMs: utteranceSpeechFrames * config.frameMs,
      });
      clearUtterance();
    }
  };

  const process = (frame: Uint8Array): VoiceCallVadEvent[] => {
    const events: VoiceCallVadEvent[] = [];
    pushFrame(frame, events);
    return events;
  };

  return {
    get mode() {
      return mode;
    },
    push(pcm) {
      if (pcm.byteLength === 0) return [];
      const data = carry === null ? pcm : concatFrames([carry, pcm]);
      const events: VoiceCallVadEvent[] = [];
      let offset = 0;
      while (data.byteLength - offset >= frameBytes) {
        const frame = data.slice(offset, offset + frameBytes);
        offset += frameBytes;
        events.push(...process(frame));
      }
      carry = offset < data.byteLength ? data.slice(offset) : null;
      return events;
    },
    setMode(next) {
      mode = next;
    },
    reset() {
      clearUtterance();
      noiseFloor = config.noiseFloorInitial;
      carry = null;
    },
  };
}
