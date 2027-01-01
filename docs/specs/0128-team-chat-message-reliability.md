# 0128. Team chat message reliability: mentions, paused plans, cancel, and unhandled turns

- Status: accepted
- Date: 2026-12-29
- Issues: [#2623](https://github.com/chaeyn/classify/issues/2623) (protocol, server, CLI), [#2624](https://github.com/chaeyn/classify/issues/2624) (desktop UI)
- Related: spec [0084](0084-team-plans.md) (team plans), spec [0092](0092-team-answerer-scope.md) (answerer scope), spec [0064](0064-team-chat-routing.md) (roles and the addressed rule), #2617 / PR #2618 (explicit mention precedence)

## Problem

Several paths can leave a person's team chat message unanswered or deliver it to the wrong place:

- When an earlier team plan is `paused`, the plan captures the next unquoted message in the team no matter how old it is or whether it carries new attachments. A stale paused plan can keep intercepting unrelated topics.
- A paused plan has no direct cancel action from the composer; the person has to type `stop` as a post.
- When a member's answer turn for a team post ends `failed` or `stopped`, or the member ends by saying the request is outside its scope without handing it off, the post is left unhandled and the leader is never notified to recover it.

The explicit `@mention` and unrelated-reply precedence part of this problem was already fixed in #2617 (PR #2618): an explicit `@mention` or a reply to a message outside the paused plan routes normally and leaves the plan paused, and an explicit mention of a choice card's author is no longer overridden by option matching. This spec records that behavior and adds the remaining three parts.

## Decisions

Approved by chaeyn on 2026-12-29:

1. Explicit `@mention` is the highest priority, and a reply to an unrelated message is not captured by a paused plan (landed in #2617 / PR #2618).
2. A paused plan resumes only for a direct reply to its question or a follow-up within a short validity window. A new attachment or elapsed time expires the plan automatically, and the post then routes normally.
3. When a member bot's turn ends `failed`/`stopped` or ends out of scope, the server sends an unhandled notice to the team leader so it can recover the post.
4. In the desktop team chat, while a paused plan is open, show a waiting banner and a cancel button above the composer.

## Goal

Every team post either reaches the member who should handle it or is explicitly recovered by the leader. A paused plan cannot hijack new topics or new files, cannot stay active forever, and can be cancelled from the composer. Mentioning a bot or replying to another message always wins over a paused plan.

## Scope and non-goals

In scope:

- Protocol optional `pausedAt` on `teamPlan` and the `team.plan.cancel` method.
- Server paused-plan resume gate, automatic expiry (time and attachments), expiry scheduler job, and cancel handler.
- Server detection of failed, stopped, and out-of-scope member answer turns and one recovery wake turn for the team leader.
- Desktop team chat banner above the composer with localized text and a cancel button gated by the new method feature.
- Tests for server, protocol, and desktop.

Out of scope:

- Changing routing for posts that are not paused-plan resumes beyond the #2618 rules.
- Changing the `stop` text command or the team plan card in the thread.
- Mobile UI.
- Editing which member answers a valid post or adding new routing signals to Jev.

## Design

### Priority order while a plan is paused

In `apps/server/src/conversations/team-route.ts` (`sendPost`), when a team conversation has an active `paused` plan, evaluate in this order:

1. Whole-post commands `stop` and `use <bot> instead of <bot>` keep their current behavior.
2. An explicit `@mention` (`facts.named.length > 0`) routes normally to the mentioned member and leaves the paused plan untouched while it is still valid. In `adjustRoute`, an explicit `@mention` also skips implicit choice-card rerouting (from #2618).
3. A `replyTo` targeting a message outside the paused plan routes normally to the replied member and leaves the valid paused plan untouched (from #2618).
4. A new post carrying attachments expires the paused plan and then routes normally.
5. A paused plan without `pausedAt`, or with `now - pausedAt` beyond the validity window, expires and then routes normally.
6. A direct reply to the paused plan's question (a reply to the plan post, the ask turn's message, or a blocked step's turn) or an unquoted follow-up in the team conversation resumes the plan as before.
7. Any other reply routes normally and leaves a valid paused plan paused.

### Paused plan data and expiry

Protocol: add an optional `pausedAt` timestamp to `teamPlan` in `packages/protocol/src/model.ts`. The server sets it when `blockStep` transitions a plan to `paused`, and clears it on resume, replace, stop, and expiry. A second blocked step while the plan is already paused keeps the first `pausedAt` so repeated blockers cannot extend the window indefinitely. Older clients ignore the field; plans paused before this change have no `pausedAt` and are treated as expired on the next post.

Validity window: `TEAM_PLAN_PAUSED_TTL_MS = 600_000` (10 minutes) from `pausedAt`. It is a server constant, not a setting.

Auto-expiry marks the plan `stopped` with the same cancellation semantics as `stopPlan` (running step turns are withdrawn, blocked steps keep their state) and emits the hub update so clients redraw the plan card and banner. Auto-expiry happens in two places:

- lazily in `sendPost` before the resume check, so a post never gets captured by an expired plan;
- through a scheduler job `teamPlanExpiryJob` registered beside `routeExpiryJob` in `apps/server/src/daemon/serve.ts`, which tracks paused plans and expires them at `pausedAt + TTL` even when no new post arrives. Its `next()` returns the earliest deadline and its `run()` expires only plans whose deadline has passed.

### Cancel from the composer

Add protocol method `team.plan.cancel` with params `{ post: id, key }` and empty result. `post` is the plan post in the team conversation. The server resolves its latest `running` or `paused` team plan, validates that the post belongs to a team conversation and the caller can access it, cancels it with the same semantics as `stopPlan`, flushes the hub, and returns empty. Repeating the call after the plan is stopped succeeds without changing anything. The method name is exposed as a feature automatically, so the desktop can detect an older server.

The existing whole-post `stop` command keeps working unchanged.

### Unhandled member turn recovery

Detection applies to a member's answer turn for a team post: a turn in a team or seat conversation with `team_post_id` set, `plan_step` null, role `answer` or null, trigger `user`, and a member other than the team leader. Plan steps are excluded because `team-plan.ts` already blocks the step and asks the person. A `needs_input` turn is excluded because a card or question is already shown.

The leader is notified in both of these cases:

- the turn ends `error`, `stopped`, or `interrupted` without a handoff (`handedOffTurn` false); or
- the turn ends `done` and its final answer starts with the structured marker `[out-of-scope]` (case-insensitive) without a handoff.

Out-of-scope path: extend the team answer note in `apps/server/src/loop/context.ts` (`TEAM_ANSWER_NOTE`) so a member that finds the post outside its SOUL In scope first tries `classify team handoff <bot>` for the owner. When no handoff is made, it ends with one line that starts with `[out-of-scope]` and names the owner when one is known. The server treats that line as internal: it keeps the text on the turn and does not show the marker line as a member reply in the team thread, so the leader's recovery reply is the visible answer.

For an automatically routed team post, the server first tries an immediate handoff instead of waking the leader. A post is automatically routed when the route log has no named member, no quoted member, no member-authored comment, and no reroute, handoff, or re-mention correction. The server reads the live team members named in the `[out-of-scope]` line and keeps the eligible ones: not the answering bot, not a member with an `answer` or `work` role on the post, and not a member that already had the post. With exactly one eligible member, the post moves at once through the same team handoff path: the original post text, quoted message, attachments, comments, recent team thread, and other members' work roles are kept, the old answerer becomes a reader, no card, countdown, or leader wake is created, and the route log records a `handoff` correction from the old answerer. With no single eligible member (no name, several names, a self-only name, or a member that already had the post), or with explicit addressing or a manual reroute or handoff, classification returns to the leader with the existing recovery wake. The leader's own out-of-scope answer can hand off the same way; it does not wake itself. A post already moved to another answerer before the stale out-of-scope answer finishes is left alone with no second handoff or turn.

Recovery flow:

- Start one leader `wake` turn in the team conversation with `team: { conversation, post }` and `team_post_id` set. The prompt states that a team post was not handled, includes the post text, the routed member's name, and the reason (the failure or stop text, or the out-of-scope line), and instructs the leader to recover the post by answering it or rerouting it to the right member, writing one reply, and not repeating work already done. The reply is posted once in the team thread through the existing wake path and its usage stays on the post.
- Record an internal recovery field on the post message data (for example `teamRecovery: { turn, bot, reason, wakeTurn }`). At most one recovery notice is sent per post; a later member turn, a leader wake failure, or a rerouted post does not send another.
- Skip recovery when the answering bot is the leader, the turn handed off, the post already has a recovery record, or another member already replied to the post after the failed turn. An out-of-scope automatic post can still hand off from the leader to an eligible named member; the leader never starts a recovery wake for itself.

No new model tool is added. The leader recovers with its existing capabilities, including `team_plan` and reroute.

### Desktop team chat banner

In the desktop team chat conversation view, derive the active plan from the newest transcript message whose `teamPlan.state` is `running` or `paused`, matching the server's `findActivePlan`. When that plan is `paused`, render a compact banner directly above the composer, below the message queue and terminal wait notice. The banner does not appear in 1:1 chats or member seat views.

- Text is localized in English and Korean (for example `Plan paused` / `계획이 답변을 기다리는 중`, with a hint to answer the question above or cancel) and the button reads `Cancel plan` / `계획 취소`. All strings go in `apps/desktop/src/shared/i18n/messages/chat.ts`.
- The cancel button calls a new desktop main-process API `cancelTeamPlan(postId)`, which calls `team.plan.cancel` with `{ post: postId, key: newId() }`. Gate the button with `useServerFeature('team.plan.cancel')`: on an older server the banner may still show as information, but the cancel button is hidden. Disable the button while the call is pending. On failure keep the banner and show the existing error toast or inline error.
- The banner state is derived only from transcript data, not local state. Server plan updates clear the banner when the plan resumes, finishes, is stopped, or auto-expires.
- Use existing design tokens; support light and dark themes, forced colors, and reduced motion. The banner is a labelled region or status, the button has an accessible name, and appearing must not steal focus or be announced repeatedly.

## Security and approvals

- `pausedAt` is server-set; incoming client values are ignored. The validity window and expiry are server decisions, so an old client cannot keep a stale paused plan alive.
- `team.plan.cancel` checks the post belongs to a team conversation the caller can access before cancelling; it grants no new ability beyond the existing `stop` post command.
- The leader recovery wake turn uses the leader's normal team wake permissions and existing routing usage accounting. Its prompt treats the post and the failed member's text as untrusted data, clipped to the same bounds as other team prompts.
- No approval, tool permission, or feature gate behavior changes. Missing `team.plan.cancel` is reported through the existing feature list.

## Compatibility

- `pausedAt` is optional: older desktop and mobile clients ignore it, and an older server omits it. Plans paused by an older server have no `pausedAt`, so after an upgrade they expire at the next post instead of capturing it.
- The desktop cancel button requires the new method; a missing feature hides the button and leaves the banner informational.
- The `[out-of-scope]` marker is visible only to the server and turns; older clients see the leader's recovery reply as a normal message.
- The `stop` command and plan card rendering are unchanged.

## Test plan

Server and protocol:

- Protocol: `teamPlan` accepts optional `pausedAt` and omits it when absent; `team.plan.cancel` params and empty result validate.
- Paused plan: an unquoted follow-up within TTL resumes; a direct reply to the ask message or blocked step turn resumes; a direct reply after TTL expires the plan and routes normally; a new attachment expires the plan and routes normally; a missing `pausedAt` is expired; a second blocked step keeps the first `pausedAt`; explicit `@mention` and unrelated reply still route normally and leave a valid paused plan paused (#2618 regression); the expiry scheduler job expires at the deadline and not before.
- Cancel: `team.plan.cancel` stops a paused or running plan, withdraws running turns, is idempotent, and rejects unknown posts and non-team conversations.
- Recovery: error, stopped, interrupted, and `[out-of-scope]` member answer turns wake the leader in the team conversation and its reply posts once; no notice for a leader's own answer, a handed-off turn, a plan step, a `needs_input` turn, an already recovered post, or a post answered by another member afterward; the marker text is not shown as a member reply.
- Automatic out-of-scope handoff: an automatically routed post whose answerer ends with `[out-of-scope]` naming one eligible member moves to that member at once with the original text, quote, attachments, comments, thread, and work roles, records one `handoff` correction, hides the marker, and creates no leader recovery wake; the leader's own out-of-scope automatic answer hands off the same way.
- Out-of-scope fallback: no name, several eligible names, a self-only name, or a name that already had the post wakes the leader once; explicit mentions, replies, member comments, and manual reroutes or handoffs are not auto handed; a race that already changed the answerer skips the stale marker without another handoff or turn, and repeated recovery cannot deliver the post twice.
- Existing server typecheck, lint, and tests.

Desktop:

- Banner appears for the newest paused active plan and not for running, done, stopped, or expired plans; absent in 1:1 chats and seat views; absent when a newer active plan shadows an older paused one.
- Banner clears when the transcript plan state becomes running, done, or stopped.
- Cancel calls `cancelTeamPlan` once, disables while pending, keeps the banner on error, and hides the button when `team.plan.cancel` is missing.
- English and Korean strings, accessibility labels, focus behavior, and reduced motion.
