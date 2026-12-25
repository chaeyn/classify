---
name: deslop-ui
description: Keep AI slop out of UI. Use when building, restyling, reviewing, or cleaning up any screen, component, form, table, chart, or UI copy, or when asked to "deslop" a screen.
---

# Deslop UI

Check every UI you build or change against these rules. When cleaning up an
existing screen, fix each violation, then delete more.

Rules rewritten from [gwevans/skills](https://github.com/gwevans/skills)
(`skills/deslop-ui/SKILL.md`); the source repo has no license file. Where
`DESIGN.md` or `docs/design/` conflicts with these rules, follow the project.

## Text

- Delete text the user does not need to act. Do not over-explain, especially
  with sublabels.
- Use words customers understand, with one term per concept on every surface.
  Do not leak codebase details or tech jargon unless it matters to the product.
- Put helpful but secondary explanations in tooltips, not as sublabels or
  walls of text.
- Show each fact once per page.
- An input needs one label. Add a sublabel only to show an error.
- Write plain, literal copy. No slogans, cute headings, or "X, not Y" phrasing.
- Buttons name the exact action ("Create X", not "Submit").
- No eyebrow labels, zero-padded numbering ("01", "02"), or all caps.
- Never join words with separator characters (`word · word`, `a | b`). Use a
  layout that fits the content.

## Less UI

- Keep the screen as minimal as reasonably possible. A page should not feel
  busy or overwhelm the user.
- Delete low-value data: unnecessary counts or timestamps, KPI tiles, and
  share bars, unless the user can act on them.
- Use the fewest borders possible, and never nest them.
- Never use a colored left border as an accent.
- Use a badge only for an exception the user must notice, never for the default
  case or plain metadata.
- Use color only for meaning. Build hierarchy with type size and weight first.
- No glows, gradients, pulsing dots, or decorative icons.
- Never use sparkle icons (`IconSparkles`). Pick an icon that matches the
  meaning.
- Hide a section that does not apply. Show an empty state with a CTA only when
  the user can add the missing data. A valuable empty state that nudges users
  to a feature or upsell is fine to leave.
- An empty state says what the user gets from the feature.
- Upsell, cross-sell, and promotional UI is an exception: it can use color,
  repeat a CTA, and show before the user can act on it. Do not hide locked
  features.

## Layout

- Apply the proximity principle: related items sit close together, larger
  gaps separate groups.
- Put each control next to the thing it changes.
- Keep the main content above the fold on a 14-inch laptop, and check narrow
  widths.
- Give each view one dominant element.
- Use the project's shared page container. Inside it, use the available width
  before wrapping or truncating, and do not add extra max widths to text. Short
  forms and standalone cards may cap their width.
- Put padding on the parent instead of on each child.
- Pick one alignment per section.
- Align items exactly, and give sibling controls the same size.
- No layout shift: reserve space for loading, hover, and selected states, and
  never change font weight on selection.

## Behavior

- Make the full row clickable, with a cue visible before hover.
- Show a summary first, and cap long lists with "Show more".
- Use one skeleton that matches the final layout. Never chain skeletons or
  flash an empty state while loading.
- Use one filled primary button per view.
- Never nest modals. Find or propose a different mechanism.
- Keep tabs and filters in the URL so views are shareable and survive a refresh.

## Consistency

- Reuse the existing component, and apply each change to all sibling pages.
- Keep pages simple but not bland, with one strong visual anchor.
- Show logos instead of words whenever possible for brands, dependencies, and
  integrations.
- Use monospace only for literal machine text (code, commands, IDs). Dropdown
  and menu options use the body font.
- Draw charts with straight lines and square marks. Always show isolated
  points.

## Process

- For a large redesign, draw about 3 structurally different options in a design
  tool (Paper, Figma, Subframe) if one is available, then wait for a choice
  before coding.
- Use any helpful design MCPs for product research.
- Critique your own screen, then delete more, before showing it.
- When removing UI, clean up any obsolete plumbing and zombie code.
