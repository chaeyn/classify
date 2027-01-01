# 0106. Open Classify-started terminals in the app's Terminal tab

- Status: proposed
- Issue: #2236, #2770
- Related: spec [0042](0042-run-card.md) (run cards), spec [0027](0027-classify-server.md) §2.9 (device exec), spec [0048](0048-joint-update.md) (feature lists), ADR [0061](../adr/0061-app-terminal-bridge.md)

## Goal

When Classify starts a terminal for the person on a device, it opens only inside the connected Classify app on that selected device. For `terminal.new` and a device Run card it opens a new workspace terminal tab in that app (the same tab that cmd+T opens: focused, in the given folder, with the command typed and run). For `device.exec --interactive` it uses the existing in-app terminal card on that selected device. No outside terminal app is started, no approved command is run directly, and no request is redirected to another device or app. A missing or unsupported app fails closed with precise guidance.

A bot can ask for a terminal tab with `maru terminal new --device <id> [--folder <path>] -- <cmd> <args…>`. The command accepts no shell operators and no sudo. A Full access bot opens the terminal directly except for a send, publish, share, or invite command; a lower-access bot asks for approval like a Run card and opens the tab after the person approves.

## Expected behavior

### A Run card with a device

Run resolves the approval as before: the approval is consumed once before dispatch and is never returned to pending. The server finds the connected Classify app on the machine of the card's device:

- Only a `client` device on the selected device's `machine_id` may answer, and only after it advertises `terminal.new` in `features.report`. The server sends exactly one `terminal.new` device request with `{ folder: "~", command: argv }`. The app opens a new workspace terminal tab in its home folder, focuses it, types the command, and runs it. The card locks as `ran` with output "Opened in Classify Terminal on <device>." The audit row ends with `opened app`.
- If no app is connected on the selected device (including an `ssh` device, which has no matching app), the app is unsupported, or the app answers that it cannot open the tab, the card locks as `failed` with `exitCode: 1` and output naming the device and clear connection or update guidance. Nothing ran.
- If the app request was already dispatched and its delivery is uncertain (a timeout, a disconnect before the answer, or an answer this build cannot read), the card locks as `failed` with `exitCode: 1`. The output explicitly states that execution is unknown, tells the person to check the Classify terminal on the target before any retry, and states that the request is not retried automatically. It never claims that nothing ran.
- No OS terminal is started and no noninteractive `device.exec` fallback runs, on any device kind. The audit row records `error <code>` for every failure.
- A second `approval.resolve` for the same card does not dispatch again and does not write a second outcome.

`card.exec` is not set for a device Run card. A Run card keeps `device` and does not draw the inline terminal. The inline terminal and its Skip button stay for the card posted by `maru device exec --interactive`.

### `maru terminal new`

```text
maru terminal new --device <id> [--folder <path>] -- <cmd> <args…>
```

- `--device` accepts a device id or a unique device name. `--folder` defaults to `~` and must start with `/` or `~`.
- The command is an argv list. Each argument is at most 8000 characters, there are at most 200 arguments, and the shell-quoted command line is at most 4000 characters. No argument may contain a shell operator (`|`, `&`, `;`, `<`, `>`, backtick, `$`, backslash, or a newline). `sudo`, `su`, `doas`, and `pkexec` are refused.
- The target device must be runnable: `primary`, `joined`, or `ssh`. A `client` device and a missing or revoked device are refused before approval.
- The method is `terminal.new { device, folder?, command }`, result `{ opened: "app" }`. The wire schema keeps the older `"os"` value only so older peers still parse it, but the server never returns it. Invalid arguments are refused before the approval is created. A person caller opens the tab without approval. A bot caller with Full access opens the terminal directly without an approval card, except a command that sends to another person or a publish, share, or invite, which still asks through the same `classifyCommand` and `decide` check as `device.exec`. A lower-access bot asks with an `ask` approval (`tool: "terminal.new"`): the summary is `Open a Classify Terminal tab on <device> in <folder>: <command line>`, leaving out the folder part for `~`. The detail has four lines: `Device: <device name>`, `Folder: <folder>`, `Opens in: Classify Terminal tab`, and `Command: <redacted command line>`. Deny and expiry return `forbidden`. An allowed approval is consumed once before dispatch and is never returned to pending if dispatch fails.
- Dispatch sends exactly one `terminal.new` device request to the supported connected app on the selected device. Missing app, unsupported app, timeout, and disconnect follow the same outcomes as a device Run card; the CLI prints `Opened in Classify Terminal on <device>.` only on success. The audit log records `terminal.new` with the device, the redacted command line, and `opened app` or `error <code>`.
- The server never retries a `terminal.new` request after a timeout or disconnect, and never falls back to an OS terminal, direct execution, or another device.

