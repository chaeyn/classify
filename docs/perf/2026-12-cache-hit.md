# Prompt cache hit of a bot turn, December 2026

Issue #1498, spec [0064](../specs/0064-prompt-cache-hit.md). The goal: from the second model request of a conversation on, 99% of the input tokens of a bot turn are read from the provider's prompt cache. This report gives the hit before and after three changes, on 3 wires and 7 scenarios. Where a scenario cannot reach 99%, it names the new tokens that no cache can hold.

## Method

The bench and the machine are those of the [token use report](2026-12-tokens.md#method). The measurement half of this work (spec 0064, "Measuring") changed the method in five ways:

- **Hit from the 2nd request on.** Cache reads / input, summed over every request after the first of the conversation.
- **Ceiling.** For each request, the tokens that the request before already began with, divided by its input, summed the same way. No design reads more than the ceiling from the cache, because the rest of the request was never sent before.
- **Three more scenarios.** `chat-24` (24 short turns), `tools-24` (24 turns, 8 with tool calls, two reactions), and `memory-20` (20 short turns with recall notes).
- **The Claude subscription wire.** The daemon runs the real Claude Code adapter (`@agentclientprotocol/claude-agent-acp` 0.108.1) against the fake model.
- **Provider-reported counts.** The fake model fills each wire's usage fields from its own cache model. The bench reads the stored `turn_usage` rows back and checks that they equal its own count.

This half adds one check. After each scenario, the bench looks for Claude Code session files in its temporary home folder. It counts the files that the scenario kept in an account's `engines/claude-sdk-home/<account>/projects/`, and it fails the run when a file is anywhere else.

Run it with:

```sh
npm run build -w @chaeyn/classify-server
npm run bench:tokens -- --runs 3 --json after.json --compare before.json --dump <folder>
```

Before is the branch `feat/cache-hit-measure`. After is the branch `feat/cache-hit-fixes`. Each cell is the median of 3 runs. The 3 runs of a cell have equal counts, because they differ only in generated ids. Billed input counts a cache write as 1.25 and a cache read as 0.1 of an input token.

## Changes

1. **A shorter commands text.** `MARU_COMMANDS_TEXT` goes from 1,994 to 1,576 tokens. The rules that the bot follows without being asked stay whole. The rare details of the other commands are read from `skill:maru`.
2. **One Claude Agent SDK session per conversation.** A turn on an Anthropic API key account resumes its conversation's SDK session and sends only the new messages. Before, every turn sent the whole history as one text block inside the first user message. That block changed on every turn, and the engine's cache mark comes after it, so the cache held only the part before the history.
3. **No prompt suggestion request.** A live Claude session asked the model after each turn for a guess of the person's next message, which Maru never shows. The session now opens with `promptSuggestions: false`.

A fourth change was built, measured, and left out: earlier tool results that stay whole while the cache is warm. The section on tool results of earlier turns gives the numbers.

## Before and after

Median of 3 runs. Ceiling is from the 2nd request on, after the changes.

| Wire | Scenario | Hit from the 2nd request | Ceiling | Billed input, all requests |
| --- | --- | ---: | ---: | ---: |
| Claude Agent SDK | chat | 95.3% → 99.6% | 99.6% | 15,206 → 12,082 (-20.5%) |
| Claude Agent SDK | tools | 62.2% → 90.4% | 90.4% | 82,896 → 66,229 (-20.1%) |
| Claude Agent SDK | long | 68.8% → 98.0% | 98.0% | 129,374 → 38,679 (-70.1%) |
| Claude Agent SDK | memory | 94.8% → 99.4% | 99.4% | 16,690 → 14,283 (-14.4%) |
| Claude Agent SDK | chat-24 | 92.7% → 99.6% | 99.6% | 36,846 → 22,802 (-38.1%) |
| Claude Agent SDK | tools-24 | 64.0% → 95.8% | 95.8% | 225,376 → 125,821 (-44.2%) |
| Claude Agent SDK | memory-20 | 87.5% → 99.1% | 99.1% | 55,909 → 30,359 (-45.7%) |
| chat completions | chat | 99.7% → 99.6% | 99.6% | 10,843 → 10,134 (-6.5%) |
| chat completions | tools | 76.4% → 75.7% | 75.7% | 49,103 → 48,269 (-1.7%) |
| chat completions | long | 98.0% → 97.9% | 97.9% | 36,616 → 34,990 (-4.4%) |
| chat completions | memory | 99.4% → 99.4% | 99.4% | 12,219 → 11,790 (-3.5%) |
| chat completions | chat-24 | 99.6% → 99.6% | 99.6% | 21,765 → 20,389 (-6.3%) |
| chat completions | tools-24 | 89.6% → 89.3% | 89.3% | 86,484 → 84,690 (-2.1%) |
| chat completions | memory-20 | 99.1% → 99.0% | 99.0% | 28,032 → 27,144 (-3.2%) |
| Claude subscription | chat | 99.7% → 99.7% | 99.7% | 14,563 → 13,744 (-5.6%) |
| Claude subscription | tools | 90.8% → 90.7% | 90.7% | 69,089 → 68,144 (-1.4%) |
| Claude subscription | long | 98.2% → 98.2% | 98.2% | 43,958 → 42,215 (-4.0%) |
| Claude subscription | memory | 99.5% → 99.5% | 99.5% | 16,199 → 15,689 (-3.1%) |
| Claude subscription | chat-24 | 99.7% → 99.7% | 99.7% | 27,314 → 25,827 (-5.4%) |
| Claude subscription | tools-24 | 96.0% → 95.9% | 95.9% | 131,609 → 129,698 (-1.5%) |
| Claude subscription | memory-20 | 99.2% → 99.1% | 99.1% | 34,014 → 33,039 (-2.9%) |

- **The hit equals the ceiling in all 21 cells.** The ceiling of a request is the part that the request before it already began with.
- **On the Claude Agent SDK and subscription wires, no request rewrites a block that the request before it sent.** Everything under the ceiling there is new to the conversation.
- **On the chat completions wire, a conversation with tools sends short results again.** A tool result is whole in its turn and short after, so the request after a turn with tools shares less with the request before it. This lowers the ceiling itself: `tools` is at 75.7% and `tools-24` at 89.3%, against about 90.3% and 95.7% if only new tokens counted. The rule stays because it costs less. The section on tool results of earlier turns gives the numbers.
- **Billed input falls in all 21 cells**, by 1.4% to 70.1%.
- **A smaller request makes the hit a little lower** on the chat completions and subscription wires: `tools` on the subscription wire goes from 90.8% to 90.7%. The commands text is 418 tokens shorter, so the same new tokens are a larger share of each request. The ceiling falls with it, and billed input falls.
- **The provider-reported counts equal the bench's count** in every turn of all 21 cells and all 3 runs.
- **The Claude Agent SDK wire kept 1 session file per scenario**, in `engines/claude-sdk-home/bench-agent/projects/`. No session file was anywhere else on any wire.

## Where the ceiling is under 99%

9 cells have a ceiling under 99%: `tools`, `long`, and `tools-24` on every wire. The bench's `--dump` files show what the new tokens are. The table is from a run with the earlier results kept whole and a commands text 29 tokens shorter, so the input column differs a little from the table above. The new tokens are the same in the final run on the two Claude wires and in `long`. On the chat completions wire, `tools` and `tools-24` also send short results again, which the next section counts.

| Wire | Scenario | Input from the 2nd request | New tokens | Tool results of the running turn | Bot replies | Person's messages | Tool calls |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Claude Agent SDK | tools | 277,859 | 26,795 (9.64%) | 26,578 | 67 | 71 | 79 |
| chat completions | tools | 273,159 | 26,493 (9.70%) | 26,290 | 67 | 71 | 65 |
| Claude subscription | tools | 286,369 | 26,795 (9.36%) | 26,578 | 67 | 71 | 79 |
| Claude Agent SDK | long | 251,424 | 5,093 (2.03%) | 0 | 4,685 | 408 | 0 |
| chat completions | long | 244,754 | 5,093 (2.08%) | 0 | 4,685 | 408 | 0 |
| Claude subscription | long | 276,132 | 5,093 (1.84%) | 0 | 4,685 | 408 | 0 |
| Claude Agent SDK | tools-24 | 793,887 | 33,689 (4.24%) | 32,945 | 277 | 314 | 153 |
| chat completions | tools-24 | 779,167 | 33,278 (4.27%) | 32,565 | 277 | 314 | 122 |
| Claude subscription | tools-24 | 822,003 | 33,689 (4.10%) | 32,945 | 277 | 314 | 153 |

- **`tools` and `tools-24`: tool results.** A turn reads a 600-line report and searches it. The result comes back in the turn that asked for it and is new to every cache. No design can read it from the cache in that turn. The two Claude wires count a few hundred more tokens of results (288 in `tools`, 380 in `tools-24`), because Claude Code wraps a result in a JSON content list.
- **`long`: paragraph replies.** Each of the 30 replies is a paragraph of about 160 tokens. The next request sends it for the first time, together with the person's next message.

## Tool results of earlier turns

Under spec 0063, a result over 4,000 characters takes its short form when its turn ends. On the HTTP wires, which send the whole history from the database on every request, the change of form misses the cache for everything after the result. In the baseline the short results that are sent again are 5,865 tokens in `tools` and 9,782 in `tools-24`.

A rule that removes the miss was built and measured on the chat completions wire: a result keeps its whole form until a cold start, a turn that begins more than 5 minutes after the message before it. Both rows of a scenario use the old commands text.

| Scenario | Rule | Input, all requests | Hit from the 2nd request | Billed input |
| --- | --- | ---: | ---: | ---: |
| `tools` | Short when the turn ends (spec 0063, kept) | 143,424 | 76.4% | 49,103 |
| `tools` | Short after a cold start (rejected) | 283,894 | 90.5% | 57,872 (+17.9%) |
| `tools-24` | Short when the turn ends (spec 0063, kept) | 420,964 | 89.6% | 86,484 |
| `tools-24` | Short after a cold start (rejected) | 800,177 | 95.8% | 115,601 (+33.7%) |

The rule nearly doubles the input, because the earlier results stay whole. The cache serves them at one tenth of the price, but the extra reads cost more than the misses that the rule removes. chaeyn decided on 2026-12-06 that cost comes before the hit, so the rule is not in the code and spec 0063 stands.

A resumed SDK session and a live Claude session hold whole results in any case, because the engine ran the tools itself. They start again from the short forms after 5 idle minutes.

## Commands text

`MARU_COMMANDS_TEXT` is 418 tokens shorter, 1,994 → 1,576. The rules that the bot follows without being asked are unchanged: the opening progress note, `maru send` with `--progress` and `--quiet`, `maru ask --option`, the SOUL and facts upkeep, and the approval rule. The text now says that `skill:maru` has the full syntax of every command. These details left the text. Each of them is in `skills/maru/SKILL.md`:

- The contents of a self-contained `.html` file, and the folder with `index.html` that can be sent the same way.
- The paragraph on `window.classify.sendPrompt(text)`.
- The targets of `maru ask --secret`, the `--check` kinds, the web search key targets, and the "Saved or Cancelled" reply.
- `--cwd` and `--timeout` of `maru device exec`, its examples (`gh secret set`, `wrangler login`), and the 3-minute wait.
- "such as a mail attachment a connector saved" for `maru doc text`.
- The limit of 5 messages in one bot exchange.
- How the server shows the progress, failure, and stale state of a Worker on an ssh device.
- `maru later ls`, `maru later rm`, and the limits of `maru later`.

Two facts that were missing from `skill:maru` moved there: the web search key targets, and `maru worker dismiss`. A test in `apps/server/src/loop/context.test.ts` lists every command family. It fails when the commands text stops naming a family, or when `skill:maru` stops describing one. `QUICK_COMMANDS_TEXT` is unchanged.

## Prompt suggestions

Before, a live Claude session sent 109 prompt suggestion requests over the 7 scenarios, beside the turns: 1,524,578 input tokens, of which 1,481,256 were cache reads. After, it sends none, and the bench's dump folder holds no request that starts a suggestion. The adapter documents `promptSuggestions: false` in the session options as the client's switch.

## Engine compaction

The Claude Agent SDK compacts a session on its own when only its reserve at the end of the model's context window is left. This is on by default, and this work leaves it on. Maru's own compaction folds the history at 85% of the model's context size (`WINDOW_FRACTION` in `apps/server/src/loop/compact.ts`), so Maru folds first when both read the same window. After a fold, the history no longer extends what the session was sent, and the next turn starts a new session. A probe with a fake model did not make the engine compact an 18,800-token session, even with `CLAUDE_CODE_AUTO_COMPACT_WINDOW=12000`, so the bench cannot show an engine compaction. When the engine does compact, it sends a `compact_boundary` message. `streamSdk` then drops the session, and the next turn starts a new session from Maru's stored history. A unit test in `apps/server/src/providers/agent/sdk-session.test.ts` covers this.

## What is left

1. **Tool results of the running turn** keep `tools` near 90% and `tools-24` near 96% on every wire. They are new to every cache.
2. **Short results that are sent again on the chat completions wire** keep `tools` at 75.7% and `tools-24` at 89.3%. Removing them costs more than it saves.
3. **Engine compaction on a 1M-token model.** The SDK's types name a compaction window of 200,000 tokens on such models. If that holds, the engine compacts before Maru does once a conversation passes 200,000 tokens. Each such turn drops its session, and the next turn starts a new one that reads little more than its system prompt from the cache. Every turn did that before this work, so nothing gets worse, but the gain stops there.
4. **Thinking blocks.** A resumed session sends the thinking blocks of earlier turns again. The fake model writes none.
