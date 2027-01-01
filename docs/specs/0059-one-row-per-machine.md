# 0059. One row per machine in the device list

- Status: accepted (with the implementation PR)
- Date: 2026-12-05
- Issue: #1381
- Related: spec [0027](0027-classify-server.md) (§2.9 devices), spec [0038](0038-main-device.md) (the main device), spec [0048](0048-joint-update.md) (feature lists, device versions).

## Goal

A computer that runs both the Maru app and the Maru Server daemon is one machine to the person. The server groups the two records, so every client can show one row, revoke it once, and turn off only the daemon.

This spec covers the server and the protocol. The Settings → Devices rows are a separate change.

## Design

### Machine id

- `devices.machine_id TEXT` (migration 55), nullable, indexed. It is not unique: the app, the daemon, and an older app record of the same computer share it.
- The id is `sha256("maru-machine-id:" + raw)` in lowercase hex, 64 characters. `raw` is `IOPlatformUUID` on macOS, `MachineGuid` on Windows, and `/etc/machine-id` (or the dbus copy) on Linux. The raw value never leaves the computer. `readMachineId()` in `packages/runner` returns it, or null when the platform gives nothing.
- A joined daemon sends `machine.report { machineId, version }` after every `hello`, next to `features.report`. The desktop app sends the same call after `app.version`, only to a server that lists `machine.report`. The primary writes its own id on its own row at start.
- `machine.report` is a separate method so a daemon that reports to an older primary never loses `deviceRequests` to a rejected `features.report`. An older primary answers `unknown_method` and the daemon ignores it. A client record and a joined record can report; `ssh` and revoked records cannot.
- On rejoining from the same data directory, the daemon sends an optional `previousSignature` in `machine.report` ([ADR 0067](../adr/0067-joined-device-replacement.md)). The primary verifies the previous key's signature over the new registration, then revokes only an older offline joined record on the same machine before rebinding connectors. A client, another machine, a missing or invalid proof, and a connected daemon cannot trigger replacement of that record. If an older primary rejects the extra field, the daemon retries without it.
- When a live `joined` device reports a `machine_id` that matches revoked `joined` device rows for the same machine, the server rebinds host-scoped connections pointing at those revoked device ids (`iphone` `host`, `icloud-mac` `mac`, `mac` `host`, and any other plain `host` setting matching a revoked joined device of that machine) to the new joined device id, collapses duplicate stale `mac` connections for that machine to one active connection, records `connection.rebind` / `connection.prune` audit rows and a `connector-rebind` log entry, and reloads enabled rebound connections in the background. Connections pointing to another machine or to devices without a matching `machine_id` are left untouched, and `client` reports never rebind connections.

### Grouping

`machine.list` returns one `Machine` per `machine_id`, plus one per live record that has none.

```text
Machine { id, name, merged, state?, version?, app: Part | null, daemon: Part | null }
Part    { id, kind, lastSeenAt, state?, version?, sshAlias? }
```

- `id` is the machine id, or the device id of a record that never reported one. Pass it to `machine.revoke` and `machine.daemon.stop`.
- `app` is the most recently seen live `client` record. `daemon` is the most recently seen live `primary`, `joined`, or `ssh` record. Older records of the same machine are hidden and are revoked with it.
- `name` is the daemon's name when there is one, else the app's.
- `merged` is true when the machine has both an app and a daemon under one reported id.
- `state` is `online` when any part is online. An app part is online while its connection is open. `version` is the daemon's, else the app's.
- Revoked records are left out. A machine with no live record is not listed.
- Records without a machine id stay separate. When both sides report an id they merge on the next list, with no re-pair and no new device id.
- The cua-driver warning is not in this list. A client reads it with `computer.status { device: machine.daemon.id }` and shows it on the machine row.

### Revoke

- `machine.revoke { id, key }` revokes every live record of the machine and disconnects them. It is audited once per record as `machine.revoke`. A machine that holds the primary is refused and nothing changes. It is safe to repeat, and `not_found` means no record ever matched.
- `machine.daemon.stop { id, key }` revokes only the `joined` record, so Workers, computer use, and device connectors stop and the app stays paired. An app-only machine answers `{}`. The primary and an `ssh` device are refused.
- `device.revoke` is unchanged and still revokes one record.

### Old peers

`machine.list`, `machine.revoke`, and `machine.daemon.stop` are features of the server (spec 0048). A screen checks `useServerFeature("machine.list")` and shows the `UpdateNeeded` notice against a server that lacks it; the desktop client refuses to send them. An older app or daemon never reports an id, so its records stay separate rows.

## Test plan

- Merge, no-id records, merge after both report, two machines, ssh, primary plus app, newest app wins, revoked records hidden.
- Revoke: both records and an older app record, the primary refusal, repeat, unknown id. Daemon stop: only the daemon, app-only no-op, primary and ssh refusals.
- A joined daemon reports its id, is listed, and is cut by `machine.revoke` and by `machine.daemon.stop`.
- The desktop client sends `machine.report` only to a server that lists it and only with an id.
- `readMachineId` for each platform, hashing, and null.
