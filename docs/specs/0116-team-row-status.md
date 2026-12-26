# 0116. Working and waiting status on sidebar team rows

- Status: accepted
- Date: 2026-12-23
- Issue: [#2461](https://github.com/chaeyn/classify/issues/2461)
- Related: spec [0018](0018-bot-first-conversations.md) (bot roster), [0024](0024-notifications-and-unread.md) (unread badges), [0050](0050-korean-ui.md) (Korean UI)

## Goal

Team rows in the assistant sidebar show when a member bot is working or waiting for the person, with the same status rules as the per-bot status dot. Idle teams look unchanged.

## Aggregation

- Each member id is resolved to its roster bot. Unknown member ids contribute no status.
- Each member gets `botStatus(agent, state, workers[agent.id] ?? [], now)`: the same runs, transcripts, Worker list, agent status, and time check as `BotStatusDot`.
- If any member is `waiting`, the team is `waiting`. Otherwise, if any member is `working`, the team is `working`. Otherwise it is `idle`. Waiting wins over working.
- `botStatus` and per-bot rows keep their current semantics. The team status is a pure function (`teamBotStatus` in `teamRowStatus.ts`) and one hook per team row subscribes to the assistant store and the bot computer worker store, returning only the aggregated status so rows render only when their own status changes.

## Display

- Expanded team row: keeps the two-line layout, with the name above the meta line. While active, the meta line shows the status before the bot count (`Working`, `Waiting for you`). The status uses `--text-success-primary` for working and `--text-warn-primary` for waiting; the count stays muted. While working, the live tabular timer (elapsed since the earliest running member, updated each second) is appended after the bot count on the same meta line; the line reserves one line only, so the row keeps its height. Status and count stay on one line with overflow hidden; in the narrowest rows the status text yields to the count and the dot stays. Long team names keep their existing ellipsis. The visible activity label is not shown on team rows; activity and timer stay in the tooltip and accessible name.
- The composed team avatar stack carries the `--size-dot` status dot on its lower left with the same `--text-success-primary` / `--text-warn-primary` colours and `--bg-sidebar` ring as bot rows. The dot sits above the composed avatar cells and stays clear of the unread badge.
- Rail team row: shows only the status dot on the avatar stack, never status text, and keeps the unread badge. Its tooltip and accessible name include the activity and timer while working.
- The button's accessible name adds the status when active, then the running activity and timer while working: `<name>, <bot count>, Working, Checking deploy, 5s`. The status dot has `role="img"`, `data-status`, and the same status label. Idle rows keep `<name>, <bot count>`.

## Copy

- Sidebar catalog keys `sidebar.team.working` ("Working" / "작업 중") and `sidebar.team.waiting` ("Waiting for you" / "응답 대기 중").
- English and Korean catalogs hold the keys in the same order.

## Out of scope

Server, protocol, storage, and `botStatus` changes; per-bot row changes; mobile; new dependencies; drag and reorder behavior.

## Test plan

- Aggregation: waiting beats working; working from a member computer run or live Worker; idle; unknown member ids; waiting Worker, agent status, choice, draft, and secret expiry.
- Expanded row: status text and count line, dot `data-status` and label, waiting priority, and return to idle.
- Rail row: dot only, status in the accessible name, unread badge preserved.
- Korean labels; CSS checks for truncation, status colours, dot placement, and badge separation.
