# 0027. Desktop performance: benchmark and the rules that keep it fast

- Status: accepted (with first implementation)
- Milestone: M2 Desktop workspace
- Issue: #332, #942, #1476
- Related: `scripts/bench-desktop.mjs`, `Thread.tsx`, `stableItems.ts`, `progressiveRows.ts`, spec [0012](0012-lean-runtime-and-cleanup.md) (memory), spec [0020](0020-thread-stick-to-bottom.md)

## Goal

Maru stays responsive as conversations grow. Performance is measured by a script anyone can run, so a regression shows up as a number, not as a feeling.

## Benchmark

`npm run bench:desktop` builds `apps/desktop`, launches it in fake mode (`?fake=1`, synthetic data, no Gateway), and drives it over the Chrome DevTools Protocol. On Linux without a display it runs itself under `xvfb-run`.

| Option           | Meaning                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `--runs <n>`     | Warm startup launches to take the median of (default 5); the bench also launches once cold with an empty compile cache |
| `--messages <n>` | Size of the long thread (default 600)                                                                                  |
| `--json <file>`  | Also write the raw numbers                                                                                             |
| `--skip-build`   | Use the existing `apps/desktop/out`                                                                                    |
| `--startup-only` | Skip the long-thread part                                                                                              |
| `--server-only`  | Measure only the Maru Server bot                                                                                       |
| `--gateway-only` | Measure only the fake-mode Gateway bot                                                                                 |
| `--blank`        | Measure an empty Electron window instead                                                                               |

The same flows then run for a Maru Server bot (plan task 1.16d of spec [0027-classify-server plan](0027-classify-server-plan.md)), and both print side by side in a Gateway bot and a Server bot column. The bench starts `FakeClassifyServer` (`apps/desktop/src/main/server/fake-server.ts`) in its own process and seeds two bots, one with the long thread made from the same text as fake mode (`fakeText.ts`). It launches the app without `?fake=1`, so the renderer uses the preload bridge, and pairs it the way a user does: `classifyServer.pair` with a code from the fake, then `POST /pair`, `maru-server.json`, and a signed `hello`. The measured launches reuse that profile. Every event takes the shipped path: protocol client, `ServerAssistant`, IPC push, renderer store. When the bench's send arrives, the fake streams the same ~320-word reply as fake mode with `message.delta` events, one word per 45 ms, then the `message` row and the `done` turn. No Gateway listens, so the composer is disabled (it waits for a Gateway connection, also for a server bot), and the bench sends through `window.classify.assistant.send`, which takes the same IPC path as the composer's send. The `--json` file keeps the Gateway numbers at the top level and adds a `server` object with the same fields.

The startup launches reuse one throwaway `HOME` and user-data folder (`MARU_USER_DATA_DIR`) per column: the first launch runs cold and fills the main-process compile cache, and the `--runs` launches after it run warm. The bench reports warm and cold launches separately, and clears the compile cache before the cold Server launch that follows pairing. Long-thread launches get their own throwaway profile. A Gateway URL nothing listens on is set, so a run never reads real settings, `~/.openclaw`, or a real Gateway. With `MARU_BENCH=1` the packaged app skips the Mac server manager, the URL scheme and the updater, uses the data folder from `MARU_USER_DATA_DIR`, and skips copying data from the old folder, so a packaged build can be measured without touching the installed app's state.

Before each run the bench waits for Linux CPU pressure (`/proc/pressure/cpu`) to stay under 40 ms in a 2 s window, and records the pressure in the JSON. Before the flows start it launches a blank Electron window and counts frames for 3 s; below 50 frames per second it stops with a message that the display is throttled. The streamed reply ends when the last four rows of the thread no longer hold a draft or progress line; streaming CPU time and frame gaps come from two separate replies, and a floor pass with no reply reports the harness's own main-thread cost. The idle row starts 8 s after the last scroll or reply, after a forced garbage collection.

What it prints:

