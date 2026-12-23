# 0035. The Mac app ships and runs Maru Server

- Status: accepted
- Date: 2026-12-07
- Issue: #1582
- Related: spec [0071](../specs/0071-one-mac-install.md), spec [0058](../specs/0058-mac-server-helper-app.md), spec [0059](../specs/0059-one-row-per-machine.md), spec [0048](../specs/0048-joint-update.md), spec [0038](../specs/0038-main-device.md), [ADR 0013](0013-replace-openclaw-with-classify-server.md)

## Context

On a Mac, Maru is two installs today. `Maru.app` is the desktop app. Maru Server is a second install, from `install.sh --server` or the Get started card "This computer", which downloads the source archive and builds it with the person's Node and npm. When another computer is the main device, the Mac's server joins it and Settings lists the app and the server as two devices.

The owner decided on 2026-12-07 that almost nobody runs the Mac app without a server on the same Mac. The default must be one install.

`Maru.app` already carries `Maru Server.app` (a signed helper with a pinned node, spec 0058), `install.sh`, and cua-driver. It does not carry the server code.

Three ways to get the server code onto the Mac were considered.

| Option | First launch needs | Update | Verdict |
| --- | --- | --- | --- |
| The app runs its bundled `install.sh --server --service` | Node 24+, npm, network, a compiler for node-pty | `server.update` builds from source, as today | A Mac without Node fails on first launch. Not one install |
| The app carries the built server and copies it out | Nothing beyond the app | The app update carries the next server; the app copies it out on the next launch | Chosen |
| The LaunchAgent runs the server straight from inside `Maru.app` | Nothing | Same as above | Moving, renaming, or updating `Maru.app` pulls the running code away, and the server's update rollback (spec 0048) has nothing to put back |

## Decision

1. **`Maru.app` carries a built Maru Server** in `Contents/Resources/server/`, with the same `app/` tree that `install.sh --server` makes, built for the helper's pinned node, signed and notarized with the app.
2. **The app installs it.** On first launch, and on every launch after an update, the app copies the bundled server into the install directory of spec 0027 (`MARU_SERVER_DIR`), writes the `maru` launcher with the helper's node, and runs `maru service install`, which already prefers the shipped helper. The code that runs never lives inside `Maru.app`.
3. **The app owns the update of its Mac's server.** A server copied by the app has an `installed-by` file that says `app`. `server.update` and `device.update` refuse it with a reason that names the app, and the desktop update skips the server step for its own Mac. The app update brings the next server, and the next launch swaps it in with the same keep-previous and rollback rules as `server.update`.
4. **This Mac is one machine.** The app and the server report the same machine id (spec 0059), and every device list and picker in the app reads `machine.list`.
5. **An off switch stays.** Settings → Devices keeps "Run Maru Server on this Mac". It is on by default. Turning it off stops the service and keeps its files and data.
6. **`install.sh --server` on a Mac points to the app.** It prints where to get `Maru.app` and exits 0. A self-update of an existing server (`MARU_SERVER_KEEP_PREVIOUS=1`) and a source build (`MARU_SERVER_SOURCE`) still install, so older Mac servers keep updating until the app adopts them. Linux is unchanged.

Bundle ids and names stay as they are (`com.chaeyn.maru`, `com.chaeyn.maru.server`, `Maru Server`). The Haru rename (#1562) changes them later.

## Consequences

- A new Mac needs no Node, npm, Homebrew, or compiler to run Maru. The app grows by the server build and its production dependencies.
- The `dist:mac` build compiles and packs the server, so a server that does not build fails the desktop release, not a person's first launch.
- On a Mac, the server and the app are always the same release once the app has started after an update. A Mac server that the app adopted can no longer update itself while the app is closed for days. It runs the old release until the app starts.
- A Mac reached over ssh from another computer's Get started gets the app, not `install.sh`. The ssh card says so for a macOS host.
- Joined Macs still answer `device.update`, with a refusal the primary reports as a failed row. The app on that Mac updates it.
- The rollback of a failed swap needs the previous `app/` tree on disk, so the install directory holds two server builds for the length of one check.
