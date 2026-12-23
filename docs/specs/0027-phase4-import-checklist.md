# Phase 4 import checklist

The rehearsal in `apps/server/src/test/phase4-exit.test.ts` runs the import on a synthetic OpenClaw fixture. This list is for the real run, which the owner does on the owner's machine before phase 4 closes. Task 4.11s wrote it. See [spec 0027](0027-classify-server.md) and the [plan](0027-classify-server-plan.md).

## Before the run

- Stop nothing yet. The Gateway keeps running until the real run has passed this list.
- Run `maru backup <file>` and keep the file. The import writes into the Maru data directory.
- Make sure the accounts the bots use already exist on Maru Server. A model ref with no matching account is skipped, not created.
- Run `maru import openclaw --dry-run` first and save the report. The real run must print the same report.

## Read the report line by line

The report is a table of counts, then a list of skipped items.

| Line | What it counts | When source and imported may differ | What to check by hand |
| --- | --- | --- | --- |
| `bots` | Bots found in the OpenClaw state directory | Never in a normal run; a duplicate id is skipped | That every bot the owner expects is there |
| `messages` | Messages in the session files | A message that was only a delivery mirror, a silent token, or a scheduler prompt is skipped | The `transcript` lines name each one |
| `cards` | Cards attached to messages | A card on a skipped message is skipped with it | The `transcript` lines |
| `routines` | Jobs in the cron file | A system job, an unsupported schedule, or a job with no bot is skipped | The `routine` lines, and that the disabled routines are the ones expected |
| `files` | Files in the workspaces and the state directory | A file left in place keeps an existing file untouched; it counts as skipped | The `file` lines |
| `media` | Media files found in the state directory | Media that no message references is skipped | The `media` lines |
| `connectors` | MCP servers and plugin connectors | A server that needs a sign-in, an unsupported transport, or a tool filter is skipped or disabled | The `mcp` lines |

Each skipped line has the shape `- <kind> <item>: <reason>`. Read the kinds like this:

- `credential`, `profile`, `symlink`: never copied. Expected, and no action.
- `transcript`, `routine_run`: a message or a run that has no meaning on Maru Server. Expected; check that the reason matches the item.
- `model`: the model ref found no matching account. Add the account and run again, or accept the shorter chain.
- `routine`, `media`: an item was left out. Decide per line whether that is what the owner wants.
- `file`: an existing file was left in place. Expected when the owner edited it after an earlier run; check the path.
- `mcp`: a connector was skipped, disabled, or lost a field. Sign in again on Maru Server for a connector that matters.

## The real run

- Run `maru import openclaw` without `--dry-run`.
- The report must equal the dry run, line for line. If it does not, stop and read the difference.
- Run it a second time. The report is the same and the counts do not move; nothing new is imported.

## Pass

- Every count that differs from its source has skipped lines that explain the difference.
- Every skipped line is either expected above or has an issue that names it.
- No secret from the source appears in the report or in the database.

## After

- The three days with the Gateway stopped are plan task 4.11d. This list does not start them.
