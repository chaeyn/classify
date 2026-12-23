# 0106. Open Maru-started terminals in the app's Terminal tab

- Status: proposed
- Issue: #2236
- Related: spec [0042](0042-run-card.md) (run cards), spec [0027](0027-classify-server.md) §2.9 (device exec), spec [0048](0048-joint-update.md) (feature lists), ADR [0061](../adr/0061-app-terminal-bridge.md)

## Goal

When Maru starts a terminal for the person on a device that runs the Maru desktop app, the terminal opens as a new workspace terminal tab in that app. It is the same tab that cmd+T opens: focused, in the given folder, with the command typed and run. An outside terminal app such as macOS Terminal.app is used only when no Maru app is connected for that device, and the card says so. When a device has neither a connected Maru app nor a terminal app, an approved Run card runs the command directly and shows its exit code and output on the card.

A bot can ask for that terminal with `maru terminal new --device <id> [--folder <path>] -- <cmd> <args…>`. The command accepts no shell operators and no sudo. A Full access bot opens the terminal directly; a lower-access bot asks for approval like a Run card and opens the tab after the person approves.

## Today

- `RunCard.tsx` shows **Run in terminal** for a device card (`card.device`). On press, `finishRunApproval` runs `runCardOnDevice`: the server starts an interactive `device.exec`. On the primary and a joined device that opens a tmux window in `maru-exec`; on an ssh device it does the same over ssh. The card draws that window inline with `ServerWorkerTerminal` until the command exits. It does not open a workspace tab and does not open an outside terminal app.
- `maru device exec --interactive` uses the same inline card. That tool keeps its result and typed-line redaction, and is not part of this change.
- A bot that wants a command visible in a terminal on the person's Mac has no Maru command for it, so it falls back to `maru device exec … osascript` to drive Terminal.app.

## Expected behavior

### A Run card with a device

Run resolves the approval as before. The server finds the connected Maru app on the machine of the card's device:

- If an app is connected on that machine, the server sends it the `terminal.new` device request with `{ folder: "~", command: argv }`. The app opens a new workspace terminal tab in its home folder, focuses it, types the command, and runs it. The card locks as `ran` with the output "Opened in Maru Terminal on <device>." No outside terminal is started.
- If no app is connected on that machine, the server opens the device's terminal app with the same folder and command: `open -a Terminal` on macOS; `x-terminal-emulator`, `gnome-terminal`, `konsole`, `xfce4-terminal`, or `xterm` on Linux. The card locks as `ran` with the output "No Maru app is connected on <device>; opened in its system terminal."
- If no app is connected on that machine and the device has no terminal app, the server runs the approved command directly on the device as a non-interactive `device.exec` in the home folder (`~`) with a 60-second timeout. It uses the validated argv with no shell operators, so no shell interpolation happens. A command that gains privileges (`sudo`, `su`, `doas`, `pkexec`) is still refused. On a joined device the same non-interactive `device.exec` is sent to the joined daemon. Exit 0 locks the card as `ran` with the exit code and the command's redacted, trimmed output; any other exit locks it as `failed` with the real exit code and the same output. Empty output is `(no output)`, and the card shows the start of the output cut at 1000 characters with `…`. A command that cannot start (not found, timed out, or refused for gaining privileges) locks the card as `failed` with the reason. The audit row records `ran direct exit <N>` or the error.
- An app that is connected but does not advertise `terminal.new` is refused with the standard update-needed message. The server never sends the request to an app that did not advertise it.

`card.exec` is no longer set for a device Run card. A Run card keeps `device` and does not draw the inline terminal. The inline terminal and its Skip button stay for the card posted by `maru device exec --interactive`.

The card's open note names what will happen: when the device's machine has an online app part, it says the command opens in a Maru Terminal tab on that device; when it has no online app part, it says no Maru app is connected and the command opens in that computer's terminal. Both notes still say typed input stays out of the chat.

### `maru terminal new`

```text
maru terminal new --device <id> [--folder <path>] -- <cmd> <args…>
```

- `--device` accepts a device id or a unique device name. `--folder` defaults to `~` and must start with `/` or `~`.
- The command is an argv list. Each argument is at most 8000 characters, there are at most 200 arguments, and the shell-quoted command line is at most 4000 characters. No argument may contain a shell operator (`|`, `&`, `;`, `<`, `>`, backtick, `$`, backslash, or a newline). `sudo`, `su`, `doas`, and `pkexec` are refused.
- The target device must be runnable: `primary`, `joined`, or `ssh`. A `client` device and a missing or revoked device are refused before approval.
- The method is `terminal.new { device, folder?, command }`, result `{ opened: "app" | "os" }`. Invalid arguments are refused before the approval is created. A person caller opens the tab without approval. A bot caller with Full access opens the terminal directly without an approval card, except a command that sends to another person or a publish, share, or invite, which still asks through the same `classifyCommand` and `decide` check as `device.exec`. A lower-access bot asks with an `ask` approval (`tool: "terminal.new"`): the summary is `Open a Maru Terminal tab on <device> in <folder>: <command line>` when an app is connected on the target machine and `Open the system terminal on <device> in <folder>: <command line>` otherwise, leaving out the folder part for `~`. The detail has four lines: `Device: <device name>`, `Folder: <folder>`, `Opens in: Maru Terminal tab` or `Opens in: system terminal`, and `Command: <redacted command line>`. Deny and expiry return `forbidden`.
- After approval the server uses the same app-first and system-terminal fallback as a device Run card, except that it does not run the command directly when the device has no terminal app: it fails with the no-terminal reason. The CLI prints `Opened in Maru Terminal on <device>.` or `Opened in the system terminal on <device>.`.
- The audit log records `terminal.new` with the device, the redacted command line, and whether the app or the system terminal opened it. The command line is not logged by the desktop app.

