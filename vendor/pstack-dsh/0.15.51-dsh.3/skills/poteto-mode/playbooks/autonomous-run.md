### Autonomous run

**You own the exit condition. Define done, then drive to it without stopping.**

1. State the exit condition as a checkable predicate before the first iteration (tests green, repro fixed, all N PRs merged, pixel-diff zero).
2. Arm the wake mechanism with a DSH persisted goal: call `create_goal` with the checkable exit condition as the objective and an optional `max_goal_rounds`. The goal keeps this session working across automatic continuation rounds until you mark it complete or blocked. For a time-based wake in a live session, add a DSH scheduled task with `schedule_create` targeting this session, using an interval sized to when the result is worth re-checking; pause or delete it with `schedule_edit` when the run ends. For an event to watch (CI, a merge, a ref advancing), run the watcher as a background `bash` job and collect it with `job_output`, or have a watcher subagent report back. Pick each subagent's reasoning level for the job, per the Subagents section.
3. Each iteration makes the smallest change the evidence justifies, verifies it against the predicate, commits if it advanced, discards changes that didn't help. Belt-and-suspenders that "might help" gets reverted, not left to ride.
   Sequence the work via the **sequence-verifiable-units** principle skill, verifying each unit before the next instead of batching checks at the end.
4. Mid-run discoveries that support the goal are yours. Address broken skills, related bugs, flaky verifiers, review noise, tooling failures, orphaned follow-ups, and fixable drift yourself via poteto-mode. Put out-of-band fixes in their own PR. Do not park reversible work for the human or ask a question you can answer by running something (`ask_user_question` is only for genuine preference or irreversible calls). Surface only irreversible actions, genuine product or preference calls no experiment can settle, or a real dead end. Keep the predicate as the main drive, and return to it after each side fix.
5. Checkpoint every iteration via the **show-me-your-work** skill, a row for what changed and whether the predicate moved.
6. Stop when the predicate is met. A plateau is not a stop, so keep going and pivot your approach to push past it. Surface a genuine dead end rather than spinning, and never relax the predicate to declare victory.

**Reply:** the exit condition, iterations run, what landed, what was discarded, final predicate state.
