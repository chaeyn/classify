# 0104. Team routing sees each member's current work and last message

- Status: proposed
- Issue: #2210
- Related: specs [0064](0064-team-chat-routing.md) (team routing), [0084](0084-team-plans.md) (team plans), [0092](0092-team-answerer-scope.md) (answerer scope), [0094](0094-team-route-log.md) (route log), [0102](0102-team-routing-corrections.md) (routing rules and corrections), [0055](0055-bot-soul-and-handoff.md) (SOUL scope)

## Goal

A team post that follows up on what a member is doing or just said goes to that member, not to the leader. The router sees enough current context to pick the member whose work or last message the post continues, while named members, a quoted reply, and learned routing rules still decide first.

## What the router sees today

`routeInput` in `apps/server/src/conversations/team-route.ts` sends:

- each member's `id`, `name`, and `scope`: `soulScope` output clipped to 600 characters. `soulScope` includes Role, In scope, Ongoing work, and Out of scope, so ongoing work is mixed into the scope clip and is not redacted.
- the last 12 team thread lines (team conversation and answer-role seat replies) clipped to 300 characters each, with no per-member timestamp.
- no running turn or Worker for any member, and no per-member tail of that member's newest assistant message.

## Scope

| In | Out |
| --- | --- |
| Per-member current work and last message in `TeamRouteInput` | Tuning Jev thresholds |
| Jev state and question text, and the leader prompt, that use the new fields | Desktop UI changes |
| Optional route-log context fields for the new member data | New protocol method or feature gate |
| Private redaction and per-member caps | Reading member transcripts or tool output |
| `bench:tokens --runs 5 --scenario team` routing-call input measurement | Changing the member turn prompt |

## Decisions

| # | Topic | Decision |
| --- | --- | --- |
| a | Current work | For each member, `currentWork` is the member's `ongoing-work` SOUL section plus active runs: up to 2 newest runs, from Workers with status `queued`, `running`, `waiting`, `blocked`, or `needs-input`, and turns with `status = 'running'` and `queued = 0`. A Worker line has its title and status text (`activity`, else `progress`, else empty). A turn line has its trigger title and `status_text`, else "running". Lines are joined with `"; "` and clipped. |
| b | Last message | For each member, `lastMessage` is the tail of that member's newest assistant message in the team conversation or its seat, in `{ text, ago }`. Text is whitespace-collapsed and clipped to the last 200 characters; `ago` is a short relative age from `host.now()`. |
| c | Scope split | The team router builds `scope` from Role, In scope, and Out of scope only, so ongoing work appears once under current work. Other `soulScope` callers keep their current output. |
| d | No block when idle | A member with no ongoing work, no active run, and no assistant message has no `currentWork` or `lastMessage` field. The leader prompt adds lines only for members that have them. |
| e | Caps | Per member: ongoing work 200 characters, each Worker title 60 characters, each run status text 100 characters, at most 2 runs, joined current work at most 480 characters, and last-message tail at most 200 characters. |
| f | Redaction | Ongoing work, Worker status text, turn status text, and the last message are passed through `redactStoredText` and clipped. Only assistant message text is read; step rows, tool output, and attachments are never read. |
| g | Jev | `jevState` member entries gain optional `currentWork` and `lastMessage`. When any member has either field, the `answerer` question appends a sentence to use them for the member a follow-up continues, with named members, a quoted reply, and routing rules first. An idle team gets the same state and question text as before. |
| h | Leader | The leader system prompt says a follow-up goes to the member whose current work or last message it continues, and that named members, a quoted reply, and routing rules come first. `leaderPrompt` renders `Current work: ...` and `Last message (<ago>): ...` indented under that member, only when present. |
| i | Precedence | Named members, then a quoted reply, then learned routing rules (#2164), then current work and last message. The first three keep their existing enforcement in `finish` and prompt text. |
| j | Route log | `teamRouteLogContext.members` gains optional `currentWork` and `lastMessage`, so old rows parse and new rows keep the exact router input. No migration. |

## Design

`RouteMember` in `team-route.ts` gains `currentWork?: string` and `lastMessage?: { text: string; ago: string }`. A helper reads them in `routeInput`:

- from the bot's `SOUL.md` `ongoing-work` section, redacted and clipped;
- from `workers` and `turns` joined through `conversations.bot_id`, most recent first, capped at two runs;
- from the newest `messages` row with `kind = 'assistant'`, `author_bot_id = member`, `replaced_by IS NULL`, in the team conversation or a seat of that team.

`jevState` copies the optional fields onto each member entry. `jevQuestions` appends this sentence to the `answerer` instructions when any member has activity: `" Use currentWork and lastMessage to pick the member whose work or last message a post continues; named members, a quoted reply and routing rules win in that order."`

`leaderPrompt` keeps the member line and indented scope, then appends an indented `Current work: <currentWork>` line and a `Last message (<ago>): <text>` line when present. `LEADER_SYSTEM` adds the follow-up wording and a precedence sentence without shifting the existing routing-rules line.

`soul.ts` gets an optional `includeOngoing` argument on `soulScope` (default true). `team-route.ts` passes false and reads `ongoing-work` through the current-work helper.

Protocol `teamRouteLogContext.members` gets optional `currentWork` (text) and `lastMessage` (`{ text, ago }`), both optional for older stored rows.

## Security and privacy

The routing call already sends member scopes, the post, and the recent thread to Jev (with a TypeSafe key) or the leader's model. The new fields stay within those same destinations and add only clipped, redacted text already stored on the server: SOUL ongoing work, active turn/Worker status lines, and the tail of a member's own assistant reply in that team. Secrets become `[redacted]` through `redactStoredText`; tool rows, step results, and attachments are not read. The seed never holds keys or tool output, and the route log keeps the same clipped fields as the input.

## Measurement

`bench:tokens` records the fake model's `team_route` requests and reports their input tokens, total and per team post. The before/after comparison uses `npm run bench:tokens -- --runs 5 --scenario team`.

Measured 2026-12-17 at the commit before the router change and after it, 5 runs per wire, scenario `team` (4 team posts, 4 routing calls per run). The same numbers held on all five wires (agent, chat, responses, subscription, antigravity); codex was skipped because no codex binary is on PATH.

| Routing call input | Before per post | After per post | Added |
| --- | ---: | ---: | ---: |
| agent | 920 | 958 | +38 |
| chat | 920 | 958 | +38 |
| responses | 922 | 960 | +38 |
| subscription | 924 | 962 | +38 |
| antigravity | 923 | 961 | +38 |

Added router tokens per post: **38** (about 152 per four-post scenario). This scenario has no `ongoing-work` and only the most recent member reply is present when a later post routes; the per-member caps bound the largest case.

## Test plan

- Server: a short follow-up to a member with a recent last message routes to that member, not the leader, in both the Jev and leader backends.
- Server: a follow-up matching a member's ongoing work or running Worker routes to that member, and the Worker title and status text appear in the router input.
- Server: a named member and a quoted reply still beat current work and last message and learned rules.
- Server: an idle member with no ongoing work, runs, or message has no activity field and no extra prompt lines.
- Server: secrets in ongoing work or status text and step/tool rows never appear in the router input; caps hold on long text.
- Server: route log rows include the optional fields and old rows without them still parse; `soulScope` keeps ongoing work by default and drops it with the team-router option.
- Bench: `bench:tokens --scenario team` reports routing request input before and after; existing routing eval cases score no worse.
- `npm run check`.
