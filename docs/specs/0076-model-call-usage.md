# 0076. Usage of every model call

- Status: accepted (with the implementation PR)
- Date: 2026-12-11
- Issue: #1658
- Related: spec [0064](0064-prompt-cache-hit.md) (per-turn usage records), spec [0034](0034-account-usage.md) (plan limits on the account card), spec [0027](0027-classify-server.md) (§2.14 the Usage tab), spec [0048](0048-joint-update.md) (feature lists), spec [0083](0083-team-routing-skip-by-default.md) (cost per team post), spec [0120](0120-worker-usage-cost.md) (CLI Worker transcript cost and model), [ADR 0030](../adr/0030-claude-agent-sdk-for-api-key-accounts.md) (SDK spend), [ADR 0037](../adr/0037-meter-every-model-call.md), [ADR 0049](../adr/0049-team-post-usage-accounting.md) (per-post attribution)

## Goal

Every model request that Maru Server makes is counted, and Settings → Usage shows the count: tokens in and out, cache read and write, the cache hit, and the reported cost, by bot, by model, and by kind, for today, the last 7 days, or the last 30 days. Background calls are shown apart from chat. The table exports as CSV.

Summing the stored rows of a day gives what the providers reported for that day.

## User stories

- I open Settings → Usage and see that today my bots read 2.1M input tokens, 92% of them from the cache, and wrote 48K output tokens.
- I switch to 30 days and **By bot**, and see that Chief used most of it.
- Under **Background calls**, I see that compaction and routing used 6% of the input.
- I click **Export CSV** and get one line per bot, model, and kind with the period, so I can check it against my provider's bill.
- After a restart, the cost of my API-key Workers is still there.

## Scope