### `device.exec --interactive`

- `device.exec --interactive` requires the selected device's connected Classify app advertising `terminal.new`. If the app is missing or unsupported, the call fails with `unavailable` and the same connection or update guidance before any tmux window, ssh command, joined-device request, or run card is created. The failure writes the usual `device.exec` audit row with `error unavailable`.
- When the app is present and supported, the existing in-app inline terminal path stays: the primary, ssh, or joined device runs the command in its `maru-exec` tmux window and the app draws it inside the run card. The result keeps its exit code, stdout, stderr, pane tail, typed-line hiding, redaction, timeout hint, chat-reply cancellation, and Skip semantics.
- If the selected device's app disconnects while the command waits, the wait is cancelled and the call fails with `unavailable`, stating that the outcome is unknown and telling the bot to check the Classify terminal on the selected device before retrying; it is not retried automatically.
- The gate applies to local (primary), joined, and ssh targets and to every runner path. A target with no connected app cannot start an interactive user terminal.
- Noninteractive `device.exec`, including `--stdin-from`, keeps working unchanged on primary, joined, and ssh devices and writes its audit row as before.

### App device request

`terminal.new` is a device request with `{ folder, command }` and result `{}`. The server sends it only to a `client` device (the desktop app):

- A `client` device may advertise only requests in `APP_DEVICE_REQUESTS` (`terminal.new`) in `features.report`. A joined device keeps its full request table. `deviceAsks.ask` refuses other requests for a client without sending them.
- The app sends `deviceRequests: ["terminal.new"]` with its `features.report` only when the server's `app.version` lists `terminal.new`, so an older server sees the old `{ events }` report.
- The server matches the target device to the app by `machine_id`, recorded by `machine.report` for the app and the primary or joined daemon. A target with no machine id, or an ssh device, has no matching app and fails closed.
- One request sends at most one ask. `deviceAsks.ask` refuses an unsupported app without sending, sends a cancel on timeout, and rejects an in-flight ask on disconnect. The server does not retry either failure.
- The desktop client accepts asks on its live connection, runs the registered handler with a cancel signal, and answers `{}` or an error with a protocol error code.

### Desktop app handling

On `terminal.new`, the desktop main process creates the terminal through the same `runs:open-terminal` path cmd+T uses, with the command line passed to `openTerminalScript`. The script starts the login shell in the folder and sends the shell-quoted command line followed by Enter with `tmux send-keys`. The main process then sends `runs:requested-terminal` with the terminal key to the renderer and shows and focuses the window. The renderer calls `sessionOpened`, opens or focuses the terminal tab with `openSessionInPane`, and focuses the terminal pane. Desktop presentation copy for devices without a connected app is coordinated separately.

## Scope and non-goals

