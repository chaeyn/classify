# 0136. Heartbeat diagnostics for the primary and joined daemon

- Status: accepted (with the implementation PR)
- Date: 2027-01-01
- Issues: [#2785](https://github.com/chaeyn/classify/issues/2785), related [#1009](https://github.com/chaeyn/classify/issues/1009)

## Goal

Diagnose whether a missed WebSocket heartbeat comes from delayed local handling, an unanswered ping, or queued outbound data. Measure only process-local monotonic intervals on the primary and joined endpoints and emit compact, rate-limited anomaly summaries. Normal traffic stays silent, no identifiers or payloads reach the log, and heartbeat bytes, automatic pong behavior, timeout thresholds, reconnects, and wire messages stay unchanged.

## Scope

| In | Out |
| --- | --- |
| Local heartbeat measurements on the primary WebSocket hub (`daemon/websocket.ts`) and the joined link (`join/link.ts`) | Any wire message, ping payload, protocol method, event kind, or feature flag |
| Independent event-loop delay sampling in each process while a connection is active | Comparing clocks or timestamps between processes, or calculating a network round trip time |
| Bounded per-connection memory cleared on close, reconnect, stop, and halt | Persisting samples, exporting diagnostics, or adding a UI |
| Fixed-threshold anomaly triggers with rate-limited aggregate summaries | Changing `pingIntervalMs`, `idleMs`, `autoPong`, ping frames, timeouts, or reconnect behavior |

## Measurements

All times are differences of `performance.now()` in the process that owns the measurement. No timestamp from one process is compared with a timestamp from another process.

| Endpoint | Measurement | Meaning |
| --- | --- | --- |
| Primary | local ping interval | Monotonic duration between consecutive pings sent on one socket |
| Primary | pong turnaround | Monotonic duration from a ping being sent to its pong event on the same socket |
| Primary | outstanding duration | Monotonic duration from a ping being sent to the next pinger tick that finds no pong |
| Primary | queued outbound bytes | `socket.bufferedAmount` read at ping send, pong handling, and timeout |
| Joined | local ping handling interval | Monotonic duration between consecutive ping events handled on one socket |
| Joined | observable auto-pong handling | At the ping event, whether the socket was `OPEN`, which is the condition under which `ws` ran its default automatic pong before emitting `ping`. This proves local handling only, never that the primary received the pong |
| Joined | missing ping silence | Monotonic duration from the last ping (or connection open) to the joined idle timeout |
| Joined | queued outbound bytes | `socket.bufferedAmount` read when a ping or timeout is handled; it includes a queued automatic pong when the write is buffered |
| Both | event-loop delay | Late firing of a local 1 second timer compared with its expected monotonic deadline |

The joined side has no pong acknowledgment event from the application and never invents RTT or claims peer receipt. `ws` calls its automatic pong synchronously before emitting `ping` when the socket is `OPEN`; that branch is left untouched and is the only auto-pong observation recorded.

## Anomaly triggers and thresholds

Each endpoint records samples into its connection state and raises an anomaly when a fixed threshold is crossed. Thresholds are constants or derived from the configured heartbeat interval; tests may inject smaller values.

| Trigger | Endpoint | Condition |
| --- | --- | --- |
| `ping-interval` | Primary | Consecutive ping interval exceeds the configured `pingIntervalMs` plus a tolerance of `max(50, pingIntervalMs * 0.2)` ms |
| `pong-turnaround` | Primary | Pong turnaround exceeds `max(50, floor(pingIntervalMs * 0.5))` ms |
| `missing-pong` | Primary | A pinger tick finds the socket unanswered; the outstanding duration is recorded |
| `missing-ping` | Joined | The existing idle timer drops the socket without a frame or ping; the silence duration is recorded |
| `event-loop-delay` | Both | A sampled event-loop delay exceeds 1000 ms |
| `buffered-bytes` | Both | Sampled `socket.bufferedAmount` exceeds 1048576 bytes |
| `auto-pong-skipped` | Joined | A ping event arrives while the socket is not `OPEN`, so the default automatic pong branch did not run |

## Summary format

Anomalies emit one `warn` log line named `heartbeat-anomaly` through the existing daemon logger on the side that observed it. The event name is fixed and the added fields are allowlisted. No device id, socket id, address, URL, message text, payload, error string, secret, or raw sample timestamp is included.

- Fixed enums: `side` is `primary` or `joined`; `trigger` is one of the trigger names above.
- Numeric fields: `windowMs`, `pings`, `missing`, `maxPingIntervalMs`, `maxOutstandingMs`, `maxEventLoopDelayMs`, and `maxBufferedBytes`; primary also emits `pongs` and `maxPongTurnaroundMs`; joined also emits `autoPongHandled` and `autoPongSkipped`.
- Counts and maxima cover the observation window since the previous summary on that connection and reset after emission. Durations and byte counts are rounded nonnegative integers.
- A summary is emitted only for an anomaly. Healthy ping and pong traffic emits nothing.

Non-terminal anomalies are rate-limited per connection to one summary per 10 seconds; anomalies raised during the cooldown stay aggregated until the next allowed summary. A terminal missing response (`missing-pong` or `missing-ping`) emits before the connection is torn down and resets the window. A connection produces at most one terminal missing response.

## Bounded state and cleanup

Each connection keeps at most 16 recent numeric samples in a ring and fixed-size counters and maxima. The event-loop sampler keeps one unref'd timer per process while at least one connection subscribes and stops it when the last subscriber leaves. Connection state is closed and cleared on socket close, reconnect, link stop, halt, unreadable close, and hub close. Clearing unsubscribes from the event-loop sampler, drops samples and aggregates, and makes later calls no-ops.

Every diagnostics call is wrapped so a failing clock read, logger, or buffered-amount read cannot throw into message handling, the pinger, ping/pong listeners, timeout paths, reconnect logic, or shutdown. The pinger still decides timeouts from its existing `unanswered` set and the joined link still decides idleness from its existing timer.

## Test plan

- Unit diagnostics with a synthetic clock on both sides: healthy pings and pongs emit nothing; delayed ping interval, slow pong turnaround, event-loop delay, queued bytes, and auto-pong skip raise the expected trigger; missing pong and missing ping emit with the outstanding or silence duration; summaries include only allowlisted fields and fixed enums; sample retention stays bounded; cleanup clears state and stops emitting; logger and clock failures never throw.
- Primary wiring: synthetic or real WebSocket ping/pong drives recorded intervals, offsets missing pong, and every event name and field is allowlisted.
- Joined wiring: ping events update auto-pong observations without claiming receipt; idle timeout records missing ping; reconnect and stop clear state.
- Existing join, link, pairing, and daemon websocket tests continue to pass unchanged.
