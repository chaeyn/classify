# 0068. Voice: talk to a bot and hear its reply

- Status: accepted (slices 1–11 and voice calls Phase 1b implemented)
- Milestone: after M2
- Issue: #1512, #1603, #1626, #2328, #2827, #2861, #2868
- Related: [ADR 0034](../adr/0034-voice-engines-on-classify-server.md), [ADR 0036](../adr/0036-built-in-voice-engine-download.md), [ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md), spec [0009](0009-composer-controls.md) (composer controls), spec [0048](0048-joint-update.md) (feature lists), spec [0091](0091-settings-trim.md) (settings trim), spec [0130](0130-server-stt-live-interim.md) (server STT live interim transcription), [Set up voice](../voice.md)

## Goal

A person cannot talk to a bot or hear its reply. The composer's microphone button only says that voice input is coming.

Maru gets speech-to-text and text-to-speech behind one interface, `VoiceProvider`. Settings > Voice has two choices: a built-in engine that Maru Server downloads on request and runs on its own machine, and one external OpenAI-compatible server the person names.

This spec covers the whole feature. Slices 1 through 9 and 11 in [Delivery](#delivery) are implemented. Slice 7 replaced the engines of slices 1, 3, 5, and 6 ([ADR 0036](../adr/0036-built-in-voice-engine-download.md)). Slice 8 replaced Supertonic 3 with Canora Korean. Slices 10 and 11 ([ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md)) move speech-to-text to the device on macOS 26+ and iOS 26+ and add a GPU text-to-speech engine on Classify Server with Canora Korean as the CPU fallback. Slice 10 is implemented for macOS 26+ and iOS 26+, and slice 11 is implemented with MeloTTS.

> Slice 10–11 update: the desktop **Settings > Voice** section described below was removed by spec 0091. Voice engine setup is now CLI-only (`classify settings set --voice-install`, `--voice-install-gpu`, `--voice-external`, `--voice-key`, `--voice-speaker`); mobile Settings shows voice status, including on-device speech on iOS 26+ and GPU read-aloud state. Older app versions may still show the section.

## User stories

- I click the microphone in the composer and speak. I click it again. My words appear in the draft, and I fix one word before I press Enter.
- I hold the microphone button while I speak and let go. The text appears in the draft.
- My Maru Server has no speech engine yet. I click the microphone, and a notice says to install the built-in engine in Settings > Voice. I click **Install** there and watch the progress.
- I press Esc while recording. The recording is thrown away and nothing is transcribed.
- I press the speaker button on a bot reply and hear it. I press it again and it stops.
- I choose **External** in Settings > Voice and type my GPU server's address. Voice input now goes to the GPU server. When the GPU server is off, voice input still works through the built-in engine, and the chat shows no error.
- I turn on "Read replies aloud" in Settings > Voice and every new bot reply is spoken as it finishes.
- I use a hosted speech API. I type its address and paste its key, and choose **Save**. Only then does audio or text leave my machines.

## Scope / non-goals

| In | Out |
| --- | --- |
| `VoiceProvider` in Maru Server with streaming speech-to-text and text-to-speech | Mobile call UI and native speech-to-speech models |
| Hands-free voice calls with a bot on a paired device: server call session (Phase 1b), desktop call loop (Phase 1a) | Third-party chat apps and phone numbers (SIP) |
| Backends `external` and `builtin`, tried in that order | Bundling an engine binary or model weights in the app download |
| Voice input in the desktop composer | Wake words and always-on listening |
| A play button on bot replies and "read replies aloud" | Voice cloning setup, speaker identification |
| Settings for the engine choice, the built-in install, and the external address and key | Phone numbers (SIP) |

## Design

### Where engines run

Engines run in Maru Server, never in the desktop app ([ADR 0034](../adr/0034-voice-engines-on-classify-server.md)). The desktop app records and plays audio. It sends audio to Maru Server over the connection it already has.

Slice 10 changes this for speech-to-text where the device supports it: macOS 26+ and iOS 26+ run Apple's on-device `SpeechAnalyzer` / `SpeechTranscriber` instead of sending audio to the server, and server STT remains the fallback ([ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md)). Text-to-speech still runs on Classify Server; slice 11 adds a GPU engine tier on the server machine ahead of the CPU Canora Korean fallback.

### `VoiceProvider`

The server has one module, `apps/server/src/voice/`, with these shapes:

```ts
interface SttEngine {
  readonly id: string;            // "cohere-nano"
  readonly backend: VoiceBackend; // "external" | "builtin"
  readonly remote: boolean;       // true when audio leaves the Maru Server machine
  check(): Promise<{ ready: true } | { ready: false; reason: VoiceUnreadyReason }>;
  stream(audio: AsyncIterable<Uint8Array>, options: SttOptions): AsyncIterable<SttChunk>;
}

interface TtsEngine {
  readonly id: string;
  readonly backend: VoiceBackend;
  readonly remote: boolean;
  check(): Promise<{ ready: true } | { ready: false; reason: VoiceUnreadyReason }>;
  stream(text: AsyncIterable<string>, options: TtsOptions): AsyncIterable<TtsChunk>;
}
```

`SttOptions` is `{ language: string | null; signal: AbortSignal }`. `SttChunk` is `{ text: string; final: boolean }`. An engine that cannot stream reads all the audio and yields one final chunk. `VoiceUnreadyReason` is one of `not_installed`, `no_model`, `not_chosen`, and `unreachable`.

`TtsOptions` is `{ signal: AbortSignal }`. Each string in the text stream is one sentence. `TtsChunk` is `{ audio: Uint8Array; rate: number }`, PCM at `rate` samples per second. A text-to-speech engine yields at least one chunk for each sentence, in order, and picks the language of each sentence itself.

Audio between the desktop app and every engine is PCM, signed 16-bit little-endian, mono. Speech-to-text audio is 16 kHz, and an engine converts from it when its model needs another rate. Text-to-speech audio keeps the rate the engine makes, and every chunk names it, because resampling a 44.1 kHz voice to 16 kHz makes it audibly worse.

Speech-to-text and text-to-speech engines sit in two ordered lists, the registries. The order is the pick order: the `external` engine, then the `builtin` engine.

| Backend | Speech-to-text | Text-to-speech | Notes |
| --- | --- | --- | --- |
| `external` | `external` over `/v1/audio/transcriptions` | `external` over `/v1/audio/speech` | One OpenAI-compatible server the person names, with an optional key |
| `builtin` | `cohere-nano`: Cohere Transcribe 2 Nano ONNX int8 in a child process | `canora-korean`: Canora Korean ONNX int8 in a child process | Runs on the Maru Server machine, offline after the install |

### Picking and falling back

A request uses the first engine in the registry that is allowed and ready.

- An engine with `remote: true` is allowed only after the person chose it in Settings. A saved key alone is not a choice. An engine that is not chosen reports `not_chosen` and never receives audio or text. For the `external` engines, saving the server's address in Settings > Voice is the choice: Maru has no default address, and choosing Built-in clears the address and takes the choice back.
- `check()` decides ready. It looks for the installed files, or asks the external server for its models.
- When the picked engine fails during a request, the server gives the same audio to the next allowed and ready engine. For text-to-speech it gives the same sentence to the next engine. The person sees an error only when every engine failed.

### Speech-to-text sessions

A session is the audio of one utterance. Its states are `open`, `transcribing`, and `closed`.

- A session belongs to the connection that opened it. Each connection has at most one session. Opening a second session cancels the first.
- The server keeps the audio of an open session in memory only. It never writes audio to disk or to a log.
- A session holds at most 5 minutes of audio (9,600,000 bytes). A push past the limit is refused.
- The server drops a session and its audio when it closes, when it is cancelled, when its connection ends, and after 30 seconds with no push.

### Text-to-speech sessions

A text-to-speech session is the speech of one text, such as one bot reply.

- A session belongs to the connection that opened it. Each connection has at most one text-to-speech session, apart from its speech-to-text session. Opening a second one cancels the first, so pressing play on another reply stops the one that is playing.
- The server turns the text into speakable sentences when the session opens: it drops fenced code blocks, keeps the words of links and drops their addresses, drops bare addresses and Markdown marks, and splits on sentence ends and line breaks. A sentence longer than 200 characters is split again at the last comma or space before the limit. Sentence-sized input lets audio start before the whole reply is made.
- The app pulls audio. Each `voice.tts.read` returns the next piece of audio, making the next sentence only when nothing is waiting. The server holds at most one sentence of audio ahead of the app, so a slow or stopped app never piles audio in memory.
- The server drops a session when its last audio was read, when it is cancelled, when its connection ends, and after 30 seconds with no read.

### API

Every method is a new feature under spec 0048. Only a paired device can call them. A bot cannot.

| Method | Params | Result |
| --- | --- | --- |
| `voice.status` | none | `{ stt: VoiceEngineState[], tts?: VoiceEngineState[], gpuServer?: string \| null, builtin?: VoiceBuiltinState, external?: VoiceExternalState \| null, notice?: string, ttsVoice?: string, gpu?: VoiceGpuState }`, engines in pick order |
| `voice.stt.open` | `{ language: string \| null }` | `{ session }` |
| `voice.stt.push` | `{ session, audio }` | `{}` |
| `voice.stt.close` | `{ session }` | `{ text, engine }` |
| `voice.stt.cancel` | `{ session }` | `{}` |
| `voice.tts.open` | `{ text }` | `{ session }` |
| `voice.tts.read` | `{ session }` | `{ audio, rate, done }` |
| `voice.tts.cancel` | `{ session }` | `{}` |
| `voice.gpu.set` | `{ url: string \| null }` | the `voice.status` result. Kept for older apps |
| `voice.external.set` | `{ url: string \| null, apiKey?: string \| null }` | the `voice.status` result |
| `voice.install` | `{ target?: "builtin" \| "gpu-tts" }` (slice 11; omitted means `"builtin"`) | the `voice.status` result |
| `voice.tts.voice.set` | `{ voice: "seoyeon" \| "minjun" }` | the `voice.status` result |

`VoiceEngineState` is `{ engine, backend, remote, ready, reason }`. Slice 1 named it `SttEngineState`. `engine`, `backend`, and `reason` are plain strings on the wire, so an app built before a new engine still reads the answer. `reason` is `null` when `ready` is true.

`VoiceBuiltinState` is `{ phase, done?, total?, error? }`. `phase` is one of `missing`, `installing`, `installed`, `failed`, and `unsupported`, and is a plain string on the wire. `done` and `total` count bytes while installing. `error` says why the last install failed. `VoiceExternalState` is `{ url, keySaved }`, or `null` when Built-in is chosen. `notice` is `soniox_removed` once after the migration below. `ttsVoice` is the built-in text-to-speech voice, `seoyeon` until the person picks another. It is a plain string on the wire, so an app built before a new voice still reads the answer.

`VoiceGpuState` (slice 11) is `{ available: boolean, name: string | null, state: VoiceBuiltinState }`. It is optional on the wire. Engine reasons are plain strings; slice 11 adds `no_gpu` for `gpu-tts` on machines without a usable NVIDIA GPU.

`audio` is base64 of PCM in the format above, at most 131,072 bytes after decoding (about 4 seconds). `language` is a two-letter code or `null` to let the engine detect it.

`voice.stt.open` fails with `unavailable` when no engine is allowed and ready. `voice.stt.close` returns the trimmed transcript. The transcript is an empty string when the engine heard no speech.

`tts`, `gpuServer`, `builtin`, `external`, `notice`, and `gpu` are optional in the schema, so a new app reads the answer of an older server. An older app ignores the fields it does not know, and reads `gpuServer` as before.

`voice.tts.open` takes at most 20,000 characters. It fails with `unavailable` when no text-to-speech engine is allowed and ready, and with `invalid_params` when nothing in the text can be spoken. `voice.tts.read` returns base64 PCM of at most 262,144 bytes after decoding (about 3 seconds at 44.1 kHz), its rate in samples per second, and `done: true` with the last piece. A read while the server makes a sentence waits for it. `audio` can be empty only in the last piece.

`voice.external.set` takes an `http` or `https` address, such as `http://gpu-box:8000`, or `null` to choose Built-in. `apiKey` saves a key in the sealed secret store (`voice:external`), `null` removes it, and leaving it out keeps the saved key only when the address did not change. The key is stored with its address and is sent only to that address. The server never sends audio to an address before it is saved. Clearing the address deletes the key too. Saving a key while the secret store is locked fails with `locked`.

`voice.gpu.set` sets the same address as `voice.external.set` with no key, so an older app keeps working.

`voice.install` starts the built-in install and answers at once with `phase: "installing"`. A second call while one runs joins it. The app reads the progress with `voice.status` about once a second while the phase is `installing`. With `target: "gpu-tts"` (slice 11) it installs the pinned GPU text-to-speech pack instead and reports progress through `voice.status.gpu.state`; on a machine without a usable GPU it resolves with `phase: "unsupported"` and a short error. Installing one target does not cancel the other.

`voice.tts.voice.set` saves the built-in voice in the server's settings (`voice.tts.voice`) and refuses a name it does not know with `invalid_params`. The next sentence uses it, including a sentence of a reply that is reading. An External server keeps its own voice.

The `voice.stt.partial` event (`{ session, text, engine }`), delivered only to the connection that owns the session and only when that client reported `voice.stt.partial` in `features.report` (spec 0048). Partial events are never written to the SQLite event log. The built-in `cohere-nano` engine emits partials while the person speaks: each confirmed segment and an intermediate snapshot of the recent pending audio between segment cuts ([spec 0130](0130-server-stt-live-interim.md)), so the composer shows the text before release. External speech-to-text stays final-only while recording and emits its partials only while the close request runs. Text-to-speech uses a pull instead of events: the app plays one piece while it reads the next, which needs no new event kind and keeps memory bounded on both sides.

### Built-in install (slice 7)

`apps/server/src/voice/pinned.ts` lists the files of the built-in engine for Linux x64 and macOS arm64, each with a URL, a size, a SHA-256 or SHA-512 digest, and a target folder under `<data folder>/voice/`. Another system gets `unsupported`.

| Folder | Content |
| --- | --- |
| `cohere-nano/` | `preprocessor.onnx`, `encoder.int8.onnx`, `decoder.int8.onnx`, and `vocab.txt` from AugmentedHearing/cohere-transcribe-2.0-nano-onnx at revision `c0ae7fc1` |
| `runtime/node_modules/` | `onnxruntime-node` 1.31.1 with only this platform's binary, and `onnxruntime-common` 1.31.1 |
| `canora-korean/` | `model_quantized.onnx` (from `onnx/`) and `voices/seoyeon.bin` and `voices/minjun.bin` from empiriolabsai/canora-korean at revision `ad11531a` |

- Each file streams into `voice/.partial`, hashed as it arrives. A wrong size or digest deletes it and fails the install with the file's name. Archives unpack with the system `tar` into a scratch folder, then move into place with one rename.
- `voice/builtin.json` records the digest of each finished item. A later install skips those and fetches the rest. A changed pin fetches that item again.
- Each built-in engine is ready when the items in its own folders and `runtime/` are recorded, so an upgrade that adds a text-to-speech model leaves speech-to-text working. `phase` is `installed` only when every item is.
- An install deletes `voice/sherpa-onnx/` and `voice/supertonic/`, which the slice 7 install made.
- After an install that adds or replaces speech-to-text files, the server runs the worker's `prepare` step once. The first dictation does not build the memory-mapped copy. A prepare failure is logged and leaves the install `installed`.
- The install runs in the background of Maru Server. A failure leaves `phase: "failed"` with the reason. The phase is `installed` when every item's digest is recorded.

### Cohere Transcribe Nano engine (slice 7)

The engine `cohere-nano` is in the `builtin` backend. Its `check()` gives `not_installed` until the install finished.

- The engine forks one worker process, `voice/nano-worker.js`, when `voice.stt.open` starts it before the first utterance so the model loads while the person speaks. The session holds a warm lease until it closes or is cancelled. The worker loads onnxruntime-node from `voice/runtime` with the CPU provider, 4 intra-op threads, 1 inter-op thread, and the memory arena and memory pattern off.
- The worker loads the graphs from `cohere-nano/mapped/`, where each graph's weights, prepacked for this processor, sit in an external `<graph>.data` file that onnxruntime maps into memory. `mapped/stamp.json` names the platform, the processor model, the onnxruntime version, and the size and modification time of each source graph. When it is missing or differs, the worker first runs itself as a separate process with the argument `prepare`. That process deletes stale `.mapped-*` scratch folders, loads each pinned graph at the default optimization level with `session.save_external_prepacked_constant_initializers`, saves it with initializers of 1 KiB or more in `<graph>.data`, writes the stamp, and renames its scratch folder to `mapped/`. If the prepare step or loading `mapped/` fails, the worker loads the pinned graphs directly, as before. Measurements: [2026-12 speech-to-text memory](../perf/2026-12-voice-stt-memory.md).
- The worker releases the decoder before it encodes a chunk longer than 20 s, opens it again after the encoder, and releases it after the chunk, so the decoder's mapped pages are not resident during the encoder's peak. Chunks of 20 s or less keep the decoder for the next utterance. On Linux the worker starts with `MALLOC_MMAP_THRESHOLD_` at 1 MiB so glibc returns freed activation buffers instead of keeping them in the heap.
- Each utterance goes to the worker as 16 kHz PCM over IPC. The worker scales it so the peak is -3 dBFS, splits audio longer than 35 seconds at the quietest 100 ms between 20 and 35 seconds, and decodes each part greedily with the prompt `▁ <|startofcontext|> <|startoftranscript|> <|pnc|> <|verbatim|> <|xx|>`. `xx` is the session's language when the vocabulary has it, and `ko` otherwise.
- The server decodes while the person speaks. It cuts the buffered PCM at the first quiet 200 ms window after 15 seconds, forces a cut at the quietest window between 20 and 35 seconds, and trims leading and trailing silence with a level relative to the clip's peak. Each segment goes to the worker in order and its text is emitted as a partial. Between segment cuts it also decodes a bounded snapshot of recent pending audio to emit interim partials (spec 0130); the interim text never joins the confirmed transcript. At close only the final tail is left to decode and close returns the confirmed text.
- Utterances go to the worker one at a time. Cancel drops the waiting reply.
- Maru Server reads the worker's resident memory every 500 ms and ends it above 2 GB. It also ends a request after 120 seconds plus twice the length of the audio, and the worker after 5 minutes with no utterance. A crash, a kill, or an idle stop fails only the request in flight. The next utterance starts a new worker.
- The worker never writes audio to disk.

### External engines (slice 7)

The engines `external` for speech-to-text and text-to-speech are in the `external` backend and have `remote: true`. They talk to the one address saved with `voice.external.set`.

- `check()` asks `GET <address>/v1/models` with a 3-second limit. Speech-to-text picks a model whose id matches `asr`, `whisper`, or `transcri`, and text-to-speech one that matches `tts`, `speech`, or `omni`. A server that lists none of them gives `no_model`. No answer gives `unreachable`.
- With a saved key every request carries `Authorization: Bearer <key>`.
- Speech-to-text sends `POST <address>/v1/audio/transcriptions` with the audio as a WAV file, the model, `temperature` 0, and `language` when the session has one. It reads `text` from JSON, or `transcript.text.delta` and `transcript.text.done` from `text/event-stream` as partial and final chunks. A request is stopped after 60 seconds plus the length of the audio.
- Text-to-speech sends `POST <address>/v1/audio/speech` for each sentence with `model`, `input`, `voice`, `language`, and `response_format: "wav"`, and accepts WAV or raw 24 kHz PCM. A request is stopped after 60 seconds.
- A failure moves the utterance or sentence to the `builtin` engine with no error in the chat.

### Migration (slice 7)

Database migration 66 moves the old settings once.

- The saved GPU server address becomes the External address, with no key.
- A saved Soniox choice sets the one-time notice `soniox_removed`. At startup the server deletes the `voice:soniox` secret. The next `voice.status` returns the notice once, and Settings > Voice shows it.
- mlx-audio, whisper.cpp, vLLM, Qwen3-TTS, and Soniox engines are gone. Their programs and models stay where the person put them.

### Canora Korean text-to-speech engine (slice 8)

The engine `canora-korean` is in the `builtin` backend. It runs [Canora Korean](https://huggingface.co/empiriolabsai/canora-korean), an Apache-2.0 Korean fine-tune of Kokoro-82M, on the onnxruntime-node that speech-to-text installs. Its `check()` gives `not_installed` until the items of `canora-korean/` and `runtime/` are installed.

- Maru Server turns each sentence into phonemes itself, in TypeScript (`apps/server/src/voice/canora/g2p.ts`, ported from the model repository's `g2p_ko.py`). It reads numbers by the counter after them (Sino-Korean or native Korean), dates, times, prices, units, percentages, decimals, and Latin letters, then applies the standard pronunciation rules. Tests compare it with the Python module on a fixed sentence set (`g2p.fixtures.json`, made by `scripts/canora-g2p-fixtures.py`).
- The phonemes become ids from the model's 114-symbol vocabulary. A sentence of more than 500 phonemes is split at the last space before the limit, and the audio of the pieces is joined.
- One worker process, `voice/canora-worker.js`, loads `model_quantized.onnx` on first use with the CPU provider, 4 intra-op threads, 1 inter-op thread, and the memory arena and memory pattern off. Each request carries the ids and the voice name. The worker picks row `ids - 1` of `voices/<voice>.bin` (float32, 510 by 256) as the style, runs the model at speed 1, and answers 16-bit PCM at 24 kHz.
- Requests go to the worker one at a time. The worker shares its life rules with the speech-to-text worker (`resident.ts`): Maru Server ends it above 1 GB of resident memory, after 60 seconds on one piece, or after 5 minutes without a request, and a crash fails only the sentence in flight.
- A sentence with no Korean to say, such as one emoji, yields an empty piece.
- Speech stays in memory. Nothing writes it to disk.

### On-device speech-to-text (slice 10)

This slice follows [ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md). It applies to macOS 26+ and iOS 26+ only; every other system keeps the server engines above.

- **Desktop (macOS 26+).** A new native Node module (`apps/desktop/src/main/macos-speech.*`, built by its own script like the existing macOS modules) wraps Apple `SpeechAnalyzer` and `SpeechTranscriber`. The renderer keeps its existing 16 kHz mono signed 16-bit PCM capture from `capture.ts`; the main process feeds those chunks to the analyzer as `AVAudioPCMBuffer` and returns partial transcript updates while the person speaks and the final transcript after `finalizeAndFinishThroughEndOfInput`. Cancel discards the analyzer and its audio. Locale comes from the desktop **Settings → General → Voice input language** setting (`voiceLanguage` in `classify.voiceLanguage`, mirrored to `voice-language.json`): `auto` follows the app language (`ko-KR` for Korean, `en-US` otherwise) and an explicit BCP-47 tag is used regardless of the app language. The module exposes its supported and installed locales (`SpeechTranscriber.supportedLocales` / `installedLocales`) to the settings picker; older macOS and non-darwin builds list none and the picker offers auto, Korean, and English. When the locale's speech asset is not installed, the module asks the system to install it (`AssetInventory`); if the locale is unsupported or the asset cannot be installed, the module reports the `locale` or `assets` reason so the app can show a distinct notice and fall back to server STT with the resolved two-letter language code ([#2556](https://github.com/chaeyn/classify/issues/2556)).
- **Build rules for macOS.** The module compiles against the macOS 26 SDK when the build machine has it. When an older SDK builds the app (for example an older CI runner), the build script compiles a stub that reports unavailable, so existing builds and older Macs keep working. `NSSpeechRecognitionUsageDescription` and microphone usage text are added to the app's `extendInfo`. The app's minimum macOS version does not increase. Signed and notarized builds are produced by Maru Release with the macOS 26 SDK.
- **iPhone (iOS 26+).** A new Expo module (`apps/mobile/modules/classify-speech`, same layout as `classify-selectable-text`) captures the microphone with `AVAudioEngine` and runs `SpeechAnalyzer` / `SpeechTranscriber` with the `.progressiveTranscription` preset, gated with `@available(iOS 26, *)`. It exposes availability, the supported BCP-47 locale list, start with a locale, partial text events, stop returning the final text, and cancel. It resolves the requested locale with `supportedLocale(equivalentTo:)` and a language-code fallback, installs the speech asset when needed and checks `AssetInventory.status(forModules:)`, prepares the analyzer with `prepareToAnalyze(in:)`, and tracks the latest volatile and final text so stop returns the final result or the latest tracked text after a three-second wait. The mobile chat composer gets a microphone button (tap to start and stop, live transcript in the input, cancel, final text inserted into the draft at the caret without sending). Older iOS and Android have no device engine and use the server fallback when ready. `app.json` adds microphone and speech recognition usage strings.
- **Mobile dictation language.** The phone stores a dictation language separately from the app UI language in `classify.voiceLanguage`: `auto` (default), `ko-KR`, `en-US`, or another BCP-47 tag the device reports as supported. `auto` resolves to `ko-KR` when the app language is Korean and `en-US` otherwise; it does not infer from preferred device locales or region. Settings > Voice lists Same as app language, 한국어, English, and the native supported locales from `ClassifySpeech.supportedLocales`, with `auto`/`ko-KR`/`en-US` always present, duplicates removed, and other locales labeled with their BCP-47 tag. The on-device start receives the resolved BCP-47 tag; the server fallback receives its base language code (`ko-KR` to `ko`).
- **Live partials in the composer.** While recording, a provisional transcript appears in the composer input at the caret and each partial replaces the previous provisional segment instead of accumulating. The final transcript replaces the provisional segment and moves the caret to the end of the inserted text; cancelling, failing, or hearing no speech removes the provisional segment and restores the draft and original selection. Insertion adds a leading space when the text before it is non-empty and does not end in whitespace, and a trailing space when the text after it is non-empty and does not start with whitespace, as on the desktop composer. The voice strip shows the state, the resolved dictation language (한국어, English, or the BCP-47 tag), and cancel, with no duplicate transcript.
- **Fallback and selection.** The desktop `VoiceInput` state machine and `voice.*` server calls stay as they are. When the device engine is available and ready, the client uses it and does not open a server STT session; no audio leaves the device. If the device engine cannot run (unsupported OS or SDK, or an engine error), the client uses the existing server path (`external` when chosen, then `cohere-nano`). A missing locale or asset shows the on-device fallback notice first: on-device recognition does not support the language or lacks language data, so server speech recognition is used. Desktop macOS 26+ shows a distinct title-bar notice naming the language and then falls back. Other engine errors fall back silently. A refused microphone permission shows the existing microphone notice instead of falling back. A failed server fallback shows the existing notices. Both desktop and mobile send the resolved locale's two-letter language code (`ko`, `en`, and so on) to `voice.stt.open`, including when the setting is `auto`.
- **Server fallback stays.** `cohere-nano` and External remain available unchanged. On macOS 26+ and iOS 26+, installing `cohere-nano` is optional; it remains the fallback for older devices, non-Apple desktops, and failures.

### GPU text-to-speech engine (slice 11)

This slice follows [ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md).

- **Engine.** A new built-in text-to-speech engine `gpu-tts` (backend `builtin`, `remote: false`) joins the TTS registry. Pick order is `external` (only when the person chose an address), then `gpu-tts`, then `canora-korean`. If a sentence fails on `gpu-tts`, the same sentence goes to `canora-korean` with no error in the chat, as with other fallbacks.
- **Where it runs.** On the machine that runs Classify Server, only on Linux x64 with a supported NVIDIA GPU. Availability is probed from the server without adding native GPU dependencies to the Node process. Without a usable GPU the engine reports `ready: false, reason: "no_gpu"`; `canora-korean` remains the built-in engine and every other platform is unchanged.
- **Model choice and pin.** The engine ships no weights in the app. The model was chosen by a fixed benchmark on one RTX 5070 Ti 16 GB over 30 sentences (Korean, English, mixed Korean/English, numbers, technical terms). Requirements: natural Korean and English with per-sentence language choice (no letter-by-letter English), streaming audio per sentence, first audio chunk p50 ≤ 500 ms after the sentence is submitted, real-time factor ≤ 0.5, steady VRAM ≤ 6 GB, and a license allowing commercial use. MeloTTS (MIT) with the MeloTTS-Korean and MeloTTS-English checkpoints passed with first chunk p50 172.5 ms, p95 223.6 ms, real-time factor 0.044 median, and 1134 MB steady VRAM (see [the benchmark](../perf/2026-12-voice-gpu-tts.md) and `scripts/voice-gpu-tts-benchmark.py`). Qwen3-TTS 0.6B (Apache-2.0), CosyVoice 3 0.5B (Apache-2.0), and Chatterbox Multilingual (MIT) did not pass. The MeloTTS optimization is non-autoregressive, so each sentence is one audio chunk. The chosen weights, revision, and SHA-256 are pinned in `apps/server/src/voice/pinned.ts` like the other built-in engines, with the MIT license recorded on each model file. The worker disables BERT features and uses a deterministic tokenizer instead of the model card's unlicensed Korean BERT tokenizer; its phone sequences equal the original tokenizer on the 30-sentence set.
- **Worker and runtime.** The engine runs in its own child process with the same life rules as the other engines: one request at a time, memory cap (6 GB), exit after 5 minutes without requests, crash or timeout fails only the sentence in flight, and speech stays in memory. The GPU pack uses an optional pinned `uv` environment (uv 0.13.14, Python 3.12.16, hashed `gpu-tts-requirements.txt`) downloaded only when the person installs the GPU engine on a GPU machine, plus pinned MeloTTS code and NLTK data files. The worker writes no files at runtime. The CPU engines (`cohere-nano`, `canora-korean`) stay no-Python, and CPU-only machines never download the GPU pack or a Python runtime.
- **Install and status.** `voice.install` takes optional `{ target?: "builtin" | "gpu-tts" }` (default `"builtin"`). `"gpu-tts"` checks platform, GPU, and free disk (8 GB), downloads the pinned files with digest checks (the `uv` step verifies Python archive and wheel hashes), and reports progress through `voice.status.gpu = { available, name, state: VoiceBuiltinState }`, where `name` is the GPU model string or `null`. On unsupported hardware it finishes with `phase: "unsupported"` and an error message. Installing `"builtin"` is unchanged and still fetches `cohere-nano` and `canora-korean` for the CPU path. The CLI adds `classify settings set --voice-install-gpu`, and `classify settings get` prints GPU availability and state.
- **Voice and protocol.** `voice.tts.open`, `voice.tts.read`, and `voice.tts.cancel` are unchanged; every audio chunk keeps its sample rate. In this slice `gpu-tts` uses its default voice for the sentence's language. `voice.tts.voice.set` with `seoyeon` or `minjun` keeps selecting Canora Korean voices. `voice.status.tts` includes the `gpu-tts` engine with a plain-string reason (`no_gpu`, `not_installed`, or another existing reason), so older clients that ignore unknown engines are unaffected.

### Voice calls (Phase 1b, #2827)

Hands-free, two-way calls let a person talk to a bot without touching the chat composer. The client detects speech and numbers the turns. The server transcribes, answers, and speaks. Phase 1a adds the desktop call loop and transport adapter behind `CallTransport`; Phase 1b adds the server call session below.

**Capability.** `voice-call` is advertised in `app.version.features` when the server has the call session. Without it, or when the call socket cannot open, the client keeps the existing `voice.*` transport.

**Methods.** Every method is a new feature under spec 0048. Only a paired device calls them; a bot or the local CLI is refused.

| Method | Params | Result |
| --- | --- | --- |
| `voice.call.open` | `{ conversation, language: string \| null }` | `{ call, ticket, path, expiresAt }` |
| `voice.call.interrupt` | `{ call, turn }` | `{}` |
| `voice.call.close` | `{ call }` | `{}` |

- `path` is `/voice/call/<ticket>`. The ticket is single-use, short-lived (60 seconds), and bound to the device and the call, like `terminal.open`. An unknown, reused, expired, or mismatched ticket is refused with `403`.
- One open call is allowed per device. A second `voice.call.open` from the same device fails with `conflict`.
- Direct and team chats. A conversation that is missing fails with `not_found`. A `main` or `team` conversation is accepted; any other kind fails with `invalid_params`. For a team chat, the call bot is the bot in the team's `team_members` row with `role = 'leader'`, and `conversations.bot` is used only when it is that leader. A team with no leader row fails with `invalid_params` and a message saying the team has no leader.
- Only the device that opened a call may interrupt or close it; another device gets `forbidden`. `interrupt` and `close` are idempotent and return `{}` for a call that is already gone. `interrupt` applies to every turn up to and including `turn`, as described under Commit, merge, and cancel below.
- An unused ticket releases its call when it expires, and a lost socket or fatal error releases the call at once, so a new `voice.call.open` does not fail with `conflict`.
- Revoking the device ends its call and closes the call socket.

**Call socket.** The call uses a dedicated WebSocket at `/voice/call/<ticket>`. Audio is binary and control is JSON text.

Binary frame layout: byte 0 is the kind (`1` microphone, `2` speech), bytes 1–4 are the turn and bytes 5–8 are the sequence within that turn (unsigned 32-bit big-endian), then signed 16-bit little-endian mono PCM. Microphone audio is 16 kHz. The speech sample rate is in `speech.start`. A binary frame carries at most 131,072 bytes of PCM (131,081 bytes with the header) and must have an even PCM length. A control frame from the client is at most 4,096 UTF-8 bytes.

Client to server:

| Frame | Meaning |
| --- | --- |
| `{ type: "turn.start", turn }` | Speech detected. Turns strictly increase. |
| `{ type: "turn.end", turn }` | End of speech. |
| `{ type: "turn.cancel", turn }` | Drop this turn before it is committed, for a false start or mute. |

Server to client:

| Frame | Meaning |
| --- | --- |
| `{ type: "ready", call }` | The socket is bound to this call. |
| `{ type: "state", turn, phase }` | Phase is `listening`, `thinking`, `speaking`, or `working` (handed to the bot's normal model or a Worker). |
| `{ type: "transcript", turn, text, final }` | Transcript text; `final: true` carries the final transcript. |
| `{ type: "reply", turn, text }` | The next piece of reply text. |
| `{ type: "reply.reset", turn }` | Forget the reply text received so far for this turn. |
| `{ type: "speech.start", turn, rate }`, `{ type: "speech.end", turn }` | Bounds of one speech block, with its sample rate. |
| `{ type: "turn.done", turn, waitingFor, mergedInto? }` | Turn finished; `waitingFor` is `approval`, `choice`, `draft`, or `null`. `mergedInto` names the next turn when this turn's words were carried into it. |
| `{ type: "error", turn, code, message, fatal }` | `turn` may be `null`; `code` is `no_stt`, `no_tts`, `stt_failed`, `tts_failed`, `model_failed`, or `failed`. |

**Rules.**

- Both sides drop audio frames for a turn lower than the newest started or interrupted turn. Control messages for an older turn still apply: client `turn.end` and `turn.cancel` until its commit, and server `transcript` and `turn.done` for it. This makes `interrupt` safe although it travels on another connection. A `turn.start` at or below the newest started or interrupted turn is dropped because turns strictly increase.
- The server sends control frames in the order it creates them, also when earlier frames wait for the send buffer to drain.
- Barge-in is `voice.call.interrupt` for the old turn plus `turn.start` for the next one, in either order.
- A spoken turn is only ever an ordinary chat message. It never answers, approves, or dismisses a pending approval, choice, draft, or secret card, even when its words match an option. `turn.done.waitingFor` tells the client that a card is waiting, and the person answers it on screen. A normal typed message keeps its existing behavior, including resolving a waiting terminal ask or an open choice; the spoken path stores the message without those side effects.
- A handed-over request is announced aloud first, in the call's language. `ko` uses the Korean sentence and `en` uses "I'll hand this to the bot."; any other language falls back to English. When the call language is `null`, the transcript picks the language: Korean when it has Hangul, English otherwise. The Korean sentence is stored with Unicode escapes in `apps/server/src/voice/call-context.ts`. The request then runs on the bot's normal turn path, where permissions, approvals, audit, routing, and Workers apply. The bot turn starts without waiting for the notice to finish synthesizing or for a slow client; the notice is still spoken in full before any result speech, and `interrupt`, barge-in, and close still stop speech at once. Its result is spoken under the same turn unless the person has started a newer turn, and it always stays in the chat.
- Spoken replies use the small model configured for the `fast` task tier (`settings.task.fast`) through the existing model routing and account selection. No model or account is hard-coded. The model gets bounded recent history of the conversation, from earlier call turns and ordinary chat: at most 1,200 tokens including the compaction summary, which is capped at 300 tokens. It leaves out replaced messages, tool output, and card and secret contents, and the current transcript is sent once. If no fast model is configured, or the model fails before sending any reply text, the request is handed to the bot's normal turn with the same announcement. If the model fails after it has sent reply text, the turn fails with `model_failed`. The model has one tool, `handover`, which hands the request to the bot's normal turn path. It has no other tools, so permissions and approvals stay with the normal path.
- Speech-to-text uses the live decoder shared with `voice.stt.open` (`apps/server/src/voice/live.ts`). When the first ready engine is live, audio is segmented and decoded while the person speaks, and `transcript` partials with `final: false` are sent during the turn. At `turn.end` only the remaining tail is decoded. A live failure falls back to the next ready engine with the full turn audio. The final transcript, cancel, merge, and mute rules are unchanged.
- The final transcript and the reply are stored as ordinary chat messages. Audio is never stored or logged, and transcripts, tickets, and keys never appear in logs. API keys and provider tokens never reach the client; model errors are redacted before they are sent.
- A spoken message stored at commit always ends with a reply, a bot turn, or a visible error, also when the call closes or the server stops between the commit and the handover. A pending marker on the transcript is removed in the same transaction that stores a direct spoken reply, and a directly answered spoken message is not answered again by a later turn or after a restart. Later normal turns still see it and its reply as history. When the call closes during the direct reply, a running reply finishes and lands in the chat, and a failure with no open client hands the turn to the normal bot turn. On server start, any pending spoken transcript starts a normal bot turn, and shutdown hands over committed turns that have no outcome.

**Team calls (#2868).** `voice-call-team` is advertised in `app.version.features` whenever `voice-call` is, so a client can hide team call controls on servers built before team calls that advertise only `voice-call`. In a team chat the leader bot is the call bot and receives every spoken turn. The quick spoken-reply path stays leader-only, and its reply is stored with the leader as author. Spoken transcripts and replies keep their ordinary message storage in the team conversation, so they appear in the team thread. When a turn is handed to the normal turn path, the transcript becomes a routed team post answered by the leader: the stored user message gains `teamRoute` with the leader as the `answer`, and the turn carries `team_post_id` set to the transcript. The leader's normal turn therefore runs with the team answer note, the mention guard, and the ability to hand the work to a member with `classify team handoff` or to a Worker, and later team activity appears in the thread as usual. A pending spoken transcript left by a restart is recovered on server start for both direct and team conversations.

**Recap.** When a call ends by hang-up, lost socket, device revoke, fatal error, expiry, or shutdown, and at least one spoken turn was committed, the server writes one recap message into the conversation. The recap is an ordinary assistant message authored by the call bot, with empty text and a `voiceCall` payload:

```text
voiceCall: {
  callId,           // the call id
  startedAt,        // ISO timestamp when the call opened
  endedAt,          // ISO timestamp when the call ended
  durationSeconds,  // whole seconds, floored
  durationMs,       // milliseconds, max(0, endedAt - startedAt)
  transcript: [{ role: "user" | "assistant", text, at? }]  // at is epoch milliseconds
}
```

The transcript is the full call in order: committed user turns and their bot replies, including replies stored after the socket closed (a running direct reply, a handed-over bot turn, or a handover started on shutdown). It is stored once with the recap and is not repeated in the message text. A call with no committed turn writes no recap, and the recap is never duplicated across end paths. The recap is a stored message, not a socket frame; the protocol adds `voiceCall` as an optional field on assistant messages, so older peers ignore it, and apps render a recap card from it.

**Commit, merge, and cancel.** A turn is committed when its text is stored as a chat message. Only the server decides this, in one atomic step.

- If turn N+1 starts before N is committed, N is not stored on its own. Its words go in front of the words of N+1, and one message is stored. N ends with `turn.done { turn: N, waitingFor: null, mergedInto: N+1 }`. This can chain over several turns.
- If N+1 is cancelled or empty, the carried words are stored alone. The reply still uses turn number N+1, because audio frames for older turns are dropped. Words already heard in an uncommitted older turn are always carried into the next turn, even when the next turn starts before the older turn's transcript is ready.
- `interrupt(N)` before the commit never loses words. The server waits up to 2 seconds for the next `turn.start` and merges as above. If none arrives, it commits N normally. `interrupt(N)` after the commit cancels the direct reply and its speech. Once the request was handed to the bot's normal model or a Worker, it stops speech only and the work continues.
- `turn.cancel(N)` is valid until the words of N are committed, also after `turn.end` and after N ended with `mergedInto`. It drops the words of N only, including when they are already carried into a later turn, and keeps words that came from other turns. After the commit it is ignored. Carried words stay separate per source turn until the commit.
- To mute, the client cancels every uncommitted turn from the lowest number up, for example `turn.cancel(N)` and then `turn.cancel(N+1)`. The server applies them in the order received. When no words remain it stores nothing, sends no reply, and sends only `turn.done` for a turn that has not ended yet, never a second `turn.done`. A reply to words that were already committed continues.
- `voice.call.close` and a lost socket stop listening and speech only and drop words that are not committed. A reply that has started keeps running and lands in the chat as text. Only `voice.call.interrupt` cancels a direct reply. There is no resume in this phase; the client opens a new call.
- An empty transcript with no carried words stores nothing and sends only `turn.done`.
- Because the commit decision never yields, a `turn.start`, `turn.cancel`, `interrupt`, or `close` that races with it has exactly one outcome.

**Order and limits.**

- The `reply` pieces of a turn after its last `reply.reset`, joined, equal the stored reply text. Code blocks and URLs are left out of speech only.
- `reply.reset` is sent when reply text already sent for the turn will not be part of the stored reply: before a handover, when the spoken model takes text back with `text_taken`, when streamed text becomes tool narration in the normal bot turn, and when the final stored text differs from the streamed text in any other way. It may come several times in a turn, never after `turn.done`, and does not change `state`.
- `reply.reset` applies to text only. On reset the server does not start synthesizing further sentences of the withdrawn text, finishes the sentence in progress, and closes the speech segment with `speech.end`. A progress notice such as the handover notice is always spoken in full. Later speech uses a new `speech.start`, and the client plays segments in the order received. `interrupt`, barge-in, and close still stop speech at once.
- `turn.done` comes after the last `speech.end` of the turn. Playback state stays in the client.
- A turn may have several `speech.start` / `speech.end` pairs, for example the handover notice and later the result.
- Buffers are bounded in both directions. A turn holds at most 5 minutes of microphone audio (9,600,000 bytes); an incoming frame over the limit fails the turn. Outgoing control and audio frames wait while the socket buffer is above 1 MiB. When a speech buffer is full the server pauses generation instead of growing memory, and it never drops speech frames while the call is live. Speech audio is split into frames of at most 131,072 bytes, and reply text is streamed incrementally.
- The server checks the engines before it sends `ready`. A missing engine is reported as a fatal `no_stt` or `no_tts` error before `ready`, and the call is released. Engine failures during a turn send `stt_failed`, `tts_failed`, or `model_failed` with `fatal: false`, followed by `turn.done`, and the call stays open for the next turn.
- A lost socket, an expired unused ticket, or a fatal error releases the call at once.
- A malformed or oversized control or binary frame sends `error { code: "failed", fatal: true }` and closes the call. A WebSocket frame above the socket payload limit (262,144 bytes) is rejected by the socket layer and ends the call.

**Benchmark.** `scripts/voice-call-overhead.mjs` and `npm run bench:voice-call` measure stage delays from `turn.end`: to the final transcript, to the first model token, and to the first audio frame sent, plus the two derived stages between them. Each stage reports min, median, p95, and max over repeated turns. The script uses fake speech-to-text, text-to-speech, and model engines and labels its output as fake-engine server overhead only, not real latency and not the 800 ms real-engine target. Timings never include transcript text. Options simulate decoding, speaking, model, and speech timings (`--audio-seconds`, `--speech-ms`, `--stt-ms-per-second`, `--model-ms`, `--tts-ms`). A later real-engine run can pass real engines, audio, and a provider through `--engines <module>` or the exported `measure` options; Phase 1b does not run them. Real-engine measurement still needs the server's speech and GPU host.

### Duplex call mode (#2854)

An optional call mode runs a local full-duplex speech-to-speech model beside the default call mode. The default mode and every existing frame stay unchanged, and the default mode is the fallback. Protocol draft v0.1 was accepted as the base; v0.2 adds `lookbackMs` on `turn.start`, changes the hook settings to argument arrays, and states the mute and fallback frame rules; v0.3 adds the second-call `busy` fallback (no `conflict`), dropping microphone frames while a duplex call prepares, the `duplex_release_failed` notice value, handing a committed turn with no reply to the normal bot turn on close or loss, the frame-limit fallback, and the 2 s input lag bound. The desktop part and the live check remain open; the server, protocol, CLI, and this spec are implemented.

**Model and runtime.** The speech model is Haru-4B. The source and weights are pinned (see **Pins** below). Measurements from one run on a 16 GB GPU with short synthetic Korean audio:

| Runtime | Time to ready | First output | Peak GPU memory | Notes |
| --- | --- | --- | --- | --- |
| Haru plain server (`haru-server`, PyTorch torch codec) | load about 2–5 s, plus 0.8 s for the prompt | first frame after the prompt (measured frame time p95 27.8 ms, max 37.2 ms) | about 11.1 GiB (11,128 MiB) | WebSocket of the demo carries Ogg/Opus; the Python session API takes PCM directly |
| Haru plain server, other codec (triton) | load 1.67 s warm, plus a 22.4 s warmup | after warmup | about 11.4 GiB (11,388 MiB) | frame time p95 20.4 ms |
| Haru on vLLM-Omni realtime server | 71 s until ready | 17.85 s in one cold run | about 11.8 GiB (11,818 MiB) | one session, 1 GiB KV, max_model_len 8192 |

These are one-run measurements from the phase 0 spike, not targets. The server uses the plain runtime in an adapter worker: it is ready much sooner, needs no second network server, and its `DuplexSession` API takes 3200-sample float32 24 kHz PCM frames directly (`start()` once, then `step(user_pcm)` per 133 ms frame). The demo's WebSocket converts at the transport boundary to and from Ogg/Opus, which the call socket does not speak: the call socket carries 16 kHz signed 16-bit PCM in, and accepts any speech rate in `speech.start`. An adapter worker that resamples 16 kHz to 24 kHz in the server and calls `step` needs no Opus codec and no new npm dependency; adding an Opus npm dependency would still need resampling at both ends and buys nothing here.

**Facts that shape the design.** The model returns only its own words and never transcribes the user, so the existing speech-to-text still runs for the user transcript. It has no cancel or truncate event and kept talking for about 3 s after an interruption, so barge-in is enforced by the server dropping output and by the client stopping playback itself. It has no tool calls and short Korean replies often did not match the question, so the server routes requests that need tools, facts, or work to the bot's normal turn from the user transcript.

**Capability.** `voice-call-duplex` is advertised in `app.version.features` when the server has the duplex call mode. A client sends `mode: "duplex"` only after it sees this feature; an older server refuses the new field, so a new client opens a default call there. An old client never sends `mode` and never receives a new frame. The capability says the server build has the mode; `voice.call.duplex.status` says whether it is usable now.

**Methods and params.**

| Method | Params | Result |
| --- | --- | --- |
| `voice.call.duplex.status` | `{}` | `{ available: boolean, reason: string \| null, message: string \| null }` |
| `voice.call.open` | `{ conversation, language, mode?: "default" \| "duplex" }` (omitted means `"default"`) | unchanged `{ call, ticket, path, expiresAt }` |
| `voice.install` | `{ target?: "builtin" \| "gpu-tts" \| "duplex" }` | the `voice.status` result |

- `reason` is a plain string on the wire so an older client reads an unknown reason. Known reasons: `not_configured` (at least one hook setting is missing), `not_installed` (the pinned model pack is not installed and verified), `disabled` (the mode was disabled after a failed release), `release_failed` (a lease release is pending retry), `busy` (another duplex call is open, or the health or acquire hook reported busy), `starting` (a preparation is running), `health_failed`, `start_failed`, `runtime_failed`. `message` is a short English sentence for the person, or `null`.
- `voice.call.open` with `mode: "duplex"` binds the same ticket and socket as the default mode. Only a paired device can call any of these methods; a bot is refused.
- `voice.install { target: "duplex" }` installs and verifies the pinned model pack, its pinned Python source, and the pinned runtime on Linux x64 with a supported NVIDIA GPU. Progress appears in `voice.status.duplex` (the same `{ phase, done?, total?, error? }` shape as `builtin`), as an optional field so a new app reads an older server.
- The CLI sets the hooks with `classify settings set --voice-duplex-acquire <command> [args...] --voice-duplex-health <command> [args...] --voice-duplex-release <command> [args...] --confirm full-access`, clears one with `--no-voice-duplex-<name>`, and installs the pack with `--voice-install-duplex`. Each hook flag takes the executable and then every following token that does not start with `--` as its literal arguments; to pass an argument that starts with `--`, put it in a small wrapper script. `classify settings get` prints the hook argument lists and the duplex install state. Setting a hook requires the `full-access` confirmation and a person caller (`local` or a paired `client` device); a bot turn is refused with `forbidden`, even through the approval path, because a hook runs code on the host.

**Hook settings.** `settings.get` and `settings.update` carry an optional `voiceDuplex: { acquire, health, release }` where each value is an argument array (`string[]`, 1 to 64 arguments, each 1 to 1024 characters) or `null`. The first element is the executable and the rest are arguments. No setting for any of the three means the mode is unavailable with `reason: "not_configured"`; the server never runs a default host command. The server runs the array directly with `spawn(executable, args)`, never through a shell, so no splitting, quoting, variable expansion, globbing, pipes, or redirection happens. It runs with `cwd` set to a scratch folder, a fixed environment (`PATH`, `HOME`, `LANG`, `TMPDIR`, plus `CLASSIFY_DUPLEX_LEASE_ID` and `CLASSIFY_DUPLEX_DATA_DIR`), and no secrets. Each hook has a time limit (acquire 180 s, health 5 s, release 60 s) and captures at most 64 KiB of stdout and of stderr; output is not logged, only the outcome, the exit code, and a bounded tail of stderr in an error message. The whole prepare phase has a total time limit of 240 s from the start of `prepare` to `ready` or `fallback`; when it expires the server cancels the running hook or model start, runs release, and falls back with `reason: "start_failed"`.

| Hook | Exit 0 | Exit 10 | Any other exit, signal, spawn error, or timeout |
| --- | --- | --- | --- |
| `health` | the GPU is free for the speech model | another local model is serving a request (`busy`) | health check failed (`health_failed`); do not acquire |
| `acquire` | the lease is held and the speech model may run | the lease was not taken because another local model is serving or starting (`busy`) | acquire failed; run release to clean up |
| `release` | the lease is released and the host is restored | treated as failed | release failed: disable the mode, keep the lease record, notify the user |

- `acquire` is a lease: it must free the GPU used by another local model, keep that model from taking the GPU back while the call runs, and hold until `release` is called. The other local model's on-demand launcher has no lease method, starts again on any request, and refuses to start when a GPU already uses more than about 1 GiB; during a call its requests fail with 503. Between stopping that model and loading the speech model a request can take the GPU back, so the acquire hook is where a host prevents that (for example by stopping its restart path), and the release hook restores it. A busy exit code stops the server before it touches the other model: the server never acquires while the other model is busy.
- `release` is idempotent: running it when nothing is held exits 0 and changes nothing. The server calls it on hang-up, a lost socket, a fatal error, acquire failure, start failure, preparation timeout, server shutdown, and server start when a lease record exists. Each hook runs in its own process group; on timeout or cancellation the server sends SIGTERM to the group, then SIGKILL after a short bounded wait (500 ms), and waits for the close before anything else runs.
- The release argument array is stored with the lease record (file mode 0600) when the lease is written, so changing or clearing the hooks during a call does not change or lose the release of that lease; restart recovery uses the stored array too. The lease records the speech worker's pid and process start time right after the worker spawns, before the model loads, so a server crash during loading leaves a findable process; recovery stops an orphan worker before running release, only when both pid and start time still match. A failed start whose worker process does not close within the stop bound reports that failure with the same release failure handling: the lease is kept and the release hook is not run.
- `DuplexSpeechEngine.stop()` resolves only after the worker process has closed, with a bounded wait (5 s). Every path that stops a worker (hang-up, lost socket, failed start, timeout, abort, runtime failure, shutdown, restart recovery) waits for it before the release hook runs; if the process does not close, release is treated as failed: the lease record is kept and the mode stays disabled.
- The server writes the lease record (`<data dir>/voice/duplex-lease.json`) before it runs `acquire`, so a crash or restart finds the lease and releases it. A restart with a lease record runs `release`; on success it removes the record, and on failure it keeps the record, disables the mode, and reports `disabled` with a message.
- When `release` fails, the mode is disabled: later duplex requests are refused with `reason: "disabled"` (or retry the pending release). The server keeps the lease record for a retry, and the next duplex request or server start runs `release` again; a successful release removes the record and enables the mode. The call that was closing still closes normally; a live call gets the fallback message if the peer is still open. Otherwise the server uses the existing notice path: it sets the `voice.status.notice` value `duplex_release_failed`, once per lease (also on restart recovery), which the next `voice.status` reads and clears; the `voice.call.duplex.status` reason and message also stay set while the lease record remains.

**Preparation and socket handshake.** The duplex setup runs on the existing `/voice/call/<ticket>` socket, after the ticket is redeemed and the socket is bound. The client never receives a model address or token; the speech model runs in a child process of Classify Server. One duplex call at a time on the server; a second `voice.call.open { mode: "duplex" }` from another device while one is active gets a `conflict` (`busy` for the status), never a second model.

When `mode: "duplex"` is requested, the server sends these new server frames before it finishes setup:

| Frame | Meaning |
| --- | --- |
| `{ type: "prepare", phase, reason? }` | Preparation progress. `phase` is a plain string: `checking` (configuration, install, and file digests), `acquiring` (lease record, health hook, lease acquire hook), `loading` (model process start and prompt), `ready`, or `failed`. |
| `{ type: "fallback", mode: "default", reason, message }` | The same call moved to the default mode. `message` is visible to the person. |
| `{ type: "mode", mode: "default" \| "duplex", reason }` | The active mode of the call. Sent once after `ready` for a duplex request, and again when a runtime failure moves the call to `default`. `reason` is `null` unless the mode is `default` after a fallback. |

- Success: `prepare` frames (`checking`, `acquiring`, `loading`, `ready`), then the existing `ready { call }`, the existing initial `state { turn: 0, phase: "listening" }`, and `mode { mode: "duplex", reason: null }`. The default-mode initialize checks of speech-to-text and text-to-speech still run before `ready`, because speech-to-text supplies the user transcript and text-to-speech speaks notices and answers after a fallback; a missing engine still fails with the existing fatal `no_stt` or `no_tts` error.
- Busy or unavailable before any host change (`not_configured`, `not_installed`, `busy` from health, `disabled`, `release_failed`): the server sends `fallback { mode: "default", reason, message }`, then runs the unchanged default-mode initialize and sends the existing `ready`, initial `state`, and `mode { mode: "default", reason }`. The call stays open in the default mode.
- Start failure after acquire (acquire hook fails or times out, model files fail verification, the speech process exits or times out while loading): the server runs `release` (keeping the lease record and disabling the mode if it fails), sends `fallback { mode: "default", reason: "start_failed", message }`, and continues the same call in the default mode as above.
- No client frame is sent before `ready` in the default mode; in duplex mode the client starts microphone audio and `turn.start` only after it receives `ready` and `mode { mode: "duplex" }`. While a duplex call is preparing, the server drops microphone frames without an error and still queues control frames up to the existing limit (16 frames or 262,144 bytes); microphone frames over that limit do not end the call.
- The client must not run its own socket-open timeout while `prepare` frames arrive: preparation can take tens of seconds (hook plus model load), and each `prepare` frame proves the server is still working. The client's open timeout starts or resets on connect and resets on every `prepare` frame, and applies only between frames.
- While preparing, the server queues at most the existing bounded frame queue (16 frames or 262,144 bytes) and fails the call with the existing fatal error when it overflows. `voice.call.close`, a lost socket, or shutdown during preparation aborts the running acquire hook or model start, waits until the hook process group and the speech worker process have stopped (the worker close is awaited), and then runs release exactly once; an unused ticket and the 240 s prepare limit abort the same way. The lease record is removed on success, or kept with the mode disabled if release fails.

**Frames in duplex mode.** The client keeps sending the existing client frames (`turn.start`, `turn.end`, `turn.cancel`, `voice.call.interrupt`, `voice.call.close`) and the existing binary microphone frames (kind 1, 16 kHz PCM). In duplex mode `turn.start` gains an optional integer `lookbackMs` (0 to 2000); the default mode ignores the field. The client sends `turn.start` only after 240 ms of speech (360 ms during playback), so the start of the words was already streamed under an older turn number or 0. The server keeps the last 2 s of microphone PCM in memory in arrival order with whatever turn tag it had, in a buffer that is never stored or logged and is cleared when the call ends or moves to the default mode. On `turn.start` it takes the last `lookbackMs` (default 1000 ms when the field is absent) of that buffer and puts it in front of that turn's speech-to-text audio; it uses only what it has, never audio an earlier turn already gave to speech-to-text, and never sends lookback audio to the speech model again. Lookback counts toward the per-turn audio limit. `turn.start` with lookback on a cancelled turn is not reused because `turn.cancel` clears the buffer. In duplex mode the client streams microphone audio continuously in real time for the whole call, including silence, at about one 133 ms frame per send: before the first `turn.start` the turn field is `0`, and after a `turn.start` it is the newest started turn. The client still detects speech and sends `turn.start` / `turn.end` / `turn.cancel` for each user utterance. The server feeds every microphone frame, in arrival order, to the speech model (resampled to 24 kHz, 3200 samples per model frame), and separately feeds frames tagged with the current listening turn to the existing speech-to-text pipeline. Audio frames for a stale turn are still dropped for the speech-to-text side by the existing rule but are not dropped from the speech-model feed.

**Mute and mode change (v0.2).** While the client is muted it sends silent PCM at the same pace and cancels every uncommitted turn with `turn.cancel`, as in the default mode. The server clears the lookback buffer on `turn.cancel`, so audio of a cancelled turn never comes back through lookback in a later turn. After a fallback the client sends audio only during speech; microphone frames already under way, silent or tagged with 0 or an older turn, are dropped without an error and never end the call. A turn that is listening when a fallback happens keeps the audio it already has and continues in the default mode. The default-mode client drops the new frames and ignores `lookbackMs`.

**Overlap, mute while answering, and transcript order (desktop cases).** The model may start its answer before the person stops speaking. After `speech.start` or `state { phase: "speaking" }`, microphone frames with the same turn number keep flowing to both the speech model and speech-to-text; `turn.end` is accepted when the speech ends, the full transcript is stored once as the user message, and the turn has one reply stored after it. A reply that settles before the transcript is committed waits for the commit and is then stored after the user message, never before it. While the model is answering, `turn.cancel` on an uncommitted turn withdraws the turn: no user message, no stored reply, no bot turn, `reply.reset` and `speech.end` when output was sent, and late model audio and text are dropped (the withholding state, as after an interrupt). For a committed, unknown, or finished turn, `turn.cancel` is ignored without an error, the call stays open, and the committed turn still ends with its reply; a cancel that arrives just after the commit takes this path. The lookback buffer is cleared on every `turn.cancel`, including these ignored ones.

Server frames in duplex mode reuse the existing frame meanings and add only `prepare`, `mode`, and `fallback`:

| Topic | Frames | Rule |
| --- | --- | --- |
| User transcript | `transcript { turn, text, final }` | From the existing speech-to-text pipeline: partials while the person speaks when the engine is live, then `final: true`. Commit, merge, and cancel follow the default rules unchanged. Both sides are stored as ordinary messages: the user transcript at commit, the model reply as an assistant message with `post: "reply"` and `voiceReplyTo` the user message. |
| Model reply text | `reply { turn, text }`, `reply.reset { turn }` | Model text deltas for the turn, sent as they are produced. A reply belongs to the newest started turn when its first non-quiet frame is emitted. `reply.reset` withdraws the text shown for the turn (barge-in, delegation, runtime fallback); pieces after the last reset join to the stored reply. `reply` pieces of a turn that ends without a stored reply are withdrawn before `turn.done`. |
| Model reply audio | `speech.start { turn, rate: 24000 }`, binary kind 2 frames `{ turn, seq }`, `speech.end { turn }` | 24 kHz signed 16-bit mono PCM from the speech model. A speech block starts at the first non-quiet output frame of a segment and ends at the first quiet frame after it; a turn may have several blocks. Binary frames carry at most 131,072 bytes of PCM as before. |
| Turn phases | `state { turn, phase }` | `listening` when the newest turn is not being answered; `thinking` while a turn's transcript is resolving; `speaking` while model or text-to-speech audio of the newest turn is streaming; `working` while a delegated request runs on the bot's normal turn. Because the model is full duplex, `speaking` may overlap the next turn's `listening`; `state` describes the newest turn the server is reporting. |
| Turn end | `turn.done { turn, waitingFor, mergedInto? }` | Sent after the transcript is resolved and committed (or merged) and the model has been quiet for the settle window (5 model frames, about 667 ms) since the last non-quiet frame of that turn; a turn with no model reply also ends after the settle window. If a reply was stored, the pending marker is cleared with it; if the model produced no reply text at all, the turn is handed to the bot's normal turn so a committed spoken message always ends with a reply, a bot turn, or a visible error. `mergedInto` works as in the default mode. |
| Quiet frame | none | A model output frame with no text and audio whose RMS is below −44 dBFS (int16 sample RMS 200). The server computes it for the settle and late-audio rules; it is never sent. |

**Barge-in and late audio.** On `voice.call.interrupt { call, turn }` or a new `turn.start` while a turn is speaking, the client stops playback at once itself: it discards queued speech audio and the reply text shown for the withdrawn turn, and does not wait for the server. The server then:

1. Drops any model audio and text of the withdrawn turns (every turn at or below the interrupted turn), sends `reply.reset` for a withdrawn turn that had reply text, and closes its open speech block with `speech.end`.
2. Enters a withholding state: every model output frame is discarded. A frame is quiet when it has no text and its audio RMS is below −44 dBFS; a non-quiet frame resets the quiet count. The model sends no cancel or truncate event, so it keeps generating the withdrawn speech for about 3 s; the server tells that late audio from the next answer by a quiet gap: after at least 2 consecutive quiet model frames (about 266 ms), the first non-quiet frame is the candidate start of the next answer.
3. Starts the next answer only when a turn newer than the interrupted turn has started, the quiet gap has passed, and the frame is non-quiet. That frame starts the reply for that newer turn; until then all output stays discarded. If the client interrupts without starting a new turn, all model output is discarded until it does.
4. Withdrawal does not store the withdrawn text and does not mark work done. The interrupted turn's committed user message stays in the chat; if the turn had started a delegated bot turn, the bot work continues and only its speech is stopped, as in the default mode.

**Delegation.** The speech model has no tools. The server routes a user request to the bot's normal turn when it needs tools, facts, or work, using a deterministic router on the user transcript (live partials and the final transcript) and never on model text: questions (a question mark or a question word in English or Korean), work and tool verbs (send, search, check, find, open, read, write, create, delete, set, run, fix, remind, schedule, play, book, call, and their Korean equivalents), and long transcripts (over 80 characters) delegate; short greetings, thanks, acknowledgements, and small talk stay with the speech model. When the router delegates a turn:

- The server mutes the speech model for that turn: it stops forwarding model audio and text, withdraws output already sent for the turn with `reply.reset` and `speech.end`, and discards model output until the delegation finishes.
- The server speaks a short notice first through the existing text-to-speech engines, in the call's language: `ko` uses the Korean sentence stored as Unicode escapes in `apps/server/src/voice/call-context.ts` ("\uc7a0\uae50\ub9cc\uc694, \ud655\uc778\ud574 \ubcfc\uac8c\uc694."), and `en` or any other language uses "Let me check on that." The notice is spoken in full before result speech, and `interrupt`, barge-in, and close still stop speech at once.
- The server sets `state { phase: "working" }` and runs the bot's normal turn path from the stored user transcript, with its permissions, approvals, audit, routing, and Workers, exactly as the default mode's handover does. The result is spoken under the same turn unless a newer turn started, and always stays in the chat.
- Speech model text is never treated as a command, an approval, or proof that work is done. It is only reply text: it never starts a bot turn or a Worker, never answers or dismisses an approval, choice, draft, or secret card, and never clears a pending card. Only the user transcript is routed.
- When the delegated result has finished speaking, the server unmutes the speech model with the same quiet-gap gate as barge-in, so stale muted output is dropped and the next user turn is answered normally. The speech model's context card is fixed at call start and is not updated with the result.

**Context card.** At model start the server builds a bounded system card from the Korean no-greeting persona template (`duplexCardTemplate` in `apps/server/src/voice/call-context.ts`), with the bot's name in `[당신의 이름]` and the fallback name `Haru`. It then adds only the compaction summary from `spokenHistory`, capped at 300 tokens, when one exists. Raw recent conversation lines, the bot description, replaced messages, tool output, and card, secret, and approval contents are left out because the #2854 tuning measured silence and history echoes from raw history and self-introduction overlap from the generic card. The card is clipped to 4,000 characters, the limit the plain runtime's session endpoint accepts, and never contains keys, tokens, secrets, or memory exports. The card is sent to the model process over the local pipe only.

**Rendering, fallback, and storage.**

- Any start or runtime failure moves the same call to the default mode without a new ticket, sends `fallback { mode: "default", reason, message }` and `mode { mode: "default", reason }`, and keeps committed words: a committed turn whose duplex reply was withdrawn is answered by the existing spoken-reply path (the `fast` tier model with the `handover` tool), and uncommitted words continue through the unchanged default commit, merge, and cancel rules. A turn already delegated to the bot's normal turn keeps running.
- Runtime failure sources: the speech process exits or reports an error, a frame step times out (10 s), the model session reaches its frame limit (27,000 frames, 60 minutes, reported as `done` by the worker), the lease release fails while the call is live, or the model cannot be fed. Messages are fixed English sentences, never host paths or stderr contents.
- The model input queue is bounded to 2 s of microphone audio (64,000 bytes at 16 kHz mono 16-bit). When the model falls behind real time, microphone frames beyond that bound are dropped rather than growing the delay; lookback and speech-to-text still see them where they arrived in a listening turn.
- On `close`, a lost socket, or shutdown during a duplex reply, reply text already sent is stored. A committed turn that reached close, a lost socket, or device revoke with no reply text (and was not withdrawn by an interrupt and has no running bot turn) is handed to the normal bot turn at once instead of waiting for a restart; shutdown keeps its existing handover. A turn withdrawn by an interrupt never starts a normal bot turn. Audio is never stored or logged. The speech model process is stopped and awaited, then the lease is released on every close path.

**Speech-to-text beside the model.** The existing speech-to-text pipeline stays unchanged. The built-in `cohere-nano` engine runs on the CPU (ONNX CPU provider, 2 GB memory cap) and takes no GPU memory, so it fits beside the speech model on a 16 GB GPU; the `external` engine is remote and uses no local GPU either. No GPU speech-to-text engine exists in the pick order, so the server never has to move speech recognition off the GPU. Text-to-speech is used only for notices and for answers after a fallback; the GPU text-to-speech worker adds about 1.1 GB, and if it cannot fit, the registry falls back to the CPU Canora Korean engine as usual. The speech model worker has a memory cap of 24 GB of host RAM, a 120 s start limit, and a 10 s frame step limit; a breach fails the call to the default mode. The built-in `cohere-nano` engine is the only local speech-to-text engine and runs on CPU; the `external` engine is remote. The server has no speech-to-text engine that needs the GPU, so the pick order never selects one that competes with the speech model.

**Model worker tuning.** `duplex-worker.py` loads the bundled synthetic Korean voice reference with `haru.audio.load_audio` and `prepare_reference` and passes it to `DuplexSession`. Each call start creates `DuplexConfig(codec_backend="auto", temperature=0.7, top_k=25, top_p=1.0, eop_bias=0.0, max_frames=27000)` and keeps the DRY defaults; lowering `temperature` or `top_p` was measured to produce only PAD frames and total silence. On each microphone frame the worker raises `eop_bias` to 0.6 after the user speech ends and three consecutive quiet microphone frames (RMS below `200/32768`), and resets it to 0 when a non-quiet model frame appears or the next voiced microphone frame arrives. This keeps reply latency low without the pre-speech overlap and reference echo of a static `eop_bias` of 0.6. The server resampler keeps incomplete frame input between microphone sends, so frames below 4,268 bytes still produce model frames in order. Non-quiet model frames produced before the first `turn.start` are held for up to 15 frames and emitted under the first turn once it starts.

**Pins.**

- Model source: `higurashi-ai/haru` commit `91b2450779f1afdf1a877d7e3ff08c519ab50995`, Apache-2.0. The runtime files the worker imports are pinned individually by URL, size, and SHA-256 (`apps/server/src/voice/pinned.ts`), with the upstream `LICENSE` and `THIRD_PARTY_NOTICES.md`; the source is never installed from a floating reference. `audio.py` is pinned with them (3,177 bytes, SHA-256 `cde6acd2be2b24dfdc32ef80d707f2bcd6699312d6d5215ec9639c7aa29aa76b`) for `load_audio` and `prepare_reference`.
- Weights: `higurashi-ai/Haru-4B` revision `8d6e83bcd3701a76fc27a764965665da1df7da78`: `config.json` (2,735 bytes, SHA-256 `ff29b2dab25780d33fe1ea8efc3d1364d31e7bef95b0b08514b935305ba2f427`), `tokenizer.json` (19,989,325 bytes, SHA-256 `06b9509352d2af50381ab2247e083b80d32d5c0aba91c272ca9ff729b6a0e523`), and `model.safetensors` (10,540,113,510 bytes, SHA-256 `ad2c3534ef6bd88525e22e5da3ac4fb739368406bf3b1c852cbafbade647c0fa`). The weights and the Haru license notices are listed in `THIRD_PARTY_NOTICES.md`; the model is Apache-2.0 and includes VibeVoice acoustic tokenizer weights (MIT, Copyright (c) 2025 Microsoft).
- The installer verifies each file's size and digest as it downloads. Before use, the server verifies the install manifest and re-hashes the pinned files (cached per server run by file size and modification time) during the `checking` phase; a mismatch reports `not_installed` and never starts the model. Tests never download weights or start the real model; the server never downloads weights at start. The Python runtime uses the full hashed lock in `apps/server/src/voice/duplex-requirements.txt`; its third-party top-level modules (torch, transformers, tokenizers, safetensors, numpy, huggingface_hub, soundfile, scipy) are all in the lock. The default worker command runs `apps/server/src/voice/duplex-worker.py` as it is, and the server build copies every Python worker, requirements lock, and the bundled Korean voice reference `apps/server/src/voice/duplex-reference.wav` into `dist/voice`.
- Voice reference: `apps/server/src/voice/duplex-reference.wav` is a 24 kHz mono synthetic Korean clip generated for this project with gTTS (no real recording), 13.7 s before `prepare_reference` trims silence to 13.5 s. It ships with the repository and is not downloaded.

**Protocol compatibility.**

- Old client, new server: the old client sends no `mode` and receives only the existing frames in default mode; `voice.call.open`, `voice.status`, and the call socket are unchanged.
- New client, old server: the new client checks `voice-call-duplex` before sending `mode: "duplex"` or calling `voice.call.duplex.status`. Without the feature it opens the unchanged default call. A new client also parses an old `voice.status` without `duplex`. A new client shows team call controls only when the server advertises `voice-call-team`; an old server that advertises `voice-call` but not `voice-call-team` refuses team conversations, so the client hides the controls rather than show the refusal.
- New server, new client in default mode: no new frames are sent when `mode` is omitted or `"default"`.

**Desktop responsibilities.** The desktop team implements these; the server cannot do them:

- Show the mode choice and the `voice.call.duplex.status` reason when the mode is unavailable.
- Start microphone audio only after `ready` and `mode { mode: "duplex" }`. Stream it continuously in real time in duplex mode (including silence), keep detecting speech for `turn.start` / `turn.end` / `turn.cancel`, send `turn.start` only after 240 ms of speech (360 ms during playback) with `lookbackMs` (default 1000), and stop streaming on close. While muted, send silent PCM at the same pace and cancel every uncommitted turn.
- After a fallback, send audio only during speech; a turn that is listening keeps its audio and continues in the default mode.
- Run microphone echo cancellation (AEC) on the microphone audio: the speech model hears the microphone all the time, including its own speech from the speaker, so without echo cancellation it hears itself and can answer or interrupt itself. When the device or OS cannot run echo cancellation, the client plays with headphones-only advice or keeps the default mode.
- Do not run its own socket-open timeout while `prepare` frames arrive; reset the open timeout on each `prepare` frame and start it again between frames.
- Show preparation progress from `prepare`, then the active mode from `mode`; show `fallback.message` visibly and continue the same call in the default mode without reopening it.
- Start playback only after `mode { mode: "duplex" }` and `speech.start`, play at the stated rate (24,000 for model audio), and queue segments in order.
- On barge-in or `voice.call.interrupt`, stop playback and discard queued audio and shown reply text for the withdrawn turn immediately, locally, without waiting for the server; ignore late audio for withdrawn turns; clear reply text on `reply.reset`.
- Keep the microphone streaming while `working` and play the bot's result speech when it arrives; stop speech at once on interrupt or close, while the bot turn continues.
- Handle mid-call `fallback` by switching the same call's UI to the default call behavior and showing the message.

**Security and approvals (duplex).** Hooks run host code with no shell interpolation, fixed time limits, and bounded output; only a person with the `full-access` confirmation can set them, and a bot turn is refused even through approvals. The lease record contains only the call id, device id, server pid, and start time; no host path or model name is stored or logged. The renderer never receives a model address, token, or port. The model process runs locally, reads only the installed pinned files, and has no network access. Model text never triggers tools, approvals, or storage other than an ordinary assistant reply message.

**Not verified.** The live checks (time to a ready call, end-of-speech to first audio, interruption to silence, peak GPU memory with speech-to-text, restore time) and Korean quality with real speech need the GPU host and a person; `scripts/voice-duplex-live-check.mjs` writes the run but is not run here.

### On-Call voice call UI (#2861)

The desktop presents a live call as a phone call instead of a status strip. The server, protocol, and socket frames are unchanged by this section; the recap message is an optional desktop `Message` field.

**Composer call bar.** While a call runs, or after it fails, the call bar renders inside the composer frame instead of above it. It shows a green elapsed timer (`m:ss`, counted from the call start, labelled Call duration for screen readers), the polite phase text, the duplex mode label, partial transcript and streamed reply text, waiting line, and turn error as before. Mute, transcript, and the red hangup X are circular icon buttons with accessible labels; the transcript button is a toggle with `aria-pressed` that shows or hides the live bubbles in the floating card. The failure bar keeps Retry and End call. The duplex/default mode menu, preparation phases, and fallback notice stay on the call start control and bar.

**Floating card and dimmed thread.** While a call is active, the thread behind it dims and blurs and receives no pointer input. A floating card centered over the thread shows the bot and user avatars with dotted waveforms: green (`--text-success-primary`) for the bot and orange (`--text-orange-primary`) for the user. A waveform animates only while its party is active and only when reduced motion is not requested; otherwise it is still. The card also shows the phase and timer, live user transcript and bot reply bubbles (hidden when the transcript toggle is off), waiting and turn-error notes, a fallback note, and a step reading Messaged {name} while the call is in the working phase, where {name} is the bot or a Worker name supplied by the call. The active party mapping is: listening (user), thinking, speaking, and working (bot), starting (neither), and muted while listening (neither).

**Keeping the call across chats.** The call belongs to the session it started in, not to the mounted chat view. Opening another chat keeps the call running: the composer bar and floating card stay available, and the sidebar shows Voice call in progress with the bot name. The bar and card offer Return to {name}, which opens the call's chat. Starting a call in another chat asks for confirmation ("End the current call and start a new one?") and, on End and switch, ends the current call and starts the chosen default or duplex call in the current chat. Only one call runs at a time. Hiding the page and window close still end the call; page unmount no longer does. Retry on a failed call starts it in the call's own chat.

**Recap and transcript.** `Message` accepts an optional `voiceCall: { callId, durationMs, transcript: { role: 'user' | 'assistant', text, at? }[] }`. When present, the thread renders a recap card instead of a bubble, titled `recap of our {duration} voice call` (duration `m:ss`), with a View transcript button. The button opens a dialog titled Voice call transcript that lists each user and bot turn with its time when `at` is set; an empty transcript shows a short empty line. The recap is rendered from the stored message, so it remains when the chat is reopened. The server stores the recap and transcript; this desktop change does not add server or protocol code, and fake mode seeds a synthetic recap for UI audit and tests.

**Verification.** Vitest covers timer and phase mapping, composer controls, transcript toggle, other-chat return and retry, the switch prompt, recap and transcript rendering, and the sidebar indicator. An Electron layout test renders the composer with the call bar and the floating card at narrow and wide widths, checks for overflow, checks that the bar sits inside the composer frame, the card stays above the composer, the thread is blurred and dimmed, and keyboard Space activates the focused transcript toggle. `scripts/ui-audit.mjs` covers listening, speaking with partial transcript, working with Messaged, muted, other chat open with the call running, ended recap, and the transcript dialog in light and dark, English and Korean.

### Desktop composer

The microphone button in the full composer starts voice input. Compact composers still have no microphone.

| State | Button | What happens |
| --- | --- | --- |
| idle | Microphone icon, label "Voice input" | Click or hold starts |
| starting | Disabled | The app asks for the microphone and opens the session |
| recording | Stop icon in the accent color, label "Stop recording", elapsed time beside it | Audio streams to the server as it is captured |
| transcribing | Cancel label, working indicator | The server decodes the last segment. Click or Esc cancels. Typing stays available |

- A click starts recording and a second click stops it. Holding the button for 500 ms or longer makes it push-to-talk: the release stops the recording.
- The composer microphone does not show the selected voice input language. The language comes from **Settings → General → Voice input language**, separate from the app language; `auto` follows the app language.
- While recording and while the last segment is decoded, partials appear directly in the composer input at the caret. Each partial replaces the previous interim range, the final transcript replaces it without duplication, and cancel removes the interim range and restores the cursor. Text already in the draft and text typed outside the interim range stay in place.
- When recording stops, the transcript stays in the draft at the caret and the text box takes focus. The app does not send the message. Speech recognition gets words wrong, and a sent message cannot be taken back.
- Esc while starting, recording, or transcribing cancels and discards the audio. Leaving the conversation does the same.
- Recording stops by itself at 5 minutes and transcribes what it has.
- The app keeps no audio. Each captured chunk goes to the server and is released.

Notices use the title-bar toast, as other composer feedback does:

| Case | Notice |
| --- | --- |
| The server predates `voice.stt.open` | The update notice of spec 0048 |
| No engine is ready | For the built-in CPU engine, to install it with `classify settings set --voice-install`; for `gpu-tts`, with `classify settings set --voice-install-gpu`. For another engine from an older server, what is missing and that the setup guide has the steps |
| The microphone is refused or absent | "Maru cannot use the microphone." with where to allow it |
| Nothing was heard | "No speech was heard." |
| On-device speech does not support the selected language | Names the language and says Classify Server is used instead |
| The on-device speech asset cannot be downloaded | Names the language and says Classify Server is used instead |
| Transcription failed | "Voice input failed." with the server's message |

macOS needs `NSMicrophoneUsageDescription` and the `com.apple.security.device.audio-input` entitlement. The main process asks macOS for microphone access before the first recording.

### Playing replies (slice 2)

Each finished bot reply gets a speaker button, "Read aloud", in its actions row, when the server has `voice.tts.open`. A reply that is still streaming has none.

| State | Button | What happens |
| --- | --- | --- |
| idle | Speaker icon, label "Read aloud" | A click opens a session |
| loading | Stop icon, label "Stop reading" | The server makes the first sentence |
| playing | Stop icon in the accent color, label "Stop reading" | Pieces play back to back. The app reads the next piece while one plays |

- A click while loading or playing stops: the app cancels the session and stops the sound at once.
- Only one reply plays at a time in the app. Pressing another reply's button stops the first one.
- Leaving the conversation stops playback.
- The app keeps no audio. It plays each piece and lets it go.

Notices use the toast the conversation already uses for failed actions:

| Case | Notice |
| --- | --- |
| No text-to-speech engine is ready | For the built-in engines, to install the CPU engine with `classify settings set --voice-install` or the GPU pack with `classify settings set --voice-install-gpu`. Otherwise what is missing. Both with a **Setup guide** action |
| Nothing in the reply can be read aloud | "This reply has nothing to read aloud." |
| Playback failed | "Read aloud failed." with the server's message |

A server without `voice.tts.open` shows no speaker button. The button appears after the server updates.

Slice 4 adds the **Read replies aloud** switch in Settings > Voice (`maru.voice.read-replies-aloud` in local storage). When enabled, every new finished bot reply in the visible conversation is read aloud automatically without replaying existing history or older loaded messages. A new reply stops the previous one cleanly, and turning the switch off or clicking **Stop reading** stops playback at once.

### Settings > Voice (slices 2, 4, 7, 8; removed by spec 0091)

Spec 0091 removed this desktop page. Voice engine controls are now CLI-only (`classify settings set --voice-install`, `--voice-install-gpu`, `--voice-external`, `--voice-key`, `--voice-speaker`) and mobile Settings shows voice status. The description below is kept for older app versions.

Settings has a Voice section with two parts.

- **Playback** (when the server supports `voice.tts.open`): the **Read replies aloud** switch, then **Voice**, a segmented control with **Seoyeon** and **Minjun** that calls `voice.tts.voice.set`. A server without `voice.tts.voice.set` shows the update notice of spec 0048 in that row and is never called.
- **Voice engine** (when the server supports `voice.install`): a segmented control with exactly two choices, **Built-in** and **External**.
  - The **Built-in engine** row is always shown. It says **Installed**, shows **Install**, shows a progress bar with megabytes while installing, shows the failure with **Retry**, or says **Not available on this system**. Under External its description says it takes over when the external server is unreachable.
  - Choosing **External** shows the address field and an optional masked key field with **Save**. Nothing is sent before **Save**. The field refuses an address that is not `http` or `https` inline. A saved address shows **Reachable** or **Unreachable, using the built-in engine**, **Remove key** when a key is saved, and **Check again**.
  - Choosing **Built-in** while an address is saved calls `voice.external.set` with `null`.
  - The one-time `soniox_removed` notice shows as a line under the card.
  - A **Setup guide** button opens the guide.

A server without `voice.status` shows the update notice of spec 0048 in place of the section. A server with `voice.status` but without `voice.install` keeps Playback and shows the update notice in place of Voice engine.

### Engines that must not ship

- Stock Kokoro-82M has no Korean voice. Canora Korean is a Korean fine-tune of it under the same Apache-2.0 license.
- Piper's Korean voice is CC BY-NC-SA, which forbids commercial use.
- Supertonic 3 weights are OpenRAIL-M, which restricts use. The slice 7 install downloaded them. Slice 8 removed them from the built-in install.
- A text-to-speech model trained on a non-commercial corpus such as KSS. The Canora Korean model card does not name its training data. It says the voices are designed voices, not recordings or imitations of a real person, and that the weights may be used commercially.
- A GPU text-to-speech candidate whose weights or training data forbid commercial use. The same license rule applies to the slice 11 model.

### Delivery

| Slice | Content |
| --- | --- |
| 1 (first implementation) | `VoiceProvider` speech-to-text shapes, the registry, sessions, the `voice.*` methods above, the `whisper-cpp` engine, voice input in the desktop composer |
| 2 | `TtsEngine`, text-to-speech sessions, `voice.tts.*`, the `supertonic` engine, the speaker button on replies; the `vllm` speech-to-text engine in `gpu-server`, `voice.gpu.set`, Settings > Voice |
| 3 (replaced by 7) | Qwen3-ASR through mlx-audio as the default `local` engine on a Mac |
| 4 (implemented) | "Read replies aloud" toggle in Settings > Voice |
| 5 (replaced by 7) | `api` backend (Soniox STT + TTS) with a sealed key and an explicit choice in Settings |
| 6 (engines replaced by 7) | Qwen3-TTS on the GPU server, partial-text events (`voice.stt.partial`) from streaming engines |
| 7 (implemented) | Two choices ([ADR 0036](../adr/0036-built-in-voice-engine-download.md)): the downloaded built-in engine (`cohere-nano`, `supertonic`) and one External server with an optional key. Removes mlx-audio, whisper.cpp, vLLM, Qwen3-TTS, Soniox, and `voice.api.set`. Migration 66 |
| 8 (implemented, #1626) | Canora Korean replaces Supertonic 3 and sherpa-onnx as `canora-korean`, with a TypeScript text-to-phoneme port, a resident worker, and the voice choice (`voice.tts.voice.set`, `ttsVoice`) |
| 9 (implemented, #1921) | Warm the built-in engine on `voice.stt.open`, decode segments while recording, partials during recording, install-time prepare, and cancel while the last segment decodes |
| 10 (implemented, #2328) | On-device speech-to-text on macOS 26+ (desktop native module) and iOS 26+ (Expo module and mobile composer microphone): Apple `SpeechAnalyzer` / `SpeechTranscriber`, partials and final text into the draft, audio never sent to the server, server STT as fallback ([ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md)) |
| 11 (implemented, #2328) | GPU text-to-speech on Classify Server: `gpu-tts` engine ahead of `canora-korean`, MeloTTS Korean and English (MIT) pinned by a 30-sentence benchmark, optional pinned `uv` GPU pack install (`voice.install { target: "gpu-tts" }`, `--voice-install-gpu`), `voice.status.gpu`; Canora Korean stays the CPU fallback |
| 12 (Phase 1b implemented, #2827) | Hands-free calls: `voice-call` capability, `voice.call.open` / `interrupt` / `close`, dedicated `/voice/call/<ticket>` WebSocket with bounded binary/JSON frames, turn phases, barge-in, the `fast`-tier spoken-reply model with the `handover` tool, bounded conversation history, normal-turn handover with a language-matched spoken announcement, fallback to the normal turn when the fast model is missing or fails before text, live speech decoding with partial transcripts, card-safe spoken turns, card waiting state, `reply.reset` for retracted reply text with reset speech segments, durable committed spoken turns with restart recovery, and the fake-engine stage-overhead benchmark. The desktop call loop and `CallTransport` adapter are Phase 1a under the same issue |
| 13 (server, protocol, CLI, and spec implemented; desktop and live check open, #2854) | Duplex call mode: `voice-call-duplex` capability, `voice.call.duplex.status`, `mode` on `voice.call.open`, `prepare` / `mode` / `fallback` server frames, pinned Haru-4B model pack and adapter worker, host hooks for acquire, health, and release with a durable lease, preparation and release on every close path, the existing speech-to-text beside the model, quiet-gap barge-in with late-audio dropping, the deterministic delegation router with a spoken notice and the normal bot turn, runtime fallback to the default mode, `voice.install { target: "duplex" }`, and the live-check script |
| 14 (server, protocol, and spec implemented; desktop UI and live check open, #2868) | Team calls: `voice.call.open` accepts team conversations with the team leader as the call bot, spoken transcripts and replies stay in the team thread, handed-over spoken turns become leader-answered team posts that can hand work to a member or a Worker, team pending transcripts recover after restart, and one stored recap message with the full transcript (including replies stored after the socket closed) is written per non-empty call across every end path |

## Security & approvals

- Audio stays on the Maru Server machine unless the person chose a remote engine. A remote engine that is not chosen never receives audio or text, and the registry enforces that in one place. The External address and key (`voice.external.set`, `voice.gpu.set`) and the install (`voice.install`) are only for a paired device. A bot cannot call them. The key lives only in the sealed secret store (`voice:external`), bound to its address, and is never in a status or an error message.
- The server holds audio in memory for one utterance and drops it when the session ends. Nothing writes audio to disk. Logs carry the engine name, the duration, and the outcome, never audio or transcript text.
- The transcript goes into the draft. The person sends it, so voice input needs no approval of its own.
- `voice.*` methods refuse bot callers. A bot cannot open the microphone, and the microphone is only read while the button shows the recording state.
- `tar` and `unzip` run with a fixed argument list. Reply text never reaches a program: Maru Server turns it into phoneme ids, and the CPU text-to-speech worker receives only the ids and a voice name from a fixed list. The GPU text-to-speech worker receives the sentence text over a local pipe, loads local pinned files only, and has no network access at runtime.
- The install downloads only the pinned URLs and keeps only files whose size and digest match. The speech-to-text worker runs with a 2 GB memory cap, the CPU text-to-speech worker with a 1 GB cap, and the GPU text-to-speech worker with a 6 GB cap, so a bad input cannot exhaust the server's memory.
- Synthesized speech stays in memory. Logs carry the engine, the number of sentences, and the outcome, never the text.
- Slice 10: when the device speech engine is active, speech is processed by the system speech framework on the device and no audio or transcript goes to Classify Server. Speech assets are managed by the operating system. The same microphone permission and recording-state rules apply as for the server path.
- Slice 11: the GPU pack downloads only pinned URLs with size and digest checks, only on an explicit install on a GPU machine, and runs in a child process with a memory cap, timeout, and idle unload like the other engines. Reply text goes only to the local GPU worker unless the person chose External.
- Duplex call mode: setting a hook runs code on the host, so it needs the `full-access` confirmation and a person caller; a bot turn is refused. Hooks run without a shell through a fixed argument list, with time limits, bounded output, and no secrets in the environment. The lease is durable and released on every path; `acquire` is never run while `health` reports busy. The speech model runs in a local child process over a pipe with pinned, digest-verified files; the renderer never receives a model address or token. Model text is only reply text and never a command, an approval, or proof that work is done.
- Voice calls (Phase 1b): the call socket is bound to the device and call through a single-use ticket, and revoking the device ends the call. Every control and binary frame is validated; buffers are bounded per frame, per turn, and on the socket. Microphone audio and synthesized speech stay in memory and are never stored or logged. Logs carry outcomes, not transcripts, audio, tickets, or keys. A spoken turn is stored as an ordinary chat message without resolving pending approval, choice, draft, or secret cards. The spoken-reply model has only the `handover` tool, so permissions, approvals, and audit stay on the bot's normal turn path. Provider errors are redacted before they reach the client.

## Test plan

- Protocol: schemas accept and refuse the params above. The methods are in the feature list.
- Registry, with fake engines: pick order, a remote engine that is not chosen is skipped, the next engine answers when the first fails, every engine failing gives one error.
- Sessions: the 5-minute limit, one session per connection, the idle drop, the drop when the connection ends, cancel, and that a closed session keeps no audio. A live engine is warmed on open and held until close, its segments are decoded while recording and emitted as partials, and cancel aborts a segment decode. Interim decodes are throttled, single in-flight, skipped while a segment decode is pending or the pending audio is silent, composed with confirmed text, ignored after close or cancel, and an intermediate failure never reaches the final transcript or fallback.
- PCM segmenter: the quiet cut after the minimum, the forced cut at the maximum, the final tail, silence-only audio, quiet speech, odd-byte pushes, and the non-destructive `peek()` window. `scripts/voice-stt-latency.mjs` measures whole-clip and live release latency through the real built-in engine.
- Speech-to-text worker, with a fake onnxruntime-node: the memory-mapped copy is made once and loaded on every start, is made again when a source graph changes, the original graphs load when the copy cannot be made, the decoder is reopened for each long chunk, and one decoder is kept across short recordings.
- `cohere-nano` engine, with a stub worker: transcripts, error replies, the memory cap, the timeout, the idle stop, a crash and restart, cancel, and `not_installed`.
- Install, with a fake HTTP server: progress, a checksum mismatch and a resumed install, archive members, a 404 and a short download, a changed pin, and `unsupported`.
- Speakable text: code blocks, links, addresses, and Markdown marks; sentence splits; the 200-character split; text with nothing to speak.
- Text-to-speech sessions, with fake engines: pull order and `done`, pieces at most 262,144 bytes, at most one sentence made ahead, one session per connection, the idle drop, the drop when the connection ends, cancel during a sentence, and falling back to the next engine for one sentence.
- `canora-korean` engine, with a stub worker: 24 kHz audio for each sentence in the chosen voice from one process, the phoneme ids, a long sentence split under 500 phonemes, an empty piece for a sentence with no Korean, an engine error, and `not_installed`. The text-to-phoneme port equals the Python module on every sentence of `g2p.fixtures.json`, and every symbol it makes is in the model's vocabulary.
- `voice.tts.voice.set`: the next sentence uses the new voice, `voice.status` returns it, an unknown name is refused, and a bot is refused.
- `external` engines, with a fake HTTP server: the Bearer key, the multipart request, partial events, a failure falling back to `builtin`, and that nothing is sent before an address is saved.
- `voice.external.set` and `voice.gpu.set`: saving, clearing, the key bound to its address, and refusing a bot caller.
- Migration 66: the GPU address moves, the Soniox key is deleted, and the notice shows once.
- Desktop: the speaker button's states, one reply at a time, stop, the notices, and the Settings > Voice section.
- Composer: click to start and stop, hold to talk, Esc cancels, the transcript lands at the caret without sending, and each notice in the table.
- `npm run ui:audit`: `composer-voice-recording` and `composer-voice-unavailable` replace `composer-voice-notice`. Slice 2 adds `reply-read-aloud` and `settings-voice`. Slice 7 adds `settings-voice-missing`, `-installing`, `-failed`, `-external`, and `-unsupported`. Slice 8 adds `settings-voice-minjun`.
- By hand: a real install into an empty data folder, real Korean speech through the real worker with its peak memory, and 50 Korean sentences through the installed Canora Korean worker under a 2 GB memory scope, transcribed again by the built-in speech-to-text (`scripts/voice-tts-measure.mjs`). Speech-to-text peak memory, load time, RTF, and CER on FLEURS Korean through the real worker (`scripts/voice-stt-measure.mjs`).
- Slice 10 (device STT): desktop tests with a mocked native bridge cover device-first selection (no `voice.stt.*` calls, no audio sent), partials, final text into the draft without sending, cancel, fallback when the engine is unavailable or fails, and the microphone-permission notice; native build compiles a stub on an older SDK and the real module on the macOS 26 SDK. Mobile tests with a mocked Expo module cover start, partials, stop, cancel, draft insertion, and server fallback. Evaluation set: at least 40 sentences (20 Korean, 20 English) with technical terms and quiet/noisy recordings; measure CER/WER, first-partial latency, release-to-final p50/p95, and renderer long tasks against `cohere-nano`. Targets: first partial ≤ 300 ms after speech starts; release-to-final p50 ≤ 400 ms and p95 ≤ 800 ms for utterances ≤ 15 s.
- Slice 11 (GPU TTS): registry pick order and sentence fallback to Canora Korean; `check()` on GPU, no GPU (`no_gpu`), and not installed; install target `gpu-tts` progress, unsupported platform or GPU, disk check, checksum mismatch, and independent installs; `voice.status.gpu` schema; CLI `--voice-install-gpu`; a fake GPU worker for timeout, crash, memory cap, idle unload, and cancel; benchmark script `scripts/voice-gpu-tts-benchmark.py` and the 30-sentence Korean/English/mixed set with first-chunk p50 ≤ 500 ms, RTF ≤ 0.5, and steady VRAM ≤ 6 GB on one RTX 5070 Ti (measured 172.5 ms, 0.044, and 1134 MB).
- Voice calls (Phase 1b): `voice-call` and `voice-call-team` in the feature list, an old server without the capability, and the three methods failing for a bot or the local CLI; `voice.call.open` for a direct chat, a team chat with the leader from the team leader row as the call bot, a team with no leader refused with a reason, a missing conversation (`not_found`), another conversation kind (`invalid_params`), and a second call on the same device (`conflict`); ticket single use and expiry, wrong path, wrong device on `interrupt` or `close`, idempotent `interrupt` and `close`, and a revoked device ending the call.
- Team calls (#2868): leader bot identity in spoken replies; transcript and reply storage in the team thread; a handed-over team turn going through the normal leader turn path with its team post, team answer note, and handoff setup; recovery of a pending team transcript after restart; direct default and duplex calls unchanged.
- Call recap: opening a call records its start time; ending a call with a committed turn writes exactly one assistant recap message with `voiceCall` (`callId`, `startedAt`, `endedAt`, `durationSeconds`, `durationMs`, and the ordered `transcript`) on hang-up, lost socket, device revoke, fatal error, and shutdown, including a reply stored after the socket closed; repeated end paths write no second recap; an empty call, a cancelled-only call, an expired unused call, or a call with no committed turn writes none; protocol parsing accepts the optional assistant `voiceCall` field and old messages without it.
- Voice call socket and session, with fake STT, TTS, and model engines: every phase transition, including `working`; barge-in while thinking and while speaking in both frame orders; stale-turn audio frames dropped in both directions while control messages for an older turn still apply; a next turn that starts before the older turn's transcript is ready carries the older words without loss; malformed and oversized JSON and binary frames; the 4,096-byte control limit and per-turn audio limit; backpressure pausing generation when the speech buffer is full without losing frames; STT, TTS, and model failures with the matching error code and the call staying open; a missing engine reported before `ready` that releases the call; a disconnect stopping listening and speech; and live decoding that sends partial transcripts during the turn, aborts on cancel, falls back to the next engine, and merges with the next turn.
- Voice call turns: `close` and a lost socket mid-reply still store the full reply as chat text and cancel no reply; `close` with uncommitted words stores nothing; `interrupt` after commit cancels a direct reply; interrupt after handover stops speech only while the work completes and is stored; a spoken turn whose text equals a choice label leaves the card pending and reports `waitingFor: "choice"`; a waiting terminal ask is not cancelled; handover announces aloud before `working` with Korean for `ko` or a Korean transcript and English for other languages, starts the bot turn while the notice is still being synthesized or a slow client is blocked, runs the bot's normal turn path with its permissions and cards, speaks the result, and stores it in chat; no fast model or a fast failure before text hands over to the normal turn, while a failure after text reports `model_failed`; a queued handover waits behind an active bot turn without blocking a later spoken turn; every stored spoken message ends with a reply, a bot turn, or a visible error, including on shutdown between commit and handover, on close before handover, and after a restart with a pending transcript; a directly replied transcript is not answered again by recovery or a later turn and stays in normal turn history; the spoken model receives bounded recent history from earlier calls and ordinary chat without replaced, tool, card, secret, or duplicate rows; a long generation in another or the same conversation does not block a spoken reply.
- Voice call reply reset: `reply.reset` is sent for streamed text before handover, `text_taken` in the spoken model, streamed text stored as tool narration, and any other final stored text that differs; pieces after the last reset join to the stored reply; no reset is sent when no reply piece was sent since the last one, and none after `turn.done`; a reset finishes the sentence in progress, stops further sentences of the withdrawn text, closes the segment with `speech.end`, speaks the handover notice in full, and starts later speech in a new segment; `interrupt`, barge-in, and close still stop speech at once.
- Commit, merge, and cancel: merging over two and three turns with one stored message and `mergedInto` on the earlier turns; the next turn cancelled stores carried words alone under the next turn number; the next turn empty stores carried words alone under the next turn number; `interrupt` before commit with a following `turn.start` merges, and without one waits up to 2 seconds and commits normally; `turn.cancel` before commit drops only that turn's words, also after `turn.end` and after that turn merged into the next one, and after commit is ignored; cancelling a merged turn keeps only the later turn's words; cancelling every uncommitted turn (mute) stores nothing, sends no reply, and sends only one `turn.done` for the turn that has not ended yet; cancelling a turn that races with the commit has exactly one outcome; muting while an earlier committed reply is speaking does not stop that reply; an empty transcript with no carried words stores nothing and sends only `turn.done`; a reopen succeeds right after a dropped socket and after an unused ticket expired; reply pieces after the last reset joined equal the stored reply; `turn.done` comes after the last `speech.end`; a turn can have two speech segments; a slow client pauses generation without lost frames.
- Benchmark: `scripts/voice-call-overhead.mjs` runs with fake engines, reports the stage delays from `turn.end` to the final transcript, first model token, and first audio frame with median and p95 over repeated turns, includes no transcript text, and labels its result as fake-engine server overhead only, never as real latency or meeting the 800 ms target.
- Duplex call mode: protocol schemas for the `mode` param, `voice.call.duplex.status`, the three new frames, the `duplex` install target, `voice.status.duplex`, and the `voiceDuplex` hook settings; the default-mode frames and old-peer answers are unchanged and an old server without the capability refuses the new param; `voice.call.duplex.status` for not configured, not installed, busy, disabled, and available; hook argument arrays passed without a shell, timeouts, bounded output, exit codes 0, 10, and other, and the total prepare time limit; a hook setting refused without `full-access`, refused for a bot turn, and allowed for a person caller; horizon of lease record written before acquire, health busy and acquire busy falling back without touching the lease, acquire failure running release, release idempotent, release on hang-up, lost socket, `voice.call.close` or a lost socket during prepare cancelling acquire and releasing the lease, preparation timeout, failed start, shutdown, and restart recovery from a lease record; release failure keeping the lease, disabling the mode, reporting the reason and message, and retrying on the next request or restart; a second duplex call refused with conflict; preparation progress frames and the success handshake; fallback before ready and mid-call without losing committed words; a fake speech server for the whole flow: continuous microphone feed, user transcript from the existing engine, stored user and assistant messages, model text never starting a tool turn, barge-in dropping late audio and text for the withdrawn speech, the quiet gap telling late audio from the next answer, late audio without a new turn discarded, the quiet gap not splitting a continuous reply, a reply at first non-quiet frame, and the settle window ending a turn; delegation from partial and final transcripts, notice first, mute while working, normal bot turn with its cards and approvals untouched, notice language, and unmute after the result; runtime failure moving the same call to default and answering the committed turn through the existing spoken-reply path; a fake model process failing to start and crashing; digest verification before use; the live-check script exists and prints the five measurements without being run in tests.
- Duplex live check (open): a person runs `node scripts/voice-duplex-live-check.mjs` on the GPU host against a real Classify Server and reviews the five measurements and the Korean quality before the mode is offered by default.

## Open questions

- The issue says push-to-talk sends the transcript as a message. This spec puts it in the draft instead. A setting can add send-on-release after people have used it.
- `language` is `null` (detect) in slice 1. Detection is weak on short clips. A per-person language setting may be needed.
- The model conversion is a third-party upload. If it disappears, the pin must move to another source or model.
- Canora Korean speaks only Korean and spells English letter by letter. Slice 11's GPU engine covers English and mixed replies on GPU machines; CPU-only machines still read English letter by letter until a second CPU model is chosen.
- Slice 11's v1 model is MeloTTS with its default voice per language. Its GPU voice names and whether its presets are exposed through `voice.tts.voice.set` remain open; `ttsVoice` stays a plain string on the wire.
- Slice 10 does not switch language inside one utterance; the voice input language setting picks a locale, with `auto` following the app language (`ko-KR` or `en-US`). Mixed-language dictation accuracy is measured in the evaluation set and may need later handling.
- The Canora Korean model card does not name its training data. If it turns out to be non-commercial, the pin must move.
- The worker has not been measured on macOS arm64, including whether onnxruntime maps the external weights there and whether the prepacked copy loads. The glibc mmap threshold is Linux-only; decoder eviction applies on both platforms.
- Voice calls (Phase 1b): the protocol draft v0.4 is agreed with the desktop side. Whether `reply` needs sentence boundaries aligned with audio, whether the client needs a playback-finished message, and whether `working` is shown differently from `thinking` stay open until Phase 1a answers them.
- Real-engine end-of-speech to first-audio measurement is not done yet; the current benchmark with fake engines measures server overhead only. The 800 ms target needs the server's speech and GPU host, and the Phase 1a desktop call loop measures end to end on a device.
- Duplex call mode: the desktop call loop and UI for duplex mode are not implemented here; the protocol draft v0.1 was posted on #2854 and accepted as the base, and v0.2 changes the hook settings to argument arrays. The live check and a person's judgment of Korean quality are open. The Haru plain runtime has no cancel event, so the quiet-gap rule is a heuristic; the 2-frame gap and 5-frame settle window may need tuning with real speech. The pinned runtime requirements use pinned direct versions rather than a full hashed lock; a hashed lock can follow when the install is tested on the GPU host. Whether the speech model should be restarted with a new context card after a delegated result stays open.
- Team calls: the desktop call UI in team chats (#2862), the mobile UI (#2863), the desktop mapping from the protocol `voiceCall` field to its renderer message, and a live check with real engines remain open.
