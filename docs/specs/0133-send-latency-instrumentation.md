- Status: accepted (with the implementation PR)
- Date: 2027-01-01
- Related: [spec 0048](0048-joint-update.md#feature-lists) (feature lists and old peers), [spec 0118](0118-safe-send-and-duplicate-suppression.md) (`conversation.send` identity)

## Goal

Measure where send time goes for an ordinary desktop 1:1 Korean message, from the last confirmed Korean input to the first visible rendered assistant answer. The instrumentation is local and anonymous, is off by default, never changes `canSend`, `onSend`, IME handling, or send timing, and never logs, stores, or transmits message text, jamo, key timing sequences, embeddings, identifiers, or raw samples.

## Scope

| In | Out |
| --- | --- |
| Desktop 1:1 new Korean text sent to a bot | Edits and replies, attachments and comments, team and worker chats, voice input, slash text, and busy follow-ups |
| Default-off flag with no clock reads, listeners, timers, events, or writes while disabled | UI for the aggregates, upload, or any network export |
| Monotonic local intervals from `performance.now()` inside each process | Comparing timestamps or clocks between processes |
| Server elapsed intervals joined only by the existing request identity in memory | Persisting, logging, or broadcasting elapsed fields |
| Bounded local anonymous aggregates by coarse categories | Raw samples or per-send identifiers in aggregate storage |

## Desktop timing points

Only these points are timed. Each interval is the difference between two points on the same monotonic clock in the renderer. A missing point omits that interval; nothing is fabricated or clamped upward.

| Point | Real location | Definition |
| --- | --- | --- |
| `t0` last confirmed Korean input | `Composer.tsx` | The timestamp of the latest confirmed typed Hangul insertion. IME composition updates before `compositionend` are tentative and do not count. Paste, accepted reply suggestion, voice, programmatic fill, mention insertion, list continuation, and deletion clear `t0` and mark the draft as not typed |
| `t1` accepted send | `Composer.tsx` `send()` | The moment `canSend` is true and `onSend` is accepted for an eligible draft |
| `t2` request dispatch | `store.ts` `deliver()` | Immediately before the bridge call `api.send(input)` that sends the `conversation.send` request |
| `t3` first assistant answer received | `store.ts` push subscription | The first push carrying non-empty assistant answer text for that run: `run.draft`, a `draft` push, or a non-progress assistant message. `run.progress`, status lines, reasoning/activity, steps, failures, and existing snapshot runs do not count |
| `t4` first visible rendered answer | `Thread.tsx` | The first rendered non-empty assistant answer text committed for that run to the DOM: the streaming draft bubble or the final assistant bubble |

The measured intervals are `t0 -> t1` (typed input only), `t1 -> t2`, `t2 -> t3`, and `t3 -> t4`.

Eligibility is decided in the desktop renderer before an interval is created: a normal 1:1 chat composer, no edit or reply intent, no attachments, comments, uploads, voice, slash text, or busy follow-up, and text containing a Hangul syllable. Paste and accepted suggestions are classified as their own input sources and never start `t0`.

## Server timing points

The server times only a structurally eligible new 1:1 `conversation.send` request received on a WebSocket connection whose `features.report` event list contains `send.latency`. The HTTP `/rpc` ingress has no outbound event channel and is not timed. All server values use `performance.now()` in the server process.

| Point | Real location | Definition |
| --- | --- | --- |
| `s0` ingress | `protocol/session.ts` `#handle` | Before dispatch of the accepted request |
| `s1` ACK sent | `protocol/session.ts` `#send` | Immediately before the response frame for that request leaves the connection. The ACK is distinct from the assistant answer |
| preparation | `loop/engine.ts` `composeSystem` | The duration inside `composeSystem` only. Only this movable serial preparation counts toward the savings upper bound; it is never the full request wait |
| `s3` stream call | `loop/engine.ts` `provider.stream` | The existing monotonic time immediately before the provider stream call |
| `s4` first valid answer text | `loop/engine.ts` stream reader | The first non-whitespace assistant `text` event of the stream attempt that answers the turn. Narration moved to a tool step, `text_taken`, mention re-drafts, retries, fallbacks, cancellation, and errors reset the candidate |
| `s5` stream end | `loop/engine.ts` stream reader | The `done` event of the answering stream |
| `s6` answer outbound | `protocol/session.ts` `#sendEvent` | The first `message.delta` with text for the tracked turn, or the final assistant `message` event, on the originating connection |

The elapsed fields on the event are `ingressToAckMs`, `ackToFirstAnswerMs`, `composeSystemMs`, `streamCallToFirstAnswerMs`, `firstAnswerToStreamEndMs`, and `firstAnswerToOutboundMs`. Each is optional and is sent only when actually observed and non-negative.

The desktop matches the event's existing request id (`conversation.send` `id`) to its in-memory trace; it never subtracts server values from client values. Server aggregate fields are stored separately. `prepSavingsUpperBoundMs` in the aggregates is the sum of `composeSystemMs` only, never `ackToFirstAnswerMs` or any full wait.

## Protocol gate and old peers

- `packages/protocol` adds feature `send-latency` and event `send.latency`. The event data has only the existing request id and the optional elapsed fields above.
- The server lists `send-latency` in `app.version`. It emits `send.latency` only after the requesting connection reported that event kind, so an old app, a connection with no event list, or an app with the flag off receives nothing.
- The desktop client includes `send.latency` in its `features.report` event list only when the local flag is on and the server lists `send-latency`. An old server is therefore never asked for it.
- The event is never appended to the event log, never broadcast through `hub.pass`, never sent to another subscriber, and never logged. It travels only through the originating `Subscriber.send` path with a non-persisted sequence number.
- Retries, fallbacks, `text_taken`, cancellation, turn errors, ineligible requests, and disconnect clean up all in-memory trackers without emitting an event.

## Flag and disabled behavior

`CLASSIFY_SEND_LATENCY=1` turns the flag on in the desktop main process; it is off by default. Main passes it to the protocol client and to the server assistant event handler, and preload exposes the boolean on the bridge. The renderer checks the bridge boolean before any clock read, listener, timer, map update, or storage write. With the flag off, the server receives no `send.latency` in the event report and performs no added clock read, event write, timer, or log write.

## Desktop integration

- `Composer.tsx` tracks only the latest input provenance and confirmed Korean timestamp, classifies text kind, and offers one accepted-send token to `store.send` without changing `canSend`, `onSend`, composition, or submit behavior. It takes an optional latency scope so team, worker, subagent, and quick composers are never instrumented.
- `Conversation.tsx` supplies the scope for the ordinary 1:1 chat composer: new or continuing conversation, coarse network from the connection view, coarse runtime from the platform, and the coarse model bucket (currently `unknown` because the renderer state carries no model ref; the bucket and classifier exist).
- `store.ts` consumes the token only for ordinary new sends, records dispatch before `api.send`, observes assistant pushes for `t3`, drops traces on failure, queued follow-up, edit/reply, or leaving the session, and sends `send.latency` pushes to the latency module instead of store state.
- `Thread.tsx` marks `t4` from a layout effect when non-empty assistant answer text for the tracked run is rendered. A late response after leaving the conversation or after a failed send is never marked as rendered.

## Local aggregates

Aggregates live in memory and, only while enabled, in one bounded `localStorage` entry. Each bucket key is coarse and bounded: Korean text kind (`short` up to 20 non-space characters, `long` over 20, or `code` mixed with ASCII letters, digits, or code punctuation), input source (`typed`, `paste`, `suggestion`, `other`), conversation (`new` or `continuing`), model (`small`, `standard`, `reasoning`, `unknown`), network (`local`, `direct`, `relay`, `ssh`, `address`, `unknown`), and runtime (`macos`, `linux`, `windows`, `other`). There are at most 96 buckets.

Each bucket stores counts and sum/min/max of completed intervals, plus `prepSavingsUpperBoundMs` summed only from server `composeSystemMs`. Request ids exist only in ephemeral in-memory maps with cleanup; aggregates never contain request ids, text, jamo, key timing, embeddings, or raw samples.

## Test plan

- Protocol: `send.latency` sample parses, `send-latency` feature is listed, unknown event handling for old peers stays intact.
- Server unit: disabled connections read no clock and emit nothing; eligible trackers produce each interval from controlled monotonic times; narration, `text_taken`, retries, fallbacks, cancellation, and disconnect clean up without fabricated or duplicate events; event-builder payload has only allowed fields.
- Server daemon: a real WebSocket client that reported `send.latency` receives its event; another client does not; the event is not in the persisted event log; an old client with no event report receives nothing; an ineligible reply/attachment/team/busy send receives nothing.
- Desktop main: feature report includes `send.latency` only with flag on and the server feature; the real `connectClassifyServer` transport parses `send.latency` and `createServerAssistant` forwards it as a push; old server and flag-off paths do not.
- Desktop renderer unit: category classifiers; aggregate bounds and privacy; monotonic intervals; server join by request only; late response and navigation cleanup; flag-off produces no clock reads or storage writes.
- `Composer.test.tsx` regressions: IME composition and Enter during composition, Enter and Shift+Enter, click send, paste, accepted suggestion, edit and reply exclusion, deletion, draft navigation, and late/unmounted input events, with the existing send behavior unchanged.
- Targeted commands only; never `npm run check` for this change.
