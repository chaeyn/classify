# 0116. Working and waiting status on sidebar team rows

- Status: accepted
- Date: 2026-12-23
- Issue: [#2461](https://github.com/chaeyn/classify/issues/2461)
- Related: spec [0018](0018-bot-first-conversations.md) (bot roster), [0024](0024-notifications-and-unread.md) (unread badges), [0050](0050-korean-ui.md) (Korean UI)

## Goal

Team rows in the assistant sidebar show when a member bot is working or waiting for the person, with the same status rules and shared status mark as the per-bot row. Idle teams look unchanged.

## Aggregation

- Each member id is resolved to its roster bot. Unknown member ids contribute no status.
- Each member gets `botStatus(agent, state, workers[agent.id] ?? [], now)`: the same runs, transcripts, Worker list, agent status, and time check as `BotStatusMark`. A member is working for a running turn (even without a computer step), an active non-stale Worker, a computer activity, or a running computer tool; `isComputerActive` keeps its narrower computer-only rule.
- If any member is `waiting`, the team is `waiting`. Otherwise, if any member is `working`, the team is `working`. Otherwise it is `idle`. Waiting wins over working.
- `botStatus` and per-bot rows keep their current semantics. The team status is a pure function (`teamBotStatus` in `teamRowStatus.ts`) and one hook per team row subscribes to the assistant store and the bot computer worker store, returning only the aggregated status so rows render only when their own status changes.

## Display

- The expanded row shows the team name on one line with an ellipsis for long names. Activity and elapsed time remain available in the tooltip and accessible name. Members do not animate individually.
- The composed team avatar stack carries the shared working mark or waiting dot on its lower left with the same colours as bot rows. Working shows three small round-ended `--text-success-primary` bars of unequal static heights (40%, 80%, 58%) with staggered `scaleY` when motion is allowed and static heights under reduced motion, with no backplate, enclosing shadow, or avatar ring; each bar carries a 1px `--bg-sidebar` separation over artwork, and the artwork stays unframed. Waiting keeps the `--size-dot` `--text-warn-primary` dot with a `--bg-sidebar` ring. The mark sits above the composed avatar cells and stays clear of the unread badge.
- Rail team row: shows only the status mark on the avatar stack, never status text, and keeps the unread badge. Its tooltip and accessible name include the activity and timer while working.
- The button's accessible name adds the status when active, then the running activity and timer while working: `<name>, Working, Checking deploy, 5s`. The status mark has `role="img"`, `data-status`, and the same status label. Idle rows keep `<name>`.

## Copy

- Sidebar catalog keys `sidebar.team.working` ("Working" / "작업 중") and `sidebar.team.waiting` ("Waiting for you" / "응답 대기 중").
- English and Korean catalogs hold the keys in the same order.

## Out of scope

Server, protocol, storage, and `botStatus` changes; per-bot row changes; mobile; new dependencies; drag and reorder behavior.

## Test plan

- Aggregation: waiting beats working; working from a member running turn with or without a computer step, or a live non-stale Worker; idle; unknown member ids; waiting Worker, agent status, choice, draft, and secret expiry.
- Expanded row: single-line name, three-bar working mark, unframed avatars, `data-status` and label, waiting priority, return to idle, and no per-member animation.
- Rail row: mark only, status in the accessible name, unread badge preserved.
- Korean labels; CSS checks for truncation, static unequal bar heights under reduced motion, unframed working avatars, mark placement, and badge separation.
