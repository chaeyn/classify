# 0095. Half the input tokens of a bot turn

- Status: proposed
- Issue: #2043
- Related: spec [0063](0063-token-use.md) (token bench), spec [0064](0064-prompt-cache-hit.md) (cache hit, first-entry tool results), spec [0048](0048-joint-update.md#feature-lists) (feature lists), report [2026-12-tokens](../perf/2026-12-tokens.md)

## Goal

Cut the input tokens and the billed input of a bot turn to at most 50% of today's numbers. The target applies to all four scenarios of `npm run bench:tokens` on both wires (Claude Agent SDK and chat completions). The bot gives the same answers, and the eval sets show it.

This spec measures the baseline again, ranks the causes by measured share, and splits the fixes into phases that can run in parallel. Three scenarios reach 50% without a product choice. `long` does not. The [choice for `long`](#the-choice-for-long) lists the options with numbers.

## Baseline

`origin/main` at `b5387320`. Command, run from the repo root:

```sh
npm run build -w @chaeyn/classify-server
npm run bench:tokens -- --runs 5 --scenario chat,tools,long,memory --wire agent,chat --json base.json --dump dump
```

Machine: AMD Ryzen 9 9900X (12 cores, 24 threads), 58 GiB RAM, Linux 7.0, Node 24.24.0. The numbers are token counts of recorded requests, so they do not depend on the machine.

Each cell is the median of 5 runs. The spread is 0 in every cell: min = median = max. The fake model answers from a fixed plan, and the runs differ only in generated ids of the same length. The bench therefore gives the same count on every run, and one run is enough for a check (see [Phase 7](#phase-7-token-baselines-in-checkperf-and-the-report)).

| Wire | Scenario | Requests | Input, all requests | Billed input, all requests | Input, median request | Cache hit | 50% target, input | 50% target, billed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Claude Agent SDK | `chat` | 8 | 51,227 | 12,574 | 6,404 | 87.4% | 25,613 | 6,287 |
| Claude Agent SDK | `tools` | 11 | 181,083 | 41,872 | 18,901 | 88.6% | 90,541 | 20,936 |
| Claude Agent SDK | `long` | 30 | 265,928 | 39,725 | 8,861 | 95.7% | 132,964 | 19,862 |
| Claude Agent SDK | `memory` | 5 | 44,306 | 14,717 | 8,906 | 79.8% | 22,153 | 7,358 |
| chat completions | `chat` | 8 | 49,395 | 10,565 | 6,175 | 87.3% | 24,697 | 5,282 |
| chat completions | `tools` | 11 | 177,132 | 35,935 | 18,515 | 88.6% | 88,566 | 17,967 |
| chat completions | `long` | 30 | 259,058 | 35,977 | 8,632 | 95.7% | 129,529 | 17,988 |
| chat completions | `memory` | 5 | 43,156 | 12,159 | 8,676 | 79.8% | 21,578 | 6,079 |

The numbers in the issue are older. Since that report, the SDK wire keeps one session per conversation (#1498), so its history is read from the cache. Tool results now keep their first-entry form of up to 16,000 characters (#1518). Billed input fell in every cell (`tools` on the SDK wire: 82,880 to 41,872). Input tokens of `tools` rose (146,368 to 181,083), because earlier results are no longer shortened when their turn ends.

## Where the tokens go

Share of input tokens over all requests of a scenario, from the bench's own part counter (`composition` in `apps/server/bench/tokens.mjs`) on the dumped requests of run 1. SDK wire. The chat completions wire is within 1.5 points in every row.

| Part | Tokens per request | `chat` | `tools` | `long` | `memory` |
| --- | ---: | ---: | ---: | ---: | ---: |
| System: skill list | 2,041 | 31.9% | 12.4% | 23.0% | 23.0% |
| System: maru commands | 1,770 | 27.7% | 10.8% | 20.0% | 20.2% |
| Tool list and descriptions | 1,159 | 18.1% | 7.0% | 13.1% | 13.1% |
| System: memory facts | 538 (2,837 in `memory`) | 8.4% | 3.3% | 6.1% | 32.0% |
| System: routing | 266 | 4.2% | 1.6% | 3.0% | 3.0% |
| Tool results, earlier turns | up to 14,116 | 0 | 50.9% | 0 | 0 |
| Tool results, this turn | up to 5,413 | 0 | 9.9% | 0 | 0 |
| History: bot replies | up to 4,685 | 0.7% | 0.2% | 26.3% | 0.3% |
| Everything else (instructions, SOUL, profile, connectors, engine text, person's messages, recall notes) | | 7.4% | 3.0% | 8.5% | 8.4% |

What this shows:

1. **The fixed system prompt is most of every request.** Skill list, commands, tool list, facts, and routing are 5,774 tokens of the 6,331-token first request. They are the same on every request, so they multiply by the request count: 30 times in `long`.
2. **In `tools`, earlier tool results are half the input.** The 600-line report is read in turn 1 and again in turn 2. `notes/plan.md` is read in turn 1 and again in turn 4. The second read sends the same text again: 3,872 and 1,639 tokens, carried on every later request. On the chat completions wire, each read of the report sends 15,316 characters (145 lines), and each search sends 6,087 characters (50 matches, the `SEARCH_CAP`).
3. **Billed input follows input.** Every byte is written to the cache once (SDK cache writes total 11,419 in `long`, the size of its last request). Most billed tokens are cache reads of the fixed prefix. A token cut from the fixed prefix saves about 4.15 billed tokens over `long` on the SDK wire, and 3.90 on the chat wire.
4. **History of `long` cannot shrink without changing answers.** Bot replies and the person's messages are 76,568 tokens over the 30 requests (29% of input). See [the choice for `long`](#the-choice-for-long).

There is no cache waste left to remove. The cache hit from the 2nd request on equals its ceiling in all 8 cells.

## How the fixes were projected

`apps/server/bench/tokens-project.mjs` (added with this spec) takes the bench's JSON report and request dump, applies a fix to each recorded request, and prices the result with the bench's own cache model (`createCache`). With no fix it gives the baseline exactly in all 8 cells. Rerun any row:

```sh
node apps/server/bench/tokens-project.mjs base.json dump skills,commands,results,facts,tools --cap 5000 --facts 1600
```

A projection only removes or replaces text. It does not add the requests that a model makes when it needs something that is no longer in the prompt, such as a `read skill:maru`. The four scenarios never need moved text, so the bench numbers will match the projection within the length of the real replacement text. The eval in [Phase 1](#phase-1-a-bot-turn-eval) measures the extra reads where a case does need moved text.

## Fixes, ranked

Change of input and billed input, both summed over all requests, for each fix alone. Values are projected, SDK wire / chat completions wire.

| Fix | Phase | `chat` | `tools` | `long` | `memory` |
| --- | --- | --- | --- | --- | --- |
| Skill list: names only | 2 | -29.6 / -30.7% input, -29.4 / -30.5% billed | -11.5 / -11.8%, -10.2 / -10.5% | -21.4 / -21.9%, -19.8 / -20.5% | -21.4 / -22.0%, -21.2 / -21.8% |
| Commands: rules plus an index | 3 | -19.3 / -20.0%, -19.1 / -19.8% | -7.5 / -7.7%, -6.6 / -6.9% | -13.9 / -14.3%, -12.9 / -13.4% | -14.2 / -14.5%, -14.1 / -14.5% |
| Tool results: repeated once, cap 5,000 | 4 | 0 | -32.3 / -32.8%, -35.8 / -35.9% | 0 | 0 |
| Facts in the prompt: 1,600 tokens | 5 | 0 | 0 | 0 | -15.0 / -15.4%, -14.9 / -15.3% |
| Four rare tools behind `maru` | 6 | -9.8 / -10.4%, -9.7 / -10.3% | -3.8 / -4.0%, -3.4 / -3.6% | -7.1 / -7.4%, -6.5 / -7.0% | -7.1 / -7.4%, -7.0 / -7.4% |

All five together (`skills,commands,results,facts,tools --cap 5000 --facts 1600`):

| Wire | Scenario | Input, all requests | Billed input, all requests | Meets 50% |
| --- | --- | ---: | ---: | --- |
| Claude Agent SDK | `chat` | 51,227 → 21,203 (-58.6%) | 12,574 → 5,255 (-58.2%) | yes |
| Claude Agent SDK | `tools` | 181,083 → 81,346 (-55.1%) | 41,872 → 18,458 (-55.9%) | yes |
| Claude Agent SDK | `long` | 265,928 → 153,338 (-42.3%) | 39,725 → 24,150 (-39.2%) | no |
| Claude Agent SDK | `memory` | 44,306 → 18,791 (-57.6%) | 14,717 → 6,297 (-57.2%) | yes |
| chat completions | `chat` | 49,395 → 19,235 (-61.1%) | 10,565 → 4,156 (-60.7%) | yes |
| chat completions | `tools` | 177,132 → 77,648 (-56.2%) | 35,935 → 15,508 (-56.8%) | yes |
| chat completions | `long` | 259,058 → 145,958 (-43.7%) | 35,977 → 21,274 (-40.9%) | no |
| chat completions | `memory` | 43,156 → 17,556 (-59.3%) | 12,159 → 4,991 (-59.0%) | yes |

Every phase is needed for the six cells that pass:

- Without Phase 6, `chat` on the SDK wire stops at -48.8% input and -48.5% billed.
- Without Phase 5, `memory` stops at -42.6% input on the SDK wire.
- Without Phase 4, `tools` stops at -22.8% input on the SDK wire.

## Design

The rule behind Phases 2, 3, 5, and 6: the system prompt holds the rules the bot follows on every turn. Reference text that a bot needs only for some tasks is read on demand. The section titles (`# Maru`, `# Skills`, `# Routing`, `# Facts`) stay, so the bench keeps counting each part.

### Phase 2. The skill list keeps names only

Today `skillsSection` (`apps/server/src/loop/context.ts`) writes one line per skill with up to 240 characters of its description: 2,041 tokens for the 9 shipped skills and the bench's 24 more.

- `# Skills` becomes the sorted names on one line, comma-separated with no spaces, then `Read skill: to list what each one is for.`
- `read` with path `skill:` (no name) returns one line per skill: `` `name`: description ``, with the full description. It reads the same skill folder as the prompt. Change `isSkillPath` in `apps/server/src/tools/run.ts` so it accepts the empty name, and reuse `readSkillTool` for the listing.
- The `read` tool description says `A path skill: lists the skills, and skill:<name> reads one.`
- Remove `SKILL_LINE_CHARS` and `skillLine`. The list no longer cuts descriptions.

Risk: a bot picks a skill less often when it sees only the name. The eval in Phase 1 has skill cases. A skill whose name does not say what it does is the failure. If the eval drops, keep a description of up to 60 characters for each skill. The projection for 60 characters is -18.3% input on `chat`, so Phase 6 then carries more of the margin.

Done when:

- `npm run bench:tokens -- --runs 1 --scenario chat,tools,long,memory --wire agent,chat` gives at most these values, with no other cell higher than the baseline:

  | Wire | `chat` input / billed | `tools` | `long` | `memory` |
  | --- | --- | --- | --- | --- |
  | SDK | 36,790 / 9,060 | 163,450 / 38,370 | 213,260 / 32,500 | 35,530 / 11,830 |
  | chat completions | 34,920 / 7,490 | 159,420 / 32,790 | 206,260 / 29,160 | 34,360 / 9,700 |

  These are the projection plus 2% for the real text, rounded up to 10.
- Tests: `skillsSection` writes names only and the pointer line. `read skill:` lists every skill with its full description, in name order. `read skill:<name>` is unchanged. A test in `context.test.ts` fails if the `# Skills` section is over 20 tokens plus 6 per skill.
- `npm run eval:bot-turn` scores no worse than on `origin/main` (rule in Phase 1).

### Phase 3. The commands section keeps the rules

`MARU_COMMANDS_TEXT` is 1,770 tokens. Most of it is reference for commands that a bot runs in few turns: `device exec`, `connector call`, `doc text`, `bot message`, `worker`, `routine`, `hook`, `settings`, `import`, and the long text of `soul set`.

- Keep the rules that apply to every turn, shortened where the text repeats itself: how `maru` is run, `maru send` with `--file`, `--progress`, and `--quiet`, the opening progress note before a tool, later progress notes, the middle-dot rule, `maru ask --option`, facts in `memory/facts.md`, the approval rule for settings and messages to other people, and how skills are read.
- Add trigger lines, so a bot knows when to read more. Never ask for a key or token in chat, use `maru ask --secret`. When the person must run a command, use `maru ask --run`. When the person corrects how you work or you take on a duty, update your SOUL with `maru soul set`. When you say you will check back, use `maru later`. When you show something clickable, send one `.html` file.
- Add one index line: read `skill:maru` before the first use of any other `maru` command in a turn, and name those commands.
- Move the removed reference text into `skills/maru/SKILL.md`. Its first lines become an index that gives each `##` section's line range, so a bot reads one section with `offset` and `limit`. Today the skill is 22,359 characters (131 lines). A bot must not need to read all of it for one command.
- Shorten `ROUTING_TEXT` to the order of choices (connector, then `web_search`, then the browser) and the rule to report a failing connector with its state. Move the `$file` argument rule into the `connector_call` description, where it is used.
- `VAULT_READ_RULES` stays as it is. The bench bot has no vault.

The projection used the kept lines as they are plus a two-line index: 753 tokens. The budget for the new section is **at most 600 tokens** (`estimateTokens`). At 600, `chat` on the SDK wire reaches about -51.2% input and -50.9% billed with Phases 2 to 5 alone, without Phase 6. This is computed, not projected: 153 fewer tokens on each of 8 requests, with each prefix token billed 1.25 once and 0.1 on each of the 7 later requests.

Risk: a bot that does not read `skill:maru` runs a moved command with the wrong flags. The command fails with a usage error, and the bot reads the skill then. The eval in Phase 1 has a case for each trigger line.

Done when:

- `npm run bench:tokens -- --runs 1 …` gives at most:

  | Wire | `chat` input / billed | `tools` | `long` | `memory` |
  | --- | --- | --- | --- | --- |
  | SDK | 42,200 / 10,380 | 170,880 / 39,880 | 233,520 / 35,310 | 38,800 / 12,900 |
  | chat completions | 40,330 / 8,640 | 166,850 / 34,140 | 226,510 / 31,800 | 37,620 / 10,620 |

  These are the projection (with a 753-token section) plus 2%, rounded up to 10. A 600-token section lands below them.

- Tests: the `# Maru` section is at most 600 tokens. Each trigger line is present. Each command named in the index has a `##` section in `skills/maru/SKILL.md`, and the index's line ranges match the file. `apps/server/src/memory/eval/run.ts` still runs (it reads `MARU_COMMANDS_TEXT.length`).
- `npm run eval:memory` and `npm run eval:bot-turn` score no worse than on `origin/main`.

### Phase 4. A tool result is sent once, and capped at 5,000 characters

`sentResult` (`apps/server/src/loop/sent-result.ts`) decides a result's sent form when the result first enters the prompt, and never changes it (spec 0064). Two changes keep that rule:

1. **A repeated result is sent once.** When a result's redacted text equals the text of an earlier result that is still in the prompt of this conversation, send `[Same text as result:<id of the earlier one>. It has not changed.]` instead. Decide this at first entry, so the prefix never changes. If the earlier result has been compacted away, send the result in full. Count only results of 200 tokens or more. Apply this rule in `context.ts` (`pushSteps`), in the SDK wire's `providers/agent/turn.ts`, and in `compact.ts` (`estimateTokens(sentResult(…))`), so all three count the same text.
2. **`SENT_RESULT_CHARS` goes from 16,000 to 5,000.** The head and tail split and the `result:<id>` guide line stay. Search results over the cap now get the same guide line, so the `SEARCH_CAP` of 50 matches stays.

Pick the cap with the rule of spec 0064, before you measure. Run `npm run bench:tokens -- --runs 1 --scenario tools,middle,tools-24` at caps 4,000, 5,000, and 6,000. A cap passes when `middle` still reaches line 300 in every run on both wires, and `tools` is at most the Done-when values below. Pick the largest passing cap. The projection says 6,000 does not pass (`tools` -26.9% input alone, -46.7% with Phases 2, 3, and 5) and 5,000 does.

Risk: a bot reads a long file in more calls. In spec 0064's sweep, `middle` took 6 requests at 16,000 characters and 13 at 4,000. Report the request count of `middle` at the chosen cap.

Done when:

- `tools` at most 125,090 input / 27,450 billed on the SDK wire, and 121,510 / 23,510 on the chat completions wire (projection plus 2%). Every other scenario is unchanged.
- `middle` reaches line 300 in every run on both wires.
- Tests in `sent-result.test.ts` and `context.test.ts`: a result equal to an earlier one is sent as the pointer. The sent form of a result never changes between two later requests of the same conversation. A result after its twin was compacted is sent in full. The cap applies to search results.

### Phase 5. The prompt holds up to 6,400 characters of facts

`fitBudget` (`apps/server/src/bots/budget.ts`) keeps up to `FACTS_CAP` = 12,000 characters of facts in the prompt. In `memory` that is 2,837 tokens on every request, and recall already brings in the facts that do not fit (spec [0062](0062-long-term-memory.md)).

- Add `PROMPT_FACTS_CHARS = 6_400`. `fitBudget` trims facts to `PROMPT_FACTS_CHARS - RECALL_ROOM` with `selectFacts`, as it already does when the turn is over budget. `FACTS_CAP` stays the cap of `facts.md` itself.
- The facts that are left out are found by recall, as today when the file is over budget.

Risk: recall misses a fact that the prompt used to hold. `npm run eval:memory` measures exactly this (`inContext`, `found`). A recall note grows the person's message by up to `RECALL_CHARS` (600 characters). The projection did not add notes, so the Done-when below leaves room for 1,500 input tokens and about 750 billed tokens of notes in `memory`. With that room, all five phases still put `memory` under 50%: 20,291 against 22,153 input and 7,047 against 7,358 billed on the SDK wire.

Done when:

- `memory` at most 39,170 input / 13,280 billed on the SDK wire, and 38,020 / 11,000 on the chat completions wire (projection 37,666 / 12,526 and 36,516 / 10,300 plus the room for notes). The other scenarios are unchanged.
- `npm run eval:memory` passes with no case that was `found` before and is not now.
- Test in `budget.test.ts`: a facts file of 12,000 characters puts at most 6,400 characters of facts in the prompt, and the left-out facts are recalled for a matching question.

### Phase 6. Four rare tools move behind `maru` commands

`web_search`, `history`, `connector_search`, and `connector_call` are 4 of the 9 tools in every request. `maru connector call` already exists.

- Remove the four from the model's tool list on both wires: `apps/server/src/tools/catalog.ts` and the SDK wire's MCP server.
- Add `maru web search <query> [--count n] [--recency …] [--site …]`, `maru history <query> [--limit n]`, and `maru connector search <query> [--connection …] [--catalog]`. Each one calls the code that the tool calls today, under the same approval rules, and prints the same result text. `maru history` keeps the quick-conversation scope (`historyConversation`, `quickToolRefused`).
- A new server method that these commands call is a feature ([spec 0048](0048-joint-update.md#feature-lists)). Add each one to the feature list.
- Update the trigger lines of Phase 3 and the `# Routing` text to name the commands. Add a `##` section to `skills/maru/SKILL.md` for each command.

Risk: a bot searches the web less often, or calls a connector through the shell with worse argument quoting. The eval in Phase 1 has web, history, and connector cases. If the eval drops for one tool, keep that tool in the list and say so in the PR. Phase 6 is then short of its full projection, and the margin of `chat` on the SDK wire comes from the 600-token budget of Phase 3.

Done when:

- At most, on the SDK wire: `chat` 46,690 / 11,470, `tools` 175,960 / 40,880, `long` 249,650 / 37,510, `memory` 41,600 / 13,830. On the chat completions wire: `chat` 44,710 / 9,570, `tools` 171,780 / 35,000, `long` 242,200 / 33,810, `memory` 40,350 / 11,380. These are the projection plus 1%: the phase removes text and adds none to each request.
- Tests: the tool list has 5 tools. Each new command gives the same text as the tool did for the same input, and runs under the same approval. A quick conversation's `maru history` reads only that conversation.

### Phase 1. A bot-turn eval

The issue asks that "tool use scenarios" score no worse. No such eval exists on `origin/main`. `eval:team-route` scores the team router, and `eval:reply-suggest` scores reply suggestions. Neither one sends the bot-turn system prompt. `eval:memory` checks which facts reach the prompt, without a model. Phases 2, 3, and 6 change what the model sees, so they need an eval that asks a model.

- Add `apps/server/src/loop/bot-turn-eval/` with `npm run eval:bot-turn`. Each case is a conversation, a bot folder, and the expected first action: a reply with no tool, a named tool, a `maru` command (with the subcommand), or a `read` of `skill:`, `skill:<name>`, or `skill:maru`.
- The system prompt and the tool list come from the real `composeSystem`, `toContents`, and tool catalog, so a phase's change is in the eval.
- At least 40 cases with invented data. At least 4 cases each for: no tool, file tools, a skill that matches by its description, each Phase 3 trigger line (`ask --secret`, `ask --run`, `soul set`, `later`, `.html` page), web search, history search, and connector search or call. Add 4 cases that need a command removed by Phase 3, such as `maru device exec`. For each case, record the tokens of the turn, so the extra reads are measured.
- It runs only with a model key in `BOT_TURN_EVAL_KEY` and `BOT_TURN_EVAL_BASE_URL` (an OpenAI-compatible endpoint), and skips otherwise. With no key, `npm run check` runs only the structure test of the cases.
- Score: each case runs 3 times. "No worse" means the total of correct first actions is at least the total on `origin/main`, and no case that was correct 3 of 3 times is correct fewer than 2 of 3 times.

Done when the eval runs on `origin/main`, its score is in the PR, and the structure test is in `npm run check`. This phase has no token target.

### Phase 7. Token baselines in `check:perf`, and the report

After Phases 2 to 6 merge:

- Add `tokens` to `perf/baselines.json`: for each wire and scenario of the table, `inputTotal` and `billedTotal`, with `marginPct: 1`. The bench is deterministic, so a larger margin only hides a regression.
- `scripts/check-perf.mjs` runs `apps/server/bench/tokens.mjs --runs 1 --scenario chat,tools,long,memory --wire agent,chat --json <file>` and compares. The SDK wire installs its engine package from the npm registry. If that install fails, report `not measured` and fail, as for the other rows.
- Write `docs/perf/2027-01-tokens.md`: the baseline table above, the measured after table with 5 runs (median and spread), the per-part tables, the `middle` request count, and the eval scores before and after.
- Done when `npm run check:perf` passes on the branch and fails on a commit that adds 100 tokens to the commands text (show both in the PR).

### Phase 8. `long`, after chaeyn's choice

See below. Phase 8 exists only if chaeyn picks option B.

## The choice for `long`

With Phases 2 to 6, `long` reaches -42.3% input and -39.2% billed on the SDK wire, and -43.7% and -40.9% on the chat completions wire. Its history (the person's 30 messages and the bot's 30 paragraph replies) is 76,568 tokens of input, and no prompt change touches it.

The fixed prefix that 50% needs, from the measured slope (each prefix token is 30 input tokens, 4.15 billed tokens on the SDK wire, and 3.90 on the chat completions wire):

| Wire | Prefix for 50% input | Prefix for 50% billed | Prefix after Phases 2 to 6 |
| --- | ---: | ---: | ---: |
| SDK | 1,878 | 1,524 | 2,557 |
| chat completions | 1,763 | 1,468 | 2,311 |

The bot's own text (instructions, SOUL, profile, and 20 facts) is 803 tokens of that prefix. The 5 kept tools are 534 on the SDK wire and 506 on the chat completions wire. The SDK engine's own text adds 218. To reach 1,468, the prompt can hold almost nothing else.

Options:

- **A. Accept about -42% input and -39% billed for `long`.** Every other cell reaches 50%. No further change. This is the recommendation.
- **B. Cut the prefix to the floor.** Facts leave the system prompt and reach the model only by recall, `# Maru` becomes one pointer line, `# Skills` becomes one pointer line, and `# Routing` goes. Projected (`floor,results --cap 5000`): `long` -58.4% input and -54.1% billed on the SDK wire, -60.1% and -54.0% on the chat completions wire. It has three costs. The bot no longer sees the person's facts unless a recall matches. It must read `skill:maru` before almost any action. On the chat completions wire, a prefix under 1,024 tokens is never cached, so `chat` billed input falls only 34.4% there while its input falls 84.1%.
- **C. Shorten older bot replies.** Rejected with evidence. Cutting replies older than 6 turns to 300 characters, every 8 turns (projected): `long` input -6.9%, but billed input +15.9% on the SDK wire and +5.6% on the chat completions wire, because each cut rewrites a cached prefix. The bot also loses what it said.

## Risks

- **Quality.** Phases 2, 3, and 6 move text that a bot reads on demand. The eval of Phase 1 gates each one. A phase whose eval drops ships its fallback (stated in each phase) and reports its numbers.
- **Projection against the real bench.** The projection replaces text with approximate text. Each Done-when is the projection plus 2% (1% for Phase 6, which only removes). A phase that misses its Done-when by more must say why in its PR.
- **Billed price of the SDK wire's cache writes.** The SDK marks its cache breakpoints with `"ttl": "1h"` (seen in every dumped SDK request). Anthropic prices a 1-hour cache write at 2 times the base input price, and the bench counts 1.25 for every write. This spec keeps the bench's rule, so before and after use the same harness. Fewer prefix tokens also means fewer write tokens, so the fixes lower the real cost at least as much as the bench shows. A separate issue should decide whether the bench counts 1-hour writes at 2.
- **Bench scenarios.** `SPEC_0063_SCENARIOS` and `SPEC_0064_SCENARIOS` in `tokens.test.mjs` guard the scenarios. No phase changes them.
- **Old peers.** Phase 6 adds server methods for new `maru` commands. The `maru` CLI ships with the server, but a joined device that runs the CLI against an older server must get the `UpdateNeeded` notice, not a crash.

## Phases and order

Phases 1 to 6 are independent and can run in parallel, each in its own PR from `main`. Phases 2 and 3 both edit `apps/server/src/loop/context.ts` in different functions, so the second to merge rebases. Phase 6 updates the trigger lines of Phase 3. If Phase 3 has not merged, Phase 6 edits `MARU_COMMANDS_TEXT` as it is. Phase 7 starts after Phases 2 to 6 merge. Each PR body says `Part of #2043`.

| Phase | PR | Depends on | Gate |
| --- | --- | --- | --- |
| 1 | `test(server): add the bot-turn eval` | none | the eval runs on `main` |
| 2 | `perf(server): list skills by name in the system prompt` | Phase 1 for the eval gate | Done-when above |
| 3 | `perf(server): keep only the rules in the commands section` | Phase 1 for the eval gate | Done-when above |
| 4 | `perf(server): send a repeated tool result once and cap results at 5,000 characters` | none | Done-when above |
| 5 | `perf(server): hold up to 6,400 characters of facts in the prompt` | none | `eval:memory` |
| 6 | `perf(server): reach web, history, and connector search through maru` | Phase 1 for the eval gate | Done-when above |
| 7 | `perf(server): guard token use in check:perf` | 2 to 6 | `check:perf` |
| 8 | only with option B | 7 | |

No ADR: no phase changes storage, auth, or a dependency, and the protocol additions of Phase 6 follow spec 0048.

## Test plan

- Each phase: the unit tests named in its Done-when, `npm run bench:tokens -- --runs 1 --scenario chat,tools,long,memory --wire agent,chat`, and the eval named in it.
- `node apps/server/bench/tokens-project.mjs` has tests in `tokens-project.test.mjs`: no fix leaves a request unchanged, each fix changes only its part, and the dump split refuses a dump that does not match the report.
- Phase 7: `npm run check:perf`, then the report with `--runs 5`.