| Area        | Number                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Bundle      | JS and CSS that `index.html` loads before first paint, and all JS chunks                                                     |
| Startup     | Renderer start, window shown (main-process uptime, also in the app log), chat interactive; warm and cold launches separately |
| Long thread | First open, reopen (latest messages on screen, and whole thread mounted), DOM nodes                                          |
| Streaming   | Main-thread time (script, layout, style) and slow frames while a ~320-word reply streams into the thread                     |
| Scroll      | Main-thread time and frame times for a scripted scroll through the thread                                                    |
| Idle        | Renderer main-thread time over 5 s with nothing happening, starting 8 s after the last scroll                                |
| Memory      | JS heap, and heap / DOM node / listener growth after 20 bot switches                                                         |

The Memory row also prints the resident memory of the app's whole process tree (main, renderer, GPU, and utility processes, from `ps`; not on Windows).

The numbers depend on the machine. Compare runs on the same machine, before and after a change. `&fakeLong=<n>` on the fake-mode URL adds the long thread for manual checks.

Four more scripts cover the causes behind a number and the extra measurements:

| Script                        | What it prints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run bench:profile`       | A CPU profile of one flow in fake mode (`--scenario stream`, `switch`, `scroll`, or `idle`; `--messages <n>`), mapped back to source files: self time by file and by function, and time in app functions with what they call. `--callers <name>` lists who calls a function. `--counts` prints how often each function ran instead, which shows what re-renders. `--out` and `--profile` save and re-read a profile.                                                                                                                                                                                                                                                                                               |
| `npm run bench:desktop-panes` | A Maru Server bot paired to a fake server with one running Worker, a Worker transcript conversation and the long thread. Opens Settings, reads the Worker transcript while the Worker updates, idles with the Worker pane open, opens a document, idles with one terminal and then two terminals (30 s each by default), and records RSS and PSS per process on Linux, renderer and main CPU, and request counts on the fake server. It also replays the redraw terminal fixture through `TerminalStateClient` and reports the time per frame. Options: `--runs`, `--messages`, `--transcript-rows`, `--worker-updates`, `--update-delay`, `--idle`, `--only settings,worker,panes,terminal`, `--json`, `--blank`. |
| `npm run bench:bundle`        | The JS files `index.html` loads before first paint, and which packages and app files they hold, from a source-map build.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `npm run bench:doc-text`      | Office text extraction of generated DOCX and XLSX files, in the calling thread and in the built worker: total time and the longest stall of the calling thread.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Baselines and regressions

`perf/baselines.json` holds the committed numbers and the margin each may grow by. `npm run check:perf` (run by the `build` job of `PR checks` after the build) compares the built startup JS, startup CSS and total JS sizes with their baselines and runs `apps/server/bench/baselines.mjs` against the seeded large database for the server's idle RSS, busy RSS, and turn start to model request. It fails past a margin. To raise a baseline on purpose, edit the file in the same PR and say why. Desktop timings are not guarded because CI has no Electron or display; they are measured with the commands in [docs/perf/2027-01-desktop-2.md](../perf/2027-01-desktop-2.md).

The `desktop-build` workflow runs `bench:desktop --startup-only` on a `macos-26` runner for each release and attaches `startup-mac.json` to the release, so the macOS startup number is recorded per release. The frame gate retries once when the rate misses 50 fps; a retry still between 30 and 50 fps records a warning and continues, and rates below 30 fps fail as throttled. The update eligibility check (`codesign --verify`) runs asynchronously, so the first window does not wait for it.

## Rules

### A thread renders only what changed

- Thread rows are memoised. The timeline is rebuilt from the store on every change, so `stableItems.ts` gives a row the same object as before when its content is the same. A new row kind needs no extra work as long as its item holds plain data.
- A component inside a row never subscribes to the whole assistant state. It uses `useAssistantSelector` with a selector that returns a stable value.
- A component that does not show a run's draft, progress, or steps does not render for a streamed token. The sidebar, the title bar and its menus, the workspace, and the app panel read `useSteadyAssistantState`, which keeps its value while only `runs` changes; its type has no `runs`, so such a component cannot read a draft by mistake. A component that needs one fact about the runs (a bot is working, a bot's computer is in use) reads it with `useAssistantSelector`. A streamed token changes `runs` and nothing else in the state (`store.test.ts`).
- Thread-level context (`ThreadContext`) must stay stable while only the streamed draft changes. A value derived from the timeline, such as the artifact versions map, is computed from the stable list of bubble messages, not from the whole item list, which changes with every token. `Thread.streamRenders.test.tsx` checks that delivered bubbles do not re-render while the draft grows.

### A long thread mounts a bounded window

- Threads longer than 60 rows mount the newest 60 first (reaching back to the NEW divider when there is one, up to the 160-row cap) and never mount the whole history. A transcript that arrives after mount, or a start key that no longer exists, falls back to that same bounded newest window.
- The mounted rows are a sliding window of at most 160 rows. Older rows mount in chunks between frames when the user scrolls near the top or loads older history; newer rows mount when the user scrolls near the bottom; the opposite end trims so the window stays within the cap. Each chunk is sized to block the main thread for about 24 ms. A chunk waits while the user is scrolling and runs once the scroll has been idle briefly, unless the thread is following the bottom. `progressiveRows.ts` holds the window and chunk arithmetic, and `scrollAnchor.ts` holds the wait.
- Jump to latest, sending, and closing find reset the window to the newest rows. Find, a quoted-message jump, and Home mount a bounded window around the target; End mounts the newest rows; Arrow Up on the first mounted row mounts one older chunk.
- The view does not move while the window moves or when a row above the viewport changes height: a thread that follows the bottom stays there, and any other position keeps the row under the pointer where it was (the row at the middle of the viewport when nothing is pointing), including when `scrollTop` moved between the measurement and the correction. Holding that row measures that one row.

### Off-screen rows stay ordinary boxes

- Rows outside the mounted window are not in the DOM. Mounted rows are ordinary boxes with their exact height.
- Message rows do not use `content-visibility: auto` or an intrinsic-size estimate. Skipped paint and estimated heights left missing text and unstable heights while a heavy thread streamed.

### Heavy code loads when it is used

- The Ghostty WASM module compiles once when the window opens. Each terminal still gets its own instance, because ghostty-web 0.4.0 stalls a shared instance after a terminal that held wide or emoji cells is freed. `node-pty` loads with the first terminal.
- Markdown and its highlighter load with the first message. One highlighter instance is shared by every message. Every screen imports `Markdown` with `React.lazy`; a static import from a pane puts the 380 kB chunk back in front of first paint.
- Saving or copying a page as Markdown loads its code (and the `yaml` package) when the menu item is chosen.
- `renderer/startupImports.test.ts` follows the static imports from the renderer entry and fails if they reach Markdown, the highlighter, `yaml`, the terminal engine, or CodeMirror.
- The document editor (CodeMirror, Lezer, the Yjs bindings, and the artifact pane styles) loads with the first artifact pane. The in-memory documents fake still loads Yjs at startup because `getDocumentsApi` is synchronous.
- The renderer bundle is minified.

### Formatting a date does not build a formatter

- `formatDateTime` keeps its `Intl.DateTimeFormat` objects by locale, options, and the current UTC offset, for at most a minute. The timeline formats a time for every message each time it is rebuilt, and building a formatter cost more than everything else in that rebuild. The minute and the offset in the key bound how long a changed system time zone can show the old zone.

### The main process does not parse documents

- The main thread serves every window, IPC reply, and terminal. Work that can take longer than a frame on a file the user did not write (office text extraction) runs in a worker thread (spec [0061](0061-file-pane.md)).

### No uncomposited infinite animation outside its own layer

- A label whose shimmer animates `background-position` sets `will-change: transform; contain: paint` in the same rule that starts the animation, so only running labels hold a layer. Stop the sweep once the reply text is already moving, and do not mount a hidden animation: the jump-to-latest dots exist only while their button is visible (`motion.test.ts`, `Thread.test.tsx`, `WorkTrace.test.tsx`).

### No clock above the text it changes

- A one-second clock lives in the element whose label it updates, not above a list or transcript, and a countdown runs only while its approval is pending. A connection round-trip time publishes on its own channel and is read only where it is shown, so a ping does not push the assistant index (`ApprovalDock.test.tsx`, `link.test.ts`, `pageVisible.test.tsx`, `WorkerRows.test.tsx`).

### No per-row popup root before hover

- A message row mounts its context menu, reaction menu, and toolbar only when it is one of the newest 24 rows, the active row, hovered or focused, or right-clicked. The mounted parts stay, and the empty `.message-actions` box keeps its height. Failed and unsent messages always show their actions (`MessageActions.test.tsx`, `messageActions.layout.test.tsx`).

### No `Suspense` for a dialog opened by a click

- A dialog opened by a click (Settings, the command palette, new bot, feedback, shortcuts, what's new) keeps its imported module in state and renders nothing until it arrives instead of rendering `lazy` under `Suspense`. A failed import shows the existing error toast and the next click tries again (`useDialogModule.test.tsx`, `AssistantPanel.dialogs.test.tsx`).

## Measurements

Linux x64 container under Xvfb (software rendering), Electron 45, 600-message thread, medians. Before is the commit that adds the benchmark, with the terminal engine still in the startup chunk.

| Measure                                           | Before            | After                       |
| ------------------------------------------------- | ----------------- | --------------------------- |
| Startup JS (all JS chunks)                        | 2219 kB (3305 kB) | 700 kB (1752 kB)            |
| Chat interactive, from process launch             | 770 ms            | 718 ms                      |
| Open the long thread at startup                   | 2973 ms           | 452 ms                      |
| Reopen the long thread: latest messages on screen | 2898 ms           | 291 ms                      |
| Reopen the long thread: every row mounted         | 2969 ms           | 3380 ms (in the background) |
| Streamed reply: main-thread time                  | 183.1 s           | 16.2 s                      |
| Streamed reply: script / layout                   | 169.2 s / 7.6 s   | 8.9 s / 2.2 s               |
| Streamed reply: frames slower than 34 ms          | 444 of 447        | 2 of 1246                   |
| Scripted scroll: worst frame                      | 383 ms            | 33 ms                       |
| Heap growth after 20 bot switches                 | 0.6 MB            | -7.5 MB                     |

Mounting every row takes a little longer in total than before because it now yields to the user between chunks. Renderer time while idle (about 350 ms per 5 s, before and after) is the three spinners of the fake data's running Workers under software rendering, not script.

### Server bot beside the Gateway bot

`npm run bench:desktop` on the same Linux x64 container under Xvfb, 5 startup launches, 600-message thread, medians, 2026-11-20:

| Measure                                           | Gateway bot (fake mode) | Server bot (fake Maru Server) |
| ------------------------------------------------- | ----------------------- | ----------------------------- |
| Chat interactive, from process launch             | 805 ms                  | 537 ms                        |
| Window shown (main-process uptime)                | 282 ms                  | 303 ms                        |
| Message rows in the DOM after open                | 610                     | 50                            |
| Open the long thread at startup                   | 519 ms                  | 339 ms                        |
| Reopen the long thread: latest messages on screen | 300 ms                  | 166 ms                        |
| Reopen the long thread: every row mounted         | 3913 ms                 | 213 ms                        |
| Streamed reply: main-thread time                  | 16.7 s                  | 10.8 s                        |
| Streamed reply: frames slower than 34 ms          | 3 of 1230               | 2 of 1285                     |
| Scripted scroll: worst frame                      | 50 ms                   | 167 ms                        |
| Renderer busy during 5 s idle                     | 421 ms                  | 65 ms                         |
| JS heap                                           | 109.6 MB                | 24.8 MB                       |
| Heap growth after 20 bot switches                 | -7.3 MB                 | -7.2 MB                       |

The columns do not measure the same amount of work. A server bot's chat opens with the newest page of 50 rows from `conversation.read` and loads older pages on scroll, while fake mode puts all 600 rows in the store. Fake mode also runs the demo Workers' spinners while idle. The server column's worst scroll frame is likely the older page that loads when the scroll reaches the top; its negative DOM node growth fits that, because the reopen goes back to the newest page (not traced frame by frame). The server column has no Gateway: the Gateway-offline banner is on screen, and the reply is sent through the bridge, not the composer (see Benchmark).

### Opening a terminal

Issue #845. ⌘T used to run the steps below one after another: the tmux script, then `tmux -V` (a log line), then `Ghostty.load()`, then attach. The login PATH lookup also blocked the first open, because the runs registry waited for it.

Measured on one Linux machine, medians of 10, before the change:

| Step                                                      | Median |
| --------------------------------------------------------- | ------ |
| Login PATH lookup (first open only)                       | 278 ms |
| `sh -s` creates the tmux window                           | 22 ms  |
| `tmux -V` (log only, before the IPC returned)             | 3 ms   |
| `Ghostty.load` in an Electron renderer, on every terminal | 9 ms   |
| Import of `ghostty-web`                                   | 11 ms  |
| Three attach tmux commands, then the first pty byte       | 15 ms  |
| Rendered prompt (`capture-pane` until a non-space glyph)  | 250 ms |

The rendered prompt is the shell's own startup (min 235 ms, max 280 ms). The first pty bytes, including a cursor, arrived with the attach: about 37 ms from the start of the script when WASM was not on that path.

After the change the module compiles once at window start (about 1 ms to compile the wasm bytes in Node, and one 9 ms `Ghostty.load` in Electron). A warm open runs the script in parallel with instantiating that module (median 21 ms), does not wait for `tmux -V` (the three attach commands were median 14 ms), and draws the cursor before the prompt. The first pty byte was median 38 ms. The rendered prompt stayed median 250 ms, and the pane is already up, so a slow shell shows a cursor instead of a blank wait. A warm spare tmux session was not added: creating the window is about 22 ms, not the main cost. No ssh host with a live ControlMaster was available on this machine, so that target was not timed. Dropping `tmux -V` removes one round trip from an ssh open.

Dev builds log `terminal open <key>: keyPress … firstPaint … ms`.

The issue #942 pass (November 2026) found and fixed a regression in streaming cost; its before and after numbers are in [docs/perf/2026-11.md](../perf/2026-11.md). The issue #1476 pass (December 2026) moved office text extraction off the main thread, stopped the app chrome from rendering for every streamed token, and took Markdown and `yaml` back out of the startup JS; its numbers are in [docs/perf/2026-12.md](../perf/2026-12.md).

## Test plan

- `stableItems.test.ts`, `progressiveRows.test.ts`: the row-identity and chunk arithmetic.
- `Thread.test.tsx`, `MessageActions.test.tsx`: unchanged thread behavior (stick-to-bottom, pill, keyboard, actions).
- `Thread.streamRenders.test.tsx`: delivered bubbles keep their render while a reply streams.
- `context.steady.test.tsx`, `store.test.ts`: the steady state keeps its value while a reply streams, and a token changes only `runs`.
- `startupImports.test.ts`: the renderer's static imports stay clear of code that loads on first use.
- `shared/i18n/runtime.test.ts`: one date formatter per locale and options, rebuilt after a minute.
- `scripts/bench-desktop.test.mjs`: option parsing, bundle accounting, the side-by-side rows, the fake server's seed, the streamed reply, and the process-tree memory sum.
- `scripts/bench-profile.test.mjs`, `scripts/bench-bundle.test.mjs`, `scripts/bench-doc-text.test.mjs`, `scripts/bench-desktop-panes.test.mjs`: the arithmetic of each script on small made-up inputs.

## Open questions

1. **Real macOS numbers.** The benchmark ran under software rendering. Startup, scroll smoothness with the vibrancy material, and mounted row window behavior with a trackpad need a run on the packaged macOS app.
2. **Full virtualization.** The mounted window caps the DOM at 160 rows, so scrollback memory stays bounded. A window centered on the viewport rather than sliding at the ends would cut layout work further but changes focus, find, and scroll handling.
3. **Streaming Markdown.** Each token re-parses the whole draft. This is small next to the costs above, but grows with very long replies.
4. **Whole-state subscribers.** Done for the sidebar, title bar, workspace, and app panel in the December 2026 pass (`useSteadyAssistantState`). `Conversation` still reads the whole state and rebuilds the timeline for every token; the composer and the right rail render with it.
5. **Startup order.** The main process spends about 40 ms of its own work before it creates the window (about 20 ms of that loading the Gateway settings and device key). On macOS the Keychain read may make that larger; creating the window first needs the connection IPC to be ready before the renderer asks.
