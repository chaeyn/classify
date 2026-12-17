# 0004. Assistant panel renderer dependencies

- Status: accepted
- Date: 2026-11-15 (amended the same day for the Radix base, DESIGN.md, and the copy policy)

## Context

The M1 assistant panel (spec 0001) renders agent replies as Markdown with syntax-highlighted code blocks. Replies come from the Gateway and may contain HTML, links, and instructions that the panel must not execute (spec 0001, security). The panel also has dialogs, menus, tabs, disclosure rows, tooltips, and toggles that need correct focus handling and keyboard support, and component tests that drive the DOM. The desktop package had no DOM test environment (ADR 0003).

## Decision

1. **Component base: Radix Primitives.** Interactive parts use unstyled Radix packages: Dialog, DropdownMenu, Tabs, Collapsible, Tooltip, Switch, and RadioGroup, each as its own `@radix-ui/react-*` package added when a component needs it. Maru's own CSS styles components from its design tokens, including the title bar bot chip (ADR [0056](0056-titlebar-chip-own-css.md)).
2. **DESIGN.md is the source of truth** for the panel's look and behavior. `tokens.css` implements its tokens, and a Vitest test fails when the two differ or when a text color drops below 4.5:1 on a panel surface.
3. **Copy policy.** Maru builds its own components on Radix. Copying proven MIT or Apache-2.0 code, such as shadcn/ui or Vercel AI Elements, is allowed when it saves work. Each copy is recorded in `docs/PROVENANCE.md` and in `THIRD_PARTY_NOTICES.md` section (b) with its license notice. A new dependency is added only for a proven part that is hard to build well.
4. **Markdown:** `react-markdown` with `remark-gfm` for tables, task lists, and strikethrough. Raw HTML stays escaped: the panel never adds `rehype-raw`, and links render as plain anchors that the main process opens externally.
5. **Code highlighting:** `rehype-highlight`, which runs `highlight.js` through `lowlight` on the syntax tree. The panel ships its own token colors in its design tokens instead of a `highlight.js` theme stylesheet.
6. **Content renderers stay, reversibly.** The Markdown and highlighting libraries are content renderers, not UI components, so the Radix-only rule does not cover them. They sit behind one component, `Markdown.tsx`, so replacing them changes one file.
7. **Tests and lint:** `jsdom`, `@testing-library/react`, and `@testing-library/dom` as dev dependencies. Component test files opt in with a `// @vitest-environment jsdom` docblock, so other tests keep the default Node environment. Oxlint `jsx-a11y` runs its recommended rules on renderer components (ADR 0012).

## Consequences

- Reply rendering produces React elements, never `innerHTML`, so the renderer CSP needs no change.
- Radix menus, dialogs, and tooltips render in portals. The panel mounts every portal inside its root element so the panel's scoped styles reach them.
- Radix Dialog pulls in `react-remove-scroll-bar`, which declares MIT but ships no LICENSE file. The notices generator uses the standard MIT text with the package author for such packages and still fails for any other license without a file.
- `lowlight` bundles the common `highlight.js` languages. In the unminified renderer build, highlighting adds about 310 kB (1.25 MB without it, 1.56 MB with it, measured before the Radix base). With Radix and the subagent views the build is 1.86 MB. Trimming languages is a later optimization.
- Links in replies open with `target="_blank"`, so the main process window-open handler opens `https` URLs in the browser and denies everything else.
- New component tests need the jsdom docblock. The desktop package still runs Vitest without a configuration file.
