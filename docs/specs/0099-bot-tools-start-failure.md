# 0099. Bot tools start failure

- Status: accepted
- Issue: #2092
- Related: spec [0027](0027-classify-server.md) §2.2, spec [0029](0029-subscription-engines.md)

## Goal

A Claude subscription bot turn either has Maru's tools or ends with a visible error. It never runs without tools, and a reply that carries raw tool-call markup is never posted as a message.

## Problem

Maru Server beta.2 handed the `maru` MCP server to `claude-agent-acp` as an ACP server (`type: "acp"`). The adapter exposes ACP servers to Claude Code through a loopback MCP 2026-07-28 HTTP bridge, which rejects the legacy `initialize` that Claude Code 2.1.326 sent over HTTP (`params._meta must contain io.modelcontextprotocol/protocolVersion as a string`). Claude Code therefore reported `MCP server "maru" failed to start` on every subscription bot turn. Maru ignored the report, so the model ran without tools, wrote its tool calls as plain `<invoke name="shell">` text into the chat, and the turn ended `done`. A local hotfix forced stdio delivery; this spec records the supported behavior.

## Design

- Maru's tools reach Claude Code over stdio again, through `mcp-stdio` launched beside the running server. The ACP MCP capability is ignored even when an adapter advertises it. `mcpStdioServer` and `mcpStdioScriptPath` build the config from the running module's directory, so an update that moves `app/` aside and places the new build at the same path leaves the config pointing at a valid script.
- When the adapter reports an MCP start failure for the `maru` server, from a `notice` update or the transcript `mcpServerStatus` chunk, the pool logs `mcp server failed to start` with the conversation, server, reason, and the adapter stderr tail. It clears pending text and rejects the turn.
- The pool closes that live session and retries the same turn once with a fresh session (a new Claude process). If the second session fails the same way, it throws `McpStartError` with the message `Maru tools could not start: <reason>`. The provider classifies that error as a stop, so the engine discards the partial reply and ends the turn with that message as the visible error, without switching models or posting assistant text.
- After a provider turn completes, if the collected assistant text contains raw tool-call markup (`<invoke name=...>`, `<function_call>`, `<function_calls>`, `<tool_call>`, `<tool_use>`, or their `antml:` forms), the engine does not post it. The turn ends with a visible error and the partial text is discarded.

## Test plan

- `reuse.test.ts`: a fake MCP start failure retries once with a fresh session, logs the stderr tail, and rejects with `Maru tools could not start: ...`; a first-attempt failure that clears on the retry finishes the turn; the adapter's ACP MCP capability still gets a stdio config.
- `agent.test.ts`: a failed MCP start ends the turn `error` with the visible message and no assistant message; raw tool-call markup is never posted.
- `mcp-config.test.ts`: the stdio script path stays valid after an install move; `tool-markup.test.ts`: markup detection and ordinary prose.
- `acp-mcp.test.ts` is removed with the ACP MCP path.
