# Releasing

Desktop and server share one version, a date version
([ADR 0028](adr/0028-date-versions.md)). The stable feed is
`https://releases.classify.chaeyn.com/desktop/0/latest/`. This page is the order the
maintainer follows. It does not create a tag or a release, or upload artifacts by itself.

## Version numbers

| | Stored (package.json, tag, feeds) | Shown (app, site, release title, CHANGELOG) |
|---|---|---|
| Stable | `20261204.0.0`, tag `v20261204.0.0` | `20261204.0` |
| Beta | `20261204.1.0-beta.2` | `20261204.1-beta.2` |

- `YYYYMMDD` is the release date in Asia/Seoul. `N` counts the stable releases of
  that day from 0: the second stable release of a day is `N + 1`.
- A Beta takes the `N` after the newest stable release of its day, and `K` counts
  its builds from 1. A Beta after `20261204.0.0` is `20261204.1.0-beta.1`.
- `scripts/release-version.mjs` computes the stable number and shows the short form
  (`--display`). `displayVersion` in `@chaeyn/classify-protocol` does the same in the
  app and the server.
- The first date release is `20261204.0`, or the date it ships with `N` = 0.

The switch from `0.2.5` is one way. `20261204.0.0` is newer than every `0.x`
version, so installed `0.2.5` apps and servers update to it on their own. A `0.x`
version can never be published again: electron-updater does not install a lower
version, and both version scripts refuse anything but a date version.

`v0.1.0` is the first GitHub release. There are no older releases or tags.
`.release-please-manifest.json` is already `0.1.0`. `bootstrap-sha` in
`release-please-config.json` is `d036cf0ec151fb2bc26ade2770cf7dd12b344ae1`, the
commit this line starts after. release-please ignores history through that commit.
A `chore` commit does not bump the version. The next release-please PR is the first
automated one, and it starts from the `v0.1.0` tag.

## How to check a change

Pick the lightest check that answers the question. A Beta is not a way to look at
one fix: it takes a macOS runner for 12 to 26 minutes, signs, notarizes, and uploads
to R2.

| Change | Check | Build | Upload |
|---|---|---|---|
| UI or renderer | The desktop from source on the Mac, paired with the home server | none | none |
| Server only | The home server updated to `main` or the branch | none | none |
| Behaviour only an installed app has: auto-update, Keychain, macOS permissions, deep links | A local build on the Mac, not notarized | local | none |
| Several fixes to test together, or one installed app on several devices | A Beta | macOS runner | R2 |
| A release | A stable, after the site update and the maintainer's check | macOS runner | R2 |

1. **UI or renderer.** On the Mac, from a checkout of the branch:

   ```sh
   npm ci
   npm run dev -w @chaeyn/classify-desktop
   ```

   Pair the window with the home server as usual. Vite reloads the renderer on save.

2. **Server only.** On the home server, build the checkout and restart the service.
   No desktop build.

   ```sh
   git -C <checkout> fetch origin
   git -C <checkout> checkout <branch>
   git -C <checkout> pull --ff-only
   MARU_SERVER_SOURCE=<checkout> sh <checkout>/scripts/install.sh --server
   systemctl --user restart maru.service
   classify status
   ```

   Go back to `main` the same way when the check is done.

3. **Installed-app behaviour.** On an Apple silicon Mac:

   ```sh
   npm run mac:local
   ditto -x -k apps/desktop/release/Classify-<version>-arm64-mac.zip /Applications
   ```

   `scripts/mac-local-build.sh` runs `dist:mac:dev`: notarization off,
   `--publish never`, nothing uploaded. It signs with the Developer ID in the login
   Keychain when there is one; `--unsigned` skips signing. Auto-update and Keychain
   checks need the signed build: an unsigned app does not update itself, and
   Keychain asks again after each rebuild. A `ditto` install from a local file
   carries no quarantine flag, so Gatekeeper does not ask for notarization.
   `--version 20261203.0.0-local.1` builds an older version for the run only (the
   `package.json` change is put back), so the installed app sees the published
   Beta or stable as an update and you can watch it update. The build also packs
   Classify Server from the checkout into the app, as the release does.

