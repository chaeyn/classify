# 0130. Server STT live interim transcription for the composer input

- Status: proposed (approved by chaeyn for implementation)
- Date: 2026-12-29
- Issue: [#2642](https://github.com/chaeyn/classify/issues/2642)
- Related: spec [0068](0068-voice.md) (voice: talk and hear replies), spec [0048](0048-joint-update.md) (joint update and feature lists), [ADR 0034](../adr/0034-voice-engines-on-classify-server.md), [ADR 0036](../adr/0036-built-in-voice-engine-download.md), [ADR 0063](../adr/0063-device-stt-and-server-gpu-tts.md), [Voice guide](../voice.md), issue [#2556](https://github.com/chaeyn/classify/issues/2556) (desktop on-device transcript)

## Problem

The composer input already displays server speech-to-text partials: `voice.stt.partial { session, text, engine }` reaches the desktop through `apps/desktop/src/main/server/voice.ts` and the renderer `voiceInput.ts` -> `VoiceButton` -> `Composer.onVoicePartial` -> `applyTranscriptPartial`, and the mobile app consumes the same event. The final `voice.stt.close` result replaces the interim text. The transport and UI are not the gap.

The built-in `cohere-nano` server path only emits text when a whole `PcmSegmenter` segment finishes decoding. `apps/server/src/voice/segment.ts` defaults to `MIN_SEGMENT = 15 s` and `MAX_SEGMENT = 35 s`, with quiet-window cut after the minimum and forced cut at the quietest window between 20 and 35 seconds. While recording, `apps/server/src/voice/sessions.ts` feeds pushed PCM to the segmenter and enqueues only finished segments. So the first server partial arrives at about 15 to 35 seconds, and later partials only update at segment ends. `nano-worker` is one ONNX child process with a serial request queue. When the desktop falls back to server STT (older macOS, unsupported locale, missing asset), the input stays empty for most of the utterance, unlike on-device SpeechAnalyzer.

External server STT (`apps/server/src/voice/external.ts`) sends one WAV to `/v1/audio/transcriptions` at `voice.stt.close` and has no live path. It is not part of this first phase.

## Goal

While a person speaks with the built-in `cohere-nano` server STT engine, the server periodically decodes the pending (not yet cut) audio segment and emits a `voice.stt.partial` cumulative snapshot containing the already-confirmed segments plus the current pending text. Partials appear within roughly 1 to 2 seconds of speech, never block segment confirmation, never change the final `voice.stt.close` transcript, and never break fallback when an intermediate decode fails.

## Scope

| In | Out |
| --- | --- |
| Built-in `cohere-nano` live interim decodes during an open session | External STT live interim (phase 2, separate future issue) |
| `PcmSegmenter.peek()` for a non-destructive recent pending window | Any protocol or event shape change |
| Throttling, single in-flight, segment-priority backpressure, cancel abort, ignored intermediate failures | Device STT (macOS 26+ / iOS 26+ `SpeechAnalyzer`) |
| Confirmed + interim text composition and exact final text | Changing `nano-worker` model, chunking, or decode budget |
| Server unit/daemon tests; updating spec 0068 and voice docs | Desktop or mobile UI changes (existing partial/final handling already works) |

## Current code facts

- `sessions.ts` enables the live path only when `first.live === true && first.warm !== undefined`. Only `cohere-nano` sets `live: true` and provides `warm()`.
- `LiveDecode` holds `segmenter`, a serial `queue`, confirmed `texts`, and `failure`. `enqueue()` runs `transcribe([decode.engine], [segment], { language, signal })`, trims text, appends to `texts`, and emits `decode.texts.join(" ")`.
- `close()` calls `segmenter.finish()` to get the tail segment(s), enqueues them, awaits the queue, and on success returns `decode.texts.join(" ").trim()`. If a live decode failed, it falls back to the remaining engines with all `session.chunks` and optional partials from `registry.transcribe`.
- `cancel()`/connection drop calls `end()`, removes the session, releases the warm lease, and aborts `session.abort.signal`.
- `PcmSegmenter` keeps pending samples and an odd-byte carry. `#cut` trims silence and returns finished segments; there is no way to read the pending samples.
- `nano-worker.ts` loads preprocessor/encoder/decoder and handles one IPC request at a time; `resident.ts` serializes requests to the worker. There is no concurrency inside the worker.

## Design

### Segmenter peek

Add a read-only method to `PcmSegmenter`, for example:

`peek(options?: { maxSeconds?: number }): Uint8Array`

- It snapshots the current pending samples without changing `#pending` or `#carry`. Odd-byte alignment stays exactly as `push`/`finish` would see it; no unpaired byte is emitted.
- It takes the most recent `maxSeconds` of pending audio (default 12 seconds, enough for a readable interim while bounding decode cost and latency), then applies the existing silence threshold and leading/trailing silence trim. If no voiced samples remain it returns an empty array.
- A `pendingSeconds` or `newSamples` helper is optional; the voice session can track pushed bytes itself. The segmenter must not reset its pending audio, cut state, or carry when peek is called.
- Existing `push`/`finish` behavior and every existing `segment.test.ts` assertion stay unchanged.

### Interim scheduling in sessions

Add interim state to `LiveDecode` (or a side object owned by the session), with constants in `sessions.ts` (exported or injectable for tests):

- `INTERIM_MIN_NEW_SECONDS` about 1.0 to 1.2 seconds of newly pushed audio before the first/next interim decode.
- `INTERIM_MAX_WINDOW_SECONDS` 12 seconds for the peek window.
- `INTERIM_MIN_SPEECH_SECONDS` optional short guard (~0.2 seconds) to skip noise before producing a partial.

Flow:

1. `push()` feeds the segmenter as today. If any finished segments are produced, enqueue them first (segment priority) and invalidate any pending interim generation so a stale interim result cannot overwrite the confirmed text.
2. When no segment decode is queued or running, no interim decode is in flight, and at least `INTERIM_MIN_NEW_SECONDS` of new audio has arrived since the last interim attempt, schedule one intermediate decode of `segmenter.peek()`.
3. At most one intermediate decode runs at a time. While it runs, new pushes only accumulate audio and mark the pending window dirty; when it settles and the queue is idle again, another intermediate decode may start only after the threshold of new audio.
4. Intermediate work does not call the fallback path. It uses the same live engine (`decode.engine`), language, and session abort signal (the same `transcribe([decode.engine], [pcm], ...)` path or the engine stream directly, without mutating `decode.texts` and without setting `decode.failure`).
5. An in-flight intermediate is not cancelled just because a segment becomes available; segment decodes are enqueued after it in the serial queue. Its result is discarded if its generation no longer matches (a segment was confirmed while it ran, `close()` started, or cancel happened). This keeps the worker protocol simple; the 12 second window bounds any wait.
6. Advance the audio watermark when starting an intermediate attempt, so a failing decode is not retried in a tight loop by every push. The next attempt waits for another threshold of new audio.

### Partial text composition

Keep two separate strings in live state:

- `confirmed`: the current joined `decode.texts` (segments already confirmed by a normal segment decode).
- `interim`: the trimmed text of the latest accepted intermediate decode, or empty.

On an accepted intermediate result, emit:

`voice.stt.partial { session, text: joinNonEmpty([confirmed, interim]), engine: decode.engine.id }`

On a confirmed segment, append its trimmed text to `decode.texts`, set `interim = ""`, and emit the confirmed text immediately. The partial remains a cumulative snapshot of the whole session (`session`, `text`, `engine`), exactly as today. Intermediate text is never appended to `decode.texts` and never participates in `close()`'s final return.

### Close, cancel, failure

- `voice.stt.close`: mark the session `transcribing`, invalidate pending interim generation so late intermediate results are ignored and no new intermediate starts, finish the segmenter, enqueue the tail segments, wait for the queue, and return `decode.texts.join(" ").trim()` as today. If an intermediate was already in flight, the final tail decode may wait behind it in the serial queue; its result is still ignored and cannot alter the final text.
- `voice.stt.cancel` / connection drop: existing `end()` aborts the session signal and releases the warm lease. Any in-flight intermediate rejects with the abort and is ignored; no partial is emitted after cancel and `close()` rejects with `not_found` as today.
- Intermediate failure (decode error, timeout, abort from a full in-flight queue, resident worker error): log through the existing `options.log` if useful, clear the interim state, and continue. It must not set `decode.failure`, must not trigger fallback to another engine, must not fail `close()`, and must not prevent the next segment decode. The final close fallback still runs only when a confirmed segment decode fails, as today.
- Existing final-only engines and the `voice.stt.close` streaming/fallback path keep their current behavior. External STT remains final-only in this phase; document that its partials appear during close, not while recording.

### Performance and resource bounds

- Each intermediate decode is at most 12 seconds of PCM, and at most one is in flight per session, and one live session exists per connection. Segment confirms keep priority, and interim attempts only start when the segment queue is idle.
- Intermediate decodes are skipped for silence-only pending audio. Short pauses stop interim traffic rather than repeatedly decoding noise.
- No new process, protocol field, event kind, or stored data. Partial events stay ephemeral and are never written to SQLite (spec 0068).

### Client and compatibility

No desktop or mobile change is required: the existing `voice.stt.partial` handling updates the composer input, and `voice.stt.close` replaces it with the final transcript. One server is paired with each session; older servers simply keep emitting only segment-level partials. No feature key or `minServer` bump is needed because the event and method shapes do not change.

## Test plan

Server unit tests in `apps/server/src/voice/segment.test.ts`:

- `peek()` returns pending audio without affecting the next cut/finish result.
- The peek window caps to the most recent `maxSeconds`, trims silence, returns empty for silence-only audio, and keeps 16-bit alignment across odd byte pushes.

Server session tests in `apps/server/src/voice/sessions.test.ts` with fake live engines, a fake clock, and controllable decode promises:

- Short audio below the threshold emits no partial; at/above threshold with no segment cut, an interim partial is emitted (`confirmed` empty plus interim).
- Throttle: many small pushes trigger at most one intermediate per threshold; no tight retry after failure.
- Single in-flight: pushes while an interim decode is pending do not start a second concurrent decode; after it settles, the next threshold can start another.
- Segment priority: while a 15+ second segment decode is queued/running, no intermediate decode starts; after it confirms, the partial is the confirmed text and interim clears.
- Composition: confirmed segment text plus interim text is emitted in order, and a subsequent segment confirmation replaces the interim with the confirmed snapshot.
- Close: final `voice.stt.close` text equals the confirmed segments plus the tail and never includes interim text; closing ignores a late intermediate resolution.
- Cancel: cancelling during an in-flight intermediate aborts the signal, emits no further partials, releases the warm lease once, and rejects `close` with `not_found`.
- Intermediate failure is ignored: a failing intermediate does not set `decode.failure`, does not trigger fallback, and the final close still succeeds with the exact confirmed text.
- Existing tests for live segment partials, fallback on confirmed decode failure, warm lease, and external/final-only behavior stay green.

Spec and docs updates in the implementation PR: update spec 0068's description of `voice.stt.partial` (built-in engine now emits interim partials between segment cuts, not only one per decoded segment) and the voice guide if it describes server STT timing. Desktop `Composer`/`voiceInput` tests already cover partial replacement and final replacement; no separate UI issue is required unless the UI behavior changes.

## Open questions

- Exact threshold and window constants (about 1.0 to 1.2 seconds new audio, 12 seconds max window) should be tuned with a real `cohere-nano` recording if interim latency or CPU cost is too high; the interface and tests should not depend on exact numbers beyond exported constants.
- Whether external STT should use periodic re-transcription of the recent window or a streaming transcription API later. This phase intentionally omits external live interim.
- Whether to send an interim decode failure log at debug or warn level; keep it out of the error path and out of user-visible notices.
