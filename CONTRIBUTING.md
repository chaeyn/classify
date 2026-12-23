# Contributing to Classify

Thanks for your interest! Classify is early (stable releases ship, and the project changes quickly) and has one maintainer. Issues and pull requests are welcome.

## Feedback

Questions, ideas, and first impressions go to [GitHub Discussions](https://github.com/chaeyn/classify/discussions). Bugs and feature requests go to [GitHub issues](https://github.com/chaeyn/classify/issues/new/choose) (bug, feature, and task templates).

## Find something to work on

Look for issues labeled [`good first issue`](https://github.com/chaeyn/classify/labels/good%20first%20issue): small and clear. [`help wanted`](https://github.com/chaeyn/classify/labels/help%20wanted) marks larger ones. Comment on the issue before you start, so two people do not do the same work.

## Install Classify

To use Classify, not change it: `curl -fsSL https://classify.chaeyn.com/install.sh | sh -s -- --server --service` installs the server, `curl -fsSL https://classify.chaeyn.com/install.sh | sh` installs the desktop app, and the stable DMG is on the [latest release](https://github.com/chaeyn/classify/releases/latest). To run your own build, see [From a checkout](docs/install.md#3-from-a-checkout).

## Set up

Node 24 or newer (`.nvmrc`) and the npm version in `packageManager` of `package.json`. Then:

```sh
npm ci
npm run check                          # the same checks as CI, fail-fast
npm run dev -w @chaeyn/classify-desktop    # the desktop app with hot reload
```

`npm test` runs the full test suite; `npm run check` runs only the tests your change affects (`npm run test:changed`). On Linux, if Electron stops with a `chrome-sandbox` error, make `node_modules/electron/dist/chrome-sandbox` owned by root with mode 4755. Background runs and lasting terminals need tmux on each runs location ([spec 0022](docs/specs/0022-required-tools-setup.md)).

## Mobile app

[`apps/mobile`](apps/mobile) is an Expo (React Native) app and is not an npm workspace: it has its own `package.json` and lockfile. The root `npm ci`, `npm run check`, and workspace commands do not cover it. From `apps/mobile`:

```sh
npm ci
npx expo start
npm run typecheck
npm run lint
```

See [apps/mobile/README.md](apps/mobile/README.md) for demo mode, connecting to Classify Server, and builds.

## Checks beyond `npm run check`

[AGENTS.md](AGENTS.md#checking-a-change) requires three checks that `npm run check` skips because they open real processes:

- **UI changes:** run `npm run ui:audit` and review the screenshots with the [ui-audit skill](.claude/skills/ui-audit/SKILL.md). Add a new screen, dialog, or panel to `STATES` in [scripts/ui-audit.mjs](scripts/ui-audit.mjs). Put PR screenshots in a secret gist or a PR attachment; never commit `.ui-audit/`, which can contain real data.
- **Terminals, pane restore, the runs listing, or packaging:** run `npm run e2e:terminal`.
- **Get started, New bot, pairing, or a bot's first chat:** run `npm run build` and `npm run e2e:get-started`.

Use the lightest check in [How to check a change](docs/releasing.md#how-to-check-a-change). Never dispatch `desktop-beta-build` to check one change.

## Workflow

1. **Fork** the repository and clone your fork.
2. **Pick or open an issue.** Every pull request links to one.
3. **Spec first.** A non-trivial feature starts with a spec in `docs/specs/`. Architecture decisions get an ADR in `docs/adr/`.
4. **Branch** as `type/short-description`, for example `feat/assistant-panel`.
5. **Commit** with [Conventional Commits](https://www.conventionalcommits.org/): `feat(desktop): …`, `fix(server): …`, `docs: …`. Types and scopes: [commit-titles skill](.claude/skills/commit-titles/SKILL.md).
6. **Run `npm run check`** and open a pull request to `main` with the template. Paste the command and its result. The PR title becomes the merge commit and a changelog line. `PR checks` runs `npm run check`, and `PR rules` labels the pull request (see [Labels](#labels)) and then checks the title, the issue link, the labels, and English text. Desktop builds run only when the maintainer dispatches them or publishes a release, so they never run code from a fork pull request. AI agents also follow [AGENTS.md](AGENTS.md).
7. **Merging.** `main` is protected and the maintainer merges. Pull requests land as merge commits.

## Privacy: never commit personal data

Classify is a public repository. Do not commit:

- Real names, email addresses, phone numbers, postal addresses, account IDs.
- Tokens, keys, passwords, cookies, OAuth grants.
- IP addresses and hostnames of the maintainer's or any user's machines and domains.
- Chat or assistant exports, memory/profile files, migrated notes.
- Screenshots of real apps or accounts, including reference screenshots.

Keep private material in a private directory outside the repo and never reference its real path. Use synthetic fixtures in tests and describe references in words. See [AGENTS.md](AGENTS.md#privacy).

## Labels

- `type:*` — bug, feature, task, docs, chore
- `area:*` — assistant, desktop, web, ios, notes, calendar, sync, infra, docs
- `priority:*` — p0 (now), p1 (this milestone), p2 (later)

You do not need to label your pull request. `PR rules` adds labels automatically (`scripts/pr-labels.mjs`). For each kind the pull request does not have yet, it copies the labels of the first linked issue (`Closes #N`, `Fixes #N`, `Resolves #N`, `Part of #N`) that has that kind, and otherwise takes it from the title. It never removes a label, and it never adds a kind someone already set.

| Title type | Label |
| --- | --- |
| `feat` | `type:feature` |
| `fix`, `perf`, `revert` | `type:bug` |
| `docs` | `type:docs` |
| `refactor`, `test`, `style`, `ci`, `build`, `chore` | `type:chore` |

| Title scope | Label |
| --- | --- |
| a scope that names an area (`desktop`, `web`, `assistant`, `docs`, …) | that `area:*` |
| `server`, `protocol` | `area:assistant` |
| `site` | `area:web` |
| `spec`, `adr` | `area:docs` |
| `ci`, `release`, `scripts`, `deps`, `install`, `build` | `area:infra` |
| no scope, with type `docs` or `ci` | `area:docs` or `area:infra` |

The priority is `priority:p2` unless the issue has one. A scope with no matching area (`openclaw-bridge`) adds no area, so the maintainer adds it.

## Code borrowed from other projects

Record it in `docs/PROVENANCE.md` with source repo, path, commit, and license or permission. Apache-2.0 or other notice-bearing code also needs its notices in `THIRD_PARTY_NOTICES.md`.

## Releases (maintainer)

This section and the two below describe what the maintainer does to ship a build. They need the repository's signing secrets and release bucket, so contributors do not need them.

The release-day order for v0.1.0, and the checklist for every release after it, is [docs/releasing.md](docs/releasing.md).

Releases are cut on demand, usually when a milestone is done or a fix needs to ship.
To start one, run the `release-please` workflow from the Actions tab (Run workflow, leave
the version empty) or `gh workflow run release-please.yml`. It opens or refreshes the release PR from the
Conventional Commits on `main`; ordinary merges to `main` do not open release PRs.
Versions are date versions ([ADR 0028](docs/adr/0028-date-versions.md)): `YYYYMMDD.N.0`,
shown as `YYYYMMDD.N`, with the date in Asia/Seoul and `N` counting that day's releases from 0.
Merging the release PR tags `vYYYYMMDD.N.0` and updates `CHANGELOG.md`.
The same PR also bumps workspace `package.json` / `package-lock.json` versions
(`apps/desktop`, `packages/memory-import`, `apps/server`, and the server's
`@chaeyn/classify-memory-import` dependency) via
`extra-files` in `release-please-config.json`, so electron-builder asset names
match the tag.

### Desktop update channels

Classify follows the common Electron-style channel split. release-please only
produces Stable `YYYYMMDD.N.0` tags. Opt-in feeds use SemVer prerelease labels:

| Channel | Version | Feed | Workflow |
|---|---|---|---|
| Stable | `YYYYMMDD.N.0` | `desktop/0/latest` | `desktop-build` on a release tag |
| Beta | `YYYYMMDD.N.0-beta.K` (`N`: one past that day's last Stable) | `desktop/0/beta` | `desktop-beta-build` (manual dispatch) |

At the same base version, SemVer orders `YYYYMMDD.N.0-beta.K` < `YYYYMMDD.N.0`. The in-app
updater keeps `allowDowngrade=false`, so Beta never installs an older Stable.
Settings → Updates offers Stable / Beta. `install.sh` accepts
`MARU_CHANNEL=stable|beta`. Each publish writes `support.json` next to `latest-mac.yml`.
`minSupported` comes from `release-floor.json` unless that release's body has a
line `minSupported: YYYYMMDD.N.0`, which applies to that publish only.
Details: [docs/specs/0014-desktop-auto-update.md](docs/specs/0014-desktop-auto-update.md)
and [docs/specs/0045-shared-release.md](docs/specs/0045-shared-release.md).

### Desktop Mac packaging

- **Dev / dogfood** (`npm run dist:mac:dev`, or the same script via `-w @chaeyn/classify-desktop`): always recompiles (deletes `apps/desktop/out/` first), Developer ID **sign only**, notarization off. Writes `apps/desktop/release/Classify-<version>-arm64-mac.zip`, `Classify-<version>-arm64.dmg`, and `apps/desktop/release/mac-arm64/Classify.app`. Installs via `curl | sh` carry no quarantine flag, so Gatekeeper does not require notarization; signing keeps a stable Keychain identity for `safeStorage` and device pairing. A non-notarized zip downloaded in a browser is blocked by Gatekeeper.
- **Release / tagged** (`npm run dist:mac -w @chaeyn/classify-desktop` and CI `desktop-build`): always recompiles the same way, then **sign + notarize**. `desktop-build` fails if the Apple secrets are missing.
- **CI runners:** every workflow runs on a GitHub-hosted runner. `desktop-build` and `desktop-beta-build` package on `macos-15` (Apple Silicon); the other jobs run on `ubuntu-24.04`, and the arm64 desktop image on `ubuntu-24.04-arm`. Notes on signing: [docs/releasing.md](docs/releasing.md#ci-runners-and-signing).

## Code of Conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
