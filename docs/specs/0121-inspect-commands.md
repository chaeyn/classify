# 0121. Built-in read-only inspect commands

- Status: accepted
- Issue: #2546
- Related: spec [0027](0027-classify-server.md) (Classify Server protocol and turns), spec [0094](0094-team-route-log.md) (team route log)

## Goal

Bots stop writing throwaway scripts against the server database and daemon log for the same state reads. A read-only `classify inspect` family answers turns, queues, conversations, threads, Workers, logs, and routing questions over the protocol, with server-side scope checks and compact output.

## Non-goals

- No writes, new tables, or state.
- No desktop or UI screens.
- No cross-team inspection from a bot turn.

## Protocol

Six additive read-only methods return clipped, one-line-ready shapes:

- `inspect.turns { conversation?, bot?, team?, status?, since?, limit? }` returns `{ turns }`, newest first. `status` filters `running`, `queued`, `done`, and `failed`; `failed` matches turns that ended `error`. Each turn carries its state, queued flag, times, age in seconds, and prompt head.
- `inspect.queue { all?, conversation? }` returns `{ conversations }` with active and queued turns per conversation, wait age, position, and optional `wakeLines` for coalesced Worker wake prompts.
- `inspect.conversations { bot?, team?, kind? }` returns `{ conversations }` with kind, owner bot, team, and last activity.
- `inspect.thread { conversation, limit?, since?, kinds? }` returns `{ conversation, messages, more }`, oldest first. `worker` is a Worker start step, `step` is another tool step, and without `kinds` every message row shows.
- `inspect.worker { id }` returns one Worker row: model, account, status, seen, timestamps, folder, transcript, transcript path, and recent turns of its transcript or conversation.
- `inspect.logs { grep?, conversation?, since?, limit? }` returns `{ lines }` from the daemon log tail, filtered, redacted, and clipped.

`classify inspect route-log` aliases `team.routeLog`, so no new method exists for it.

Limits: turns default 20 (at most 200), thread default 20 (at most 200), logs default 50 (at most 500). `--since` accepts `YYYY-MM-DD` or ISO 8601. Prompt and message heads are flattened and clipped; full bodies are never returned.

## Scope

Scope is enforced in the server handler from the caller:

- Local and device callers are unrestricted.
- A bot turn inspects its own conversations, team threads where it is a member, and seats in teams where it is the leader.
- A team leader also inspects team member seats in its team; a regular member cannot inspect another member's seat.
- A Worker token is read-only and inspects only its own conversation and its own Worker row.
- Logs are filtered to lines whose fields name an allowed conversation, team, bot, Worker, or the worker's own conversation and Worker id.
- Quick chat keeps refusing inspect methods under the existing quick rule.
- The turn token's conversation binding check skips inspect methods, since an inspection may name another conversation in scope.

## Privacy

Inspect methods select no token, secret, or credential columns. Log fields with secret-like keys are replaced with `[redacted]`, Worker and MCP token patterns are masked, and each log line is clipped. Turn tokens never appear in output.

## Test plan

- Parser tests for every subcommand and flag, including usage errors and limit clamping.
- Protocol schema and sample tests for all six methods.
- End-to-end daemon tests on a temporary database for turns, queue with coalesced Worker wake lines, conversations, thread kinds, Worker rows, log filters and redaction, and the route-log alias.
- Scope tests for a bot, a team leader, another team, a local caller, a device caller, a Worker token, and the quick refusal.
- Existing CLI and gate tests stay green.
