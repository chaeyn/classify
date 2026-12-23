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

- Expanded team row: while active, the meta line shows the status before the bot count, as `Working · 2 bots` or `Waiting for you · 2 bots`. The status uses `--text-success-primary` for working and `--text-warn-primary` for waiting; the count stays muted. The status and count share one line in wide sidebars and the line wraps between status and count in narrow sidebars while the count stays on one line. In the narrowest rows the status text yields to the count and the dot stays. Long team names keep their existing ellipsis.
- The composed team avatar stack carries the `--size-dot` status dot on its lower left with the same `--text-success-primary` / `--text-warn-primary` colours and `--bg-sidebar` ring as bot rows. The dot sits above the composed avatar cells and stays clear of the unread badge.
- Rail team row: shows only the status dot on the avatar stack, never status text, and keeps the unread badge.
- The button's accessible name adds the status when active: `<name>, <bot count>, Working` or `<name>, <bot count>, Waiting for you`. The status dot has `role="img"`, `data-status`, and the same status label. Idle rows keep `<name>, <bot count>`.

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
