# 0083. Team routing: skip by default, one-line reads, and cost per post

- Status: accepted
- Date: 2026-12-14
- Issue: #1831, #1832 (team plans)
- Related: specs [0018](0018-bot-first-conversations.md) (team chat), [0064](0064-team-chat-routing.md) (roles and thresholds), [0076](0076-model-call-usage.md) (model usage), [0077](0077-person-name.md) (the person's name), [0084](0084-team-plans.md) (ordered steps and one report), [ADR 0049](../adr/0049-team-post-usage-accounting.md), [ADR 0050](../adr/0050-team-plan-execution.md)

## Goal

Team routing exists to save tokens and keep each bot's context clean. A post that does not touch a member's work leaves that member alone, and a member that only needs to know about a post spends one line of context on it, not the whole post. The person can see what a team post cost.

## Decisions

| # | Topic | Decision |
| --- | --- | --- |
| a | Default role | **skip**. A member gets `read` only when the router says the post changes, contradicts, or blocks that member's current work. |
| b | Jev thresholds | `read_i` is at least **0.7** for a read row and at least **0.85** for a reader turn. The old 0.45 read threshold let too many posts into seats. The eval set (`npm run eval:team-route`) is the tuning set. |
| c | Leader | The leader's `read` list is already explicit: a member not on it is skipped. The prompt keeps "most posts have no reader". |
| d | Read row in context | One line: `[team] <author>: <gist>`. The gist is the post's text with whitespace collapsed and cut at about 120 characters. The full text stays in the seat row, one `history` search away. |
| e | Author | The person's name from `person.name` when set, else `person`. It is stored on the read row when the row is written, so a later name change does not rewrite history. |
| f | Cost per post | `turns.team_post_id` ties a member turn to its post, and `model_usage.team_post_id` ties every model call of that turn, plus the router call, to the post. `usage.tokens` returns per-post rows and Settings → Usage shows them. |

## Design

### Routing

`finish()` is unchanged in shape: answer beats work, work beats read, workers are capped at 3, readers at 2 in router order, and a decision with no answer or work fails to the next backend. The #1836 rule stays: a post that names members runs only the named members, and a reply to a member's message runs only that member; other members get no turn and at most a read row. When the decision has work, spec [0084](0084-team-plans.md) runs those workers as plan steps and the answerer reports once; the routing decision itself is unchanged.

Jev's `read_i` is now read only at 0.7 and above. A reader turn (Jev's `alert`) needs 0.85. `readJev` still ranks readers by score. The leader's `team_route` tool and prompt are unchanged, because its `read` list already contains only members whose ongoing work the post changes.

### The read row

A passive read row keeps its full text in the seat (or, for the leader, the team conversation row with `leaderReadText`). Only the model context changes:

- `toContents` renders a user row whose `team.role` is `read`, and which is not the running turn, as `[team] <author>: <gist>`.
- The gist strips a leading quoted block, collapses whitespace to one line, and keeps the first 120 characters, with `…` when cut. Empty text becomes `(no text)`.
- The author is stored on the row as `teamAuthor` when the row is written: `personNameSetting(db) ?? "person"`.
- A read row that starts the reader's own turn (an alert) is not replaced: that turn is about the post.

The row still carries `team = { conversation, post, role: "read" }`, still marks the post done when the member's next turn ends, and is still found by `history` search with its full text.

### Cost per post

Migration 81 adds:

| Table | Column | Meaning |
| --- | --- | --- |
| `turns` | `team_post_id TEXT` | The team post this turn belongs to. Set for every delivery of a team post, including the leader's turn in the team conversation, a retry, an edit of a seat copy, and a resume. Plain text, no foreign key. |
| `model_usage` | `team_post_id TEXT` | The team post the call was for. Turn rows copy it from `turns`; the leader's routing call and Jev's routing call carry it directly. Plain text, no foreign key, so a deleted post keeps its totals. |

`model_usage` gets an index on `team_post_id`.

- `recordModelUsage` sets `team_post_id` from the report's `teamPost`, or from `turns.team_post_id` when the report has a turn.
- `decideTeamRoute` passes the post id to both routers. The leader's `meteredStream` routing row carries it. Jev's `systemOne` result carries `model` and `usage`, so the server records a `routing` row with `account_id = "typesafe"`, the reported model, `wire = "typesafe"`, and the reported input/output tokens. A result with no token counts writes no row.
- `usage.tokens` gains optional `posts`: one row per post in the period with `post`, `conversation`, `text` (the post clipped to 200 characters), `turns` (distinct member turns), `calls`, `input`, `output`, `cacheRead`, `cacheWrite`, `cacheInput`, and `costUsd`. It is optional so an older server parses as before. The CSV is unchanged.
- Settings → Usage shows a **Team posts** table under the chat and background tables: post, turns, calls, tokens, cache hit, and cost. It is hidden when the server sends no `posts` or the period has none.

### Eval

`npm run eval:team-route` reports readers per post and router tokens per post from Jev's `usage`. It also reports the estimated context tokens the read rows add per post (`read tokens/post`) next to what full posts would have cost (`full read tokens/post`).

## Security and privacy

Per-post usage rows hold ids, counts, and the post text already stored in the team conversation. They add no new text and no key material. Jev's routing row stores the model name and token counts, never the key or the request. `usage.tokens` stays read-only and keeps its caller checks.

## Test plan

- Server: a Jev `read_i` of 0.6 gives no read row, 0.8 gives a read row with no turn, and 0.9 gives a reader turn. A leader `read` list still gives only the listed readers.
- Server: a read row adds exactly one line to the member's next prompt, `[team] <author>: <gist>`; a long multi-line post is collapsed and cut at 120 characters, a leading quote is dropped, and the full text is not in the prompt. The person's name is used when set.
- Server: `turns.team_post_id` is set for the leader's team turn, member answer/work/reader turns, retry, edit, and resume. `model_usage.team_post_id` is set for those turns and for both routers' calls.
- Server: `usage.tokens` sums calls per post, counts distinct turns, keeps a deleted post's totals under its id, and parses with and without `posts`.
- Protocol: `posts` is optional and the CSV is unchanged.
- Desktop: the Team posts table renders turns, calls, tokens, cache hit, and cost, and hides when `posts` is absent or empty.
- `npm run eval:team-route` reports readers and tokens per post.
- `npm run check`.

## Open questions

1. The thresholds were set without a live TypeSafe key in the implementation environment. Re-run `npm run eval:team-route` with a key and adjust 0.7/0.85 if the labelled set says so. The constants live in `team-route.ts`.
