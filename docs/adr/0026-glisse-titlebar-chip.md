# 0026. Glisse for the title bar context chip

- Status: superseded by [0056](0056-titlebar-chip-own-css.md)
- Date: 2026-12-03
- Related: [ADR 0004](0004-assistant-panel-renderer-dependencies.md), [spec 0009](../specs/0009-unified-titlebar.md)

## Context

The centered bot chip is the entry point to Bot info. The requested glass style includes a reflection, an illuminated rim, and press feedback.

## Decision

Use the MIT-licensed Glisse Button behind Maru's `GlassButton` for the interactive bot chip. Keep the team chip static and style it with Maru CSS. Keep the rest of the toolbar on its existing button primitives.

## Consequences

- The renderer adds one dependency with its license recorded in the third-party notices.
- Maru still supplies the label, action, layout, and theme tokens for the chip. Browsers without the observer and media-query APIs render the same labelled button as a native control.
