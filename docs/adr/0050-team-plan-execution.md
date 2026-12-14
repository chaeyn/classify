# 0050. Team plans run on the server, with results passed between seats

- Status: accepted
- Date: 2026-12-14
- Issue: #1832
- Related: specs [0064](../specs/0064-team-chat-routing.md), [0083](../specs/0083-team-routing-skip-by-default.md), [0084](../specs/0084-team-plans.md), [ADR 0049](0049-team-post-usage-accounting.md)

## Context

A team post could give work to up to three members, but every worker started at once and wrote its own report into the team thread. The person read several reports, and a later worker could not use an earlier worker's result without reading that worker's seat. The routing decision already lives on the server, and each member's team turns already run in a private seat (spec 0018), so the server can sequence work without merging contexts.

## Decision

The server owns a plan for a post. The plan is stored on the post as `data.teamPlan`, not in a new table, because it is a property of the post and must travel with the existing `message` event to every paired app. `turns.plan_step` names the step a turn runs, and `turns.needs_input` records that a turn ended on a choice, approval, secret, or hand-off card (migration 82).

`decideTeamRoute` builds the plan from the router's `work` picks. Jev answers one extra `after_i` choice per member in the routing call it already makes; a confident acyclic order needs no second model call. When Jev is absent, unsure, or cannot express the work, the leader calls a `team_plan` tool with `{ steps: [{ bot, task, after }] }`. A failed plan falls back to one parallel step per worker.

A step runs in the member's seat. Its input is the post, its task, and the final answers and attachments of the steps it waits on. The server never copies another seat's transcript into it. A step's final answer is stored in its own seat with a `planStep` marker, which the team thread merge hides, and the plan records the result. When every step is done, one `wake` turn gives the answerer the post and all results and writes the single reply. A blocked step pauses the plan and the leader asks once; the person's next post resumes it.

`team_plan` is a model tool, not a protocol method. `teamPlan` and `planStep` are optional message fields, so older apps ignore them and no feature gate or `minServer` change is needed.

## Consequences

- One post can run parallel and ordered work with one report. Workers stay quiet in the thread but keep their full work in their seats.
- The plan is message data, so a plan update is a normal `message` event. There is no plan table, no new method, and no new event kind.
- A plan step is a normal turn, so queueing, stop, retry, usage, and approvals keep working. `team_post_id` ties step and report usage to the post, as ADR 0049 does for other turns.
- `needs_input` is a turn fact, not a plan fact, so other features can use it later. It is set only by `endTurnWithChoice`, which covers choice, approval, secret, and hand-off cards.
- The leader's `team_plan` call is a second model call only on the fallback path. Jev's order questions add tokens to the existing routing call.
- The team thread merge must keep skipping `planStep` rows. A future change that shows worker answers in the thread must preserve the one-report rule.
