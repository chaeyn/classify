# 0068. Voice: talk to a bot and hear its reply

- Status: accepted (slices 1–9 implemented)
- Milestone: after M2
- Issue: #1512, #1603, #1626
- Related: [ADR 0034](../adr/0034-voice-engines-on-maru-server.md), [ADR 0036](../adr/0036-built-in-voice-engine-download.md), spec [0009](0009-composer-controls.md) (composer controls), spec [0048](0048-joint-update.md) (feature lists), [Set up voice](../voice.md)

## Goal

A person cannot talk to a bot or hear its reply. The composer's microphone button only says that voice input is coming.

Maru gets speech-to-text and text-to-speech behind one interface, `VoiceProvider`. Settings > Voice has two choices: a built-in engine that Maru Server downloads on request and runs on its own machine, and one external OpenAI-compatible server the person names.

This spec covers the whole feature. Slices 1 through 8 in [Delivery](#delivery) are implemented. Slice 7 replaced the engines of slices 1, 3, 5, and 6 ([ADR 0036](../adr/0036-built-in-voice-engine-download.md)). Slice 8 replaced Supertonic 3 with Canora Korean.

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
| `VoiceProvider` in Maru Server with streaming speech-to-text and text-to-speech | Live voice calls and the phone app (the issue lists them as a later extension) |
| Backends `external` and `builtin`, tried in that order | Bundling an engine binary or model weights in the app download |
| Voice input in the desktop composer | Wake words and always-on listening |
| A play button on bot replies and "read replies aloud" | Voice cloning setup, speaker identification |
| Settings for the engine choice, the built-in install, and the external address and key | Phone numbers (SIP) |

## Design

### Where engines run

Engines run in Maru Server, never in the desktop app ([ADR 0034](../adr/0034-voice-engines-on-maru-server.md)). The desktop app records and plays audio. It sends audio to Maru Server over the connection it already has.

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
| `voice.status` | none | `{ stt: VoiceEngineState[], tts?: VoiceEngineState[], gpuServer?: string \| null, builtin?: VoiceBuiltinState, external?: VoiceExternalState \| null, notice?: string, ttsVoice?: string }`, engines in pick order |
| `voice.stt.open` | `{ language: string \| null }` | `{ session }` |
| `voice.stt.push` | `{ session, audio }` | `{}` |
| `voice.stt.close` | `{ session }` | `{ text, engine }` |
| `voice.stt.cancel` | `{ session }` | `{}` |
| `voice.tts.open` | `{ text }` | `{ session }` |
| `voice.tts.read` | `{ session }` | `{ audio, rate, done }` |
| `voice.tts.cancel` | `{ session }` | `{}` |
| `voice.gpu.set` | `{ url: string \| null }` | the `voice.status` result. Kept for older apps |
| `voice.external.set` | `{ url: string \| null, apiKey?: string \| null }` | the `voice.status` result |
| `voice.install` | none | the `voice.status` result |
| `voice.tts.voice.set` | `{ voice: "seoyeon" \| "minjun" }` | the `voice.status` result |

`VoiceEngineState` is `{ engine, backend, remote, ready, reason }`. Slice 1 named it `SttEngineState`. `engine`, `backend`, and `reason` are plain strings on the wire, so an app built before a new engine still reads the answer. `reason` is `null` when `ready` is true.

`VoiceBuiltinState` is `{ phase, done?, total?, error? }`. `phase` is one of `missing`, `installing`, `installed`, `failed`, and `unsupported`, and is a plain string on the wire. `done` and `total` count bytes while installing. `error` says why the last install failed. `VoiceExternalState` is `{ url, keySaved }`, or `null` when Built-in is chosen. `notice` is `soniox_removed` once after the migration below. `ttsVoice` is the built-in text-to-speech voice, `seoyeon` until the person picks another. It is a plain string on the wire, so an app built before a new voice still reads the answer.

`audio` is base64 of PCM in the format above, at most 131,072 bytes after decoding (about 4 seconds). `language` is a two-letter code or `null` to let the engine detect it.

`voice.stt.open` fails with `unavailable` when no engine is allowed and ready. `voice.stt.close` returns the trimmed transcript. The transcript is an empty string when the engine heard no speech.

`tts`, `gpuServer`, `builtin`, `external`, and `notice` are optional in the schema, so a new app reads the answer of an older server. An older app ignores the fields it does not know, and reads `gpuServer` as before.

`voice.tts.open` takes at most 20,000 characters. It fails with `unavailable` when no text-to-speech engine is allowed and ready, and with `invalid_params` when nothing in the text can be spoken. `voice.tts.read` returns base64 PCM of at most 262,144 bytes after decoding (about 3 seconds at 44.1 kHz), its rate in samples per second, and `done: true` with the last piece. A read while the server makes a sentence waits for it. `audio` can be empty only in the last piece.

`voice.external.set` takes an `http` or `https` address, such as `http://gpu-box:8000`, or `null` to choose Built-in. `apiKey` saves a key in the sealed secret store (`voice:external`), `null` removes it, and leaving it out keeps the saved key only when the address did not change. The key is stored with its address and is sent only to that address. The server never sends audio to an address before it is saved. Clearing the address deletes the key too. Saving a key while the secret store is locked fails with `locked`.

`voice.gpu.set` sets the same address as `voice.external.set` with no key, so an older app keeps working.

`voice.install` starts the built-in install and answers at once with `phase: "installing"`. A second call while one runs joins it. The app reads the progress with `voice.status` about once a second while the phase is `installing`.

`voice.tts.voice.set` saves the built-in voice in the server's settings (`voice.tts.voice`) and refuses a name it does not know with `invalid_params`. The next sentence uses it, including a sentence of a reply that is reading. An External server keeps its own voice.

The `voice.stt.partial` event (`{ session, text, engine }`), delivered only to the connection that owns the session and only when that client reported `voice.stt.partial` in `features.report` (spec 0048). Partial events are never written to the SQLite event log. The built-in engine emits partials while the person speaks, one per decoded segment, so the composer shows the text before release. Other engines emit their partials while the close request runs. Text-to-speech uses a pull instead of events: the app plays one piece while it reads the next, which needs no new event kind and keeps memory bounded on both sides.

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
- The server decodes while the person speaks. It cuts the buffered PCM at the first quiet 200 ms window after 15 seconds, forces a cut at the quietest window between 20 and 35 seconds, and trims leading and trailing silence with a level relative to the clip's peak. Each segment goes to the worker in order and its text is emitted as a partial. At close only the final tail is left to decode.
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

### Desktop composer

The microphone button in the full composer starts voice input. Compact composers still have no microphone.

| State | Button | What happens |
| --- | --- | --- |
| idle | Microphone icon, label "Voice input" | Click or hold starts |
| starting | Disabled | The app asks for the microphone and opens the session |
| recording | Stop icon in the accent color, label "Stop recording", elapsed time beside it | Audio streams to the server as it is captured |
| transcribing | Cancel label, working indicator | The server decodes the last segment. Click or Esc cancels. Typing stays available |

- A click starts recording and a second click stops it. Holding the button for 500 ms or longer makes it push-to-talk: the release stops the recording.
- Partials appear beside the microphone while recording and while the last segment is decoded.
- When recording stops, the transcript goes into the draft at the caret and the text box takes focus. The app does not send the message. Speech recognition gets words wrong, and a sent message cannot be taken back.
- Esc while starting, recording, or transcribing cancels and discards the audio. Leaving the conversation does the same.
- Recording stops by itself at 5 minutes and transcribes what it has.
- The app keeps no audio. Each captured chunk goes to the server and is released.

Notices use the title-bar toast, as other composer feedback does:

| Case | Notice |
| --- | --- |
| The server predates `voice.stt.open` | The update notice of spec 0048 |
| No engine is ready | For the built-in engine, to install it in Settings > Voice. For another engine from an older server, what is missing and that the setup guide has the steps |
| The microphone is refused or absent | "Maru cannot use the microphone." with where to allow it |
| Nothing was heard | "No speech was heard." |
| Transcription failed | "Voice input failed." with the server's message |

macOS needs `NSMicrophoneUsageDescription` and the `com.apple.security.device.audio-input` entitlement. The main process asks macOS for microphone access before the first recording.

### Playing replies (slice 2)

Each finished bot reply gets a speaker button, "Read aloud", in its actions row, when the server has `voice.tts.open`. A reply that is still streaming has none.

| State | Button | What happens |
| --- | --- | --- |
| idle | Speaker icon, label "Read aloud" | A click opens a session |
| loading | Spinner, label "Stop reading" | The server makes the first sentence |
| playing | Stop icon in the accent color, label "Stop reading" | Pieces play back to back. The app reads the next piece while one plays |

- A click while loading or playing stops: the app cancels the session and stops the sound at once.
- Only one reply plays at a time in the app. Pressing another reply's button stops the first one.
- Leaving the conversation stops playback.
- The app keeps no audio. It plays each piece and lets it go.

Notices use the toast the conversation already uses for failed actions:

| Case | Notice |
| --- | --- |
| No text-to-speech engine is ready | For the built-in engine, to install it in Settings > Voice. Otherwise what is missing. Both with a **Setup guide** action |
| Nothing in the reply can be read aloud | "This reply has nothing to read aloud." |
| Playback failed | "Read aloud failed." with the server's message |

A server without `voice.tts.open` shows no speaker button. The button appears after the server updates.

Slice 4 adds the **Read replies aloud** switch in Settings > Voice (`maru.voice.read-replies-aloud` in local storage). When enabled, every new finished bot reply in the visible conversation is read aloud automatically without replaying existing history or older loaded messages. A new reply stops the previous one cleanly, and turning the switch off or clicking **Stop reading** stops playback at once.

### Settings > Voice (slices 2, 4, 7, 8)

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

## Security & approvals

- Audio stays on the Maru Server machine unless the person chose a remote engine. A remote engine that is not chosen never receives audio or text, and the registry enforces that in one place. The External address and key (`voice.external.set`, `voice.gpu.set`) and the install (`voice.install`) are only for a paired device. A bot cannot call them. The key lives only in the sealed secret store (`voice:external`), bound to its address, and is never in a status or an error message.
- The server holds audio in memory for one utterance and drops it when the session ends. Nothing writes audio to disk. Logs carry the engine name, the duration, and the outcome, never audio or transcript text.
- The transcript goes into the draft. The person sends it, so voice input needs no approval of its own.
- `voice.*` methods refuse bot callers. A bot cannot open the microphone, and the microphone is only read while the button shows the recording state.
- `tar` runs with a fixed argument list. Reply text never reaches a program: Maru Server turns it into phoneme ids, and the text-to-speech worker receives only the ids and a voice name from a fixed list.
- The install downloads only the pinned URLs and keeps only files whose size and digest match. The speech-to-text worker runs with a 2 GB memory cap and the text-to-speech worker with a 1 GB cap, so a bad input cannot exhaust the server's memory.
- Synthesized speech stays in memory. Logs carry the engine, the number of sentences, and the outcome, never the text.

## Test plan

- Protocol: schemas accept and refuse the params above. The methods are in the feature list.
- Registry, with fake engines: pick order, a remote engine that is not chosen is skipped, the next engine answers when the first fails, every engine failing gives one error.
- Sessions: the 5-minute limit, one session per connection, the idle drop, the drop when the connection ends, cancel, and that a closed session keeps no audio. A live engine is warmed on open and held until close, its segments are decoded while recording and emitted as partials, and cancel aborts a segment decode.
- PCM segmenter: the quiet cut after the minimum, the forced cut at the maximum, the final tail, silence-only audio, quiet speech, and odd-byte pushes. `scripts/voice-stt-latency.mjs` measures whole-clip and live release latency through the real built-in engine.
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

## Open questions

- The issue says push-to-talk sends the transcript as a message. This spec puts it in the draft instead. A setting can add send-on-release after people have used it.
- `language` is `null` (detect) in slice 1. Detection is weak on short clips. A per-person language setting may be needed.
- The model conversion is a third-party upload. If it disappears, the pin must move to another source or model.
- Canora Korean speaks only Korean and spells English letter by letter. A reply in English needs External until a second built-in model is chosen.
- The Canora Korean model card does not name its training data. If it turns out to be non-commercial, the pin must move.
- The worker has not been measured on macOS arm64, including whether onnxruntime maps the external weights there and whether the prepacked copy loads. The glibc mmap threshold is Linux-only; decoder eviction applies on both platforms.
