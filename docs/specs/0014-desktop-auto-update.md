# 0014. Desktop auto-update from public R2 releases

- Status: accepted
- Milestone: M2
- Issue: #147, #169, #247, #1121
- Related: ADR [0011](../adr/0011-desktop-auto-update.md), spec [0007](0007-one-line-installer.md), PRODUCT.md §13.1

## Goal

The installed Maru desktop app (macOS arm64) checks a
public release host feed, downloads a newer build in the background, and
restarts into it after the user agrees. From the 0.1.0 line, Stable uses
`https://releases.maru.chaeyn.com/desktop/0/latest`. The opt-in Beta channel
uses `…/desktop/0/beta`. There are only these two channels. The previous
`desktop/latest` and `desktop/beta` prefixes are left in place so 0.6.x
installs stop moving. Updates do not depend on GitHub. Unpackaged and unsigned builds stay quiet.
A build below the feed floor is forced to update (spec [0045](0045-shared-release.md)).

## User stories

- On launch (and periodically when automatic checks are on), I learn when a
  newer release is ready without hunting Release pages or holding a token.
- The download does not interrupt my work; I restart when I choose.
- If an agent run is still active, Maru warns before restarting for an update.
- In Settings → Updates I can pick Stable or Beta, check now, and
  turn automatic checks off.
- A Beta build shows a clear channel label in Settings / Updates.
- `install.sh` installs the zip that the stable feed names, from the same
  host; `MARU_CHANNEL=beta` installs from the Beta feed.

## Scope

| In | Out |
|---|---|
| `electron-updater` + generic provider on R2 (ADR 0011) | Windows |
| mac arm64 zip (the DMG is a manual download only) | Linux desktop packages; unsigned / unpackaged update checks |
| `latest-mac.yml` + blockmaps on R2 (`desktop/<tag>/`, `desktop/0/latest/`, `desktop/0/beta/`) plus `support.json` | Shipping a GitHub or R2 token in the repo or binary |
| Settings → Updates channel + automatic-check + sidebar update button | Forcing install while a run is active without warning |
| `desktop-beta-build` CI (manual dispatch) | End-to-end update against a live R2 object in CI |
| Unit tests for update policy and channel/version logic | |

## Design

### Eligibility

Updates run only when packaged and release-shaped: a code-signed macOS app.
Otherwise status is
`disabled` and Settings explains that this build does not update.

### Channels and feeds

| Channel | Default | Feed URL | Who publishes | Version shape |
|---|---|---|---|---|
| Stable | yes | `…/desktop/0/latest` | `desktop-build` on a release tag | `X.Y.Z` (release-please) |
| Beta | opt-in | `…/desktop/0/beta` | `desktop-beta-build` (manual dispatch) | `<base>-beta.<n>` |

`electron-builder.yml` declares the Stable URL for packaged releases:

```yaml
publish:
  provider: generic
  url: https://releases.maru.chaeyn.com/desktop/0/latest
```

Beta CI overrides `-c.publish.url` to `…/desktop/0/beta` and stamps the app
version as `<base>-beta.<n>`.

#### Retired channels

Nightly (`desktop/0/nightly`, `<base>-nightly.<n>`) and the older Development
channel (`desktop/dev`, `<base>-dev.<n>`) are gone. No workflow builds them, the
app does not offer them, and `install.sh` refuses `MARU_CHANNEL=nightly` and
`dev`. A saved `nightly`, `dev`, or `development` channel parses as Beta, and the
next save writes `beta`. `allowDowngrade` stays false, so an install that runs a
Nightly build waits on Beta until a Beta or Stable build is newer. The old
objects stay on R2 until someone deletes them by hand.

#### Prerelease version

Versions are date versions ([ADR 0028](../adr/0028-date-versions.md)).
`scripts/desktop-channel-version.mjs` picks the Beta version before the build:

1. The day is today's date in Asia/Seoul, `YYYYMMDD`.
2. Read the Stable feed `desktop/0/latest/`. `N` is one past the newest stable
   release of that day, or `0` when none shipped that day.
3. Read the Beta feed. `K` is one past the newest Beta of `YYYYMMDD.N.0`, or `1`.

The result is `YYYYMMDD.N.0-beta.K`. A Beta after a stable release of the same
day takes the next `N`, so a Beta is always newer than every Stable already
shipped, and the Stable release of that `N` is newer than its Betas.

A Beta dispatch can set the version with the `version` input
(`desktop-channel-version.mjs beta --version YYYYMMDD.N.0-beta.K`). The script
refuses a value that is not a dated Beta version or is not newer than every
version in the Beta and Stable feeds, so installed apps still update. Any other
response on a feed it reads (network error, 5xx, a feed without `version:`, or a
Beta feed newer than the version being built) fails the job instead of guessing.

