# 0065. Workers on the main device get a persisted read-only token

- Status: accepted
- Date: 2026-12-23
- Issue: #2429
- Related: spec [0027](../specs/0027-classify-server.md) §2.2, [ADR 0059](0059-engine-session-turn-token.md)

## Context

A bot turn runs `classify web search`, `classify history`, `classify connector search`, and `classify connector call` from its shell because the server puts a turn token in `MARU_TURN_TOKEN`. A Worker runs the same engine in its own process and had no token, so those commands failed inside a Worker. A Worker outlives a single turn and may survive a server restart, so its token cannot depend only on live turn state in memory.

## Decision

1. **A worker token row.** `worker_tokens` stores one row per Worker with the SHA-256 hash of a `maru_wrk_` prefixed random token, its bot and conversation, its creation time, and a revocation time. Launching a local Worker on the main device issues a token for it, replacing any previous one. The raw token is never stored.
2. **Revocation on end.** A Worker's token is revoked when its status becomes `done`, `failed`, or `cancelled` and when the Worker is dismissed. Deleting a Worker deletes its row. A `stale` or `needs-input` Worker keeps its token.
3. **The token reaches the process as `MARU_TURN_TOKEN`.** Claude Code CLI Workers get it in the tmux run environment, Claude Agent SDK Workers in the SDK process environment, and ACP Workers in the agent process environment. Only launches on the main device issue and inject it. Joined and SSH Workers never receive it.
4. **The prompt names the search commands.** A main-device Worker's engine prompt includes a short note that `classify` can run the four read-only search commands. The stored `workers.prompt` stays unchanged.
5. **The gate limits a Worker token.** `callerFromToken` resolves a live worker token to a bot caller marked with its worker id. `gateBot` allows that caller only `web.search`, `history.search`, `connector.search`, and `connector.call`, and refuses every other method. Turn tokens and other bot callers keep their existing behavior.
6. **The CLI error stays the same.** A shell with no token still tells the model to use the maru MCP shell tool.

## Alternatives

- **Keep the token in memory only.** A server restart would lose the token of a still-running Worker, and the Worker would fail search calls until rerun.
- **Store the raw token.** Simpler lookup, but a database copy would carry usable bearer tokens. Hashing follows `mcp_tokens`.
- **Reuse the bot's turn token.** A Worker has no live turn, and a turn token would grant posting and other bot actions.
- **Issue tokens for joined and SSH Workers too.** Those devices have no local Classify CLI socket yet, and the token would have to cross the device boundary.

## Consequences

- Main-device Workers can search the web, history, connectors, and read-only connector tools from their shell.
- A Worker token fails after the Worker ends or is dismissed, and cannot post messages, change bots, or start Workers.
- A reread of the Worker's environment exposes only a read-only search token while the Worker is live.
- Joined and SSH Workers do not get the search commands.
