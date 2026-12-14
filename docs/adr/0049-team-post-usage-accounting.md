# 0049. Attribute model usage to a team post

- Status: accepted
- Date: 2026-12-14
- Issue: #1831
- Related: spec [0083](../specs/0083-team-routing-skip-by-default.md), [0076](../specs/0076-model-call-usage.md), [0064](../specs/0064-team-chat-routing.md), [ADR 0037](0037-meter-every-model-call.md)

## Context

A team post can start a router call and several member turns. `model_usage` (ADR 0037, spec 0076) records each call by kind, bot, conversation, and turn, but a member turn's conversation is its seat, and the leader's routing call has no turn. There is no way to answer "what did this post cost?" from the stored rows. Issue #1831 also makes a read row a one-line gist, which needs to be measured per post.

A team post already has a stable id: the user message id in the team conversation. Every delivery carries it in `team = { conversation, post, role }`, and the leader's answer turn is the turn of the team conversation's user message.

## Decision

1. **Add `turns.team_post_id`** (migration 81). Every turn started by a team post records the post id: member deliveries from the team tag, the leader's team-conversation turn from the delivery's post, retries and resumes from the source turn, and an edit of a seat copy from the edited row's team tag. It is plain text with no foreign key.
2. **Add `model_usage.team_post_id`** (migration 81) and an index. `recordModelUsage` fills it from the report's explicit `teamPost` (the router calls) or from `turns.team_post_id` when the report belongs to a turn. It is plain text with no foreign key, like `bot_id` and `conversation_id`, so a deleted post keeps its totals.
3. **Record both routers.** The leader's routing call passes the post id to `meteredStream`. Jev's `systemOne` result reports `model` and token usage, so the server writes a `routing` row with `account_id = "typesafe"`, `wire = "typesafe"`, the reported model and tokens, and the post id. No key or request text is stored.
4. **Read per post in `usage.tokens`.** The result gains optional `posts`, grouped by `model_usage.team_post_id`. A post row has the post id, team conversation, a clipped text, distinct turns, calls, token sums, cache counts, and cost. The field is optional so an older server parses unchanged, and the CSV format does not change.

## Consequences

- One migration, no backfill. Rows written before migration 81 have `team_post_id` NULL and do not appear in the per-post table; their totals by bot, model, and kind are unchanged.
- `turns` grows a nullable column. The protocol `Turn` shape does not change, so older apps are unaffected.
- Per-post totals include the leader's routing call, Jev's routing call, member turns, and the compaction calls of those turns. Permission review and other background calls without a turn stay out of a post's total, as they stay out of a turn's total.
- `readTokenUsage` groups by post with a `LEFT JOIN messages` for the post text. A deleted post still has a row, with empty text and a null conversation.
- Issue #1832 (ordered multi-step plans) can use `turns.team_post_id` to attribute each step's turns and tokens to the same post.
