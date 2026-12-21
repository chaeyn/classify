# GPU text-to-speech model selection, December 2026

Issue #2328, slice 11 of [spec 0068](../specs/0068-voice.md) and [ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md). The model was chosen by benchmark on one NVIDIA GeForce RTX 5070 Ti 16 GB (driver 595.112.07, Linux x86_64). Another training job was also running on the machine during the runs, so these numbers are not from an idle GPU.

## Chosen model

**MeloTTS** (MIT) with the separate [MeloTTS-Korean](https://huggingface.co/myshell-ai/MeloTTS-Korean) and [MeloTTS-English](https://huggingface.co/myshell-ai/MeloTTS-English) checkpoints. Both model cards and the MeloTTS repository are MIT. The worker loads the two checkpoints in one Python child process and picks a model per sentence: Korean when the sentence contains Hangul, English otherwise. The default speaker is voice 0 for each language.

The Korean model card has no BERT-free configuration; its frontend normally uses a BERT tokenizer and model that are not MIT licensed. The worker disables BERT features (`disable_bert=True`) and replaces the BERT tokenizer with a small deterministic word/punctuation tokenizer. Phone sequences on the 30-sentence set are identical to the original tokenizer for Korean and English. The English frontend still uses `g2p_en` with pinned NLTK `cmudict` and `averaged_perceptron_tagger` data.

The runtime is a pinned `uv` (0.13.14) environment with Python 3.12.16 and hashed requirements (`apps/server/src/voice/gpu-tts-requirements.txt`, `--require-hashes`). It is installed only by `voice.install { target: "gpu-tts" }` / `classify settings set --voice-install-gpu` on a Linux x64 machine with an NVIDIA GPU. The CPU engines stay no-Python.

## Fixed 30-sentence set

Eight Korean, eight English, six mixed Korean/English, four number/date, and four technical-term sentences. The list is in `scripts/voice-gpu-tts-benchmark.py`; it contains no personal data. The script drives the same worker code the server runs, loads the checkpoints once, warms each language once, then measures each sentence.

## Result

Measurements from `scripts/voice-gpu-tts-benchmark.py` on one RTX 5070 Ti with both models loaded (30 sentences, all succeeded):

| Measure | Result | Target |
| --- | --- | --- |
| First audio chunk p50 | 172.5 ms | ≤ 500 ms |
| First audio chunk p95 | 223.6 ms | — |
| Real-time factor, median | 0.044 | ≤ 0.5 |
| Real-time factor, p95 | 0.052 | — |
| Real-time factor, max | 0.053 | — |
| Steady VRAM (process peak) | 1134 MB | ≤ 6 GB |
| PyTorch reserved VRAM | 790 MB | — |
| Model load (cold start, both checkpoints) | 3.7 to 4.4 s | — |

MeloTTS is non-autoregressive, so each sentence is one audio chunk (44.1 kHz mono PCM16) produced in 0.07 to 0.30 s. The worker yields it as soon as synthesis finishes; no partial chunks are produced inside a sentence.

## Models considered and not chosen

| Model | License | Result |
| --- | --- | --- |
| [Qwen3-TTS-12Hz-0.6B-CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice) | Apache-2.0 | Official `qwen-tts` Python API is non-streaming. Measured on the same GPU: 4 to 7 s per 4 to 5 s sentence (RTF about 1.1), so first chunk and RTF failed. |
| [Fun-CosyVoice3-0.5B-2512](https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512) | Apache-2.0 | Streaming API (`stream=True`), but measured first chunk 2 to 7.7 s and RTF 1.2 to 2.1 for Korean, with an unstable 13.6 s output for an 18-character sentence. Failed first-chunk and RTF targets. |
| [Chatterbox Multilingual](https://huggingface.co/ResembleAI/chatterbox) | MIT | Multilingual `generate()` returns one full waveform and has no streaming path, so it cannot meet the 500 ms first-chunk target. |
| [MeloTTS Korean/English](https://github.com/myshell-ai/MeloTTS) | MIT | Passed all targets; chosen. |
