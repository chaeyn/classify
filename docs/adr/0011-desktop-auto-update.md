# 0011. Desktop auto-update via electron-updater (R2 feed)

- Status: accepted
- Date: 2026-11-16
- Updated: 2026-11-18 (Nightly + Beta channels; #247; Nightly base after a Beta); 2026-11-24 (Linux AppImage is no longer built or updated. Eligibility is the signed macOS app. `latest-linux.yml` is not part of the feed.); 2026-11-25 (Shared 0.1.0 line. Feeds move to `desktop/0/`. Old prefixes stay frozen. #842.); 2026-11-30 (Nightly and Development channels removed. Only Stable and Beta remain. A saved Nightly or Development choice parses as Beta. #1121.)
- Issue: #147, #169, #247, #842
- Related: ADR [0003](0003-desktop-toolchain.md), spec [0007](../specs/0007-one-line-installer.md),
  spec [0014](../specs/0014-desktop-auto-update.md), spec [0045](../specs/0045-shared-release.md), PRODUCT.md §13.1

## Context

M2 expects Maru to be usable as a daily desktop app. When this was decided the
repository was private, and installs and updates had to work without access to it. Serving binaries through the
GitHub Releases API would need a runtime `GH_TOKEN` on every machine (or making
the repo public). The project already has a public Cloudflare R2 bucket
`maru-releases` at `https://releases.maru.chaeyn.com`.

Targets that must update: macOS arm64 (zip required for Squirrel.Mac; since
issue #1188 `install.sh` also installs from that zip; the DMG is a manual download
and no feed names it) and
Linux x64 AppImage. The updater needs `latest-mac.yml` /
`latest-linux.yml` and blockmaps next to those binaries.

People testing main day to day also need builds sooner than a full release.
That must stay opt-in so Stable installs never receive unfinished work. Open
source practice (Electron) uses Stable / Beta / Nightly with channel-specific
prerelease tags.

## Options

| Option | License | Fit | Cost |
| --- | --- | --- | --- |
| **electron-updater + generic provider on R2** | MIT | Maintained with electron-builder; AppImage + mac zip; no GitHub auth | One production dependency; CI must sync artifacts to R2 |
| electron-updater + GitHub provider | MIT | Same updater | Needs `GH_TOKEN` on each install while the repo is private, or a public repo |
| Electron `autoUpdater` only | — | Built-in | No Linux AppImage |
| Keep `install.sh` only | — | Already shipped | Owner stays on an old build until they re-run the installer |

## Decision

1. **Depend on `electron-updater` with the generic provider.** Default feed URL:
   `https://releases.maru.chaeyn.com/desktop/0/latest`. No GitHub provider and no
   `GH_TOKEN` / `GITHUB_TOKEN` in the app, `app-update.yml`, or the repository.
2. **Publish config in `electron-builder.yml`:** `provider: generic` with that
   URL. Packaging writes `app-update.yml` and emits `latest-*.yml` + `.blockmap`
   under `apps/desktop/release/`. Dist scripts keep `--publish never`.
3. **Release CI uploads to R2 and still attaches GitHub Release assets.** On a
   release tag, `desktop-build` uploads the mac zip, its blockmap, and
   `latest-*.yml` once, to `s3://maru-releases/desktop/<tag>/`, and overwrites
   `desktop/0/latest/` with only the small files: the ymls, whose `url` and `path`
   point at `../../<tag>/`, `support.json`, and the server source archive. This
   stores each binary once (issue #1188; layout in spec
   [0014](../specs/0014-desktop-auto-update.md)). The upload uses the
   S3 API (`https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`). Credentials are
   GitHub Actions secrets `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
   `R2_SECRET_ACCESS_KEY` only (env, never committed). GitHub Release upload
   remains for humans browsing the private repo.
4. **Opt-in Beta channel (issues #169, #247).** The Nightly channel that
   shipped next to it was removed on 2026-11-30.
   - Beta: workflow `desktop-beta-build` (manual dispatch on main or a release
     branch), versions `<base>-beta.<n>`, publishes only under
     `desktop/0/beta/`.
   - `<base>` is the next minor of the package, raised to the next patch of
     any base already on the Stable feed.
   - Settings → Updates offers Stable / Beta. `allowDowngrade` stays false so
     Beta → Stable waits for the next tagged release; Beta sets
     `allowPrerelease`. SemVer at the same base: `X.Y.Z-beta.N` < `X.Y.Z`.
   - release-please continues to produce only Stable `X.Y.Z`.
5. **`install.sh` reads the same public host.** Default channel
   `desktop/0/latest/`; `MARU_CHANNEL=beta` selects `desktop/0/beta/`;
   `MARU_VERSION` selects `desktop/<tag>/`.
   No GitHub API calls, so a private repo does not block installs. It installs
   the zip that `latest-mac.yml` names and checks it against that yml's
   `sha512`.
6. **Skip updates in unpackaged and unsigned builds.** Packaged + mac
   code-signed, or Linux AppImage (`APPIMAGE`). Quiet "Restart to update" UX
   and Settings controls unchanged in shape from the first revision of this ADR.
7. **One version for desktop and server, restarted at 0.1.0 (#842).** Both
   packages report that version. Each publish writes `support.json` beside
   `latest-mac.yml` (`latest`, `minSupported`, `notes`). A build below
   `minSupported` blocks until it updates. A build between the floor and
   `latest` offers an optional update. A failed read of that file does not
   block. `appId` and `productName` stay `com.chaeyn.maru` and `Maru`. Old feed
   prefixes are no longer written. Deleting old tags and resetting the
   changelog stay with #844.

## Consequences

- `@chaeyn/classify-desktop` depends on `electron-updater`; notices stay regenerated
  in the same PR.
- Public downloads and in-app updates no longer need a GitHub token.
- First public install/update after a tag needs the R2 publish step to succeed;
  missing R2 secrets fail that step closed.
- GitHub Release assets remain available inside the private repo but are not the
  installer or updater feed.
- Beta builds consume macOS runner minutes; concurrency groups and
  manual dispatch keep that bounded. They run on GitHub-hosted `macos-26`.
- Users on Stable never see `desktop/0/beta` objects; switching back from Beta
  does not force a downgrade.
