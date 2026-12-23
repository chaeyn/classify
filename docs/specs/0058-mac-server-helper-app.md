# 0058. Maru Server runs as a helper app on macOS

- Status: accepted (with the implementation PRs)
- Date: 2026-12-04
- Issue: #1385, #1406, #1421
- Related: spec [0027](0027-classify-server.md) (the daemon and `maru service install`), spec [0057](0057-mac-computer-use-connector.md).

## Goal

On a Mac, every macOS permission prompt from the daemon names Maru and shows the Maru icon, System Settings lists Maru under the grant, and upgrading Homebrew node leaves the grant alone.

The ad hoc build below does not meet the last part: macOS ties an ad hoc grant to the code hash, and the helper's executable is a copy of node. #1406 ships a Developer ID helper with the desktop app so the grant follows the signing identity instead.

## Problem

The LaunchAgent ran `<node> cli.js serve`. macOS attributes a permission request to the executable, here a bare node with no bundle id, name, or icon. A grant then covers every script run by that node, and a new Homebrew node is a new binary that macOS asks about again.

## Design

`maru service install` on macOS builds `~/Library/Application Support/Maru/Maru Server.app`:

| Part                              | Content                                                                                                                                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Contents/MacOS/Maru Server`      | A copy of the node that `maru` runs on, so a later Homebrew upgrade does not change it                                                                                                  |
| `Contents/Info.plist`             | `CFBundleIdentifier` `com.chaeyn.maru.server`, name `Maru Server`, `LSUIElement`, and usage strings for local network, Apple events, Desktop, Documents, Downloads, and external drives |
| `Contents/Resources/AppIcon.icns` | The Maru icon, made with `sips` (best effort; the app still works without it)                                                                                                           |
| Signature                         | `codesign --force --sign - --identifier com.chaeyn.maru.server` (ad hoc). A failed `codesign` stops the install before the service changes                                              |

The LaunchAgent runs that executable with `cli.js serve`, and adds `AssociatedBundleIdentifiers` = `com.chaeyn.maru` so Login Items shows Maru.

The app is rebuilt only when the source node changes (path, size, mtime, kept in `Contents/Resources/node.stamp`). A rebuild changes the code hash, so macOS asks again. Re-running `maru service install` with the same node does not.

### Shipped helper (Developer ID)

The desktop bundle carries `Maru.app/Contents/Resources/Maru Server.app`:

| Part               | Content                                                                                                                                                                                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Executable         | The node pinned in `apps/desktop/build/server-helper-node.json` (version and SHA-256 per arch), downloaded from nodejs.org in `afterPack` and checked before use. It does not depend on the person's node or Homebrew                                                                                                                   |
| `Info.plist`, icon | The same `apps/server/assets/classify-server-Info.plist` and icon as the ad hoc build                                                                                                                                                                                                                                                       |
| Signature          | Developer ID, hardened runtime, signed in the `dist:mac` flow (`sign-mac-with-hash.cjs`) and notarized with the app. Files inside the helper get `build/entitlements.server-helper.plist` (node's stock set plus `disable-library-validation`, because the server loads `node-pty` and other addons that are not signed with this team) |

The designated requirement is the Developer ID default for identifier `com.chaeyn.maru.server`. It names the team, not the code hash, so macOS keeps the grant across node bumps and app updates. CI runs `scripts/ci-mac-verify-helper.sh` after `dist:mac`: strict verify, the requirement, the same team as the app, the entitlement, and that the helper's node is the pinned version.

`maru service install` looks for the shipped helper in `/Applications/Maru.app` and `~/Applications/Maru.app`. It uses one only if `codesign --verify --strict --deep --test-requirement=...` accepts it (identifier, Apple anchor, Developer ID certificate), so an unsigned or ad hoc local build is skipped. It copies the helper to the same `~/Library/Application Support/Maru/Maru Server.app` path, so the LaunchAgent does not change and a later move or update of `Maru.app` does not pull the running binary away. The copy is repeated only when the shipped executable's SHA-256 differs from the one stored in `Maru Server.shipped` beside it. With no valid shipped helper (a server-only install), the ad hoc build above is the fallback.

Switching from an ad hoc helper to the shipped one is a new identity, so the summary says macOS may ask once more. After that, node upgrades and Maru updates keep the grants.

### Bundled cua-driver

Issue #1421, ADR [0029](../adr/0029-bundle-cua-driver.md). The desktop bundle also carries `Maru.app/Contents/Resources/cua-driver/`:

| Part                                | Content                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cua-driver`                        | The upstream release binary from `cua-driver-rs-<version>-darwin-arm64.tar.gz` (tag `cua-driver-rs-v<version>` of `trycua/cua`), pinned with its SHA-256 in `apps/desktop/build/cua-driver.json` and checked in `afterPack` before use. Only arm64 is pinned, like the build |
| `LICENSE`, `THIRD_PARTY_NOTICES.md` | Upstream's MIT license and notices from the same archive                                                                                                                                                                                                                     |
| Signature                           | Developer ID, hardened runtime, identifier `com.chaeyn.maru.cua-driver`, `build/entitlements.cua-driver.plist` (Apple events). Signed in the `dist:mac` flow and notarized with the app                                                                                      |

`scripts/ci-mac-verify-helper.sh` also checks it: strict verify, the Developer ID requirement for that identifier, the same team as the app, the hardened runtime and entitlement, the license file, and that `cua-driver --version` names the pinned release.

The server looks for the bundled copy in `/Applications/Maru.app` and `~/Applications/Maru.app` and uses one only when `codesign --verify --strict --test-requirement==<requirement>` accepts it. It checks once per server process. Then every `cua-driver` command the server runs (`apps/server/src/desktop/cua-bundled.ts`):

