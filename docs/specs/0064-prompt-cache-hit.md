# 0064. Prompt cache hit of a bot turn

- Status: accepted
- Issue: #1498, #1518, #1514, #1640, #1663
- Related: specs [0027](0027-classify-server.md)·[0062](0062-long-term-memory.md)·[0063](0063-token-use.md), reports [2026-12-tokens](../perf/2026-12-tokens.md)·[2026-12-cache-hit](../perf/2026-12-cache-hit.md)·[2026-12-history-budget](../perf/2026-12-history-budget.md)·[2026-12-cache-lifetime](../perf/2026-12-cache-lifetime.md)

Updated 2026-12-11: `turn_usage` became `model_usage`, which also counts background calls and Workers on the Claude Agent SDK, and Settings → Usage shows the totals (spec [0076](0076-model-call-usage.md)). The per-turn sum in `conversation.read` reads the turn's own requests and its compaction calls.

Updated 2026-12-26 for issue #2558: compaction does not send Fast's effort, retries an empty `max_tokens` summary once with a larger budget, backs off repeated fold failures, and caps summary calls per account. The Claude Agent SDK forwards a valid effort, restarts its session when it changes, and logs `api_error` events at warn level.

Updated 2026-12-26 for issue #2559: the Claude Agent SDK streams partial text as it arrives and logs `api_retry` events at warn level. After three retry attempts on HTTP `429` or `529` with no text or tool call yet in the turn, it fails with that HTTP status so fallback moves to the next chain entry.

## Goal

From the second model request of a conversation on, 99% of the input tokens of a bot turn are read from the provider's prompt cache. The measure is cache read tokens / input tokens, summed over every request after the first. No bot feature is removed and answers do not get worse.

## What limits the number

A request can read from the cache only the tokens that an earlier request already sent in the same order. The bot's last reply, the person's new message, and a tool result that was just fetched are new, so no design can read them from the cache.

The ceiling of a request is therefore 1 − (new tokens / input tokens). The report gives the ceiling next to the hit. A hit below the ceiling is a loss the server causes. A ceiling below 99% is a property of the conversation: `long` adds about 170 new tokens to requests of about 9,000, so its ceiling is about 98%.

This spec removes the losses the server causes:

| Loss | Where | Size on `origin/main` at `7d85eb5a` |
| --- | --- | --- |
| The history is one text block, rewritten every turn. | Claude Agent SDK | `long` hits 67.2%, against 95.7% on the chat completions wire. |
| A tool result is sent in full during its turn and in a short form after. The prefix changes once per turn that used a tool. | chat completions, Claude Agent SDK | `tools` hits 73.1% on the chat completions wire. |
| Nothing records what the provider counted. | all | The bench cannot be checked against a real run. |

## Scope

