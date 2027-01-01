# 0136. Track requested work until delivery

Issues #2775, #2776 and #2778. See ADR 0068.

## Contract

- The server relates Worker launches to the originating user message through the turn, team post or delegated bot event. A queued turn has no start evidence. Watch for a missing start, a failed attempt or a request for input. Keep the evidence and the notification state across restarts.
- A coding Worker can submit a plan with one start. The root is task zero. Additional tasks carry a title, prompt and explicit list of earlier task indices they depend on. An empty list opts into parallel work. Use the same resource for exclusive work or one slot for serial work. Reject ambiguous plans before creating rows. Use standard placement, separate git worktrees and existing account checks.
- The end condition is an observed run, passing checks, or passing checks plus a merged pull request. A model response never supplies CI evidence. A deployment or device test must be a separate verification task when the user requests one. A failure prevents dependent work.
- Deliver one summary for the original request once every required item settles. Send private requests only to their own conversation. Team summaries carry the post tag. Include status and evidence identifiers. Keep private transcripts and raw errors out of team replies.
- Test simultaneous readiness, ordering, cancellation, capacity, replay, recovery, scope and single delivery with synthetic data.
