# 0068. Persist request membership beside Workers

Status: accepted

Worker termination and pull request checks can arrive after an originating
turn ends. A model wake can run in a different conversation or stay quiet.
Keep the originating message and assignment links in SQLite. Reuse the
existing Worker rows, placement code and PR reader. Store pending dispatch
metadata until the scheduler claims it. Never replay a launch whose outcome
is uncertain. A transaction writes the result message, notification and
delivery marker together. The tradeoff is one indexed reconciliation pass
on the existing Worker sweep and a small amount of persisted metadata per
request. No second queue service or transcript export is needed.