The workflow `run_number` only appears in the job log.

#### SemVer prerelease ordering

At the same `YYYYMMDD.N.0` base, SemVer orders `YYYYMMDD.N.0-beta.K` < `YYYYMMDD.N.0`, so a Stable
release at that base is newer than every Beta. `allowDowngrade` stays false on
both channels, so Beta → Stable never installs an older tagged build.

At runtime the main process calls `setFeedURL` from the saved channel. Flags:

- Stable: `allowPrerelease=false`, `allowDowngrade=false`
- Beta: `allowPrerelease=true`, `allowDowngrade=false`

Stable users never read `desktop/0/beta`. Beta builds are labeled "Beta build"
when the installed version matches `-beta.<digits>`.

### Release-host layout

A release builds one zip and one DMG. Each binary is stored once, in its version
folder; a channel folder holds only small files that point there. The updater ymls
name only the zip; the DMG has no blockmap and no stable-named copy.

| Folder | Objects |
|---|---|
| `desktop/<tag>/` | `Maru-<version>-arm64-mac.zip`, its blockmap, `Maru-<version>-arm64.dmg`, the server source archive, `support.json`, and the updater ymls as built (`url` and `path` are plain file names) |
| `desktop/0/latest/`, `desktop/0/beta/` | `latest-mac.yml` (and `<channel>-mac.yml`) whose `url` and `path` are `../../<tag>/Maru-<version>-arm64-mac.zip`, `support.json`, and the server source archive |

- `<tag>` always starts with `v` (`desktop/v0.2.0-beta.2/`), also for a channel build whose
  version has none, because the installer asks for `desktop/v<version>/`
- electron-updater resolves `../../<tag>/…` against the feed folder, so the zip and
  its blockmap come from `desktop/<tag>/`. For a differential download it reads the
  blockmap of the installed version at the same path with the version swapped, so
  it finds it in `desktop/<installed tag>/`. A missing old blockmap means a full
  download, not a failed update
- The server source archive stays in the channel folders too: a server installed
  with `install.sh --server` updates itself with the `install.sh` it kept, and older
  copies read the archive next to `support.json`. It is a few megabytes
- The publish uploads every object of `desktop/<tag>/` first, then the channel
  files, and the feed ymls last, so a feed never names a file that is not there yet
- Objects in a channel folder are uploaded with `Cache-Control: no-cache`, including
  `support.json`, because each build overwrites them

Beta (`desktop-beta-build`):

- Same layout, version `<base>-beta.<n>`
- Objects under `desktop/<version>/` and overwrite `desktop/0/beta/` only
- Never writes `desktop/0/latest/`
- Manual `workflow_dispatch` only (main or a release branch ref)

`scripts/publish-desktop-r2.sh <tag> mac [latest|beta]`
selects the feed prefix (`desktop/0/latest` by default). It ends with one line that
counts the objects and bytes it uploaded.

The Beta package step pipes its log through `scripts/phase-times.mjs`, which writes
the time of each phase (compile, package, sign, notarize, zip and DMG) to the job
summary.

The GitHub Actions artifact of a build is a fallback only. It is uploaded when the
R2 publish step failed (R2 secrets absent included) or was skipped after a good
package, as in a `desktop-build` dispatch on a branch. It holds the zip, the zip
blockmap, the DMG, and the updater ymls.

After a successful Beta publish, `scripts/prune-desktop-r2.mjs --channel beta
--keep 3` keeps the newest three `desktop/v<version>/` folders of that
pre-release channel. It never touches a stable `desktop/vX.Y.Z/` folder or anything
outside `desktop/v*-<channel>.<n>/`, and it never deletes a version that any
`desktop/0/<channel>/*.yml` names (its `version` field or any pre-release version in
its text). Without a feed yml it refuses to run. It is a dry run unless `--apply` is
passed; the Beta workflow passes `--apply` only when the repository variable
`R2_PRUNE_APPLY` is `true`. A prune failure does not fail the build.

After a successful stable publish, `desktop-build` runs the same script with
`--channel stable --keep 3`, which keeps the newest three stable `desktop/vX.Y.Z/`
folders under the same feed guard and never touches a pre-release folder. Without
`--channel stable` the script never selects a stable folder. Every run also removes
server archives in `desktop/0/latest/` and `desktop/0/beta/` that the folder's
`support.json` does not name; a folder without a `support.json`, or one that names no
archive, is left alone. `--apply` follows the same `R2_PRUNE_APPLY` variable.

