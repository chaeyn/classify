# 0092. Team chat: inside-scope answers, one answerer voice, seat context, one delivery

- Status: accepted
- Date: 2026-12-15
- Issue: #2002, #2499 (choice selections and specialist work requests), #2548 (follow-ups keep the thread answerer)
- Related: specs [0064](0064-team-chat-routing.md), [0083](0083-team-routing-skip-by-default.md), [0084](0084-team-plans.md), [0055](0055-bot-soul-and-handoff.md)

## Goal

A team post that lands on one member works without an unnecessary answer/work split, and the person hears one voice: the answerer. The answerer understands the team thread and names the worker, and no member receives the same post twice or loses a running turn to a repeat delivery.

## Decisions

| # | Topic | Decision |
| --- | --- | --- |
| a | No split inside scope | When the answerer's SOUL Role/In scope covers the requested task, the answerer does the work too. Work goes to another member only when the task is outside the answerer's scope or the post names that member. Jev asks `own_i` per member ("Does the latest post ask only for work inside this member's own SOUL In scope?") and folds work into the answerer at 0.7 or above. The leader tool `team_route` gains `answererInScope`; the leader prompt states the same rule. |
| b | Only the answerer speaks | Seat messages from turns whose team role is `work` or `read` do not join the team thread. A blocked step wakes the answerer, not the leader, and in the answerer's seat when the answerer is not the leader. The leader's team-conversation wake is used only when the leader is the answerer. |
| c | Answerer delivered at once | When a plan starts, the answerer gets a passive seat row with the post, the worker assignments (`<worker> is doing: <task>. You report.`), and the attribution rule. No turn runs until the report. |
| d | Seat thread context | Every full delivery to a seat (answer, work, read turn, reroute, resumed step, report) starts with the last 12 team thread lines from other members, each clipped to 300 characters; hidden `planStep`, `work`, and `read` rows are left out. Passive one-line reads keep their gist. |
| e | Attribution | The answerer preamble and the plan report prompt tell the answerer to name the member who did the work (`<name> created #2001`) and not claim it. |
| f | One delivery | A resumed plan step in the same seat sends only `The person's answer: <answer>`; the post and task stay in the seat history. A repeating team post send returns the stored turn with no new rows. `interruptActive` skips a running turn whose team post is the post being delivered, and `startStep` never starts a second turn for the same post and step. |
| g | Eval set | Three cases join the #1517 set: a follow-up without a mention to the bot in conversation; a task inside the answerer's scope with no work split; a task outside scope with work on the scoped member and the answerer reporting it. |

## Design

`finish()` drops `work` assignments when the chosen answerer is in `PickedRoles.inScope`. `planFor()` reads its workers from the role list so a folded split creates no plan. For build, release, deploy, and UI/app change requests, `team-route.ts` post-processing also prefers the unambiguous specialist whose SOUL In scope covers the work over the leader, and assigns that specialist as `work` when another member must answer and the specialist strictly outranks the answerer in scope score (#2499). App domain tokens match `app` and `mobile` rather than generic words such as `implement`, `feature`, `behavior`, or `worker`, and Korean trailing `해` excludes questions (`해?`) and descriptive reports (`재발해`, `이상해`, `동작해`, `가능해`, `불안정해`, `안 해`, `못 해`). On a thread follow-up, the rules fallback keeps the last answerer and does not let the specialist replace that answerer; the specialist gets `work` when different and higher-scoring (#2548).

`teamDeliveries`, `startStep`, and `rerouteTeamPost` attach `recentTeamLines` filtered to other members to a seat delivery as `teamThread` message data; `toContents` prepends it to that user message for the model only, so stored rows keep the post text. Passive one-line reads stay a gist without a thread block. The plan answerer row is a passive user row without a turn; the team thread merge ignores user rows and work/read assistant rows. Plan reports keep their single wake turn and attribution line. `resumePlan()` passes the answer post id so it is excluded from the thread block; `startStep` compares the previous turn in that seat for the same post and step and switches to answer-only text when present.

## Security and privacy

Seat deliveries add clipped text already stored in the team thread or visible member replies, never another seat's transcript or hidden step result. No new protocol field, key, or storage table is added.

## Test plan

- Server: Jev and leader fold work into the answerer when its scope covers the task; an outside-scope task keeps the worker.
- Server: a blocked step with a non-leader answerer wakes the answerer's seat and leaves the team conversation without a worker message.
- Server: the answerer's seat gets the assignment and attribution preamble at once, and the report prompt names the worker.
- Server: a seat delivery includes another member's recent team post; hidden worker/read rows are absent.
- Server: a resumed step in the same seat stores only the person's answer; a repeated post send creates no new turn or row and does not interrupt the running turn.
- Desktop: `mergeTeamThread` hides `work` and `read` seat posts.
- Eval: the three cases pass in the labelled set; live Jev check runs with a key.
- `npm run check`.
