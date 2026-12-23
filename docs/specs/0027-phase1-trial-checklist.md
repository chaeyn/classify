# Phase 1 trial checklist

> Note: this is a historical working record of the Maru Server migration, kept for context. It is not maintained as current documentation.

The three days of real work that close phase 1 of [spec 0027](0027-classify-server.md) (plan task 1.16d). Task 1.16s wrote this list. The days start only after the app integration and `maru backup` are in, as the [plan](0027-classify-server-plan.md) says.

## Before day 1

- [ ] `npm run bench -w @chaeyn/classify-server` was run on the machine that hosts the daemon. Record the five numbers.
- [ ] `maru doctor` reports no problem.
- [ ] `maru backup <file>` was run once and the file was restored into an empty data directory.
- [ ] One new bot exists on Maru Server with two accounts in its model chain.
- [ ] The bot reaches at least one real service through a connector.
- [ ] Two devices are paired with the daemon.

## Each day

Record these once a day, with the date.

| What | How to read it | Day 1 | Day 2 | Day 3 |
|---|---|---|---|---|
| Turns sent | Count from the conversation | | | |
| Turns that ended in `error` | Error rows in the conversation | | | |
| Turns that used the second account | `attempts` on the turn | | | |
| Approvals asked, allowed, denied | Approval cards | | | |
| Connector calls that failed | Tool rows with an error | | | |
| Daemon restarts, planned and not | The service log | | | |
| Daemon memory at the end of the day | Resident memory of the process | | | |
| Database size at the end of the day | Size of the data directory | | | |
| Unread counts that differed between the two devices | Compare both devices after reading on one | | | |
| Anything that needed the Gateway bot instead | Notes | | | |

## Drills, once during the three days

- [ ] Disable the first account in the middle of a turn. The turn finishes on the second account.
- [ ] Disable every account. The turn ends in an error row with Retry. Restore one account and Retry answers.
- [ ] Read a conversation on one device. The other device shows the same unread state.
- [ ] Restart the daemon during a turn. The turn ends in a clear state and the next send works.
- [ ] Restore the newest backup into an empty data directory and open a conversation from it.

## Pass

- Three days in a row with no data lost and no turn stuck without an end state.
- Every failure above has a row in the table and, where it is a bug, an issue.
- The exit conditions in spec 0027 §5 for phase 1 hold.