| Command             | Runs as                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--version`         | The bundled executable with `CUA_DRIVER_EMBEDDED=1` and `CUA_DRIVER_HOST_BUNDLE_ID=com.chaeyn.maru.server`                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `permissions status`| `call --socket <data dir>/cua-driver.sock check_permissions` with stdin `{"prompt":false}` against the embedded daemon (not `cua-driver permissions status --json`, which in 0.62.1 ignores `CUA_DRIVER_EMBEDDED=1` and `--socket` and falls back to `/Applications/CuaDriver.app`). If a reused daemon reports either permission not granted, the server automatically restarts it and checks once more so a grant flipped in System Settings is picked up; if a permission is still missing, the daemon stops so no negative TCC cache stays |
| `call <tool>`       | The same, with `--socket <data dir>/cua-driver.sock`. The server spawns `cua-driver serve --embedded --parent-liveness-stdio --no-permissions-gate --socket <that path>` itself (never through `open`) with a liveness stdin pipe and waits until the socket accepts a connection. Any orphaned listener from an earlier server run is shut down instead of reused; a running daemon owned by this server is reused until the bundled file changes or a permission restart stops it                                                                 |
| `permissions grant` | No cua-driver call: in embedded mode cua-driver never prompts. Maru Server asks macOS itself, with `AXIsProcessTrustedWithOptions` (prompt) through `osascript -l JavaScript` and one `screencapture -x` into a temp folder for Screen Recording, then stops any running embedded daemon so the next check starts fresh                                                                                                                                                                                                                    |

Because the server spawns every one of these, macOS charges Accessibility and Screen Recording to Maru Server, and the prompts and System Settings name it. The background install sees the bundled copy, records `present` with `bundled: true` in `deps/status.json`, and runs no installer. Device detection reads the bundled copy's version, so the Mac connection is seeded as before. Without a valid bundled copy (a server-only Mac, or an unsigned local build) the server runs `cua-driver` from the path and the hash-checked install of spec [0022](0022-required-tools-setup.md) stays the fallback.

On a Mac that had `CuaDriver.app`, the first use of the bundled copy asks once more, under Maru Server. Maru leaves `CuaDriver.app` in place; the person can remove it.

### Upgrade

An existing LaunchAgent that runs a bare node is replaced by the helper one. The install summary then says macOS may ask for each permission once more, under the Maru name.

## Scope

| In                                                                                  | Out                                                                                         |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| The helper app, plist keys, and upgrade notice                                      | Linux (unchanged)                                                                           |
| The shipped, pinned, Developer ID helper and its choice over the ad hoc build       | An Intel (x64) desktop build: the pin exists, but `dist:mac` builds arm64 only              |
| The bundled, pinned, Developer ID cua-driver run in embedded mode under Maru Server | Child tools that ask on their own (iph) keep their own identity                             |
|                                                                                     | Settings text that says "bundled with Maru" (the server records `bundled: true`; follow-up) |

## Test plan

Unit tests in `apps/server/src/desktop/cua-bundled.test.ts` cover the bundled lookup (missing, failed and passing verification), the embedded commands, the host-side Grant, and the daemon (one start, reuse, restart after an app update, a daemon that never listens). `deps/background.test.ts` covers the bundled copy over the installer and the fallback, `desktop/mac-detect.test.ts` the detection, `desktop/mac-pin.test.ts` that the desktop pin names the same release with one hash, and `apps/desktop/src/main/cua-driver.test.ts` the pin, the checksum refusal, the layout, and the signing options. Unit tests in `apps/server/src/service/install.test.ts` cover the bundle contents, the plist, the call order, the upgrade notice, the no-rebuild path, a failed `codesign`, and the choice of the shipped helper over the ad hoc build (valid, missing, failed verification, ad hoc to shipped, changed shipped executable). `apps/desktop/src/main/server-helper.test.ts` covers the pin, the checksum refusal, the bundle layout, and the per-file entitlements. A real Mac is needed to check the prompts themselves:

1. On a Mac with Homebrew node, run `maru service install`, then trigger a Local Network, Documents, and Automation prompt from a bot. Each names Maru with the Maru icon.
2. System Settings → Privacy & Security lists Maru Server, not node.
3. `brew upgrade node`, restart the service. The grants hold and no prompt appears.
4. Login Items & Extensions shows Maru for the background item.
5. On a Mac with the notarized desktop app installed: `maru service install` reports `Developer ID, from Maru.app`. Grant Local Network and Documents once, `brew upgrade node`, update Maru, restart the service. No new prompt.
6. `codesign -dr - "/Applications/Maru.app/Contents/Resources/Maru Server.app"` shows `identifier "com.chaeyn.maru.server" and anchor apple generic ... certificate leaf[subject.OU] = <team>`.
7. A bot that runs a PTY terminal still works under the helper (`node-pty` loads under the hardened runtime).
8. On a Mac with the notarized app and no `CuaDriver.app` grant: press Grant for this Mac. The Accessibility and Screen Recording prompts name Maru Server. Allow both, then a bot computes 17×23 in Calculator by element token and reads 391.
9. `codesign -dvv "/Applications/Maru.app/Contents/Resources/cua-driver/cua-driver"` shows identifier `com.chaeyn.maru.cua-driver`, Maru's team, and `flags=0x10000(runtime)`. `ls -l ~/.maru/cua-driver.sock` shows the socket while a bot uses computer use, and `deps/status.json` has `"bundled":true` with no installer run.
10. On a Mac without the app (server only), the background install still installs the pinned cua-driver from the hash-checked installer files.
