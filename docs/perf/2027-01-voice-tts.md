# Voice text-to-speech evaluation, January 2027

Issue #2328, slice 11 of [spec 0068](../specs/0068-voice.md) and [ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md). This report compares the pinned GPU engine (`gpu-tts`, MeloTTS) with the built-in CPU engine (`canora-korean`) on the fixed 30-sentence Korean, English, mixed, number, and technical-term set from `scripts/voice-gpu-tts-benchmark.py`. The speech-to-text evaluation needs macOS 26 and iOS 26 hardware and is not part of this report.

## Machine and model pin

- Machine: Linux x86_64 host with an AMD Ryzen 9 9900X (12 cores, 24 threads), 58 GB RAM, and two NVIDIA GeForce RTX 5070 Ti 16 GB GPUs on driver 595.112.07. Node 24.24.0, uv 0.13.14, Python 3.12.16.
- GPU load: two training jobs ran on the two GPUs during the measurements, one per GPU, each using about 5.97 GB VRAM. `nvidia-smi` reported 100% GPU utilization on both GPUs before and after the runs. `gpuTts` picks the GPU with the most free memory and selected GPU 0, which also ran one training job. Load average was about 2.0 on 24 cores. The latency and VRAM numbers below for `gpu-tts` share GPU 0 with the training job, and the VRAM numbers count only the `gpu-tts` worker PID.
- Models: MeloTTS (MIT). The pinned files come from [pinned.ts](../../apps/server/src/voice/pinned.ts).

