import { describe, expect, it } from "vitest";
import { FeatureMissingError, VOICE_CALL_DUPLEX_FEATURE, VOICE_CALL_FEATURE, supports } from "./features.js";
import { METHODS } from "./methods.js";
import { message } from "./model.js";
import { parse } from "./schema.js";
import {
  VOICE_CALL_AUDIO_KIND_MICROPHONE,
  VOICE_CALL_AUDIO_KIND_SPEECH,
  VOICE_CALL_AUDIO_MAX_BYTES,
  VOICE_CALL_CONTROL_MAX_BYTES,
  VOICE_CALL_DUPLEX_FRAME_SAMPLES,
  VOICE_CALL_DUPLEX_QUIET_GAP_FRAMES,
  VOICE_CALL_DUPLEX_SETTLE_FRAMES,
  VOICE_CALL_DUPLEX_SPEECH_RATE,
  VOICE_CALL_HEADER_BYTES,
  VOICE_CALL_MAX_FRAME_BYTES,
  VOICE_CALL_MAX_TURN,
  VOICE_CALL_MODES,
  VOICE_CALL_SEND_HIGH_WATER_BYTES,
  VOICE_CALL_TURN_AUDIO_MAX_BYTES,
  VOICE_CALL_WS_MAX_PAYLOAD,
  decodeVoiceCallAudioFrame,
  encodeVoiceCallAudioFrame,
  isVoiceCallPath,
  parseVoiceCallClientFrame,
  parseVoiceCallServerFrame,
  voiceCallServerFrame,
  voiceCallTicketOf,
} from "./voice-call.js";

const CALL_METHODS = ["voice.call.open", "voice.call.interrupt", "voice.call.close"] as const;
const DUPLEX_METHODS = [...CALL_METHODS, "voice.call.duplex.status"] as const;