| In | Out |
| --- | --- |
| The hit from the second request on, and the ceiling, in `npm run bench:tokens` | A provider's tokenizer or a paid API call in the bench |
| Scenarios of 20 turns or more, plus `middle` (reading a middle line of a large report on demand) | Changing how a live session is kept (spec 0027) |
| The Claude subscription path (a live Claude Code session) in the bench | A new screen for token use |
| The `responses` wire in the bench, and a `prompt_cache_key` per conversation and bot on that wire (#1514) | `prompt_cache_retention` (below) |
| One Claude Agent SDK session per conversation | A 1 hour cache for routines, check-ins, and background calls (below) |
| First-entry shortening for tool results over 16,000 characters, with `read` on `result:<id>` for omitted lines | Keeping tool results whole while the cache is warm (5-minute rule, measured and rejected, below) |
| A shorter commands text, with the rare commands read from `skill:maru` | Removing a command |
| Input, cache read, cache write, and output of every provider report, stored per turn | Cost in money for accounts that do not report it |

## Design

### Measuring

`npm run bench:tokens` gains:

- **Hit from the second request on.** Sum of cache reads / sum of input, without the first request of the conversation. The first request has nothing to read, so with it an 8-turn chat cannot pass 88%.
- **Ceiling.** For each request, the tokens that the previous request already began with, divided by its input. Summed the same way.
- **Scenarios of 20 turns or more**: `chat-24` (24 short turns), `tools-24` (24 turns, 8 with tool calls, two reactions), `memory-20` (20 short turns with recall notes). `long` already has 30 turns. The 4 scenarios of spec 0063 stay, so the earlier tables remain comparable.
- **The Claude subscription wire.** The daemon runs the real Claude Code adapter (`providers/agent/pool.ts`) with the engine's API address set to the fake model. The account is a Claude subscription account in every way the server can see. The only difference from a real sign-in is the credential header, which is not part of the cached prefix.
- **What the provider reported.** The fake model answers with the usage fields of its wire, filled from its own cache model. The bench reads the stored per-turn records (below) and prints them next to its own count. The two must agree. On a real run the same records hold the provider's real counts.
- **Engine session files.** After each scenario, the bench looks for Claude Code session files anywhere in its temporary home folder. It counts those that the scenario kept in an account's engine folder in the data folder, and fails when one is anywhere else.
- **Quality check (`middle`).** A 3-turn scenario where turn 1 reads the 600-line report and needs line 300. The fake model answers only once a tool result it was sent holds that line; until then it follows the omitted-lines guide line to call `read` on `result:<id>`. The bench fails if the needed line never reaches the model before its reply in any run.

### Per-turn usage records

A `usage` event of a provider carries `input`, `output`, `cacheRead`, and `cacheWrite`.

- `input` is every input token of the request: uncached, cache read, and cache write. Each wire converts to this meaning at its boundary. The Anthropic wires add the three counts. The OpenAI wires already report the total.
- `cacheRead` and `cacheWrite` are `null` when the provider did not report them. Zero means the provider reported zero.
- The loop stores one row per report in a `turn_usage` table: turn, account, model, wire, the four counts, and the time. The Claude Agent SDK and a live Claude session report once per turn, with the sum over the requests of the turn. The HTTP wires report once per request.
- `conversation.read` returns the sum per turn. No screen shows it yet.

Only counts are stored.

### One Claude Agent SDK session per conversation

A turn resumes the SDK session of its conversation (`resume`, with `persistSession` on) and sends only the new messages. The engine then sends the earlier requests again byte for byte, with the tool calls and results in their own blocks, so the whole history is read from the cache.

A prototype measured 3 variants on the bench, one run of each scenario repeated twice with equal counts. Cells are the hit from the second request on, then billed input.

| Variant | chat | tools | long | memory |
| --- | --- | --- | --- | --- |
| Today: the history as one text block | 95.4%, 15,176 | 62.2%, 82,880 | 68.8%, 129,261 | 94.9%, 16,677 |
| One content block per message, or per turn | 95.4%, 15,170 | 62.2%, 82,866 | 68.8%, 129,326 | 94.9%, 16,677 |
| A resumed session | 99.7%, 12,895 | 90.5%, 67,167 | 98.1%, 40,409 | 99.5%, 14,790 |

Blocks gain nothing. The engine puts its environment message, which carries the cache mark, after the first user message. That message moves every turn when the history is inside the first user message, so no cache entry ends at the history. A resumed session reaches the ceiling in every scenario. A process kept alive per conversation would reach the same ceiling with a pool to manage, so it is not built.

Rules:

- The server keeps in memory, per conversation and bot, the session id, a digest of each message it sent, the account, the folder, the model, the effort, a digest of the system prompt, the cost total the engine last reported, and the time of the last request. A turn whose history extends what was sent resumes the session with the new messages only.
- Any other turn starts a new session from the stored history: an edit, a deletion, compaction, another account, folder, model, effort, or system prompt, a restart of the daemon, or a session file that is gone. Two ids of the same catalog model, such as a manifest id and a provider alias, are the same model and keep the session. The engine records a session's system prompt and sends that record again on resume, so a resumed session would keep an old prompt after the facts change. The parts of a prompt that change from turn to turn are not in the system prompt. They go in the turn note (#1640, below). When the engine reports that the session does not exist, `streamSdk` starts a new session in the same call, with no failed attempt.
- A turn takes its session out of the registry while it runs and puts it back when it ends with an answer, or when the bot ended the turn itself (#1640, below). A turn of a conversation waits up to 10 seconds for the turn before it to put its session back, then claims it. The engine marks a turn done before its SDK call has finished, so the next turn often starts while the last one is still ending. A turn the person stopped, a turn that failed inside the engine, or a turn in which the engine compacted the session itself leaves no session behind. A resumed turn that the model API failed (its result carries an HTTP status) puts its session back as it was before the turn, so the retry resumes it and sends the failed message again (issue #1657). A first turn that fails leaves nothing to resume.
- The engine reports the cost of a resumed session as a running total over the whole session, so the spend of a turn is the difference to the total the session reported before.
- A session is resumed only within the cache lifetime that its last turn wrote with (1 hour for a turn in a `main`, `team` or `seat` conversation, 5 minutes for a routine, a greeting or team-plan report wake, or a turn in another conversation kind, see Cache lifetime), after which the provider's cache has expired.
- A resumed session and a live Claude session receive the same first-entry tool result form as the HTTP wires, because `runAgentTool` applies `sentResult` when a tool finishes. When a new session starts from stored history, `toContents` produces the same form.
- A turn with no conversation (a one-off call) keeps no session, as today.
- `streamSdk` enables `includePartialMessages`. It emits each `text_delta` chunk as it arrives and turns `thinking_delta` and `input_json_delta` chunks into activity. After streamed text, it does not repeat the text of the trailing `assistant` message. `streamSdk` passes `effort` to the engine only when it is one of `low`, `medium`, `high`, `xhigh`, or `max`, and omits any other value. An engine `system` message with subtype `api_error` is logged at warn level with the scrubbed message, numeric status, retry attempt, retry delay, conversation, account, and model. It does not emit activity or end the turn, so a retry loop still ends at the stream idle timeout and falls back to the next chain entry. A `system` message with subtype `api_retry` is logged at warn level with the scrubbed error, status, attempt, max retries, retry delay, conversation, account, and model, and it emits no activity. When its status is `429` or `529`, its attempt is three or higher, and no text or tool call has happened yet in the turn, `streamSdk` closes the query and fails with that HTTP status so fallback moves to the next chain entry.
- Session files are in the account's engine folder inside the data folder (`engines/claude-sdk-home/<account>/projects/`). The server deletes a session's file when it starts a new session for that conversation, when the session is dropped, when the conversation is closed or deleted, when the next SDK turn finds the session idle for longer than its cache lifetime, and when the daemon starts. Workers keep their own sessions in the same folder, so the server gives each session it starts an id that ends in a fixed group of digits, and the cleanup at daemon start deletes only those.

### Tool results: first-entry form (#1518)

Under spec 0063, a result over 4,000 characters was sent whole in its running turn and shortened once the turn ended. On the HTTP wires that change of form rewrote the cached prefix once per turn that used a tool. A 5-minute rule (keep results whole until a cold start) removed the miss but raised billed input on the chat completions wire by 17.9% (`tools`) and 33.7% (`tools-24`), and was rejected:

| Scenario, chat completions wire | Rule | Input, all requests | Hit from the 2nd request | Billed input |
| --- | --- | ---: | ---: | ---: |
| `tools` | Short when the turn ends (spec 0063) | 143,424 | 76.4% | 49,103 |
| `tools` | Short after a cold start (5-minute rule, rejected) | 283,894 | 90.5% | 57,872 (+17.9%) |
| `tools-24` | Short when the turn ends (spec 0063) | 420,964 | 89.6% | 86,484 |
| `tools-24` | Short after a cold start (5-minute rule, rejected) | 800,177 | 95.8% | 115,601 (+33.7%) |

Issue #1518 replaces the running-turn vs earlier-turn split with a single **first-entry form**:

- **Decided once (`sentResult`).** Every tool result enters the prompt in its final form from the first request that sees it, on both HTTP wires (`toContents` in `apps/server/src/loop/context.ts`) and agent wires (`runAgentTool` in `apps/server/src/providers/agent/turn.ts`). The `runningTurn` split is removed, so a tool result never changes form on later turns and never invalidates the cached prefix.
- **Cap and layout (`SENT_RESULT_CHARS = 16_000`).** Results up to 16,000 characters are sent whole. Longer results keep leading lines up to 12,000 characters (3/4 of the cap) and trailing lines up to 3,200 characters (1/5 of the cap), splitting lines longer than 1,000 characters without splitting UTF-16 surrogate pairs. Between head and tail, one guide line names the omitted 1-based line range, the path `result:<message-id>`, the 0-based `offset`, and how many of those lines fit in one `read` call under the cap.
- **On-demand read (`result:<id>`).** The full redacted result stays stored in SQLite (`messages.data.result`). The `read` tool recognizes `result:<id>` (matching `/^result:([A-Za-z0-9-]{1,64})$/`), reads the stored result scoped to `kind = 'step'`, the calling `conversation_id`, and `author_bot_id`, and returns the requested line slice (`resultPart`). Reading up to the guide line's count stays within 16,000 characters and is not shortened again.
- **Compaction.** `compact.ts` counts each step's token size using `sentResult`, matching what the model receives.

Candidate caps 4,000 / 8,000 / 12,000 / 16,000 were measured against `origin/main` (#1513) and the 5-minute rule across all 3 wires × 7 scenarios. The decision rule picked the largest cap whose billed input was at or below `origin/main` and whose cache hit from the 2nd request was at or above the 5-minute rule in every cell. All four caps passed every cell; 16,000 was chosen as the largest passing cap, and it also used the fewest extra requests on `middle` (6 requests, vs 7 / 8 / 13 for 12,000 / 8,000 / 4,000). Full tables are in [2026-12-tokens.md](../perf/2026-12-tokens.md#follow-up-first-entry-tool-results-1518).

### The `responses` wire (#1514)

An OpenAI API key and a ChatGPT plan both run Maru's own loop on the `responses` wire, so they get every change above.

**Bench.** `npm run bench:tokens --wire responses` adds an OpenAI API key account whose address is the fake model. The fake model answers `POST /v1/responses` with the server-sent events of that wire and fills `usage.input_tokens` and `usage.input_tokens_details.cached_tokens` from its cache model by OpenAI's rules: no read below 1,024 tokens, and a read rounded down to a multiple of 128 tokens. This older cache simulation has no write count. The rounding is why this wire's hit sits a little under its ceiling, by 64 tokens per request on average. OpenAI applies it to models before GPT-5.6 and reports the exact boundary on later ones.

The plan account has a fixed endpoint. Its adapter omits unsupported fields and uses implicit caching. The fake cache measures prefix equality only. A matching prefix is necessary, but does not establish that the plan served a cache read.

**`prompt_cache_key`.** The key separates cache accounting. OpenAI handles routing automatically on GPT-5.6 and later. Earlier models can use the key to help route related requests.

- The key is the first 32 hex digits of SHA-256 over the conversation id and the bot id. It holds no personal data and is the same for every request of a bot in a conversation, so a team conversation gives each bot, with its own system prompt, its own key.
- The loop sets it on every request of a turn (`ModelRequest.cacheKey`). Every call outside a turn sends a stable key for its call kind and system prompt, so calls that share a prefix share one key and calls with different instructions use different keys.
- Only the `responses` wire sends it. The chat completions wire reaches many providers through `openai-compatible`, and some refuse a field they do not know.
- ChatGPT plan turns on the Responses wire also put the same opaque 32-character hex key in the `session-id` request header. The public plan endpoint returned the submitted cache key and reused the previous input when this header was present. With only the JSON field it returned a different key and the same replay saw no cache reads. This is an observation from a live plan, not a guarantee about model behavior.
- Only conversation turns have a history boundary and a per-bot conversation key. Background calls can share a key across unrelated conversations, so they keep the JSON field without a session header. API keys, other wires and model-list requests send no session header. Never send a raw conversation ID, bot ID, prompt or credential as a session ID.
- The fake model puts the key into its prefix hash, so a key that changed between the turns of a conversation would show as a lost hit in the bench.

The bench cannot show the routing gain: its one fake cache never splits a conversation across machines. Its numbers are therefore the same with and without the key.

**`prompt_cache_retention` is not sent.** A longer retention only helps a request that comes after the in-memory cache expired, 5 to 10 minutes of quiet. The bench sends its requests seconds apart, so it cannot measure a gain, and on newer models a longer cache lifetime makes cache writes cost more. The plan route refuses the field.

### ChatGPT history and Responses breakpoints (#2739)

**ChatGPT plan compatibility (#2741).** The plan route rejected `prompt_cache_options` on GPT-6.3 Astra. Plan requests omit explicit cache options and block markers from the first request. They retain `prompt_cache_key`, the history budget and the original tool result strings. For Astra and Sol turns with tools, a user-level note stays after the last user message as tool batches extend the input. The server recomputes the note on each call. Temporary cues, final-step reminders and one-off requests keep their original order. Only the provider's usage reports establish a real cache hit.

**Reusable plan instructions (#2745).** For GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra with turn history, put the reusable system text in one leading developer message. Top-level `instructions` follow the cacheable input on these models. Keep temporary notes at user priority, omit empty developer messages and leave one-off requests and earlier models unchanged. A new summary can still invalidate history. Never infer a hit from the size of the reusable prefix.

Keep the ongoing-work note at the same user-level position across regular user, bot and Worker turns while both the note and its anchor message are unchanged. Remember only digests and a position in the bounded conversation snapshot. A new snapshot, changed work, missing anchor or changed anchor starts a new placement. Temporary cues, role reminders, step limits, edits to the note and other wires retain their regular handling. Never replay the old note text.

Compare cache reads divided by reported input tokens. Separate the first call per turn, account and bot from the later calls in the same turn. Match conversations, bots and accounts across periods and report call and turn counts. A first call can reuse earlier turns. A zero write count on a subscription does not prove that no cache exists.

On the API key route for GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra, the loop sends reusable instructions as the first developer message. It marks that message and up to three recent history boundaries (user text and the last result in a tool batch) in explicit cache mode. The next request can still look up the preceding boundary after a tool call. The loop leaves transient cues and the turn note outside the written prefix and keeps them at user priority. Other models and one-off requests retain the existing format. See [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) and [plan limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).

The Responses adapter records optional `input_tokens_details.cache_write_tokens` separately from reads. Both counts are already inside input. The legacy fake model measures arbitrary matching prefixes. Tests for these models must instead check that the previous write boundary exists in the next request.

A ChatGPT subscription turn defaults to a 48,000-token history budget. The global setting still defaults to 160,000 for other accounts. An explicit history setting overrides both defaults, including an explicit 160,000. The foreground account and model determine the budget and context window even when a separate Fast model summarizes. The existing fold preserves the running turn, keeps recent whole turns and leaves original messages available through history. The budget is an estimate for history, excluding tools and instructions. It does not cap total provider input.

**Historical simulation before #2741.** The explicit-boundary results below do not apply to the ChatGPT plan route. The same synthetic turn started with 28 history entries of about 4,000 tokens each, 4,000 instruction tokens and a trailing 1,200-token note. Eleven tool calls each added about 500 result tokens. The fixture used the server text estimator, the plan request builder and a fixed short summary from a fake Fast model. Each lookup required an exact match at a prior write boundary. All simulated writes remained available. These estimates exclude framing and output, and do not measure subscription usage.

| Configuration | 12 chat inputs | Summary inputs | Reusable chat input | Total input |
| --- | ---: | ---: | ---: | ---: |
| Previous defaults | 1,440,648 | 0 | 0 | 1,440,648 |
| Smaller history alone | 336,276 | 92,806 | 0 | 429,082 |
| Smaller history and explicit boundaries | 336,276 | 92,806 | 292,292 | 429,082 |

### Team turn boundaries (#2768)

For Astra and Sol on a ChatGPT plan, send unchanged ongoing work separately from reminders for
the current turn. Only the current note supplies the text. A role, reaction, memory change or cue
stays with the current request. During consecutive bot replies, the identical bot reply instruction can
stay at the first bot prompt while it is still the only reminder. Use the current text each time.
This applies to ordinary bot replies and private updates. Switching between them removes the
previous delivery instruction and places the new one at the current prompt (#2793).
A different turn type, work edit, role instruction, memory update, cue or reaction resets that
position. Routine replays and quick chats keep their own context. Other providers and API keys
still receive one combined note.

On Astra and Sol plans with tools, mark a team post assigned to the answerer next to that post
at user priority (#2800). Reconstruct assignments from the stored turn, never from chat text.
Explain the marker once, at the first marked post in the retained history. The assignment
applies to that post only and expires at the next request. A bot taking over can then reuse the
entire input through the last tool result without inheriting the previous role. Keep ongoing
work in place. A current post with handoff cues, memory changes or other reminders keeps its
combined role instruction. Read-only assignments, planned steps and work assignments do not
get the answer marker. Other providers and API keys keep their original format.

When a Worker reports an update while the answerer is using tools (#2808), keep the assignment on
the post. The queued update belongs to the current turn until it is handled or the turn ends.
On the plan route, put the pending update after the last complete tool batch that preceded
it. Keep an unchanged update there while more tools run. Recheck the queue on every call.
If the update changes or the batch leaves the history, use the current update at the end.
Drop acknowledged updates. The separate Worker turn keeps its own delivery rules.

A stored turn prompt starts the new turn, even when a bot finished the previous turn with a tool
call and no visible reply. The server binds media to the originating message before adding cues.
Historical images keep their text references. Only new images send bytes. Agent history comparisons
ignore the current-turn marker, which moves as a conversation grows and never goes on the wire.

If a ChatGPT request has already continued past a slow fold, keep the same recent whole turns
during a failed retry or cooldown. Grow the visible history from this boundary until it fills the
budget, then choose a new whole-turn boundary. The request tells the model it can search older
text. The temporary boundary never advances the stored summary or marks omitted messages as read.
A completed fold, a different foreground account or budget, or a changed summary ends this reuse.
An immediate failure before any timeout still returns the live history.

### Cache lifetime (#1663)

One table decides how long a turn asks the provider to keep its cache, by the conversation kind and what started the turn (`turnCacheTtl`):

| Conversation and turn | Lifetime |
| --- | --- |
| A `main`, `team` or `seat` conversation: any turn, a check-in (`wake`) included | 1 hour |
| A `main`, `team` or `seat` conversation: a greeting wake or a team-plan report wake | 5 minutes |
| Any conversation: a routine turn | 5 minutes |
| A `worker`, `quick` or `briefing` conversation | 5 minutes |
| A call with no turn (compaction, routing, and the other background calls) | 5 minutes |

A greeting wake and a team-plan report wake are one-shot wakes: the turn after each starts a new session with a changed history, so a 1-hour write on the wake would pay 0.75 more per written token with no later read. Only a check-in that continues the conversation's history keeps the conversation's lifetime. The engine sets `cacheTtl` on the request of each turn. It does three things:

- A Claude Agent SDK turn passes it to the engine as `CLAUDE_CODE_PROMPT_CACHE_TTL`. Without it the engine picks 1 hour for a Claude subscription and 5 minutes for an API key, whatever started the turn.
- A live Claude session passes it the same way when its process starts, and closes the process after it has been idle for its session's lifetime. The cap of 6 live sessions is unchanged and still closes the least recently used one first. The lifetime goes in the session options (`_meta.claudeCode.options.env`), not in the environment of the account's ACP adapter, so turns with different lifetimes share one adapter. A turn whose lifetime differs from its session's reuses the session without a restart (#1820, #1988).
- A live Claude session closed for `idle`, the process cap, `daemon stop` or an agent command change resumes within its session's cache lifetime: the next turn calls `session/load` with the stored session id and sends only the new messages. If the adapter does not offer `loadSession` at `initialize` or the load fails, it starts a new session as before and logs `resume failed`. Conversation sessions are persisted (`persistSession: true`) so the CLI keeps a transcript to load; a call with no conversation stays unpersisted.
- A session that the SDK path keeps is resumed within the lifetime of the turn that last wrote to it. A person's turn after a routine resumes a routine's 5-minute session only within 5 minutes.

The HTTP `messages` wire sends no `cache_control`, and the responses wire sends no `prompt_cache_retention` (above), so neither has a lifetime to set.

The split comes from one install: of a person's returns, 40.3% came 5 to 60 minutes after the turn before, and the cache read of a turn after 5 to 15 minutes was as high as after 1 to 5 minutes. The report says what was not measured: the idle-gap bench against a real provider, the first request after a gap apart from the warm requests of its turn, and the cost of 1-hour writes. `bench/cache-gaps.mjs` reads the gaps from `model_usage`, and the table is changed in one place if a week of those rows says otherwise.

### Commands text

The commands text (`MARU_COMMANDS_TEXT`, 1,994 tokens) stays one fixed block of the system prompt, so it is read from the cache. It gets shorter:

- Rules that the bot must follow without being asked stay in full: the opening progress note, `maru send` and its `--progress` and `--quiet` forms, `maru ask --option`, the SOUL and facts upkeep, and the approval rule.
- Every other command keeps one line that says when to use it and that `skill:maru` has the syntax. The details that leave the text are already in `skills/maru/SKILL.md`. A detail that is not there yet moves there.
- A test lists every command family and fails when the short text stops naming one, or when `skill:maru` stops describing one.

The quick chat text (`QUICK_COMMANDS_TEXT`) does not change.

### History budget, the turn note, and turns the bot ends (#1640)

On a model with a 1,000,000-token window, compaction waited for 85% of the window. A team chat on the home server sent about 800,000 tokens on every model call and wrote about 800,000 to the cache on most turns. The live Claude sessions of that chat restarted for three reasons that this section removes: `system prompt changed` (a `maru soul set` of the ongoing work), `turn stopped` (a turn that ended with `maru send --quiet`), and `history changed` after a restart.

**History budget.** Compaction folds the history once the stored history and summary reach the history budget, or 85% of the model's window less the system prompt, whichever is smaller. The default is 160,000 tokens, or 48,000 on a ChatGPT subscription (#2739). `maru settings set --history-tokens <n>` changes it, from 10,000 to 2,000,000, and `settings.get` reports it as `historyTokens`. With no known window the budget alone applies. The count matches the messages the wire sends: tool names, arguments, and the sent form of each result count, while progress notes, files, and events the model does not receive count zero. A fold keeps the newest rows that fit in half of that limit and never splits a turn, so the newest turns stay word for word. The next fold comes after about half the limit has been added again, not on every turn. The rule runs in the loop before every model call, so it holds on every wire: `agent` (the Claude Agent SDK, a live Claude session, Antigravity), `responses`, `messages`, and `chat-completions`.

**The summary of a fold (#1660).** The summary model reads every folded row once. The earlier summary and the folded rows are cut into chunks of up to 30,000 tokens, each chunk is summarized, and the chunk summaries are merged the same way until one is left. A row longer than a chunk is split across chunks. Every call uses one fixed template with these sections in order: goals, constraints and preferences, decisions, done, open work, errors and fixes, names and ids. A section with nothing to say reads `None.` A call may write 20% of the folded tokens, at least 1,024 and at most 4,096. A call that ends at `max_tokens` with no visible text retries once with a 16,384-token cap, because a reasoning model can spend a small budget on thinking alone; if it still writes nothing, the server logs a warning and leaves the history unfolded. A failed call leaves the history unfolded. Each call's usage is stored in `turn_usage` under the turn that folded, so a turn's usage includes its compaction.

**A fold never holds a reply (#1727).** The full summary runs as one background job per conversation, with up to 3 calls at a time and each call ended after 120 seconds. A turn waits for the job at most 30 seconds from the job's start and shows the status "Tidying older messages" while it waits. When the job is not done by then, a turn before a model call goes on with the rows after the fold's covered seq, the same rows the fold keeps, so the request stays inside the budget and the newest message stays whole and last. When the summary lands, the next turn sends it as a system note and keeps the same live session. A turn whose model said the context is too long folds with one call on the earlier summary and the newest 12,000 characters of the folded text, as before #1660. The job keeps running when the turn ends or the person stops it, and its summary replaces that short one. Across all conversations of one account, at most 3 summary calls run at once. After two consecutive failed folds the conversation waits 60 seconds before a near-window fold tries again, doubling per failure up to 15 minutes; a `too-long` fold skips the wait. A failed near-window fold normally returns the full live history. A conversation in cooldown returns immediately. ChatGPT retains a recent history window it already used after a timeout, as described in #2768. Each finished chunk summary is stored in `summary_chunks` under a hash of its input, so a failed job or a restart repeats only the calls that did not finish. A written summary clears the conversation's stored chunks.

**The turn note.** The system prompt holds only what stays the same between turns: instructions, the standing SOUL sections (role, in scope, out of scope, how I work), the profile, facts, commands, skills, routing, and connectors. The text that changes per turn goes in `ModelRequest.note`. That text is the SOUL's ongoing work and outputs, the routine, bot, worker, and team-role notes, a reactions section of a turn with no person's message, the step-limit note, and a quick chat's other bots and main conversation state. The HTTP wires send the note as the last user message, after the history, so the cached prefix ends at the history. The agent wires send the note right before the turn's new messages. A resumed session never compares the note, so a changed note does not restart it.

**A turn the bot ends.** When the bot ends its own turn, the loop aborts the model call with a `BotEndedTurn` reason. A provider that reports usage after that abort is read for usage only, within one total drain limit shared across all reads, so the turn's `model_usage` row is kept without restarting the limit on each event. A stopped turn still cancels at once, and a drained turn starts no tool. The bot ends a turn with `maru send --quiet` in a routine, wake, bot, or worker turn, with `maru ask`, or with a hand-off card. The Claude Agent SDK waits up to 2 seconds for the engine to stop, then keeps the session. A live Claude or Antigravity session stays open. The next turn resumes and sends only its new messages. A turn the person stopped still ends the session. The turn end closes the turn's running steps. A tool that returns after that does not write its step again, on any wire, so the next turn reads the same history as the turn after it.

### Prompt suggestions of a live Claude session

After each turn, a live Claude session asks the model for a guess of the person's next message, which the adapter publishes for clients that show it. Maru shows none, so the request is input the account pays for with no use. In the baseline it made 109 requests with 1,524,578 input tokens over the 7 scenarios, beside the turns. The session option `promptSuggestions: false` turns it off. `claude-agent-acp` 0.108.1 documents it as the client's switch: the adapter sets the option to `true` before it applies the client's options.

## Security & approvals

`turn_usage` holds counts only. `prompt_cache_key` is a hash of two ids and holds no message text or personal data. A Claude Agent SDK session file holds conversation text that the database already holds, in the same data folder with the same file modes, and is deleted with the session. `read` on `result:<id>` only reads rows with `kind = 'step'` in the calling bot's own conversation and returns the already-redacted stored result; cross-conversation, cross-bot, non-step, and malformed paths return `No such file`. The bench uses a temporary folder and a fake key, and refuses a folder inside the user's data folder. No approval path changes.

## Test plan

- Unit: each wire's usage conversion, including a provider that reports no cache counts. `turn_usage` rows and the per-turn sum in `conversation.read`. The SDK session: a second turn sends only new messages, and an edited history, an idle session, and a forgotten session start again. `sentResult` and `resultPart` (cap, idempotency, surrogate pairs, chunk recovery), same first-entry form across running and later turns in `toContents`/`contextFor`, `runAgentTool` storing full text while returning `sentResult`, `read` on `result:<id>` including cross-bot and non-step isolation. The commands text names every command family. A live Claude session is opened with prompt suggestions off. The `responses` request carries `prompt_cache_key`, the plan request keeps it, and two turns of a conversation send the same key while another conversation sends another.
- Unit (#1640): a history over the budget folds on all five wires while the window is far larger, and the next turn does not fold again. The default budget folds at 160,000 tokens. The system prompt stays the same when the ongoing work changes, and the note carries it. The HTTP wires send the note last, and the agent wires send it before the new message. A bot-ended turn keeps the SDK session and the live session. The next SDK turn waits for the turn before it and resumes its session.
- Unit (#1660): a fold of about 100,000 tokens reads a fact in its first row and one in its last, both reach the summary, the summary has the template's sections in order, no call goes over a chunk or the summary cap, and each summary call adds a `turn_usage` row to the turn.
- Unit (#1727): on a 300,000-token history the reply starts while summary calls are still running, at most 3 run at once, and the summary still holds a fact from the first folded row. A stopped turn's fold finishes, and the next turn makes no new call. After a failed chunk call the next turn calls only that chunk and the merge. A hung call ends at its time limit. A too-long chat replies from the short summary, which the full one later replaces.
- Unit (#2189): the history budget counts tool call names and arguments and the sent result forms that the wire sends; a large fake Antigravity conversation stays within the budget with the newest message whole and last; two turns reuse its session with no `history changed` after a background fold.
- `npm run bench:tokens`, median of 3 runs, before and after, every wire and scenario (including `middle`), in the report, the issue, and the pull requests. The stored counts equal the bench's counts, and the needed line reaches the model before its reply in every run.
- Unit (#1663): `turnCacheTtl` gives 1 hour to a `main`, `team` or `seat` conversation's turns, a check-in included, and 5 minutes to a routine turn, a `worker`, `quick` or `briefing` conversation, a greeting wake and a team-plan report wake. An SDK session resumes at 60 minutes and starts again after 60 minutes and 1 second with a 1-hour turn, and starts again after 5 minutes and 1 second with a 5-minute turn, and the engine's environment names the lifetime. `cache-gaps` puts a gap into its bucket, measures within a conversation, and reads `turn_usage` when `model_usage` is missing.
- Unit (#2086, Phase 2): a live Claude session closed for idle within its cache lifetime is loaded, not re-created; a failed or unsupported load starts a new session and logs `resume failed`; a session closed by the process cap or `daemon stop` loads the same session; an SDK session survives 30 minutes of its 1-hour lifetime and resumes after the agent processes stop; a check-in wake in a person conversation asks for 1 hour, while a greeting and a team-plan report wake ask for 5 minutes.
- `npm run check`.

## Open questions

1. A resumed session sends thinking blocks of earlier turns again. The fake model writes none, so their effect on the hit is not measured.
2. Should the per-turn counts appear in the app?
