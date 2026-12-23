# 0097. Halve desktop main-thread, reopen, Settings and idle cost

- Status: proposed
- Issue: #2045, and the open desktop leftovers of #2001. The last phase closes both.
- Related: [docs/perf/2027-01-desktop.md](../perf/2027-01-desktop.md) (the numbers the issue quotes), spec [0027](0027-desktop-performance.md) (the bench and the rules this spec extends), [0020](0020-thread-stick-to-bottom.md) (stick to bottom)

## Goal

Every metric in #2045 drops by at least half from a baseline measured on the same machine, with no visible change. The prototypes reach half on script time, reopen, Settings, and idle with a Server bot or a Worker pane open. Three rows need a decision:

- **Main-thread time of a streamed reply** falls 37% to 48% with nothing visible changed, and 54% to 65% for a Server bot if the "Working for" label stops its light sweep.
- **Chat interactive** falls 10% to 14%. An empty Electron window already uses most of the target.
- **Memory** cannot halve. An empty Electron window is above the target.

The choices are in [Decisions for chaeyn](#decisions-for-chaeyn).

## Method

- **Machine.** Linux x64, AMD Ryzen 9 9900X (24 threads), 58 GB RAM, kernel 7.0, Node v24.24.0, Electron 45.7.0, Xvfb with software rendering. The Mac is an Apple M4 (10 cores), 16 GB, macOS 26.7.1, Node 24.19.0.
- **Code.** origin/main at `b5387320`.
- **Harnesses.** `bench:desktop --runs 5 --messages 600` and `bench:desktop-panes`, five runs each. Tables give the median, with max minus min in parentheses.
- **The host is shared.** Other jobs moved absolute times by up to 2x between hours: unchanged code streamed the Server reply in 3,421 ms in the first session and in 2,321 ms about four hours later. So no before/after pair compares two sessions unless the text says so. Each pair ran in turn (before, after, before, after), and each run waited until the kernel reported less than 40 ms of CPU pressure in 2 s.
- **Prototypes.** Each fix was built as a throwaway patch behind a flag, all in one build, then measured alone and together. "Measured" means such a run. "Inferred" marks a value derived from measured parts. The patch is not in this PR.
- **Columns.** "Gateway" is the bench's fake mode, which keeps all 600 rows in memory. The OpenClaw Gateway itself is gone ([ADR 0013](../adr/0013-replace-openclaw-with-classify-server.md)), so no user reaches that column. "Server" is a paired Maru Server bot, which pages 50 rows. It is what people use.

## Baseline

First session, load average 6 to 10, before any change.

| Metric (#2045), Gateway / Server             |            Issue |                  Re-measured |
| -------------------------------------------- | ---------------: | ---------------------------: |
| Streamed reply, main-thread time             | 6,993 / 3,206 ms | 6,380 (472) / 3,421 (795) ms |
| Streamed reply, script                       | 3,299 / 1,124 ms | 3,392 (190) / 1,181 (252) ms |
| Streamed 20k reply, main-thread time, Server |         7,849 ms |             8,380 (2,550) ms |
| Reopen long thread, all rows, Gateway        |         1,410 ms |               1,490 (643) ms |
| Chat interactive from launch                 |     489 / 423 ms |       516 (24) / 447 (47) ms |
| Settings cold open                           |           363 ms |                  364 (33) ms |
| Renderer busy in 5 s after the scroll        |   45.2 / 13.5 ms |  49.0 (11.7) / 13.7 (2.0) ms |
| Renderer CPU with a Worker pane open         |             1.9% |                   1.0% (2.2) |
| RSS, chat only / all panes                   |     636 / 691 MB |       764 (40) / 855 (43) MB |

`/proc` counts CPU in 10 ms ticks, so the Worker pane row over a 10 s window moves in steps of 0.1%. The rows below use a 30 s window.

## Result of the prototypes together

Five interleaved runs of `bench:desktop` and `bench:desktop-panes` on a quiet host (load average under 1.5), every fix on, the label sweep kept. The only harness change is the end-of-reply check from Phase 0, on both sides.

| Metric, Gateway / Server                 |                     Before |                       After |      Change | Half?         |
| ---------------------------------------- | -------------------------: | --------------------------: | ----------: | ------------- |
| Streamed reply, main-thread time         | 3,864 (58) / 2,321 (94) ms | 2,365 (116) / 1,450 (61) ms | -39% / -38% | no, see below |
| Streamed reply, script                   |   1,924 (56) / 921 (25) ms |      770 (39) / 452 (25) ms | -60% / -51% | yes           |
| 20k reply, main-thread time, Server      |              6,018 (46) ms |              3,207 (122) ms |        -47% | no, see below |
| 20k reply, script, Server                |              2,674 (33) ms |                 801 (18) ms |        -70% | yes           |
| Reopen, all rows, Gateway                |                747 (56) ms |                 354 (25) ms |        -53% | yes           |
| Chat interactive (25 launches)           |    393 (108) / 333 (48) ms |      352 (91) / 285 (30) ms | -10% / -14% | no            |
| Settings cold open                       |                 353 (9) ms |                  72 (17) ms |        -80% | yes           |
| Worker pane open, renderer CPU over 30 s |         370 (200) ms, 1.2% |            80 (20) ms, 0.3% |        -78% | yes           |
| Settled idle, 5 s                        |  19.1 (1.6) / 8.0 (0.3) ms |   15.2 (0.8) / 2.7 (0.4) ms | -20% / -66% | Server only   |
| RSS after the bench                      |      924 (6) / 758 (13) MB |       823 (4) / 733 (12) MB |  -11% / -3% | no            |

The Settings and Worker pane rows come from the session before, with a composited sweep in place of the final one. Neither row draws a sweep.

The bench's own idle row moved from 35.1 (3.9) to 58.0 (31.3) ms for Gateway and from 9.7 (1.6) to 8.0 (2.3) ms for Server. It starts right after the scroll. In the "after" runs the heap fell from 106 to 41 MB and from 28 to 20 MB by the end of that window, so a major garbage collection most likely ran inside it (inferred). The settled row starts 8 s after load with no scroll, and Phase 0 makes it the idle row.

### What stands between the stream and half

The bench's frame counter forces a main-thread frame 60 times a second, which an idle app does not do. Without it, main-thread time per reply:

| Variant                               |       Server, 5 runs |   Server 20k, 3 runs |     Gateway, 5 runs |
| ------------------------------------- | -------------------: | -------------------: | ------------------: |
| Before                                |       2,303 (283) ms |       5,980 (151) ms |       3,498 (95) ms |
| All fixes, sweep kept                 | 1,456 (157) ms, -37% | 3,161 (334) ms, -47% | 1,843 (40) ms, -48% |
| All fixes, sweep at 15 steps a second | 1,212 (149) ms, -47% |  3,048 (57) ms, -49% |             not run |
| All fixes, no sweep                   |  1,070 (88) ms, -54% | 2,081 (195) ms, -65% | 1,835 (46) ms, -48% |

The Gateway and 20k "sweep kept" cells come from the set run just before. That set measured 2,458 (259) ms before and 1,387 (149) ms after for the Server, -44%.

The Gateway column draws no sweep while text streams, so that choice does not move it. Of its 1,843 ms, 193 is the harness and about 330 is layout over 610 rows. Net of the harness it falls 50%.

## Where the cost is

Ranked by what the fix saved.

### 1. Labels and dots that repaint every frame

While a reply runs, the "Working for" or "Thinking" label sweeps a highlight by animating `background-position` (`motion.css` `motion-shimmer`). Chromium cannot composite that property, so each frame repaints the label and updates the whole page's layer list on the main thread. The three dots inside the "jump to latest" button (`motion-dot-wave`) also animate, while the button is hidden.

| Server stream, all other fixes on, 3 runs   | Main-thread time |
| ------------------------------------------- | ---------------: |
| Today's animations                          |    1,843 (74) ms |
| Hidden dots removed                         |   1,609 (179) ms |
| Hidden dots removed, label on its own layer |   1,424 (102) ms |
| No label sweep at all                       |   1,296 (127) ms |

On their own, with the other code unchanged, removing both animations took the Server stream from 3,593 to 2,249 ms (2 runs each) and the 20k reply from 7,940 to 5,709 ms (1 run).

### 2. A reply is parsed twice and from the start on every update

`Markdown` gets the whole draft on each paced update. The 20k reply's profile has about 1,450 ms of micromark, mdast and unist self time and 871 ms of React. Parsing only the open end of the draft, once, took the 20k reply's script time from 3,053 to 1,675 ms (1 run). On the short Server reply, dropping the second parse took script from 722 to 585 ms (3 runs, the other fixes on).

### 3. Every token rebuilds the timeline

`ConversationThread` reads the whole assistant state, so each token runs `selectTimeline` over every message: 427 ms of the Gateway stream profile, 207 ms of the 20k one. Reading the draft only in the streaming row took the Server stream's script from 1,311 to 1,003 ms (2 runs).

### 4. Every message row mounts its toolbar

Each row mounts a context menu root, a reaction menu and a tooltip toolbar, hidden until hover. In a 600-row thread `.message-actions` holds 10,680 of 16,382 elements (65%). Opening the thread builds and styles all of them: the forced style pass in `maxScrollTop` (`Thread.tsx`) touched about 59,600 elements for 22,600 nodes, 36% of the reopen profile.

Mounting a row's toolbar on hover or focus, except in the newest 24 rows, took the page from 17,288 to 6,928 elements and the reopen from 732 (34) to 336 (19) ms (3 runs).

### 5. Settings waits for a React timer

The Settings chunk is imported behind `<Suspense fallback={null}>`. React holds back a Suspense reveal until 300 ms after the previous fallback. Importing the same chunk without `Suspense`, with no preload, opened Settings in 60 (14) ms against 357 (10) ms (5 runs). The task time is 64 against 128 ms. So about 300 of the 360 ms is a timer, not work.

### 6. Each terminal draws 60 times a second while idle

`ghostty-web` runs an unconditional `requestAnimationFrame` loop per terminal and redraws the cursor line each time. #2045 has no row for this, because the bench measures idle before it opens terminals.

| Idle for 10 s, 5 runs       | Today, all processes' CPU | Drawing on demand |
| --------------------------- | ------------------------: | ----------------: |
| Chat                        |                50 (20) ms |        30 (20) ms |
| Chat, Worker pane, document |               80 (110) ms |       140 (20) ms |
| And one terminal            |          4,050 (1,830) ms |       450 (30) ms |
| And two terminals           |          4,140 (2,020) ms |       550 (20) ms |

This is the largest idle cost in the app. The installed beta on the Mac, with a terminal and several Worker panes open, held its renderer near 100% CPU and its GPU process near 50% (read once with `ps` and `sample`, not a bench). That this loop is the cause there is inferred.

### 7. Timers that run with nothing to show

In an idle chat or Worker pane:

- `ApprovalDock` ticks a 1 s clock when no approval is pending.
- The server connection pings every 5 s and pushes the whole index to the renderer with the new round-trip time.
- `useJobSubtitles` calls `workers.list` once per bot every 5 s and always stores a new `Map`, which renders the sidebar.
- `WorkerPane` and `WorkerList` tick every second at the top, so one elapsed-time label re-derives 50 transcript rows.

### 8. Launch is a chain of short steps

Server bot, 25 launches per row on a quiet host, milliseconds after the process starts:

| Step                                 | Today | Window first, compiled code cached |
| ------------------------------------ | ----: | ---------------------------------: |
| Main bundle starts                   |    48 |                                 40 |
| Main bundle evaluated                |   108 |                                 88 |
| Electron ready                       |   130 |                                109 |
| Page starts to load                  |   180 |                                127 |
| First React render                   |   237 |                                180 |
| Thread on screen                     |   320 |                                264 |
| Two frames later, "chat interactive" |   344 |                                292 |

No step is longer than 85 ms. These rows ran in turn; the full bench above gives the official before and after. An empty Electron window with a blank page reaches the same "interactive" point in 126 (18) ms on the same host (10 launches), and its page starts to load at 78 ms.

### 9. Memory is mostly Electron

Chat only, five runs, MB:

| Process     |     RSS |     PSS | Private |
| ----------- | ------: | ------: | ------: |
| Renderer    |     220 |     158 |     124 |
| Main        |     194 |     114 |      83 |
| GPU         |     163 |      65 |      38 |
| Two zygotes |     125 |      29 |       2 |
| Network     |      82 |      26 |      13 |
| **Total**   | **781** | **392** | **260** |

RSS counts shared library pages once per process, so the total overstates real use by about two. An empty Electron window on the same host totals 586 (7) MB RSS.

### The bench is part of its own number

`bench:desktop` asks the page every 20 ms whether the reply has ended, with `querySelector` over the whole page, and counts frames with its own `requestAnimationFrame` loop. On the 600-row page the query alone cost about 1,046 ms of a 5,773 ms trace. With that query limited to the last rows, a streamed reply that renders nothing still costs 360 (34) ms for Gateway and 172 (27) ms for Server. Without the frame counter it costs 193 (27) and 65 (3) ms (5 runs each). No part of that is app work, and no app change can remove it.

## What could not be shown

### Mac numbers

Five runs of both benches finished on the Mac, and the timed rows are not usable. The bench saw 116 frames in a stream that has about 1,270 on Linux. An empty Electron window there also ran at 6 frames per second on a 120 Hz display, with the GPU on and off, with Low Power Mode off. So macOS limited the frames of every window started from that session, not Maru. What caused it was not found.

| Mac row, Gateway / Server, 5 runs |                        Value | Usable                       |
| --------------------------------- | ---------------------------: | ---------------------------- |
| Streamed reply, script            | 4,025 (902) / 4,189 (814) ms | as a throttled baseline only |
| 20k reply, script, Server         |             9,741 (4,545) ms | as a throttled baseline only |
| Chat interactive                  | 1,861 (534) / 1,753 (226) ms | no, waits for frames         |
| Settings cold open                |                 808 (194) ms | no, waits for frames         |
| Reopen, all rows, Gateway         |              13,454 (644) ms | no, waits for frames         |
| RSS, chat only / all panes        |       615 (3) / 690 (199) MB | yes                          |

The installed beta's own log gives "window shown" at a median of 493 ms over six launches (408 to 17,244 ms).

The packaged app was not benched. Launching it would manage the Mac's real Maru Server and register the app's URL scheme. Phase 0 makes both measurable.

## Decisions for chaeyn

1. **The sweep on the "Working for" label.** It is the largest cost left in a Server bot's stream, and it runs next to text that is already moving.
   - **A (recommended).** Stop it once reply text is streaming. The time keeps counting and the draft keeps its pulse. "Thinking" and tool steps before the text keep the sweep. The stream then reaches half: -54% measured with no sweep at all. Keeping it before the text costs a little of that, and this was not measured.
   - **B.** Run it at 15 steps a second. Measured at -47%, and the sweep looks coarser.
   - **C.** Change nothing visible and accept about -40% for the stream and -47% for the 20k reply.
2. **Chat interactive.** Half of today's 333 ms is 167 ms. An empty window takes 126 ms, which leaves about 40 ms for the whole app.
   - **A (recommended).** Take Phase 8 and accept a 10% cut as the target.
   - **B.** Also paint a saved picture of the last chat until the app is live. It would look ready earlier, but the first moments would ignore clicks. That is a visible change.
   - **C.** Keep the app running after its last window closes, so a reopen skips launch. First launch stays the same and the memory stays in use.
3. **Gateway rows.** Settled idle falls 20% there, not 50%. What remains is mostly garbage collection and visibility checks for 610 rows, in a mode no user reaches.
   - **A (recommended).** Judge idle and stream main-thread time on the Server column, and keep the Gateway column as a stress test.
   - **B.** Keep the target and window the thread, so that only nearby rows exist in the page. That changes find, selection across messages, and scroll anchoring, and needs its own spec.
4. **Memory.** Half of today's 764 MB RSS is 382 MB, below an empty Electron window (586 MB), so no change to Maru reaches it. The fixes lower a Server bot's total by 25 MB.
   - **A (recommended).** Report PSS per process next to the empty-window floor, and set no 50% target.
   - **B.** Open a separate issue for the part above the floor.

## Design and phases

One PR per phase. Phases 1 to 8 start from main and can run in parallel. Phases 2, 3 and 4 touch neighbouring lines in `Thread.tsx`, so the later ones rebase. Phase 9 comes last.

Each PR gives before and after medians and spreads from five interleaved runs on one machine. Percentages below compare with that PR's own "before". Each PR runs `npm run check`, and every phase that changes the renderer runs `npm run ui:audit` before and after with 0 new findings. `perf/baselines.json` does not change before Phase 9.

### Phase 0. Measure the app, not the bench

- `waitForStreamEnd` looks only at the last four rows of the thread, not the whole page.
- CPU time and frame gaps come from two separate streamed replies. The CPU pass runs no `requestAnimationFrame` loop.
- The idle row starts 8 s after the last scroll or reply, after a forced garbage collection.
- A `floor` row streams nothing and reports the harness's own cost.
- Before each run the script waits for low CPU pressure (Linux `/proc/pressure/cpu`) and stores the pressure during the run in the JSON.
- First the script counts frames for 3 s. Below 50 per second it stops and says the display is throttled.
- `bench:desktop-panes` adds idle windows with one and two terminals, a 30 s default window, and PSS per process on Linux.
- `--blank` measures an empty Electron window.
- `MARU_BENCH=1` makes a packaged app skip the Mac server manager, the URL scheme and the updater, and take its data folder from the environment.

Every later phase uses this harness for both sides, so the cheaper bench is never counted as an app gain.

Done when:

- The floor row is ≤ 250 ms of main-thread time per streamed reply for Gateway and ≤ 100 ms for Server (prototype: 193 and 65 ms).
- Five runs on main reproduce this spec's causes in the same order.
- Tests in `bench-desktop.test.mjs` and `bench-desktop-panes.test.mjs`: the end check on a small page, the frame gate, pressure parsing, PSS parsing.
- A main-process test: with `MARU_BENCH=1` the server manager and the protocol registration are not called.

### Phase 1. Stop repainting for labels and hidden dots

- `.step-title`, `.work-toggle-label` and `.typing-row-label` get `will-change: transform; contain: paint` in the same rules that start `motion-shimmer`, so only running labels hold a layer. The gradient, timing and colours stay as they are.
- `Thread.tsx` mounts the three dots only while the button is visible.
- If chaeyn picks 1A or 1B, the same PR applies it and updates `docs/design/components-chat-work.md`.

Rejected: a highlight moved by `transform` over a copy of the text. Its "Thinking" label matched today's within 23 of 255 levels per channel, but it cost more than the gradient in the same bench (2,306 against 1,662 ms with no sweep, 3 runs) because it adds two animated elements to every style pass.

Done when:

- Server stream main-thread time falls by ≥ 15%. With 1A, main with Phases 1 to 3 merged is ≤ 50% of `b5387320` on Phase 0's harness.
- During a stream with the button hidden, `document.getAnimations()` has no `motion-dot-wave`.
- Tests: `Thread.test.tsx` for the dots hidden and shown; a stylesheet test that each selector using `motion-shimmer` also sets `contain: paint`.
- `ui:audit` shows no clipped descender in a running label, in English and Korean.

### Phase 2. Parse only the open end of a draft

A new `StreamingMarkdown` renders the running reply:

```ts
type Rendered = {
  text: string;
  length: number;
  closed: ReactNode[];
  live: ReactNode[];
};
```

- It parses `text.slice(length)` once and turns each top-level block into React nodes from that same tree.
- The last two blocks stay live. Everything before them moves to `closed` and is never parsed again. Two, because `1. a` followed by `2` becomes one list when the `.` arrives.
- If the text has a link or footnote definition, or no longer starts with the closed part, it renders the whole text, as today.
- Plugins, components and URL rules are the ones `Markdown.tsx` uses, exported from there.
- The finished message still renders with `Markdown`.

The prototype gave the same DOM as `Markdown` at every prefix of 11 documents: setext headings, fences, tables, lazy quotes, raw HTML, loose and nested lists, task lists, references, footnotes, CRLF and Korean. Generated ids and whitespace between blocks were normalized.

Done when:

- 20k reply script time falls by ≥ 40%.
- `StreamingMarkdown.test.tsx` keeps the every-prefix comparison on those documents, plus a draft that is replaced rather than extended.
- `startupImports.test.ts` still passes.

### Phase 3. A token renders one row

- `StreamingRun` reads its own draft from the store. `usePacedText` subscribes there, so a token that arrives between two paced updates renders nothing.
- `ConversationThread` and `ConversationComputer` use a state that keeps its identity while only a draft's text grows. It changes when a draft becomes non-empty or empty, and on any step, status or progress change.
- Finished rows render in one memoized list, so a paced update does not walk them.
- `WorkerRow` (through `useWorkerModel`) and `WorkerPane` read what they show with `useAssistantSelector`.

Done when:

- Stream script time falls by ≥ 20% for the Server bot and ≥ 35% for the Gateway column.
- `bench:profile -- --scenario stream --counts`: `buildTimeline` runs at most once per run state change, not once per token.
- Tests: `Thread.streamRenders.test.tsx` (no finished row and no timeline rebuild on a token), `context.steady.test.tsx` (the first token and the last still change the state), a `WorkerRows` test (no render on another chat's token).

### Phase 4. Mount row actions on hover or focus

In `MessageBubble.tsx`, a row mounts its context menu, reaction menu and toolbar when it is one of the newest 24, is the active row, gets `pointerenter` or `focusin`, or is right-clicked. Once mounted they stay. The empty `.message-actions` box keeps its height, so no row changes size. Failed and unsent messages always show their actions.

Mounting rows as they scroll into view was tried and rejected: it moved the cost into the scroll and the seconds after it.

Done when:

- Reopen of the 600-row thread falls by ≥ 50%, and the page has ≤ 7,500 elements afterwards.
- Scroll main-thread time rises by ≤ 10% (prototype: 716 to 780 ms, +9%, 5 runs).
- Tests in `MessageActions.test.tsx`: hover, Tab, arrow keys, right-click and touch each reach every action on an old row, and focus moves into the toolbar on the first try.
- `messageActions.layout.test.tsx`: row height is the same before and after the mount.

### Phase 5. Open Settings without the Suspense wait

`AssistantPanel.tsx` keeps the imported Settings module in state and renders nothing until it arrives, instead of `lazy` under `Suspense`. The other dialogs loaded the same way (`CommandPalette`, `NewBotDialog`, `FeedbackDialog`, `ShortcutsDialog`, `WhatsNewDialog`) use the same small helper. A failed import shows the existing error toast and the next click tries again. Nothing is preloaded.

Done when:

- Settings cold open ≤ 120 ms, and ≤ 50% of before.
- Tests: the dialog renders in the commit after the import resolves, with fake timers not advanced; a failed import can be retried.

### Phase 6. Draw a terminal when it changes

The wrapper in `useGhosttyTerminal.ts` replaces `startRenderLoop` with a scheduler. One frame is requested on output, cursor blink, resize, theme change, selection, and pointer, wheel or key input. Scrolling keeps frames coming until the animation ends. A hidden or suspended terminal requests none. The override touches private fields, so a test pins `ghostty-web` 0.4.0's shape and fails on an upgrade that changes it.

Done when:

- Idle CPU of all processes with two terminals open falls by ≥ 80%.
- No frame is requested in 5 s by a suspended terminal.
- Tests: output, blink, resize, selection drag and smooth scroll each draw; an idle terminal draws only for the blink.
- `npm run e2e:terminal` passes.

### Phase 7. Stop idle timers

- `ApprovalDock` runs its clock only while an approval is pending.
- The connection publishes a round-trip time on its own channel, read only where it is shown. It no longer pushes the index.
- `useJobSubtitles` uses the existing `workers.watch`, and keeps its `Map` when no line changed.
- Elapsed times tick in the text element that shows them. `WorkerPane` and `WorkerList` have no 1 s clock of their own.

Done when:

- Renderer CPU over 30 s with a Worker pane open is ≤ 0.6%, and ≤ 50% of before. Main-thread time there is ≤ 50% of before.
- Server bot busy time in the settled 5 s idle row is ≤ 50% of before.
- Tests: `ApprovalDock.test.tsx` (no timer when empty), `link.test.ts` (a ping does not push the index), `pageVisible.test.tsx` (no `workers.list` poll), a `WorkerRows` test (the label advances and the row does not render).

### Phase 8. Open the window first

- The main process creates its window straight after Electron is ready, before it loads the identity and registers services.
- The preload waits once on a `main:ready` call before its first request, and the handler for it is registered before the window. Without this a fast page would call a handler that does not exist yet.
- The main entry becomes a small file that turns on Node's compile cache in the data folder, in a directory named by app version, then loads the bundle. A failure to write the cache is ignored.
- The bench launches once to fill the cache and reports cold and warm launches separately.

Done when:

- Warm chat interactive falls by ≥ 10% for a Server bot and ≥ 8% for Gateway. Cold does not rise.
- Tests: a request made before services are registered resolves after; saved bounds and the maximized state apply as today; an unwritable cache folder still launches.
- Checked by hand once: the cache works from a packaged `asar`. This spec measured an unpackaged build only.

### Phase 9. Report and close

- `docs/perf/2027-01-desktop-2.md` with before and after for every row, Linux and Mac, on Phase 0's harness.
- Mac rows need the frame gate to pass. Run them in a logged-in, unlocked session. If the gate still fails, report that and do not print the timed rows.
- A packaged run on the Mac with `MARU_BENCH=1`, and the installed app's idle CPU with its normal panes before and after.
- `docs/specs/0027-desktop-performance.md` gets the new rules: no uncomposited infinite animation outside its own layer, no clock above the text it changes, no per-row popup root before hover, no `Suspense` for a dialog opened by a click.
- If chaeyn picks targets above, they go into the report.

Done when every row is at its target or at the weaker one chaeyn accepted. This PR closes #2045 and #2001.

## Risks

- **Markdown prefix differences.** A closed block could later change meaning. The two live blocks and the definition fallback cover the cases found, and the every-prefix test guards them.
- **Row actions for assistive tech.** A screen reader's browse mode no longer finds buttons on old rows until the row has focus. The row's context menu key still works. Check with VoiceOver in Phase 4.
- **Private terminal fields.** See the pin in Phase 6. A missed draw looks like a frozen terminal, so `e2e:terminal` gates it.
- **Early window.** A slow disk now shows the empty window frame for longer. `ready-to-show` still gates `show()`.
- **Layers.** Each running label holds a small GPU layer. Phase 1 limits them to running labels.

## Out of scope

Mobile, the server, and any change to how a thread pages. No ADR: no storage, protocol, auth or dependency decision changes.
