# 0036. Maru Server downloads one pinned built-in voice engine

- Status: accepted, amended 2026-12-09 for read aloud (#1626)
- Date: 2026-12-09
- Issue: #1603, #1626
- Related: [ADR 0034](0034-voice-engines-on-classify-server.md), spec [0068](../specs/0068-voice.md), spec [0048](../specs/0048-joint-update.md)

## Context

ADR 0034 let any of six engines serve voice: mlx-audio and whisper.cpp on Maru Server, vLLM speech-to-text and Qwen3-TTS on a GPU server, Supertonic 3 for read aloud, and Soniox as a paid API. The person installed each local engine by hand. Settings listed every engine, a GPU address, and a Soniox key. Few people finished the setup, and the issue asks for two choices: one that works after one click, and one address for anything else.

A benchmark on Korean speech compared small engines that fit a CPU-only server. Cohere Transcribe 2 Nano, converted to ONNX int8 and run with onnxruntime-node and the memory arena off, matched the accuracy of the full-precision model. It made fewer errors than whisper.cpp at about a sixteenth of the time, and its whole Node process peaked under 1.5 GB. It is Apache-2.0. It needs no Python and no torch, and onnxruntime-node ships binaries for Linux x64 and macOS arm64.

## Decision

1. **Two choices.** *Built-in* is the default. *External* is one OpenAI-compatible base URL with an optional key. Every other engine is removed: mlx-audio, whisper.cpp, the vLLM and Qwen3-TTS engines, and Soniox with `voice.api.set`.
2. **Built-in is pinned.** Speech-to-text is Cohere Transcribe 2 Nano ONNX int8 at revision `c0ae7fc1`, on onnxruntime-node 1.31.1. Read aloud is Canora Korean ONNX int8 at revision `ad11531a` with the voices `seoyeon` and `minjun`, on the same onnxruntime-node (see the amendment below; until #1626 it was Supertonic 3 through sherpa-onnx 2.0.3). Each file has a fixed URL, size, and digest in `apps/server/src/voice/pinned.ts`.
3. **Maru Server downloads it on request.** The app download carries none of it. **Install** in Settings makes Maru Server fetch the pinned files into `<data folder>/voice/`, check each digest, and record what it finished. A changed pin downloads again. Decision 6 of ADR 0034 changes from "Maru ships no engine" to "Maru ships no engine in the app, and downloads only pinned files the person asked for".
4. **Each engine runs in a child process.** Maru Server forks one worker per engine on first use and keeps it while it is used. The worker runs on the CPU with 4 intra-op threads and the arena and memory pattern off. Maru Server ends it above its memory cap (2 GB for speech-to-text, 1 GB for read aloud), after a timeout, or after 5 minutes idle, and starts a new one on the next request. A worker crash never takes Maru Server down.
5. **External comes first when chosen.** The registry order becomes `external`, then `builtin`. Saving an address is the person's choice from ADR 0034 decision 4. When the external server fails or is unreachable, the request moves to the built-in engine with no error in the chat. Clearing the address picks Built-in.
6. **The key is bound to its address.** The key is sealed with the address it was saved for. A new address without a new key sends no key.
7. **Old settings move once.** A saved GPU address becomes the External address. A saved Soniox key is deleted, and the next `voice.status` carries a one-time notice.

## Consequences

- Voice works on a fresh Linux x64 or Apple silicon server after one click and about 1 GB of download. Other systems need External.
- Maru now trusts two download sources (Hugging Face and the npm registry; GitHub releases until #1626). Pinned digests limit that trust to the exact bytes reviewed. A source that removes a file breaks new installs until the pin moves.
- The model conversion is a third-party upload. If it goes away, whisper.cpp medium is the fallback named in the benchmark.
- `voice.gpu.set` stays for older apps and sets the External address. Older servers lack `voice.install` and `voice.external.set`, so a newer app shows the update notice in place of the engine choice.
- A new engine is no longer one registry row. Adding one means a new pinned set or an External server that already speaks the OpenAI audio API.

## Amendment: Canora Korean for read aloud (#1626, 2026-12-09)

### Context

Supertonic 3 weights are under OpenRAIL-M, whose use restrictions travel with every copy. It also needed a second native program, sherpa-onnx, which loaded the model again for every sentence. The owner chose Canora Korean (`empiriolabsai/canora-korean`): a Korean fine-tune of Kokoro-82M with two voices, Apache-2.0, 82M parameters, and a 115 MB int8 ONNX file. Its model card does not name its training data. It says the voices are designed voices, not recordings or imitations of a real person, and that the weights may be used commercially. Nothing on the card or in the repository points to a non-commercial corpus such as KSS.

### Decision

1. **Read aloud is Canora Korean.** The built-in install pins `onnx/model_quantized.onnx`, `voices/seoyeon.bin`, and `voices/minjun.bin` at revision `ad11531a`, each with its size and SHA-256. sherpa-onnx and Supertonic 3 leave the pinned set, and an install deletes their folders.
2. **No Python.** The repository's one-file text-to-phoneme module is ported to TypeScript and runs in Maru Server. Tests compare it with the Python module on a fixed sentence set. The model runs on the onnxruntime-node that speech-to-text already installs, in its own resident worker with the same life rules.
3. **Each engine is ready on its own files.** An existing install fetches only the new items when the person chooses **Install** again, and speech-to-text stays ready while read aloud waits.
4. **The voice is a server setting.** `voice.tts.voice.set` picks `seoyeon` (default) or `minjun`, and `voice.status` returns it as `ttsVoice`. It is a new feature under spec 0048.

### Consequences

- Read aloud speaks Korean only. English is spelled letter by letter, so English replies need External.
- Numbers, dates, times, and prices are read by Maru's port of the model's rules. A bug fixed upstream must be ported by hand. The fixtures show where the port and the Python module differ.
- The model loads once per worker instead of once per sentence.
- If the training data turns out to be non-commercial, the pin must move to another model.
