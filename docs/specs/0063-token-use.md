# 0063. Token use of a bot turn: measuring it and sending less

- Status: accepted (measuring, the stable system prompt, earlier tool results, the skill list, the compaction count); the rest are follow-ups of the same issue
- Issue: #1495
- Related: specs [0004](0004-memory-and-profile.md)·[0027](0027-classify-server.md)·[0055](0055-bot-soul-and-handoff.md)·[0062](0062-long-term-memory.md), report [2026-12-tokens](../perf/2026-12-tokens.md)

## Goal

A bot turn sends fewer input tokens, and more of what it sends is read from the provider's prompt cache. No bot feature is removed and answers do not get worse. Every change is shown with the same scenarios before and after.

## What was weak

Numbers are from `npm run bench:tokens` on `origin/main` at `ed7d95f6` (the report has the full tables).

| Area | Before | Weakness |
| --- | --- | --- |
| Measuring | None. | A prompt change could not be shown to help or hurt. |
| Earlier tool results | A tool result of up to 40,000 characters is sent again in full on every later request, until compaction. | After three turns with tool calls, 78% of a request is old results. |
| Reactions | A reaction adds a section to the system prompt for one turn. | The system prompt changes twice per reaction. Each change misses the cache for the prompt and the history after it, and closes the live session of a Claude subscription account, which then gets the whole history again. |
| Skill list | Every installed skill adds up to 1,000 characters of description to every request. | With 24 extra skills the list is 3,062 tokens, the largest part of the system prompt. |
| Compaction count | Tokens are counted as characters / 4. | Korean text is about one token per character, so a Korean chat is folded about four times too late, after the provider refused a request. |
| Claude Agent SDK history | The whole history is one text block in the first user message. | The block is written to the cache on every turn and never read by the next one. A 30-turn chat bills 3.3 times what it bills on the chat completions wire. |
| Commands text | 1,994 tokens on every turn. | Most turns use none of the rarer commands. |
| Records | `usage` events carry no cache counts and the loop drops them. | Real token use per turn is not known. |

## Scope

| In | Out |
| --- | --- |
| A script that measures a turn's input by part and its cache hit | Counting with a provider's tokenizer or a paid API call |
| Reactions on the person's message, not in the system prompt | Changing what a reaction line says |
| Shortened tool results of earlier turns in what the model is sent | Changing what is stored or what the app shows |
| A cap on a skill's description in the list | Loading skills by search |
| Non-ASCII text counted as one token per character for compaction | A lower compaction ceiling for large windows (open question) |
| | One Claude Agent SDK session per conversation, rare commands on demand, per-turn token records (follow-ups) |

## Design

### Measuring

`npm run bench:tokens` (`apps/server/bench/tokens.mjs`) needs a built server. It starts the daemon on a temporary data folder, refuses a folder inside the user's data folder, and stops the daemon and removes the folder at the end. For Claude wires the benchmark installs the pinned adapter in that temporary folder before starting the daemon so package downloads do not count against a turn's deadline.

- A fake model records each request and answers from a plan the scenario gives it, including tool calls, which the server then runs for real in the bot's folder.
- Two wires are measured. An Anthropic API key account goes through the Claude Agent SDK, so the request is what the engine really sends, with its `cache_control` marks. An OpenAI-compatible account goes through the chat completions wire, where history keeps its roles and can be split by part.
- Scenarios: `chat` (8 short turns), `tools` (6 turns, 3 with tool calls, one reaction), `long` (30 turns with paragraph replies), `memory` (5 turns with a memory file over the prompt budget, so recall notes of spec 0062 appear). The bot has instructions, a SOUL, a profile, memory, the shipped skills, and 24 more skills.
- Tokens are estimated: ASCII characters / 4, every other character 1. The estimate is the same before and after, so the change is comparable. It is not a bill.
- Parts: tool list, each system prompt section (instructions, SOUL, profile, memory facts, vault, commands, skill list, routing, connectors, reactions, summary, other), the person's messages, recall notes, bot replies, tool calls, tool results of this turn, tool results of earlier turns. On the SDK wire the history is one block and is reported as one part.
- Cache: the fake model keeps a cache by the provider's rules. With `cache_control` marks, a prefix of 1,024 tokens or more is stored at each mark, and a request reads the longest stored prefix that ends within 20 blocks before one of its marks. With no marks, the longest prefix of 1,024 tokens or more that an earlier request began with is read. No entry expires during a run. The engine's billing line, which is not part of the cached prefix, is left out.
- Billed input = uncached + 1.25 × cache writes + 0.1 × cache reads. A write is charged only where the request has marks.
- Each scenario runs 3 times (`--runs`). The report gives the median. `--json <file>` saves a run and `--compare <file>` prints a before and after table. `--dump <dir>` writes every recorded request for reading.

