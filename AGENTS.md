# AGENTS.md — rules for AI coding agents

`npm run check` and the `PR checks` and `PR rules` workflows enforce what can be checked (PR title, issue link, labels, English text, image-only branches, test guards, protocol client, old-peer tests, provenance of vendored files). The rules below are the judgment calls they cannot catch.

## Privacy

This repository is public. Never commit real names, email addresses, phone numbers, account IDs, tokens or keys, hostnames or IP addresses of real machines, chat or memory exports, or screenshots of real apps or accounts. Private material lives in a private directory outside the repo; never write its real path. Tests use synthetic fixtures (`test-box`, `Test Person`, `example.com`). If you find personal data in the tree, remove it in a normal commit and tell the maintainer; do not rewrite history.

## Before writing code

- Read [docs/PRODUCT.md](docs/PRODUCT.md) and the spec in `docs/specs/` for the area you touch. A non-trivial change without a spec gets one first. A change to architecture, storage, auth, or dependencies gets an ADR in `docs/adr/`.
- Classify Server replaced the OpenClaw Gateway ([ADR 0013](docs/adr/0013-replace-openclaw-with-classify-server.md)). Never copy or patch OpenClaw source or build on the Gateway.

## While working

- No code comments except tool directives and the kept security notes.
- One logical change per commit, Conventional Commits ([commit-titles skill](.claude/skills/commit-titles/SKILL.md)).
- Copied code or assets, including from the `lkh0310kr/workspace` design reference, get a row in `docs/PROVENANCE.md`. Never copy that repo's vendored third-party bundles.
- UI work follows [DESIGN.md](DESIGN.md). Read that index, then open only the area file in `docs/design/` you touch, and update that file in the same PR. Keep every design file under 48 KiB. Build on Radix Primitives; add a UI dependency only for a proven part that is hard to build.
- Transient errors and notices use `showToast` / `ToastHost` (the title-bar toast for composer feedback). Inline errors only for something the user can fix in that field. No new toast, banner, or alert placement.
- A new protocol method, event kind, or device request is a feature for peers that update later ([spec 0048](docs/specs/0048-joint-update.md#feature-lists)). Show a missing feature with the `UpdateNeeded` notice, check it in a screen with `useServerFeature(method)`, and reach a joined device only through `deviceAsks`. Raise `minServer` only for a change that breaks the whole app.
- Risky actions (sending mail, publishing, deleting, changing production) go through the approval and audit path in PRODUCT.md §4.

## Checking a change

- After UI changes, run `npm run ui:audit` and review the screenshots with the [ui-audit skill](.claude/skills/ui-audit/SKILL.md). Add a new screen, dialog, or panel to `STATES` in `scripts/ui-audit.mjs`. PR screenshots go in a secret gist or a PR attachment.
- After changes to terminals, pane restore, the runs listing, or packaging, run `npm run e2e:terminal`. After changes to Get started, New bot, pairing, or a bot's first chat, run `npm run build` and `npm run e2e:get-started`. Both open real processes, so `npm run check` does not run them.
- Use the lightest check in "How to check a change" in [docs/releasing.md](docs/releasing.md). Never dispatch `desktop-beta-build` to check one change.

## Before you say "done"

- Run `npm run check` (on Cursor Cloud VMs, `bash scripts/cloud-agent-setup.sh` first) and put the exact command and result in the PR. Never claim a check passed that you did not run; say what was skipped and why.
- Update docs when behavior changes.
