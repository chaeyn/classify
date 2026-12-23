# 0115. Sidebar drag auto-scroll

- Status: accepted
- Date: 2026-12-23
- Issue: #2460
- Related: spec [0018](0018-bot-first-conversations.md) (sidebar roster), spec [0089](0089-hidden-bots.md) (hidden bots)

## Problem

The sidebar roster scrolls, but a bot dragged with native HTML5 drag and drop cannot reach a row that is scrolled out of view. With a long bot list the person cannot drag a bot to the first or last position, or onto a row in another section, without dropping and scrolling first.

## Design

### Edge auto-scroll

While a bot drag is active, a pointer inside the top or bottom 48 px edge zone of `.sidebar-scroll` scrolls the nav toward that edge on each `requestAnimationFrame`. Speed rises toward the edge, from 1 px to 18 px per frame. A pointer outside both edge zones, an unscrollable nav, a drag end or cancel, a drag leave, a scroll reaching 0 or its maximum, and an unmount stop the loop. Only one frame loop runs at a time. Team drags and section header drags do not start auto-scroll because they never drop into the bot list.

### Drop target under the pointer

Drag-over events on the nav and its rows record the latest pointer position. Each auto-scroll frame resolves the row or section header under that pointer, using `document.elementFromPoint` where available and the row rectangles otherwise. It then runs the same drop-zone logic as a normal drag-over, so the drop indicator follows newly revealed rows. A drop after scrolling resolves the target under the release pointer, not the row that was under it before the list moved.

### Scope

- In: expanded and rail layouts, pinned, created, and hidden bot rows, team rows that accept a bot, the hidden section header, bot drags only.
- Out: team or section header drag auto-scroll, touch or pointer-based custom drag, new i18n strings, color or token changes.

## Test plan

- Frames in `Sidebar.dragScroll.test.tsx`: bottom edge scrolls down, top edge scrolls up, middle does not scroll, speed increases nearer the edge, one loop at a time.
- Stops on drag leave, drag end, unmount, at scroll bounds, and on an unscrollable nav. No scroll without a bot drag or during team and section header drags.
- Scroll reveals a new row, the drop indicator moves to it, and drop reorders the bot at the end or top with pointer coordinates held fixed.
- Existing `Sidebar.test.tsx` and `Sidebar.teams.test.tsx` drag and drop tests still pass.
