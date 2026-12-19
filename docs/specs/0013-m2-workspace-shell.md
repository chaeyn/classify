# 0013. M2 workspace shell

- Status: draft
- Milestone: M2 (Desktop workspace)
- Issue: #112
- Related: [PRODUCT.md](../PRODUCT.md) §6 and §9, [DESIGN.md](../../DESIGN.md), ADR [0010](../adr/0010-tiled-pane-layout.md), ADR [0014](../adr/0014-workspace-tab-groups.md), specs [0005](0005-background-runs.md)·[0021](0021-orchestrated-jobs.md) (Workers rail replaces Activity/Runs split), issues #114–#124

## Decisions

Decided on 2026-11-16:

| # | Question | Decision |
| --- | --- | --- |
| a | What tiles? | Only the center column. The sidebar and right rail stay. The chat is a pane. |
| b | What does a restart restore? | The last layout only. Named layouts (#118) are out of M2. |
| c | Windows | One main window. Any pane can pop out into its own window, for example to put a terminal on another monitor, and dock back. |
| d | Browser | An in-app browser pane for the human. Logins persist in an app session partition. Links from chat and terminals open in a browser pane by default, with "Open in Aside" (the system default browser) as an option. Agent control of the pane comes later. |
| e | M2 exit | 5 days using only Maru for terminals and agent runs, with no separate terminal app. Target: end of December 2026. |
| f | Rail tabs | Activity, Runs, Memory, as in the mock. Subagents becomes a section of Activity. Library moves to the chat pane's header menu. |
| g | Tabs (2026-11-20) | New terminals, runs, links, Workers, subagent follow-ups, and ⌘T open as browser-style tabs in one default tab group beside the chat, not as new panes or windows. A tab can move to its own pane or window and back. ⌘1–⌘9 switch tabs; bots move to ⌘⌥1–⌘⌥8. See Tab groups. |
| h | One side area (2026-12-14) | The Worker detail is a tab in the side area, never a third column. The chat keeps `--chat-min-width` (480px) and the side area `--secondary-min-width` (360px). When the window cannot hold both, the sidebar collapses to the rail first; if it still cannot, the side area becomes a trailing overlay over the chat with a scrim. |

## Goal

Turn the Desktop window from a fixed sidebar, conversation, and rail into a workspace where the chat, terminals, runs, and web pages sit side by side in tiled panes, and any of them can move to its own window. It should be the app a user opens every day for agent work.

## Visual target

A mock was accepted for M2. It keeps the quiet near-black look of the current assistant app: a bot avatar grid and recent chats on the left, a center column split into panes, and a collapsible rail on the right. Implementing PRs match these shots. Token values in the mock are not adopted; DESIGN.md tokens stay.

| Shot | Shows |
| --- | --- |
| ![Default layout](../design/m2/default.png) | Chat pane on the left half; a run pane (watching, with the floating pill) over a browser pane on the right half; rail on Activity. The browser pane's header gains navigation and an editable address (see Browser pane). |
| ![Command palette](../design/m2/palette.png) | ⌘K palette over the workspace, bots with one-line previews and ⌘1–⌘8 hints. |
| ![Terminal find](../design/m2/find.png) | ⌘F find box in the run pane with match count, previous, next, and close; matches highlighted. |

All names and content in the shots are synthetic.

## User stories

- I keep the chat with a bot open on the left while its run streams in a terminal pane on the right, and the dev server page sits under it.
- I pop a terminal out to my second monitor, work there, and dock it back when I am done.
- I split, focus, move, and close panes from the keyboard without touching the mouse.
- I quit Maru and open it again; the same panes and windows come back with the same chats, terminals, runs, and pages, and I am still logged in.
- I press ⌘K and either jump to a bot or run a workspace action such as "Split right" or "Open URL in pane".
- I search a terminal's scrollback with ⌘F.
- I click a link in a chat or a terminal and it opens in a browser pane; when I want my usual browser, I choose "Open in Aside" or ⌘-click (Ctrl-click on Linux and Windows).

## Scope

| In | Out (later or never) |
| --- | --- |
| Split tree of panes in the center column | Tiling the sidebar or the rail |
| Chat, terminal, run, browser, and artifact panes (specs [0035](0035-artifacts.md) and [0040](0040-documents-and-knowledge.md)) | |
| Pop a pane out to its own window and dock it back | Splits inside a popped-out window |
| Restore the last layout, including popped-out windows | Named layouts (#118) |
| Keyboard split, focus, move, maximize, close, pop out | Tab groups nested in tab groups, tabs in a popped-out window |
| ⌘K palette with workspace actions | Agent control of the browser pane |
| Tab groups: open, switch, close, reorder, move to a pane or window and back | |
| ⌘F find in terminal and run panes | Find in page, devtools, extensions, per-site permission prompts |
| Browser pane with persisted logins, address suggestions, history, downloads, zoom | Sync with the system browser's cookies or bookmarks |

## Layout model

- The main window has three regions: title bar, sidebar, and workspace. Focused 1:1 chats can also show the bot information panel on the right, without a reserved margin when closed. The sidebar still resizes and collapses as in M1.
- The workspace holds a split tree. An inner node splits its area into a row or a column of two or more children with fractional sizes. A leaf is one pane or a tab group. ADR 0010 fixes the data shape; ADR 0014 adds the tab group.
- Every pane shows one thing. A tab group shows one of its tabs at a time under a tab strip (see Tab groups).
- The default layout is one chat pane, so a fresh install looks like M1.
- The chat is one fixed column. It is the whole workspace when it is alone, and the left child of the root row when other panes are open. Closing, moving, popping out, or maximizing it does nothing. Splitting while it is focused opens the new pane to its right.
- A pane is at least 240 px wide and 120 px tall. When the window is too small for the tree, the focused pane fills the workspace and the others stay in the tree; focus keys and the palette still reach them.
- Closing a pane removes only that leaf. A split collapses only when it is left with one child, and the remaining panes keep their ids, contents, and order. Splitting, closing, or moving a pane never remounts the other panes: each pane body renders into its own host element that the tree slot adopts, so a chat keeps its Worker dock and unsent text, and a terminal keeps its screen (#325).
- Opening a chat from the sidebar fills the focused chat pane in the main window, or the most recently focused one, and reveals it when a side pane is maximized. Opening a run, terminal, or link focuses the pane or tab that already shows it, in whichever window. Otherwise it fills a focused New pane picker or empty browser pane, or else opens as a new tab in the default tab group. A page's new-window request opens as the next tab after its opener.

## Tab groups

- A tab group is a leaf of the split tree that holds an ordered list of panes and the id of the active one. Only the active tab shows; the others stay mounted and suspended like a concealed maximized sibling, so a terminal keeps its screen and a page keeps its guest.
- The default tab group is the group that holds the focused pane, or else the first group in the tree. When there is none, the first tab creates one by splitting the focused pane to the right, so a fresh chat gets the chat on the left and the tabs on the right.
- ⌘T opens a New pane picker as a tab in the default group (an open picker is focused instead). New terminal, Open URL in pane, chat and terminal links, and the rail open tabs the same way. A Worker row, a Worker card, the subagent chip, a subagent follow-up, and the palette's Open Workers action open a Worker or subagent tab in the same group; the same Worker focuses its existing tab. Split right and Split down still make separate panes.
- A tab group created beside a lone chat starts at a modest share (0.72 chat, 0.28 side). A choice that fills a New pane picker widens it to 0.58 / 0.42 unless the person has already dragged the divider. Worker and subagent tabs open at the wider share at once. Sizes are saved with the layout.
- A row that holds the chat keeps 480px for the chat and 360px for the side area. Below the sum, the sidebar collapses to the rail; below the rail budget, the side area shows as a trailing overlay with a scrim while its panes keep focus.
- Focusing a tab makes it active. Closing the active tab activates the tab to its right, else the one to its left, and focus follows. Closing the last tab removes the group, and the split collapses as for a pane. A terminal tab keeps the close confirmation.
- Move to new pane puts the tab into its own pane to the right of its group. Move to window pops it out as any pane. Move to tabs puts a plain pane, or a popped-out window, back into the default group (a plain pane with no group becomes a one-tab group). Tabs reorder in their strip. Each of these is a store action (`moveTab`, `detachTab`, `mergePaneIntoTabs`) for the drag gestures to reuse.
- The strip is a `tablist` labelled "Tabs"; each tab is a `tab` with `aria-selected` and `data-tab-id`, and its pane slot is the `tabpanel`. Click, ⌘1–⌘9, ⌘⇧[ / ⌘⇧], arrow keys inside the strip, or the palette switch tabs. Right-click a tab for Move to new pane, Move to window, and Close tab; the pane header's Move pane menu has the same moves.
- A tab group has one header row: the strip. The strip sits on `--bg-chrome`, the same surface as the title bar, and each tab uses `--radius-base`. The pane body under the strip stays on `--bg-pane`. The active tab's pane actions (Find, Move pane, Pop out, Maximize) and its status sit at the strip's right side, and the pane itself shows no title row. The tab's close button replaces the pane's Close. A browser tab keeps its toolbar (Back, Forward, Reload, address) under the strip, on the same `--bg-chrome`. New tab sits one `--space-1` after the last tab. A long title ellipsizes within `--tab-max-width` and does not widen the list. When the strip is narrower than the tabs, the list shrinks and scrolls, and a tab still shrinks to the list so its close button stays in view.
- Drag gestures reuse the same store actions. A pointer drag starts after 4 px and shows a ghost of the tab under the pointer; every page stops taking pointer input until it ends, as for a separator drag. Esc, a lost pointer, or a lost window focus cancels it with no change.
  - Over a tab strip, an insertion marker shows where the tab lands. Dropping there reorders it in its own strip (`moveTab(id, index)`) or moves it to that group (`moveTab(id, index, groupId)`).
  - Over the outer quarter of its own group's pane area (when the group has two or more tabs), an edge indicator covers the half the tab will take. Dropping there splits it out on that side (`detachTab(id, { kind: 'pane', direction, side })`).
  - Released outside the main window, the tab pops out into its own window (`detachTab(id, { kind: 'window', title })`).
  - Dragging a plain pane's header title onto a strip merges the pane into that group at the marker (`mergePaneIntoTabs(paneId, groupId)`, then `moveTab` to the marker).
  - A popped-out window's header icon is a drag handle. Dropping it on a strip in the main window docks the window into that group (the group's tab is focused, then `requestDockBack(windowId, 'tabs')`).
  - Anywhere else the drop does nothing. Every drag has a keyboard or menu equivalent: Alt+Shift+←/→, the tab context menu, the Move pane menu, and the palette.

## Pop-out windows

- Any pane except the chat can pop out. It leaves the tree and opens in its own window at the pane's current size, next to the main window. Its slot in the tree closes as if the pane were closed.
- A popped-out window holds exactly one pane. It has no sidebar, rail, or splits. Its title bar is the pane header with the traffic lights before it; the header is the drag region.
- Dock back puts the pane into the main window, splitting the focused pane to the right. Move to tabs (header Move pane menu) docks it as a tab in the default tab group instead. Closing the window with its close button or ⌘W also docks it back, so nothing is lost by closing a window. "Close pane" in the header menu closes the pane itself, with the same confirm as in the tree.
- The content moves, not a copy, and reattaches in the new window. A terminal or run reattaches to its tmux window (the same path as restore); a run always arrives watching. A browser page reloads its current URL and zoom in the same session partition, so logins hold; its back and forward history does not move.
- Closing the main window saves the layout and closes its popped-out windows with it. On macOS the app keeps running as in M1, and reopening the main window restores them. Quitting Maru saves and closes all windows.
- Popped-out windows are part of the app's window list and Window menu, titled by the pane title.

## Pane kinds

| Kind | Shows | Notes |
| --- | --- | --- |
| Chat | One bot session: thread, working trace, composer | Fixed in the layout: one conversation, on the left when other panes are open, with no pane header. It cannot be closed, moved, popped out, or maximized. Export, Library, and Artifacts are in the title bar conversation menu. The title bar pill follows this conversation. |
| Terminal | The user's own shell (spec 0005 terminal pane) | Opens in control, right away, at the last used location and folder (default: this machine, `~`); no dialog. The header overflow menu has Change location or folder… and Screen reader mode. The quick key bar shows only on a touch (coarse) pointer. Close asks to confirm and ends the shell; a shell that already exited shows "Shell ended" with Restart shell, and Close then closes at once without the confirm (an already-gone shell never blocks closing, #304). |
| Run | A background run's live terminal | Opens watching. The floating pill switches to control and back. Closing the pane only detaches; the run keeps going. |
| Browser | One web page | See Browser pane. |
| New pane | A short picker | ⌘T opens it as a new tab in the default tab group (next to a lone chat, the new group starts at a modest share and widens when chosen). Split right and Split down open it as a separate pane: with two panes the row becomes thirds (the new pane gets 1/n and the others keep their ratio). Options: New terminal, Open URL, New document (Desktop was removed from this menu on 2026-11-25; a bot still opens the computer-use view. Chat was removed because the conversation stays fixed. Open run, which started New run, was removed on 2026-11-23). A choice replaces the picker in place, so it never leaves an empty pane. Esc, a click outside, or focusing another pane removes it. Another ⌘T while one is open focuses it. A saved layout never restores a picker. Choosing anything never opens or closes the sidebar or the right rail (#246). |

## Pane chrome

- One-line header, `--size-control` tall, on `--bg-chrome`, separated by a hairline. The pane body stays on `--bg-pane`. Left: kind icon and title in muted text, then a secondary label: the location badge for terminals and runs ("train-eval · tmux" with `test-box`), or a non-`main` session label for chat. While a terminal's foreground process is ssh or mosh, the badge reads "<location> → <host>" (host from a remote OSC 7, then a `user@host` title, then the ssh destination argument) and the folder shows the remote OSC 7 path or nothing. The main process reads the pty's foreground process group (Linux `/proc`, `ps` elsewhere and on ssh locations, `tmux display` for tmux panes) at most twice a second while the terminal prints. This is display only: run records, the listing, and completion notices keep the real location. The chat has no pane header and does not reserve a top band for one. A browser pane's header is described under Browser pane.
- Right: icon buttons that appear on pane hover or when focus is inside the pane, and stay hidden otherwise. Terminal and run: status text ("Live") in the secondary label, Reconnect when disconnected, Stop for a running run, Find, an overflow menu, Pop out, Maximize, Close. Every pane has exactly one header row; nothing inside the body repeats these controls. The chat has no header buttons. Export, Library (files in this chat), and Artifacts are in the title bar conversation menu. In a popped-out window, Pop out becomes Dock back and Maximize is hidden. Each icon has a tooltip and an accessible name.
- The focused pane's header text is full contrast (`--text-primary`) and its outline is `--border-primary-translucent`. Others use muted text (`--text-secondary`) and `--border-secondary-translucent`. There is no extra pane focus ring when focus is inside the pane. A single pane (the default layout or a popped-out window) has no pane outline. The keyboard focus ring on controls stays the accent ring (`:focus-visible`). Text fields are the exception: focus is a `--border-primary-translucent` hairline on `--bg-elevated-hover`, with no accent ring, and placeholders use the UI font.
- Between panes, a separator reuses the panel resize handle: drag, arrow keys move by 2% of the parent, double-click splits evenly. Horizontal and vertical orientations.
- Run pane: a floating pill centered near the bottom reads "Watching" with an eye icon and a high-contrast "Take control" button. In control it reads "You have control" with "Release". In a narrow pane it keeps the eye and shortens the action (for example "Control") while the accessible name stays the full phrase. It replaces the M1 toolbar toggle; behavior and audit log stay as in spec 0005.
- Find box (⌘F in a terminal or run pane): a small field at the top right of the pane with "n / m", previous, next, and close. Enter and Shift+Enter step, Esc closes and returns focus to the terminal. It searches the scrollback our own code reads, since ghostty-web has no search addon (ADR 0005, #122).

## Browser pane

For the human in M2. Agents cannot read or drive it, and nothing in it is sent to the Gateway.

### Page and session

- The page is an Electron `<webview>` guest, so the ⌘K palette, menus, and dialogs draw over it; a native `WebContentsView` would sit above the DOM.
- All browser panes, in every window, share one persistent partition, `persist:maru-browser`. Logins hold across panes, windows, and restarts. The partition is separate from the app's own session and from the system browser.
- Main configures the partition at startup, before any guest loads: a Chrome-consistent identity for the pane (user agent, `Sec-CH-UA*` client-hint headers, and a trusted preload that aligns `navigator.userAgentData`, clears `navigator.webdriver`, and fills `window.chrome` for the same `process.versions.chrome` version), the permission handlers, and the download handler. In `will-attach-webview` it forces this partition, strips any renderer-supplied preload (then installs Maru's Chrome-compat preload), and turns Node off. The identity applies only to `persist:maru-browser`, not the app UI session.
- Permissions: fullscreen, clipboard write, and persistent storage are allowed. Camera, microphone, location, notifications, and everything else are denied, with no prompt. Passkeys (WebAuthn) are checked during #119; if a common login needs them, #119 adds them for this partition only.
- The guest is kept per pane, not per React mount: moving a pane in the tree, maximizing, or a re-render moves the same guest, so the page does not reload. Closing the pane destroys it.
- If the guest's process dies, the pane shows "This page stopped." with Reload.

### Header

- The browser header is the same one-line header, on `--bg-chrome`: Back, Forward, Reload (Stop while loading) on the left, then the address. The address shows the page's host in muted text and the full URL on focus. The address uses `--radius-base`. Focus is a `--border-primary-translucent` hairline on `--bg-elevated-hover`, not the accent ring. Right side, on hover or focus: Open in Aside, Pop out, Maximize, Close.
- Long-press or right-click on Back or Forward lists that pane's history entries.
- ⌘L or a click on the address makes it editable. Enter navigates; Esc restores the URL and returns focus to the page.
- A thin progress line under the header shows loading. A load failure shows "Could not load this page." with the address and Retry in the page area.

### Address input

- Input normalization: `localhost`, `127.0.0.1`, `[::1]` with or without a port get `http://`; a bare domain gets `https://`; explicit `http:` and `https:` URLs load as typed; text with spaces or no dot is a search. Other schemes (`javascript:`, `data:`, `file:`, custom) are refused.
- Search uses Google in M2. A setting for the engine can come later.
- Suggestions open under the address while typing, up to 8: matching history first (host prefix ranks above URL prefix above title match, then visit count and recency), then "Go to <url>" guesses for a bare word with `.com`, `.net`, `.org`, `.io`, then "Search for <text>", then weaker history. Arrow keys move, Enter opens, Esc closes. An empty field lists recent pages.
- History is shared by all browser panes: `http(s)` pages only, URL, title, last visit, visit count, at most 500 entries, oldest dropped first. Main keeps it in `browser-history.json` in the app's user data folder. "Clear browsing history" in the palette and in Settings → General empties it.

### Links, new windows, downloads, zoom

- A page's request for a new window (`target=_blank`, `window.open`) opens the URL in a new browser pane split to the right of that pane. The page never gets a real popup window, so sign-in flows that need `window.opener` may fail; "Open in Aside" is the way out.
- Downloads save to the system Downloads folder. A download row under the pane header shows the file name, progress, and Show in Finder (Show in folder elsewhere) for the pane that started it, until dismissed.
- Zoom: ⌘+, ⌘−, ⌘0 while the page has focus. 50% to 300% in 10% steps, kept with the pane and restored.
- The same keys zoom every other pane (2026-11-23). The pane that holds the focus changes and no other, and a tab control counts as its active tab: a chat pane scales its content, and a terminal or run pane changes its font size, so its columns and rows follow. When a click leaves the focus on the page body, such as on non-focusable content or a picker option, the pane of the last pointerdown zooms instead. The value is kept with the pane like a browser pane's. With the focus outside panes and tab controls (the sidebar, the right rail, a dialog, or nothing) and no pointer fallback, the keys zoom the whole window instead, in the same steps and range, and the window opens at that size the next time. A popped-out window does not take these keys yet.

### Keyboard while a page has focus

- Main relays app shortcuts from the guest to the host window, so ⌘K, ⌘T, ⌘⇧T, ⌘W, ⌘L, the pane keys, and ⌘1–⌘8 work while typing in a page. File → New Tab, Close Tab, and Reopen Closed Tab also register those accelerators on the application menu so a focused guest cannot swallow them. Other keys go to the page.
- During pane drag and separator drag, every guest stops taking pointer input, so the drag does not get stuck over a page.

### Keyboard while a terminal has focus

- The terminal's custom key handler defers app chords derived from the pane shortcut table (`matchPaneKey`), the shell shortcut set (palette, settings, bots, new topic), and on macOS any other ⌘ chord, so ghostty-web does not encode them or `stopPropagation`. Window listeners and menu accelerators then run as usual (⌘T opens the new pane picker; ⌘C / ⌘V / ⌘F stay on the terminal). Plain Ctrl and Alt keys still go to the shell (⌘T is app, Ctrl+T is shell on macOS).

## Focus and keyboard

Shortcuts use ⌘ on macOS. On Linux and Windows most letter chords use Ctrl+Shift, so Ctrl+D, Ctrl+W, and Ctrl+F still reach the shell. New tab is Ctrl+T (browser-like). The palette stays Ctrl+K as in M1.

| Action | macOS | Linux / Windows |
| --- | --- | --- |
| Command palette | ⌘K | Ctrl+K |
| Open bot 1–8 (sidebar order) | ⌘⌥1–⌘⌥8 | Ctrl+Alt+1–Ctrl+Alt+8 |
| Select tab 1–8, last tab | ⌘1–⌘8, ⌘9 | Ctrl+1–Ctrl+8, Ctrl+9 |
| Next / previous tab | ⌘⇧] / ⌘⇧[, ⌃Tab / ⌃⇧Tab | Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PageDown / Ctrl+PageUp |
| Find in terminal or run pane | ⌘F | Ctrl+Shift+F |
| New tab (New pane picker) | ⌘T | Ctrl+T |
| Split down (split right has no shortcut; use the command palette) | ⌘⇧D | Ctrl+Alt+Shift+D |
| Focus neighbor pane | ⌘⌥ + arrow | Ctrl+Alt + arrow |
| Move focused pane | ⌘⌥⇧ + arrow (swaps with the neighbor) | Ctrl+Alt+Shift + arrow |
| Maximize or restore focused pane | ⌘⇧↩ | Ctrl+Shift+Enter |
| Pop out / dock back focused pane | ⌘⇧O | Ctrl+Shift+O |
| Close the current tab or focused pane (docks back in a popped-out window) | ⌘W | Ctrl+Shift+W |
| Reopen the last closed tab | ⌘⇧T | Ctrl+Shift+T |
| Browser: address, reload, back, forward | ⌘L, ⌘R, ⌘[, ⌘] | Ctrl+Shift+L / R / [ / ] |
| Zoom in, out, reset: the focused pane (tab controls count as their tab, and a click inside a pane counts when focus is on the page body), or the whole window when no pane has the focus | ⌘+, ⌘−, ⌘0 | Ctrl+Shift+= / − / 0 |
| Focus sidebar / workspace / rail | F6 cycles regions | F6 |
| Next window | ⌘\` (system) | system |

- Tabs take ⌘1–⌘9 like a browser (⌘9 is the last tab), so bots moved from ⌘1–⌘8 to ⌘⌥1–⌘⌥8. On Linux and Windows Ctrl+Shift+[ / ] stay browser back and forward, so tab cycling uses Ctrl+Tab and Ctrl+PageDown / PageUp. Tab keys act on the group that holds the focused pane, or on the default group when focus is in a plain pane such as the chat. Window → Show Next Tab / Show Previous Tab register the cycling chords as menu accelerators, and a focused page relays the tab chords like the other pane keys.
- Reopen closed tab (⌘⇧T, Ctrl+Shift+T on Linux and Windows) puts back the last closed terminal, document, artifact, or browser tab. The main window keeps the last 20 closes, newest first, with the tab group and the index in that group. A terminal whose session is still listed reattaches; otherwise Maru opens a new terminal in that folder. The stack is not written to the layout file. File → Reopen Closed Tab and the command palette use the same chord. From a popped-out pane the chord acts on the main window.
- Each window has its own focused pane. The active window is the one the OS says is focused.
- ⌘K opens the palette in the active window. Workspace actions act on that window's focused pane; split and move are disabled in a popped-out window. Opening a bot or chat always targets the main window and brings it forward.
- Focus moves to the pane's main control: the composer for chat, the terminal for terminal and run, the page for a loaded browser pane, the address for an empty one.
- Pointer drag of a pane header onto another pane's edge moves it there. Every drag move has the keyboard equivalent above.
- Closing the last pane in the main window leaves one empty chat pane.
- The workspace is a `group` labelled "Workspace". Each pane is a `region` labelled by its title. Focus changes are not announced; titles are.

## Layout restore

- Maru saves the tree (including tab groups with their tab order and active tab), sizes, focused pane, maximized pane, popped-out windows with their bounds and display, and each pane's content reference after every change (debounced) and on quit. Storage and versioning are in ADR 0010; the file is version 6. Reading a file from version 4 or older places the chat beside the other panes. Reading a version 5 or 6 file returns the saved tree unchanged, including a column split and its sizes. The workspace still opens a layout with the chat alone or first in the top row, including its sizes. Extra chats and a popped-out chat fold into that one pane. On launch, restored non-chat panes and tab groups stay collapsed behind the chat pane (keeping their tabs, active tab, and sizes intact) until an explicit action, shortcut, or document/link/file open shows the pane again; popped-out windows are unaffected.
- Popped-out windows reopen at their saved bounds when that display is still connected. When it is not, the window opens on the main window's display, cascaded from its top left. A window that would be off screen is moved on screen.
- What each pane restores:

| Kind | Restores | When it cannot |
| --- | --- | --- |
| Chat | The session key, scrolled to the NEW divider as in M1 | The session is gone: the pane shows the bot's newest chat. |
| Terminal | Reattach to the tmux window (#117) | No tmux at that location or the window ended: "This terminal ended when Maru quit." with New terminal. Only a tmux that answered counts: a terminal listing that timed out leaves the pane attached. |
| Run | Reattach, always watching | The run's window is gone: the run's finished view from its run directory. |
| Browser | The last URL and zoom; logins from the partition. Not back and forward history. | The load error shows in the page area as usual. |

- A location that cannot be reached at start keeps its panes with a "Reconnecting to <location>" line and retries; other panes load normally.
- "Reset layout" in the palette returns to the default layout and closes every popped-out window. It closes panes, not shells or runs; terminals stay listed in the Runs tab.

## Links from chat and terminals

- A link in a chat message or other rendered Markdown opens in a browser pane by default (see Layout model for which pane). Only `http:` and `https:` links open in a pane; the system browser also takes `mailto:`. Other schemes such as `file:` and `javascript:` are ignored, and the main process checks the same allowlist before `shell.openExternal`.
- The link's context menu has "Open in browser pane", "Open in Aside", and "Copy link". "Open in Aside" names the system default browser (read from the OS, so it says "Open in Safari" on another machine) and opens through `shell.openExternal`. ⌘-click (Ctrl-click on Linux and Windows) or ⇧-click goes straight to the system browser.
- Terminal links are detected in our own code over the buffer, and a URL that soft-wraps over several rows is read as one line (the engine's wrap flag on screen, a full previous row in scrollback, where ghostty-web 0.4.0 reports no wrap). Holding ⌘ (Ctrl elsewhere) underlines the whole URL across its rows; ⌘-click opens it in the system default browser, like Ghostty, iTerm, and the VS Code terminal. A plain click still selects text. The context menu still offers the browser pane. ghostty-web 0.4.0 does not expose OSC 8 hyperlink targets, so OSC 8 links open only when their visible text is a URL.

## Command palette

Same look as the mock: a centered field reading "Search bots, chats, actions…", grouped rows, and the shortcut on the right of each row.

| Group | Rows |
| --- | --- |
| Bots | Each bot with avatar and its last message as a one-line preview, ⌘⌥1–⌘⌥8 |
| Chats | Recent chats by title and bot |
| Workspace | New tab, Next tab, Previous tab, Move tab to new pane, Move pane to tabs, Split right, Split down, Focus pane…, Move pane…, Maximize pane, Pop out pane, Dock back pane, Close pane, Reopen closed tab, Reset layout |
| Open | Workers (the current bot's worker column), New terminal, Open run in pane… (lists runs from every location), Open URL in pane… (a typed URL becomes "Open <url> in browser pane"), Open artifact… (lists artifacts when the server has `artifact.list`, spec [0035](0035-artifacts.md)) |
| Settings | Settings sections, theme, clear browsing history |

- With an empty query: Bots, then the five most recent actions under Workspace. Typing filters every group. A leading `>` limits results to actions.
- Actions that need a target ("Focus pane…", "Open run in pane…") show a second list in the same palette; Backspace on an empty field goes back. "Focus pane…" lists panes in every window.
- Running an action closes the palette and returns focus to the affected pane.

## Right rail

The workspace-wide activity rail was removed (#912). The current right-hand panel is scoped to the focused bot chat. Workers open from chat cards, Worker rows, and the command palette as tabs in the workspace side area. Subagent follow-ups open as their own tab. Bot info, including routines, opens from the title-bar bot pill. Memory is Settings → Memory.

- The rail stays a list surface for status and steering. It does not host panes or full-height terminals any more.
- Tabs: **Activity** (one activity list of chat runs and background runs — background/detached rows carry a Background badge and an All/Background filter; then Subagents, Approvals, and Upcoming routines; empty sections stay hidden), **Runs** (New terminal, New run, terminals, and runs from every location; padding matches the other rail tabs), **Memory** (as M1).
- Selecting a background run or terminal in the rail opens it in a pane (see Layout model). Selecting a chat run opens that chat. Selecting a subagent opens its conversation in the rail, full height, as in M1.
- The Upcoming card shown in the mock is optional. If it is dropped, upcoming routines stay in Settings → Briefings and the Activity list.

## Ideas adopted from the Workspace reference

`lkh0310kr/workspace` (design reference, read at `fdbc5a9`) was read for its layout and browser design. Maru reimplements these ideas and copies no code, so `docs/PROVENANCE.md` gets a note line, like the one for the run viewer, when the implementation lands.

| Adopted | Not adopted |
| --- | --- |
| Main owns the saved layout; renderers send changes over IPC with a short debounce | flexlayout-react and its tab chips (ADR 0010) |
| Separate ids for pane, content, and `webContentsId`; none is derived from another | One module-wide save timer (its own docs flag it as a known limit); Maru debounces per window and merges in main |
| A `<webview>` guest kept in a registry per pane and moved between slots instead of recreated | Auto-allowing notifications and pointer lock without a prompt |
| One `persist:` partition configured in main before first load, with a Chrome-consistent UA, client hints, and JS fingerprint | History in `localStorage`; Maru keeps it in main so every window shares one file |
| Address normalization order (local dev, explicit URL, `https://` prefix, search fallback) and refused schemes | `file:` navigation from the address field |
| History-ranked suggestions with TLD guesses, capped at 8, input capped at 2 KB | |
| New-window requests become a new pane; downloads reported per guest; per-pane zoom 50–300% | |
| Guests stop taking pointer input during drags; a guest crash shows a reload state | |
| Main relays app shortcuts out of a focused guest | |

## DESIGN.md changes

This PR adds the M2 workspace to DESIGN.md Principles, Layout, and Components. Implementing PRs then update:

- Layout: the conversation column row becomes the workspace; the right rail row loses the Library and Subagents tabs and the full-height terminal (#114).
- Components: Terminal pane and Run terminal rows point to pane chrome and the watching pill (#114, #117).
- Command palette row: groups and actions (#121).
- tokens.css and the Layout token table, for any new value such as pane minimums, in the same commit.

## Security and approvals

- No new agent-facing capability. The browser pane is not exposed to the Gateway or to agents.
- Popped-out windows load the same renderer with the same preload bridge, CSP, and deny-all permission handler as the main window. Main creates them; the renderer cannot open arbitrary windows (`setWindowOpenHandler` keeps denying).
- Browser guests run in their own partition with Maru's Chrome-compat preload only (no renderer-supplied preload), Node off, and the permission rules above. The app renderer's `will-navigate` block and CSP stay as they are.
- Links reach the system browser only for `http:` and `https:`.
- Take control in a run pane keeps the spec 0005 audit entry.
- The layout and history files store session keys, run ids, folder paths, URLs, page titles, and window bounds. They stay in the app's user data folder and are never sent anywhere. Cookies live in the partition's own storage.

## Lean multi-pane budget (#123)

Reference layout for memory and idle CPU (issue #123): **1 chat + 6 terminal/run panes + 2 browser panes + 1 popped-out window**.

| Mode | Budget |
| --- | --- |
| Default single-chat layout (no regression vs #106) | ≤ **580 MB** total working set (Linux xvfb, `app.getAppMetrics()`) |
| Reference layout, idle after paint | ≤ **1200 MB** total working set |
| Reference layout, idle CPU | ≤ **8%** summed `percentCPUUsage` across helpers once hidden panes are suspended |

Lean rules the implementing PR must keep:

- Panes stay mounted when maximized; concealed siblings suspend instead of remounting (ADR 0010).
- Panes also stay mounted when the tree reshapes around them (a sibling closes, a split collapses or forms, a pane moves). Pane bodies render as one flat keyed list through portals into per-pane host elements, and only the host moves between tree slots (#325).
- Terminal pty output is gated: foreground writes through, background coalesces (~100 ms), suspended buffers with a 64 KB cap and resyncs if trimmed.
- Ghostty scrollback in the renderer: 2000 / 500 / 120 lines for foreground / background / suspended. Live history stays in tmux.
- Closing a pane destroys its browser guest and disposes its terminal WASM instance.
- Runs listing keeps one `fs.watch` / poller; browser history keeps one renderer subscription for every browser pane.

Measure with `electron … --measure-memory` (default idle) and `--measure-memory-panes` (before/after lean compare). Numbers go in the PR body.

## Exit criterion

M2 is done when Maru has been used for 5 days of real work as the only tool for terminals and agent runs, with no separate terminal app (#124).

## Test plan

- Tree operations (split, close, move, resize, maximize, pop out, dock back) keep fractions summing to 1 and never produce an empty inner node.
- Tabs: open into the default group, switch by click and keys, close (next active, last tab removes the group), reorder, move to a pane, move to a window, merge a pane or a window back, the drag outcomes (reorder, move to another group, edge split, window, pane header merge, pop-out dock, Esc cancel), ⌘W on a terminal tab with the close confirmation, and a round trip of tab order and active tab through a restart, including a version 1 file.
- Saved layout round-trips with popped-out windows; an unknown or newer version falls back to the default layout without losing the file.
- Restore with a missing tmux window, a removed session, an unreachable location, and a disconnected display shows the fallback states above.
- Pop out and dock back each pane kind: a run returns watching, a shell keeps its state, a page keeps its login and URL.
- Browser: address normalization table, suggestion ranking and caps, history cap at 500, a login surviving restart and pop-out, a guest moved in the tree not reloading, crash then Reload, new-window request opening a pane, a download row, zoom limits.
- Keyboard: every action in the table works with a screen reader on and without a pointer, in the main and a popped-out window, including while a page has focus.
- Palette: empty query order, `>` filter, nested lists, Backspace back, actions disabled in a popped-out window.
- Links: chat links open in a browser pane; "Open in <browser>", ⌘-click, and ⇧-click open externally; a terminal URL wrapped over several rows underlines whole with ⌘ held and opens externally on ⌘-click; `file:` and `javascript:` do nothing.

## Open questions

- Should a chat pane be able to pin a bot so the sidebar never replaces it? Not needed for exit; revisit after #124.
