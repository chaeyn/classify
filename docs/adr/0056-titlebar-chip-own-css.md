# 0056. Draw the title bar bot chip in Maru CSS

- Status: accepted
- Date: 2026-12-17
- Supersedes: [0026](0026-glisse-titlebar-chip.md)
- Related: [issue #2132](https://github.com/chaeyn/maru/issues/2132)

## Context

ADR 0026 used the Glisse Button for the interactive title bar bot chip. Importing Glisse injects its full stylesheet at startup, including `:has()` selectors for components Maru does not render. Chromium marks the panel subtree as affected by `:has()` on every composer change, so typing repaints the root layer, the title bar chip, a sidebar section and the composer layers on each keystroke. On macOS that whole-window repaint shows as the chrome disappearing for one frame. The library also adds about 158 kB to the startup bundle.

## Decision

Draw the interactive bot chip with Maru's own CSS and tokens (`GlassButton` and `.glass-chip`), using the same translucent glass surface, soft rim and specular reflection as the static team chip, plus hover, pressed and keyboard focus states. Remove the `glisse` dependency.

## Consequences

No third-party stylesheet is injected into the window, so composer typing repaints only the composer layers. The chip no longer uses Glisse's SVG refraction rim and press-light tracking; it keeps a CSS gradient reflection, backdrop blur, rim and pressed fill. The startup bundle shrinks by the library's chunk.
