# Desktop and Worker measurements, January 2027

Issue #2001. This is the desktop and Worker part of the [fourth performance pass](2027-01.md). It measures the Electron app on Linux under Xvfb, profiles the slowest flows, and gives before and after numbers for the three changes made in this pass.

## Method

- **Machine.** One Linux x64 host, AMD Ryzen 9 9900X (12 cores, 24 threads, 58 GB RAM), Linux 7.0.0-48-generic, shared with other jobs (load average about 5 when the runs started). Node v24.24.0, Electron 45.7.0 under a local Xvfb (software rendering; no system packages installed). Compare before and after on this machine only.
- **Desktop bench.** `npm run bench:desktop -- --skip-build --runs 5 --messages 600 --json <file>` (spec [0027](../specs/0027-desktop-performance.md)), run five times before and five times after. Each invocation takes five startup launches (25 launches per column) and one long-thread pass per column; the tables give the median of the five run medians, with the spread (max - min) in parentheses. The Gateway bot column is fake mode; the Server bot column is a paired fake Maru Server over the shipped protocol path.
- **Settings, panes, and one running Worker.** `npm run bench:desktop-panes -- --skip-build --runs 5 --messages 600 --transcript-rows 50 --worker-updates 10 --update-delay 150 --idle 10000 --json <file>`. The script pairs a Server bot with a fake server that has a 600-message chat, a running Worker whose transcript conversation has 50 long messages (one server page), and a Worker view. Each run opens Settings (cold once, then four warm close/reopen pairs), opens the Worker pane, idles 10 s, sends 10 Worker progress updates 150 ms apart, opens a document and two terminals, and records the process-tree RSS, renderer task time and CPU from `/proc`, main-process CPU, and the requests the fake server received. Five runs before and five after; medians and spread (max - min). The process tree is the Electron app's main, renderer, GPU, and utility processes from `ps`; tmux is separate.
- **Profiles.** `npm run bench:profile -- --skip-build --scenario stream --messages 600` and `--scenario switch` and `--scenario long-stream`, plus `--counts` for stream. Each profile is one run of the flow; the sampled totals and function counts are reported as the evidence behind a change, not as a distribution.
- **Bundle.** `npm run bench:bundle -- --skip-build --top 25` on a source-map build. `npm run check:perf` runs the startup JS baseline.
- **Terminal diffs.** The panes bench replays the 48 states of `packages/protocol/fixtures/terminal-state/redraw.json` through `apps/server/src/terminal/screen.ts` to make the frames, then feeds each frame to the desktop main-process `TerminalStateClient` (`apps/desktop/src/main/server/terminal-state.ts`) five times and times each `receive`. 240 frames per run count.
- **Before and after.** Before is `origin/main` at `b86344f5`; after is the three changes below. The host was shared, so compare medians and spreads on this host, not with other machines.

## Desktop launch, long thread, and streaming

| Measure (ms unless noted) | Before Gateway | After Gateway | Before Server | After Server |
| --- | ---: | ---: | ---: | ---: |
| renderer starts loading | 221.0 (18.0) | 218.0 (6.0) | 220.0 (12.0) | 217.0 (9.0) |
| window shown (main-process uptime) | 262.0 (23.0) | 265.0 (21.0) | 279.0 (38.0) | 285.0 (35.0) |
| chat interactive (25 launches) | 491.0 (50.0) | 489.0 (24.0) | 434.0 (25.0) | 423.0 (23.0) |
| open the long thread at startup | 285.8 (40.0) | 293.4 (87.5) | 316.9 (152.6) | 304.7 (59.3) |
| reopen: latest messages on screen | 196.6 (20.6) | 193.0 (22.5) | 126.6 (14.4) | 136.8 (12.7) |
| reopen: whole thread mounted | 1451.7 (332.2) | 1410.0 (150.7) | 153.2 (13.3) | 160.6 (15.4) |
| streamed reply: main-thread time | 7532.4 (586.8) | 6993.1 (364.7) | 3528.9 (120.1) | 3205.6 (237.8) |
| streamed reply: script | 3702.2 (312.2) | 3299.1 (121.8) | 1416.8 (66.8) | 1124.2 (43.6) |
| streamed reply: layout / style | 451.9 (48.1) / 252.3 (15.4) | 436.7 (40.2) / 256.9 (25.4) | 194.4 (7.8) / 169.4 (6.1) | 190.2 (9.9) / 166.5 (12.4) |
| streamed reply: worst frame / slow frames (>34 ms) | 216.7 (100.0) / 2 (1) | 300.0 (49.9) / 3 (0) | 50.0 (33.4) / 1 (1) | 50.0 (16.8) / 1 (1) |
| streamed 20k reply: main-thread time | n/a | n/a | 8175.3 (563.7) | 7848.7 (264.6) |
| streamed 20k reply: script | n/a | n/a | 3400.0 (265.5) | 3066.0 (67.5) |
| streamed 20k reply: layout / style | n/a | n/a | 251.3 (24.6) / 458.1 (34.5) | 247.4 (11.8) / 449.2 (17.1) |
| streamed 20k reply: worst frame | n/a | n/a | 49.9 (16.7) | 33.3 (16.5) |
| scripted scroll: main-thread time | 1068.8 (100.7) | 1055.7 (97.9) | 548.0 (132.1) | 519.9 (54.3) |
| renderer busy during 5 s idle | 45.8 (8.9) | 45.2 (9.8) | 12.8 (2.8) | 13.5 (2.5) |
| JS heap (MB) | 105.8 (0.0) | 105.8 (0.1) | 28.3 (0.1) | 27.9 (0.0) |
| memory of all app processes, RSS (MB) | 975.1 (9.2) | 936.2 (13.2) | 811.6 (19.4) | 779.0 (9.0) |