`scripts/prune-desktop-r2.mjs --legacy` lists the objects under `desktop/` that this
layout no longer produces: DMG blockmaps and `.sha256` files, binary copies (DMGs
included) in `desktop/0/latest/` and `desktop/0/beta/`, server archives there that no
`support.json` names, the retired `desktop/0/nightly/` and `desktop/0/dev/` feeds,
version folders of retired channels, and anything outside `desktop/0/<channel>/` and
`desktop/v<version>/`. It holds every file a live feed yml names (and that file's
blockmap), the archive each live `support.json` names, and the file the published
root `install.sh` downloads while it still installs a DMG. It never lists a DMG in a
version folder, of any channel. It is a dry run unless `--apply` is passed, and it is
never run by a workflow.

The script reads `url` and `path` from each updater yml it uploads (`latest-mac.yml`,
and `beta-mac.yml` when that file was built) with `scripts/release-feed-files.mjs`.
Every named file must be a single file in `apps/desktop/release/`, or the job fails
before any upload. The same script writes the channel copy of each yml
(`apps/desktop/release/feed/`), with every name turned into `../../<tag>/<name>`.

Public `desktop-build` requires `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`,
`APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`. If any are missing, the job fails.
It does not build an unsigned app. A Beta dispatch still packages unsigned
when those secrets are absent. That workflow is not the public stable release. The release-day order is [docs/releasing.md](../releasing.md).

### Main process

- Channels under `updater:*` on the typed preload bridge.
- Preference: `userData/updater-settings.json` (`autoCheck` default true,
  `channel` default `stable`; older files without `channel` parse as Stable;
  `nightly`, `dev`, and `development` map to Beta).
- When eligible and `autoCheck`, check on ready, every 30 minutes, and on wake
  from sleep; always allow a manual check from Settings; re-check when the
  channel changes.
- `autoDownload` on; push status to the renderer (`checking`, `available`,
  `downloading`, `ready`, `not-available`, `error`, `disabled`).
- A check while `ready` keeps `ready` on screen, and a failed check keeps it.
  Only a newer release replaces it, going through `available` and
  `downloading` to `ready` for the newer version (#1798). While an update is
  `ready`, checks and the restart probe ask the feed without downloading that
  version again; only a newer offer downloads. On macOS, Squirrel stages the
  downloaded bundle when `quitAndInstall` runs, not when the download finishes,
  so an ordinary quit does not install a downloaded update and a later probe
  or download cannot remove the staged bundle.
- `restartToUpdate` updates the paired server first, then calls
  `quitAndInstall` after the renderer confirms (spec
  [0048](0048-joint-update.md)).

### UI

- Sidebar footer: as soon as an update is known (available, downloading,
  ready, an optional feed update, or app and server on different versions,
  spec [0048](0048-joint-update.md)), a primary cloud-download button takes
  the Connect apps slot. It is the only update control; there is no banner at
  the top of the window in any state. The tooltip is the version when known.
  While downloading, the button counts up to the reported whole percentage.
  With reduced motion, the number updates immediately. One click runs the
  check, download, and restart flow (spec [0045](0045-shared-release.md)).
  Stages without progress show an ellipsis. On failure the icon comes back and
  a dialog shows the error.
- Restart with active assistant or workspace runs opens a confirm dialog.
- Settings → Updates: installed version with a Beta label for Beta builds,
  channel segmented control (Stable / Beta), automatic-check Switch, a manual
  row, and short status line. The manual row shows "Check for updates", and
  while an update is `ready` it shows "Restart to update", which runs the same
  restart flow and active-work confirm dialog as the sidebar.

### Installer

`install.sh` uses `MARU_CHANNEL=stable|beta` when `MARU_VERSION=latest`
(default stable → `desktop/0/latest/`; `beta` → `desktop/0/beta/`). Any other
channel is refused. An explicit `MARU_VERSION` still pins `desktop/<tag>/`.

### No GitHub dependency

Install and update traffic use R2 only.
No `GH_TOKEN` is required on user machines for desktop updates or `install.sh`.

## Test plan

- Unit-test eligibility, settings parse (including Nightly and Development →
  Beta migration), channel feed URLs / flags, Beta version detection,
  version helpers (`desktop-channel-version.mjs`), active-run warning, and
  notice copy.
- Service tests: Stable / Beta `setFeedURL`, no downgrade on channel
  switch, re-check on channel change. A ready update is not downloaded again by
  a check or restart; a newer release found on restart downloads, updates the
  server first, and installs; a failed final check still installs the ready
  update.
- `npm run typecheck`, `lint`, `test`, `build` in the desktop workspace.
- `node --test scripts/release-feed-files.test.mjs`
- actionlint on the workflows; shellcheck on `scripts/*.sh`;
  `sh scripts/install.sh --dry-run`,
  `MARU_CHANNEL=beta sh scripts/install.sh --dry-run`, and
  `MARU_CHANNEL=nightly sh scripts/install.sh --dry-run` (refused).
- Human: a signed mac install sees a check against R2; unsigned /
  `npm run dev` stays disabled (not required in cloud CI).
