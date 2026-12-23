# 0063. Speech-to-text on the device; text-to-speech on the server, with a GPU tier

- Status: accepted
- Date: 2026-12-21
- Issue: #2328
- Related: [ADR 0034](0034-voice-engines-on-classify-server.md), [ADR 0036](0036-built-in-voice-engine-download.md), spec [0068](../specs/0068-voice.md), spec [0091](../specs/0091-settings-trim.md), spec [0109](../specs/0109-classify-rename.md)

## Context

ADR 0034 put every voice engine on Classify Server so that clients only record and play audio and the server owns secrets and engine setup. Two things changed since:

1. **Speech-to-text on the server is the wrong place for dictation.** The built-in `cohere-nano` model (ONNX int8, about 722 MB) runs on the server CPU, sharing the machine with Workers and agents, so latency varies with server load. Every utterance also travels over the connection (and, on the phone, over the relay). Apple ships an on-device streaming recognizer, `SpeechAnalyzer` / `SpeechTranscriber`, in macOS 26 and iOS 26, with partial results and on-device processing for Korean and English. The iPhone app has no voice input at all yet; adding it as a server client would mean streaming audio over the relay.
2. **Read aloud needs better Korean and English.** The built-in `canora-korean` model (ONNX int8, 114 MB, CPU) speaks Korean only and spells English letters one by one. The home server already has NVIDIA GPUs (2× RTX 5070 Ti 16 GB) that can run a small multilingual model in real time. Machines without a GPU still need a working built-in engine.

The desktop Settings > Voice page was removed by spec 0091; voice engine controls are CLI-only (`classify settings set ...`), and mobile Settings shows voice status.

## Decision

### 1. Speech-to-text runs on the device where supported

- **macOS 26+ (desktop) and iOS 26+ (mobile) only.** Use Apple's `SpeechAnalyzer` / `SpeechTranscriber`. Audio is processed on the device and never sent to Classify Server. Older macOS/iOS, Windows, Linux, and any device-engine failure fall back to the existing server STT (`external` when chosen, then `cohere-nano`).
- The desktop client keeps its `VoiceInput` state machine. The existing 16 kHz mono PCM capture feeds a new macOS native Node module instead of the server session; partial transcripts arrive while speaking and the final text lands in the draft at the caret. The mobile app adds an Expo native module that captures the microphone and runs the same analyzer, plus a microphone button in the chat composer with live partials and the same draft behavior.
- Locale follows the app language: `ko-KR` for Korean, `en-US` for English. System speech assets are installed through `AssetInventory` on first use per locale; if the locale is unsupported or the asset cannot be installed, the client falls back to the server engine. Language does not switch mid-utterance in this version.
- The server `voice.stt.*` protocol is unchanged and remains the fallback path. No audio is sent to the server when the device engine is active.
- On macOS, the native module is compiled against the macOS 26 SDK when available and as an unsupported stub when an older SDK builds the app, so existing builds and older Macs keep working. The app's minimum macOS version does not rise. On iOS, the Expo module is gated at runtime with `@available(iOS 26, *)`.

### 2. Text-to-speech runs on Classify Server, preferring the GPU

