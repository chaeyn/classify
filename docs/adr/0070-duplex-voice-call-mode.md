# 0070. Optional duplex voice call mode with a local speech-to-speech model

- Status: accepted, amended 2027-01-03 for the #2854 tuning (voice reference, Korean no-greeting card, worker config, dynamic EOP)
- Date: 2027-01-02
- Issue: #2854
- Related: spec [0068](../specs/0068-voice.md) (Duplex call mode), [ADR 0034](0034-voice-engines-on-classify-server.md), [ADR 0036](0036-built-in-voice-engine-download.md), [ADR 0063](0063-device-stt-and-server-gpu-tts.md)

## Context

Voice calls from #2827 transcribe each user turn, answer with the fast-tier text model, and speak the reply with text-to-speech. The issue asks for an optional native full-duplex call mode with a local speech-to-speech model (Haru-4B) on the user's own GPU, behind a server capability, with safe GPU switching, a durable lease, no model address or token in the renderer, the existing speech-to-text for the user transcript, barge-in with late-audio dropping, a bounded context card, delegation of work to the normal bot turn, visible fallback, pinned verified files, and a fake speech server for tests.

One-run measurements on a 16 GB GPU: the plain Haru runtime loaded in about 2–5 s plus 0.8 s for the prompt at about 11.1 GiB peak; its other codec needed a 22.4 s warmup; the vLLM-Omni realtime server needed 71 s until ready and 17.85 s until first output. The plain runtime's session API takes 3200-sample float32 24 kHz PCM frames directly; only the demo WebSocket converts to Ogg/Opus.

## Decision

1. **Default mode and existing frames unchanged; duplex is an overlay.** `voice-call-duplex` advertises the mode, `voice.call.open` gains optional `mode`, `voice.call.duplex.status` reports availability with a reason, and new server frames (`prepare`, `mode`, `fallback`) are sent only for a call that requested `mode: "duplex"`. Old clients and old servers keep working. A desktop switch over server frames returns null for the new frames so the current client ignores them.
2. **Plain runtime in an adapter worker over a local pipe.** The server spawns `duplex-worker.py` with the installed pinned Python source and weights; the worker uses `DuplexSession` with PCM directly. The server resamples 16 kHz microphone PCM to 24 kHz and returns 24 kHz PCM model audio. This avoids an Opus npm dependency, a second network server, and the 22 s warmup and 71 s ready times of the alternatives.
3. **Generic host hooks and a durable lease.** The operator configures `voiceDuplex.acquire`, `voiceDuplex.health`, and `voiceDuplex.release` as argument arrays (`string[]`), run without a shell in their own process group, with time limits, bounded output, and SIGTERM then SIGKILL on timeout or cancellation. Exit `0` means ready, `10` busy, anything else failed; acquire is a lease that holds until idempotent release. Setting hooks needs the person caller and `confirm: "full-access"`; a bot turn is refused even through approvals. The lease record is written on disk (mode 0600, carrying the release argument array and later the worker pid and start time) before acquire and released on hang-up, lost socket, close or lost socket during prepare, timeout (hook, start, 240 s prepare total), failed start, shutdown, and restart recovery. The worker process close is awaited before release runs; an orphan worker is stopped only when its pid and start time still match. A failed release keeps the record, disables the mode, reports the reason on the next request, sets the `duplex_release_failed` notice once per lease through the existing `voice.status.notice` path, and retries release on the next request or start.
4. **Proxy through the existing call socket.** No model address or token reaches the renderer. One duplex call at a time on the server; a second duplex open falls back to the default mode with a visible `busy` fallback.
5. **Existing speech-to-text beside the model.** The built-in `cohere-nano` engine runs on the CPU (2 GB cap) and fits beside the 11.4 GB model; external STT is remote. User turns still commit and merge with the default rules, and both sides are stored as ordinary messages. Model replies have no model account and are stored as ordinary assistant replies.
6. **Barge-in by dropping output and a quiet gap.** The client stops playback locally at once. The server drops output for withdrawn turns, resets their text, and withholds model output until a quiet gap of 2 model frames (about 266 ms), then starts the next answer for a newer turn. The model has no cancel event and keeps talking for about 3 s, so the gap is the discriminator. A settle window of 5 quiet frames ends a turn; a turn with no model reply is handed to the normal bot turn.
7. **Delegation from the user transcript only.** A deterministic router (questions, work verbs, long transcripts) routes to the normal bot turn, mutes the speech model, speaks a short notice first, and sets `working`. Model text is only reply text: it never runs tools, approves anything, or proves work is done.
8. **Bounded context card and bounded frame.** The card holds the bot's role and recent conversation (1,200 tokens, no cards, secrets, tool output, or replaced messages), clipped to 4,000 characters, and is sent only over the local pipe. **Amended 2027-01-03:** the card is the Korean no-greeting persona template with the bot's name and the optional compaction summary; raw recent conversation lines and the bot description are left out after the #2854 tuning measured silence and history echoes from raw history and self-introduction overlap from the generic card.
9. **Visible fallback and persistent words.** Any start or runtime failure sends `fallback` and `mode: "default"`, keeps committed words, answers a withdrawn committed turn through the default spoken-reply path, and continues the same call in the default mode.
10. **Pinned, verified files; no downloads at start or in tests.** The model source files, weights, and license files are pinned by URL, size, and SHA-256; the installer records digests and the server verifies the pack before use. Tests use a fake worker process and fake hook scripts; the live check is a script that is not run here. Hook settings are argument arrays in protocol draft v0.2.

## Alternatives

- **Implement an Opus codec in the server to reuse the plain server's WebSocket.** It would add an npm dependency and resampling on both ends, while the runtime's own session API already accepts PCM. Rejected.
- **Drive the vLLM-Omni realtime server.** It needed 71 s to ready and 17.85 s to first output in one cold run, and is a second server to run and secure. Rejected.
- **Stop/start the other local model from the server itself.** Host-specific names and commands must not be in the repository, and its on-demand launcher can start it again during a call. Generic hooks that hold the lease are the boundary. Rejected.
- **A command string split by the server.** Quoting is a source of bugs and re-invented shell syntax. Argument arrays make the no-shell contract explicit. Changed in v0.2.
- **Wait for the model to stop after an interruption.** It emits no cancel event and keeps talking for about 3 s. The server withholds output and uses a quiet gap. Rejected.
- **Let the client tag late audio.** The client cannot tell which audio frames belong to withdrawn speech when the model generates continuously. The server owns the gate. Rejected.

## Consequences

- The default call mode and old clients/servers are unchanged; the new frames appear only after a client requests duplex and the server advertises `voice-call-duplex`.
- A machine without hooks configured reports the mode unavailable (`not_configured`) and never runs host code by default. Hooks can be set only by the person with the full-access confirmation.
- The speech model and its runtime are a large explicit download (about 10.5 GB of weights plus the Python runtime) on Linux x64 with a supported NVIDIA GPU; no test or server start downloads them.
- The quiet-gap rule is a heuristic because the model has no cancel event; the desktop must stop playback itself and run echo cancellation since the model hears the microphone continuously.
- The desktop call loop, echo cancellation, and the live check remain open. The live check script measures the five numbers from the issue when run on the GPU host.
