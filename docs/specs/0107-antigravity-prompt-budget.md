# 0107. Antigravity prompt byte budget

- Status: accepted
- Issue: #2253
- Related: spec [0098](0098-handoff-history-boundary.md) (handoff history boundary), spec [0064](0064-prompt-cache-hit.md) (history budget and fold)

## Goal

A fresh Antigravity session always receives the full latest user turn, even when the conversation history before it is large. Older history is trimmed before it is sent so `agy` never truncates the tail of the prompt.

## What was wrong

`promptBlocks` sends the system prompt, full cleaned history, the request note, and the entire current turn when `from === 0`. Maru's default history budget is 160,000 tokens, which can exceed the per-step input limit of `agy`.

In `agy` 1.5.x, `defaultConversationalCascadeConfig` sets `max_tokens_per_step` to 16,384 and `max_tokens_per_user_input_step` to 64,000. The default `EstimateTokenCounter` uses 3 bytes per token, and `truncateStringToTokenLimit` truncates a user-input step above that limit to `64000 * 3 = 192,000` bytes. When the prompt is over the limit, the tail is replaced with `<truncated N bytes>`, which drops the newest user message at the end of the prompt and makes Antigravity answer an earlier message from the history.

## Design

- `ChatEngine` gains `promptMaxBytes`. Antigravity sets it to 180,000 UTF-8 bytes, leaving headroom below the 192,000-byte `agy` threshold for wrappers and separators. Claude, Grok, and the SDK path leave it unset.
- `promptBlocks` takes an optional `maxBytes` limit and applies it only to a fresh prompt (`from === 0`).
- When the prompt is over the limit, `promptBlocks` trims whole older messages from the front of the history until the total text bytes fit. It keeps:
  - the system prompt, including the fold summary,
  - the `cleanHandoff` earlier-history note,
  - the turn note,
  - the `New message from the user:` marker,
  - every message of the current turn, including its fields, images, and attached files.
- The kept history starts at a user message so the trimmed suffix does not begin with an orphan tool step. A short user note states how many messages were omitted to fit the limit.
- Each emitted text block stays within the same budget because the total does too. Resumed prompts (`from > 0`) carry only new messages and are not trimmed.

## Scope

| In | Out |
| --- | --- |
| Trimming older history for fresh prompts with a byte budget | Changing Maru's history fold or 160,000-token setting |
| Applying the budget to Antigravity chat prompts | Grok, Claude Code, or the Claude Agent SDK prompt path |
| Preserving the latest user turn intact | Truncating a single current-turn message that alone exceeds the budget |

## Test plan

- `providers/handoff.test.ts`: a long history with a `cleanHandoff` note and a latest user message produced through `promptBlocks` with the Antigravity budget stays under the budget, keeps the note, marker, and full latest user message last, keeps the newest history, and drops the oldest.
- `providers/agent/engines.test.ts`: an Antigravity turn with a long history sends a prompt under the budget whose last block is the full latest user message.
