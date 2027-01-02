# 0136. Track requested work until delivery

Issues #2775, #2776 and #2778. See ADR 0068.

## Contract

- The server relates Worker launches to the originating user message through the turn, team post or delegated bot event. A queued turn has no start evidence. Watch for a missing start, a failed attempt or a request for input. Keep the evidence and the notification state across restarts.
- A coding Worker can submit a plan with one start. The root is task zero. Additional tasks carry a title, prompt and explicit list of earlier task indices they depend on. An empty list opts into parallel work. Use the same resource for exclusive work or one slot for serial work. Reject ambiguous plans before creating rows. Use standard placement, separate git worktrees and existing account checks.
- The end condition is an observed run, passing checks, or passing checks plus a merged pull request. A model response never supplies CI evidence. A deployment or device test must be a separate verification task when the user requests one. A failure prevents dependent work.
- Deliver one summary for the original request once every required item settles. Send private requests only to their own conversation. Team summaries carry the post tag. Include status and evidence identifiers. Keep private transcripts and raw errors out of team replies.
- Test simultaneous readiness, ordering, cancellation, capacity, replay, recovery, scope and single delivery with synthetic data.

## Automatic scheduling and verification (#2790)

- A bot starting a coding agent for a user request enters the scheduler even without a batch. Separate starts for the same request share capacity. Use isolated git worktrees by default. When isolation is unavailable, wait for an occupied folder. Retain the explicit worktree requirement for manual batches and the existing folder guard for interactive starts.
- A single prompt targeting a clear group of independent issue numbers can be split into scoped prompts. Do not multiply ambiguous references, cross-repository work, single-PR work or tasks with dependencies. Respect explicit ordering across starts. Never invent an assignment, device or permission from a chat message.
- The original user message sets a minimum verification level. Carry that level through delegation and retries. A merge request needs passing checks and an observed merge even when no PR is linked yet. Weaker options cannot lower the level. A request for CI only, a review, or an explicit instruction to stop before merge must not trigger an implicit merge requirement.
- Verification observes the outcome and never authorizes a merge. Missing evidence stays pending and generates a notice. The server reports a missing start even if a delegate only acknowledges the assignment.
- A cancelled GitHub Actions check stops blocking verification only if a job with the same repository, workflow and job name started after the cancellation and succeeded. A skipped job, an earlier success or another workflow cannot replace it. Keep failures blocking.
