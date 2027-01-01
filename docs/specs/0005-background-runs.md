# 0005. Background runs

- Status: draft
- Milestone: M1 (replacing the previous assistant setup)
- Issue: #7, #54 (remote runs), #102 (this Mac and remote together), #127 (prompts that start with a dash), #128 (launch timeout cleanup), #151 (bot notification on completion)
- Related: specs [0001](0001-assistant-panel.md)·[0003](0003-approvals-and-safety.md)·[0004](0004-memory-and-profile.md)·[0021](0021-orchestrated-jobs.md) (Workers: device-independent inline rows, the Worker pane, merge)·[0027](0027-classify-server.md)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.
- Updated 2026-11-23: the Runs list and the New run button were removed from Desktop because Workers cover them. A Worker showed up in both lists, the Runs list was per device rather than per bot, and New run did the same job as New Worker. The run machinery (run folders, tmux targets, attach, watching and control, the runner package) stays under Workers and terminals.
- Updated 2026-12-15: each Worker now runs on its own tmux server and session `maru-w-<worker id>` (spec [0093](0093-worker-tmux-server-and-resume.md)). Non-Worker runs and old Workers on `maru-runs` use the default server as described here; a target whose session starts with `maru-w-` selects `tmux -L <session>`.
- Updated 2026-12-22 (issue #2389): local desktop terminals use the `maru-term` session on their own tmux socket `-L maru-term`; remote terminals stay on the default server.

## Goal

An agent hands long coding and analysis work to a Claude Code background run, and reports the result exactly once when it ends.
A run is not an invisible headless process. It is an interactive Claude Code process inside a tmux window. The user watches the run live in Maru, types into it to change its direction, and can stop it. (PRODUCT.md §4.9)
The run directory, the states, and the report-once rule of the previous assistant setup carry over unchanged.

## User stories

- As a user, I want an answer right away when I give an agent a task, while the work runs in the background.
- As a user, I want exactly one notification when the work ends, whether it succeeded or failed.
- As a user, I want a run reported as "interrupted" when the server reboots or the process dies.
- As a user, I want the result report to be a short summary, not a long log.
- As a user, I want to see running work in the panel. (spec 0001)
- As a user, I want to open one run, watch its terminal screen live, and type into it to change its direction.
- As a user, I want to stop a run that is going wrong, right from the panel.
- As a user, I want to see the runs on the Mac that runs Maru and on a remote server in one list.
- As a user, I want to open a terminal on this Mac or on the server from Maru, and start a new agent run.

## Scope

| In (M1) | Out |
|---|---|
| Run directory convention | Spreading work across several machines |
| Run wrapper (one interactive Claude Code per tmux window) | Opening a live terminal from Web or iOS (M5, M6, PRODUCT.md §6) |
| Completion notification (server event → a new turn in the owner bot's conversation) | An agent typing into another run's terminal |
| Report once (`.reported` + idempotency key) | |
| Interruption detection | |
| Attaching to a running session from Desktop: watch, type (steer), stop | |
| Locations: this Mac and remote hosts at the same time (#102) | |
| New terminal and new run from Desktop (#102; New run removed 2026-11-23) | |

## Design

### Run directory

Each agent has a runs root, and one run is one directory.

```text
<runs-root>/<key>/          # key is <YYYYMMDD-HHMM>-<slug>, or the slug of a hand-started run
  started_at    # start time (ISO 8601)
  tmux_target   # tmux session:window name (for example maru-runs:<directory name>)
  ended_at      # time the run was judged complete
  exit_code     # process exit code. May be absent while the process is still open.
  tty.log       # all window output (pipe-pane). Includes ANSI codes. Never attached to a report.
  result.md     # summary the run writes itself. At most 15 lines.
  .done         # explicit completion mark the run leaves after writing result.md (optional)
  .stopped      # the user stopped it from Maru
  .reported     # mark that the report was sent
  meta.txt      # engine and owner bot. engine=… / owner_session=agent:… / notify=0|1 (with optional fields)
```

A run key (directory name = tmux window name) uses only `[A-Za-z0-9._-]` and does not start with `-` or `.`. It goes into tmux targets and remote shell scripts.

`result.md` holds what changed, the evidence of verification, and the problems that remain.

### States

An interactive process can stay open after it finishes its work. So completion is not decided by process exit alone.
**Ended = the process exited, or `.done` or `result.md` exists. Succeeded = ended, and `result.md` exists.** An interactive agent often stays open after writing `result.md`, so Desktop treats a run as ended when only `result.md` exists. The wrapper writes `ended_at` once when it judges the run ended, and does not change the state files after that.
The state is the first matching row from the top of the table. Whether the run was reported (`.reported`) is shown separately from the state.

| State | Condition |
|---|---|
| Stopped | `.stopped` exists (the user stopped it) |
| Succeeded | `result.md` exists, and `exit_code` is absent or 0 |
| Failed | `ended_at` or `.done` exists and `result.md` does not. Or `exit_code` is not 0 |
| Running | `started_at` exists, `ended_at` does not, and the tmux window and the wrapper are alive |
| Interrupted | `started_at` exists, `ended_at` does not, and the tmux window or the wrapper is gone |

### Run wrapper

- Non-Worker runs share one tmux session (`maru-runs`) on the default server, and each run has one window. The window name is the run directory name. Each Worker runs on its own tmux server `maru-w-<worker id>` (spec 0091).
- The wrapper takes the run directory, the working directory, and the brief. It creates the window (`new-window -d`), keeps appending the window output to `<run-dir>/tty.log` with `pipe-pane`, writes `started_at` and `tmux_target`, and returns at once.
- An interactive Claude Code runs inside the window. Its first input is an agent workflow skill and a self-contained brief. The brief tells the agent to write `result.md` and, when done, to end the process or create `.done`, in the assigned run folder only.
- The wrapper watches for process exit (success, error, crash, kill) and for `.done`. Whichever comes first decides completion, and the wrapper writes `ended_at` (and `exit_code` when known). After `.done` the window stays open so the user can keep watching.
- For an ended run, the server starts a new turn in the owner bot's conversation ("Report once" below). The webhook file of the previous assistant setup is not used.
- The agent starts the wrapper with one shell command and returns at once. It does not detach with `nohup` or a trailing `&`. tmux holds the run, so no separate detach is needed.
- A run also follows the workflow rules (verify before reporting done, review).
- If the ACP adapter (spec 0027 §2.3) is confirmed to give the same completion guarantee, ACP replaces the wrapper. (open question 1)

### Report once (decided 2026-11-17, #151)

A completion notification is an ended Worker starting one turn in the owner bot's conversation. The bot does not poll on a schedule (spec 0027 §2.3).

1. **Owner.** The owner bot is the bot of the turn that started the run. A hand-started run names its bot in `worker.start`, and a start that names none is refused. The server fills `owner_session=agent:…` in `meta.txt` with that bot (spec 0027 §2.3).
2. **On and off.** It is on by default. A run with `notify=0` in its `meta.txt` sends no notification. (The Desktop switch in Settings and the per-run box in New run were removed with New run on 2026-11-23.)
3. **Detecting the end.** This computer sees the end through `fs.watch` on the runs root (debounced), and a remote host through a list query every few seconds. A scan happens only when there is an event (or a refreshed remote list). Ended = `succeeded` · `failed` · `stopped` · `interrupted`.
4. **What is sent.** Only the run id, the location label and id, the outcome (succeeded, failed, and so on), the `result.md` path, and its first line as a summary when there is one. No secrets, no prompt, no `tty.log`.
5. **Once.** After sending, `.reported` is created. The request `key` is fixed as `maru-run-complete:<location>/<id>`, so the same run is reported once even when Maru is restarted. The server applies the same `key` only once. If sending fails, `.reported` is not created and the next scan tries again (spec 0027 §2.4).
6. **At start.** When Desktop starts, it scans every location once and reports the runs that ended without `.reported`.

### Panel display

- The panel gets the state from a Maru plugin tool that reads the runs root.
- The Activity tab shows chat runs and background runs as **one activity list**. A background or detached run is not a separate section; it is marked with a **Background** badge on its row (and the All / Background filter). A running row shows the bot, name, elapsed time, and the last terminal line. An ended row shows the state and the first line of `result.md`. Empty sections are hidden. (spec 0001, the live work section; issue #196)
- The Workers tab shows New Worker / New terminal, the Workers, and the open terminals. The separate run list and New run were removed on 2026-11-23; a Worker's run opens from its Worker pane, and the command palette's Open run in pane… still lists runs and terminals from every location.

### Live terminal

- Clicking a background run row in the activity list opens that run's live terminal in a workspace pane.
- The user watches the screen live, types to steer the run, and stops it with the Stop button.
- Stop first sends Ctrl-C, and closes the window if the run is still alive after a grace period. The wrapper writes `.stopped` and `ended_at`.
- Opening an ended run shows `tty.log` read-only.

#### Terminal engine (decided 2026-11-15)

Decision record: [ADR 0005](../adr/0005-terminal-engine-and-run-attach.md)

- The structure follows the Workspace reference repository (PRODUCT.md §8). The renderer has a terminal with an xterm.js-compatible API, and main has node-pty. tmux keeps the sessions. The reference repository keeps shells alive with a detached pty daemon, but Maru's runs are already inside tmux, so no daemon is needed.
- The engine is Ghostty. `ghostty-web` (MIT, libghostty-vt built to WASM, xterm.js-compatible API) is pinned to an exact version. `@xterm/xterm` is not used.
- The terminal engine is the one approved exception to the "own components on Radix" principle. The run list, toolbar, quick keys, confirmation dialogs, and theme are Maru's own code on Radix and the design tokens.
- The components are split into a reusable terminal that takes a transport interface (`TerminalView`) and a run-only wrapper (`RunTerminal`). The M2 terminal pane uses the same terminal with a different transport.

#### Transport (decided 2026-11-15: option B)

- The Desktop main process owns the terminal connection. The renderer only exchanges output and input over the typed preload bridge. (ADR 0003) Input and stop are accepted only from requests that come from the app's top-level renderer frame.
- main creates a view-only session that links just the one run window (`maru-view-…`, status line off) with `new-session` and then `link-window -k`, and attaches inside a pty with `tmux attach-session -f ignore-size`.
  - A grouped session over the whole runs session is not used. When a window closes, a grouped session moves to another run's window, so input could land in the wrong run. A session that links one window ends together with the run window.
  - Because the view session is separate, it does not change the current window of a client the user attached directly.
  - Because of `ignore-size`, it does not change the size while the user is attached directly. When only Maru is attached, the window follows Maru's size. When the user is attached at a larger size, Maru's screen may look cut off.
- Attaching to the same run twice shares one pty. When the last subscription ends, the pty and the view session are closed. When the app starts, it cleans up `maru-view-*` sessions that have no client.
- If the pty drops while the run window is alive, main reattaches a few times. A run stays in tmux across an app restart, so reattaching continues the screen.
- tmux holds the scrollback. Maru's tmux windows turn the alternate screen off, so full-screen apps keep their history in tmux. The wheel always goes to the view session's `copy-mode` and never sends keys to the program. copy-mode ends once it is back at the bottom, and typing in control leaves copy-mode first so the screen returns live. copy-mode is a state of the pane, so the screen of a directly attached user scrolls too. Copy and paste use Cmd/Ctrl+Shift+C when there is a selection and Cmd/Ctrl+Shift+V (Cmd+V on a Mac), through main's shared clipboard IPC (`clipboard:write-text` / `clipboard:read-text`). Paste keeps ghostty's bracketed paste. The app's permission handler (deny everything) does not change.
- Dropping a file or folder on a live terminal types its path, shell-quoted, as one bracketed paste. Several files are separated by spaces. On this computer the path is the file's own path. On an ssh location (a device or the home server) main uploads the file first to `~/.cache/maru/drops/<id>/<name>` on that machine, types the absolute path it wrote, and deletes drop folders older than 24 hours. Pasting an image with no text saves a PNG in that same folder and types its path. Pasting files from the file manager is the same as a drop. Plain text paste is unchanged. A file over the chat attachment limit (20 MB) is refused. The pane shows "Uploading…" while a copy runs, and a failure shows an error toast. A server Worker terminal uses this computer when the server is local, and uploads to the ssh host the app uses to reach the server otherwise.
- The session and window names in `tmux_target` allow only `[A-Za-z0-9._-]`, and the window name must equal the run directory name. They are passed to tmux only as an argument array. Without `tmux_target`, Maru looks at the window of the same name in the `MARU_RUNS_TMUX_SESSION` session (default `maru-runs`).
- The runs root is read from `MARU_RUNS_ROOT` (default `~/.maru/runs`). (This changes when open question 2 is decided)
- When a run is on a remote host, main attaches over the user's ssh (key login, `BatchMode=yes`). Decision record: [ADR 0007](../adr/0007-remote-runs-over-ssh.md). No new port and no new public route is created. On the same machine, it attaches to the local tmux directly.
  - The "location" decides where a run is. See "Locations" below.
  - The list is read again every 3 seconds while the Activity or Runs tab is visible. One read is one ssh command (over a shared ControlMaster connection) that returns the window list and the metadata of every run directory. The last line of a running run is picked from the tmux screen (`capture-pane`), leaving out the input box and hint lines.
  - An ssh error (unknown host key, rejected key, unreachable host) is shown as a sentence in place of the list.
  - A remote window keeps its shell after the agent ends, so a stop over ssh only sends Ctrl-C and does not close the window.
- **Watching and control.** A terminal opens as watching. main attaches as a read-only tmux client (`-f ignore-size,read-only`) and drops input. "Take control" reattaches read-write, and pressing it again returns to watching. Every switch is written to the audit log.

### Locations (decided 2026-11-16, #102)

Decision record: [ADR 0008](../adr/0008-workspace-locations.md)

- Every run and terminal has a location. It is this computer ("This Mac" on macOS, "This computer" on other systems) or a configured ssh host. This computer is always a location. Up to 8 remote hosts can be added.
- Each location has one source, and all of them run at the same time. The run list merges the runs of every location, newest first, with a location badge on each row. A location that cannot be read shows only its own problem in one line. Local runs stay visible when an ssh host is down.
- The renderer names runs and terminals with the keys `run/<location>/<id>` and `term/<location>/<id>`. A location is `local` or `ssh:<host>`. main checks the key at the IPC boundary and sends it to that location's source. Runs with the same name on two machines never mix.
- Settings → Workspaces sets this Mac's tmux session and runs root, the remote host list (host, tmux session, runs root), and the default location. The values live in `workspaces.json` under userData. When that file is missing, the older `runs-settings.json` is read. If it had an ssh source, that host becomes a remote host and the default location. `MARU_RUNS_HOST` now adds one remote host beside this computer, and `MARU_RUNS_TMUX_SESSION` and `MARU_RUNS_ROOT` are that host's values. Without a host they are this computer's values.
- A Mac app started from the Dock gets launchd's PATH, which lacks Homebrew. Fallback directories (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`) are on PATH immediately. The login shell's PATH replaces them when that shell returns. Opening a terminal does not wait for it.

#### New terminal

- "New terminal" in the Workers tab takes a location and a working folder (with a list of recent folders) and opens a terminal. The terminal is one window of the `maru-term` tmux session at that location. On this computer the session lives on its own tmux socket `-L maru-term`, so a stale or background-priority default tmux server never slows it down; remote terminals keep the default server. It attaches through a view session like a run, but it is the user's own shell, so it starts in control. It survives an app restart.
- ⌘T starts that IPC and the Ghostty WASM load together. The WASM module is compiled once per window, when the window opens; each terminal still gets its own instance (a shared instance in ghostty-web 0.4.0 stalls on resize). The pane draws its cursor before the shell prompt, so a slow login shell does not leave the pane blank. `tmux -V` for the app's tmux is logged after the open returns and is cached per location. Dev builds log the key press, IPC, shell, WASM, attach, first byte, and first paint (spec [0027](0027-desktop-performance.md)).
- When the location has no tmux, a login shell is started directly in a pty (local) or with `ssh -tt` (remote). This shell ends when it is closed or when Maru quits, and the screen says so.
- Close ends the window or the shell after a confirmation.

#### New run

Removed from Desktop on 2026-11-23 (Workers cover it). The launch script described here stays in the runner package, and the server still uses it to start Workers.

- "New run" in the Runs tab takes a prompt, an engine (Claude Code `claude`, Cursor CLI `cursor-agent`), a folder, and a location. It first asks the location what is installed (`command -v`), disables a CLI that is missing, and states the reason. Without tmux a run cannot start.
- On start, one POSIX `sh` script creates the run directory above (`started_at`, `meta.txt`, `prompt.txt`, `tmux_target`, `run.sh`), opens a window in that location's runs session, and starts the agent. `meta.txt` records `engine`, `owner_session` (when there is one), and `notify`. This computer and ssh use the same script. The key is `<YYYYMMDD-HHMM>-<first words of the prompt>`, with `-2`, `-3` added when it already exists.
- The window waits on a tmux `wait-for` channel until `pipe-pane` is attached, so `tty.log` holds the output from the first byte. `run.sh` writes `exit_code` and `ended_at` when the agent ends.
- The prompt is passed to the agent CLI after `--`. Both `claude` and `cursor-agent` read an argument that starts with `-` as an option, so without `--` the run fails at once.
- If the launcher is cut off by the 15-second exec limit or an error after it opened the window, the script trap and Desktop's `abandonLaunch` wake the `wait-for` channel and remove that window. A trap does not run on SIGKILL, so the launcher prints `W <key>` right after opening the window and cleans up by that key on failure.
- The end of the prompt names the assigned run folder as an absolute path, its run id, and `CLASSIFY_RUN_DIR`, and tells the agent to write `result.md` (15 lines at most) and create `.done` only in that folder, never in the working folder or another run folder. Completion files are read only from the assigned run folder.
- A started run appears in the list at once and opens as watching. Take control switches to steering.

#### State of this device

- The This Mac card in Settings → Workspaces shows whether this computer is a device registered with the main device (whether agents can act on this Mac). It reads the kind, online state, capacity, installed agent CLIs, and sign-in state from `device.list`. It is read-only and has a link to the add-a-device guide (spec 0027 §2.9).

#### Audit

- Desktop main writes attach, detach, control switches, stop, run start, and terminal open and close to `<userData>/audit/runs.jsonl` (file mode 0600). The prompt text is not recorded. Input is not recorded; the detach record holds only the number of input bytes. (spec 0003, "metadata only")

#### Find in terminal (decided 2026-11-16, #122)

- While the terminal has focus, Ctrl+F (⌘F on macOS) opens the find bar. This key is not sent to the shell. The Find button in the toolbar opens it too.
- Find searches the `ghostty-web` buffer (the current screen plus the local scrollback, about 2_000 lines at most). Older history held by tmux enters the buffer only after it is loaded with the wheel. It works the same for local and remote, watching and control, and the log view of an ended run.
- Enter / Shift+Enter moves to the next or previous match, and Esc closes the bar and returns focus to the terminal. The match is shown by scrolling to it and selecting it.
- When screen reader mode is on, `aria-live` announces the match count (or "No matches").

#### Accessibility

- Every control has a name, is reachable by keyboard, and shows focus. The quick keys (Enter, Esc, ↑, ↓, Tab, Shift+Tab, Ctrl-C) are buttons for touch and mouse users.
- `ghostty-web` draws on a canvas, so it has no accessibility tree. Instead, screen reader mode reads newly printed lines through an `aria-live` region. Navigating the whole screen is not supported yet. The find match count is read in the same mode.
- With `prefers-reduced-motion`, cursor blink and smooth scrolling are off.

## Security and approvals

- External actions inside a run (push, PR creation, publishing) follow the classification of spec 0003. Force-push, `--no-verify`, and bypassing a protected branch are forbidden.
- Merge and deploy need approval.
- Secrets and webhook keys never go into `result.md`, reports, or logs.
- Typing into a run is the same as running commands with the user's permissions. So only the person who opened that terminal can type. Agents and messages from other conversations cannot type into a run terminal (spec 0027 §2.7).
- The live terminal is not exposed outside the existing access model (PRODUCT.md §5.1). Attach start and stop are written to the audit log. A dangerous action inside a run goes through spec 0003 approval regardless of input.
- `tty.log` keeps everything that appeared on screen. The run directory is created readable by the user only (0700).

## Test plan

- With one short successful run, check that the completion event arrives once in the owner bot's session.
- Check that a run ending with `exit 1` is reported as failed.
- `kill -9` the wrapper during a run and check that the next scan reports it as interrupted.
- Scan the same completion twice and check that `.reported` and the idempotency key keep the event to one.
- End a run while the server is unreachable, then check that the next scan reports it after reconnecting.
- Leave the process open and write only `result.md` and `.done`, and check that it is reported once as succeeded.
- Check that a run with `notify=0` sends no notification.
- Attach from Maru to a running window and check that the screen changes live and that a typed instruction takes effect in the run.
- Press Stop in Maru and check that `.stopped` appears and the run is reported once as stopped.
- Restart Maru, attach to the same run again, and check that the screen continues.
- Configure this computer and an ssh host together and check that runs from both locations appear in Open run in pane… with their locations.
- Open a new terminal on this Mac, restart Maru, and check that it attaches to the same terminal again. At a location without tmux, check that a plain shell opens with a notice.
- Start a Worker on this Mac and check that its run directory, `tty.log`, `exit_code`, and `ended_at` appear and that watching and control work from the Worker pane.

## Open questions

1. Confirm with a prototype whether the ACP adapter and the Worker end event can replace this model (interruption detection, report once) (spec 0027 §2.3).
2. Decide whether the runs root lives inside the agent workspace or on a shared path.
3. Decide, together with spec 0003, how far unattended interactive runs with a permission-bypass flag are allowed.
4. ~~Terminal rendering~~ Decided (2026-11-15). The Workspace structure plus the Ghostty engine (`ghostty-web`); the terminal engine is the only exception to the UI principle. (see "Terminal engine")
5. ~~Transport options A and B~~ Decided (2026-11-15). Option B: a view session that links only the run window, plus `ignore-size`. (see "Transport")
6. Decide, when the wrapper is built, whether the runs session is named `maru-runs` as in this spec or `maru`. The viewer follows `tmux_target`, so either works.