| In | Out |
| --- | --- |
| One row per usage report of every model request: turns, Workers on the Claude Agent SDK, and the background calls below | Voice engines and web search, which have no token counts here (web search has its own counter) |
| Cost per row when the wire reports it (the Claude Agent SDK) | Cost from a price list for wires that do not report cost |
| A read-only `usage.tokens` method and `maru usage tokens` | A per-bot monthly limit or warning (issue #1658 item 4, left for later) |
| A token section in Settings → Usage, with CSV export | Charts, a per-day breakdown in the app, the context share per item |
| Usage of a deleted bot or conversation stays in the totals | A retention limit on old rows |

## Kinds

Each row has one kind, from a closed list in the protocol (`USAGE_KINDS`):

| Kind | What calls the model | Background |
| --- | --- | --- |
| `chat` | A turn started by the person, a retry, a resume, a connect greeting, another bot, or a Worker's report | no |
| `routine` | A routine's turn | no |
| `check-in` | A turn the bot starts itself: a check-in, a follow-up, a greeting, a skill notice (`wake` trigger) | no |
| `worker` | A Worker on the Claude Agent SDK (API-key account) | no |
| `compaction` | The summary call that folds old history (`loop/compact.ts`) | yes |
| `routing` | The hand-off check of a one-bot chat (`conversations/route-check.ts`), the team leader's routing call, and Jev's team routing call (`conversations/team-route.ts`). Jev rows carry `account_id = "typesafe"`, `wire = "typesafe"`, the model and the tokens its `systemOne` result reports (#1831) | yes |
| `permission-review` | The review of a connector send or publish before it asks for approval | yes |
| `soul` | The fast model's first SOUL draft and the SOUL and memory proposals from folded history (`bots/soul-fast.ts`) | yes |
| `catch-up` | The catch-up summary after being away | yes |
| `skill-loop` | The skill reflection and its judge (`skills/loop.ts`) | yes |
| `vault-tidy` | The vault's calls on the fast task model (`vault/task-model.ts`): the tidy job's ingest and integrate calls (spec 0074 §5.2 and §5.3) and the search query rewrite (spec 0074 §4.6) | yes |

A Worker that runs a CLI in a terminal records its usage when it ends. A Claude Code Worker writes one row per model from the transcript's last `cost-state` line, with its cost and tokens; without a `cost-state` the tokens come from the assistant messages and the cost is `NULL`. Codex, Antigravity, and Grok Workers keep their transcript or ACP usage rows (spec [0120](0120-worker-usage-cost.md)).

## Design

### Storage

Migration 69 replaces `turn_usage` with `model_usage`:

| Column | Meaning |
| --- | --- |
| `id` | Row id, in the order the reports arrived |
| `kind` | One of the kinds above |
| `turn_id` | The turn, on rows of a turn's own requests and on its compaction summary calls. `ON DELETE SET NULL` |
| `bot_id`, `conversation_id` | The bot and the conversation the call was for. Plain text with no foreign key, so a deleted bot keeps its totals |
| `account_id`, `model`, `wire` | As in `turn_usage` |
| `input`, `cache_read`, `cache_write`, `output` | As in spec 0064: `input` counts every input token, cached ones included, and a cache count is `NULL` when the wire did not report it |
| `cost_usd` | The cost the wire reported for this row, or `NULL` |
| `team_post_id` | The team post the call was for (#1831, migration 81), or `NULL`. Turn rows copy it from `turns.team_post_id`; router calls carry it directly. Plain text, no foreign key, so a deleted post keeps its totals |
| `created_at` | When the report arrived |

`turns` also gains `team_post_id` (migration 81): the team post a turn belongs to. It is set for member deliveries, the leader's team-conversation turn, retries, resumes, and edits of a seat copy. The protocol `Turn` shape does not change.

The migration copies every `turn_usage` row. Its kind comes from the turn's trigger (`routine` → `routine`, `wake` → `check-in`, every other trigger → `chat`), and its bot and conversation come from the turn. Then it drops `turn_usage`.

A compaction row carries the `turn_id` of the turn that folded the history, so the per-turn usage in `conversation.read` counts the summary calls too. Every other background row has no `turn_id`, even when it runs inside a turn (a permission review between tool calls), so the per-turn usage of those turns and the token bench do not change. Usage still shows compaction rows under the background kinds, by `kind`.

### One way to call a model

`usage/model-usage.ts` holds `recordModelUsage` and `meteredStream`. `meteredStream` wraps `provider.stream` and stores a row for each `usage` event, with the call's kind, bot, and conversation. Every call outside a turn goes through it. The turn loop records its own rows with `recordModelUsage`, because it reads the stream through its own iterator. A test fails when any other server file calls `provider.stream`.

### SDK spend

The Claude Agent SDK reports a cost with each result. Before this spec, the cost lived in a map in memory and was lost on restart.

- The SDK provider now puts the cost on its `usage` event (`costUsd`), so the turn's row stores it. The `onSpend` callback is removed.
- A Worker on the SDK writes a `worker` row for each result, with the cost added since the previous result of its session. A result with no tokens and no cost writes nothing.
- `readSpend(db, account)` sums the rows of the account that carry a cost. Its fields keep their meaning: `input` is the uncached input, as the SDK reports it.

### Protocol

`usage.tokens` is a read method.

- Params: `{ since }`, an ISO time. The server reads it as an instant, so a time with an offset works.
- Result: `{ since, until, rows, posts? }`. `until` is the server's time. Each row sums the calls since `since` of one bot, model, and kind: `bot`, `botName`, `model` (null when the request named none), `kind`, `calls`, `input`, `output`, `cacheRead`, `cacheWrite`, `cacheInput`, `costUsd`. Rows are ordered by input plus output, largest first, at most 2,000.
- `posts` (#1831) is optional, so an older server parses as before. Each entry sums the calls of one team post: `post`, `conversation`, `text` (the post, clipped to 200 characters), `turns` (distinct member turns), `calls` (the router call and member turns), `input`, `output`, `cacheRead`, `cacheWrite`, `cacheInput`, `costUsd`. Posts are ordered by input plus output, largest first, at most 2,000. The CSV is unchanged.
- `cacheRead`, `cacheWrite`, and `costUsd` are null when no call of the row reported them. `cacheInput` is the input of the calls that reported cache counts.
- The cache hit is `cacheRead / cacheInput`. The input of a call that reported no cache counts is left out, so a wire without cache counts does not lower the hit. With no reported counts the hit is unknown.

The protocol package exports `usagePeriodStart(now, days)` (local midnight, `days - 1` days back), `cacheHitRate(row)`, `isBackgroundUsage(kind)`, and `tokenUsageCsv(result)`, so the app and the CLI give the same numbers.

`maru usage tokens [--days <n>]` prints `tokenUsageCsv` for the period that starts at local midnight `n - 1` days back. `n` defaults to 1 (today) and goes up to 366.

### CSV

One header line, then one line per row: `since`, `until`, `bot_id`, `bot_name`, `model`, `kind`, `background` (`yes` or `no`), `calls`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cache_hit_rate` (a fraction with 4 decimals), `cost_usd`. A count that was not reported is an empty cell. Lines end with CRLF. A text cell that starts with `=`, `+`, `-`, `@`, a tab, or a carriage return gets a leading `'`, so a spreadsheet does not run a bot name as a formula. A cell with a comma, a quote, or a line break is quoted.

### Desktop

Settings → Usage gets a **Tokens** section below the plan limits.

- A period switch (**Today**, **7 days**, **30 days**) and a view switch (**By bot**, **By model**, **By kind**).
- A summary line: input, output, cache read, cache write, the cache hit, and the cost when any row has one.
- A table of chat calls (`chat`, `routine`, `check-in`, `worker`) by the chosen view, largest first. Each line shows calls, input, output, cache read, cache write, and the hit. An unknown count or hit shows "—".
- A **Background calls** table below it, built the same way from the background kinds.
- A **Team posts** table below them (#1831), one row per team post: the post's text, model turns, calls, input, output, cache read, cache write, cache hit, and cost when any row has one. It is hidden when the server sends no `posts` or the period has none.
- **Export CSV** saves the period's rows with `tokenUsageCsv`, named `maru-usage-<period start date>-<days>d.csv`. The per-post rows are not in the CSV.
- A server without `usage.tokens` shows the `UpdateNeeded` notice in the section (`useServerFeature("usage.tokens")`). The plan limits above still show.
- A read that fails shows the error in the section, and the period switch tries again.

## Security and approvals

Rows hold counts, ids, model names, and cost. They hold no message text. `usage.tokens` is read-only and goes through the same caller checks as `usage.list`. The CSV is written by the app on the person's own computer. No approval path changes.

## Test plan

- Server: each kind gets its row from its call site with a fake provider (turn, compaction, route check, team routing, permission review, SOUL draft, catch-up, skill loop, SDK Worker). A deleted bot keeps its rows. The migration copies `turn_usage` rows with kinds from triggers. Only `loop/engine.ts` and `usage/model-usage.ts` call `provider.stream`.
- Server: `turns.team_post_id` and `model_usage.team_post_id` are set for member turns and both routers (#1831); `usage.tokens` sums per post, counts distinct turns, and parses with and without `posts`. A deleted post keeps its totals under its id. The migration adds the columns and index.
- Server: `usage.tokens` sums by bot, model, and kind within the period, keeps background kinds on their own rows, leaves calls without cache counts out of `cacheInput`, and matches the reported tokens and cost of a test day. SDK spend survives a restart of the daemon.
- Protocol: samples of `usage.tokens`, the period start, the hit, and the CSV (quoting, formula cells, empty cells).
- CLI: `maru usage tokens` parsing and its `since`.
- Desktop: grouping by bot, model, and kind; the summary; background rows apart; unknown hit as "—"; the CSV export; the update notice; the error line. The section is in the UI audit.
- `npm run check`.

## Open questions

1. Should the app show cost from a price list for wires that do not report it?
2. Should old rows be folded into daily totals after a year?
3. A per-bot monthly limit with a warning (#1658 item 4).
