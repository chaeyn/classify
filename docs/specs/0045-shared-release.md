# 0045. Shared release line and required updates

- Status: accepted
- Issue: #842
- Related: spec [0014](0014-desktop-auto-update.md), spec [0048](0048-joint-update.md), spec [0007](0007-one-line-installer.md), ADR [0011](../adr/0011-desktop-auto-update.md), [releasing](../releasing.md)

## Goal

Desktop and server ship as one version from one tag. Since issue #1397 it is a date version, `YYYYMMDD.N.0`, shown as `YYYYMMDD.N` ([ADR 0028](../adr/0028-date-versions.md)); the 0.x line ended at `0.2.5`. The 0.x public line started at `0.1.0` on a new feed path. An install that is below the feed's floor must update before the app can be used. A desktop and a server that disagree on the minimum version say which side to update.

## Scope

| In | Out |
|---|---|
| One version in the desktop package, the server package, and `memory-import` | Rewriting `CHANGELOG.md`, and the signed `v0.1.0` build (#844) |
| New feed prefix `desktop/0/` | Changing `appId` or `productName` |
| `support.json` next to `latest-mac.yml` | Auto-moving a 0.6.x install down to 0.1.0 |
| `app.version` after hello | Adding fields to `hello` |
| Forced screen and the sidebar update button | A new design token |

`electron-updater` does not install a lower version, so a 0.6.x install that kept reading `desktop/latest` would move back up to 0.6.x. New builds publish under `desktop/0/latest` and `desktop/0/beta`. The old prefixes are no longer written, so those installs stop receiving updates.

`appId` stays `com.chaeyn.maru` and `productName` stays `Maru`, so a hand reinstall keeps the user data, the device pairing, and the saved secrets.

## Version reporting

`maru --version` and `maru -v` print the server's release version and exit 0. That is the stamp in `apps/server/release-version`, which `install.sh --server` and the Beta build write. Without the stamp it is the `apps/server/package.json` version as `X.Y.Z-beta.0` (spec 0007), and `MIN_SERVER_VERSION` is `0.1.0-beta.0` so such a server still connects. `GET /healthz` on the primary and on a joined daemon adds `version` next to `ok` and `protocol`. `maru doctor` accepts that field and still accepts a body that omits it.

release-please runs only when the maintainer starts it: Actions, release-please, Run workflow, with an optional `version` input (`YYYYMMDD.N.0`). An empty input takes today's date in Asia/Seoul and `N` one past today's last stable release (`scripts/release-version.mjs --next`). The run opens the release PR with the release-please CLI and `--release-as <version>`, which manifest mode honours (the action's `release-as` input is ignored there, issue #1453); release-please no longer computes the version from the commits. The run then checks that `.release-please-manifest.json` on the release branch names that version, and closes the PR and fails when it does not. A value that is not a date version or not newer than the latest stable release fails the run. The run rewrites the new `CHANGELOG.md` heading on the release PR to the short form, and after the merge it titles the GitHub release with the short form. The run closes an open release PR and opens a new one, so no release PR exists between releases. A push to `main` starts the workflow only when it changes `.release-please-manifest.json`, which is the merge of the release PR; that run tags the release and dispatches `desktop-build`. A `publish` input that releases without a PR is not offered, because the version files and `CHANGELOG.md` are written by the release PR.

release-please `extra-files` include `apps/server/package.json` `$.version`, the matching `package-lock.json` entry, and the server's `@chaeyn/classify-memory-import` dependency so the shared packages stay on one number. The floor file `release-floor.json` is not rewritten by the workflow. A release body line `minSupported: YYYYMMDD.N.0` overrides it for that publish only.

## Peer check

`hello` is unchanged, so an older desktop still connects. After hello succeeds, the desktop calls `app.version`:

| | Shape |
|---|---|
| params | `{ version, minServer }` |
| result | `{ version, minDesktop }` |

Both values match `X.Y.Z` with an optional `-beta.N`. The floors shipped in the protocol package are `MIN_DESKTOP_VERSION` and `MIN_SERVER_VERSION`, both `0.1.0`. They are independent of the feed floor.

| Situation | What the desktop shows |
|---|---|
| Desktop below `minDesktop` | `Update Maru to <minDesktop> or newer. This app is <desktop>.` |
| Server below `minServer`, or the server version cannot be read | `Update Maru Server to <minServer> or newer. This server is <server>.` |
| The method is missing (`unknown_method`, `not_found`, or `unavailable` whose message says the method is not available) | `Update Maru Server to <minServer> or newer. This server did not report a release version.` |

When both sides are too old, the desktop sentence comes first. The status is the existing `refused` / `version_mismatch`, and the banner leads with that sentence. Any other error drops the socket and reconnects. Events that arrive during the check are kept and applied once the check passes, including the `reset` the server sends immediately after hello.

`app.version` is a read method, so a main-device move does not refuse it.

## Feed manifest

`scripts/write-update-manifest.mjs` writes `apps/desktop/release/support.json` before the R2 upload. `scripts/publish-desktop-r2.sh` uploads it next to `latest-mac.yml` when the file is present. The file is:

```json
{ "latest": "0.1.2", "minSupported": "0.1.1", "notes": "…" }
```

`notes` is the release text with the `minSupported:` line removed. The app stores that string as `text`. Both the stable and the Beta build add `commit`, the source commit of that build, and `serverArchive` and `serverSha256`, the name and SHA-256 of that commit's source archive (`scripts/pack-server-source.sh`) published in the same folder and in the version folder. `install.sh --server` downloads and builds that archive from `0/latest` or `0/beta` (spec 0007).

`release-floor.json` is `0.1.0-beta.1`, so a `0.1.0-beta.N` app is at or above the floor of `0.1.0` and sees it as an optional update, not a forced one.

A stable publish also copies its build, `support.json`, and updater files into the Beta feed when it is empty or holds an older version (`scripts/desktop-channel-version.mjs behind <version>`, checked before any upload). A Beta app, and a server on `MARU_CHANNEL=beta`, then sees the stable release as its update. A Beta feed already past that release keeps its own build. The next Beta of the same day takes the next `N` (`20261204.1.0-beta.1` after `20261204.0.0`).

| Running version | Gate |
|---|---|
| Below `minSupported` | Forced. A blocking screen with the text and one Update button. The app stays on that screen until it restarts on the new version. |
| At or above `minSupported` and below `latest` | Optional. The account chip stays. A primary button with the cloud-download icon takes the Connect apps slot in the sidebar footer. Connect apps moves to its left in the expanded sidebar and sits above it in the rail. The tooltip is the version (`latest`). The click checks, downloads, and restarts. If an agent run is still active it asks before restarting. |
| Updater status `ready` or `available`, and the gate is not forced | The same button, including when the feed gate is hidden. The tooltip is that status version. A download in progress keeps the last version on the button. |
| Current, or the file is missing, not JSON, or has `minSupported` above `latest`, and the updater has not found a build | Hidden. No sidebar button. A failed read never shows the forced screen. An unpackaged or unsigned build does not read the file. |

The Update button checks and downloads, then restarts. If an agent run is still active it asks before restarting, using the same warning as the quiet update banner. The quiet banner stays for an update that is already downloaded.

## Replacing an older build

Quit Maru. Run `install.sh` (add `MARU_CHANNEL=beta` for `0/beta`). It replaces `Maru.app` in Applications. Automatic update will not move a 0.6.x install onto this line.

A desktop already on `0.7.0-beta.x` reinstalls by hand too. That build is newer than the beta versions this line publishes (`0.2.0-beta.N` from the `0.1.0` manifest), and the updater does not install an older version. Replacing `Maru.app` keeps user data, device pairing, and saved secrets. [docs/releasing.md](../releasing.md) records that this is accepted.

## Test plan

- Protocol: ordering, both sides current, desktop too old, server too old, both too old, unreadable server version.
- Server: `maru --version`, `GET /healthz` includes `version`.
- Desktop client: server too old, desktop too old, missing method, an event that arrives during the check is applied.
- Feed: forced, optional, current, floor above latest, unreachable feed stays hidden. Unsigned build stays hidden.
- `node --test scripts/write-update-manifest.test.mjs` and `scripts/desktop-channel-version.test.mjs`.
