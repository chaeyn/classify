# 0009. Sidebar and activity panel resize

- Status: accepted (with first implementation)
- Milestone: M1 (replacing the previous assistant setup)
- Issue: #68
- Related: [DESIGN.md](../../DESIGN.md), spec [0001](0001-assistant-panel.md)

## Goal

Let the user drag the inner edge of the left sidebar to set its width, keep that width across sessions, and keep collapse independent of the remembered width. The right Activity panel was removed (#912); `--right-rail-width` stays a size token and is not a draggable sidebar. The bot roster steps through wide / medium / rail layouts from the **sidebar width** (not the window width); dragging below the medium minimum snaps to the avatar rail (#225).

## User stories

- I drag the right edge of the sidebar and the panel grows or shrinks without the layout stuttering.
- I move the focused separator with the arrow keys, and double-click resets that panel to its default width.
- I drag the sidebar below 160 px (or press ArrowLeft at the minimum) and it snaps to the avatar rail; the toggle switches between that rail and the last expanded width.
- I drag the rail's trailing edge to the right and the sidebar reopens under the pointer once it passes 160 px; a shorter drag leaves it on the rail.
- I collapse the sidebar; when I open it again it returns at the width I last chose.

## Scope

| In | Out |
| --- | --- |
| Accessible vertical separator on the sidebar inner edge | A right sidebar to resize |
| Min/max clamp, default reset, `localStorage` per panel | Nested splitters inside the conversation column |
| Pointer capture + `requestAnimationFrame` while dragging | New npm dependencies |

## Design

### Widths

| Panel | CSS token (default) | Min | Max | Storage key |
| --- | --- | --- | --- | --- |
| Sidebar (expanded) | `--sidebar-width` (`272px`) | `160px` | `420px` | `maru.sidebar-width` |
| Sidebar (rail) | `--sidebar-rail-width` (`56px`) | fixed | fixed | (collapse flag; expanded width stays in `maru.sidebar-width`) |
| Activity panel | removed (#912); `--right-rail-width` stays `320px` | — | — | — |

Collapsed sidebar uses `--sidebar-rail-width`. Dragging or arrowing the sidebar separator below the expanded minimum (`160px`) snaps to the rail instead of clamping. The rail has fixed width. The resize separator is available while expanded, and the title-bar toggle restores the last expanded width. The window never mounts a right sidebar, including when older state saved one open.

### Roster layout steps (sidebar width)

| Layout | Sidebar width | Pinned grid | List / rail |
| --- | --- | --- | --- |
| Wide | ≥ `260px` expanded | 3 columns; avatar (`--size-avatar-xl`) and name only | Rows: `--size-avatar-md` avatar, name, last-message preview; collapsible Hidden bots |
| Medium | `160–259px` expanded | 2 columns, then 1 below `230px`; avatar and name only | Rows: `--size-avatar-md` avatar, name, full-width last-message preview; Hidden bots |
| Rail | collapsed | Single avatar column | Divider under pinned; tooltips for name + action; bottom: toggle, New bot, New team, account |

### Separator

Each handle is a focusable control with `role="separator"`, `aria-orientation="vertical"`, and `aria-valuenow` / `aria-valuemin` / `aria-valuemax` in pixels. Arrow keys move the edge by 10 px (clamped). Double-click restores the default. Pointer down captures the pointer; move updates run on animation frames; pointer up clears capture.

The sidebar handle sits on its trailing edge and grows with pointer X. The Activity panel handle sits on its leading edge and grows as pointer X decreases. While either handle is dragging, `.assistant` sets `data-resizing` so width transitions are off.

### UI

Visual language matches [DESIGN.md](../../DESIGN.md): a thin hit target on the existing hairline, accent-line feedback on hover, focus, and drag. No extra chrome beyond that.

## Test plan

- Clamp rejects values below min and above max; invalid storage falls back to the default.
- Saving a width writes the storage key; loading reads it back.
- Keyboard arrows change `aria-valuenow`; double-click / reset returns the default.
- Arrowing or dragging the sidebar below the medium minimum calls collapse (rail) instead of storing a sub-min width.
- Roster layout steps (wide / medium / rail) follow the sidebar width prop; rail shows tooltips and bottom controls.

## Open questions

None for M1.
