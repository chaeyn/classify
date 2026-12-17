# 0058. Routing rules are a separate file of team memory

- Status: proposed
- Date: 2026-12-17
- Issue: #2164
- Related: spec [0102](../specs/0102-team-routing-corrections.md), spec [0101](../specs/0101-team-memory.md), [ADR 0057](0057-team-memory-files.md)

## Context

A routing correction becomes a rule: posts like X are answered by bot Y. The rule belongs to the team's memory. The person must be able to read, edit, and delete it.

Team memory is one file today, `teams/<team id>/memory/facts.md`. Three properties of that file do not fit routing rules:

- Every rule in it is in the system prompt of every team request. Eight rules add 250 tokens to each request (spec 0101, phase 2). Only the router needs routing rules.
- It holds 600 tokens and refuses a write over the cap. Rules that Maru writes by itself would fill it and block the rules that the person sets.
- `addItem` appends to the end of the file, and the parser ignores headings. With a `## Routing` heading at the end, the next ordinary rule would land under it.

## Decision

Routing rules are stored in `teams/<team id>/memory/routing.md`, next to `facts.md`. This file is the routing section of team memory. It uses the same item lines, the same per-team lock, and the same `superseded.md`.

Each line names the bot by its id as well as its name, and says whether Maru learned the rule. The file has its own cap. When it is full, a learned rule may replace the oldest learned rule, and never a rule that the person wrote.

Two new methods, `team.routing.read` and `team.routing.change`, read and change it. The router reads the file. The members' prompts, recall, and `history` do not.

## Alternatives

- **A `## Routing` heading in `facts.md`.** It is one file for the person to open. It needs a parser that knows headings, filters in the prompt, recall, cap, and Settings code, and a second cap in one file. An older server would show the routing lines to every member as ordinary rules.
- **A field on `team.memory.change`.** An older server answers a new field with "unknown field", and feature lists (spec 0048) cannot describe a field. A new method is listed, so the app can show the update notice.
- **A database table.** It gives each rule an id. ADR 0057 rejected a table for team memory because the person could not open the rules in an editor. The same reason applies here.
- **No stored rule, only the logged corrections.** It needs no file. The person could not edit what the router learned, and the issue asks for that.

## Consequences

- Members' prompts do not grow, and a learned rule does not start a change note in their sessions.
- Backup, moving the main device, and team deletion already cover the folder.
- An older server ignores `routing.md`. After a downgrade, routing works as it did before, and the rules are still there after the next update.
- A bot's shell can write the file, as it can write `facts.md`. The checks in the method are not a security boundary.
- Deleting all of Team memory in Settings does not delete routing rules. Each card has its own **Delete all**.
