---
name: visualize
description: Draw a short HTML diagram, chart, or comparison inline in the chat reply.
---

# visualize

## When to use

Use a visual when a flow, hierarchy, timeline, state or step map, comparison, tradeoff grid, progress or bar chart, or small number layout is easier at a glance than prose. Put at most one or two `visualize` blocks in a reply, with one or two short sentences around them that carry the point without relying on color.

Do not use a visual for a simple answer, a short list, or a small table that Markdown already handles. A long page, an interactive calculator, or a form is an artifact: write one self-contained HTML file in `artifacts/` and send it with `classify send --file` (spec 0035).

## Output

Put self-contained HTML inside a fenced code block whose info string is exactly `visualize`. Do not write `<html>`, `<head>`, `<body>`, or a doctype; the clients wrap the fragment.

Allowed: semantic HTML, inline styles, one or more `<style>` elements, inline `<svg>` shapes, and text.

Forbidden: `<script>`, event attributes such as `onclick` or `onload`, `<iframe>`, `<object>`, `<embed>`, `<form>`, inputs, `<button>`, `<a>` links, `<img>`, `<link>`, `<meta>`, `<base>`, external fonts, external CSS, `@import`, and CSS `url(...)`. No network resources; the page is fully offline.

## Layout

Use a fluid width that works from 280 px (phone) to 720 px (desktop). Do not set a fixed overall height, and do not use `position: fixed` or `position: sticky`. Avoid horizontal overflow: set `box-sizing: border-box`, use percentages, flex, or grid, and let text wrap. Use inherited system fonts and 11 to 20 px text sizes.

## Theme

Use these custom properties with sensible fallbacks so the visual matches the app in both themes:

- `var(--viz-card)` and `var(--viz-card-2)` for surfaces
- `var(--viz-fg)` and `var(--viz-muted)` for text
- `var(--viz-border)` for lines and strokes
- `var(--viz-accent)` for emphasis
- `var(--viz-good)`, `var(--viz-warn)`, and `var(--viz-bad)` for status

The wrapper sets the body background transparent and the foreground and font from the app theme. Do not assume a light or dark background.

## Accessibility and data

Keep contrast readable, put labels next to or inside marks, and do not encode meaning only by color. Give a meaningful SVG `role="img"` and an `aria-label` that summarizes it, and keep the prose summary outside the block. Target under 30 KiB per block; the hard limit is 64 KiB. Never include secrets, personal data, or host names: the visual is stored in the chat transcript.

## Example

```visualize
<figure class="chart">
  <svg viewBox="0 0 320 146" role="img" aria-label="Monthly signups: 120 in October, 180 in November, 240 in December.">
    <rect x="0" y="64" width="72" height="40" rx="4" class="bar"></rect>
    <rect x="96" y="44" width="72" height="60" rx="4" class="bar"></rect>
    <rect x="192" y="24" width="72" height="80" rx="4" class="bar"></rect>
    <text x="36" y="124" text-anchor="middle">Oct 120</text>
    <text x="132" y="124" text-anchor="middle">Nov 180</text>
    <text x="228" y="124" text-anchor="middle">Dec 240</text>
  </svg>
  <figcaption>Signups grew each month after launch.</figcaption>
</figure>
<style>
  .chart { margin: 0; }
  .chart svg { display: block; width: 100%; height: auto; }
  .chart .bar { fill: var(--viz-accent, #4c8dff); }
  .chart text { fill: var(--viz-fg, currentColor); font-size: 12px; }
  .chart figcaption { margin-top: 8px; color: var(--viz-muted, #888); font-size: 12px; }
</style>
```
