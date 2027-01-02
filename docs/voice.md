# Set up voice

Voice input turns speech into text in the desktop and mobile composers. On macOS 26 and later and on iOS 26 and later, speech-to-text runs on the device with Apple's on-device speech recognition. On other systems, and when the device engine cannot run, Classify Server runs it. **Read aloud** on a bot reply speaks the reply from its speaker button in the desktop app.

Voice engine setup is CLI-only (`classify settings set ...`); the desktop **Settings > Voice** page was removed by [spec 0091](specs/0091-settings-trim.md). Older apps may still show that page. Mobile Settings > Voice shows the engine states, the GPU state, and the on-device speech state on iOS 26 and later.

- **Built-in** runs on the machine that runs Classify Server. Nothing leaves that machine. Read aloud uses `gpu-tts` when the machine has a supported NVIDIA GPU and the GPU pack is installed, then falls back to `canora-korean`, the CPU Korean engine. Speech-to-text falls back to `cohere-nano`.
- **External** sends audio and reply text to one OpenAI-compatible server that you name.

When External is chosen but unreachable, Classify Server uses the built-in engine with no error in the chat. A sentence that fails on `gpu-tts` goes to `canora-korean` with the same text.

## Install the built-in engines

On macOS 26 and later and on iOS 26 and later, voice input does not need the server speech-to-text engine: the device transcribes on its own. Install `cohere-nano` when you want server speech-to-text for older devices, Windows and Linux desktops, or as the fallback when the on-device engine cannot run. Read aloud always needs a text-to-speech engine on Classify Server.

Install the CPU built-in engine (the `cohere-nano` fallback and Canora Korean read aloud):

```sh
classify settings set --voice-install
```

On a Linux x64 machine with a supported NVIDIA GPU, install the GPU text-to-speech pack:

```sh
classify settings set --voice-install-gpu
```

The GPU command sends `voice.install` with `{ target: "gpu-tts" }`; `--voice-install` sends the default `builtin` target. `classify settings get` prints the GPU availability and install state, and `voice.status.gpu` reports `{ available, name, state }`. `voice.status.tts` lists the `gpu-tts` engine with a reason such as `no_gpu` or `not_installed` when it is not ready. `--voice-install` still installs the CPU built-in engine unchanged, and installing either target does not cancel the other. On a machine without a usable GPU, the GPU target reports `unsupported` with a clear error; other platforms keep Canora Korean and External.

Classify Server downloads into the `voice` folder of its data folder and reports progress in `voice.status`. After the install, the engines need no internet.

