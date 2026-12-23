# 0067. Antigravity step-limit continuation and fallback

- Status: accepted
- Issue: #1523
- Related: specs [0027](0027-classify-server.md) (§2.2 step limit and fallback chain), [0029](0029-subscription-engines.md) (Antigravity over ACP), [0065](0065-antigravity-takeover.md) (Antigravity takeover)

## Goal

When an Antigravity (`agy acp`) chat turn stops for a step limit mid-turn, Maru continues the turn in a new `session/prompt` call on the same live session instead of dropping the turn's work. If the turn still stops for the step limit after the allowed continuations, Maru reports a plain-English error ("Antigravity stopped after too many steps in one turn") and tries the next entry in the bot's fallback chain.

## What was wrong

1. **No continuation on step-limit stops.** When `agy acp` stopped mid-turn with an ACP step-limit stop reason (`max_turn_requests`) or a step-limit RPC error, Maru either silently treated `max_turn_requests` as `end_turn` or failed the turn and closed the live session, losing the session context and work done so far.
2. **Maru's agent-wire step-limit cutoff also ended Antigravity turns without recovery.** When an Antigravity turn hit Maru's own 50-tool-call cap (`STEP_LIMIT`) and still issued more than two tool calls (for example in a parallel tool batch), Maru cancelled the session and failed with `invalid request: the step limit was reached`.
3. **No fallback and raw error text.** `classifyAgent` classified `invalid request: the step limit was reached` (and `-32602`/`-32600` step-limit RPC errors) as `invalid_request` with `action: "stop"`, so the turn never moved on to the bot's fallback chain and showed the raw `invalid request:` message.

## Design

### Engine capability

`AcpEngineConfig` gains `continueOnStepLimit?: boolean`, set to `true` on `ACP_ENGINES.antigravity` and surfaced on `ChatEngine` in `providers/agent/engines.ts`. Claude and Grok keep their existing behavior.

### Continuing on the same session

In `providers/agent/pool.ts`, `runTurn` loops over `session/prompt` calls on the same `current.sessionId` while the child process and live session are alive and the turn has not been aborted:

1. **Engine step-limit stop (`max_turn_requests` / `max_steps` / `step_limit`, or a step-limit `RpcError` while Maru's own tool cap was not reached).**
   - Do not wait for a trailing `usage_update` (which may not arrive on a step-limit stop), wait for any in-flight MCP tool calls to finish, accumulate usage, reset per-prompt reply flags, emit activity, and send a follow-up `session/prompt` on the same `current.sessionId` with `"Continue where you left off and finish your reply."`.
   - Allow up to `STEP_LIMIT_CONTINUES = 3` continuations (four `session/prompt` calls in total). Maru's per-turn `STEP_LIMIT` (100 tool calls since 2026-12-17) still bounds the whole turn across continuations.
   - If a continuation finishes normally (`end_turn`, etc.), the session stays open and reusable (`clean = true`), streamed text is preserved, and usage is summed across the calls.
   - If the step limit is still hit after `STEP_LIMIT_CONTINUES` continuations (or the process/session is no longer alive), fail with `AgentError("Antigravity stopped after too many steps in one turn", null, "max_turn_requests", undefined, "antigravity")`.
2. **Maru's tool-call cap (`live.limited`) on a `continueOnStepLimit` engine.**
   - If `session/prompt` returns `cancelled` after Maru sent `session/cancel` for calls past `STEP_LIMIT`, and the session is still alive before the kill timer fires, cancel the kill timers and give the session one follow-up `session/prompt` with `STEP_LIMIT_NOTE` (with `live.limited` still `true`, so no more tools can run) so the model can summarize its work instead of losing it.
   - If it still cancels or errors at the limit, fail with `AgentError("Antigravity stopped after too many steps in one turn", null, "max_turn_requests", undefined, "antigravity")`.

### Classification and fallback

In `providers/agent/classify.ts`:

- An `AgentError` with `stopReason === "max_turn_requests"` (or an `antigravity` `AgentError` matching the step-limit text pattern) classifies as:
  - `failure: "invalid_request"`
  - `action: "skip"`
  - `skip: "none"`
  - `retryAfterSeconds: null`
  - `message: "Antigravity stopped after too many steps in one turn"` (using the engine's label)
- Because `action` is `"skip"` and `skip` is `"none"`, `walkChain` records the readable failure on the attempt and tries the next model in the bot's fallback chain without disabling the Antigravity account for later turns.
- Existing Claude step-limit classification (`invalid request: the step limit was reached` -> `action: "stop"`) is unchanged.

## Scope

| In | Out |
| --- | --- |
| Continuing Antigravity chat turns on the same ACP session after step-limit stops | Changing `STEP_LIMIT` (50 tool calls) or Claude's step-limit stop behavior |
| Plain-English error and fallback walk after repeated step-limit stops | Continuing ACP Workers (`engines/acp.ts`) on step limits |
| Preserving accumulated usage and session reuse after a continued turn | Adding a UI setting for the continuation count |

## Test plan

- `providers/agent/classify.test.ts`: Antigravity step-limit error classifies as `action: "skip"`, `skip: "none"`, with `"Antigravity stopped after too many steps in one turn"`, while Claude's `STEP_LIMIT_FAILURE` still stops.
- `providers/agent/engines.test.ts`: fake `agy` returning `stopReason: "max_turn_requests"` or a step-limit `RpcError` continues on the same session (`session/new` called once) and answers; usage is summed and the next turn reuses the session; repeated step-limit stops fail after `STEP_LIMIT_CONTINUES` continuations with `"Antigravity stopped after too many steps in one turn"`.
- `loop/fallback.test.ts`: end-to-end turn with fake `agy` on Antigravity followed by a fallback model — single step-limit stop answers on Antigravity without falling back; repeated step-limit stops fail with `"Antigravity stopped after too many steps in one turn"` and fall back to the next model in the chain without marking the Antigravity account skipped.

## Open questions

- `STEP_LIMIT_CONTINUES` is fixed at 3 (4 prompts max per turn). If real `agy` turns regularly need more small continuations, this constant can be raised without changing the protocol or schema.
- The original incident showed `invalid request: the step limit was reached` (Maru's own `STEP_LIMIT_FAILURE` text), which can come from hitting Maru's 50-tool cap when the model keeps calling tools past `STEP_LIMIT_NOTE`, while `agy` can also hit its own ACP step limit (`max_turn_requests` or an RPC error). Both paths are handled here.
