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

- The expanded row shows the team name on one line with an ellipsis for long names, truncating before the status mark. The shared working mark or waiting dot sits in its own trailing flex slot between the name and the unread badge, never inside the avatar tile or over a face. It is slightly larger than the avatar mark (`calc(var(--size-dot) * 3)` for working, `calc(var(--size-dot) * 1.5)` for waiting) with no backplate, box, or ring, and stays aligned to the trailing edge with or without an unread badge. Activity and elapsed time remain available in the tooltip and accessible name. Members do not animate individually.
- Working shows three small round-ended `--text-success-primary` bars of unequal static heights (40%, 80%, 58%) with staggered `scaleY` when motion is allowed and static heights under reduced motion. Waiting keeps the `--text-warn-primary` dot. Both shapes use the shared status mark colours; neither draws a backplate, box, or ring where the mark has its own slot.
- The composed team avatar tile keeps its normal layouts while idle, including the `+N` overflow chip, whose text is centred in the part that the neighbouring avatars leave uncovered. An active team in the rail replaces the lower-left cell with the mark and shows up to three members in the top-left, top-right, and bottom-right cells (all `--size-avatar-sm`), never covering a face or the unread badge at the lower right. Its mark keeps the avatar mark size and has no backplate, box, or ring because it sits in its own cell.
- Rail team row: shows only the status mark in the tile, never status text, and keeps the unread badge. Its tooltip and accessible name include the activity and timer while working.
- The button's accessible name adds the status when active, then the running activity and timer while working: `<name>, Working, Checking deploy, 5s`. The status mark has `role="img"`, `data-status`, and the same status label. Idle rows keep `<name>`.

## Copy

- Sidebar catalog keys `sidebar.team.working` ("Working" / "작업 중") and `sidebar.team.waiting` ("Waiting for you" / "응답 대기 중").
- English and Korean catalogs hold the keys in the same order.

## Out of scope

Server, protocol, storage, and `botStatus` changes; per-bot row changes; mobile; new dependencies; drag and reorder behavior.

## Test plan

- Aggregation: waiting beats working; working from a member running turn with or without a computer step, or a live non-stale Worker; idle; unknown member ids; waiting Worker, agent status, choice, draft, and secret expiry.
- Expanded row: single-line name, three-bar working mark in its own trailing slot after the name and before the unread badge, unframed avatars, `data-status` and label, waiting priority, return to idle, and no per-member animation.
- Rail row: mark only in the lower-left tile cell with up to three faces, status in the accessible name, unread badge preserved, and the normal tile with `+N` back when idle.
- Real-browser geometry for teams of 1, 2, 3, 4, and 6 members in both layouts, working and waiting, with and without an unread badge, including a long team name: bounding boxes keep the mark clear of every face, the name, and the badge, and keep the expanded mark between the name and trailing edge.
- Korean labels; CSS checks for truncation, static unequal bar heights under reduced motion, unframed working avatars, mark placement without offsets or rings, and badge separation.
