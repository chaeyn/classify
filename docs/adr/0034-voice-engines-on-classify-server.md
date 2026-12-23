# 0034. Voice engines run on Maru Server, behind one streaming interface

- Status: accepted
- Date: 2026-12-07
- Issue: #1512
- Related: spec [0068](../specs/0068-voice.md), spec [0048](../specs/0048-joint-update.md), [ADR 0031](0031-web-search-keys.md)

## Context

Maru needs speech-to-text and text-to-speech. Three kinds of engine must work: a model on the person's own machine, a model on a GPU server the person runs, and a paid API. The models are not settled. The issue asks for a comparison on real speech before any model is locked, and a phone app with live calls is planned.

Two places could host the engines.

- The desktop app. It has the microphone, and a model there needs no server. But the phone app could not use it, the secret store with API keys is on the server, and each desktop platform would need its own engine build.
- Maru Server. Every install already has one, on the Mac itself or on another machine. It holds secrets, it can reach a GPU server, and every client already has an authenticated connection to it.

Audio is also more private than chat text. A recording of a voice must not leave the person's machines by default, and must not stay on disk.

## Decision

1. **Engines run in Maru Server.** Clients record and play audio and nothing else. The desktop app sends audio over the device connection it already has. A later phone app does the same or uses WebRTC to the same server.
2. **One interface, streaming in both directions.** `VoiceProvider` has `stt.stream(audio chunks)`, which yields text chunks, and `tts.stream(text chunks)`, which yields audio chunks. An engine that cannot stream collects its input and yields once. Audio between clients and engines is PCM, signed 16-bit little-endian, 16 kHz, mono.
3. **Engines are rows in one ordered registry.** The order is `gpu-server`, then `local`, then `api`. A request goes to the first engine that is allowed and ready, and moves to the next one when an engine fails.
4. **A remote engine needs the person's choice.** An engine that sends audio off the Maru Server machine is skipped until the person chose it in Settings. The registry applies this rule, so no engine can skip it.
5. **Audio lives in memory for one utterance.** The server never writes audio to disk and never logs audio or transcripts.
6. **Maru ships no engine and no weights.** The first engine, whisper.cpp, is a program the person installs, as the engine CLIs are. Maru starts it for each utterance and gives it audio on standard input. Maru adds no npm dependency for voice.

## Consequences

- Voice needs a reachable Maru Server. A desktop app with no server has no voice, as it has no bots.
- Audio crosses the connection between the app and the server. When the server is on another machine, that is the person's own link, already authenticated.
- JSON frames carry base64 audio, about 43 kB for each second. This is fine for dictation. Live calls will need a binary or WebRTC path, which this interface does not block.
- The person installs whisper.cpp and downloads a model by hand until Settings can do it. The composer says what is missing.
- A new engine is one registry row and one module. It changes no client, because engine names are plain strings in the protocol.
- whisper.cpp was the backup engine in the issue. It ships first because it runs on both macOS and Linux and needs no Python runtime. Qwen3-ASR stays the planned default for a Mac once the comparison is done.

## Updates

- Slice 2 of spec 0068 (text-to-speech). Text-to-speech audio keeps the rate the engine makes, named in each chunk, in place of a fixed 16 kHz: Supertonic 3 makes 44.1 kHz, and resampling it down is audible. Speech-to-text audio stays 16 kHz.
- Slice 2 also writes synthesized speech to a private temporary file for the length of one engine run, because `sherpa-onnx-offline-tts` can only write to a named file. Decision 5 is about the person's own voice, which still never reaches disk. The file holds speech made from reply text that the server already keeps, and it is deleted before the app receives the audio.
- For a `gpu-server` engine, saving its address in Settings is the choice that decision 4 asks for. Maru has no default address.
