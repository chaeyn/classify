# 0007. One-line installer

- Status: accepted (public R2 download)
- Milestone: P (public alpha) / infra
- Issue: #47, #104, #126
- Related: PRODUCT.md §12-8, §14; ADR 0003 (desktop packaging); ADR [0011](../adr/0011-desktop-auto-update.md); spec [0027](0027-classify-server.md) §2.1 and plan rows 4.10s, 1.17s (Maru Server)

## Goal

Let a user install the Maru desktop app with one command. The public entry
point is hosted on the landing page; the script downloads a matching asset from
the public Cloudflare R2 host `https://releases.maru.chaeyn.com`, verifies a
SHA-256 checksum, and installs without sudo unless the user is asked and agrees.

```sh
curl -fsSL https://maru.chaeyn.com/install.sh | sh
```

The same script installs Maru Server (spec [0027](0027-classify-server.md)) when it
is asked to with `--server`. It builds the server from the source a release
publishes on the releases host, puts it in a per-user directory, links one `maru` command, and names
`maru service install` as the next step. It never uses sudo.

```sh
curl -fsSL https://maru.chaeyn.com/install.sh | sh -s -- --server
```

The default stays the desktop app. The one-liner without arguments is already
published and must keep its meaning. The desktop install needs no toolchain,
and the server install needs Node 24, npm, and on Linux a C++ compiler. The
server also belongs on one host, the primary, and not on every machine that
runs the app. Installing both by default would make the simple case fail on
hosts without Node.

## User stories

- I can install on macOS arm64 or Linux x86_64 without reading release notes.
- I can pin a version with `MARU_VERSION`, override the install directory with
  `MARU_INSTALL_DIR`, preview with `--dry-run`, and skip host tool installs with
  `--no-deps` (see [0022](0022-required-tools-setup.md)).
- A corrupted download fails closed when a checksum asset is present.
- Re-running the installer overwrites the previous install safely.
- Unsupported OS/arch fails with a clear message (no invented asset types).
- The desktop install does not depend on GitHub (no GitHub API or token).
- I can install Maru Server with `--server`, preview it with `--dry-run`, and
  run `maru service install` in the same step with `--service`.
- Without Node 24 or newer, or without npm, the server install refuses before
  it downloads or writes anything, and says what is missing.
- Re-running the server install replaces the previous one and leaves exactly
  one `maru` in the bin directory.

## Scope

| In | Out |
|---|---|
| `scripts/install.sh` (POSIX `sh`) | Landing-page hosting of `install.sh` (coordinator) |
| Public R2 objects from `desktop-build` | Windows |
| Required SHA-512 verify of the app zip against the updater yml | `.deb` / `.tar` (not produced today) |
| shellcheck in CI | A prebuilt Maru Server asset (follow-up; no workflow produces one) |
| README Install section + PRODUCT.md notes | In-app auto-update (spec [0014](0014-desktop-auto-update.md), ADR [0011](../adr/0011-desktop-auto-update.md)) |
| `--server`: Maru Server built from the source a release publishes on the releases host | An npm package of Maru Server (spec 0027 plan, decision 10) |
| `scripts/install.test.mjs` (`npm run test:scripts`) | The desktop app installing Maru Server (plan row 4.10d) |
| | Installing Node, npm, or a compiler for the server build |

## Design

### Public entry vs download source

- One-liner URL: `https://maru.chaeyn.com/install.sh` (landing page serves the
  file from this repo’s `scripts/install.sh`).
- Downloads: `https://releases.maru.chaeyn.com/desktop/<path>/`
  (`MARU_RELEASES_BASE` override).
- Version: `MARU_VERSION` (`latest` or a tag such as `v0.2.1` / `0.2.1` →
  `desktop/v0.2.1/`).
- Channel: when `MARU_VERSION=latest`, `MARU_CHANNEL=stable` (default) selects
  `desktop/0/latest/`; `beta` selects `desktop/0/beta/`. Any other channel,
  `nightly` and `dev` included, is refused (spec [0014](0014-desktop-auto-update.md), spec [0045](0045-shared-release.md)).
- No `GH_TOKEN` / GitHub API.

