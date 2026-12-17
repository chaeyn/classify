# 0057. Team memory is a file per team in the data folder

- Status: proposed
- Date: 2026-12-17
- Issue: #2143
- Related: spec [0101](../specs/0101-team-memory.md), specs [0062](../specs/0062-long-term-memory.md) and [0084](../specs/0084-team-plans.md), [ADR 0050](0050-team-plan-execution.md)

## Context

A rule that the person sets for a team is stored in one bot's `memory/facts.md` or SOUL, so the other members never read it. Memory files exist per person (`profile.md`) and per bot (`bots/<id>/memory/`). A team has no folder. It is a `conversations` row of kind `team`, with `team_members` rows and one seat conversation per member.

## Decision

Team memory is stored in `teams/<team id>/memory/facts.md`, with retired rules in `teams/<team id>/memory/superseded.md`. Both use the item format of spec 0062 and the same parser (`apps/server/src/memory/items.ts`). The folder exists only on the main device.

Only the server writes these files, through one method that runs the changes of a team one at a time. Each change also adds an event row to the team conversation. That row holds the text before and after the change, and it is the change history. There is no table and no database migration.

Deleting a team deletes its folder. This includes a team that is removed because deleting a bot left it with fewer than two members. `team.create` clears a leftover folder with the same id before it adds the row, because the client chooses the id and a crash can separate the two deletes.

## Alternatives

- **A database table.** The rule and its event row would commit in one transaction, and `ON DELETE CASCADE` would remove the rules. It needs a second implementation of items, dates, superseded rules, and selection. The person could not open the rules in an editor, unlike all other memory.
- **A copy in each member's `facts.md`.** It needs no new prompt section. Copies drift apart, a new member starts without them, and every chat of the bot pays for them.
- **`data` on the team's conversation row.** It travels with `conversation` events to every paired app. Those events are sent for unrelated changes, so each one would carry the rules.

## Consequences

- `backupData` walks the whole data folder, so a backup and a move of the main device already include `teams/`. A test must hold this.
- A crash between the file write and the event row leaves a rule with no row in the thread. The rule still applies and is listed. Only its **Undo** is missing.
- A bot's shell can write any file the server's user can write, so the method's checks are not a security boundary. The same is true of `profile.md` and another bot's `facts.md`.
- The `teams/` folder is new to older servers. They ignore it, so a downgrade loses no rules.