describe("voice call methods", () => {
  it("validates the open, interrupt, and close params and results", () => {
    expect(parse(METHODS["voice.call.open"].params, { conversation: "conv-main", language: null }).ok).toBe(true);
    expect(parse(METHODS["voice.call.open"].params, { conversation: "conv-main", language: "en" }).ok).toBe(true);
    for (const bad of [
      { conversation: "conv-main" },
      { conversation: "conv-main", language: "eng" },
      { conversation: "conv-main", language: "EN" },
      { conversation: "", language: null },
      { conversation: "conv main", language: null },
    ]) {
      expect(parse(METHODS["voice.call.open"].params, bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(
      parse(METHODS["voice.call.open"].result, {
        call: "call-1",
        ticket: "abc_DEF-123",
        path: "/voice/call/abc_DEF-123",
        expiresAt: "2026-01-02T03:04:05.000Z",
      }).ok,
    ).toBe(true);
    expect(
      parse(METHODS["voice.call.open"].result, {
        call: "call-1",
        ticket: "abc",
        path: "/terminal/abc",
        expiresAt: "2026-01-02T03:04:05.000Z",
      }).ok,
    ).toBe(false);
    expect(parse(METHODS["voice.call.interrupt"].params, { call: "call-1", turn: 1 }).ok).toBe(true);
    expect(parse(METHODS["voice.call.interrupt"].params, { call: "call-1", turn: 0 }).ok).toBe(true);
    expect(parse(METHODS["voice.call.interrupt"].params, { call: "call-1", turn: -1 }).ok).toBe(false);
    expect(parse(METHODS["voice.call.interrupt"].params, { call: "call-1", turn: VOICE_CALL_MAX_TURN + 1 }).ok).toBe(false);
    expect(parse(METHODS["voice.call.interrupt"].params, { call: "call-1", turn: 1.5 }).ok).toBe(false);
    expect(parse(METHODS["voice.call.close"].params, { call: "call-1" }).ok).toBe(true);
    expect(parse(METHODS["voice.call.close"].params, {}).ok).toBe(false);
  });

  it("keeps every call size and timing bound together with the wire types", () => {
    expect(VOICE_CALL_HEADER_BYTES).toBe(9);
    expect(VOICE_CALL_MAX_FRAME_BYTES).toBe(VOICE_CALL_HEADER_BYTES + VOICE_CALL_AUDIO_MAX_BYTES);
    expect(VOICE_CALL_WS_MAX_PAYLOAD).toBeGreaterThan(VOICE_CALL_MAX_FRAME_BYTES);
    expect(VOICE_CALL_CONTROL_MAX_BYTES).toBeLessThan(VOICE_CALL_WS_MAX_PAYLOAD);
    expect(VOICE_CALL_TURN_AUDIO_MAX_BYTES).toBe(9_600_000);
    expect(VOICE_CALL_SEND_HIGH_WATER_BYTES).toBeGreaterThan(VOICE_CALL_AUDIO_MAX_BYTES);
  });

  it("advertises voice-call and gives an old server without it the update notice", () => {
    expect(VOICE_CALL_FEATURE).toBe("voice-call");
    expect(supports(["hello", "voice.status"], VOICE_CALL_FEATURE)).toBe(false);
    expect(supports(["hello", "voice.status", VOICE_CALL_FEATURE], VOICE_CALL_FEATURE)).toBe(true);
    const old = parse(METHODS["app.version"].result, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", "voice.status"],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    expect(supports(old.value.features ?? null, VOICE_CALL_FEATURE)).toBe(false);
    for (const method of CALL_METHODS) {
      expect(supports(old.value.features ?? null, method)).toBe(false);
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
    }
  });

  it("keeps the default mode params unchanged and accepts an optional duplex mode", () => {
    const open = METHODS["voice.call.open"].params;
    expect(parse(open, { conversation: "conv-main", language: null }).ok).toBe(true);
    expect(parse(open, { conversation: "conv-main", language: "ko", mode: "default" }).ok).toBe(true);
    expect(parse(open, { conversation: "conv-main", language: "ko", mode: "duplex" }).ok).toBe(true);
    for (const mode of ["duplex-mode", "DUPLEX", "", null, 1]) {
      expect(parse(open, { conversation: "conv-main", language: "ko", mode }).ok, String(mode)).toBe(false);
    }
    expect(VOICE_CALL_MODES).toEqual(["default", "duplex"]);
    expect(parse(METHODS["voice.call.open"].result, {
      call: "call-1",
      ticket: "ticket-1",
      path: "/voice/call/ticket-1",
      expiresAt: "2026-01-02T03:04:05.000Z",
    }).ok).toBe(true);
  });

  it("validates duplex status and distinguishes the separate duplex capability", () => {
    expect(VOICE_CALL_DUPLEX_FEATURE).toBe("voice-call-duplex");
    expect(VOICE_CALL_DUPLEX_FEATURE).not.toBe(VOICE_CALL_FEATURE);
    const params = METHODS["voice.call.duplex.status"].params;
    const result = METHODS["voice.call.duplex.status"].result;
    expect(parse(params, {}).ok).toBe(true);
    expect(parse(params, { mode: "duplex" }).ok).toBe(false);
    expect(parse(result, { available: true, reason: null, message: null }).ok).toBe(true);
    expect(parse(result, { available: false, reason: "not_configured", message: "Duplex call mode is not configured." }).ok).toBe(true);
    expect(parse(result, { available: false, reason: "a-later-reason", message: null }).ok).toBe(true);
    expect(parse(result, { available: null, reason: null, message: null }).ok).toBe(false);
    expect(parse(result, { available: false, reason: "", message: null }).ok).toBe(false);
    expect(parse(result, { available: false, reason: null, message: "" }).ok).toBe(false);
    expect(supports(["hello", "voice-call", "voice.call.open"], VOICE_CALL_DUPLEX_FEATURE)).toBe(false);
    expect(supports(["hello", "voice-call", VOICE_CALL_DUPLEX_FEATURE], VOICE_CALL_DUPLEX_FEATURE)).toBe(true);
    const old = parse(METHODS["app.version"].result, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", "voice-call", "voice.call.open"],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    for (const method of ["voice.call.duplex.status"] as const) {
      expect(supports(old.value.features ?? null, method)).toBe(false);
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
    }
    expect(DUPLEX_METHODS).toContain("voice.call.duplex.status");
  });

  it("pins the duplex frame and audio constants", () => {
    expect(VOICE_CALL_DUPLEX_SPEECH_RATE).toBe(24_000);
    expect(VOICE_CALL_DUPLEX_FRAME_SAMPLES).toBe(3_200);
    expect(VOICE_CALL_DUPLEX_QUIET_GAP_FRAMES).toBe(2);
    expect(VOICE_CALL_DUPLEX_SETTLE_FRAMES).toBe(5);
  });
});

describe("voice call control frames", () => {
  it("accepts the three client frames and refuses bad turns and extra fields", () => {
    for (const frame of [
      { type: "turn.start", turn: 1 },
      { type: "turn.start", turn: 1, lookbackMs: 0 },
      { type: "turn.start", turn: 1, lookbackMs: 1_000 },
      { type: "turn.start", turn: 1, lookbackMs: 2_000 },
      { type: "turn.end", turn: 1 },
      { type: "turn.cancel", turn: 1 },
    ]) {
      expect(parseVoiceCallClientFrame(frame).ok, JSON.stringify(frame)).toBe(true);
    }
    for (const bad of [
      { type: "turn.start", turn: -1 },
      { type: "turn.start", turn: 1.5 },
      { type: "turn.start", turn: 1, extra: true },
      { type: "turn.start", turn: 1, lookbackMs: -1 },
      { type: "turn.start", turn: 1, lookbackMs: 2_001 },
      { type: "turn.start", turn: 1, lookbackMs: 1.5 },
      { type: "turn.start", turn: 1, lookbackMs: "1000" },
      { type: "turn.end", turn: 1, lookbackMs: 1_000 },
      { type: "turn.cancel", turn: 1, lookbackMs: 1_000 },
      { type: "turn.finish", turn: 1 },
      { turn: 1 },
      null,
    ]) {
      expect(parseVoiceCallClientFrame(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("accepts every server frame and refuses unknown phases, codes, and waiting values", () => {
    const frames = [
      { type: "ready", call: "call-1" },
      { type: "state", turn: 1, phase: "listening" },
      { type: "state", turn: 1, phase: "thinking" },
      { type: "state", turn: 1, phase: "speaking" },
      { type: "state", turn: 1, phase: "working" },
      { type: "transcript", turn: 1, text: "", final: false },
      { type: "transcript", turn: 1, text: "Hello.", final: true },
      { type: "reply", turn: 1, text: "Hi" },
      { type: "reply.reset", turn: 1 },
      { type: "speech.start", turn: 1, rate: 24_000 },
      { type: "speech.end", turn: 1 },
      { type: "turn.done", turn: 1, waitingFor: null },
      { type: "turn.done", turn: 1, waitingFor: "approval" },
      { type: "turn.done", turn: 1, waitingFor: "choice" },
      { type: "turn.done", turn: 1, waitingFor: "draft" },
      { type: "turn.done", turn: 1, waitingFor: null, mergedInto: 2 },
      { type: "error", turn: null, code: "no_stt", message: "No engine is ready.", fatal: true },
      { type: "error", turn: 1, code: "stt_failed", message: "failed", fatal: false },
      { type: "error", turn: 1, code: "tts_failed", message: "failed", fatal: false },
      { type: "error", turn: 1, code: "model_failed", message: "failed", fatal: false },
      { type: "error", turn: 1, code: "failed", message: "failed", fatal: false },
    ];
    for (const frame of frames) {
      expect(parseVoiceCallServerFrame(frame).ok, JSON.stringify(frame)).toBe(true);
    }
    const duplexFrames = [
      { type: "prepare", phase: "checking" },
      { type: "prepare", phase: "acquiring", reason: null },
      { type: "prepare", phase: "loading", reason: "starting the speech model" },
      { type: "prepare", phase: "ready" },
      { type: "prepare", phase: "failed", reason: "the speech model did not start" },
      { type: "prepare", phase: "a-later-phase" },
      { type: "mode", mode: "duplex", reason: null },
      { type: "mode", mode: "default", reason: "busy" },
      { type: "mode", mode: "default", reason: "runtime_failed" },
      { type: "fallback", mode: "default", reason: "not_configured", message: "Duplex call mode is not configured." },
    ];
    for (const frame of duplexFrames) {
      expect(parseVoiceCallServerFrame(frame).ok, JSON.stringify(frame)).toBe(true);
    }
    for (const bad of [
      { type: "state", turn: 1, phase: "idle" },
      { type: "transcript", turn: 1, text: "x", final: "yes" },
      { type: "reply", turn: 1, text: "" },
      { type: "reply.reset", turn: -1 },
      { type: "reply.reset", turn: 1, text: "drop" },
      { type: "reply.reset" },
      { type: "speech.start", turn: 1, rate: 7_999 },
      { type: "speech.start", turn: 1, rate: 192_001 },
      { type: "turn.done", turn: 1, waitingFor: "secret" },
      { type: "turn.done", turn: 1, waitingFor: null, mergedInto: -1 },
      { type: "turn.done", turn: 1 },
      { type: "error", turn: null, code: "bad_frame", message: "no", fatal: true },
      { type: "error", turn: null, code: "failed", message: "", fatal: true },
      { type: "ready", call: "call-1", extra: 1 },
      { type: "prepare", phase: "" },
      { type: "prepare", phase: "checking", reason: "" },
      { type: "prepare", phase: "checking", extra: 1 },
      { type: "mode", mode: "full", reason: null },
      { type: "mode", mode: "duplex" },
      { type: "mode", mode: "duplex", reason: "" },
      { type: "fallback", mode: "duplex", reason: "busy", message: "Wait." },
      { type: "fallback", mode: "default", reason: "", message: "Wait." },
      { type: "fallback", mode: "default", reason: "busy", message: "" },
      { type: "fallback", mode: "default", reason: "busy" },
    ]) {
      expect(parse(voiceCallServerFrame, bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("voice call audio frames", () => {
  it("round-trips the kind, big-endian turn and sequence, and little-endian PCM", () => {
    const pcm = Uint8Array.of(0x34, 0x12, 0xcd, 0xab);
    const encoded = encodeVoiceCallAudioFrame({
      kind: VOICE_CALL_AUDIO_KIND_SPEECH,
      turn: 0x01020304,
      seq: 0x05060708,
      audio: pcm,
    });
    expect([...encoded.subarray(0, 9)]).toEqual([2, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...encoded.subarray(9)]).toEqual([...pcm]);
    const decoded = decodeVoiceCallAudioFrame(encoded);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value).toEqual({
      kind: VOICE_CALL_AUDIO_KIND_SPEECH,
      turn: 0x01020304,
      seq: 0x05060708,
      audio: pcm,
    });
    expect(
      decodeVoiceCallAudioFrame(
        encodeVoiceCallAudioFrame({ kind: VOICE_CALL_AUDIO_KIND_MICROPHONE, turn: 0, seq: 0, audio: new Uint8Array(0) }),
      ).ok,
    ).toBe(true);
  });

  it("refuses short headers, unknown kinds, odd PCM, and oversized audio", () => {
    expect(decodeVoiceCallAudioFrame(new Uint8Array(8)).ok).toBe(false);
    const badKind = encodeVoiceCallAudioFrame({ kind: 1, turn: 1, seq: 1, audio: new Uint8Array(2) });
    badKind[0] = 3;
    expect(decodeVoiceCallAudioFrame(badKind).ok).toBe(false);
    const odd = encodeVoiceCallAudioFrame({ kind: 1, turn: 1, seq: 1, audio: new Uint8Array(2) });
    expect(decodeVoiceCallAudioFrame(Uint8Array.of(...odd.subarray(0, 9), 0)).ok).toBe(false);
    const big = new Uint8Array(VOICE_CALL_HEADER_BYTES + VOICE_CALL_AUDIO_MAX_BYTES + 2);
    big[0] = 1;
    expect(decodeVoiceCallAudioFrame(big).ok).toBe(false);
    expect(() =>
      encodeVoiceCallAudioFrame({
        kind: 1,
        turn: 1,
        seq: 1,
        audio: new Uint8Array(VOICE_CALL_AUDIO_MAX_BYTES + 2),
      }),
    ).toThrow(RangeError);
    expect(() =>
      encodeVoiceCallAudioFrame({ kind: 1, turn: VOICE_CALL_MAX_TURN + 1, seq: 1, audio: new Uint8Array(2) }),
    ).toThrow(RangeError);
    expect(() =>
      encodeVoiceCallAudioFrame({ kind: 1, turn: 1, seq: 1, audio: new Uint8Array(1) }),
    ).toThrow(RangeError);
  });

  it("recognizes the call path and extracts only a valid ticket", () => {
    expect(isVoiceCallPath("/voice/call/abc")).toBe(true);
    expect(isVoiceCallPath("/voice/call/abc?x=1")).toBe(true);
    expect(isVoiceCallPath("/voice/called/abc")).toBe(false);
    expect(isVoiceCallPath("/terminal/abc")).toBe(false);
    expect(isVoiceCallPath(undefined)).toBe(false);
    expect(voiceCallTicketOf("/voice/call/abc_DEF-123")).toBe("abc_DEF-123");
    expect(voiceCallTicketOf("/voice/call/")).toBeNull();
    expect(voiceCallTicketOf("/voice/call/bad.ticket")).toBeNull();
    expect(voiceCallTicketOf("/terminal/abc")).toBeNull();
  });
});

describe("voice call recap message", () => {
  it("accepts an assistant message with an optional voiceCall recap", () => {
    const base = {
      kind: "assistant",
      id: "m-1",
      conversation: "c-1",
      seq: 1,
      turn: null,
      createdAt: "2026-01-02T03:04:05.000Z",
      replaced: false,
      text: "",
      post: "reply",
      attachments: [],
      model: null,
    };
    const recap = {
      callId: "call-1",
      startedAt: "2026-01-02T03:04:05.000Z",
      endedAt: "2026-01-02T03:04:20.000Z",
      durationSeconds: 15,
      durationMs: 15_000,
      transcript: [
        { role: "user", text: "Hello", at: 1 },
        { role: "assistant", text: "Hi", at: 2 },
      ],
    };
    expect(parse(message, base).ok).toBe(true);
    expect(parse(message, { ...base, voiceCall: recap }).ok).toBe(true);
    expect(parse(message, { ...base, voiceCall: { ...recap, durationMs: "15" } }).ok).toBe(false);
    expect(parse(message, { ...base, voiceCall: { ...recap, transcript: [{ role: "system", text: "no" }] } }).ok).toBe(false);
  });
});