Startup and reopen rows stayed within host variation on this shared host. The Gateway reopen-complete median moved from 1,451.7 to 1,410.0 ms; the Server bot's reopen moved from 153.2 to 160.6 ms and its thread is already one 50-row page, so that difference is near the measurement floor. The streamed reply's main-thread time fell for both bots: Gateway 7,532.4 to 6,993.1 ms (-7.2%) with script 3,702.2 to 3,299.1 ms (-10.9%), and Server 3,528.9 to 3,205.6 ms (-9.2%) with script 1,416.8 to 1,124.2 ms (-20.6%). The 20k-character Server bot reply fell from 8,175.3 to 7,848.7 ms (-4.0%) and script time from 3,400.0 to 3,066.0 ms (-9.8%). Frame p95 stayed 16.7 ms in both columns; the worst Gateway frame is one frame per reply and moved from 216.7 to 300.0 ms (2 to 3 slow frames out of about 1,250), not a settled change. The RSS drop was not a target of this pass; JS heap did not move, so treat it as session/host variation.

## Settings, panes, and one running Worker

Five runs of `bench:desktop-panes` before and after. Medians with spread (max - min) in parentheses over the five runs; Settings warm rows are 20 open/close pairs over the same five launches.

| Measure | Before | After |
| --- | ---: | ---: |
| Settings cold open | 401.7 (93.1) ms | 363.1 (22.6) ms |
| Settings cold task time | 265.8 (141.5) ms | 152.1 (43.2) ms |
| Settings warm reopen | 59.4 (40.5) ms | 48.6 (8.2) ms |
| Settings warm task time | 61.1 (55.3) ms | 37.1 (23.2) ms |
| Worker transcript open (50 rows) | 291.2 (167.5) ms | 154.6 (38.3) ms |
| `conversation.read` on transcript open | 1 (0) | 1 (0) |
| Worker updates: transcript reads per update | 1 (0) | 0 (0) |
| Worker updates: `conversation.read` / `approval.list` / `conversation.queue.list` in 10 updates | 10 / 10 / 10 | 0 / 0 / 0 |
| Worker updates: renderer task time in the 1.9 s window | 228.4 (159.9) ms | 44.8 (7.6) ms |
| Worker updates: renderer CPU in the window | 290 (220) ms | 80 (20) ms |
| Worker updates: main CPU in the window | 40 (10) ms | 10 (10) ms |
| Idle 10 s with Worker pane open: renderer task time | 123.0 (85.0) ms (1.2%) | 60.4 (7.4) ms (0.6%) |
| Idle 10 s: renderer CPU | 250 (140) ms (2.5%) | 190 (20) ms (1.9%) |
| Idle 10 s: main CPU | 10 (20) ms | 10 (10) ms |
| Chat only RSS (all Electron processes) | 669.5 (16.2) MB | 636.1 (18.6) MB |
| All panes open RSS (Worker pane, document, two terminals) | 735.6 (9.5) MB | 691.0 (12.0) MB |
| All panes: JS heap / DOM nodes | 28.5 (0.1) MB / 3,713 (0) | 28.3 (0.0) MB / 3,713 (0) |
| Terminal state diff: per frame median / p95 / max (240 frames) | 0.042 (3.715) / 0.245 / 3.75 ms | 0.044 (3.937) / 0.344 / 3.97 ms |
| Terminal state diff: per 48-frame run | 3.6 (3.9) ms | 4.1 (4.2) ms |