- TTS registry pick order stays `external` first when the person saved an address, then the built-in engines: **`gpu-tts`** (new, built-in, on this machine's NVIDIA GPU) before **`canora-korean`** (built-in CPU fallback). A sentence that fails on one engine goes to the next with the same text, as today.
- `gpu-tts` is available on Linux x64 machines that have a supported NVIDIA GPU (probed without adding native GPU dependencies to the Node process). It supports Korean and English in the same reply, choosing the language per sentence. On machines without a GPU it reports `no_gpu`; Canora Korean stays the built-in engine there, so every supported system still has read aloud.
- The model is chosen by benchmark, not by assumption: over a fixed 30-sentence Korean/English/mixed set on one RTX 5070 Ti, require natural Korean and English, first audio chunk p50 ≤ 500 ms after a sentence starts, streaming per sentence, RTF ≤ 0.5, steady VRAM ≤ 6 GB, and a license that allows commercial use. Candidate open models are evaluated during implementation (for example CosyVoice 2, Apache-2.0; Chatterbox Multilingual, MIT; plus any other open-weight model that meets the license and hardware limits). The chosen weights, revision, and SHA-256 are pinned like the other built-in engines.
- Runtime: if the chosen model needs Python, its GPU pack is an optional pinned `uv` environment run as a child process with the same life rules as the other engines (memory cap, idle unload, one request at a time, crash fails only the sentence). The default CPU engine stays no-Python. CPU-only machines never download the GPU pack or a Python runtime.
- Install is explicit: `voice.install` gains an optional `target` (`"builtin"` default, or `"gpu-tts"`), and the CLI adds `--voice-install-gpu`. `voice.status` gains `gpu: { available, name, state }` and lists `gpu-tts` among `tts` engines. `voice.tts.open/read/cancel` and the per-chunk `rate` contract are unchanged. v1 uses the GPU model's default voice per language; the existing `seoyeon`/`minjun` names continue to select Canora Korean voices.
- Everything stays on machines the person owns: the GPU model runs on the Classify Server machine, and its output is held in memory only. Audio and reply text go to an External server only when the person chose it.

### 3. Server STT becomes the fallback, not the default requirement

- `cohere-nano` remains installed on request and remains the fallback for older devices and failures. On macOS 26+ and iOS 26+ it is optional.
- `canora-korean` remains the CPU built-in TTS and the guaranteed fallback.

### Implementation notes for WP1 (GPU text-to-speech)

- **Chosen model.** MeloTTS (MIT) with the MeloTTS-Korean (`0207e5ad`) and MeloTTS-English (`bb4fb734`) checkpoints, pinned with revision, size, and SHA-256 in `apps/server/src/voice/pinned.ts`. On one RTX 5070 Ti over the fixed 30-sentence Korean/English/mixed set it measured first-chunk p50 172.5 ms (p95 223.6 ms), real-time factor 0.044 median (0.053 max), and 1134 MB steady VRAM; see [the benchmark](../perf/2026-12-voice-gpu-tts.md). Qwen3-TTS 0.6B (Apache-2.0) has a non-streaming Python API and measured RTF about 1.1; CosyVoice 3 0.5B (Apache-2.0) streams but measured first chunk 2 to 7.7 s and RTF 1.2 to 2.1; Chatterbox Multilingual (MIT) has no streaming multilingual path.
- **Runtime.** The GPU pack is an optional pinned `uv` environment (uv 0.13.14, managed Python 3.12.16, hashed `gpu-tts-requirements.txt` with `--require-hashes`, pinned MeloTTS code, and pinned NLTK data files). It downloads only when `voice.install { target: "gpu-tts" }` runs on a Linux x64 machine with an NVIDIA GPU and at least 8 GB free disk. uv verifies the managed Python archive and every wheel hash. The CPU engines remain no-Python and CPU-only machines never fetch the GPU pack or a Python runtime. The worker runs as a supervised child process with a 6 GB memory cap, one request at a time, 5-minute idle unload, and request timeout; it writes no files at runtime and keeps speech in memory.
- **Frontend.** MeloTTS Korean's model card references a BERT model and tokenizer without a license that allows commercial use. The worker disables BERT features and replaces the tokenizer with a deterministic word/punctuation tokenizer whose phone sequences match the original tokenizer on the 30-sentence set. The English frontend uses `g2p_en` with pinned NLTK data.
- **Install and status.** `voice.install` accepts `{ target?: "builtin" | "gpu-tts" }` (default `"builtin"`); `voice.status.gpu` reports `{ available, name, state }`; the CLI adds `classify settings set --voice-install-gpu` and `classify settings get` prints GPU availability and state.

## Consequences

- Dictation on current Apple devices has no server round trip, no relay traffic, and no dependence on server load; partials come from the system recognizer. Accuracy on technical terms is measured, not assumed; where the system recognizer is worse than `cohere-nano`, the fallback remains available on the same machine via CLI selection or opt-in default.
- The desktop build gains a Swift-capable native module and a requirement for a macOS 26 SDK build (or a stub build on older CI runners). Signing and notarization stay with Maru Release.
- The mobile app gains a native capture/recognition module and its first voice UI.
- Read aloud on a GPU machine sounds markedly better in Korean and English; CPU-only machines keep a smaller Korean-only voice. A GPU engine failure falls back to Canora Korean without a chat error.
- Spec 0068 slices 10–11 implement this; spec 0068 and `docs/voice.md` are updated to match spec 0091's CLI-only engine settings.