### A system prompt that stays the same

The system prompt comes before the history, so a change in it misses the cache for everything after it, and on a Claude subscription account it restarts the live session (`providers/agent/pool.ts`).

- The reaction lines of a turn are stored once on the newest message the person wrote in that turn, in `reactions` of the message's data, the same way a recall note is stored (spec 0062). They are sent after the message text and before the recall note, under the line `[reactions]`.
- Stored once, they are sent the same way on every later turn, so the history prefix does not change either.
- A turn with no message from the person (a routine, a hook, a Worker's end, another bot, a retry) keeps the Reactions section in the system prompt as before.
- Editing the message keeps the stored lines: they are about earlier messages, not about the edited text.

### Tool results of earlier turns

A tool result is stored in full as before. When history is built for the model, a result of a turn other than the running one is shortened if it is longer than 4,000 characters: the first 3,000 and the last 800 characters are kept, with one line between them that says how many characters were left out and that the tool can be run again. The shortened text is under the limit, so it is never shortened twice.

- Results of the running turn are never shortened, so a tool loop reads what it just fetched. A retried or resumed turn is a new turn, so it gets the short form of what the stopped turn fetched and runs a tool again when it needs the rest.
- The rule depends only on the row and on which turn is running. A row is therefore sent the same way on every later turn, the prefix stays stable, and a live session is not restarted by it.
- A live Claude session still holds the full result in its own context; the shortened form is what a new session, the Claude Agent SDK, and the HTTP wires get.
- The compaction count uses the shortened length, so history is folded later than before, not earlier.
- The text given to the summary call at compaction is not shortened by this rule.

### Skill list

A skill's line in the Skills section holds at most 240 characters of its description, ending in `…` when cut. The full description and body are read with `skill:<name>` as before.

### Compaction count

`estimateTokens` counts ASCII characters / 4 and every other UTF-16 unit as 1. Compaction (spec 0027 §1 item 24) uses it for the system prompt, the summary, and each row in place of characters / 4. English text is counted as before. The 85% threshold and the summary size do not change.

### Follow-ups, not in this spec's accepted part

1. Claude Agent SDK: keep one session per conversation and send only new messages, as the subscription path does, so history is read from the cache.
2. Commands text: keep the rules every turn needs and move the rare commands behind `skill:maru` or `maru help`.
3. Record input, output, and cache counts per turn from all wires.

## Security & approvals

Nothing new is stored except reaction lines the server wrote itself. The script uses a temporary folder and a fake key, and every model request goes to the fake model on 127.0.0.1. On the SDK wire the daemon installs its Claude engine package from the npm registry into the temporary folder, as it does on a fresh install; `--wire chat` needs no network. No approval path changes.

## Test plan

- Unit: reactions are stored once and rendered with the message; a turn with no person's message keeps the section. An earlier result over the limit is shortened, one of the running turn is not, and a short one is unchanged. A skill description is cut at the cap. `estimateTokens` on ASCII, Korean, and mixed text; compaction of a Korean conversation folds where characters / 4 did not.
- `npm run bench:tokens` before and after, median of 3 runs, in the report, the issue, and the pull requests.
- `npm run check`.

## Open questions

1. Should compaction have a ceiling below 85% of a very large window (1M tokens), where every request is expensive even when cached? Answered by #1640: a history budget of 160,000 tokens ([spec 0064](0064-prompt-cache-hit.md#history-budget-the-turn-note-and-turns-the-bot-ends-1640)).
2. Should a reaction line name the message by a short quote instead of its id, which the model cannot resolve?
