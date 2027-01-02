import { id, timestamp, VOICE_PUSH_MAX_BYTES, VOICE_SAMPLE_RATE, VOICE_SESSION_MAX_BYTES, VOICE_TRANSCRIPT_MAX, voiceLanguage } from "./model.js";
import { boolean, integer, nullable, object, oneOf, parse, string, tagged, type Infer, type Issue, type Parsed } from "./schema.js";

export const VOICE_CALL_PATH_PREFIX = "/voice/call/";
export const VOICE_CALL_SAMPLE_RATE = VOICE_SAMPLE_RATE;
export const VOICE_CALL_AUDIO_MAX_BYTES = VOICE_PUSH_MAX_BYTES;
export const VOICE_CALL_HEADER_BYTES = 9;
export const VOICE_CALL_MAX_FRAME_BYTES = VOICE_CALL_HEADER_BYTES + VOICE_CALL_AUDIO_MAX_BYTES;
export const VOICE_CALL_WS_MAX_PAYLOAD = 262_144;
export const VOICE_CALL_CONTROL_MAX_BYTES = 4_096;
export const VOICE_CALL_TURN_AUDIO_MAX_BYTES = VOICE_SESSION_MAX_BYTES;
export const VOICE_CALL_SEND_HIGH_WATER_BYTES = 1_048_576;
export const VOICE_CALL_MIN_RATE = 8_000;
export const VOICE_CALL_MAX_RATE = 192_000;

export const VOICE_CALL_AUDIO_KINDS = [1, 2] as const;
export type VoiceCallAudioKind = (typeof VOICE_CALL_AUDIO_KINDS)[number];
export const VOICE_CALL_AUDIO_KIND_MICROPHONE = 1;
export const VOICE_CALL_AUDIO_KIND_SPEECH = 2;

export const VOICE_CALL_MIN_TURN = 0;
export const VOICE_CALL_MAX_TURN = 0xffff_ffff;
export const voiceCallTurn = integer({ min: VOICE_CALL_MIN_TURN, max: VOICE_CALL_MAX_TURN });

export const VOICE_CALL_PHASES = ["listening", "thinking", "speaking", "working"] as const;
export type VoiceCallPhase = (typeof VOICE_CALL_PHASES)[number];

export const VOICE_CALL_WAITING_FOR = ["approval", "choice", "draft"] as const;
export type VoiceCallWaitingFor = (typeof VOICE_CALL_WAITING_FOR)[number];

export const VOICE_CALL_ERROR_CODES = ["no_stt", "no_tts", "stt_failed", "tts_failed", "model_failed", "failed"] as const;
export type VoiceCallErrorCode = (typeof VOICE_CALL_ERROR_CODES)[number];

export const VOICE_CALL_MODES = ["default", "duplex"] as const;
export type VoiceCallMode = (typeof VOICE_CALL_MODES)[number];
export const voiceCallMode = oneOf(VOICE_CALL_MODES);

export const VOICE_CALL_DUPLEX_SPEECH_RATE = 24_000;
export const VOICE_CALL_DUPLEX_FRAME_SAMPLES = 3_200;
export const VOICE_CALL_DUPLEX_FRAME_MS = 133;
export const VOICE_CALL_DUPLEX_LOOKBACK_MAX_MS = 2_000;
export const VOICE_CALL_DUPLEX_LOOKBACK_DEFAULT_MS = 1_000;
export const voiceCallLookbackMs = integer({ min: 0, max: VOICE_CALL_DUPLEX_LOOKBACK_MAX_MS });
export const VOICE_CALL_DUPLEX_QUIET_GAP_FRAMES = 2;
export const VOICE_CALL_DUPLEX_SETTLE_FRAMES = 5;
export const VOICE_CALL_DUPLEX_QUIET_RMS = 200;

export const VOICE_CALL_DUPLEX_PREPARE_PHASES = ["checking", "acquiring", "loading", "ready", "failed"] as const;
export const VOICE_CALL_DUPLEX_REASONS = [
  "not_configured",
  "not_installed",
  "disabled",
  "release_failed",
  "busy",
  "starting",
  "health_failed",
  "start_failed",
  "runtime_failed",
] as const;