| In | Out |
| --- | --- |
| Device Run card opens the app terminal tab or fails closed with guidance or an unknown-outcome message | The OS terminal launcher, the direct noninteractive fallback, and redirecting to another device |
| `terminal.new` method and `maru terminal new` CLI command, app-only | A shell or scripting path through `terminal.new` |
| `device.exec --interactive` requires the selected device's connected supported app and keeps its inline result semantics | Moving `device.exec --interactive` out of the inline card or adding wire fields or error codes |
| The server-to-app `terminal.new` device request, single dispatch, no retry | Asking a client device for any other device request |
| CLI help, `skills/classify/SKILL.md`, specs, and evidence for CLI output and Run card outcomes | Desktop UI copy and presentation, coordinated separately |

## Security and approvals

A Full access bot opens a terminal directly, as `device.exec` does, except a command that sends to other people or publishes, shares, or invites. A lower-access bot opens a terminal only after the person approves the exact command line, and its approval card names the device, folder, and Classify Terminal tab. The binding is the approval row; the command is validated by the same no-shell-operators rule as a Run card and additionally refuses privilege-raising programs. Approval consumption happens once before dispatch and is never reverted to pending. The server sends `terminal.new` only to a connected client device on the selected device's machine, only after the app advertised it, and over the app's paired connection. The desktop app runs the command in a normal login shell as the person; the command line is typed visibly in the new tab. No external terminal launch, direct execution fallback, or cross-device redirect exists. An uncertain dispatch is reported as an unknown outcome, never as not run, and is never retried automatically. `device.exec --interactive` is gated on the same connected supported app before any tmux or ssh or joined-device command starts and keeps its typed-line hiding and redaction. The command line never appears in the server or desktop logs; the server audit row is redacted.

## Test plan

- Protocol: `terminal.new` method and device request schemas parse their samples and refuse bad shapes; `APP_DEVICE_REQUESTS` holds `terminal.new`; `settings-parity` finds the CLI command; no new wire fields or error codes are added.
- Server `terminal.new`: a connected supported app on the selected machine receives exactly one `terminal.new` for a device Run card and `maru terminal new`, and no OS launcher runs. With no app connected, the CLI and method fail with connection guidance, no ask is sent, and no OS terminal starts. A connected app that did not advertise `terminal.new` is refused with update-needed guidance and sent no ask. A client target, revoked target, ssh target, shell operators, sudo, a bad folder, and a missing device are refused. A timeout and a disconnect after dispatch both fail with output that says execution is unknown, check the target Classify terminal before retrying, and no automatic retry; the ask count stays one. A failed dispatch after an allowed lower-access approval leaves the approval consumed, never pending. Full access opens directly and writes the `opened app` audit row; lower-access approval summary and detail always name Classify Terminal tab and never a system terminal; deny and expiry do not open; send commands still ask. The CLI parser and output are covered.
- Server Run cards: a device card with a supported app dispatches once and locks as `ran` with `Opened in Classify Terminal on <device>.`; missing app, unsupported app, timeout, and disconnect lock as `failed` with `exitCode: 1` and the required guidance or unknown-outcome text; no OS launcher and no direct execution happens on failure; duplicate `approval.resolve` neither redispatches nor writes a second outcome; audit rows record `opened app` or `error <code>`.
- Server `device.exec --interactive`: primary, joined, and ssh targets without a connected supported app fail before any tmux, ssh, or joined-device execution and write an audit row; a supported app on the selected machine lets joined and local interactive commands keep their exit code, pane tail, typed-line hiding, cancellation, skip, and timeout behavior; app disconnect while waiting fails with unknown-outcome guidance and no retry; noninteractive exec and `--stdin-from` stay unchanged.
- Desktop main: a `terminal.new` ask from the paired server calls the runs controller with the folder and command, sends `runs:requested-terminal` to the main window, and returns an error when the window or open fails. `openTerminalScript` with a command adds `send-keys` lines for the command line and Enter. The client advertises `terminal.new` only when the server lists the method and answers asks with results or coded errors.
- Desktop renderer: the device card note and `run-card-device-os` state are coordinated separately with the desktop presentation change.
