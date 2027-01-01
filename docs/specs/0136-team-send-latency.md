# 0136. Team send latency: the first attributable reply

- Status: accepted on merge
- Date: 2027-01-01
- Part of [#2760](https://github.com/chaeyn/classify/issues/2760)
- Related: [team chat reliability](0128-team-chat-message-reliability.md), [direct chat latency](0135-send-latency-instrumentation.md)

## What counts

One explicit team send can produce several replies. Measure **L** once per original send: the earliest display time of a retained answer body minus the send time. Both readings use `performance.now()` in the same renderer. Record the start immediately before sending, never on ACK. Record the first non-whitespace answer body synchronously in the thread's layout effect, whether streamed or posted. This measures the render boundary, not physical screen presentation. Ignore progress, narration, link rows and empty content. Never substitute event arrival, server time or generation order for display time.

Use the regular desktop update path only. Do not change routing, delay sends, start speculative calls, train a model or ship another client. Worker chats are out of scope. The direct-chat option, protocol and aggregates remain unchanged.

## Opt-in and ownership

Desktop owns the local team option (off by default), main-to-renderer transport, matching and display. Show negotiation status, valid count, exclusions by reason and local L p50/p95. Provide stop and clear-team-only controls. Stop disables collection immediately; clear also deletes team aggregates. Neither operation can allow old in-flight data to repopulate the counters.

Core owns server attribution and protocol negotiation. Negotiate `team-send-latency` separately per connection through `app.version` and `features.report` on reconnect. Start only after successful negotiation. Off, unsupported and failed negotiation paths send normally without team measurement frames or tracking. Never delay a send for negotiation.

## Identify the reply before it can be displayed

1. Register the original `conversation.send` parameter `id` as `requestId` for the current connection generation. Resending the same request does not restart its clock or create a second sample. Core matches the team post to candidate turns via `turns.team_post_id`. The ACK's `turnId` alone is not attribution.
2. Core maps message IDs to attempts in memory. On the negotiated originating connection only, attach **both** `requestId` and `attemptId` to the first body frame itself (`message.delta` or `message`), even before a binding event. Decorate a private frame copy, never the shared event or replay history. A stream that becomes the same posted answer keeps its attempt and first display time. A retry, fallback or replacement after `text_taken` gets a new attempt, even on the same turn.
3. Desktop matches by connection generation, registered request and attempt. Use `turnId` only as a cross-check. Ignore stale generations and unrelated, unregistered requests. Capture the first display per attempt even before binding. Keep the earliest timestamp through repeated effects, held rows and stream-to-post transitions. Do not infer a key from turn, run, history or a single remaining candidate.

### Ordinary traffic versus lost keys

An ordinary uninstrumented message with no keys is **not** evidence of loss. It neither creates a candidate nor excludes any request. For a targeted body, preserve its measured status from receipt independently of the continued presence of both keys. Check this invariant through `applyDelta`, `applyMessage`, `emitRun`, `queueDraft` to `sendDrafts`, `pushRow` and `read.held`. Never merge unsent drafts across attempts.

If Core cannot key a targeted first body, it must include an explicit sequenced request exclusion before the final seal. If Desktop loses either key on a known target, mark the affected original request excluded **before aggregation**, even for a single attempt or when another reply has rendered. Never repair it via `replaced` followed by refresh, resync or history. If loss is confirmed but its scope is unknowable, exclude all measured requests active at that point, not future requests. A later valid frame cannot reverse exclusion.

## Finalize once, independent of delivery order

Core sends `team.send.latency` only to the requesting connection. Order and deduplicate by request-local sequence number. `bind` links a candidate, `invalidate` discards only that attempt, and `commit` marks a retained body. The last event, `seal`, lists every attempt and its final state. It is not a display notification.

- Buffer out-of-order evidence within the limits below. Before counting, require a complete sequence through seal, no exclusion, consistent bindings and an exact match against the final list. Conflicting duplicates or ambiguous attribution disqualify the request. An early seal cannot bypass an earlier missing exclusion.
- With no retained candidates, exclude immediately after validation. Otherwise take the minimum recorded display time over retained attempts only. If none has displayed, wait until a retained display or expiry. Synchronous recording means a future display cannot be earlier. Reject negative or non-finite L. Finalize at most once and release matching state. Ignore late duplicates.
- Bound memory to 32 active requests, 32 attempts per request and 256 attempts per session, including pre-bind observations. Expire at 300 seconds from the original send, not from seal or retry. Exclude an affected request rather than evict evidence and count a later display. Distinguish capacity loss, ambiguous attempts, missing sequence or seal, no retained reply and `missingDisplay` at expiry. Clear matching state on completion, expiry, stop, reset and disconnect.

Persist only anonymous local team histograms and counters. No server persistence, logging of measurement keys, raw samples, content, keystrokes, identifiers in aggregates, upload or export. Report L for 100 valid real team sends separately from synthetic tests and the direct-chat gate. Routing and queue delays contaminate existing spans: do not sum them or report a savings ceiling until movable serial preparation is isolated. Review removal after the pilot.

## Integration checks before the pilot

Use synthetic fixtures and a controlled monotonic clock. Assert intermediate counts as well as the final result.

| Scenario | Required result |
| --- | --- |
| Send at 10 ms, display B at 40 and A at 60, bind in reverse order, delayed ACK, duplicate seal | Both retained: one 30 ms sample. Invalidate B instead: one 50 ms sample. |
| Seal arrives before bind, commit or a sequenced exclusion | Zero samples while any sequence is missing. A late exclusion leaves zero samples, not a temporary count followed by rollback. |
| Complete seal before render; held row released later; stream becomes posted | Wait for the first valid display, count once, never use seal time. |
| Ordinary unkeyed messages mixed with tracked replies | No extra candidates or exclusions. The tracked request still counts. |
| Core cannot key the first frame; separately drop either key in each desktop path | Exclude before aggregation even with one attempt. Unknown scope affects only then-active requests. Refresh cannot restore eligibility. |
| Same-turn replacement with pending drafts, fallback, resend and multiple replies | Keep pending bodies separate, discard only invalid attempts and preserve the original start. |
| Missing seal, missing display, conflicting evidence, invalid duration, each capacity boundary and timeout | No guessed or zero-filled sample; verify reason counters and cleanup. |
| Stop, clear, reconnect, replay, old peers, second connection, direct and worker chats | No stale joins, cross-connection keys, cohort leakage or change to ordinary sends. Verify no measurement data in logs, replay or server storage. |
