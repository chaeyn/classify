# Background runs in the renderer

This folder holds the live run viewer from spec 0005 and the terminals that sit next to it.

- Every run and terminal has a location: this computer or a configured ssh host. A `SessionKey` (`run/<location>/<id>` or `term/<location>/<id>`) names it everywhere.
- `useRuns` polls `window.classify.runs.list()` while something that shows runs or terminals is mounted. The Runs list (`RunsSection`) and New run were removed on 2026-11-23 because Workers cover them.
- Code that opens a terminal calls `sessionOpened(key)`, not only `refreshRuns()`. Until a listing read after the open arrives, the key is in `useRuns().opening` and its pane attaches instead of reading its absence from the older listing as "This terminal ended when Maru quit." A refresh asked for while a poll is out runs another poll after it.
- The Workers rail (`../assistant/JobsPanel.tsx`) shows the open terminals (`TerminalsSection`). Opening one places it in a workspace pane.
- `SessionTerminal` shows one session in a workspace pane. A live run opens watching (read-only); **Take control** re-attaches it so you can type and stop. An ended run shows its `tty.log` tail read-only. A terminal opens in control.
- `WorkspacesSettings` is the Settings → Workspaces section (locations and the default location).
- When a run finishes, Maru Server sends one completion message to the owning bot (spec 0005 / issue #151). The renderer does not send it.
- `useGhosttyTerminal`, `TerminalScreen`, and `TerminalTransport` are the terminal engine. They know nothing about runs; `sessionTransport` connects them to the bridge.

## Terminal engine

The engine renders with `ghostty-web` 0.4.0 on a canvas. A transport returns one of three results from `attach`:

- `live`: the engine sends keystrokes, resizes, and wheel scrolls to the transport.
- `log`: the engine writes the text once and turns input off.
- `error`: the engine shows the reason and offers **Reconnect**.

Colors and fonts come from the design tokens (`--surface-sunken`, `--text`, `--accent`, `--font-mono`, `--text-md`). The engine reads them again when `<html>` changes `data-theme`, `class`, or `style`, and rebuilds the terminal, because `ghostty-web` ignores theme changes after `open()`.

The engine works around these `ghostty-web` 0.4.0 problems:

- Shift+Tab sends a plain tab, so the engine sends `CSI Z` itself.
- Terminals that share one WASM instance can stall for more than 10 seconds on a resize after another terminal is disposed. Each terminal loads its own instance.
- The app's permission handler denies `navigator.clipboard`, so Ctrl+Shift+C / Cmd+C (when there is a selection) and Ctrl+Shift+V / Cmd+V go through the shared main-process clipboard bridge (`clipboard:write-text` / `clipboard:read-text`). Paste uses ghostty's `paste()` so bracketed paste stays intact; Edit menu and OS context-menu Paste are captured the same way.
- There is no search addon, so Find (Ctrl+F / ⌘F, or the toolbar button) scans the local buffer (including scrollback) in our own code, scrolls to the match, and selects it.
- App shortcuts (⌘T, ⌘W, ⌘K, …) must not be encoded into the PTY. ghostty-web 0.4.0 `stopPropagation`s encoded chords, which blocked the window handlers. The custom key handler returns true for chords from `terminalDefersToApp` (pane keys + shell shortcuts + other macOS ⌘ chords) so only `preventDefault` runs and the event still bubbles.

Under tmux the scrollback belongs to tmux, not to the terminal. The mouse wheel puts the pane in tmux copy mode. Scroll back to the bottom, type in control, or press `q` to leave it. Full-screen apps keep their history because Maru's tmux windows turn the alternate screen off, and the wheel never sends arrow keys to the program.

## Accessibility gap

The canvas renderer has no accessibility tree. A screen reader cannot read the terminal grid, only the hidden input that `ghostty-web` labels "Terminal input". The viewer narrows the gap this way:

- The terminal container is a `role="group"` labelled "Terminal for run <name>".
- **Screen reader mode** in the toolbar adds an `aria-live="polite"` region. Every 500 ms at most, it announces the lines that appeared on screen, up to 10 at a time. A line that is already on screen is not announced again. Spinners and clocks that redraw a line can make it chatty, so the mode is off by default. While Find is open, the same region announces the match count instead.
- Every button has a label, and the quick keys have names such as "Send Up arrow".
- With `prefers-reduced-motion`, the cursor does not blink and scrolling is not animated.

A full fix needs a text mirror of the grid that a screen reader can browse. `ghostty-web` 0.4.0 does not provide one.
