# History budget and stable prompts, December 2026

Issue #1640, spec [0064](../specs/0064-prompt-cache-hit.md#history-budget-the-turn-note-and-turns-the-bot-ends-1640). The goal: a long chat on a model with a 1,000,000-token window sends and writes to the cache only what it needs, on every wire.

## What the home server showed

The `turn_usage` table of a live data folder, read only, gave these counts. A team chat on a Claude Agent SDK account ran 118 turns at about 2,890,000 input tokens and 417,000 cache write tokens per turn. Maru's own estimate of that chat's history was 470,532 tokens, and 1:1 chats held 280,000 to 410,000 tokens. Compaction folds at 85% of the window, which is 850,000 tokens, so it never ran on any of them.

The daemon log named why live Claude sessions restarted: turn failed 629, turn stopped 596, idle 474, system prompt changed 240, history changed 190, account changed 60. A `maru soul set` of the ongoing work changed the system prompt. A turn that ended with `maru send --quiet` or `maru ask` counted as stopped.

## Method

The bench and the machine are those of the [token use report](2026-12-tokens.md#method). Two scenarios are new:

- `chat-long` is a 1:1 chat of 40 turns with long posts and long replies. The history passes 160,000 tokens.
- `team-pattern` is 40 turns in one conversation. Before each turn the bench writes a new ongoing-work section into the SOUL, and every fourth turn the bot ends its turn with `maru ask`.

Run it with:

```sh
npm run build -w @chaeyn/classify-server
npm run bench:tokens -- --runs 3 --scenario chat,tools,chat-long,team-pattern --wire agent,chat,responses,subscription --json after.json
```

Before is `origin/main` at 092d8089 with the new bench file copied in. After is this branch. Each cell is the median of 3 runs. The 3 runs differ by at most 0.15% of input, in `team-pattern` on the agent wires. The fake model reports no cache write on the chat completions and responses wires, so their cache write cells are 0.

## Before and after

| Wire | Scenario | Input / turn | Cache write / turn | Input / request | Cache write / request | Last request input | Hit from 2nd request |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Claude Agent SDK | `chat` | 6,228 → 6,237 (+0%) | 788 → 789 (+0%) | 6,228 → 6,237 (+0%) | 788 → 789 (+0%) | 6,304 → 6,313 | 99.6% → 99.6% |
| Claude Agent SDK | `tools` | 29,858 → 29,874 (+0%) | 3,415 → 3,416 (+0%) | 16,286 → 16,295 (+0%) | 1,863 → 1,863 (+0%) | 20,488 → 20,497 | 91.7% → 91.7% |
| Claude Agent SDK | `chat-long` | 160,330 → 99,104 (-38%) | 7,859 → 11,296 (+44%) | 160,330 → 99,104 (-38%) | 7,859 → 11,296 (+44%) | 314,343 → 136,532 | 95.2% → 88.8% |
| Claude Agent SDK | `team-pattern` | 131,142 → 98,482 (-25%) | 130,044 → 10,096 (-92%) | 131,142 → 98,482 (-25%) | 130,044 → 10,096 (-92%) | 255,800 → 84,825 | 0.8% → 89.9% |
| chat completions | `chat` | 5,991 → 6,000 (+0%) | 0 → 0 | 5,991 → 6,000 (+0%) | 0 → 0 | 6,067 → 6,076 | 99.6% → 99.6% |
| chat completions | `tools` | 29,186 → 29,203 (+0%) | 0 → 0 | 15,920 → 15,929 (+0%) | 0 → 0 | 20,063 → 20,072 | 91.6% → 91.6% |
| chat completions | `chat-long` | 160,092 → 98,865 (-38%) | 0 → 0 | 160,092 → 98,865 (-38%) | 0 → 0 | 314,105 → 136,291 | 95.2% → 88.8% |
| chat completions | `team-pattern` | 130,894 → 97,669 (-25%) | 0 → 0 | 130,894 → 97,669 (-25%) | 0 → 0 | 255,543 → 84,579 | 0.8% → 89.9% |
| responses | `chat` | 5,996 → 6,005 (+0%) | 0 → 0 | 5,996 → 6,005 (+0%) | 0 → 0 | 6,072 → 6,081 | 98.6% → 98.8% |
| responses | `tools` | 29,196 → 29,212 (+0%) | 0 → 0 | 15,925 → 15,934 (+0%) | 0 → 0 | 20,068 → 20,077 | 91.3% → 91.3% |
| responses | `chat-long` | 160,097 → 98,870 (-38%) | 0 → 0 | 160,097 → 98,870 (-38%) | 0 → 0 | 314,110 → 136,296 | 95.2% → 88.7% |
| responses | `team-pattern` | 130,899 → 97,674 (-25%) | 0 → 0 | 130,899 → 97,674 (-25%) | 0 → 0 | 255,548 → 84,584 | 0.8% → 89.8% |
| Claude subscription (live session) | `chat` | 7,079 → 7,088 (+0%) | 894 → 896 (+0%) | 7,079 → 7,088 (+0%) | 894 → 896 (+0%) | 7,155 → 7,164 | 99.7% → 99.7% |
| Claude subscription (live session) | `tools` | 31,420 → 31,436 (+0%) | 3,557 → 3,558 (+0%) | 17,138 → 17,147 (+0%) | 1,940 → 1,941 (+0%) | 21,340 → 21,349 | 92.1% → 92.1% |
| Claude subscription (live session) | `chat-long` | 161,182 → 99,955 (-38%) | 7,880 → 11,439 (+45%) | 161,182 → 99,955 (-38%) | 7,880 → 11,439 (+45%) | 315,195 → 137,381 | 95.2% → 88.7% |
| Claude subscription (live session) | `team-pattern` | 131,984 → 99,314 (-25%) | 130,079 → 10,237 (-92%) | 131,984 → 99,314 (-25%) | 130,079 → 10,237 (-92%) | 256,633 → 85,669 | 1.4% → 89.9% |

Billed input counts a cache write as 1.25 and a cache read as 0.1 of an input token. In `team-pattern` it falls by 85.5% to 86.8% on every wire. In `chat-long` it falls by 8.1% to 13.2%.

## What limits each number

- **`team-pattern`, before.** The system prompt changed on 39 of 40 requests, so no wire could read the history from the cache. The hit was 0.8%.
- **`team-pattern`, after.** The bench counts 1 system prompt change in 40 requests. The 4 folds cause most of the remaining misses, because each one rewrites the summary and the kept history.
- **`chat-long`, after.** Each fold makes the next request write the kept history to the cache again, so cache write per turn rises by 44% and the hit falls to 88.8%. Input per turn falls by 38%, and the last request is 136,532 tokens in place of 314,343.
- **The summary calls.** The 4 folds of a scenario send 13,522 to 13,550 input tokens with no tools. They are counted apart from the turns.
- **A live Claude session.** Its own calls with no tools fall from 5,225,201 to 268,224 input tokens in `team-pattern`. The daemon log of a single run shows no restart for a changed history or a stopped turn after the change, so these calls no longer carry the whole history.

## Open problems

- The bench fails its provider-usage check on the 10 turns of `team-pattern` that end with `maru ask`, before and after. The usage of such a turn arrives after the loop aborted the call, and the loop does not read it. Those turns store no `turn_usage` row.
- A quick chat's recap is still part of its system prompt.
