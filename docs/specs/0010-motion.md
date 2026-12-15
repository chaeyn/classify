# 0010. Purposeful motion

- Status: accepted (with first implementation)
- Milestone: M1
- Issue: #76
- Related: [DESIGN.md](../../DESIGN.md) (Motion tokens, Accessibility), spec [0001](0001-assistant-panel.md)

## Goal

Give the desktop assistant panel a small, CSS-first motion system so panels, overlays, messages, and status cues feel present without adding an animation library.

## User stories

- I see the sidebar roster ease in when it opens and the sidebar width slide when it closes.
- Menus, dialogs, and the ⌘K palette scale and fade in and out.
- New messages ease in; the live "Working for…" line shimmers while a run works. Reduced motion stops that shimmer and shows the header as plain muted text.
- A tab indicator slides to the active tab; the connection banner slides in.
- When I prefer reduced motion, non-essential motion stops.

## Scope

| In | Out |
| --- | --- |
| Motion tokens in DESIGN.md and `tokens.css` (50ms to 300ms, plus drawer 0.5s; sharp and drawer easing) | Animation libraries (Framer Motion, etc.) |
| Shared CSS for slides, scale+fade, message enter, shimmer, tab indicator, banner | Per-component JS animation drivers |
| Radix `data-state` open/closed enter and exit where Presence applies | Custom spring physics |
| `prefers-reduced-motion: reduce` disables non-essential motion | User toggle beyond the OS preference |

## Design

### Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--duration-instant` | `50ms` | Pressed controls |
| `--duration-fast` | `0.1s` | Fades, hover color, exit |
| `--duration-normal` | `0.15s` | Standard enter, tab indicator |
| `--duration` | same as normal | Alias for existing rules |
| `--duration-slow` | `0.2s` | Panel slides |
| `--duration-slower` | `0.3s` | Long fades |
| `--duration-drawer` | `0.5s` | Drawers |
| `--easing-sharp` | `cubic-bezier(0.165, 0.84, 0.44, 1)` | Default transitions |
| `--easing-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | Entrances and panel slides |
| `--easing-standard` | same as sharp | Alias for existing rules |
| `--easing-emphasized` | same as drawer | Alias for existing rules |
| `--easing` | same as sharp | Alias for existing rules |

### Surfaces

- **Sidebar.** Width transitions when the sidebar collapses to its rail. When the sidebar expands, the workspace and the window frame resize together, then the roster fades and slides in. The centered toolbar chip slides independently.
- **Menus, dialogs, palette.** Scale + fade on Radix `data-state="open"|"closed"`.
- **Messages.** Incoming rows fade and rise slightly on entry. Outgoing local rows rise 12px and ease from a slight scale and fade over 300ms. The server copy enters at rest. Reduced motion skips the outgoing effect.
- **Working for…** Soft shimmer on the header while `data-run="running"`. The live step line under it does not shimmer. Reduced motion stops the shimmer and shows the header as plain muted text.
- **Team activity avatar.** The working bot's character avatar breathes, blinks, and glances while the activity row is shown.
- **Scroll-to-bottom activity dots.** Each dot dims and returns in turn, staggered by `--duration`, as a left-to-right wave.
- **Tabs.** Sliding indicator driven by `--tab-index` / `--tab-count`.
- **Connection banner.** Slide + fade on appear.

### Reduced motion

`prefers-reduced-motion: reduce` sets animation and transition durations near zero and stops infinite loops (spinner, pulse, shimmer, breathe, avatar character, activity dots). Timer text still updates.

## Test plan

- DESIGN.md tokens match `tokens.css` (`design.test.ts`).
- Motion CSS keeps a `prefers-reduced-motion: reduce` block that covers `.assistant` descendants.
- Manual: dark and light screenshots of the fake panel.
