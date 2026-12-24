# 0094. Team route log

- Status: accepted
- Issue: #2024
- Related: spec [0064](0064-team-chat-routing.md) (team routing), spec [0083](0083-team-routing-skip-by-default.md), spec [0092](0092-team-answerer-scope.md), spec [0102](0102-team-routing-corrections.md) (team routing corrections), spec [0105](0105-team-routing-work-context.md) (member current work and last message)
- Updated by: spec [0105](0105-team-routing-work-context.md) (optional currentWork and lastMessage on context members)

## Goal

Every team routing decision keeps the context that was sent to the routers, each backend's raw reply and outcome, and the final roles, so Jev's accuracy can be measured and corrections can train a future routing model. The log never changes a decision, and a failed write never fails the post.

## Storage

Rows live in the SQLite table `team_route_log` (migration 95), not in a JSONL file. A conversation delete cascades to its rows in the same database transaction as its messages, a write failure can be caught without touching the message transaction, and `since` reads need no file scanning or rotation. The table references `conversations (id)` with `ON DELETE CASCADE`, and conversation deletion also removes its rows explicitly.

One row holds one routing decision:

- `id`: the row id.
- `conversation_id`: the team conversation id.
- `post_id`: the team post message id.
- `context`: the `TeamRouteInput` sent to the routers as JSON: the clipped post, the leader id, each member's id, name, and clipped SOUL scope, the named members, the quoted author's bot id, and the clipped recent thread lines, plus the optional `routing` field holding active rules and recent corrections that teach (spec [0102](0102-team-routing-corrections.md)) when either list is nonempty.
- `attempts`: the backends tried in order. Each attempt has `backend` (`jev`, `leader`, or `rules`), `model` (such as `typesafe/jev-1.14.0` or `anthropic/claude-sonnet-5-5`; null when unknown), `response` (Jev's raw answers with choices, probabilities, and scores, the leader's raw `team_route` arguments, or the rules fallback's match `{ matched, about, bot }` when a rule or correction picks the answerer; null on failure or when the rules fallback picks the leader), `latencyMs`, `outcome` (`used`, `unsure`, `failed`, or `timed out`), and `at`.
- `backend`: the backend that decided the final roles.
- `roles`: the final roles at decision time.
- `corrections`: the corrections linked to this post, appended in order up to 50. Each has `{ bot, at }` and optional fields: `source` (`handoff`, `reroute`, or `re-mention`), `from` (the answerers just before the correction, at most 8), `post` (the later post for a `re-mention`), and `dropped: true` (the person removed what this correction taught). Older rows and older servers have only `bot` and `at`.
- `created_at` and `updated_at`: decision time and the time of the last correction.

Outcomes:

- `used`: the backend decided the final roles.
- `unsure`: Jev answered below the confidence thresholds, or a router produced a usable reply that did not yield a decision (for example only readers).
- `failed`: the call failed or returned no usable answer (an error, no tool call, unparseable arguments, or an unknown member).
- `timed out`: the Jev 3 s or leader 8 s limit fired.
- `rules` is recorded as an attempt with outcome `used` when both routers fail.

When no TypeSafe key is set, Jev is not tried and has no attempt. When the leader has no usable model chain, the leader is not tried and has no attempt.

## Logging only

The decision path is unchanged. Logging runs after a backend produces its result, and `recordTeamRouteLog` and `recordTeamRouteCorrection` catch their own errors and return, so a missing table, a failed insert, or a failed update never fails a post or a correction. A `team.reroute` or `team.handoff` correction updates the row only when the post has one; an older post without a row still reroutes. The re-mention check runs after the post is stored and skips a correction when the last entry names the same bot.

## Privacy

Rows stay in the server database like messages. No secret is stored: the TypeSafe key, other API keys, and auth headers are never put in the context, attempts, or error text. Error messages are not stored. Deleting a team deletes its seats, messages, and route-log rows; deleting a bot deletes the rows of any team conversation it removes.

## Export

Method `team.routeLog` takes `{ since?: timestamp }` and returns `{ rows }`, oldest first. `since` filters on `created_at`. Bots may call it.

```text
maru team route-log [--since <date>] [--json|--jsonl]
```

- Default prints one line per row: `createdAt`, post id, conversation id, backend, roles as `bot:role`, and corrections as `corrections=<source>:<bot>`, or `corrections=bot` for an older entry without a source.
- `--json` prints the rows as a pretty JSON array.
- `--jsonl` prints one JSON row per line.
- `--since` accepts `YYYY-MM-DD` (the start of that day in local time) or an ISO 8601 date and time.
- `--json` and `--jsonl` cannot be combined.

## Test plan

- A Jev-decided post records context (post, leader, members and scopes, named, quoted author, recent thread), one `used` Jev attempt with its raw response and model, latency, final roles, and timestamps; the TypeSafe key appears in no stored row.
- A Jev-unsure post records the Jev `unsure` attempt and the leader `used` attempt with its raw tool arguments and model, and the leader's final roles.
- A rules fallback records failed Jev and leader attempts and the `used` rules attempt.
- A reroute or handoff appends its correction to the same row with its source and earlier answerers and updates `updated_at`; a re-mention appends its correction to the earlier post, once for the same bot; deleting the team deletes the rows.
- A failing trigger on the route-log insert leaves the post routed with the same roles, and a failing update leaves reroutes, handoffs, and re-mentions working.
- `team.routeLog` filters by `since`, a bot can call it, and the CLI prints text, JSON, JSONL, and `--since` output.

## Out of scope

- Tuning thresholds from logged corrections.
- Storing routing rules or their file: they live in team memory (spec [0102](0102-team-routing-corrections.md)), not in the route log. The log's `context` keeps only the optional `routing` input sent to the routers.
- Storing plan command posts that make no routing decision.
- Exporting the full post text: the row keeps the clipped context sent to the router and references the post id.
