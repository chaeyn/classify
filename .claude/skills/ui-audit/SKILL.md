---
name: ui-audit
description: Sweep the Maru desktop UI for broken layouts. Runs scripts/ui-audit.mjs (every screen state x window size x theme in fake mode), then reviews the screenshots and machine findings and writes a ranked report. Use after UI changes, before a release, or when asked to "check the UI", "find broken UI", or "look for layout bugs".
---

# UI audit

Goal: find broken UI in every screen, size, and theme without a human clicking
through them. A script takes the screenshots and runs the checks a rule can
judge. You judge the rest by looking at the images.

## 1. Run the sweep

```bash
npm run ui:audit                      # builds, then every state x 3 sizes x 2 themes x 2 languages
npm run ui:audit -- --skip-build      # reuse apps/desktop/out
npm run ui:audit -- --only chat,new-bot --sizes min
npm run ui:audit -- --langs ko        # Korean only (English is the default name)
npm run ui:audit -- --list            # what states and sizes exist
```

`npm run ui:screenshots` (`scripts/site-screenshots.mjs`) retakes the README and site screenshots at 1440x900 @2x. It runs the built app without fake mode against a fake Maru Server filled with the invented dataset in `scripts/site-screenshots-seed.mjs`, in English and Korean, then writes `images/screenshots/` and the images and demo clip the site uses in `apps/web/assets/`.

To review only what a change touched, keep the previous run as a baseline:

```bash
mv .ui-audit/latest .ui-audit/base    # on main, before the change
npm run ui:audit -- --baseline .ui-audit/base
```

Shots whose pixels did not change are marked `unchanged`; skip them.

Output in `.ui-audit/latest/` (gitignored, never commit it: the main process
can show real terminal names and paths in the shots):

- `shots/<scenario>__<state>__<size>__<theme>.png`
- `shots/<scenario>__<state>__<size>__<theme>__ko.png` for Korean
- `report.md` and `report.json`: machine findings per shot
- `untranslated.md`: English text left in Korean shots; names and fake
  server data are expected there, anything else skipped the i18n layer

On macOS the sweep opens Electron windows. If Electron aborts with a codesign
or `task_name_for_pid` error, the agent sandbox blocked it: ask the maintainer
to run the command in a normal terminal, then continue from step 2.

## 2. Review

Read `report.md` first, then open the screenshots with the Read tool.

- Look at every shot with findings, every `changed` or `new` shot, and at least
  the `min` size of every state. `min` (640x400) is where most layouts break.
- Compare the same state across sizes and themes side by side. A bug is often
  "fine at laptop, broken at min" or "fine in light, unreadable in dark".
- Machine findings are hints. `overlapping-controls` and `past-window-edge` are
  usually real; `tiny-target` and `clipped-text` need your eye. A
  `state-not-reached` finding means the script could not open that screen:
  report it as a script problem, not a UI bug.

Check each shot for:

1. Overlap: panels, popovers, or text drawn on top of other content without a
   scrim; a side panel covering the chat.
2. Cut off: titles, buttons, or labels clipped at the window edge or inside
   their box without an ellipsis; dialogs taller than the window with no scroll.
3. Contrast: text, icons, or borders hard to see in one theme; accent colors
   that disappear on the background.
4. Spacing and alignment: rows that do not line up, uneven padding, controls
   wrapping onto a second line in a cramped way.
5. Missing states: empty lists with no message, loading that never resolves,
   error text without a next action.
6. Consistency with DESIGN.md: the component specs in `docs/design/` (listed in the DESIGN.md index) are the source of truth.
7. Language: compare each Korean shot with its English twin. Labels must not
   wrap a button onto two lines or lose their ellipsis, and no English UI text
   may remain (see `untranslated.md`).

## 3. Report

Write the findings back in the chat (or in `.ui-audit/latest/review.md` when
asked), worst first:

| # | severity | state / size / theme | what is wrong | screenshot | likely source |
| --- | --- | --- | --- | --- | --- |

- Severity: `broken` (cannot use it), `ugly` (works, looks wrong), `nit`.
- Group the same bug across sizes and themes into one row.
- "Likely source": the component or CSS file, found with grep on the class
  names in the finding (for example `worker-dock-toggle` -> `rg worker-dock-toggle apps/desktop/src`).
- Do not fix anything unless asked. When asked, fix one bug per commit and
  re-run the sweep for the touched states to prove it.

## Adding a state

States live in `STATES` in `scripts/ui-audit.mjs`. Each one is reached from a
fresh chat by `enter`: `["bot", n]`, `["palette"]`, `["settings", "Tab label"]`,
or `["click", "<css selector>"]`. Add a state whenever a new screen, dialog, or
panel ships, so the sweep keeps covering everything. A state reached in a
scenario with extra fake data names it in `SCENARIOS` (for example `server`,
which loads `?fakeServer=1` for a Maru Server bot with routines and cards). Set
`reveal: "<css selector>"` to scroll that element of the thread into view again
after each window resize. Mark decorative or
intentionally overflowing elements with `data-ui-audit-ignore`.
