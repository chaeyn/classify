# 0119. Desktop home screen

- Status: accepted
- Date: 2026-12-25
- Issue: [#2520](https://github.com/chaeyn/classify/issues/2520)
- Mockup: approved 16:9 direction, `home-16x9.html` with dark and light captures (bot artifact)
- Related: spec [0013](0013-m2-workspace-shell.md) (M2 workspace shell), spec [0018](0018-bot-first-conversations.md) (bot-first conversations), spec [0003](0003-approvals-and-safety.md) (approvals), spec [0063](0063-token-use.md) (token use), spec [0059](0059-one-row-per-machine.md) (one row per machine), spec [0088](0088-connect.md) (Connect), spec [0116](0116-team-row-status.md) (team row status), design [layout](../design/layout.md)

## Problem

Opening the desktop app lands the person in one chat or an empty workspace. There is no single place to see what needs a decision, what is running, what is due today, how much is being spent, and whether the connected machines are healthy. The sidebar carries a little of this, but not actions on approvals, usage, devices, or today's list, and starting work always means picking a conversation first.

## Goal

The desktop app gets a **Home** view reachable from the top of the sidebar. It is calm and compact: a large composer to start a request, one-line team and bot status, today's todos, pending approvals that can be decided in place, a small token usage summary, and connected device health. Each card shows the smallest useful default; details are available by expanding, hovering, or opening the existing full view. Launch still restores the last chat, so Home is an always-available front door rather than a forced landing screen.

## Scope

In:

- A new `home` view in the desktop renderer, selected from a `Home` item at the top of the sidebar, with the approved 16:9 layout for dark and light themes.
- Hero composer that sends to the selected target (default PM) through the existing conversation send path, without leaving Home.
- Team and bot status card, derived from the same client state as the sidebar.
- Today's todos card with add, toggle, chat phrase capture, brief source, and a small server API.
- Approvals card with inline allow/deny and a link to the full list.
- Token usage card with 1/3/7/30-day periods, in+out/input/output toggle, bar chart, bot/worker split, and top sources.
- Connected devices card using per-machine rows with CPU, RAM, GPU, and storage capacity.
- Small server additions: todo methods and CLI, usage buckets, GPU and storage capacity collection, and the chat todo phrase interception.
- Localized strings (Korean and English), theme tokens, keyboard and screen-reader behavior, tests.

Out:

- Mobile home screen. Mobile keeps its current home sections; a future mobile summary can reuse the same server pieces without `home.get`.
- Forcing Home on launch, or replacing the last-chat restore.
- Card reordering, hiding, resizing, customization, widgets, or a dashboard editor.
- Attachments in the home composer. Attachments stay in chat.
- New conversation, routing, approval, usage, or device semantics. Home calls existing paths.
- Auto-carrying unfinished todos to the next day, recurring todos, reminders, or calendar sync.
- Replacing Settings > Usage, Devices, or the approval dock. Home links to them.
- Marketing site or public web page changes.

## Visual direction

The 16:9 mockup is the layout reference, not a fixed pixel copy. UI labels below are English intent; all visible text is localized through the existing i18n catalog for Korean and English.

- Content sits in a centered column up to 1120 px wide inside the workspace, with the existing sidebar at its normal width. The page scrolls vertically when the window is short.
- Use existing tokens for surfaces, borders, text, status colors, radii, and type. No hard-coded colors or one-off fonts. Dark and light follow the app appearance.
- Heading: `Home` and the localized date (for example `Friday, December 25`), with a compact theme pill on the right that sets the explicit opposite of the current resolved theme.
- Grid uses container queries on the content column:
  - 1030 px and up: team card full width; todos 5/12 and approvals 7/12; usage 6/12 and devices 6/12.
  - 720 to 1029 px: team card full width; todos and approvals full width; usage and devices side by side.
  - Under 720 px: every card full width, in the same order.
- Cards grow to their content, with minimum heights only to keep the mockup's rhythm on wide windows. No horizontal scroll inside a card.

### Minimal by default

| Card | Default (always visible) | On hover or focus | On expand or drilldown |
| --- | --- | --- | --- |
| Team and bot status | Summary counts and one compact row per team | Full bot name and status on chips | Overflow members, bot or team chat |
| Today's todos | Up to 5 items and `done / total` | Full text if truncated, source meaning | `Show more` for more items, add input |
| Approvals | Up to 3 pending rows with actions | Full summary and detail preview | `Show all` sheet with all pending items |
| Token usage | 1-day total, tokens, 7-bar chart, bot/worker split, top 3 sources | Exact cost and tokens per bar or source | `Details` opens Settings > Usage |
| Connected devices | Up to 3 machine rows with 4 mini meters, or app-only note | Exact values and last report time | `N machines more` expands, click opens Settings > Devices |

## Design

### Shell and navigation

- Add `home` to the assistant view state as a workspace-level view. It fills the workspace area beside the sidebar; the sidebar stays visible and its pane layout is preserved while Home is shown.
- Sidebar gets a `Home` item above teams and bots, with a home icon. It is selected on Home. A numeric badge shows the pending approval count when it is above zero, matching the approvals card; the badge is hidden at zero. In the collapsed rail, only the icon and badge are shown.
- Launch behavior is unchanged: the app restores the last chat using the existing `lastChat` store and readiness rules. If no saved chat can be restored, it falls back to the current default (first visible bot or empty state). Home is never opened automatically on launch. Explicit deep links (notification, quick chat, or opening a specific chat) still open that chat.
- Choosing `Home` in the sidebar opens Home from any chat or pane layout. Leaving Home by choosing a bot or team opens that chat as today. Returning to Home keeps composer text that was not sent; sent text clears.
- The saved last chat keeps pointing to the chat, not Home, because Home is not a chat target.
- Title bar behavior stays as it is on other views. Home has no pane tabs.

### Decisions confirmed with chaeyn

1. **Launch view.** Restore the last chat on launch. Home is only a top sidebar item that can be opened at any time. It is not the forced landing view.
2. **Todo date basis.** Todos use the server-local calendar date in Home, the chat phrase, and the CLI, so all three agree.
3. **Device telemetry.** CPU, RAM, GPU, and storage are all collected in this implementation. GPU and storage are not deferred or optional features; RAM remains mandatory in every capacity report.

### Hero composer

- Static heading `What do you want to get done?` and subline explaining that the PM divides work across teams and bots (when a PM exists; otherwise a neutral subline).
- Text area auto-grows from two to six rows. Enter sends; Shift+Enter inserts a newline; IME composition is respected. The same draft store rules as the chat composer apply, under a separate Home draft key.
- Target pill shows the current target. Default is the main team's leader (Classify PM in the mockup), then the first team leader, then the first visible bot. Clicking opens the existing target picker, listing teams and bots in sidebar order; hidden bots are excluded.
- Hint under the pill explains the default and that a team or bot can be chosen directly.
- Send is disabled for empty text. On send, the message goes through the existing conversation send path to the target's main conversation or team conversation, creating the conversation if needed.
- Home stays open after send. A status line appears below the composer: `PM is dividing the work...` while the target turn is starting or running, then `PM handed it to the team and bots. The answer continues in the chat.` with a `View chat` link. It hides after about 4 seconds or when the person leaves Home. If the send fails, the draft stays and an inline error appears with retry.
- The home composer is text-only. No attachment button.

### Team and bot status

- Summary counts use the same `botStatus` rules as the sidebar: `Working`, `Waiting for approval`, `Idle` over all visible bots. Status precedence is waiting, then working, then idle. Counts must match sidebar status marks and badges.
- One row per team in sidebar order: avatar tile (up to three member avatars plus `+N`), team name, aggregate status, and `N bots`. Aggregate status uses the existing `teamBotStatus` rule.
- Member chips show short bot name and the shared status mark (three-bar working mark or waiting dot). Up to six chips fit on a wide window; remaining members collapse into a `+N` chip whose popover lists them. On narrow windows chips collapse behind a disclosure on the row.
- Hover or focus on a chip shows the full bot name and status. Clicking a chip opens that bot's main conversation; clicking the team row opens the team conversation.
- Standalone visible bots that are working or waiting appear as a final compact chip row; idle standalone bots appear only in summary counts. No team: show a quiet empty state with a `Create team` link to the existing dialog.

### Today's todos

- Header shows `Today's todos` and a count badge `done / total` (completed over total). Source note reads `Brief, added from chat`.
- List order: incomplete items in creation order, then completed items at the end. Default shows at most five items; if there are more, a `Show more (N)` toggle expands. A `Collapse` control restores the short list.
- Each row has a checkbox, plain text, and an optional small source label for `Brief` and `Chat`. Home-added items have no label. Long text truncates with an ellipsis and exposes full text on hover/focus.
- Toggle is optimistic and persists through `todo.set`; on failure, revert and show a quiet inline notice. Completed text is muted with strikethrough, but remains readable.
- `Add todo` opens an inline single-line input. Enter adds to today with source `home`; Escape or blur on empty text closes it; empty text is ignored. Text is trimmed and limited to 200 characters. New items appear at the end of the incomplete group.
- Footer hint explains that sending the add-to-todo phrase in chat also adds the item here.
- Empty state: just the add control and the hint; the count reads `0 / 0`.

### Approvals

- Data comes from the existing approvals snapshot and events, using the same pending set as the approval dock and sidebar badge. Order matches the existing dock.
- Default shows up to three pending rows. Each row: bot avatar and name, relative time, and a one-line summary built from the approval tool and summary text, truncated with an ellipsis. Hover or focus reveals the full summary; a quiet `View` action opens the originating conversation and scrolls to the approval.
- Actions reuse the existing approval decision path and labels per kind:
  - `ask` and `run`: primary `Approve`, secondary `Reject`.
  - `draft`: primary `Send`, secondary `Discard`.
  - Destructive approvals keep the existing confirmation step and are never resolved with one click from Home.
- After a decision, the row shows `Approved`, `Rejected`, or the matching draft result for about 1.5 seconds, then leaves the list. The count badge updates immediately; when zero it hides and the empty state reads `Nothing needs a decision.`
- `Show all` opens a sheet over Home with the full pending list, reusing the approval card component. Closing the sheet returns to Home. The sheet is reachable by keyboard and Escape closes it.
- Footer note: `Approving lets the bot continue. Rejecting stops the bot and it reports back.`

### Token usage

- Default period is 1 day; other options are 3, 7, and 30 days. Period and metric (`in+out`, `input`, `output`) are segmented controls with radio semantics.
- Headline shows total cost for the period and the token count for the selected metric. Cost stays the period's total cost in all three metric views because server rows carry cost per call, not per input/output; the metric toggle changes the token number and bar heights.
- Breakdown line: `input ... (cache ...), output ...` using cache read plus cache write for the cache figure.
- Bar chart has 6 to 12 buckets and scales to the selected metric. Hover or focus on a bar shows a tooltip with its time range, cost, and tokens. Without bucket data (an older server), the chart area is omitted and the rest of the card still renders.
- Bot/worker split: `Worker` is the `worker` usage kind; all other kinds count as `Bot`. Amounts and the thin split bar use period cost, as in the mockup; token share appears in the tooltip.
- Top sources: top three bots by the selected metric with their cost. Worker rows are aggregated as `Worker` because the current usage rows do not name individual workers.
- `Details` opens Settings > Usage, where the existing full table and CSV export live.
- If the server lacks `usage.tokens`, omit the card entirely rather than showing an update notice on Home.

### Connected devices

- Rows use `machine.list` when the server supports it, so a Mac that runs both app and daemon is one row, matching Devices settings. If `machine.list` is missing, fall back to `device.list` grouped by machine identity. Client-only machines (an iPhone paired as an app) show `App connected` and the note that it is connected only through the app and does not report device state such as battery or storage.
- The primary row always has state `online` and live capacity read at request time from `readLocalCapacity(primaryWorkers(db), { dataDir })` with `reportedAt` set to the server time, including GPUs and storage, in both `machine.list` and `device.list`. It never shows stale.
- The devices card refresh action requests fresh capacity with `machine.list` and `{ refresh: true }`. The server re-reads primary live capacity, forces a fresh probe for each ssh device even inside the 60-second kept-probe window, and returns the refreshed machines. Connected joined devices use their existing 30-second report interval; no new protocol frame is added for them. `machine.list` with `{}` keeps working for older clients, and `device.list` has no refresh parameter.
- Card meta reads online host count and attached client names, for example `2 online, iPhone app connected`. Online means the machine's daemon or app is online as already computed in Devices settings.
- Host rows show the device icon, online indicator, name, state, and four mini meters: CPU, RAM, GPU, storage. Values shown:
  - CPU percent = clamp(round(load / cores * 100), 0, 100).
  - RAM used = totalMemory - freeMemory, percent rounded; label shows `used/totalG` with one decimal.
  - GPU shows average utilization across reported GPUs and summed used/total VRAM. CPU, RAM, GPU, and storage are all collected by this implementation; a machine with no GPU sends an empty GPU list and hides that meter without leaving a gap.
  - Storage shows used percent from totalBytes and freeBytes.
- RAM is mandatory in every capacity report, as before; GPU and storage are collected by the local reader and the SSH probe in this work, not left optional.
- Meters show the last known CPU, RAM, GPU, and storage whenever `capacity` has them, including stale and offline devices; only the GPU meter hides when the capacity has no GPU list. Hover or focus shows exact values and the report time. A report older than the 90-second window or an offline device adds a `Stale` tag or `Offline` state and the report time on the row, with muted meter fills; the row's accessible label includes the state, stale notice, report time, and meters. A host without capacity shows `Device status is stale`.
- The card header has a refresh icon button to the left of `Details`. It requests `machine.list` with `{ refresh: true }` through desktop main IPC, spins and disables while busy or while the snapshot is loading, offline, or failed, and reloads the snapshot. A server that rejects the refresh field falls back to plain `machine.list` without an error; a server without `machine.list` reloads `device.list`; any other failure shows an inline notice.
- Default shows up to three machine rows, self and online hosts first, then clients. More rows collapse behind `N machines more`. Clicking a row opens Settings > Devices.
- Footer note: `Device state is the last value each device reported.`

## Data

### Decision: compose existing data clients, do not add `home.get`

Recommendation: Home reads each area from the client that already owns it. Do not add a single `home.get` RPC in this work.

| Area | Source | Freshness |
| --- | --- | --- |
| Teams, bots, statuses | assistant store plus `botStatus` / `teamBotStatus` | event driven, live |
| Approvals | existing approvals snapshot and `approval` events | event driven, live |
| Usage | `usage.tokens` on period or metric change | on demand, cached per period |
| Devices | existing `useServerDevices` snapshot (`machine.list` / `device.list`) | event driven on server change; on-demand refresh through `machine.list` with `{ refresh: true }` |
| Todos | new `todo.list` and local optimistic updates | on load and after writes |

Reasons:

1. **Live updates already exist.** Sidebar status and approval badges update from events. `home.get` would either poll, add another event stream, or show stale counts that disagree with the sidebar.
2. **Status is derived, not stored.** Working, waiting, and idle combine agent state, running turns, workers, approvals, and check-in timers in the renderer. Re-deriving this on the server duplicates rules that already exist in `teamRowStatus` and `botComputerModel`, and the two will drift.
3. **Cheaper failure handling.** Each card fails and retries alone. One `home.get` failure would blank the whole page, and an older server would reject the unknown method even though the rest of Home could still work.
4. **Different freshness per area.** Device reports arrive every 30 seconds, usage changes per model call, approvals and status change per event. A single snapshot forces one cache policy on all of them.
5. **Round trips are cheap locally.** Home opens once per view and makes at most four local requests, then mostly listens to pushes already received. The saving from one aggregated call is negligible on localhost or over the existing connection.
6. **Compatibility.** Feature detection is per existing method (`usage.tokens`, `machine.list`). An old server degrades one card instead of failing Home.

Alternative considered: a single `home.get` for desktop and a future mobile home. Rejected for now because mobile is out of scope and its first screen likely wants a smaller summary anyway. If mobile later needs one request, add a narrow `home.summary` then, after the desktop shape settles.

### New protocol: todos

Add protocol methods and the `todo` model in `packages/protocol/src/model.ts`. They need no key; the server is single-user and existing non-destructive methods follow this pattern. The model exports `TODO_TEXT_MIN = 1`, `TODO_TEXT_MAX = 200`, `TODO_DAILY_LIMIT = 50`, `TODO_SOURCES = ['home', 'chat', 'brief']`, and the `todo`, `todoText`, `todoDate`, and `todoSource` schemas.

```ts
type TodoSource = 'home' | 'chat' | 'brief'
type Todo = {
  id: string
  date: string          // YYYY-MM-DD, server-local calendar date
  text: string          // 1..200 characters, plain text
  done: boolean
  source: TodoSource
  createdAt: string
  doneAt: string | null
}
```

Methods:

- `todo.list`: params `{}` or `{ date }`; result `{ date, todos }`. Without `date`, uses the server-local date and returns it. Todos are sorted incomplete first by creation time, then completed by completion time, with row order as the tie breaker. At most 50 items are returned.
- `todo.add`: params `{ text, source? }`; result `todo`. Server-local today. Trims `text`. Whitespace-only text returns `invalid_params` (`a todo needs text`), and text over 200 characters returns `invalid_params` (`a todo is at most 200 characters`). `source` defaults to `home`; bots pass `brief` or `chat`. Identical unchecked text on the same date returns the existing item instead of adding a duplicate. The 50-item cap counts every item stored on that date; beyond it the call returns `conflict` (`a day holds at most 50 todos`).
- `todo.set`: params `{ id, done?, text? }`; result `todo`. Updates only the given fields and sets or clears `doneAt`. `text` is trimmed and validated like `todo.add`. An unknown id returns `not_found`.
- `todo.remove`: params `{ id }`; result `{}`. An unknown id returns `not_found`. Used for recovery and tests even if the first Home UI only toggles and adds.

Storage is a `todos` table with `id`, `date`, `text`, `done`, `source`, `created_at`, `done_at`, created by migration 101 with checks for the date shape, text length, source, and `done`/`done_at` consistency, plus indexes on date and `created_at`. No migration of old data. The server functions live in `apps/server/src/todos/todos.ts`; `localDate(now)` formats the injected clock in the server's local time zone.

Date rule: todos use the server-local calendar date everywhere: Home, the chat phrase, and the CLI. `todo.list` returns the date so the Home heading and list agree even if device and server time zones differ. This is confirmed and no longer an open question.

### Chat phrase and brief source

- Before creating a turn, the server checks a person's outgoing message in `sendPost`, trimmed and matched as a whole message. The patterns live in `TODO_ADD_PHRASE_PATTERNS` in `apps/server/src/todos/phrase.ts` with unit tests for each accepted form and rejected near misses.
  - English: `add <text> to my todo list`, `add <text> to todos`, and `put <text> to todos`. The phrase words are case-insensitive, and the captured text keeps its original case.
  - Korean: any of `\uD560 \uC77C`, `\uD560\uC77C`, `\uD560 \uC77C \uBAA9\uB85D`, `\uD560\uC77C \uBAA9\uB85D`, `\uD22C\uB450`, or `\uD22C\uB450 \uBAA9\uB85D`, followed by `\uC5D0 <text>` and one ending of `\uCD94\uAC00\uD574`, `\uCD94\uAC00\uD574\uC918`, `\uCD94\uAC00\uD574 \uC918`, `\uCD94\uAC00\uD574\uC8FC\uC138\uC694`, `\uCD94\uAC00\uD574 \uC8FC\uC138\uC694`, `\uCD94\uAC00\uD574\uC8FC\uC2ED\uC2DC\uC624`, `\uCD94\uAC00\uD574 \uC8FC\uC2ED\uC2DC\uC624`, or `\uCD94\uAC00`. The space between `\uCD94\uAC00\uD574` and a following `\uC918`, `\uC8FC\uC138\uC694`, or `\uC8FC\uC2ED\uC2DC\uC624` is optional.
  - Every form accepts optional trailing `.`, `!`, or `?`.
- The captured text is trimmed. On a match with text 1..200 characters: store the person's message in the same conversation as usual (including attachments and `replyTo`), add a todo with source `chat`, and post an `event` message with type `todo-added` and text `Added to today's list: <text>` in the same conversation. Do not create or queue a bot turn and do not call a model, including team routing. `conversation.send` returns the message id as `turn` because no turn exists. If the captured text is empty or over 200 characters, treat the message as a normal message. When today's list is at the 50-item cap, the `todo.add` error is returned and neither the message nor the notice is stored.
- Anything that does not match the whole message is a normal message and is not captured. This is a narrow shortcut, not natural-language extraction.
- CLI:
  - `classify todo add [--brief] <text>` calls `todo.add` with source `brief` when `--brief` is given and `chat` otherwise, then prints `added <id>  <text>`.
  - `classify todo list` calls `todo.list` for today and prints the date header, then `[ ]  <id>  <text>` or `[x]  <id>  <text>` for each item, or `no todos` when empty.
  - `classify todo done <id>` calls `todo.set` with `done: true` and prints `done <id>  <text>`.
  - `classify todo rm <id>` calls `todo.remove` and prints `removed <id>`.
  - The CLI reports the newer-server update message when the server does not support the todo methods.
- The built-in `Briefer` template runs `classify todo list` first when the briefing has concrete items due today, skips items already unchecked there, and adds at most three of the rest with `classify todo add --brief <text>`. Updating an already-created custom brief bot is out of scope; its prompt can opt in later.

### Usage buckets

Extend the `usage.tokens` result with an optional `buckets` array. The server always sends it; older servers omit it and older clients ignore it. Clients treat a missing field as a missing chart.

```ts
type TokenUsageBucket = {
  from: string
  to: string
  input: number
  output: number
  cacheInput: number
  cacheRead: number
  cacheWrite: number
  costUsd: number | null
}
```

Bucket rule:

- The window is `since` (the requested start) to `until` (the server time of the call). Buckets are consecutive and cover the whole window: the first starts at `since`, the last ends at `until`, and each bucket starts where the previous one ends. The last bucket is shorter when the window is not a multiple of the bucket size.
- A window of 48 hours or less uses 4-hour buckets. A longer window uses 1-day (24-hour) buckets; when that would exceed 31 buckets, the bucket size is `ceil(days / 31)` days, where `days` is the window length rounded up to whole days. Uniform buckets never exceed 31.
- An empty or reversed window returns an empty `buckets` array.
- Buckets are half-open `[from, to)`. A row at a boundary belongs to the bucket that starts there; the row at `until` belongs to the last bucket. Empty buckets are included with zero counts and `costUsd: null`.
- Counts are the sums of `input`, `output`, `cacheInput`, `cacheRead`, and `cacheWrite` in the bucket. `cacheRead` and `cacheWrite` coalesce missing calls to 0 in buckets, while rows keep null when no call reported them. `costUsd` is the sum of reported costs, or null when no call in the bucket reported a cost.
- `rows`, `skipped`, `posts`, existing usage settings, and CSV export are unchanged.

### Device capacity: CPU, RAM, GPU, and storage

Extend `deviceCapacity` and `deviceReport` with GPU and storage fields. Collection is required in this implementation, not optional or deferred; the fields stay optional in the wire schema only so older stored reports and older servers still parse and old clients ignore them.

```ts
gpus: Array<{
  name: string | null        // 1..120 characters when present
  utilizationPct: number     // 0..100
  memoryTotalBytes: number
  memoryUsedBytes: number
}> // max 8, empty when the machine reports no GPU
storage: {
  totalBytes: number
  freeBytes: number
}
```

- Local capacity reading and the SSH capacity probe always collect CPU, RAM, GPU, and storage. CPU and RAM come from the existing report fields and stay mandatory.
- Storage comes from the filesystem holding the data directory. The local reader takes the data directory from the daemon or CLI and falls back to the nearest existing ancestor when the directory is not created yet.
- GPU utilization and VRAM come from `nvidia-smi --query-gpu=name,utilization.gpu,memory.total,memory.used --format=csv,noheader,nounits` when present, with a short timeout, no privilege, and at most eight GPUs. On hosts with a GPU that is not queryable through `nvidia-smi`, the reader can use platform facts for the GPU name and memory where available and reports 0 utilization only when the platform reports idle; otherwise, and today on non-NVIDIA hosts, it sends an empty `gpus` list rather than guessing.
- A machine with no GPU sends an empty `gpus` array, so the field is present in every new report. A local report omits `storage` only when the filesystem stats fail or return invalid values; `gpus` is always present. Client-only devices (an iPhone app) report no capacity.
- This is a read-only probe with no new privilege. The probed values are stored with the existing capacity report and included in the existing state.
- `machine.list` machine parts carry an optional `capacity` with the same `deviceCapacity` shape, so Home reads capacity from the existing machines snapshot. Older servers omit it and older clients ignore it. Desktop main process passes capacity through the existing server devices snapshot (new required-in-practice fields on `ServerDevice` and machine parts, optional for old servers) so Home does not add another RPC.
- The primary device and machine part always carry live local capacity in `machine.list` and `device.list`: `readLocalCapacity(primaryWorkers(db), { dataDir })` with `reportedAt` set to the request time, including GPUs and storage. The stored `devices.capacity` column stays unused for the primary.
- `machine.list` accepts `{}` or `{ refresh: true }`; its result shape remains `{ machines, watermark }`. `{ refresh: true }` re-reads primary capacity, awaits `refreshSshCapacity` with a forced fresh probe for every non-revoked ssh device (bypassing the 60-second `PROBE_KEEP_MS` cache), and returns the refreshed machines. Connected joined devices are not sent a new request and report on their 30-second interval, plus immediately on reconnect. `device.list` keeps its `{}` params and still returns primary live capacity. Offline or stale joined and ssh devices keep their last known capacity, including GPUs and storage.
- The SSH probe keeps the `maru-capacity 1` header and the first four lines unchanged (cores, load, total memory, free memory), so an old server still parses the new probe and an old four-line probe still parses without `gpus` or `storage`. Extra lines follow the four core lines:
  - `maru-gpus <count>` followed by `count` lines of `name, utilizationPct, memoryTotalMiB, memoryUsedMiB`, at most 8. The script sends `maru-gpus 0` when `nvidia-smi` is absent or fails.
  - `maru-storage <totalBytes> <freeBytes>` measured with `df -Pk` on the remote `~/.maru` directory when present, otherwise the remote home directory.
- The parser validates the extended lines separately: invalid GPU or storage values drop only that field on the report, and core values stay required. CPU or RAM values that fail validation still reject the report.

## Security and approvals

- Home introduces no new permissions. Approval decisions go through the same approval resolution path, confirmation for destructive actions, and expiry rules as the approval dock.
- Sending from Home uses the existing conversation send path and target validation. No bypass of per-target routing rules.
- Todo text is stored and shown as plain text, never HTML or Markdown, and is validated to 1..200 characters. The chat phrase only adds an item and never invokes a model.
- Device metrics are read-only. GPU probing does not require sudo or a new daemon capability, and failure to probe only affects the GPU or storage field.
- The theme pill changes only local appearance preference, same as existing theme controls.

## Compatibility and failure

- Todos, usage card, and devices card each check their server capability independently and hide or show a compact unavailable line when missing. Home still opens on an older server with the composer and existing status cards.
- `home` view is a desktop renderer feature; no server feature flag is needed beyond the individual methods.
- If the server disconnects, cards keep their last data with an offline state on the server pill; approval actions and todo writes are disabled until connected. On reconnect, existing snapshots refresh and todos reload.
- Launch restore uses the existing last-chat path, so Home does not break the launch behavior on older servers or missing chats.

## Test plan

- Protocol and server: `todo.*` validation, dedupe, 50-item cap, server-local date handling, `doneAt`; chat phrase match in Korean and English forms and no turn created; usage bucket sizes, empty buckets, caps; capacity parsing with old and extended SSH output, CPU, RAM, GPU, and storage present, GPU absent, stale report; primary live capacity in both list methods and forced ssh probes on refresh; parsing old server results.
- Renderer logic: launch restores last chat, not Home; sidebar Home opens Home; summary counts match sidebar statuses; team overflow and chip collapse; todo ordering and count; approval kind labels and destructive guard; usage aggregation, metric and period switching, missing buckets; device percent math and stale hiding.
- Visual and interaction tests: 1600x900 dark and light match the approved layout; narrow widths stack correctly and page scrolls; theme pill; target picker; send status and failure; approval sheet keyboard and Escape; disabled states while offline.
- Manual smoke on a host server with Classify team, one SSH GPU machine, one iPhone client, and a host without GPU: check launch restores the last chat, live status changes, approval from Home, todo add and chat phrase, usage chart tooltips, device meters including RAM, GPU, and storage.

## Open questions

None. The three questions from the draft are resolved in the decisions above.