### App device request

`terminal.new` is a device request with `{ folder, command }` and result `{}`. The server sends it only to a `client` device (the desktop app):

- A `client` device may advertise only requests in `APP_DEVICE_REQUESTS` (`terminal.new`) in `features.report`. A joined device keeps its full request table. `deviceAsks.ask` refuses other requests for a client without sending them.
- The app sends `deviceRequests: ["terminal.new"]` with its `features.report` only when the server's `app.version` lists `terminal.new`, so an older server sees the old `{ events }` report.
- The server matches the target device to the app by `machine_id`, recorded by `machine.report` for the app and the primary or joined daemon. A target with no machine id, or an ssh device, has no matching app and uses the system terminal.
- The desktop client accepts asks on its live connection, runs the registered handler with a cancel signal, and answers `{}` or an error with a protocol error code.

### Desktop app handling

On `terminal.new`, the desktop main process creates the terminal through the same `runs:open-terminal` path cmd+T uses, with the command line passed to `openTerminalScript`. The script starts the login shell in the folder and sends the shell-quoted command line followed by Enter with `tmux send-keys`. The main process then sends `runs:requested-terminal` with the terminal key to the renderer and shows and focuses the window. The renderer calls `sessionOpened`, opens or focuses the terminal tab with `openSessionInPane`, and focuses the terminal pane.

## Scope and non-goals

| In | Out |
| --- | --- |
| Device Run card opens the app terminal tab, the device's terminal app, or (when neither is available) runs the approved command directly | Moving `maru device exec --interactive` out of the inline card |
| `terminal.new` method and `maru terminal new` CLI command | A shell or scripting path through `terminal.new` |
| The server-to-app `terminal.new` device request | Asking a client device for any other device request |
| `skills/maru/SKILL.md` guidance and Run card notes | Changes to ssh Workspaces locations |

## Security and approvals

A Full access bot opens a terminal directly, as `device.exec` does, except a command that sends to other people or publishes, shares, or invites. A lower-access bot opens a terminal only after the person approves the exact command line, and its approval card names the device, folder, and where the terminal opens. The binding is the approval row; the command is validated by the same no-shell-operators rule as a Run card and additionally refuses privilege-raising programs. The server sends `terminal.new` only to a connected client device on the target machine, only after the app advertised it, and over the app's paired connection. The desktop app runs the command in a normal login shell as the person; the command line is typed visibly in the new tab. The system terminal fallback runs the same argv in a temporary script removed when the tab starts. On a headless device the direct fallback runs the same validated argv non-interactively in the home folder for at most 60 seconds, refuses privilege-raising programs, and redacts and bounds the output the same way a maru Run card does before it reaches the card and the chat. The command line never appears in the server or desktop logs; the server audit row is redacted.

## Test plan

- Protocol: `terminal.new` method and device request schemas parse their samples and refuse bad shapes; `APP_DEVICE_REQUESTS` holds `terminal.new`; `settings-parity` finds the CLI command.
- Server: a connected app on the same machine receives `terminal.new` for a device Run card and `maru terminal new`; the system terminal is not started. With no app connected the system terminal starts with the folder and command, and no `terminal.new` is sent. A joined device without an app runs the fallback through the joined daemon. A device Run card on a headless primary or joined device runs the approved argv directly and locks the card with the real exit code and output, including a non-zero exit with redacted, bounded output and a refused privilege-raising command; the app and system terminal paths keep working on devices that have them. A client that did not advertise `terminal.new` gets the update-needed refusal and is sent no ask. `terminal.new` from a Full access bot opens directly without an approval card and writes the audit row, while a send command still asks; a lower-access bot creates a pending approval whose summary and detail show the device, folder, and terminal target (Maru Terminal tab or system terminal) and opens only after allow; deny and expiry do not open; shell operators, sudo, a bad folder, a client target, and a missing device are refused before approval. The CLI parser and output are covered.
- Desktop main: a `terminal.new` ask from the paired server calls the runs controller with the folder and command, sends `runs:requested-terminal` to the main window, and returns an error when the window or open fails. `openTerminalScript` with a command adds `send-keys` lines for the command line and Enter. The client advertises `terminal.new` only when the server lists the method and answers asks with results or coded errors.
- Desktop renderer: a device card for a machine with an online app says it opens in a Maru Terminal tab; one without says no app is connected and it opens in the system terminal. An incoming `runs:requested-terminal` key opens or focuses that terminal tab.
- `npm run ui:audit` states `run-card-device-app` and `run-card-device-os`.