- **Worker transcript reads.** Before the change, each of the 10 Worker updates changed `updatedAt`, which triggered the transcript effect, a `conversation.read`, an `approval.list`, and a `conversation.queue.list` through Maru Server; after the change all three counts are zero per update and the transcript stays populated. The 1.9 s update window still includes the Worker pane's 1 s clock tick and sidebar polling; that is the remaining 44.8 ms.
- **Idle polling.** With one running Worker and its pane open for 10 s, the renderer spends 60 ms in tasks (0.6%) and 190 ms of process CPU (1.9%), and the main process spends 10 ms. The two 1 s `useNow` clocks and the sidebar's 5 s `workers.list` poll (one call per bot) account for the remaining work; it was measured and left as is.
- **Settings.** The fixes did not target Settings. The cold and warm ranges overlap the before ranges (cold 352.1 to 374.7 against 365.1 to 458.2 ms); treat the difference as host variation. Cold open is still about 360 ms against about 49 ms warm, so the first open's lazy chunk/load work is a candidate for a later pass.
- **Panes and memory.** The panes add about 66 MB RSS over chat only before (669.5 to 735.6 MB) and 55 MB after (636.1 to 691.0 MB), both software-rendered and dominated by Electron's base processes. The RSS rows moved down in the after session without a memory fix; the JS heap is identical within 0.2 MB, so do not read the RSS drop as a memory fix. No leak was observed; the after run's Worker pane, document, and two terminal screens were all mounted (50 transcript rows, 1 document, 2 terminals, 5 panes).
- **Terminal state diffs.** `TerminalStateClient.receive` costs about 0.04 ms per redraw frame (p95 0.25 to 0.34 ms), about 4 ms per 48-state redraw, 179 bytes per frame. It is cheap and was not changed.

## Changes

### 1. Stop forcing layout while a long thread mounts

