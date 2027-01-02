# 0120. CLI Worker usage records session cost and the real model

- Status: accepted (with the implementation PR)
- Date: 2026-12-25
- Issue: #2525
- Related: spec [0076](0076-model-call-usage.md), spec [0119](0119-home-screen.md), ADR [0066](../adr/0066-worker-transcript-path.md)

## Goal

A CLI Worker's `model_usage` rows carry its session cost and its real model, so the Home token usage card and Settings > Usage show the real Worker cost and split.

## Scope

| In | Out |
| --- | --- |
| Cost and token attribution from the main transcript `cost-state` row | Price-list costs for transcripts with no cost |
| Per-model rows for each model in `cost-state` | Per-API-call rows counted from assistant messages |
| Settle-time reporting after a server restart | Usage of a remote SSH transcript on the server |
| Ignoring `<synthetic>` assistant messages | Changing the `model_usage` schema |

## Design

### Where CLI Worker usage comes from

`apps/server/src/workers/worker-usage.ts` reads the transcript followed for the Worker, found through `workers.transcript_path` (ADR 0066).

- Codex Workers read the last cumulative `token_count` usage; `input_tokens` already includes `cached_input_tokens`, and `output_tokens` already includes `reasoning_output_tokens`. The model comes from the transcript's last `turn_context` model, then the Worker's model, then `codex`.
- The last `type: "cost-state"` line of the main transcript holds `totalCostUSD` and `modelUsage`, the session totals per model. The keys are `inputTokens`, `outputTokens`, `thinkingTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, and `costUSD`.
- Measured on real transcripts: `inputTokens` is the uncached input, `outputTokens` already counts thinking tokens (so `thinkingTokens` is not added again), and the sum of per-model `costUSD` equals `totalCostUSD`. Subagent usage is already in the session totals, so subagent transcript files are not read separately.
- One `model_usage` row is written per model in `modelUsage`, with `kind = "worker"`, `wire = "agent"`, `input` including cache read and cache write, and `cost_usd` from the model's `costUSD`.
- A model named `<synthetic>` is never recorded.

### Fallback

When the transcript has no `cost-state` with model entries, the tokens come from the assistant messages as before, deduplicated by message id. The model is the last assistant message's model, ignoring `<synthetic>`, then the Worker's model, then `claude`. The row's cost is `totalCostUSD` when a cost-state line reports it and `NULL` otherwise; a `cost-state` with one model and no model `costUSD` uses `totalCostUSD` for that model. Existing transcripts without `cost-state` keep the same row and tokens.

### Repeated reports

`takeDelta` tracks the cumulative tokens and cost per model for each Worker in memory. A later report writes only the increase since the previous report for each model. A model that disappears or decreases is treated as a new session and writes nothing. A report with no token or cost increase writes nothing.

### Calls

`calls` in `usage.tokens` counts `model_usage` rows, so a Worker settle adds one call per model in its transcript instead of one call per model request. Recording one row per API call would need transcript call rows or a new count column; this change keeps the existing schema.

### Restart

The followed transcript path is saved in `workers.transcript_path` when it is found, so settle-time reporting still reads the transcript after a server restart. The in-memory delta map does not survive a restart; a Worker that already reported before the restart reports its session total once more if it settles again.

### Multiple sessions

The report reads the path followed for that Worker and run, not the newest file in the project folder. One worktree with several sessions therefore reports the followed session.

## Security and approvals

Rows store counts, model names, and cost, as before. The transcript path stays in the server database; no message text is added to a usage row. No approval path changes.

## Test plan

- Server: `cost-state` gives cost, real model, and tokens; a trailing synthetic message does not change the model; no `cost-state` falls back to assistant sums with null cost; repeated settles do not double count tokens or cost; a fresh database connection after restart still reports; subagent files and another newer session do not add or replace usage.
- Server: existing Worker usage tests pass unchanged; migration snapshot lists include migration 102.
- Targeted server tests, server typecheck, lint, and repo rules.
