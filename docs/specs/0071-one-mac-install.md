# 0071. One Mac install is the app and the server

- Status: accepted (with the implementation PR)
- Date: 2026-12-07
- Issue: #1582
- Decision: [ADR 0035](../adr/0035-mac-app-ships-classify-server.md)
- Related: spec [0027](0027-classify-server.md) (install directory, `maru service install`, joined devices), spec [0038](0038-main-device.md) (Get started, the main device), spec [0048](0048-joint-update.md) (joint update), spec [0058](0058-mac-server-helper-app.md) (the helper app), spec [0059](0059-one-row-per-machine.md) (`machine.list`), spec [0007](0007-one-line-installer.md) (`install.sh`)

## Goal

On macOS, installing `Maru.app` installs and runs Maru Server on that Mac. The person sees one Maru on the Mac, with one row in every list, one update button, and a working `maru` command. No Node, npm, or Homebrew is needed.

## User stories

- I download Maru on a new Mac and open it. Get started shows "Setting up Maru on this Mac" with three short steps, then my first bot. I never open a terminal.
- My main device is a home server. I open the app on my Mac and pick it in Get started. The Mac's server joins it, and Settings → Devices shows my Mac once.
- I had the app paired to my home server and a Mac server from `install.sh --server`. After the update, the app takes over the Mac server, keeps its pairing, and the update button updates both.
- I type `maru status` in Terminal and it works.
- I do not want a server on this Mac. I turn off "Run Maru Server on this Mac" in Settings → Devices, and the service stops.

## Scope

