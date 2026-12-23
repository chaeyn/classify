# 0028. Releases use date versions

- Status: accepted
- Date: 2026-12-04
- Issue: #1397

## Context

Maru ships a stable release once or twice a day. A number such as `0.2.5` says nothing about when a build was made or how two builds relate. release-please chose the number from commit types, and the Beta line used a separate base, the next minor version.

## Decision

1. **The stored version is `YYYYMMDD.N.0`.** `YYYYMMDD` is the release date in Asia/Seoul. `N` counts the stable releases of that day from 0. The patch is always `0`. `package.json`, tags (`v20261204.0.0`), `support.json`, and the updater files use this form, so it stays valid semver for npm and electron-updater.
2. **People see `YYYYMMDD.N`.** `displayVersion` in `@chaeyn/classify-protocol` (and in `scripts/release-version.mjs` for the workflows) drops the trailing `.0`. The About panel, the update texts, the Updates tab, the sidebar update button, `maru --version`, the site, the GitHub release title, and the `CHANGELOG.md` heading use it. A `0.x` version is shown unchanged.
3. **A Beta is `YYYYMMDD.N.0-beta.K`, shown as `YYYYMMDD.N-beta.K`.** Its `N` is one past the newest stable release of that day, so a Beta built after a stable release of the same day takes the next `N`. `K` counts the Beta builds of that base from 1.
4. **The workflows compute the number.** `scripts/release-version.mjs --next` picks the stable version from the date and the latest stable tag, and the release-please run passes it to the release-please CLI as `--release-as`. release-please still writes the release PR, the `CHANGELOG.md` entry, and the tag. `scripts/desktop-channel-version.mjs` picks the Beta version from the date and the stable and Beta feeds. Neither reads `package.json`.
5. **The switch is one way.** `20261204.0.0` is above every `0.x` version, so `0.2.5` apps and servers update to it with no change on their side. Nothing can move back: electron-updater does not install a lower version, the server refuses to move back, and both version scripts refuse any version that is not a date version.
6. **Windows builds use NSIS.** MSI caps the major version at 255, which an 8-digit major breaks. The desktop has no Windows build yet; `electron-builder.yml` names `nsis` as the only Windows target so that one added later works.

## Consequences

- The first date release is `20261204.0`, or the date it ships with `N` = 0.
- A `0.x` release can never be published again on `desktop/0/latest` or `desktop/0/beta`: every installed app is already past it. The feed path keeps its `0` because it names the feed, not the version.
- Version comparison code did not change. `compareReleaseVersions`, `checkPeers`, `minServer`, and the feed gate already compare each part as a number, and an 8-digit major fits in a JavaScript number.
- macOS reads `CFBundleShortVersionString` and `CFBundleVersion` as period-separated integers with no digit limit; electron-builder writes the stored version into both. The first date Beta build is the check on a real app.
- `release-floor.json` and `MIN_DESKTOP_VERSION` stay at `0.1.0-beta.1`. A floor on the new line is a date version such as `minSupported: 20261204.0.0`.
- The site shows the short form, and `apps/web/version.txt` holds it; `scripts/check-site-version.mjs` compares the live file with the short form of the tag.
- The design is in [docs/releasing.md](../releasing.md) and spec [0045](../specs/0045-shared-release.md).
