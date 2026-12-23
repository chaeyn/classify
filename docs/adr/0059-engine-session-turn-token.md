# 0059. Engine session tokens bind to the live turn

- Status: proposed
- Date: 2026-12-17
- Issue: #2174
- Related: spec [0027](../specs/0027-classify-server.md) §2.2 and §4

## Context

A bot's `maru` command authenticates with `MARU_TURN_TOKEN`, which Maru's own shell tool adds to the command's environment. A bot on an agent engine runs its own shell tool too: Antigravity and Grok can run commands outside Maru's `shell` tool. Their process environment had no token, so `maru send` and `maru connector call` failed with "runs inside a bot turn".

An engine process stays alive across turns to keep its session and prompt cache. Its environment is fixed when it starts, so a token in that environment cannot be replaced with each turn's token. The SDK route also parks a warm process between turns.

## Decision

Each persistent engine process whose engine has a shell tool of its own gets a random session token in `MARU_TURN_TOKEN` when it starts. The server accepts that token as a turn token only while the token is bound to a live turn. The agent provider binds it to the turn's bot and conversation when a turn runs on that process and removes the binding when the turn ends or the process stops. A token with no live binding is refused, as a token from an ended turn always was.

Such a process runs one agent request at a time, so one session token maps to one live turn. Antigravity and Grok start one engine process per conversation, and one for turns with no conversation, each with its own session token (#2252): with one shared process, one long turn held every other bot on the account until their turns failed with `no event for 120 seconds`. Claude Code runs through its adapter with the built-in tools off (`--tools=`), so it has no shell of its own. Its adapter process serves every conversation of a Claude account, gets no session token, and is not limited to one request at a time (#2192): with the limit, one long turn held every other bot on the account until their turns failed with `no event for 120 seconds`. A fresh Claude Agent SDK query gets a new token; a parked SDK process keeps one session token and binds it when a turn claims the process. The token is kept out of argv, files, logs, transcripts, and settings. A `maru` command with no token tells the model to run in the maru MCP shell tool instead.

## Alternatives

- **Restart the engine process or pass a new environment for each turn.** It would give each turn a new token, but it loses the warm session and prompt cache on every turn and adds process startup time.
- **Pass a token in each prompt or ACP request.** ACP has no standard field for per-turn environment, and the engine's own shell reads the engine process environment, not the prompt.
- **Route native shell calls through Maru's shell tool.** Antigravity and Grok execute their own shell tools; Maru can allow or refuse them but cannot replace the command they run.
- **Leave the token unbound for the life of the process.** A leaked token would work after its turn, which breaks the per-turn rule.

## Consequences

- The engine's own shell can run `maru` commands during a live turn on every engine family that has one.
- Turns of one Antigravity or Grok conversation, and turns without a conversation, run one at a time in their process. Turns of different conversations on the same account run at the same time, each with its own session token. Claude Code turns of different conversations also run at the same time.
- A session token is the same value across the turns of one process; it works only while a turn is bound to it, and never when no turn is live.
- The web search, history, connector, send, ask, react, and secret CLI errors name the maru MCP shell tool when no token is present.