| File | Source and revision | SHA-256 |
| --- | --- | --- |
| `korean/checkpoint.pth` | [myshell-ai/MeloTTS-Korean](https://huggingface.co/myshell-ai/MeloTTS-Korean) at `0207e5adfc90129a51b6b03d89be6d84360ed323` | `48e3ff3fd0b5348e095f0468e60ae727507564100f58142ef3a922ead6e0a4d0` |
| `korean/config.json` | same revision | `74543376976dfadde45ba34336fa79c7e95509f43a7c2e701b22c0f71fd7695c` |
| `english/checkpoint.pth` | [myshell-ai/MeloTTS-English](https://huggingface.co/myshell-ai/MeloTTS-English) at `bb4fb7346d566d277ba8c8c7dbfdf6786139b8ef` | `acd278040eaf9536908e2b965273df5a731c44d8f0da66cc5fed7972772ed23c` |
| `english/config.json` | same revision | `039116c927c70eaa4458d315ea83aaaa99e1fca1c621b50c8ca56b4a5700eb77` |

The runtime is the pinned `uv` environment with MeloTTS source at `209145371cff8fc3bd60d7be902ea69cbdb7965a`, Python 3.12.16, hashed requirements, and pinned NLTK data.

## Method

[scripts/voice-tts-eval.mjs](../../scripts/voice-tts-eval.mjs) reads the 30 sentences from `scripts/voice-gpu-tts-benchmark.py` and drives the compiled server engines from `apps/server/dist`: `gpuTts` from `apps/server/src/voice/gpu-tts.ts` and `canora` from `apps/server/src/voice/canora.ts`. Each run creates a new engine and stops its worker after the run. Sentence 1 therefore includes worker process start, model load, and synthesis, as in the server, where `speakOpen` and `fill` start the TTS worker on the first sentence. The script runs 5 runs of each engine, alternating `gpu-tts` and `canora-korean`.

Both engines emit one chunk per sentence. The script times each sentence to its first audio chunk and to the end of its audio, and computes RTF as synthesis time divided by output audio duration. `p50` and `p95` are over all 30 sentences of a run, including the cold first sentence. VRAM is queried with `nvidia-smi --query-compute-apps` for the `gpu-tts` worker PID after each sentence. Steady VRAM is the peak after sentence 1, and peak VRAM is the peak of all samples. All 150 sentences per engine succeeded.

```sh
npm ci
npm run build -w apps/server
node scripts/voice-tts-eval.mjs --data <data folder with voice/> --runs 5 --out result.json --wav-dir <scratch folder>
```

## Result

Median (min to max) across 5 runs per engine. Rows without a target are context.

| Measure | `canora-korean` before | `gpu-tts` after | Target |
| --- | --- | --- | --- |
| First audio chunk p50, 30 sentences | 548.8 ms (547.7 to 550.7) | 175.8 ms (173.8 to 178.3) | ≤ 500 ms |
| First audio chunk p95, 30 sentences | 1312.7 ms (1092.2 to 1344.7) | 314.0 ms (252.7 to 329.0) | |
| Warm first audio chunk p50, sentences 2 to 30 | 543.9 ms (542.2 to 548.6) | 174.7 ms (172.3 to 177.7) | |
| Cold first sentence, worker start and load | 773.0 ms (759.9 to 832.0) | 10057.9 ms (9067.0 to 11230.3) | |
| Real-time factor, median sentence | 0.087 (0.086 to 0.090) | 0.044 (0.044 to 0.045) | ≤ 0.5 |
| Real-time factor p95 | 0.132 (0.118 to 0.135) | 0.063 (0.061 to 0.064) | |
| Real-time factor, all 30 sentences including cold first | 0.101 (0.097 to 0.104) | 0.123 (0.114 to 0.132) | |
| Steady VRAM on one GPU | 0 MB (CPU) | 1156 MB (1144 to 1172) | ≤ 6 GB |
| Peak VRAM on one GPU | 0 MB (CPU) | 1156 MB (1144 to 1172) | |
| Worker peak RSS | 923 MiB (891 to 1077) | 2676 MiB (2675 to 2676) | |
| Output audio for 30 sentences | 193.1 s | 123.1 s | |
| Failed sentences | 0 of 150 | 0 of 150 | |

Pooled over all 150 sentences, `p50` and `p95` were 175.7 ms and 381.7 ms for `gpu-tts`, and 549.0 ms and 1343.8 ms for `canora-korean`. Warm-only `gpu-tts` sentences had median RTF 0.044, p95 RTF 0.055, max RTF 0.072, and overall RTF 0.042.

The cold first sentence is 10.1 s for `gpu-tts` on this machine. A one-off phase timing in the same environment, run outside the 5 measured runs, measured about 1.0 s for Python interpreter start, 2.6 s for worker imports (worker module 0.62 s, stubs 0.46 s, MeloTTS 1.49 s), 6.8 s for loading both checkpoints (3.48 s and 3.34 s), and 0.92 s for the first synthesis, for 11.36 s wall time. The [December model selection](2026-12-voice-gpu-tts.md) reported 3.7 to 4.4 s for model load only, inside an already running Python process after imports. The server starts the TTS worker on the first sentence, so this wait lands on the first sentence after a cold start or a 5-minute idle unload. One cold sentence out of 30 does not enter the per-run p50 or p95.

## Pronunciation and mixed-language observations

No audio was auditioned for this report. These notes come from the engine language selection, frontend normalization and phone sequences, and measured audio durations.

- `canora-korean` sends all 30 sentences through the Korean model. Its normalizer replaces each Latin letter with its Korean letter name, so English text is spelled letter by letter. For `en-1`, the normalized text is `에이치이엘엘오, 티에이치이 더블유이에이티에이치이알 아이에스 알이에이엘엘와이 엔아이씨이 티오디에이와이.` and the output is 7.5 s, against 2.9 s from `gpu-tts`. The gap repeats on `en-2` (8.1 s against 2.9 s), `en-8` (11.4 s against 4.1 s), `tech-2` (10.4 s against 6.0 s), and `num-3` (9.9 s against 5.7 s). The extra duration matches spelling every letter.
- `gpu-tts` selects the language per sentence with `gpuLanguage`: 19 sentences used the Korean checkpoint and 11 used the English checkpoint. The Korean route covers `ko-1` to `ko-8`, `num-1`, `num-2`, `tech-3`, and all 8 mixed or Hangul-containing technical sentences (`mix-1` to `mix-6`, `tech-1`, `tech-4`). The English route covers `en-1` to `en-8`, `num-3`, `num-4`, and `tech-2`.
- All outputs were non-silent: each of the 150 sentences per engine produced one chunk with nonzero RMS (0.035 to 0.164 for `gpu-tts` at 44.1 kHz, 0.098 to 0.116 for `canora-korean` at 24 kHz).
- Mixed sentences that contain Hangul use the Korean checkpoint. In the Korean frontend, some English words are transliterated through its dictionary (`Classify Server` to `클래서파이서버`, `Docker` to `다커`, `endpoint` to `엔드포인트`, `merge` to `머지`), while others stay as Latin symbol sequences in the phone input (`PR`, `GPU`, `TTS`, `API`, `TypeScript`, `ONNX Runtime`, `nginx`, `SQLite`, `WebSocket`). How the Korean model voices those Latin symbols was not assessed and is the main pronunciation risk for mixed replies.
- The Korean frontend tokenizes `4,500원` in `num-1` as `4`, `,`, and `500원`, whose phones are `사,오백원` instead of `사천오백원`. The English frontend expands numbers (`1,250` to `twelve fifty`, `2.4.1` to `two point four.one`) and reads `SHA-256` as `sha minus two hundred fifty-six`.

## Conclusion

`gpu-tts` meets the three targets on one RTX 5070 Ti under the shared GPU load: first-chunk p50 175.8 ms against 500 ms, median RTF 0.044 against 0.5, and steady VRAM 1156 MB against 6 GB. Warm overall RTF is 0.042. `canora-korean` remains the CPU fallback: it cold-starts faster, uses no VRAM, and meets the RTF target, but its first-chunk p50 is 548.8 ms and it spells English letters out. The remaining evaluation in #2328 is speech-to-text on macOS 26 and iOS 26 hardware.
