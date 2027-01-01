- Status: accepted (with the implementation PR)
- Date: 2027-01-01
- Related: [spec 0048](0048-joint-update.md#feature-lists) (feature lists and old peers), [spec 0118](0118-safe-send-and-duplicate-suppression.md) (`conversation.send` identity)

## Goal

Measure where send time goes for an ordinary desktop 1:1 Korean message, from the last confirmed Korean input to the first visible rendered assistant answer. The instrumentation is local and anonymous, is off by default, never changes `canSend`, `onSend`, IME handling, or send timing, and never logs, stores, or transmits message text, jamo, key timing sequences, embeddings, identifiers, or raw samples.

## Scope

| In                                                                                        | Out                                                                                                              |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Desktop 1:1 new Korean text sent to a bot                                                 | Edits and replies, attachments and comments, team and worker chats, voice input, slash text, and busy follow-ups |
| Default-off flag with no clock reads, listeners, timers, events, or writes while disabled | UI for the aggregates, upload, or any network export                                                             |
| Monotonic local intervals from `performance.now()` inside each process                    | Comparing timestamps or clocks between processes                                                                 |
| Server elapsed intervals joined only by the existing request identity in memory           | Persisting, logging, or broadcasting elapsed fields                                                              |
| Bounded local anonymous histograms and counters by coarse categories                      | Raw samples or per-send identifiers in aggregate storage                                                         |

## Desktop timing points

Only these points are timed. Each interval is the difference between two points on the same monotonic clock in the renderer. A missing point omits that interval; nothing is fabricated or clamped upward.

| Point                                | Real location                | Definition                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t0` last confirmed Korean input     | `Composer.tsx`               | The timestamp of the latest confirmed typed Hangul insertion. IME composition updates before `compositionend` are tentative and do not count. `compositionend` confirms the inserted part relative to the text at `compositionstart`; a cancelled composition leaves the earlier confirmed timestamp. Paste, accepted reply suggestion, voice, programmatic fill, mention insertion, list continuation, and deletion clear `t0` and mark the draft as not typed |
| `t1` accepted send                   | `Composer.tsx` `send()`      | The moment `canSend` is true and `onSend` is accepted for an eligible draft                                                                                                                                                                                                                                                                                                                                                                                     |
| `t2` request dispatch                | `store.ts` `deliver()`       | Immediately before the bridge call `api.send(input)` that sends the `conversation.send` request                                                                                                                                                                                                                                                                                                                                                                 |
| `t3` first assistant answer received | `store.ts` push subscription | The first push carrying non-empty assistant answer text for that run: `run.draft`, a `draft` push, or a non-progress assistant message. `run.progress`, status lines, reasoning/activity, steps, failures, and existing snapshot runs do not count                                                                                                                                                                                                              |
| `t4` first visible rendered answer   | `Thread.tsx`                 | The first rendered non-empty assistant answer text committed for that run to the DOM: the streaming draft bubble or the final assistant bubble                                                                                                                                                                                                                                                                                                                  |

The measured intervals are `t0 -> t1` (typed input only), `t1 -> t2`, `t2 -> t3`, and `t3 -> t4`. The paired cohort uses `L = t4 - t1` (send to visible answer) and `commit-to-visible = t4 - t0`.

Eligibility is decided in the desktop renderer before an interval is created: a normal 1:1 chat composer, no edit or reply intent, no attachments, comments, uploads, voice, slash text, or busy follow-up, and text containing a Hangul syllable. Paste and accepted suggestions are classified as their own input sources and never start `t0`. They are counted as exclusions and never enter the paired cohort.

## Server timing points

The server times only a structurally eligible new 1:1 `conversation.send` request received on a WebSocket connection whose `features.report` event list contains `send.latency`. The HTTP `/rpc` ingress has no outbound event channel and is not timed. All server values use `performance.now()` in the server process.

| Point                        | Real location                      | Definition                                                                                                                                                                                                                     |
| ---------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `s0` ingress                 | `protocol/session.ts` `#handle`    | Before dispatch of the accepted request                                                                                                                                                                                        |
| `s1` ACK sent                | `protocol/session.ts` `#send`      | Immediately before the response frame for that request leaves the connection. The ACK is distinct from the assistant answer                                                                                                    |
| `context ready`              | `loop/engine.ts` `collect`         | After the request context is ready, either reused from a prepared turn or assembled from system, history, recall, and compaction, and before provider setup and the stream call                                                |
| `s3` stream call             | `loop/engine.ts` `provider.stream` | The existing monotonic time immediately before the provider stream call                                                                                                                                                        |
| `s4` first valid answer text | `loop/engine.ts` stream reader     | The first non-whitespace assistant `text` event of the stream attempt that answers the turn. Narration moved to a tool step, `text_taken`, mention re-drafts, retries, fallbacks, cancellation, and errors reset the candidate |
| `s5` stream end              | `loop/engine.ts` stream reader     | The `done` event of the answering stream                                                                                                                                                                                       |
| `s6` answer outbound         | `protocol/session.ts` `#sendEvent` | The first `message.delta` with text for the tracked turn, or the final assistant `message` event, on the originating connection                                                                                                |

Every context-ready, stream-call, first-answer, stream-end, and outbound boundary is stored on one attempt record. A new context-ready starts a new attempt and discards the previous attempt's candidate boundaries, so durations never mix attempts. When a turn retries or falls back, the emitted values use the answering attempt's boundaries; `ingressToContextReadyMs` runs from request ingress to that answering attempt's context ready.

The elapsed fields on the event are `ingressToAckMs`, `ingressToContextReadyMs`, `contextReadyToStreamCallMs`, `ackToFirstAnswerMs`, `streamCallToFirstAnswerMs`, `firstAnswerToStreamEndMs`, and `firstAnswerToOutboundMs`. Each is optional and is sent only when actually observed and non-negative.

The desktop matches the event's existing request id (`conversation.send` `id`) to its in-memory trace; it never subtracts server values from client values. Server interval statistics are stored separately from client intervals, and the paired metrics below are computed only from durations.

## Protocol gate and old peers

- `packages/protocol` adds feature `send-latency` and event `send.latency`. The event data has only the existing request id and the optional elapsed fields above.
- The server lists `send-latency` in `app.version`. It emits `send.latency` only after the requesting connection reported that event kind, so an old app, a connection with no event list, or an app with the flag off receives nothing.
- The desktop client includes `send.latency` in its `features.report` event list only when the local flag is on and the server lists `send-latency`. An old server is therefore never asked for it.
- The event is never appended to the event log, never broadcast through `hub.pass`, never sent to another subscriber, and never logged. It travels only through the originating `Subscriber.send` path with a non-persisted sequence number.
- Retries, fallbacks, `text_taken`, cancellation, turn errors, ineligible requests, and disconnect clean up all in-memory trackers without emitting an event.

## Flag and disabled behavior

`CLASSIFY_SEND_LATENCY=1` turns the flag on in the desktop main process; it is off by default. Main passes it to the protocol client and to the server assistant event handler, and preload exposes the boolean on the bridge. The renderer checks the bridge boolean before any clock read, listener, timer, map update, or storage read or write. With the flag off, the server receives no `send.latency` in the event report and performs no added clock read, event write, timer, or log write.

## Desktop integration

- `Composer.tsx` tracks only the latest input provenance and confirmed Korean timestamp, classifies text kind, and offers one accepted-send token to `store.send` without changing `canSend`, `onSend`, composition, or submit behavior. It takes an optional latency scope so team, worker, subagent, and quick composers are never instrumented.
- `Conversation.tsx` supplies the scope for the ordinary 1:1 chat composer: new or continuing conversation, coarse network from the connection view, coarse runtime from the platform, and the coarse model bucket (currently `unknown` because the renderer state carries no model ref; the bucket and classifier exist).
- `store.ts` consumes the token only for ordinary new sends, records dispatch before `api.send`, observes assistant pushes for `t3`, drops traces on failure, queued follow-up, edit/reply, or leaving the session, and sends `send.latency` pushes to the latency module instead of store state.
- `Thread.tsx` marks `t4` from a layout effect when non-empty assistant answer text for the tracked run is rendered. A late response after leaving the conversation or after a failed send is never marked as rendered.

## Paired metrics and cohort

The paired cohort contains only typed sends with a confirmed `t0` and both client and server duration observations for the same request id. Paste, accepted suggestion, and other input sources never enter the cohort.

For each valid paired send:

- `U = min(t1 - t0, ingressToContextReadyMs + contextReadyToStreamCallMs)`: the optimistic savings ceiling from moving serial server preparation earlier, bounded by how long before send the last edit happened. It is never the server `ackToFirstAnswerMs` or any full wait, and no single preparation step is treated as the whole preparation.
- `L = t4 - t1`: send to visible answer.
- `L - U`: the optimistic remaining delay after moving `U`.
- `commit-to-visible = t4 - t0`.

Every valid send atomically adds one count to the `u`, `l`, `lMinusU`, and `commitToVisible` histograms of its bucket, so the four counts are always equal and p50(L) and p50(L - U) are computed on the same cohort. A trace whose `L - U` or any component is negative or non-finite is excluded as `invalidInterval` instead of being clamped.

## Local aggregates

Aggregates live in memory and, only while enabled, in one bounded `localStorage` entry (`classify.sendLatency.aggregates.v2`). Each bucket key is coarse and bounded: Korean text kind (`short` up to 20 non-space characters, `long` over 20, or `code` mixed with ASCII letters, digits, or code punctuation), input source (`typed`, `paste`, `suggestion`, `other`), conversation (`new` or `continuing`), model (`small`, `standard`, `reasoning`, `unknown`), network (`local`, `direct`, `relay`, `ssh`, `address`, `unknown`), and runtime (`macos`, `linux`, `windows`, `other`). There are at most 96 buckets.

Each bucket stores counts and sum/min/max of completed intervals and fixed-bin count histograms for the paired metrics. Request ids exist only in ephemeral in-memory maps with cleanup (at most 64 pending traces and 64 pending server joins); aggregates never contain request ids, text, jamo, key timing, embeddings, or raw samples. An older or malformed storage entry is ignored and overwritten safely; every field is validated on load. A stored v2 bucket with no paired data is valid as an interval-only bucket. Any stored paired data must belong to a `typed` bucket, contain all four histograms, and hold safe nonnegative integer counts with equal safe totals per bucket; a bucket that breaks these rules is ignored. If the combined paired totals across buckets are not safe integers, the stored snapshot is ignored. A corrupt cohort therefore never contributes to the valid count or produces a `go`.

### Histogram precision

Histogram bins use fixed upper bounds in milliseconds: `5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000`, plus one overflow bin for values above 10000 ms, with values clamped at 60000 ms. Bins therefore resolve 5 ms up to 30 ms, 10 ms around the 100 ms decision threshold, 25 ms up to 200 ms, and coarser beyond. Quantiles are estimated by linear interpolation inside the bin; p50 and p95 are reported for all four paired metrics.

Because only count histograms are stored, quantile estimates are resolution-bounded interpolations, not exact order statistics and not a statistical confidence interval. Interpolation can place an estimate near either edge of its bin, so the error of each p50 can approach a full bin width and the half-width sum `uncertaintyMs = (binWidth(p50(L)) + binWidth(p50(L - U))) / 2` is only a quantization figure, not a worst-case bound; it must not be treated as a guarantee. The conservative edge bound is `p50(L).lowerBoundMs - p50(L - U).upperBoundMs`, which assumes the worst edge of both bins. Values above 10000 ms are clamped at 60000 ms and counted in the overflow bin, whose true upper edge is therefore unknown and whose point estimate is only a clamped interpolation; if p50(L) or p50(L - U) falls in the overflow bin, the conservative bound is unavailable and the report holds.

### Exclusions and decision

Every send that starts instrumentation is counted once in either the valid cohort or one exclusion reason: `paste`, `suggestion`, `otherSource`, `missingCommit`, `missingAnswer`, `missingServer`, `missingServerTiming`, `invalidInterval`, `failedSend`, `runFailed`, `leftSession`, or `evicted`. A send excluded for its input source is not counted again when its pending server event expires.

The optimistic median improvement is `p50(L) - p50(L - U)` on the same valid cohort; it is a ceiling, not a measured gain. The report is `hold` unless all of the following hold:

- valid cohort size is at least 100;
- the four paired histogram totals agree;
- unexpected exclusions (`missingCommit`, `missingAnswer`, `missingServer`, `missingServerTiming`, `invalidInterval`, `failedSend`, `runFailed`, `leftSession`, `evicted`) are at most 20% of valid plus unexpected attempts;
- the improvement is at least 100 ms and `improvement - uncertainty` is also at least 100 ms;
- the conservative edge bound `p50(L).lowerBoundMs - p50(L - U).upperBoundMs` is also at least 100 ms;
- neither p50(L) nor p50(L - U) is in the overflow bin, so the conservative bound is finite.

Point estimates are kept in the report (`optimisticImprovementMs`, `uncertaintyMs`), and the decision also reports `conservativeImprovementMs` (null when the overflow bin makes it unavailable). Each failed gate adds its own reason to `holdReasons` (`below-threshold`, `uncertain`, `conservative-bound`, `overflow`, and the cohort and exclusion reasons).

A `go` report only permits evaluating rules first; it never opens PR 2-4 or training by itself.

## Test plan

- Protocol: `send.latency` sample parses with the context bounds, `send-latency` feature is listed, the removed single-step prep field is rejected, and unknown event handling for old peers stays intact.
- Server unit: disabled connections read no clock and emit nothing; eligible trackers produce each interval from controlled monotonic times; context-ready and stream-call boundaries never mix attempts; narration, `text_taken`, retries, fallbacks, cancellation, and disconnect clean up without fabricated or duplicate events; event-builder payload has only allowed fields.
- Server daemon: a real WebSocket client that reported `send.latency` receives its event; another client does not; the event is not in the persisted event log; an old client with no event report receives nothing; an ineligible reply/attachment/team/busy send receives nothing.
- Desktop main: feature report includes `send.latency` only with flag on and the server feature; the real `connectClassifyServer` transport parses `send.latency` and `createServerAssistant` forwards it as a push using the renderer client key as the request id; old server and flag-off paths do not.
- Desktop renderer unit: category classifiers; histogram bounds and quantile precision; paired cohort equality; conservative edge-bound decision with an adversarial edge-interpolated cohort where the half-width gate falsely passes, a true pass, and clamped overflow medians; paste and suggestion exclusion; exclusion counting for missing data, failures, navigation, eviction, and invalid intervals; server join by request before or after paint; monotonic intervals; late response and navigation cleanup; malformed storage and bounds; stored paired-histogram validation against complementary corrupt buckets, unsafe counts and pooled totals, legitimate multi-bucket reload, and recovery on the next fresh sample; flag-off produces no clock reads or storage reads or writes.
- `Composer.test.tsx` regressions: IME composition and Enter during composition, `compositionend` confirmation and cancellation, Enter and Shift+Enter, click send, paste, accepted suggestion, edit and reply exclusion, deletion, draft navigation, repeated sends, and late/unmounted input events, with the existing send behavior unchanged.
- Targeted commands only; never `npm run check` for this change.
