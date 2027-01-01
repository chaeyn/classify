# Home screen

Spec [0119](../specs/0119-home-screen.md). The desktop Home view is a workspace-level screen beside the sidebar. It fills the workspace area, uses the existing tokens, and scrolls vertically inside a centered column up to 1120 px wide.

## Shell and sidebar

- The sidebar's top item is `Home`, above the created and team sections, with the home icon, `aria-pressed` when selected, and the collapsed rail shows only the icon.
- A waiting approval badge shows the pending approval count when it is above zero and is hidden at zero. It matches the approvals card and sidebar badge; on the rail it sits at the lower end corner with the sidebar background ring.
- Selecting Home sets the assistant view to `home` and hides the workspace host without clearing the pane layout. Selecting a bot or team leaves Home for that chat. Launch restore still returns to the last chat; Home is never saved as the last chat.
- The heading row shows `Home`, the localized date from the server-local todo date (or the local date before todos load), and a theme pill that sets the explicit opposite of the resolved theme.

## Layout

The content column uses a named container query (`container-name: home`). Grid children follow the card order: status, todos, approvals, usage, devices.

| Column width   | Status     | Todos      | Approvals  | Usage      | Devices    |
| -------------- | ---------- | ---------- | ---------- | ---------- | ---------- |
| 1030 px and up | full width | 5 of 12    | 7 of 12    | 6 of 12    | 6 of 12    |
| 720 to 1029 px | full width | full width | full width | 6 of 12    | 6 of 12    |
| Under 720 px   | full width | full width | full width | full width | full width |

Cards have `--bg-elevated` or the card surface token, `--border-tertiary-translucent` hairline, `--radius-2xl`, and the shared `--shadow-*` tokens. The hero composer is 760 px maximum width with `--radius-2xl` and the popup shadow. No hard-coded colors or one-off fonts. The Home view loads in a lazy renderer chunk so its styles stay out of startup CSS.

## Hero composer

- Static title `What do you want to get done?` and a subline naming PM routing when a visible team leader exists, otherwise a neutral subline.
- Textarea grows from two to six rows (40 to 132 px), Enter sends, Shift+Enter inserts a newline, and IME composition is respected. The draft is stored under the separate `home:composer` key and survives leaving Home.
- The textarea keeps the composer surface background in focus, hover, and placeholder states, matching the chat composer input; the placeholder uses `--text-quaternary`.
- Target pill opens a dropdown of teams in sidebar order, then pinned and ordered visible bots; hidden bots are excluded. The default target is the main team leader, then the first visible team leader, then the default or first visible bot. Its tooltip names the default target and how to send directly.
- Send uses the existing conversation send path to the target's main or team session, stays on Home, disables while sending, and shows the working text, then the handed or started line with `View chat` for about four seconds. Failed sends keep the draft with `Retry`.
- The send button press scales to 0.97 over `--duration-press` with `--easing-out`; its hover lift is limited to fine hover pointers and skipped under reduced motion.
- The status line disappears on leaving Home. The composer has no attachments.

## Team and bot status

- One row per team in sidebar order: `TeamAvatarTile` for up to three members, team name, aggregate status (waiting over working over idle) with the shared `StatusMark` (unframed three-bar working mark or waiting dot), and the bot count. The row is one full-width clickable button with a row-wide hover background, and clicking it opens the team conversation. Rows use the same `botStatus` rules and 15-second refresh as the sidebar. Status marks transition colour over `--duration-normal` with `--easing-out`; `.home-team-avatar` and `TeamAvatarTile` keep their default sizes and no avatar ring is added on Home.
- Standalone visible working or waiting bots stay as a compact chip row below the team rows, each with the shared status mark and the bot's full name; clicking a chip opens the bot's main conversation. Idle standalone bots are hidden.
- Hidden bots are excluded from standalone chips but not from team membership as the sidebar defines it. Without teams and standalone active bots, the empty row offers `Create team` through the existing New team dialog.

## Today's todos

- Header has the count badge `done / total`, the source note, and the list ordered incomplete by creation time then completed by done time. Up to five rows show by default with `Show more (N)` and `Collapse`.
- Each row has a checkbox, text truncated with hover/focus title, and a small `브리프`/`Brief` or `Chat` label for brief and chat sources; home-added items have no label. Completed rows are muted and struck through.
- Toggle is optimistic through `todo.set`; failure reverts and shows a quiet inline notice. `Add todo` opens an inline single-line input with Enter to add, Escape to close, empty blur to close, 200-character limit, trim, and source `home`.
- Disconnected state disables edits and shows the connection notice. Missing `todo.list` shows the compact preparing state instead of the list.