| In | Out |
| --- | --- |
| The built server inside `Maru.app` and its copy on first launch and after each update | Linux and Windows (unchanged: `install.sh --server`) |
| The choice between main device and joined device, from the app's pairing | Moving the main device (spec 0038 is unchanged) |
| Adopting every existing Mac install shape | Bundle id and name changes (#1562) |
| The `maru` command link and its check | An Intel build (the desktop is arm64 only) |
| The off switch in Settings → Devices | Running two servers on one Mac |
| One row per Mac in every device list and picker | |
| `install.sh --server` on macOS pointing to the app | |

## Design

### The bundled server

`Maru.app/Contents/Resources/server/` holds:

| Path | Content |
| --- | --- |
| `app/` | The same tree `install.sh --server` places in `<dir>/app`: the repository files Maru Server needs, `apps/server/dist`, the built workspace packages, and production `node_modules`, with node-pty's darwin-arm64 prebuild |
| `version` | One line, the same text `install.sh` writes: `release v<version>` for a release, `beta <version> (commit <sha>)` for a Beta build |

`dist:mac` builds it in `afterPack` from the checkout that builds the app, so the server and the app are one commit. Every native file in it is signed with the app's Developer ID and the helper's entitlements and notarized with the app. `scripts/ci-mac-verify-helper.sh` also checks that `server/app/apps/server/dist/cli/bin.js --help` starts under the bundled helper's node and that the version matches the app's.

### The install directory

The app installs into the directory of spec 0027, `MARU_SERVER_DIR` or `~/.local/share/maru-server`, with the layout `install.sh` uses:

| Path | Written by the app |
| --- | --- |
| `app/` | A copy of the bundled `app/` |
| `version` | The bundled `version` |
| `installed-by` | `app`. Its absence means `install.sh` |
| `bin/maru` | The launcher. Its `NODE` is the installed helper, `~/Library/Application Support/Maru/Maru Server.app/Contents/MacOS/Maru Server` |
| `app.previous/` | The replaced tree, only while a swap is checked |

There is no `install.sh` beside `app/` in an app install. The data directory (`~/.maru`) is untouched by every step here.

### What the app does on launch

A packaged app on macOS runs one plan at start and when the person turns the switch on. The plan is a pure function of facts, so every shape is one table row and one test.

**Facts.** The switch (on by default). The bundled version `B`. The installed version `V`, its `installed-by`, and whether the LaunchAgent is loaded. The app's pairing: none, this Mac (a loopback reach), or another computer. Whether `join.json` names a primary, read from its `reach`, or from `primary` when it has none (`ssh:<host>:<port>` or a URL, as `maru join` writes it). Whether `device.key` holds the key that `join.json` names.

**Install step.**

| Installed | Plan |
| --- | --- |
| Nothing | **Copy** `B`, then **Start** |
| By the app, `V` = `B` | **Start** only when the LaunchAgent is missing |
| By the app, `V` < `B` | **Swap** to `B` |
| By `install.sh`, `V` ≤ `B` | **Swap** to `B`, write `installed-by`, then **Start** (adopt) |
| Either, `V` > `B` (a Beta server under a stable app) | Leave it. Status says the server is newer than this app |
| `V` unreadable | Treated as older than `B` |

- **Copy** stages `app.next/` with `ditto`, runs `bin.js --help` with the helper's node, renames it to `app/`, writes `version`, `installed-by`, and the launcher.
- **Start** runs `maru service install` with the bundled helper's node. It already copies the shipped helper to `~/Library/Application Support/Maru` and writes the LaunchAgent (spec 0058).
- **Swap** stages and checks `app.next/` as Copy does, moves `app/` to `app.previous/` and `app.next/` to `app/`, rewrites `version`, `installed-by`, and the launcher, then restarts the LaunchAgent (`launchctl kickstart -k gui/<uid>/com.maru.server`) and waits up to 90 seconds for `GET /healthz` to report `B`. On success it deletes `app.previous/`. Otherwise it puts `app.previous/` back, restarts again, and the status is failed with the reason. This is the rollback of `server.update` (spec 0048), run by the app.
- A swap waits while Workers run on this Mac. `GET /healthz` gains `workers`: on a joined device the count `device.update` refuses on, on a main device the Workers placed on it that are running, waiting, or blocked. The app checks again every 5 minutes and on the next launch. The status says how many Workers it waits for.
- Every step is safe to repeat. A crash between steps leaves `app.next/` or `app.previous/`, which the next plan removes or puts back before it starts.

**Role step.** After the install step, with the server running:

| App pairing | `join.json` | Role |
| --- | --- | --- |
| None | None | **Main.** The app asks the local server for a pairing code (`maru device pair`) and pairs at the loopback address, as the "This computer" card does today |
| This Mac | — | **Main.** Nothing to do |
| Another computer | Names that primary | **Joined.** Nothing to do |
| Another computer | None, or another primary | **Join** |
| None | Names a primary | **Joined.** Get started still asks where Maru lives |
| Any | `device.key` does not match | **Mismatch.** No install step and no role step run. Status `mismatch` |

**Join.** The app asks its primary for a joined code with `device.add { kind: "joined", name }`, where `name` is this Mac's computer name. It stops the LaunchAgent, runs `maru join <reach> --code <code>` with the installed launcher, then installs and starts the service again. The reach is the app's own reach: an address, or `ssh:<host>:<port>` from the same ssh config. When the desktop has a Cloudflare Access service-token pair, the join child gets `CLASSIFY_CF_ACCESS_CLIENT_ID` and `CLASSIFY_CF_ACCESS_CLIENT_SECRET` in its environment only, and the manager writes `<data dir>/cloudflare-access.json` (0600) before starting the service; without a complete pair all four Access env keys are removed and a stale file is deleted. The manager syncs that file and restarts the LaunchAgent when the pair is set, rotated, or cleared, or the primary reach changes (spec [0123](0123-joined-mac-cloudflare-access.md)).

`maru join` is a new command. It pairs with the primary (`pairWithPrimary`), writes `join.json`, and exits. It refuses a data directory whose primary database holds a conversation, with "This Mac holds conversations. Move the main device in Settings → Devices instead." A primary database with no conversation, as first launch leaves it, is moved aside to `<data dir>/before-join-<timestamp>/`, not deleted, with `secrets.enc` and any earlier `join.json` and `device.key`. It pairs before it moves anything, so a refused code leaves the directory as it was. It refuses while Maru Server runs for the data directory (its socket answers), with "Maru Server is running for this data directory. Stop it before you join again.", because a running joined daemon would write the old `join.json` over the new key. It writes `device.key` and `join.json` to temporary files and renames `join.json` last. A joined daemon never writes `join.json` over a record whose `publicKey` differs from its own. It prints the next step, `maru service install`, which writes the service with `serve --join`.

**Status.** The main process keeps one value and sends it to the renderer:

```ts
type MacServerStep = 'copy' | 'start' | 'swap' | 'connect' | 'join'

type MacServerStatus =
  | { kind: 'unsupported' }
  | { kind: 'off' }
  | { kind: 'working'; step: MacServerStep; version: string }
  | { kind: 'waiting'; version: string; workers: number }
  | { kind: 'ready'; version: string; role: 'main' | 'joined' | 'alone'; newer: boolean }
  | { kind: 'failed'; step: MacServerStep; reason: string }
  | { kind: 'mismatch' }
```

`unsupported` is any platform but macOS, an unpackaged build, or a bundle with no `server/`. `alone` is a running server the app is not paired to and that has not joined. `newer` marks the Beta case above. `failed` keeps the last reason. **Try again** runs the plan again. `mismatch` means `device.key` does not hold the key `join.json` names, so the joined daemon cannot start. **Join again** revokes the row `join.json` names (`device.revoke`), then runs the join above, which moves the old files aside, and runs the plan again. It needs the app connected to its primary.

### Get started

On a Mac where the status is not `unsupported` or `off`, the step "Choose where Maru lives" becomes "Setting up Maru on this Mac", with one row per step (Copy or Swap, Start, Connect) and the reason of a failed one with **Try again**. When the role is main, the step is done, as it is today when the server status is connected.

Below the rows, **Use a main device on another computer** opens the ssh and address cards of spec 0038. After the app pairs there, the role step joins this Mac to it. When the switch is off, the step shows the three cards of spec 0038 as before, and **This computer** turns the switch back on instead of running `install.sh`, which points to the app on macOS.

The ssh card refuses a macOS host with no Maru Server: "`<host>` is a Mac. Install the Maru app there; it runs Maru Server." A macOS host that already runs Maru Server pairs as before.

### The `maru` command

- The app links `~/.local/bin/maru` to `<dir>/bin/maru` after Copy or Swap, as `install.sh` does. It replaces only a missing file or a link to a `maru-server` launcher, and never another file.
- **Check.** The app runs the login shell (`$SHELL -lc 'command -v maru'`) with a 5-second limit. The result is one of:

```ts
type CliLink =
  | { kind: 'linked'; path: string }
  | { kind: 'missing'; path: string }
  | { kind: 'not-on-path'; path: string }
  | { kind: 'shadowed'; path: string; first: string }
  | { kind: 'foreign'; path: string }
```

- Settings → Devices shows the check on this Mac's row. **Link the maru command** appears for `missing`. **Add to PATH** appears for `not-on-path`: it appends one marked line, `export PATH="$HOME/.local/bin:$PATH" # added by Maru`, to `~/.zprofile` (or `~/.bash_profile` for bash), once. `shadowed` names the other `maru`. `foreign` says `~/.local/bin/maru` is another program and that Maru left it.
- A Homebrew-node install keeps working: its launcher is replaced only when the app adopts it, and the new launcher runs the same `bin.js` path.

### The off switch

Settings → Devices → this Mac → **Run Maru Server on this Mac**, on by default, stored in the app's prefs.

- **Off** is refused while the app is paired to this Mac (this Mac is the main device): "This Mac is the main device. Move it to another device first." Otherwise the app calls `machine.daemon.stop` on its primary for this Mac (spec 0059), then `launchctl bootout gui/<uid>/com.maru.server` and removes the LaunchAgent plist. Files and data stay. The plan no longer runs.
- **On** runs the plan, which finds the files and starts the service again.

### Update

- An app install is not updated by `server.update` or `device.update`. Both answer `unavailable` with "Maru Server on this Mac updates with the Maru app." when `installed-by` is `app`.
- The desktop update (spec 0048) skips `server.update` when the paired server is this Mac's app install, and never lists this Mac's own daemon as a joined device to update. It updates the other joined devices, then the app. The next launch swaps in the new server.
- A Mac server installed by `install.sh` still updates with `server.update` until the app adopts it. `install.sh --server` keeps working for that self-update (below).
- A device on another computer is unchanged.

### One row per Mac

Every screen that lists devices or offers one reads `machine.list` (spec 0059): Settings → Devices, Worker placement, the terminal and run device pickers, and the device filter of the runs list. The row's name is the machine's name. The machine of this app (same machine id) is labelled **This Mac**. A picker that starts work on a device passes the machine's `daemon.id`; a machine with no daemon is not offered. Against a server without `machine.list`, a picker falls back to `device.list` without client rows, and Settings → Devices shows the `UpdateNeeded` notice, as now.

### `install.sh`

- On macOS, `--server` prints "On a Mac, Maru Server comes with the Maru app. Install it with: sh install.sh" and exits 0. `--service` with it does the same.
- It still installs when `MARU_SERVER_KEEP_PREVIOUS=1` (the self-update of an existing server, spec 0048) or `MARU_SERVER_SOURCE` (a local source build) is set.
- Linux is unchanged. `llms.txt`, `docs/install.md`, and the installer's `--help` say so.

## Security

- The copy runs as the person, never root, and writes only inside the install directory, `~/.local/bin/maru`, and the LaunchAgent, as `install.sh` does.
- The app checks the bundled tree with the same `codesign --verify` requirement as spec 0058 before it copies, so an unsigned or ad hoc build installs only in development with `MARU_DEV_SERVER_BUNDLE=1`.
- The pairing code for the local server and the joined code stay in memory and are never logged.
- A Cloudflare Access service token goes to the joined server only through the join child's environment and `<data dir>/cloudflare-access.json` (0600 in a 0700 directory), never into CLI arguments, the LaunchAgent plist, `service install`'s environment, or desktop logs.
- `~/.zprofile` gets one line, only after the person presses **Add to PATH**.

## Test plan

Unit tests:

- The plan table: every row of the install step and the role step, the switch off, a crash leftover (`app.next/`, `app.previous/`), and the Beta case.
- Copy and Swap on a temporary directory with a fake `launchctl` and a fake `/healthz`: success, a failed check that rolls back, Workers that make it wait.
- The join: `device.add` then `maru join`, a primary without the feature, a data directory with conversations (refused) and without (moved aside), and a Cloudflare Access pair passed in the join environment, written as 0600 `<data dir>/cloudflare-access.json`, rotated, cleared, and restarted on a reach change (spec 0123).
- `maru join`: pairs, writes `join.json`, refuses and moves aside as above, and refuses while the joined daemon runs, leaving `device.key` matching `join.json`.
- A joined Mac whose `join.json` names the app's ssh primary only in `primary` stays joined across an update, with no second pairing. A key mismatch shows **Join again**, which revokes the old row and joins.
- The CLI link: each `CliLink` kind, the replace rule, and the PATH line written once.
- `server.update` and `device.update` refuse an app install. The desktop update skips the server step for this Mac's app install.
- `install.sh --server` on Darwin is a pointer, and still installs with `MARU_SERVER_KEEP_PREVIOUS=1` (shell test with a fake `uname`).
- Each device picker renders one row per machine from `machine.list`, and **This Mac**.

`npm run ui:audit` covers Get started on a Mac (working, failed, ready) and Settings → Devices with the switch, the CLI check, and the key mismatch. `npm run e2e:get-started` runs on Linux, where the status is `unsupported` and the step is unchanged.

A real Mac is needed for:

1. A new Mac with no Node: open the notarized app; Get started reaches a bot; `launchctl print gui/$(id -u)/com.maru.server` runs the helper with `<dir>/app/apps/server/dist/cli/bin.js`.
2. `codesign --verify --strict` of the bundled `server/` native files, and notarization of the app with them.
3. Each upgrade shape on a real install: app only; app plus an `install.sh` server as main; app paired to another computer plus a joined `install.sh` server; app paired to another computer with no Mac server.
4. An update from one notarized release to the next swaps the server, and a broken next server rolls back.
5. `maru status` in a new Terminal window after **Add to PATH**.
6. The off switch stops the LaunchAgent and the machine row loses its daemon.
