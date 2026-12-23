# 0061. The server reaches the desktop app through device requests

- Status: proposed
- Date: 2026-12-18
- Issue: #2236
- Related: spec [0106](../specs/0106-terminal-tab.md), spec [0027](../specs/0027-classify-server.md), spec [0048](../specs/0048-joint-update.md)

## Context

Device requests (spec 0027) are asks that the primary sends to a **joined** device: a `maru serve --join` daemon. A paired desktop app is a different device kind, `client`. It holds a WebSocket connection to the server, but until now it only sent requests and received responses and events. The server could not ask the app to do anything.

Maru needs the app to open a workspace terminal tab when a Run card or `maru terminal new` asks for a terminal on the person's computer. The app owns its workspace tab state, so only the app process can do that. A joined daemon on the same machine is a separate process and may not be running.

## Decision

A `client` device may answer a small, fixed set of device requests listed in `APP_DEVICE_REQUESTS`, starting with `terminal.new`. The existing device-request frames (`ask`, `cancel`, `part`, `answer`) stay as they are. The server's `deviceAsks` keeps client connections in a separate map from joined devices: `online()` still means a joined device is connected, and the new `appOnline()` reports a connected client. `ask()` accepts a client only for a request in `APP_DEVICE_REQUESTS`, and only after the client advertised it in `features.report`; other asks remain `forbidden` with the old message.

The desktop client parses primary frames on its live connection, runs an `onAsk` handler with a cancel signal, and answers with `{}` or a protocol error code. It advertises `terminal.new` in `features.report` only when the server's `app.version` lists that method, so a new app paired to an old server sends the old report.

The server maps a target device (`primary` or `joined`) to a connected app on the same computer by `machine_id`. The app and the daemon already report that id with `machine.report`; `ssh` and client targets have no app mapping.

## Alternatives

- **Send the ask to a joined daemon on the same Mac.** The daemon cannot open a tab in the desktop window, and a Mac running only the app has no daemon.
- **A new server-initiated event.** Events are broadcast and have no answer or cancel. A failed open must reach the Run card and the CLI, so the call needs a reply.
- **Let the app poll for pending terminal opens.** It adds a server table, polling, and expiry, and duplicates the request/reply and cancel behavior that device requests already have.

## Consequences

- The server can ask the paired app to open a terminal tab on the same machine, with the result or failure returned to the Run card and CLI.
- A client device stays out of `deviceAsks.online()` and `deviceAsks.ask()` for every request outside `APP_DEVICE_REQUESTS`.
- The app's feature report gains `deviceRequests` only for servers new enough to list `terminal.new`; the device-request schema and feature list carry the new request as a feature for later peers.
