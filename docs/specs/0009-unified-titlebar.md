# 0009. Unified title bar

- Status: accepted
- Milestone: M1 (Grok Bot replacement)
- Issue: #66
- Related: [DESIGN.md](../../DESIGN.md), [0001-assistant-panel.md](0001-assistant-panel.md)

## Goal

Use the desktop window chrome as a real toolbar. The empty macOS title strip becomes a unified bar with navigation, the current agent context, and rail actions, matching the layout pattern of Grok Bot / Codex / Aside-style apps.

## User stories

- I want to drag the window from the top bar, and still click the controls in it.
- I want sidebar toggle, search (⌘K / Ctrl+K), and new chat next to the traffic lights (or at the left of the toolbar on Linux/Windows).
- I want the current agent (avatar and name) centered as one pill that opens bot info.
- I want the bot activity and document-search buttons to have distinct icons on the title bar.
- I do not want the same icons duplicated in the sidebar header.

## Scope

| In | Out |
| --- | --- |
| `titleBarStyle: 'hiddenInset'` on macOS with inset traffic lights | Custom drawn window controls |
| Full-width title bar with drag / no-drag regions | Changing ⌘K / agent number shortcuts |
| Move sidebar header icons into the title bar | Session sharing |
| Centered bot pill that opens bot info | Linux/Windows frameless chrome |
| Bot info panel and document search | A generic right-sidebar toggle |

## Design

### Main process

- On `darwin`, `BrowserWindow` uses `titleBarStyle: 'hiddenInset'` and a `trafficLightPosition` that vertically centers the lights in `--size-topbar`.
- On Linux and Windows the OS keeps a normal frame; the same toolbar renders inside the client area.
- On macOS the main window is built with the material saved in `window-look.json` in the user data folder. Solid builds an opaque window filled with the theme's workspace colour and no native backdrop. Transparent builds a transparent window: on macOS 26 or later it attaches a single regular Liquid Glass view under the Electron content before the window is shown, and earlier systems or builds without the native view use active `popover` vibrancy. Transparency cannot change after the window exists, so changing the material in Settings restyles the content at once and shows a Restart row until the app restarts. In windowed mode, Transparent material applies the theme’s `--bg-sidebar-translucent` tint over the native backdrop on the expanded sidebar, the area above it, and the rounded workspace cutouts. Fullscreen and Solid material use an opaque sidebar fill. The collapsed rail and the area above it use the workspace fill in both modes. The workspace and its title bar, the docked Bot info panel, and the settings dialog use opaque surfaces.
- The empty macOS title bar drags the window. In the collapsed layout, its drag region starts after the leading controls that extend beyond the rail.

### Renderer layout

```text
┌─ title bar (full width) ──────────────────────────────────────┐
│ [traffic] toggle search +       │  [avatar name]  │     more │
├─ sidebar ───────┬─ conversation ──────────────────────────────┤
```

- The assistant root is a column: title bar, then a row body (sidebar | workspace | optional Bot info panel). Switching the sidebar layout reuses the created-bot and team rows visible in both modes and keeps the previous category expansion state.
- Title bar height is `--size-topbar`. On macOS the left control group starts at `--titlebar-traffic-inset` so it clears the traffic lights. Native fullscreen uses the normal `--space-3` left padding while the lights are hidden. Leaving fullscreen restores the traffic-light inset. The chip follows the center of the visible chat pane, including when another pane is alongside it or Bot info is docked. When the sidebar is collapsed, it moves to the center of the full window. The chip slides between positions unless reduced motion is requested. A narrow-window Bot info overlay takes no chat width.
- The title bar above the sidebar uses the sidebar surface, and the workspace side fades downward. A 48px gradient at the open chat's top edge strengthens over the first 36px of scrolling and gently eases into the pane without shifting the toolbar or the main layout.
- The title bar is `-webkit-app-region: drag`. Buttons, the context chip, and menu triggers are `no-drag`.
- The title bar has a `+` button next to Search for New bot in both sidebar layouts. Conversation no longer has its own top bar. The leading and trailing controls use the same 3px gap. The central chip reserves space for the trailing buttons that are currently shown.
- Keyboard shortcuts stay on the panel: ⌘K / Ctrl+K opens the command palette; ⌘1–9 / Ctrl+1–9 select agents.

### Center chip

- For a bot conversation the avatar and name are one Maru CSS glass button with a translucent face, reflection, and rim. Clicking anywhere on it, padding included, opens Bot info; its avatar and text ignore pointer events. The leading and trailing actions keep their plain transparent resting backgrounds and existing hover and keyboard states.
- In a team conversation, `Team Chat` sits at the left edge of the workspace toolbar, clear of the sidebar controls. Its visible inset matches the rightmost icon's visible inset in the expanded layout. The center pill is the same glass button as the bot pill, with the same height, padding, glass surface and width limit, and clicking anywhere on it, padding included, toggles the team settings rail. It shows an overlapping avatar stack of every team member (up to four, then `+N`) beside the team name. `Team Chat` truncates or hides rather than overlapping the pill, and the pill stays clear of the leading controls.

### Conversation menu

- At the right edge of the toolbar, a `more` button labelled "Conversation menu" opens Export, Library, and Artifacts. It is not an Actions menu and has no Share item.
- Export writes the open transcript as Markdown through the existing documents save dialog. Tool rows and blank text are left out.
- Library lists files shared in this chat. Artifacts lists this conversation's files and documents when the server supports `artifact.list`.

### Right actions

- The center pill opens Bot info. The info button toggles the Activity and Library panel for an active bot. The document button opens document search.

## Security

No new IPC, tokens, or network surface. Drag regions are CSS only.

## Test plan

- Unit: `mainWindowOptions` sets `hiddenInset` + traffic light position on darwin and leaves them unset on linux.
- Unit: the title bar renders no Share entry and no Actions menu.
- Manual / screenshot: dark and light themes show the unified bar; sidebar has no duplicate icon row; drag and clicks work on macOS dogfood builds.
- Existing assistant tests and a11y lint still pass.

## Open questions

None for M1.
