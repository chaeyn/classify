# Agent-CLI proof (spec 0027 plan, task 0.7)

This proof checks that a vendor's agent CLI, signed in by the user, can serve
as a model for Maru's loop over the Agent Client Protocol (ACP). It covers
Claude Code and Codex through their ACP adapters. The results and the fallback
for each CLI are recorded in spec 0027 §2.2, and the vendors' pages in §8.
Task 1.9b builds the real `agent` wire in `src/providers/agent/` for Claude Code
and may reuse this code. Codex failed this proof, so a ChatGPT subscription
uses OpenAI's token sharing instead (spec 0027 §8 Q1b).

| File | What it holds |
| --- | --- |
| `jsonrpc.ts` | Newline-delimited JSON-RPC 2.0, the framing of ACP and MCP over stdio |
| `acp.ts` | A minimal ACP client: sessions, prompts, `session/update`, permission answers, `session/cancel` |
| `engines.ts` | One entry per CLI: the pinned adapter, how its own tools are turned off, how sign-in is read, and the fallback |
| `mcp-stub.ts` | A stdio MCP server that stands in for Maru's tools and logs every call |
| `proof.ts` | The checks, shared by every engine |
| `run.ts` | The opt-in script against the CLIs signed in on this machine |
| `fake-agent.ts` | A fake ACP agent for the tests, with the shapes of either adapter and switchable faults |

## The checks

Every check opens a fresh ACP session, as Maru's loop will for each turn.

| Check | Passes when |
| --- | --- |
| `adapter` | `initialize` answers with ACP protocol 1 and the pinned adapter name and version |
| `sign-in` | The adapter's sign-in request reports a signed-in CLI. Only the kind of sign-in is printed, never an account |
| `models` | `session/new` lists at least one model, and the proof names where the list came from |
| `tools-off` | Asked to list files, the agent calls no tool outside Maru's stub server and does not name the file in the folder |
| `maru-tools` | The stub server logs a `lookup` call and the reply carries the value only the stub knows |
| `replay` | A fresh session, given an earlier exchange as context, answers from that context |
| `cancel` | During a call to the stub's `wait` tool, `session/cancel` ends the prompt with `stopReason: "cancelled"` |
| `turn-cost` | The replay turn reports usage. It prints the time, the bytes Maru sent, and the input tokens the CLI sent to the model |

## Run against the signed-in CLIs

The script does nothing unless `CLASSIFY_AGENT_PROOF=1` is set. Each adapter runs
through `npx` at its pinned version, in a temporary folder. The CLI's sign-in
and settings files are read, never written by the proof.

```sh
CLASSIFY_AGENT_PROOF=1 node apps/server/proofs/agent/run.ts
CLASSIFY_AGENT_PROOF=1 CLASSIFY_AGENT_PROOF_ENGINES=claude-code node apps/server/proofs/agent/run.ts
```

It prints `pass`, `fail`, or `skip` per check per CLI, and the fallback for a
CLI with a failed check. It exits with 1 when any check fails.

## Tests

`proof.test.ts` runs the same checks against `fake-agent.ts` in both adapter
shapes. A well-behaved fake passes every check, and each fault fails exactly
its own check: `keeps-tools` fails `tools-off`, `ignores-cancel` fails
`cancel`, `forgets-context` fails `replay`, and `signed-out` fails `sign-in`
and the turns.