export const voiceCallDuplexReason = string({ min: 1, max: 64 });
export const voiceCallDuplexMessage = string({ min: 1, max: 500 });
export const voiceCallPreparePhase = string({ min: 1, max: 32 });

export const voiceCallDuplexStatusParams = object({});

export const voiceCallDuplexStatusResult = object({
  available: boolean,
  reason: nullable(voiceCallDuplexReason),
  message: nullable(voiceCallDuplexMessage),
});
export type VoiceCallDuplexStatusResult = Infer<typeof voiceCallDuplexStatusResult>;

export const voiceCallId = id;
export const voiceCallTicket = string({ min: 1, max: 128, pattern: /^[A-Za-z0-9_-]+$/, message: "must be a base64url ticket" });
export const voiceCallPath = string({ min: 1, max: 256, pattern: /^\/voice\/call\/[A-Za-z0-9_-]+$/, message: "must be /voice/call/<ticket>" });

export const voiceCallOpenParams = object(
  { conversation: id, language: nullable(voiceLanguage) },
  { mode: voiceCallMode },
);
export type VoiceCallOpenParams = Infer<typeof voiceCallOpenParams>;

export const voiceCallOpenResult = object({
  call: voiceCallId,
  ticket: voiceCallTicket,
  path: voiceCallPath,
  expiresAt: timestamp,
});
export type VoiceCallOpenResult = Infer<typeof voiceCallOpenResult>;

export const voiceCallInterruptParams = object({ call: voiceCallId, turn: voiceCallTurn });
export type VoiceCallInterruptParams = Infer<typeof voiceCallInterruptParams>;

export const voiceCallCloseParams = object({ call: voiceCallId });
export type VoiceCallCloseParams = Infer<typeof voiceCallCloseParams>;

export const voiceCallClientFrame = tagged("type", {
  "turn.start": object({ turn: voiceCallTurn }, { lookbackMs: voiceCallLookbackMs }),
  "turn.end": object({ turn: voiceCallTurn }),
  "turn.cancel": object({ turn: voiceCallTurn }),
});
export type VoiceCallClientFrame = Infer<typeof voiceCallClientFrame>;

const voiceCallMessage = string({ min: 1, max: 2000 });

export const voiceCallServerFrame = tagged("type", {
  ready: object({ call: voiceCallId }),
  state: object({ turn: voiceCallTurn, phase: oneOf(VOICE_CALL_PHASES) }),
  transcript: object({ turn: voiceCallTurn, text: string({ max: VOICE_TRANSCRIPT_MAX }), final: boolean }),
  reply: object({ turn: voiceCallTurn, text: string({ min: 1, max: VOICE_TRANSCRIPT_MAX }) }),
  "reply.reset": object({ turn: voiceCallTurn }),
  "speech.start": object({ turn: voiceCallTurn, rate: integer({ min: VOICE_CALL_MIN_RATE, max: VOICE_CALL_MAX_RATE }) }),
  "speech.end": object({ turn: voiceCallTurn }),
  "turn.done": object({ turn: voiceCallTurn, waitingFor: nullable(oneOf(VOICE_CALL_WAITING_FOR)) }, { mergedInto: voiceCallTurn }),
  prepare: object(
    { phase: voiceCallPreparePhase },
    { reason: nullable(string({ min: 1, max: 200 })) },
  ),
  mode: object({ mode: voiceCallMode, reason: nullable(voiceCallDuplexReason) }),
  fallback: object({
    mode: oneOf(["default"] as const),
    reason: voiceCallDuplexReason,
    message: voiceCallDuplexMessage,
  }),
  error: object({
    turn: nullable(voiceCallTurn),
    code: oneOf(VOICE_CALL_ERROR_CODES),
    message: voiceCallMessage,
    fatal: boolean,
  }),
});
export type VoiceCallServerFrame = Infer<typeof voiceCallServerFrame>;