4. **Beta.** At most once or twice a day, with several changes bundled.
   `desktop-beta-build` skips the build when nothing under `apps/desktop`,
   `apps/server`, `packages`, `package.json`, or `package-lock.json` changed since
   the commit in `desktop/0/beta/support.json` (`scripts/beta-changes.sh`). The run
   summary says which. Dispatch with `force` to build anyway, for example after a
   release script change:

   ```sh
   gh workflow run desktop-beta-build.yml --ref main -f force=true
   ```

5. **Stable.** Only after the site shows the new version (next section) and the
   maintainer has checked the newest Beta.

## Update the site before every stable release

The landing page is `apps/web`, served at `https://classify.chaeyn.com`. It must show
the version being released before that stable is published, never after. Do this
before the first step of "Promote a Beta to v0.1.0" or "Every later release".

1. Set the short version (`20261204.0`) in `apps/web/version.txt` and in
   both pages, `apps/web/index.html` and `apps/web/ko.html`: the release notes link
   (`releases/tag/v20261204.0.0`) and label (`20261204.0 release notes`, in Korean
   `20261204.0 릴리스 노트`) in the hero, and the footer (`Classify 20261204.0`).
   Search both pages for the previous version to find every place. A script test
   fails when either page and `version.txt` disagree. The version text is not
   generated at build time: the site is deployed before the release-please pull
   request bumps the app version, so no build input names the new version yet.