### Assets the release workflow produces

`desktop-build` (on `release: published`) attaches to the GitHub Release and
publishes to R2, in `desktop/<tag>/` only, the app zip `Maru-<ver>-arm64-mac.zip`
with its blockmap, one DMG `Maru-<ver>-arm64.dmg` (no blockmap), `latest-mac.yml`,
and `support.json` (spec [0045](0045-shared-release.md)). The installer uses the
zip; the DMG is for manual downloads. `desktop/0/latest/latest-mac.yml`
names the zip as `../../<tag>/Maru-<ver>-arm64-mac.zip` (spec
[0014](0014-desktop-auto-update.md)).

Not produced (installer must refuse with a clear error): macOS x64, Linux
desktop, `.deb`, `.tar`. Linux installs Maru Server with `--server`; on a Mac the app installs it (spec [0071](0071-one-mac-install.md)).

The installer reads `latest-mac.yml` in the selected folder. Its `path` names the
zip, either a plain file name in that folder (a version folder, or a feed written
before issue #1188) or `../../<tag>/<name>`, which it resolves to
`desktop/<tag>/<name>`. Any other form is refused. The top-level `sha512` of that
yml is the checksum.

### Install targets

- macOS: download the zip, check its SHA-512 against the yml (`openssl`),
  extract it with `ditto -x -k` into the temp folder, copy `Maru.app` to
  `/Applications` (or `MARU_INSTALL_DIR`, else `~/Applications` if
  `/Applications` is not writable), print open hint. `curl` and `ditto` set no
  quarantine attribute.
- Linux: refuse the desktop install and tell the user to run
  `sh install.sh --server`. The desktop app is macOS arm64 only.

No silent sudo. If the destination is not writable and stdin is a TTY, ask
before using `sudo`; otherwise fail and suggest `MARU_INSTALL_DIR`.
Temp files via `mktemp` + `trap` cleanup. `set -eu`. `--dry-run` prints the
plan (and reads the feed to name the zip URL) and exits before download. After a successful
install (and in dry-run as a plan), the script installs missing required host
tools such as `tmux` unless `--no-deps` is set ([0022](0022-required-tools-setup.md)).

### Maru Server (`--server`)

No release workflow produces a built server asset. Maru Server is not an npm
package (spec 0027 plan, decision 10). So the installer builds the server from
source: the source of the newest stable release or the newest Beta app, which
`desktop-build` and `desktop-beta-build` publish to the releases host next to the
app. The install needs no access to the repository.

| Input | Meaning |
|---|---|
| `--server` | Install Maru Server instead of the desktop app. On macOS it prints "On a Mac, Maru Server comes with the Maru app. Install it with: sh install.sh" and exits 0, with or without `--service`, unless `MARU_SERVER_KEEP_PREVIOUS=1` (a self-update) or `MARU_SERVER_SOURCE` is set (spec [0071](0071-one-mac-install.md)) |
| `--service` | After the install, run `maru service install`. Refused without `--server` |
| `MARU_VERSION` | `latest` (default), or the newest version of the line, with or without `v`. Any other version is refused |
| `MARU_CHANNEL` | `stable` (default) builds the source archive named by `<MARU_RELEASES_BASE>/0/latest/support.json`. `beta` builds the one named by `<MARU_RELEASES_BASE>/0/beta/support.json` |
| `MARU_SERVER_DIR` | Install directory. Default `${XDG_DATA_HOME:-~/.local/share}/maru-server` |
| `MARU_BIN_DIR` | Directory that gets `maru`. Default `~/.local/bin` |
| `MARU_RELEASES_BASE` | The releases root that holds the feeds and the server source. Same default as the desktop install |
| `MARU_SERVER_SOURCE` | A local source directory to build instead of a release. For development, or for a version that is no longer the newest |
| `MARU_SERVER_SHA256` | Expected SHA-256 of the source archive. Optional |

`MARU_INSTALL_DIR` belongs to the desktop install. With `--server`, the
installer reads `latest`, `commit`, `serverArchive` and `serverSha256` from the
`support.json` of the line (`0/latest` for stable, `0/beta` for Beta) and
downloads `<MARU_RELEASES_BASE>/<line>/<serverArchive>`. It checks that the
stable feed names a version without a prerelease part and the Beta feed a Beta
or stable version, that the archive is named `maru-server-<latest>.tar.gz`,
that its SHA-256 equals `serverSha256`, and that its top folder is
`maru-<latest>-<commit>`. A feed without `serverArchive` (a build made before
the source was published) stops the install and says to wait for the next
build. Only the newest version of a line can be installed, because the feed
names one archive; a pinned older `MARU_VERSION` stops with a message that
names the newest one. A stable release is also copied into a Beta feed that
is behind it (spec 0045), so the Beta line accepts a stable version.
Any other channel is refused.

Both builds pack the source with `scripts/pack-server-source.sh`: `git
archive` of the built commit, so only committed files go in, never an untracked
or git-ignored file such as `.env`. The script also refuses a commit that tracks
a file that looks like a secret (`.env` other than `.env.example`, `*.pem`,
`*.key`, `*.p12`, `*.pfx`, ssh private keys). `scripts/publish-desktop-r2.sh`
uploads the archive to `desktop/v<version>/` and the feed folder before the
`support.json` that names it.

Every archive install writes the version it installed (`latest` from the feed) to `apps/server/release-version`. Maru Server reports that
stamp. A tree without the stamp (a checkout, or `MARU_SERVER_SOURCE`) reports
its `package.json` version as `X.Y.Z-beta.0`, below every Beta build of that
line, so it never looks newer than the app it pairs with.

Steps, in order. Steps 1 to 5 write nothing.

1. **Platform.** macOS and Linux, any architecture Node 24 runs on. The
   desktop platform list does not apply.
2. **Source.** The archive on the releases host described above. When the
   feed cannot be read, the installer stops and names the feed URL.
3. **Node and npm.** `node` must be on `PATH` and report major version 24 or
   newer, and `npm` must be on `PATH`. Otherwise the installer refuses with the
   version it found. It does not install Node.
4. **Build tools.** `node-pty` has no Linux prebuild, so on Linux `make`,
   `python3` and a C++ compiler (`$CXX`, `c++` or `g++`) must exist. The
   compiler must accept C++20.
5. **The `maru` name.** If `<MARU_BIN_DIR>/maru` exists and is not the
   server command, the installer refuses. See "One `maru`" below.
6. **Verify.** See Security.
7. **Build.** In a temporary directory inside `MARU_SERVER_DIR`:
   `npm ci --workspace @chaeyn/classify-server`, `npm run build` for that
   workspace, then `npm ci --omit=dev` for it to drop the build-only packages.
   The desktop workspace is never installed. The built `maru --help` must run.
8. **Place.** The built tree becomes `<MARU_SERVER_DIR>/app`, replacing the
   previous one. The whole source tree is kept, because the server finds
   `catalog/` and `skills/` by walking up from its own files.
   `<MARU_SERVER_DIR>/version` names what was installed.
   `<MARU_SERVER_DIR>/bin/maru` is a small `sh` launcher: it runs
   `app/apps/server/dist/cli/bin.js` with the Node found in step 3, or with
   `node` from `PATH` when that binary is gone. `<MARU_BIN_DIR>/maru` is a
   symbolic link to the launcher.
9. **Service.** The installer prints `maru service install` as the next step,
   or runs it with `--service`. The service file then names
   `app/apps/server/dist/cli/bin.js`, a path that stays the same across
   reinstalls, and sets `PATH` to the user's login-shell `PATH`, so the
   daemon finds agent CLIs in `~/.local/bin` and similar directories. After a reinstall the installer prints the restart command
   (`systemctl --user restart maru.service` or `launchctl kickstart -k`),
   because a running daemon keeps the old code.

A failed or interrupted run removes its temporary directory and leaves the
previous install and the previous `maru` in place. `--dry-run` runs steps 1 to
5, probes the archive URL, prints the plan, and writes nothing.

#### One `maru`

The desktop app is not installed on Linux. `install.sh` without `--server`
refuses and tells the user to pass `--server`, so it does not write
`~/.local/bin/maru`.

- The server launcher carries the line `# maru-server-launcher`. A `maru`
  that is a symbolic link to a file with that line is the server command.
- `--server` replaces only the server command. Any other `maru` in
  `MARU_BIN_DIR` makes it refuse and name `MARU_BIN_DIR`.
- After the install, when another `maru` comes first on `PATH`, the installer
  says which one. It does not remove files it did not write.

So a reinstall leaves one `maru` in the bin directory, and it is the same
link to the same launcher.

#### Open after this change

- **Prebuilt server asset (follow-up).** A release workflow should publish a
  built Maru Server archive and its `.sha256` to the releases host, per
  platform because of `node-pty`. The installer then downloads and verifies it
  the way the desktop install does, and needs no compiler.
- **What plan row 1.17s still decides.** How `maru` reaches `PATH` on a client
  host that only has the desktop app. Whether the CLI bundled in the desktop
  app, a Homebrew formula, or this installer owns the command when more than
  one is present. The desktop app no longer ships a Linux launcher named
  `maru`. Whether `~/.local/bin` is put on `PATH` for the user.
  This installer's answer for the server host is the link in `MARU_BIN_DIR`;
  1.17s may replace it.

### CI

After desktop packaging, check that there is exactly one zip, exactly one DMG, and
no DMG blockmap, attach the zip, its blockmap, the DMG, and `latest-mac.yml` to the
GitHub Release, and sync them to R2 with
`scripts/publish-desktop-r2.sh` (S3 API + R2 secrets). The sync uploads every
file named by the updater yml (`url` and `path`) and fails if one of those
files was not built. `desktop-build` signs and notarizes, and fails if the
Apple secrets are missing.

## Security

- Fail closed on checksum mismatch.
- Do not execute downloaded content before checksum verification (the zip is
  only extracted after verify).
- Script contains no secrets; landing page and R2 are HTTPS.

Maru Server (`--server`):

- No sudo, and nothing is written outside `MARU_SERVER_DIR` and the one link
  in `MARU_BIN_DIR`. `maru service install` itself refuses to run as root.
- The source archive is checked against the SHA-256 in the `support.json`
  of its line and refused on a mismatch. The installer also checks that every
  entry in the archive is under one top directory named for the version and
  commit and none has a `..` part, before extraction; and
  `MARU_SERVER_SHA256`, when set, must equal the archive's SHA-256. The installer always prints that SHA-256.
- Dependencies come from the npm registry through `npm ci`, which installs
  exactly the lockfile and checks each package against the lockfile's
  integrity hash.
- The build runs code from the source tree and the install script of
  `node-pty`, as the installing user. This is more trust than the desktop
  install asks for. The prebuilt asset with a checksum is the fix.
- `MARU_SERVER_SOURCE` is not verified at all; the installer says so when it
  is used.
- The version from the feed is used in a URL and must match `[0-9a-z.-]`.

## Test plan

- `sh -n scripts/install.sh`
- `shellcheck scripts/*.sh` (CI and local when available)
- `sh scripts/install.sh --dry-run` on a supported host
- Unsupported OS/arch prints a clear error
- `sh scripts/install.sh --server --dry-run`
- `npm run test:scripts` runs `scripts/install.test.mjs`. It runs the
  installer in a temporary `HOME` with a stub `npm`, against a local source
  directory and a `file://` releases base laid out by the real
  `pack-server-source.sh` and manifest writer, and uses no public network. It
  covers: the dry-run writes nothing; two installs leave one `maru`, a link to
  the launcher, and the launcher runs the built CLI; stable and Beta installs
  from the feed with the joint-update env, an older pinned version, a
  prerelease in the stable feed, a feed with no source, a tampered archive,
  and the checksum pin; refusing
  Node older than 24; refusing to replace a `maru` it did not write; a Linux
  desktop install refusing and leaving the server `maru` link in place;
  desktop `0.1.0`, `v0.1.0`, and `latest` on `desktop/0/latest`.
- By hand before a release: a real `--server` install into a temporary `HOME`
  from a checkout (`MARU_SERVER_SOURCE`), then `maru serve`, `maru status` and
  `maru doctor` against a temporary `MARU_HOME`.