`perf(desktop): stop forcing layout while a long thread mounts` ([PR #2039](https://github.com/chaeyn/maru/pull/2039)). `isScrollerVisible` read `getComputedStyle` on every ancestor and `clientHeight`/`scrollHeight` on every chunk commit, and `rememberAnchor` and `requestOlder` forced layout on every chunk too. The fix uses `Element.checkVisibility` when the browser has it, caches visibility from the existing observers, skips the anchor layout reads while the thread follows the bottom, checks the older-page guard before reading `scrollTop`, and skips writing unchanged edge-fade custom properties.

The switch profile (10 switches of the 600-message fake-mode thread) went from 25.7 s sampled with `isScrollerVisible` at 8.95 s self time to 15.4 s, with no visibility hotspot in the top self times; the mount path self time fell from 14.4 s to 8.7 s. `npm run bench:desktop`'s Gateway reopen-complete median moved from 1,451.7 to 1,410.0 ms; the Server bot's reopen is one 50-row page and stayed near 160 ms (153.2 before, 160.6 after).

### 2. Read a Worker transcript once per open

`perf(desktop): read a Worker transcript once per open` ([PR #2040](https://github.com/chaeyn/maru/pull/2040)). The Worker pane's transcript effect depended on `worker.updatedAt`, so every progress update reloaded the transcript, approval list, and queue over Maru Server. The effect now depends only on the store and session key; live message events still update the transcript. Test: `Workers.test.tsx` fails before the fix because `readSession` is called twice after a Worker update. The before/after rows above show 1 to 0 transcript reads per update, 0 of 30 RPCs in 10 updates, and 228.4 to 44.8 ms task time in the update window.

### 3. Keep chat chrome still while a reply streams

`perf(desktop): keep chat chrome still while a reply streams` ([PR #2041](https://github.com/chaeyn/maru/pull/2041)). `Conversation` subscribed to the whole assistant state, so every streamed token re-rendered the composer, model controls, message queue, Worker dock, and Conversation helpers even though only `runs` changed. `Conversation` now reads `useSteadyAssistantState`, selects the few run-derived booleans and queue objects it needs, and renders the timeline and bot-computer views in children that subscribe to runs. The stream call-count profile before/after shows the composer (`442`), `ChatControls` (`441`), `MessageQueue` (`441`), and `ComposerOverride` helpers (`2,646`) gone from the per-token renders; `Thread` and the draft Markdown still render per token as before. Test: the new case in `Conversation.queueSend.test.tsx` passes after the fix and fails if `WorkerDock` renders for draft-only updates. `npm run bench:profile -- --scenario stream --counts` is the evidence; the stream main-thread numbers in the table above are the five-run before/after.

## Bundle and startup

Startup JS moved from 1,735.0 to 1,736.7 kB (+1.7 kB), startup CSS stayed 306.0 kB, and all JS chunks moved from 15,113.7 to 15,115.4 kB. The startup JS is under the `perf/baselines.json` baseline of 1,707 kB with its 5% margin (limit 1,792.4 kB). The new work is renderer logic and a Node bench script; no new UI or screen was added, and the startup imports stay off Markdown, the highlighter, `yaml`, the terminal engine, and CodeMirror (`renderer/startupImports.test.ts` passes).

## Baselines

`perf/baselines.json` is not extended with chat interactive or streamed reply main-thread baselines in this pass. `npm run check:perf` runs in the `build` job of `PR checks` on `ubuntu-24.04` after `npm ci --ignore-scripts`, which has no Electron binary, no Xvfb, and no display, and the job measures only the built bundle (and the server baselines added in #2035). Chat interactive and streamed reply main-thread time need Electron under Xvfb and vary with host load and software rendering; they cannot be measured repeatably in that CI job. The existing startup JS baseline is guarded; adding desktop timing guards needs an Electron-capable runner.

## macOS manual step

Mac numbers were not measured in this pass; do not compare the Linux software-rendered numbers with a Mac. On a Mac with Node 24, `tmux` (`brew install tmux`), and a logged-in GUI session, from the repo root of this branch:

```sh
npm ci
npm run build:deps
npm run build -w @chaeyn/classify-desktop -- --sourcemap
npm run bench:desktop -- --skip-build --runs 5 --messages 600 --json desktop-mac.json
npm run bench:desktop-panes -- --skip-build --runs 5 --messages 600 --transcript-rows 50 --worker-updates 10 --update-delay 150 --idle 10000 --json panes-mac.json
npm run bench:profile -- --skip-build --scenario stream --messages 600 --top 30
npm run bench:profile -- --skip-build --scenario long-stream --messages 600 --top 30
```

The panes bench opens real tmux terminals in a temporary `TMUX_TMPDIR`; it does not touch the user's tmux server. The benchmarks launch the built `apps/desktop/out` app, not the signed package. For a before/after comparison on the Mac, repeat the same commands in a second worktree checked out at `origin/main` with its own `npm ci` and build.

## Open problems

- **Remaining streaming cost.** The draft Markdown is still re-parsed for the whole reply on every paced update, the timeline is rebuilt for every token, and `WorkerRow` still reads the whole assistant state (its row components rendered 459 times in the profile). On this software-rendered Linux host, an ~0.9 s share of the fake-mode stream profile is the benchmark's own `waitForStreamEnd` `querySelector` polling (0.5 s on the 20k-character stream); it is left in place so the numbers compare with earlier reports. The remaining stream cost is native DOM/layout work under Xvfb plus React/Markdown, not the chat chrome.
- **Settings cold open.** The first open is still about 360 ms against about 49 ms warm on this host. It was not profiled separately in this pass.
- **Worker idle clocks and sidebar polling.** With a running Worker and its pane open, the renderer still spends about 0.6% task time and 1.9% process CPU while idle (60 ms task and 190 ms renderer CPU in 10 s), mostly from the 1 s Worker pane and row clocks and the sidebar's 5 s `workers.list` loop; this is measured but not changed.
- **Long-thread mounting.** The Gateway fake-mode 600-message thread still mounts progressively and forces layout for progressive scroll placement; the switch profile's remaining 8.7 s mount is mostly React DOM updates and `scrollToBottom` layout under software rendering. Server threads page at 50 rows and do not take that path.
- **macOS and packaged app.** The desktop numbers are Linux Xvfb software rendering; the Mac manual commands above are the next step for real macOS and hardware-rendered numbers. The packaged app was not measured.