| Part | Source | Folder | License |
| --- | --- | --- | --- |
| Speech-to-text model: Cohere Transcribe 2 Nano, ONNX int8 | [AugmentedHearing/cohere-transcribe-2.0-nano-onnx](https://huggingface.co/AugmentedHearing/cohere-transcribe-2.0-nano-onnx) at revision `c0ae7fc1` | `voice/cohere-nano` | Apache-2.0 |
| Runtime: onnxruntime-node 1.31.1 | npm registry | `voice/runtime` | MIT |
| CPU text-to-speech model: Canora Korean, ONNX int8, voices `seoyeon` and `minjun` | [empiriolabsai/canora-korean](https://huggingface.co/empiriolabsai/canora-korean) at revision `ad11531a` | `voice/canora-korean` | Apache-2.0 |
| GPU text-to-speech models: MeloTTS Korean and English | [myshell-ai/MeloTTS-Korean](https://huggingface.co/myshell-ai/MeloTTS-Korean) at revision `0207e5ad`, [myshell-ai/MeloTTS-English](https://huggingface.co/myshell-ai/MeloTTS-English) at revision `bb4fb734` | `voice/gpu-tts` | MIT |
| GPU runtime: MeloTTS code at `20914537`, uv 0.13.14, Python 3.12.16, pinned PyPI packages, NLTK data | GitHub and PyPI | `voice/gpu-runtime` | MIT, Apache-2.0, BSD, LGPL (num2words) |

Classify Server fetches exact versions and checks each pinned file against a pinned SHA-256 or SHA-512 digest. A file that does not match is deleted, and the install stops with **The install failed** and the file's name. Retrying fetches only the files that are still missing. The GPU pack also needs about 8 GB of free disk space. Its Python environment is optional and installed only by `--voice-install-gpu` on a GPU machine; CPU-only machines never download the GPU pack or a Python runtime. The pinned uv environment installs from a hashed requirements lock (`--require-hashes`) and downloads Python 3.12.16 through uv's managed Python install.

The CPU built-in engine runs on Linux x64 and macOS on Apple silicon. The GPU engine runs only on Linux x64 with an NVIDIA GPU and CUDA (probed with `nvidia-smi`; no native GPU dependency is added to the Node process). On other systems the GPU engine reports `no_gpu` and uses External there if needed.

### How it runs

- All hosts get the same life rules. Speech-to-text and read aloud each run in their own child process under Classify Server. The CPU engines use 4 threads on the CPU. The GPU engine runs a Python child process in the pinned `uv` environment on the selected NVIDIA GPU. Classify Server starts a process on first use, or when voice input opens so the model loads while the person speaks, and unloads it after 5 minutes without use.
- Install writes a copy of the speech-to-text model that the system can map into memory: `voice/cohere-nano/mapped`, about 1.2 GB on disk. Later starts read the weights from that copy, so most of the model's memory is disk cache the system can reclaim. The copy is made again when the model files, the runtime, or the processor change. If it cannot be made, speech-to-text loads the model the old way.
- On every host, when a process uses more memory than its cap (2 GB for speech-to-text, 1 GB for Canora Korean read aloud, 6 GB for the GPU read-aloud worker), stops on its own, or takes longer than its request timeout, Classify Server ends it. The next request starts a new one, and a failure fails only the sentence or utterance in flight. Each engine handles one request at a time.
- Classify Server turns the recording's loudest point to -3 dBFS and splits a recording longer than 35 seconds at its quietest moment, so long dictation works. The server also decodes completed passages while the person speaks, so the wait after release is about the last passage, not the whole recording. With the built-in `cohere-nano` engine, the server also decodes a bounded snapshot of recent pending audio about every second while recording, so provisional text appears in the composer before release and is replaced by the confirmed transcript. An external speech-to-text server receives the recording only when the person stops, so its partials appear while releasing, not while recording.
- Read aloud picks `gpu-tts` on a GPU machine when it is installed, then `canora-korean` on the CPU. MeloTTS speaks Korean and English in the same reply: the language is chosen per sentence (Korean when the sentence contains Hangul, English otherwise), and the GPU model's default voice is used for each language. Numbers, dates, times, prices, and units are read as words in each language. The first audio chunk on one RTX 5070 Ti is 172 ms at p50 and 224 ms at p95, with a real-time factor of 0.044 (see [the benchmark](perf/2026-12-voice-gpu-tts.md)).
- Canora Korean speaks Korean only. On CPU-only machines, English letters are read as Korean letter names, so English text is spelled out. On a GPU machine, `gpu-tts` handles Korean, English, and mixed replies. Use External for other languages.
- The voice choice (`seoyeon` or `minjun`, set by `classify settings set --voice-speaker`) keeps selecting Canora Korean voices; `gpu-tts` uses its default voice per language in this version. The choice is kept on Classify Server, so every app that uses it hears the same voice.

The Canora Korean weights are under the Apache-2.0 license. Its model card says the two voices are designed voices, not recordings of a real person, and asks that it not be used to impersonate a person or to hide that speech is synthetic. The MeloTTS Korean and English weights, and the MeloTTS code, are under the MIT license. The GPU worker disables MeloTTS's optional BERT features and uses a deterministic tokenizer, so it needs no additional model weights.

## Duplex call mode

Calls have an optional full-duplex mode that uses a local speech-to-speech model (Haru-4B) on Classify Server's GPU, beside the default call mode. The default mode stays the fallback. The mode is off until all three host hooks are set and the pinned model pack is installed. Details and the protocol are in spec [0068](specs/0068-voice.md) (Duplex call mode).

Install the pinned pack on a Linux x64 machine with a supported NVIDIA GPU (about 10.5 GB of weights plus the Python runtime):

```sh
classify settings set --voice-install-duplex
```

Set the three hooks as argument arrays. Each flag takes the executable and the following tokens that do not start with `--` as its literal arguments; the server never runs them through a shell:

```sh
classify settings set \
  --voice-duplex-acquire /home/test/work/acquire --lease \
  --voice-duplex-health /home/test/work/health \
  --voice-duplex-release /home/test/work/release \
  --confirm full-access
```

- `health` exits `0` when the GPU is free for the speech model and `10` when another local model is busy; any other exit is a failed check. The server never acquires while the check reports busy and moves the call to the default mode with a visible message.
- `acquire` exits `0` when it holds the lease that keeps the GPU free until `release`, and `10` when it could not take it because another local model is busy. `release` exits `0` when the host is restored; it is idempotent. The server writes the lease record (mode 0600, with the release argument array and the speech worker pid and start time) before running `acquire`, waits for the speech worker process to close before running `release`, and releases on hang-up, a lost socket, close or disconnect during preparation, timeouts (acquire 180 s, health 5 s, release 60 s, 240 s for the whole preparation), a failed start, shutdown, and server restart. Hooks run in their own process group and are stopped with SIGTERM then SIGKILL. If release fails, the mode is disabled, the lease record is kept for a retry on the next call or restart, and `voice.status` shows the `duplex_release_failed` notice once per lease.
- Setting a hook requires `--confirm full-access` and a person caller (the CLI or a paired app). A bot turn cannot set it. Clear one with `--no-voice-duplex-acquire` (or `-health`, `-release`). `classify settings get` prints the hooks and the install state, and `voice.call.duplex.status` reports availability with a reason.
- The call's existing `/voice/call/<ticket>` socket carries the duplex call. The renderer never receives a model address or token. One duplex call runs at a time. The existing speech-to-text still transcribes the user, and both sides are stored as ordinary messages. Requests that need tools, facts, or work go to the bot's normal turn after a short spoken notice; model text never acts as a command or an approval.
- The desktop app runs the duplex call loop, stops playback itself on barge-in, starts microphone audio only after `ready`, and runs microphone echo cancellation, because the speech model hears the microphone continuously. After a fallback the same call continues in the default mode with a visible message. The model input queue is bounded to 2 s; the model session stops at 60 minutes and falls back to the default mode.

`node scripts/voice-duplex-live-check.mjs --data-dir <folder>` runs the live check on the GPU host and prints time to a ready call, end of speech to first audio, interruption to silence, peak GPU memory with speech-to-text, and restore time. It streams real-time 4,268-byte microphone frames including silence for `--listen-ms` after `turn.end`, then interrupts, and stops sampling the GPU before it closes the call and waits for restore. It is not run in tests or CI.

## On-device speech on macOS 26 and iOS 26

On macOS 26 and later, the desktop app turns voice input into text on the Mac with Apple's on-device speech recognition (`SpeechAnalyzer` / `SpeechTranscriber`). On iOS 26 and later, the iPhone app does the same for the microphone button in the chat composer. Audio is not sent to Classify Server.

The speech recognition language is its own setting. On the desktop, **Settings → General → Voice input language** defaults to **Same as app language** (`ko` uses `ko-KR`, every other app language uses `en-US`) and can be set to Korean, English, or another locale that the Mac's speech layer reports as supported. An explicit language is used regardless of the app language, so Korean speech works while the app is in English and English speech works while the app is in Korean. On the phone, **Settings > Voice** stores the dictation language the same way. The list shows which reported locales are installed and which download on first use. The phone's voice strip shows the language as 한국어 for Korean, English for English, or the BCP-47 tag for other locales. The desktop composer microphone does not show it. The system downloads the speech asset for a language on first use.

While you speak, the desktop app and the phone show the interim transcript directly in the composer input at the caret. Each partial replaces the previous interim text, stopping replaces the interim text with the final transcript without duplicating it, and cancelling removes the interim text and restores the cursor. Text already in the draft, and text typed before or after the interim range, stays in place. When you stop, the text stays in the draft and is not sent. On the desktop, push-to-talk and Esc cancellation work as on the server path; on the phone, tap the microphone to start and stop, and use the cancel button to discard the recording.

On older macOS or iOS, on Android, and when the on-device engine cannot run (an engine error), voice input uses the server engine described above. On macOS 26 and later, when the selected language is unsupported or its speech asset cannot be installed, the desktop app shows a title-bar notice naming the language and then falls back to server speech-to-text instead of failing silently. Server speech-to-text receives the resolved two-letter language code (`ko`, `en`, and so on) on both desktop and phone, including when the setting is **Same as app language**. A refused microphone permission shows the microphone notice instead of falling back.

## Use an external server

An external server can be your own GPU server or a hosted API. It must answer the OpenAI audio endpoints:

- `POST /v1/audio/transcriptions` for voice input
- `POST /v1/audio/speech` for read aloud
- `GET /v1/models`, which Classify Server reads to pick a model whose name suggests speech-to-text or text-to-speech

For example, [vLLM](https://docs.vllm.ai) serves a speech-to-text model this way:

```sh
pip install "vllm[audio]"
vllm serve Qwen/Qwen3-ASR-1.7B --host 0.0.0.0 --port 8000
```

Set the address with the CLI:

```sh
classify settings set --voice-external http://gpu-box:8000
```

If the server needs a key, pass `--voice-key` to enter it without echoing, or `--no-voice-key` to remove it. Classify Server seals the key in its secret store and sends it as a `Bearer` token only to this address. Clear the address with `--no-voice-external` or `--voice-external off`, which forgets the key too. `classify settings get` shows the saved address and whether a key is saved.

## Check it

Click the microphone in the composer, speak, and click it again. The text appears in the draft. On macOS 26 and later and on iOS 26 and later, voice input uses the on-device engine first. Elsewhere, if the built-in engine is not installed, the notice says to install it with `classify settings set --voice-install` and points to the setup guide. Run `classify settings get` to see the built-in and GPU install states.

## Upgrading from an older Maru

- A GPU server address you saved before becomes the External address.
- Classify no longer supports Soniox. Classify Server deletes a saved Soniox key, and `voice.status` reports the notice once.
- Classify no longer runs mlx-audio, whisper.cpp, or a Qwen3-TTS–specific engine. Uninstall them if nothing else uses them, and remove the old `MARU_VOICE_*` settings for them.
- An app older than Classify Server still shows the GPU server field, which sets the External address. An app newer than Classify Server shows **Update Classify Server** in place of the engine choice or the voice choice.
- Read aloud used Supertonic 3 through sherpa-onnx before. It now uses Canora Korean on the CPU, and MeloTTS on a GPU machine when the GPU pack is installed. The install downloads only the Canora Korean files (about 116 MB) for `--voice-install` and deletes the `voice/sherpa-onnx` and `voice/supertonic` folders. Voice input keeps working while read aloud waits for the install. `MARU_VOICE_SHERPA_TTS` and `MARU_VOICE_SUPERTONIC_DIR` are no longer read.

## Privacy

- On macOS 26 and later, the desktop app turns voice input into text on the Mac and does not send the recording to Classify Server. On iOS 26 and later, the iPhone app does the same on the phone. On older macOS or iOS, on Android, or when the on-device engine cannot run, the app sends the recording to Classify Server and keeps no copy.
- Classify Server holds your recording in memory for one utterance and never writes it to disk.
- Your recording and reply text go to an external server only after you save its address. No audio leaves your machines otherwise.
- The install downloads files from Hugging Face, the npm registry, GitHub, NLTK's data repository, and PyPI. It sends them nothing but the requests for those files.
- To read a reply aloud with the built-in engines, Classify Server makes each sentence's speech in memory and never writes it to disk. The GPU worker also writes no files at runtime; speech stays in memory. The app keeps no copy.
