import { describe, expect, it } from "vitest";
import { EVENT_NAMES, EVENTS } from "./events.js";
import { FeatureMissingError, supports } from "./features.js";
import { METHODS } from "./methods.js";
import { VOICE_PUSH_MAX_BYTES, VOICE_TTS_READ_MAX_BYTES, VOICE_TTS_TEXT_MAX } from "./model.js";
import { parse } from "./schema.js";

const VOICE_METHODS = [
  "voice.status",
  "voice.stt.open",
  "voice.stt.push",
  "voice.stt.close",
  "voice.stt.cancel",
  "voice.tts.open",
  "voice.tts.read",
  "voice.tts.cancel",
  "voice.gpu.set",
  "voice.external.set",
  "voice.install",
  "voice.tts.voice.set",
] as const;

function base64Of(bytes: number): string {
  return Buffer.alloc(bytes, 7).toString("base64");
}

describe("voice methods", () => {
  it("opens with a two-letter language or null for detection", () => {
    const open = METHODS["voice.stt.open"].params;
    expect(parse(open, { language: null }).ok).toBe(true);
    expect(parse(open, { language: "ko" }).ok).toBe(true);
    for (const language of ["kor", "KO", "k", "", "k1"]) expect(parse(open, { language }).ok, language).toBe(false);
    expect(parse(open, {}).ok).toBe(false);
  });

  it("takes at most 131,072 bytes of audio in one push", () => {
    const push = METHODS["voice.stt.push"].params;
    for (const bytes of [0, 1, 2, 3, VOICE_PUSH_MAX_BYTES - 1, VOICE_PUSH_MAX_BYTES]) {
      expect(parse(push, { session: "stt-1", audio: base64Of(bytes) }).ok, String(bytes)).toBe(true);
    }
    expect(parse(push, { session: "stt-1", audio: base64Of(VOICE_PUSH_MAX_BYTES + 1) }).ok).toBe(false);
    expect(parse(push, { session: "stt-1", audio: "A".repeat(Math.ceil(VOICE_PUSH_MAX_BYTES / 3) * 4) }).ok).toBe(false);
  });

  it("refuses audio that is not base64", () => {
    const push = METHODS["voice.stt.push"].params;
    for (const audio of ["AAA", "AA=A", "AAAA=", "AA-_", "AA A", "@@@@"]) {
      expect(parse(push, { session: "stt-1", audio }).ok, audio).toBe(false);
    }
  });

  it("reads engine names, backends, and reasons it does not know", () => {
    const status = METHODS["voice.status"].result;
    const later = { engine: "soniox", backend: "satellite", remote: true, ready: false, reason: "quota" };
    expect(parse(status, { stt: [later] }).ok).toBe(true);
    expect(parse(status, { stt: [{ ...later, reason: "" }] }).ok).toBe(false);
  });

  it("sets only a built-in voice it knows and reads a voice name it does not know", () => {
    const set = METHODS["voice.tts.voice.set"].params;
    for (const voice of ["seoyeon", "minjun"]) expect(parse(set, { voice }).ok, voice).toBe(true);
    for (const voice of ["", "alloy", "Seoyeon", null]) expect(parse(set, { voice }).ok, String(voice)).toBe(false);
    expect(parse(METHODS["voice.status"].result, { stt: [], ttsVoice: "a-later-voice" }).ok).toBe(true);
  });

  it("answers an empty transcript when nothing was heard", () => {
    expect(parse(METHODS["voice.stt.close"].result, { text: "", engine: "whisper-cpp" }).ok).toBe(true);
  });

  it("names the server update when the server predates voice", () => {
    const oldServer = METHODS["app.version"].result;
    const answer = parse(oldServer, { version: "0.2.0", minDesktop: "0.1.0", features: ["hello", "app.version", "websearch.get"] });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    for (const method of VOICE_METHODS) {
      expect(supports(answer.value.features ?? null, method)).toBe(false);
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
    }
  });

  it("reads a slice-1 status with no text-to-speech list and a newer one with both", () => {
    const status = METHODS["voice.status"].result;
    const whisper = { engine: "whisper-cpp", backend: "local", remote: false, ready: true, reason: null };
    expect(parse(status, { stt: [whisper] }).ok).toBe(true);
    const supertonic = { ...whisper, engine: "supertonic" };
    expect(parse(status, { stt: [whisper], tts: [supertonic], gpuServer: "http://gpu-box:8000" }).ok).toBe(true);
    expect(parse(status, { stt: [whisper], tts: [], gpuServer: null }).ok).toBe(true);
  });

  it("opens text-to-speech with 1 to 20,000 characters", () => {
    const open = METHODS["voice.tts.open"].params;
    expect(parse(open, { text: "안녕하세요." }).ok).toBe(true);
    expect(parse(open, { text: "a".repeat(VOICE_TTS_TEXT_MAX) }).ok).toBe(true);
    expect(parse(open, { text: "" }).ok).toBe(false);
    expect(parse(open, { text: "a".repeat(VOICE_TTS_TEXT_MAX + 1) }).ok).toBe(false);
  });

  it("returns pieces of at most 262,144 bytes with their rate", () => {
    const read = METHODS["voice.tts.read"].result;
    expect(parse(read, { audio: base64Of(VOICE_TTS_READ_MAX_BYTES), rate: 44_100, done: false }).ok).toBe(true);
    expect(parse(read, { audio: "", rate: 44_100, done: true }).ok).toBe(true);
    expect(parse(read, { audio: base64Of(VOICE_TTS_READ_MAX_BYTES + 1), rate: 44_100, done: false }).ok).toBe(false);
    for (const rate of [0, 7_999, 192_001, 44_100.5]) {
      expect(parse(read, { audio: "", rate, done: true }).ok, String(rate)).toBe(false);
    }
  });

  it("sets an http or https GPU server address, or clears it", () => {
    const set = METHODS["voice.gpu.set"].params;
    expect(parse(set, { url: "http://gpu-box:8000" }).ok).toBe(true);
    expect(parse(set, { url: "https://gpu.example.com" }).ok).toBe(true);
    expect(parse(set, { url: null }).ok).toBe(true);
    for (const url of ["gpu-box:8000", "ftp://gpu-box", "", "file:///etc/passwd"]) {
      expect(parse(set, { url }).ok, url).toBe(false);
    }
  });

  it("saves an external address with an optional key, or clears it", () => {
    const set = METHODS["voice.external.set"].params;
    expect(parse(set, { url: "https://speech.example.com" }).ok).toBe(true);
    expect(parse(set, { url: "http://gpu-box:8000", apiKey: "test-key-0001" }).ok).toBe(true);
    expect(parse(set, { url: "http://gpu-box:8000", apiKey: null }).ok).toBe(true);
    expect(parse(set, { url: null }).ok).toBe(true);
    expect(parse(set, { apiKey: "test-key-0001" }).ok).toBe(false);
    expect(parse(set, { url: "ftp://gpu-box" }).ok).toBe(false);
    expect(parse(set, { url: "http://gpu-box:8000", apiKey: "" }).ok).toBe(false);
    expect(parse(set, { url: "http://gpu-box:8000", apiKey: "x".repeat(513) }).ok).toBe(false);
    expect(parse(set, { url: null, enabled: true }).ok).toBe(false);
  });

  it("reads the built-in install state, the external choice, and a phase it does not know", () => {
    const status = METHODS["voice.status"].result;
    const external = { url: "http://gpu-box:8000", keySaved: false };
    expect(parse(status, { stt: [], builtin: { phase: "installing", done: 10, total: 100 }, external }).ok).toBe(true);
    expect(parse(status, { stt: [], builtin: { phase: "failed", error: "checksum mismatch" }, external: null }).ok).toBe(true);
    expect(parse(status, { stt: [], builtin: { phase: "paused" }, notice: "soniox_removed" }).ok).toBe(true);
    expect(parse(status, { stt: [], builtin: { phase: "installing", done: -1 } }).ok).toBe(false);
    expect(parse(status, { stt: [], external: { url: "gpu-box" , keySaved: false } }).ok).toBe(false);
  });

  it("lets an older app read a newer status and a newer app read a status with the removed api field", () => {
    const status = METHODS["voice.status"].result;
    const newer = {
      stt: [],
      builtin: { phase: "installed" },
      external: null,
      gpuServer: null,
      gpu: { available: true, name: "Test GPU", state: { phase: "installed" } },
    };
    expect(parse(status, newer, "open").ok).toBe(true);
    expect(parse(status, { stt: [], api: { configured: true, enabled: false } }, "open").ok).toBe(true);
  });

  it("reads the GPU availability and install state, and a gpu-tts engine reason it does not know", () => {
    const status = METHODS["voice.status"].result;
    const gpuTts = { engine: "gpu-tts", backend: "builtin", remote: false, ready: false, reason: "no_gpu" };
    expect(parse(status, { stt: [], tts: [gpuTts], gpu: { available: false, name: null, state: { phase: "unsupported" } } }).ok).toBe(true);
    expect(parse(status, { stt: [], gpu: { available: true, name: "Test GPU", state: { phase: "installing", done: 1, total: 2 } } }).ok).toBe(true);
    expect(parse(status, { stt: [], gpu: { available: true, name: null, state: { phase: "missing" } } }).ok).toBe(true);
    expect(parse(status, { stt: [], gpu: { available: false, name: "", state: { phase: "unsupported" } } }).ok).toBe(false);
    expect(parse(status, { stt: [], gpu: { available: true, name: "Test GPU" } }).ok).toBe(false);
    expect(parse(status, { stt: [], gpu: { name: "Test GPU", state: { phase: "missing" } } }).ok).toBe(false);
  });

  it("installs the built-in engine by default or the GPU text-to-speech pack", () => {
    const install = METHODS["voice.install"].params;
    expect(parse(install, {}).ok).toBe(true);
    expect(parse(install, { target: "builtin" }).ok).toBe(true);
    expect(parse(install, { target: "gpu-tts" }).ok).toBe(true);
    for (const bad of [{ target: "canora" }, { target: null }, { target: "" }, { voice: "seoyeon" }]) {
      expect(parse(install, bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("advertises voice.stt.partial in EVENT_NAMES and parses partial transcript frames", () => {
    expect(EVENT_NAMES).toContain("voice.stt.partial");
    const partial = EVENTS["voice.stt.partial"];
    expect(parse(partial, { session: "stt-1", text: "Hello", engine: "soniox" }).ok).toBe(true);
    expect(parse(partial, { session: "stt-1", text: "", engine: "vllm" }).ok).toBe(true);
    expect(parse(partial, { session: "", text: "Hello", engine: "soniox" }).ok).toBe(false);
    expect(parse(partial, { session: "stt-1", text: "Hello", engine: "" }).ok).toBe(false);
  });
});