## Approvals

- Uses the existing approvals snapshot and events; order matches the dock. Up to three pending rows appear with `Show all` opening a Radix Dialog sheet that closes on Escape and reuses the row component.
- Each row: bot avatar and name, relative time, one-line summary from detail or tool name with full text on title, `View` for requests with a session or agent, and kind labels: `Approve`/`Reject` for ask and run, `Send`/`Discard` for draft. Action buttons scale to 0.97 on press over `--duration-press` with `--easing-out`, skipped under reduced motion.
- Destructive requests confirm before `allow-once` and keep the existing warning; actions are disabled while offline, expired, sending, or already settled. After a decision the outcome appears for 1.5 seconds before leaving the list. Empty state reads `Nothing needs a decision.`

## Token usage

- Period radio group 1/3/7/30 days (default 1) and metric radio group in+out/input/output; cost stays the period total in every metric view while token numbers and bar heights change.
- Headline cost and token count, breakdown `input ... (cache ...), output ...` using cache read plus write, and a bar chart from server `buckets`. The chart merges buckets to at most 12 bars and shows a tooltip with range, tokens, and cost on hover or focus. Bars use square ends. The highlighted bar fill transitions colour over `--duration-fast` with `--easing-out`. Without buckets the chart is omitted and the rest still renders.
- Bot/worker split uses `worker` kind as Worker, other kinds as Bot, and period cost for amounts and the split bar with token share in the title tooltip. Top three sources sort by the selected metric, show cost, and aggregate workers as `Worker`.
- `Details` opens Settings > Usage. A server without `usage.tokens` omits the card entirely. The fake token fixture supplies period buckets for audit states.

## Connected devices

- Rows come from `machine.list` parts with capacity when available, else `device.list`, matching Settings > Devices. Client-only rows show the phone icon, `App connected`, and the app-only note about missing battery and storage state.
- Card meta shows online host count and attached client names. Up to three rows appear, self and online hosts first, then clients, with `N machines more` and `Show fewer`. Clicking or pressing Enter/Space on a row opens Settings > Devices.
- Host rows show the last known mini meters from `capacity` whenever it is present, including stale and offline hosts: CPU (load / cores), RAM (used/total GB), GPU (average utilization and summed VRAM, hidden when the capacity has no GPUs), and storage (used percent, hidden when absent). Hover/focus tooltips include exact values and report time.
- An online report within 90 seconds is current. Stale or offline rows carry `data-stale` and muted meter fills; an online host with an old report adds the `Stale` tag, and stale or offline rows show the report time on the row. The online dot transitions colour and opacity over `--duration-normal` with `--easing-out`. The row's accessible label names the state, the stale or offline notice, the report time, and the meters. A host without capacity shows `Device status is stale`.
- The primary row is always online with live capacity read on each request, so it never shows stale. Offline or stale rows keep their last known capacity including GPUs and storage.
- The card header has a refresh icon button to the left of `Details`. It sends `server-devices:refresh` to the desktop main process, which calls `machine.list` with `{ refresh: true }`: primary capacity is re-read, ssh devices re-probe immediately (bypassing the kept-probe cache), and joined devices report on their 30-second interval. The refresh icon stays still. The button sets `aria-busy` during refresh and stays disabled while it runs or while the snapshot is loading, offline, or failed. A server that rejects the refresh field falls back to plain `machine.list` without an error, and a server without `machine.list` reloads `device.list`. Any other failure shows a quiet inline notice under the header.
- Footer note reads that device state is the last value each device reported. A server without machine support shows the compact unavailable line. Fake mode `fakeDevices=stale` shows stale and offline hosts with meters that freshen on refresh.

## Compatibility and states

- Todos, usage, and devices check capability independently; an older server degrades one card and Home still opens with the hero composer and status card.
- While disconnected, cards keep their last data and the header shows the existing offline server state; approval decisions and todo writes are disabled. Reconnect reloads todos and existing snapshots.
- Home tests cover targets, status ordering, todo ordering, approval labels and guard, usage aggregation and missing buckets, device math, stale and offline meters, refresh and failure, the Home view cards, theme pill, target picker, send and failure, and settings links. UI audit states `home`, `home-approvals-sheet`, and `home-todos-expanded` cover sizes, themes, and languages.
