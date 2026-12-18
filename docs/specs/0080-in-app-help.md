# 0080 — In-app help and What's new

Status: accepted.

## Goal

A person can find help without leaving the app, and can open the release notes of
the running version from the Help menu (issue #1669). The user guides from
PR #1703 (`docs/guide`, `docs/ko/guide`) stay the single source for how-to
text; this adds the doors to them.

## Help menu

In order, on every platform, in English and Korean:

1. **Getting Started** reopens the Get started checklist in the main window.
2. **Maru Guides** opens `docs/guide/README.md` in the browser.
3. **Keyboard Shortcuts** opens a dialog listing the app and tab chords for
   the platform. It reuses the label helpers the command palette uses, so a
   changed chord changes in both places.
4. **What's New** opens the release notes of the running version.
5. a separator, then **Send Feedback…** (spec 0072).

Items 1, 3 and 4 are menu actions (`get-started`, `shortcuts`, `whats-new`)
that always go to the main window, even from a pop-out window. **Keyboard
shortcuts** and **What's new** are also in the command palette (Open group).

## Opening What's new

The dialog opens only when the person chooses **Help → What's New** or the
command palette action. Updating does not open it automatically. The app keeps
no seen-version state and shows no dialog on launch.

## Release notes

`support.json` already carries `notes` for the latest release. The main
process keeps them as `releaseNotes` in the updater snapshot when the running
version equals `latest`, and empty otherwise. No new feed, network call, or
protocol method.

The renderer cleans the notes before display with a deterministic pure
function (`whatsNewItems.ts`), with no model call:

- A curated `## What's new in YYYYMMDD.N` list, when present, is shown as
  written under **New**.
- A release-please changelog is reduced to plain sentences: markdown links
  keep their text, issue/PR and commit-hash markers, version headers, compare
  links, emoji, and `**scope:**` labels are removed, the first letter is
  capitalized, and trailing periods are dropped.
- `Features` maps to **New**, `Bug Fixes` to **Fixed**, and other visible
  sections such as performance to **Improved**. Test, docs, build, CI, chore,
  refactor, bench, and audit lines and sections are hidden.
- Identical sentences from a commit and its pull request appear once.
- When nothing readable remains, the dialog says there are no release notes for
  the version.

Items are a bullet list under each section heading inside a scrollable body;
the title, version, and Close and guides actions stay fixed.

## Non-goals

- No in-app rendering of the guides; they open in the browser.
- No per-feature tours.
- No automatic display after an update.

## Test plan

- `app-menu.test.ts`: Help items, order, and the action each sends.
- `feed.test.ts`, `gate.test.ts`: notes only for the running latest version.
- `whatsNewItems.test.ts`: links, hashes, headers, section mapping, dedupe,
  hidden lines, curated list, empty result.
- `HelpDialogs.test.tsx`: shortcuts per platform, cleaned notes, Korean labels,
  curated list, empty notes, long-list structure, dismiss.
- `helpDialogs.css.test.ts`: fixed header and scrollable list body.
- `AssistantPanel.dialogs.test.tsx`: no automatic dialog on a version change,
  Help menu opens the dialog.
- `scripts/ui-audit.mjs` states `help-shortcuts` and `help-whats-new`.
