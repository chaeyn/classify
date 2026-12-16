# 0098. Handoff history starts at a whole user message

- Status: accepted
- Issue: #2088
- Related: spec [0064](0064-prompt-cache-hit.md) (history budget and fold), spec [0065](0065-antigravity-takeover.md) (Antigravity takeover)

## Goal

When a bot starts a new model session, through a model or engine switch or after a process restart, the history sent to the model starts at a whole user message, contains no orphan tool results, and summarizes anything it leaves out. The newest user message is marked as the request.

## What was wrong

A fold can save a history that starts in the middle of a turn. Routine turns store their tool steps without a stored user prompt, and a near-window fold during a routine turn keeps the running turn's steps after the summary. A later user turn then sends a history whose first entries are an assistant tool call and its tool results, with no request before them. On the HTTP wires and in the agent prompt that is a transcript cut mid-turn, and a fresh session for an Antigravity or Claude engine receives it as the whole history. Antigravity answered the first message after such a switch by asking what work was wanted because the history looked cut.

The agent prompt also flattens roles into text blocks, so the newest user message had no boundary before it.

## Design

`cleanHandoff` in `providers/handoff.ts` takes the model contents of a request:

- The current turn starts at the marked turn-start user message. When no message carries the marker, the fallback in `newTurnFrom` finds it, including a history that starts with tool steps and has no plain assistant reply, or a plain reply followed by tool-only turns.
- Before the first user message in history, assistant tool calls and tool results are dropped as whole messages; whole assistant replies stay. A tool result later in the kept history is dropped when no earlier assistant tool call in the kept history names its call id.
- When anything is dropped, one short user note at the start states how many messages were dropped and which tools they called, so the gap is clear on purpose.
- A clean history is returned unchanged.

`contextFor` calls `cleanHandoff` on every request, so the `messages`, `responses`, and `chat-completions` wires all get the clean history. It also marks the current turn's user message with `turnStart` even when `input_message_id` is absent, and the prompt appended by a wake, connect, worker, bot, or resume turn carries the marker too.

`promptBlocks` cleans only a fresh session (`from === 0`) and inserts the text block `New message from the user:` before the current turn when there is history before it. Resumed sessions still send only the new messages.

## Scope

| In | Out |
| --- | --- |
| Trimming leading partial turns on any wire and noting what was dropped | Storing routine prompts as message rows |
| Marking the newest user message on fresh agent prompts | Labelling every history message with a role |
| Keeping existing `toContents` output for summaries and tools | Changing how a fold chooses rows |

## Test plan

- `providers/agent/agent.test.ts`: a conversation with a fold summary and a quiet routine's steps switched from Claude to Antigravity and back to Claude receives no routine tool text, a dropped-history note, the request marker, and the newest user message last.
- `providers/agent/agent.test.ts`: the same conversation switched from Claude to a Codex model on the `responses` wire and back to Claude receives the same clean history and request marker.
- `loop/engine.test.ts`: the `responses` wire request starts with the dropped-history note, omits the dropped tool text, and ends with the newest user request.
- `providers/handoff.test.ts`: `cleanHandoff` drops leading tool turns and orphan tool results, keeps clean history unchanged, and notes what was dropped.
- `npm run eval:bot-turn` keeps its score.