export interface VoiceCallAudioFrame {
  readonly kind: VoiceCallAudioKind;
  readonly turn: number;
  readonly seq: number;
  readonly audio: Uint8Array;
}

export function parseVoiceCallClientFrame(value: unknown): Parsed<VoiceCallClientFrame> {
  return parse(voiceCallClientFrame, value);
}

export function parseVoiceCallServerFrame(value: unknown): Parsed<VoiceCallServerFrame> {
  return parse(voiceCallServerFrame, value);
}

export function encodeVoiceCallAudioFrame(frame: VoiceCallAudioFrame): Uint8Array {
  if (!(VOICE_CALL_AUDIO_KINDS as readonly number[]).includes(frame.kind)) {
    throw new RangeError("audio frame kind must be 1 or 2");
  }
  if (!Number.isInteger(frame.turn) || frame.turn < VOICE_CALL_MIN_TURN || frame.turn > VOICE_CALL_MAX_TURN) {
    throw new RangeError("audio frame turn is out of range");
  }
  if (!Number.isInteger(frame.seq) || frame.seq < 0 || frame.seq > VOICE_CALL_MAX_TURN) {
    throw new RangeError("audio frame sequence is out of range");
  }
  if (frame.audio.byteLength > VOICE_CALL_AUDIO_MAX_BYTES) {
    throw new RangeError(`audio frame carries at most ${String(VOICE_CALL_AUDIO_MAX_BYTES)} bytes`);
  }
  if (frame.audio.byteLength % 2 !== 0) {
    throw new RangeError("audio frame PCM must be 16-bit");
  }
  const out = new Uint8Array(VOICE_CALL_HEADER_BYTES + frame.audio.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = frame.kind;
  view.setUint32(1, frame.turn, false);
  view.setUint32(5, frame.seq, false);
  out.set(frame.audio, VOICE_CALL_HEADER_BYTES);
  return out;
}

export function decodeVoiceCallAudioFrame(data: Uint8Array): Parsed<VoiceCallAudioFrame> {
  const issues: Issue[] = [];
  if (data.byteLength < VOICE_CALL_HEADER_BYTES) {
    issues.push({ path: "", message: `must have a ${String(VOICE_CALL_HEADER_BYTES)}-byte header` });
    return { ok: false, issues };
  }
  const kind = data[0];
  if (kind !== VOICE_CALL_AUDIO_KIND_MICROPHONE && kind !== VOICE_CALL_AUDIO_KIND_SPEECH) {
    issues.push({ path: "kind", message: "must be 1 or 2" });
  }
  const audio = data.subarray(VOICE_CALL_HEADER_BYTES);
  if (audio.byteLength > VOICE_CALL_AUDIO_MAX_BYTES) {
    issues.push({ path: "audio", message: `must carry at most ${String(VOICE_CALL_AUDIO_MAX_BYTES)} bytes of PCM` });
  }
  if (audio.byteLength % 2 !== 0) {
    issues.push({ path: "audio", message: "must be 16-bit PCM" });
  }
  if (issues.length > 0) return { ok: false, issues };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    ok: true,
    value: {
      kind: kind as VoiceCallAudioKind,
      turn: view.getUint32(1, false),
      seq: view.getUint32(5, false),
      audio: audio.slice(),
    },
  };
}

export function isVoiceCallPath(url: string | undefined): boolean {
  if (url === undefined) return false;
  const path = url.split("?")[0] ?? "";
  return path.startsWith(VOICE_CALL_PATH_PREFIX);
}

export function voiceCallTicketOf(url: string | undefined): string | null {
  if (!isVoiceCallPath(url)) return null;
  const path = (url as string).split("?")[0] ?? "";
  const ticket = path.slice(VOICE_CALL_PATH_PREFIX.length);
  if (ticket.length === 0 || ticket.length > 128 || !/^[A-Za-z0-9_-]+$/.test(ticket)) return null;
  return ticket;
}