2. Read the `## [YYYYMMDD.N]` section of `CHANGELOG.md` and update any claim on the
   two pages that the release changes. After a change to the Korean text, rebuild its
   font file ([web pages](design/web-pages.md#korean-page)). Check that the install command, the license text (Apache-2.0), and the
   download links still match the release, and that nothing names a removed
   channel or Discord.
3. Merge the change to `main`, then deploy the site: run the `Site publish`
   workflow on `main` (`gh workflow run site-publish.yml --ref main`). It runs
   `scripts/publish-site-r2.sh`, which syncs `apps/web` to the `site/` prefix of
   the `maru-releases` bucket that the `maru-install` Worker serves
   (`workers/install`), with the R2 credentials of the `release` environment. It
   never deletes; the bucket also holds the release feeds.

   The Worker caches HTML for five minutes and other assets for an hour.
4. Open `https://classify.chaeyn.com` and check that it shows `YYYYMMDD.N`, the new notes,
   and working links. Do not publish the stable until it does.

   `desktop-build` enforces this on a stable tag. Its first step after the tag
   check runs `node scripts/check-site-version.mjs vYYYYMMDD.N.0`, which reads
   `https://classify.chaeyn.com/version.txt` and stops the job, before anything is
   built or uploaded, when the live site does not show the short form
   `YYYYMMDD.N`. Deploy the site,
   then re-run `desktop-build` on the tag. The GitHub release is already public at
   that point; the update feeds are not written until the gate passes.

Beta builds do not need a site update.

## Promote a Beta to v0.1.0

The stable release is the newest Beta build, rebuilt from the same commit. Nothing
in the repository is edited by hand. Do these in order, in one sitting.

1. Read the commit of the newest Beta, and check that it is on `main` and that its
   app version is `0.1.0`. `desktop-build` refuses a tag that does not name the
   version in `apps/desktop/package.json` at that commit.

   ```sh
   commit="$(curl -fsSL https://releases.classify.chaeyn.com/desktop/0/beta/support.json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).commit')"
   git fetch origin main
   git merge-base --is-ancestor "$commit" origin/main && echo "on main"
   git show "$commit:apps/desktop/package.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version'
   ```

2. Tag that commit and publish the GitHub release, marked latest. Use the
   `## [0.1.0]` section of `CHANGELOG.md` as the notes. Do not attach files by hand,
   and do not ask release-please to create this tag.

   ```sh
   git tag v0.1.0 "$commit"
   git push origin v0.1.0
   gh release create v0.1.0 --repo chaeyn/classify --verify-tag --latest --title v0.1.0 --notes-file notes.md
   ```

   `notes.md` is the `## [0.1.0]` section only. Add a line `minSupported: X.Y.Z` to
   the notes only when older installs must be forced to update. Without it the floor
   is `release-floor.json`, `0.1.0-beta.1`, so a Beta app sees `0.1.0` as an optional
   update.

3. Publishing the release starts `desktop-build` on the tag. It builds signed and
   notarized, and it requires `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`,
   `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`. A missing secret fails the job; it
   never falls back to an unsigned app. Fix the secrets and re-run `desktop-build`
   on the tag. The job then:
   - ships the legacy-named `Maru Server.app` helper inside `Classify.app` (the macOS service helper, spec [0058](specs/0058-mac-server-helper-app.md)) with the node pinned in `apps/desktop/build/server-helper-node.json`, signed in the same step and checked by `scripts/ci-mac-verify-helper.sh`. Bump the pin there to change its node; the checksum comes from `SHASUMS256.txt` on nodejs.org,
   - ships the pinned cua-driver in `Classify.app/Contents/Resources/cua-driver/` (ADR [0029](adr/0029-bundle-cua-driver.md)), downloaded from the `trycua/cua` release and checked against `apps/desktop/build/cua-driver.json`, signed in the same step and checked by the same script. A bump changes `version` and the one `sha256` entry (keyed by the new archive name, from the release's `checksums.txt`) together with `CUA_DRIVER_PIN` and the installer hashes in `apps/server/src/desktop/mac-pin.ts`; `mac-pin.test.ts` fails otherwise. Run the cua-driver contract tests (`apps/server/src/desktop`, `apps/server/src/computer`) on the bump,
   - builds Classify Server into `Classify.app/Contents/Resources/server/` in `afterPack` (spec [0071](specs/0071-one-mac-install.md), `apps/desktop/scripts/server-bundle.cjs`): `npm run build -w @chaeyn/classify-server` in the checkout, the tracked files except `apps/server/bench/` (bench fixtures are not runtime files, and their non-ASCII filenames decompose on HFS+ and break the signed DMG) and the built `dist/` folders copied to `server/app/`, `npm ci --omit=dev` there (it needs the npm registry), node-pty's other prebuilds and the packages `npm ls` calls extraneous dropped, and `server/version` written as `install.sh` writes it for the app's version. Its native files are signed in the same step with the helper's entitlements. `scripts/ci-mac-verify-helper.sh` checks their team, starts `bin.js --help` under the helper's node, and compares the version with the app's. A server that does not build fails the job,
   - packs the server source of the tagged commit with `scripts/pack-server-source.sh`
     (`maru-server-0.1.0.tar.gz`),
   - writes `support.json` with `latest`, `minSupported`, `notes`, `commit`,
     `serverArchive`, and `serverSha256`,
   - uploads the app zip, its blockmap, the DMG, the archive, `support.json`, and
     `latest-mac.yml` to `desktop/v0.1.0/`, all at the same time; that is the only
     copy of the zip and of the DMG. When one of them fails, the job stops before
     it writes a feed folder,
   - then writes `desktop/0/latest/`: the archive, `support.json`, and last a
     `latest-mac.yml` whose `url` and `path` are `../../v0.1.0/<zip>`,
   - writes the same small files into the Beta feed (`desktop/0/beta/`) when it is
     empty or holds an older version, so Beta apps and servers update to `0.1.0`. A
     Beta feed already on the next minor keeps its build.

   The job log ends with `uploaded N objects, B bytes`. B is about one zip plus
   one DMG plus the server archive.

4. Confirm the publish. Each of these answers HTTP 200, and `support.json` names
   `0.1.0` and the tagged commit.

   ```sh
   base=https://releases.classify.chaeyn.com/desktop/0
   curl -fsSL "$base/latest/support.json"
   curl -fsSI "$base/latest/maru-server-0.1.0.tar.gz"
   curl -fsSL "$base/latest/latest-mac.yml"
   curl -fsSI "$(dirname "$base")/v0.1.0/Classify-0.1.0-arm64-mac.zip"
   curl -fsSI "$(dirname "$base")/v0.1.0/Classify-0.1.0-arm64.dmg"
   curl -fsSL "$base/beta/support.json"
   ```

5. Smoke test, after the publish. Do not announce the release until these pass.
   - Clean macOS user: `curl -fsSL https://classify.chaeyn.com/install.sh | sh` installs
     the zip, and Gatekeeper opens Classify with no warning.
   - An app on the previous stable and one on the previous Beta update to `0.1.0`;
     the updater log shows the blockmaps of both versions (a differential download).
   - Clean Linux machine: `curl -fsSL https://classify.chaeyn.com/install.sh | sh -s -- --server`
     builds `0.1.0` from the releases host with no GitHub access, and `classify --version`
     prints `0.1.0`. Pair the desktop, send a message, open a terminal.
   - A Beta app paired with a Beta server: the update button offers `0.1.0`, updates
     the server first, then the app.

## Beta already on 0.7.0-beta

Accepted: desktops already on `0.7.0-beta.x` reinstall by hand. They were published
on the old `desktop/beta` prefix. New beta builds publish under `desktop/0/beta`,
and `scripts/desktop-channel-version.mjs` numbers them from the `0.1.0` manifest
(`0.2.0-beta.N`). That is older than `0.7.0-beta.x`, and the updater does not
install an older version. Quit Classify and run `install.sh` (add `MARU_CHANNEL=beta`
for the Beta). It replaces `Classify.app`. The app id is `com.chaeyn.classify`; the earlier `com.chaeyn.maru` data folder migrates on first launch, so user data, device pairing, and saved secrets stay.

The updater files `latest-mac.yml` and `beta-mac.yml` name the zip.
`scripts/publish-desktop-r2.sh` uploads every file a yml names. A named file that
was not built fails the job.

## Every later release

First update the site (previous section). The stable is not published until the live
page shows this version.

Release notes: put a short `## What's new in YYYYMMDD.N` list at the top of the GitHub
release body, above the `## [YYYYMMDD.N]` changelog that release-please writes. This
curated list is the best display: the app shows it as written under What's new -> New.
The update feeds (`support.json` `notes`) take only that list, or the whole body when
there is none. When the body is a full changelog, the app cleans it for display
(strips links, hashes, scopes, and internal test/docs lines, and maps sections to
New, Fixed, and Improved), but a hand-written list still reads better. `desktop-build`
reads the body when it runs. Editing the release later runs `Feed notes`, which
rewrites `notes` in `desktop/vYYYYMMDD.N.0/` and in each channel feed that serves that
version.

1. Open the release pull request. In GitHub go to Actions, then release-please, then Run
   workflow, and leave the version empty. Empty means today's date in Asia/Seoul with `N`
   one past today's last stable release (`node scripts/release-version.mjs --next
   --latest <tag>` prints it). A value (`YYYYMMDD.N.0`) overrides it. The run refuses a
   value that is not a date version or is not newer than the latest stable release. It
   closes any release pull request that is still open, then opens a fresh one with the
   release-please CLI (`release-please release-pr --release-as <version>`), which applies
   the version in manifest mode; the action's `release-as` input does not. No
   `Release-As:` commit is needed. The run then reads `.release-please-manifest.json` on
   the release branch (`release-version.mjs --check-manifest <version>`): when it names
   another version, the run closes that pull request and fails. Otherwise it rewrites the
   `CHANGELOG.md` heading to the short form. From a
   terminal: `gh workflow run release-please.yml`. Merges to `main` do not open or
   refresh a release pull request. Run it on the day the release ships: the date is the
   day the pull request was opened.
2. Merge the release-please pull request. That tags `vYYYYMMDD.N.0`, titles the GitHub
   release `YYYYMMDD.N`, updates `CHANGELOG.md`,
   and keeps the desktop, server, and memory-import versions on the same number.
   The merge changes `.release-please-manifest.json`, and that file is the only path
   that starts the workflow on a push. On a push the workflow runs
   `release-please-action` only to tag and release, never to open a pull request, so the
   tag and the `desktop-build` dispatch still follow the merge. `make-latest: false` in
   `release-please-config.json` keeps the previous stable as the latest GitHub release,
   so `/releases/latest` keeps pointing at a release with its assets until the new build
   finishes uploading.
3. Check `desktop-build`. It must be green, signed, and notarized. A missing Apple
   secret fails the job.
4. Set `minSupported` when an older install must update before it can be used.
   Change `release-floor.json` on `main` before the build, or put one line
   `minSupported: YYYYMMDD.N.0` in that release's body. The body line applies to that
   publish only.
5. Smoke test the same checks as v0.1.0, with the version you just built. `classify --version`
   and the app's About panel show the short form, `YYYYMMDD.N`. To see
   the forced screen, package a build with `npm run dist:mac -w @chaeyn/classify-desktop`
   and `-c.publish.url` pointed at a scratch feed you control, never `desktop/0/*`,
   and raise `minSupported` there above the installed version.
6. Publish is the R2 upload from the green `desktop-build` job. Confirm
   `desktop/0/latest/support.json` and the zip that `latest-mac.yml` names in
   `desktop/vYYYYMMDD.N.0/`. After the mac artifacts are attached to the release, R2 is
   published, and old folders are pruned, the last `desktop-build` step marks the release
   latest (`gh release edit --latest`). A failed build leaves the previous stable as
   latest; fix the failure and re-run `desktop-build` on the tag.
7. Check `install.sh` and `llms.txt` (next section).

Installed apps and servers read the feed every 30 minutes. The update button in the
app updates the paired server first, then the app (spec
[0048](specs/0048-joint-update.md)). A server installed with `install.sh --server` and
running as a user service updates itself from the server source that the release
publishes next to the app (`desktop/0/latest/maru-server-<version>.tar.gz`, or
`desktop/0/beta/` for a Beta) and keeps the replaced build until the new one answers on `/healthz`. A server installed another way must be
updated by hand, and the app shows a banner until both sides match.

Beta stays manual: `desktop-beta-build`. It does not write the stable feed, and it
skips the build when no desktop or server source changed since the last Beta (see
"How to check a change"). By default it numbers the build from today's date and the feeds (`scripts/desktop-channel-version.mjs beta`, see "Version numbers"). Its `version` input sets the number instead, for example `20261204.1.0-beta.1`; the job refuses a value that is not `YYYYMMDD.N.0-beta.K` or is not newer than every version in the Beta and stable feeds. `desktop-beta-build` also packs the server source of
the built commit (`scripts/pack-server-source.sh`) and publishes it before the Beta
`support.json` that names it with its SHA-256. After a Beta publish, confirm that
`desktop/0/beta/support.json` has `serverArchive` and that the archive downloads. A dispatch without Apple secrets still packages an
unsigned build for that workflow. Unsigned builds do not update themselves.

Before announcing a Beta, install it on the owner Mac and launch the app once. Confirm the log shows the new version and `window shown` / `status connected`, the Dock icon and window open, and no new crash report appears in `~/Library/Logs/DiagnosticReports`. The build job already loads the packaged `macos-speech.node` in `scripts/ci-mac-verify-speech.sh`, requires its `buildKind()` to be `real`, and calls `isSupported()` to exercise the Swift symbol (its value can be `false` on a GitHub-hosted runner because on-device speech is device dependent); the launch check catches startup failures that happen only inside the signed Electron app. Stop the rollout if the app crashes or the window does not show.

After a successful Beta publish, the build runs
`scripts/prune-desktop-r2.mjs --channel beta`, which keeps the newest three Beta
version folders and never touches a stable version or a version a feed yml names.
After a successful stable publish, `desktop-build` runs it with `--channel stable`,
which keeps the newest three stable version folders the same way. Both runs also
remove server archives in `desktop/0/latest/` and `desktop/0/beta/` that the
folder's `support.json` does not name. It only lists what it would delete until the
repository variable `R2_PRUNE_APPLY` is `true`. Read the dry-run list in the next
build log before you set it. To check by hand with the R2 secrets in the
environment: `node scripts/prune-desktop-r2.mjs --channel beta` or `--channel stable`
(add `--apply` to delete).

## CI runners and signing

Every workflow runs on a GitHub-hosted runner. `desktop-build` and the Beta
`build-mac` job run on `macos-26` (Apple Silicon) in the `release` environment;
the Beta version job, `site-publish`, `release-please`, and `CI` run on
`ubuntu-24.04`. Each run starts on a fresh machine, so nothing carries over from an
earlier build. The macOS 26 runner has the macOS 26 SDK, so the desktop app builds
the on-device speech module instead of the stub; the workflow fails when the built
module does not support on-device speech.

`scripts/ci-mac-signing-prepare.sh` writes the App Store Connect key under
`RUNNER_TEMP` and exports `CSC_NAME`, the SHA-1 of the `CSC_LINK` certificate.
electron-builder imports `CSC_LINK` into a temporary keychain, and
`apps/desktop/scripts/sign-mac-with-hash.cjs` signs by that hash, so `codesign`
never matches a second identity with the same common name, as it can on a
developer Mac. `scripts/ci-mac-signing-cleanup.sh` deletes the key and the
temporary keychain and restores the keychain search list.

The main app is signed with `build/entitlements.mac.app.plist` and embeds
`build/classify-developer-id.provisionprofile`, which authorizes its restricted
entitlements (spec [0024](specs/0024-notifications-and-unread.md#macos-communication-notifications-1899)).
Before signing, the sign hook runs `apps/desktop/scripts/provisioning-profile.cjs`.
It fails the package step when the profile does not list the signing certificate
hash, has expired, or does not grant every entitlement outside
`com.apple.security.*` that the app claims, when such an entitlement is claimed
with no profile, or when a helper would inherit one. A new Developer ID certificate
needs a new profile from the Apple Developer site committed in the same PR.

## install.sh and llms.txt

`https://classify.chaeyn.com/install.sh` and `https://classify.chaeyn.com/llms.txt` are
served by the `maru-install` Worker in `workers/install`. It answers `GET` and `HEAD`
for those two paths only, from the objects `install.sh` and `llms.txt` at the root
of the `maru-releases` bucket (R2 binding `BUCKET`), with
`content-type: text/plain; charset=utf-8`, `cache-control: public, max-age=300`, and
an `etag`. It also serves the project site from the `site/` prefix that the Site
publish workflow fills from `apps/web`, by file type: pages, styles, scripts,
images, video, fonts, text, XML, and JSON (the OAuth client metadata document at
`/oauth/client-metadata.json`, spec 0028 §4.1). Every other path is 404, and every
other method is 405. Deploy it with
Wrangler from `workers/install`; `wrangler.jsonc` names the custom domain and the
bucket and holds no account id.

The objects come from the release. After the feed files, `desktop-build` runs
`scripts/publish-desktop-r2.sh`, which uploads `scripts/install.sh` and `llms.txt`
of the tagged commit to the bucket root on a stable release only. Beta
builds never touch them, so the one-line install always installs the last stable
release. A stable publish without either file stops before any upload.

To check them after a release (the Worker caches for up to five minutes):

```sh
curl -fsSL https://classify.chaeyn.com/install.sh | head
curl -fsSL https://classify.chaeyn.com/install.sh | shasum -a 256
git show vYYYYMMDD.N.0:scripts/install.sh | shasum -a 256
curl -fsSL https://classify.chaeyn.com/llms.txt | shasum -a 256
git show vYYYYMMDD.N.0:llms.txt | shasum -a 256
```

Each pair of sums must match. On Linux, `sha256sum` does the same as `shasum -a 256`.

## Objects the zip-and-DMG layout no longer produces

Releases before issue #1188 left DMG blockmaps, stable-named DMG checksums, and
binary copies (DMGs included) in the feed folders. A DMG in a version folder is
never listed. List them with R2 credentials in the environment:

```sh
node scripts/prune-desktop-r2.mjs --legacy
```

It is a dry run. Each line names an object, its size, and why it is no longer
produced. Lines that start with `held` are kept because a live feed yml,
`support.json`, or the published `install.sh` still needs them. They become
deletable after the first stable release with this layout. Pass `--apply` to delete
the listed objects. A workflow never runs it.

## Remove in 0.3.0

These one-time migrations only serve installs that update from old builds. Delete each
one in 0.3.0, once supported versions no longer need it (noted 2026-12-01, issue 1232).

| Migration | Where |
|---|---|
| `gateway-device.json` and `gateway-connection.json` renamed to the current names | `apps/desktop/src/main/connection/settings-files.ts`, `LEGACY_DIRS` in `apps/desktop/src/main/identity.ts` |
| Legacy `runs-settings.json` path | `apps/desktop/src/main/index.ts`, `apps/desktop/src/main/runs/index.ts` |
| Nightly and dev update channel mapped to beta | `apps/desktop/src/shared/updater.ts` |
| Old local message queue flushed to the server | `apps/desktop/src/renderer/assistant/legacyQueue.ts` |
| Browser-stored teams (`maru.bot-groups`) sent to the server once, then the key dropped | `apps/desktop/src/renderer/assistant/legacyTeams.ts` |
