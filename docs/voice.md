# Set up voice

Voice input turns speech into text in the composer. **Read aloud** on a bot reply speaks the reply, and **Read replies aloud** in **Settings > Voice** reads every new bot reply automatically. It is off until you turn it on.

**Settings > Voice** has two engine choices:

- **Built-in** (the default) runs on the machine that runs Maru Server. Nothing leaves that machine.
- **External** sends audio and reply text to one OpenAI-compatible server that you name.

When External is chosen but unreachable, Maru uses the built-in engine with no error in the chat.

## Install the built-in engine

Open **Settings > Voice** and choose **Install** next to **Built-in engine**. Maru Server downloads about 1 GB into the `voice` folder of its data folder and shows the progress. You can close Settings while it runs. After the install, the engine needs no internet.

The app download does not include these files. Maru Server fetches exact versions and checks each file against a pinned SHA-256 or SHA-512 digest. A file that does not match is deleted, and the install stops with **The install failed** and the file's name. **Retry** fetches only the files that are still missing.

| Part | Source | Folder |
| --- | --- | --- |
| Speech-to-text model: Cohere Transcribe 2 Nano, ONNX int8 | [AugmentedHearing/cohere-transcribe-2.0-nano-onnx](https://huggingface.co/AugmentedHearing/cohere-transcribe-2.0-nano-onnx) at revision `c0ae7fc1` | `voice/cohere-nano` |
| Runtime: onnxruntime-node 1.31.1 | npm registry | `voice/runtime` |
| Text-to-speech model: Canora Korean, ONNX int8, with the voices `seoyeon` and `minjun` | [empiriolabsai/canora-korean](https://huggingface.co/empiriolabsai/canora-korean) at revision `ad11531a` | `voice/canora-korean` |

The built-in engine runs on Linux x64 and macOS on Apple silicon. Settings shows **Not available on this system** on other systems. Use External there.

### How it runs

- Speech-to-text and read aloud each run in their own process under Maru Server, on the CPU with 4 threads. Maru Server starts one on first use, or when voice input opens so the model loads while the person speaks, and stops it after 5 minutes without use.
- Install writes a copy of the model that the system can map into memory: `voice/cohere-nano/mapped`, about 1.2 GB on disk. Later starts read the weights from that copy, so most of the model's memory is disk cache the system can reclaim. The copy is made again when the model files, the runtime, or the processor change. If it cannot be made, speech-to-text loads the model the old way.
- When the speech-to-text process uses more than 2 GB of memory, or the read-aloud process more than 1 GB, or either stops on its own, Maru Server ends it. The next request starts a new one.
- Maru turns the recording's loudest point to -3 dBFS and splits a recording longer than 35 seconds at its quietest moment, so long dictation works. The server also decodes completed passages while the person speaks, so the wait after release is about the last passage, not the whole recording.
- Read aloud uses Canora Korean. It speaks Korean only. Maru reads numbers, dates, times, prices, and units the way a Korean speaker says them, for example `3월 12일 오후 2시 30분` and `4,500원`. Latin letters are read as Korean letter names, so English text is spelled out. Use External for replies in other languages.
- **Voice** under **Playback** picks the voice: **Seoyeon** (female, the default) or **Minjun** (male). The choice is kept on Maru Server, so every app that uses it hears the same voice.

The Canora Korean weights are under the Apache-2.0 license. Its model card says the two voices are designed voices, not recordings of a real person, and asks that it not be used to impersonate a person or to hide that speech is synthetic.

## On-device speech on macOS 26

On macOS 26 and later, the desktop app turns voice input into text on the Mac with Apple's on-device speech recognition. Audio is not sent to Classify Server, and partial text shows while you speak. The language follows the app language: Korean uses `ko-KR` and English uses `en-US`. macOS downloads the speech asset for a language on first use.

On older macOS, and when the on-device engine cannot run, voice input uses the engine on Classify Server as described above.

## Use an external server

An external server can be your own GPU server or a hosted API. It must answer the OpenAI audio endpoints:

- `POST /v1/audio/transcriptions` for voice input
- `POST /v1/audio/speech` for read aloud
- `GET /v1/models`, which Maru reads to pick a model whose name suggests speech-to-text or text-to-speech

For example, [vLLM](https://docs.vllm.ai) serves a speech-to-text model this way:

```sh
pip install "vllm[audio]"
vllm serve Qwen/Qwen3-ASR-1.7B --host 0.0.0.0 --port 8000
```

1. Open **Settings > Voice** and choose **External**.
2. Type the server address, for example `http://gpu-box:8000`.
3. If the server needs a key, paste it in **API key (optional)**. Maru seals the key in the server's secret store and sends it as a `Bearer` token only to this address.
4. Choose **Save**.

Settings shows **Reachable**, or **Unreachable, using the built-in engine**. **Check again** asks again. Choose **Built-in** to forget the address and its key.

## Check it

Click the microphone in the composer, speak, and click it again. The text appears in the draft. If the built-in engine is not installed, the notice says so and points to **Settings > Voice**.

## Upgrading from an older Maru

- A GPU server address you saved before becomes the External address.
- Maru no longer supports Soniox. Maru Server deletes a saved Soniox key, and **Settings > Voice** says so once.
- Maru no longer runs mlx-audio, whisper.cpp, or a Qwen3-TTS–specific engine. Uninstall them if nothing else uses them, and remove the old `MARU_VOICE_*` settings for them.
- An app older than Maru Server still shows the GPU server field, which sets the External address. An app newer than Maru Server shows **Update Maru Server** in place of the engine choice or the voice choice.
- Read aloud used Supertonic 3 through sherpa-onnx before. After the update, Settings shows **Install** next to **Built-in engine** again. It downloads only the Canora Korean files (about 116 MB) and deletes the `voice/sherpa-onnx` and `voice/supertonic` folders. Voice input keeps working while read aloud waits for the install. `MARU_VOICE_SHERPA_TTS` and `MARU_VOICE_SUPERTONIC_DIR` are no longer read.

## Privacy

- On macOS 26 and later, the desktop app turns voice input into text on the Mac and does not send the recording to Maru Server. On older macOS, or when the on-device engine cannot run, the desktop app sends the recording to Maru Server and keeps no copy.
- Maru Server holds your recording in memory for one utterance and never writes it to disk.
- Your recording and reply text go to an external server only after you save its address. No audio leaves your machines otherwise.
- The install downloads files from Hugging Face, the npm registry, and GitHub. It sends them nothing but the requests for those files.
- To read a reply aloud with the built-in engine, Maru Server makes each sentence's speech in memory and never writes it to disk. The app keeps no copy.
