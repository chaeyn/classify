# 0048. Server and app update together

- Status: accepted
- Issue: #949
- Related: spec [0045](0045-shared-release.md), spec [0014](0014-desktop-auto-update.md), spec [0007](0007-one-line-installer.md), [releasing](../releasing.md)

## Goal

In production the desktop app, the paired Maru Server, and every joined device stay on the same release. The app and the server read the release feed every 30 minutes. One click on the update button updates the joined devices that are behind, then the server, then the app. A failed server step leaves the old server running and the app unchanged, and a device that fails never stops the rest.

## Scope

| In | Out |
|---|---|
| A 30-minute check on the desktop, on app start, and on wake from sleep | Updating a server that the desktop refuses for being below `minServer` (the connection is not live) |
| A 30-minute check of `support.json` on the server, logged when a newer release exists | Updating the server by itself without a person |
| `server.update` on the server, run by the person only | A `maru update` command |
| `device.update` on a joined device, asked by the primary | |
| `devices.update` on the primary, which asks every joined device that is behind (#1378) | |
| One update action in the sidebar button | A new design token |
| The sidebar button when the app and the server run different versions | |
| Beta builds of the server (`install.sh --server` with `MARU_CHANNEL=beta`) | |

## Checks

| Side | When | What it reads |
|---|---|---|
| Desktop | On start when `autoCheck` is on, every 30 minutes (`UPDATER_CHECK_INTERVAL_MS`), and on `powerMonitor` `resume` | The channel feed and `support.json`, as in spec 0014 and spec 0045. Each check also reads the paired server's version with `app.version`. |
| Server | On start and every 30 minutes (`RELEASE_CHECK_INTERVAL_MS`) | `support.json` of `desktop/0/latest`, or `desktop/0/beta` when `MARU_CHANNEL=beta`. A newer `latest` writes one `release available` log line. A failed read keeps the last answer. |

## `server.update`

| | Shape |
|---|---|
| params | `{ version }` |
| result | `{ from, to }` |

Only the person may call it: the local `maru` CLI or a paired app (`client` device). A bot or a joined computer gets `forbidden`. It is not a read method, so a main-device move refuses it.

The server:

1. Answers `{ from, to: from }` when it already runs `version`. A lower version or one that is not a release version is `invalid_params`.
2. Refuses with `unavailable` and a reason when it was not installed by `install.sh --server` (no `install.sh` beside `app/`), or when it does not run as a user service (`INVOCATION_ID` under systemd, `XPC_SERVICE_NAME=com.maru.server` under launchd). An install the Mac app made (`installed-by` beside `app/` says `app`) answers `unavailable` with "Maru Server on this Mac updates with the Maru app.", with or without `install.sh` beside it (spec [0071](0071-one-mac-install.md)).
3. Runs the kept `install.sh --server` with `MARU_VERSION=v<version>`, `MARU_CHANNEL` (`beta` for a Beta version, otherwise `stable`), `MARU_SERVER_DIR`, and `MARU_SERVER_KEEP_PREVIOUS=1`. The installer builds the source archive that the `support.json` of that line names (`desktop/0/latest`, or `desktop/0/beta` for a Beta version), from the releases host with no repository access, and stamps that version, so the server then reports the app's version. A server on `MARU_CHANNEL=beta` moves to a stable release the same way: the stable publish also lands in the Beta feed (spec 0045), and the version has no prerelease part, so the installer reads the stable feed. The installer checks the SHA-256 and the version and commit of the archive, builds, and only then swaps `app/` and keeps the replaced build as `app.previous/`. A failed install answers `unavailable` with the installer's last line. The running server is untouched.
4. Runs the new build's `maru service install --update`, which rewrites the systemd unit or launchd plist only when its template changed, and daemon-reloads systemd when it did. When that fails, it puts `app.previous/` back and answers `unavailable`.
5. Answers `{ from, to }`, then starts a restart helper apart from itself (`systemd-run --user` on Linux, a detached shell on macOS). The helper reloads systemd units and restarts the service, or boots the launchd job out and back in so a changed plist is loaded, and waits up to 90 seconds for `GET /healthz` to report `version`. On success it deletes `app.previous/`. Otherwise it moves the new build to `app.failed/`, puts `app.previous/` back, and restarts again.

A second call while an install runs is `conflict`. A server on another computer reached over ssh or a joined address updates through the same method, because the desktop calls it over its live connection.

## `device.update`

Issue: #1377. A joined device does not update itself. Nothing on it checks for a release, so without this request it stays on the version it was installed with.

| | Shape |
|---|---|
| params | `{ version }` |
| result | `{ from, to }` |

It is a device request (spec [0027](0027-classify-server.md)), asked by the primary only, and answered by the joined daemon with the same self-update as `server.update`. The same rules hold: `{ from, to: from }` when the device already runs `version`, `invalid_params` for a lower version or one that is not a release version, `unavailable` for a device not installed by `install.sh --server` or not running as a user service, and `unavailable` with the installer's last line for a failed install, which leaves the device untouched. A Beta version installs from the Beta feed. The restart helper waits for `GET /healthz` on the daemon's own loopback port to report `version`, and puts `app.previous/` back when it does not.

A device that runs Workers answers `conflict` with a message that starts `busy: N Workers are running` and does not install. Its Workers keep running. The check comes after the version and install checks, so an up-to-date device answers `{ from, to: from }` even with Workers.

The device lists `device.update` in `features.report`. Before the primary sends the request, the check in [Feature lists](#feature-lists) applies: a device without it gets "This needs a newer Maru on <device name>. Update Maru there." and is not sent the request. After the restart the daemon reconnects and reports its new version with `features.report`, so `device.list` and the update hint show it.

## `devices.update`

Issue: #1378. The primary asks every joined device that is behind with `device.update`, all at once, and answers one outcome per device.

| | Shape |
|---|---|
| params | `{ version, device? }` |
| result | `{ devices: [{ device, name, state, workers?, message? }] }` |

Only the person may call it, with the same check as `server.update`: the local `maru` CLI or a paired app. A bot or a joined computer gets `forbidden`. It lists no CLI command, like `server.update`.

Without `device`, it takes the joined devices that are not revoked and report a version below `version`. With `device`, it takes that device alone (the per-device retry); an unknown id is `not_found`. Each device gets one state:

| State | When |
|---|---|
| `started` | The device answered `{ from, to }` with a new version and is restarting. |
| `current` | The device already runs `version`. |
| `busy` | The device answered the `busy:` refusal. `workers` is its Worker count. Nothing is killed. |
| `queued` | The device is offline and can update itself. The primary stores `version` as the device's update target (`devices.update_target`). |
| `old` | The device does not list `device.update`, online or offline. It is not sent the request, no target is stored, and `message` is the fixed "This needs a newer Maru on <device>. Update Maru there." For an offline device the primary uses the last list the device reported (`devices.device_requests`). With no stored list it uses the last reported version, and 0.2.5 or older counts as old. |
| `failed` | Any other answer. `message` is the device's reason. |

The ask waits up to 10 minutes, because the device builds the release before it answers. One device's state never changes another's.

When a joined device reports its version with `features.report` after `hello`, the primary reads its update target. A device still behind the target is sent `device.update` once, and a device at or past the target has the target cleared. An update that fails on reconnect leaves the target for the next reconnect.

## Desktop flow

When an update is `ready` and the person clicks Update or Restart:

1. Check the feed again without downloading the ready version again. The installer installs only the newest release on a line, so a download that a newer release replaced would be refused by the server and installed stale on the app (#1798). When the feed has a newer version, download it (the status shows `downloading`) and use it as the target. A failed check keeps the downloaded version. A failed download stops here. On macOS, the downloaded bundle is staged in Squirrel only when step 7 calls `quitAndInstall`.
2. Read the server version. No paired server, a server that does not answer, or one at the target version or newer: restart the app at once.
3. Otherwise the status becomes `updating-server` ("Updating Maru Server to X…"). The sidebar button keeps the version and the click stays busy.
4. Call `devices.update` with the app's target version. Its outcomes land on the rows. An error, a failed device, a busy device, an offline device, or an old device does not stop the steps below. A server too old to have `devices.update` is the same case.
5. Call `server.update` with the app's target version.
6. Poll `app.version` every 2 seconds for up to 3 minutes, longer than the server's own rollback wait. The server must answer on the target version.

   When step 5 or 6 fails, check the feed once more. When a newer version downloads, run steps 3 to 6 again with it, once. Otherwise stop here.

7. Install the app update and restart.

The app restarts last, because its connection goes through the server and has to stay up to show progress. A started device row shows "Updating…" until the device reports the new version. The desktop reads `device.list` every 2 seconds for up to 3 minutes while a started device is behind, and shows a failure ("It did not come back on X.") when none reports it.

When the app and the server are current but joined devices are behind, one press calls `devices.update` alone with the newest version of the two. When the server is behind and the app is current, one press calls `devices.update`, then `server.update`. The per-device retry calls `devices.update` with `device`.

Any failure returns the status to `ready`, leaves the app as it was, and shows the reason where the click came from, ending with "The app was not restarted." The server is either still on the old version or put back on it by the helper.

## Version mismatch

The updater snapshot carries `server`, the paired server's release version or null. When it differs from the app's version, the sidebar update button (spec [0014](0014-desktop-auto-update.md)) appears. There is no banner at the top of the window.

| Situation | Tooltip | One press |
|---|---|---|
| Server behind, no app update known | `Maru Server <app>` | `server.update` to the app's version |
| Server behind, app update known | the new version | the joint update, which brings the server to the new version first |
| App behind | `<server>` | an update check, the download, and the joint update |

When a server read shows the app behind (on connect or reconnect), the desktop starts an update check at once instead of waiting for the 30-minute timer, unless automatic checks are off. A failure brings the icon back and shows the reason in the button's dialog. The button stays hidden while a forced update owns the screen, and `minSupported` still forces as in spec 0045.

## Update hint

Issue: #1182. The sidebar button stays one control. Hovering or focusing it shows one row for every device that is behind, and its `aria-label` names the same rows.

| Row | Installed | Offered | Source |
|---|---|---|---|
| This app | the app's version | the update the app knows, or the server's version when the server is ahead | the updater snapshot |
| Main device | `server` in the snapshot | the newest of the app, its update, and the server | `app.version` |
| A joined device | the version it reports | the same target | `device.list` |

A joined device sends its version with `features.report` (`version`, optional) after every `hello`. The primary stores it on the device row, so an offline device keeps its last known version and its last `deviceRequests` list, and `device.list` returns it as the optional `version` of a device. A version that differs from the stored one appends a `device` event, so a connected app hears that a device came back on a new version. The main server's own row reports the server's version. A device without a version (built before #1182) is not listed.

The desktop reads the list with `device.list` each time it reads the server version, and again on every `device` event, and keeps joined, unrevoked devices with a version in the snapshot as `devices`. It leaves out this Mac's own daemon when the app installed it (spec [0071](0071-one-mac-install.md)), because the app row already covers it. The rows come from `sidebarUpdate(snapshot)`, a list ordered app, server, joined devices.

Each row has one state: ready to update, downloading with the percent, updating, failed with the reason, and for a joined device also "Waiting for N Workers" (busy), "Offline, updates when it reconnects" (queued), or "Update Maru on <device>" (too old). An offline device that has not been queued shows "Offline" and its last seen time. A failed or busy joined row has a **Retry** that updates that device alone. One press keeps the order of this spec: the joined devices, then the server, then the app. The button is enabled whenever an online device is behind, including when only joined devices are. An offline joined device (offline or queued) never keeps it showing (#1769): with only offline devices behind the button is hidden, and a press that leaves one behind opens a "Waiting for a device" dialog naming it. A device never seen or last seen over 7 days ago has **Remove device**, which revokes it. A forced update hides the button and the list.

## Feature lists

Issue: #1184. The app, the server, and joined devices update at different times, and two builds can share a version string. A release floor blocks the whole app, so a single missing method is handled by feature lists instead. A feature is a protocol method, an event kind, or a device request. Method and event lists come from their handler tables. Servers also advertise explicit guarantees when a method name alone cannot distinguish behavior.

For #2770, `terminal-app-only` in `app.version.features` guarantees that user-facing terminal requests stay in Classify on the selected device, without external launch or direct execution fallback. The `terminal.new` method and device request do not imply this guarantee. Before dispatching a terminal request or approving a device Run card or terminal request, the desktop requires explicit advertisement from the current connection. A missing list, stale connection or absent flag is not sufficient. Denial remains available. This does not change Run outcomes or ordinary noninteractive execution.

| Peer | Sends | When | Generated from |
|---|---|---|---|
| Server to app | `features` (methods) and `events` (event kinds), both optional, in the `app.version` answer | Every connect | the server's dispatch table (`HANDLERS` in `protocol/dispatch.ts`) plus `hello`, and `EVENT_NAMES` |
| Joined device to primary | `features.report { deviceRequests }`, answered `{}` | After every `hello` that succeeds, so on every reconnect | the device's request table (`createDeviceRequests(...).names()`) |
| App to server | `features.report { events }`, answered `{}` | After the `app.version` check, only when the server listed `features.report` | `EVENT_NAMES` of the app's build |

`@chaeyn/classify-protocol` exports `supports(features, name)`, `featureMissingText`, and `FeatureMissingError { missing: { side, feature, deviceName? } }`. A peer that sends no list (one built before #1184) is trusted, and its `unknown_method` answer means the same as a missing entry.

- **App to server.** The desktop client (`main/server/client.ts`) refuses a method the server does not list with `FeatureMissingError` (side `server`) and never sends it. An `unknown_method` answer becomes the same error there, in that one place. A feature shows the update-needed notice for it (DESIGN.md), never the raw text. Notes and the artifact list are the first features that do.
- **Primary to device.** Before it sends a device request, the primary checks the list the device sent on this connection. A request the device does not list, or an `unknown_method` answer from a device that sent no list, fails with `unavailable` and the fixed sentence "This needs a newer Maru on <device name>. Update Maru there." The request is not sent. A new connection clears the list until the device sends it again.
- **Renderer.** `useServerFeature(method)` (`renderer/update/useServerFeature.ts`) reads the list from the connection status (`connected.features`) and answers `checking`, `ready`, or `missing`. A screen that has the hook shows the notice without calling the method at all. Notes is the first.
- **Server to app.** Event kinds the app does not know are skipped (open parsing, #1127). A message of a kind the app does not know is kept when it has the common message fields (`id`, `conversation`, `seq`, `turn`, `createdAt`, `replaced`), instead of failing the whole frame, and the chat shows it as a muted line, "This needs a newer Maru app. Update Maru." Only the reading side accepts it: the schema refuses an unknown kind under closed parsing, so a server never stores one.
- **App lists.** The app sends `features.report { events }` only to a server whose `app.version` answer lists `features.report`, so a server built before the lists never sees it. The server keeps the list on that connection and does not send the app an event kind outside it. `deviceRequests` in the same method still comes only from a joined device.
- `minServer` and `minDesktop` move only for a change that breaks the whole app (wire format, auth), never for one new feature.

## Test plan

- Server: `startReleaseCheck` with fake timers (start, 30 minutes, stop, failed read). `createSelfUpdate` with a fake installer (success, already current, failed install leaves no restart, downgrade, no install, no service, busy). The restart helper with a fake `curl` (success drops `app.previous`, timeout puts it back). `server.update` dispatch: a paired app and the CLI run it, a bot and a joined computer are refused.
- Installer: `MARU_SERVER_KEEP_PREVIOUS=1` keeps `app.previous`.
- Feature lists: the server's `app.version` answer lists its handlers and events; `features.report` is refused for anyone but a joined device; the primary refuses a device request the device did not list, by device name, without sending it, and maps `unknown_method` from a device with no list to the same sentence. The desktop client refuses a method the server does not list without sending it and maps `unknown_method` from a server with no list to `FeatureMissingError`; the Notes pane shows one update-needed notice and no raw error. The client reports its events only to a server that lists `features.report`, and the server then sends it no other event kind. The Notes pane does not call a server whose list lacks `vault.call`. A message of an unknown kind becomes the muted line and the rest of the conversation still loads.
- Primary: `devices.update` with fake devices sends to every device that is behind at once; one failure, one busy, one offline, and one without the feature are each reported and none stops the others. An offline device is sent `device.update` on reconnect when it is behind the recorded target, and not when it is current. An offline device whose last list lacks `device.update`, or whose version has no list and is 0.2.5 or older, is answered `old` with no target; an offline device that lists it is `queued`. A paired app and the CLI run `devices.update`, and a bot and a joined computer are refused.
- Joined device: `device.update` through the request table with a fake installer (success, already current, failed install with no restart, downgrade, no install, no service, busy with Workers). The primary refuses `device.update` for a device whose list lacks it, by device name, without sending it.
- Desktop: the joint update sends `devices.update` before `server.update`, and one failure, one busy, one offline, and one old device, or a server without `devices.update`, still let the server update and the app restart. `sidebar-update.test.ts` covers each row state and the per-device retry; the button is enabled when only online joined devices are behind, hidden when only offline ones are, and a press with one offline device names it in the waiting dialog, where a device that never connected can be removed. The updater checks on start, every 30 minutes, and on wake (fake timers). The joint update calls the server first, then `quitAndInstall`. A fake server failure and a server that never returns both leave `quitAndInstall` uncalled. A server that is behind updates from the sidebar button. The hint lists the app, the server, and joined devices that are behind, with an offline device and a failure reason, and lists nothing for a forced update (`sidebar-update.test.ts`). A joined device reports its version after `hello`, and `device.list` keeps it while the device is offline. A new version appends a `device` event, and the desktop drops a device from the hint once a `device` event shows it on the target. This Mac's app-installed daemon is never a joined row. A server that is ahead starts a check at once. The button appears for a mismatch either way, shows the failure reason in its dialog, and stays hidden when versions match or an update is forced.
