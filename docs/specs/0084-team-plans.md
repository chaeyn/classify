# 0084. Team plans: several tasks, an order, and one report

- Status: accepted
- Date: 2026-12-14
- Issue: #1832
- Related: specs [0018](0018-bot-first-conversations.md) (team chat and seats), [0064](0064-team-chat-routing.md) (roles and the #1836 addressed rule), [0083](0083-team-routing-skip-by-default.md) (skip by default and per-post usage), [0048](0048-joint-update.md) (features), [ADR 0050](../adr/0050-team-plan-execution.md)
- Updated by: spec [0092](0092-team-answerer-scope.md) (answerer assignment row at send, answerer asks when a step blocks, answer-only resume, attribution)

## Goal

One team post can give work to several members, some of it in order, and the person reads one report instead of one report per worker. A member's work still shows while it runs, and a member never reads another member's transcript.

## Decisions

| # | Topic | Decision |
| --- | --- | --- |
| a | When a plan exists | The router gives at least one member `work`. The workers become steps. A post with only `answer` and `read` keeps the behavior of specs 0064 and 0083. |
| b | Who reports | The single `answer` member when there is one, else the leader. The report turn runs after every step ends. |
| c | Order from Jev | One `systemOne` call asks, for every member, `after_i`: "Must <bot> wait for another member's result before starting?" over the other members plus `none`. A choice of another worker is an edge. Confidence below **0.6**, an edge to a non-worker, or a cycle falls back to the leader. |
| d | Leader plan | When Jev is absent, unsure, cyclic, or cannot express the work (more than 3 workers), and when the leader is the router, the leader calls `team_plan { steps: [{ bot, task, after: [index] }] }`. It may use a bot more than once and up to 6 steps. A failed or invalid plan falls back to one parallel step per worker, capped at 3. |
| e | Step input | The post, the step's task when the leader supplied one, and the final answers and attached files of the steps it waits on. Never another member's transcript or seat. |
| f | Quiet workers | A step's final answer is stored in its seat with `planStep`, so tapping the step opens the work, but it is not a reply in the team thread and raises no notification. |
| g | One report | When every step is `done`, the answerer gets one `wake` turn with the post and all step results. It writes the only reply and the only notification. |
| h | Blocked | A step that errors, stops, or ends on a choice/approval card sets the plan `paused`, marks the step `blocked`, and the leader asks one question in the team conversation. The person's next post resumes the plan; the answer is added to the blocked step's input. |
| i | Editing | While a plan is active, `stop` stops its running steps. `use <bot> instead of <bot>` moves waiting or blocked steps to another member and resumes the plan. |
| j | Card | The post carries `teamPlan`: answerer, source (`jev`, `leader`, `fallback`), state, and steps with `waiting`, `running`, `done`, or `blocked`. The app draws one compact card under the post when the plan has two or more steps, or its only step is `blocked`. |

## Design

### Routing and the plan

`decideTeamRoute` still returns `{ backend, roles }`. When `picked.work` has a live member, `planFor` builds a plan:

- workers are the unique `work` members, in router order, at most 3 for Jev. A post that names members or replies to a member only lets those addressed members work, so the #1836 rule is unchanged;
- the answerer is the one `answer` member, or the leader when there is none or several;
- a plan with no workers is not built, so a normal answer or a multi-mention answer is unchanged.

For Jev, `after_i` is asked for every member in the same `systemOne` call as `answerer`, `work_i`, and `read_i`. `readJev` records the chosen member and its probability for each `after_i`. `jevOrder` uses those choices only for the plan's workers:

- `none`, or a missing `after_i` from an older client, means no dependency;
- a choice of a worker is an `after` edge;
- a probability below 0.6, a choice of a non-worker, a self edge, or a cycle returns no order and the leader plans instead.

`askLeaderPlan` is a separate `meteredStream` call to the leader's first usable model with one tool, `team_plan`. The prompt lists the members it may assign, the recent thread, and the post. `parsePlanSteps` accepts 1–6 steps, a non-empty `task`, `after` indices that point at earlier steps, and no cycle. The same bot may appear more than once. An invalid call falls back to parallel steps.

### Storage

Migration 82 adds:

| Table | Column | Meaning |
| --- | --- | --- |
| `turns` | `plan_step TEXT` | The `teamPlan` step this turn runs. Null for a normal turn. |
| `turns` | `needs_input INTEGER NOT NULL DEFAULT 0` | Set when the turn ended on a choice, approval, secret, or hand-off card. |

`turns_team_post` and `turns_plan_step` index the new lookups. The plan itself lives on the post's `data.teamPlan`, so the existing message event updates the card on every device:

```text
teamPlan: {
  answerer: bot,
  state: "running" | "paused" | "done" | "stopped",
  source: "jev" | "leader" | "fallback",
  steps: [{
    id, bot, task, after: [stepId],
    state: "waiting" | "running" | "done" | "blocked",
    result?, attachments?, turn?, conversation?, message?, error?, resume?
  }],
  reportTurn?, reportMessage?, askTurn?, asked?
}
```

`teamRoute` stays the routing record. `done` also gains each step's bot when its step ends, so older clients still see who worked.

### Seats and models

`team.create` and `team.update` create a seat conversation (`kind = 'seat'`, `team_id`) for every member immediately, including newly added members and teams that predate seats. Migration 96 backfills seats for existing team members. `seatOf` still creates a seat lazily when one is missing. Edits to a team append one conversation event even when seats are added.

`conversation.settings` on the team conversation sets the leader's team-turn model and effort; on a member's seat conversation it sets that member's seat-turn model and effort. The member's 1:1 main conversation keeps its own settings. Turns resolve their model with `resolveTurn` from the conversation they run in: a leader team turn runs on the team conversation, and a member seat turn runs on the seat conversation. `bot.list` exposes each seat's stored `model` and `effort` on its `TeamSeat` so the desktop can read and edit them.

### Running a plan

`sendConversation` stores the post with `teamPlan` and starts the root steps (no `after`). It does not start an answer turn for a plan: the answerer reports later. Passive reads and reader turns still run for members that are not steps.

A step turn is a normal turn in the member's seat with `team = { conversation, post, role: "work" }`, `team_post_id`, and `plan_step`. `startStep` writes a user row whose text is the task (when present), the post, and `Results from earlier steps:` with each dependency's final answer, then attaches the post's files and the dependencies' files. It never reads another seat.

`endTurn` emits a `FinishedTurn` after the turn row is written. `team-plan.ts` listens:

- `done` with no `needs_input`: store `turns.answer` and the turn's file attachments on the step, mark it `done`, mark the post `done` for that bot, and start every waiting step whose `after` is all `done`;
- `error`, `stopped`, `interrupted`, or `needs_input`: mark the step `blocked`, pause the plan, and start one leader `wake` turn in the team conversation that asks the person to unblock it. A second blocked step while paused does not ask again;
- the report turn: mark the plan `done` and record `reportMessage`.

`writeEndRow` writes a plan step's final answer as an assistant row with `planStep` and `unread: false`. The team thread merge skips `planStep` rows, while the seat keeps the work for "open this step". The row is not a notification.

### One report

When the last step is `done`, `startReport` starts one `wake` turn for the answerer. The leader reports in the team conversation; any other answerer reports in its seat. The prompt is the post plus every step's final answer. The turn carries `team_post_id`, so its usage and `done` stay with the post. When steps attached files, a hidden `planInput` user row on the report turn carries them into the answerer's context; the team thread merge hides that row. The turn writes the only assistant reply and the only notice.

### Pause and resume

`findActivePlan` finds the newest `running` or `paused` plan for a team. While paused, the next unmentioned `conversation.send` to the team (or a reply to the paused plan's prompt) is stored as a normal post and is not routed. `resumePlan` sets blocked steps back to `waiting`, appends the post text to their `resume`, and starts them. Their next input ends with `The person's answer:`. An explicit `@mention` (or a reply to a message outside the paused plan) takes priority, routes normally to the addressed member, and leaves the plan paused.

While a plan is active, `stop` sets the plan `stopped` and aborts its running steps. `use <bot> instead of <bot>` moves waiting and blocked steps to the named member, resets blocked steps, and starts what is ready. Both commands are recognized only as the whole post.

### What the person sees

The post's `teamPlan` renders one card when the plan has two or more steps, or its only step is `blocked` (a one-step plan is already shown by the Worker activity row): a "Plan" label and one row per step with the bot's name and state. Activating a row opens that member's seat. Worker activity rows still show running turns, and the card shows `done` or `blocked` after. No routing row or read receipts change (spec 0064).

## Security and privacy

A step reads its own seat plus the post and the explicit results of its dependencies. It never reads another member's seat, so memories and transcripts stay separate. The plan stores the same text and attachments already in the team conversation. `team_plan` is a model tool, not a new protocol method, and adds no feature gate. Leader planning and reporting use the leader's own model account and the existing `routing` usage rows.

## Test plan

- Server: Jev `after_i` orders two workers, starts independent workers in parallel, and one leader report includes both results. Worker replies carry `planStep` and are absent from the team conversation.
- Server: a dependent step's prompt has the post and its dependency's final answer, not the dependency's task text or transcript. Files attached by a step are attached to the next step.
- Server: a cycle, a low-confidence `after_i`, or more than 3 workers falls back to `team_plan`; a leader plan can use one bot twice and up to 6 steps. An invalid plan falls back to parallel steps.
- Server: a failed step pauses the plan and the leader asks once. The person's next post resumes the same step with the answer, and the plan finishes with one report.
- Server: `stop` and `use <bot> instead of <bot>` change the active plan.
- Server: `team.create` and `team.update` create seats for every member, migration 96 backfills missing seats, and the team, seat, and member main turns resolve models from their own conversations.
- Server: `turns.plan_step`, `turns.needs_input`, and migration 82.
- Desktop: the plan card renders waiting, running, done, and blocked, opens a step's seat, and `mergeTeamThread` hides `planStep` replies.
- `npm run check`.

## Open questions

1. The 0.6 order threshold was set without a live TypeSafe key in the implementation environment. Re-run `npm run eval:team-route` with a key and tune it with the labelled set.
2. A leader plan can express conditions only as separate steps. A condition that depends on a result's content is left to the leader's report, not to a branch in the plan.
