# 0046. Mac computer use

- Status: accepted (with the implementation PR)
- Date: 2026-11-25
- Issue: #892, #961 (a Mac that is not the primary, and `desktop_task`)
- Related: spec [0045](0045-linux-computer-use.md), spec [0003](0003-approvals-and-safety.md), spec [0028](0028-connectors.md), ADR [0017](../adr/0017-docker-desktop-on-devices.md). #849 and #850 are the Linux desktop and the previous Mac bridge. This spec replaces the Mac backend from #850. It does not change the Linux image.

## Goal

On a Mac, a bot operates apps with the same tool names as the Linux desktop. The default backend is the cua-driver CLI, pinned to 0.62.1. Aside is a per-device choice, off by default. When Aside is chosen, every shared desktop tool goes to Aside's MCP server and must confirm no-history mode before any page text is returned. Switching the choice back restores cua-driver.

## User stories

- With no setting, a bot renames a file in Finder and fills a native form through cua-driver.
- The same bot, after that Mac chooses Aside, runs the same tool names through Aside and leaves no browsing record.
- Switching the choice back to cua-driver sends the next action to cua-driver again.
- The person sees, per Mac, whether cua-driver and Aside are usable, and the fix when one is not.
- `maru agent ls` lists cua-driver and Aside when those CLIs are installed. They are not conversation workers.
- A bot running on the home server starts the desktop on the person's Mac and drives apps and the browser there, including a plain-language task handed to Aside.

## Scope

| In | Out |
| --- | --- |
| Host bridge for the shared desktop tools on macOS | A new client method, or a change to the Linux image |
| Device choice `cua-driver` (default) or `aside` | cua-driver or Aside as an npm dependency |
| Permission check and the in-app grant step | `cua-driver mcp` as the action transport (the action path is the CLI) |
| Approval for send, pay, delete, and post, shared with Linux | A clipboard tool |

## Coverage pre-check

This section records the interface check done on 2026-11-25 before the bridge was built. It is not a live walk of Finder, a native form, or an Aside history list.

### cua-driver

Read from the [cua-driver installation guide](https://cua.ai/docs/cua-driver/guide/installation), the [MCP tools reference](https://cua.ai/docs/cua-driver/reference/mcp-tools), and the [trycua/cua](https://github.com/trycua/cua) releases (fetched 2026-11-25). The pin is cua-driver 0.62.1, release `cua-driver-rs-v0.62.1` (published 2026-11-24). GitHub marks `cua-driver-rs-v*` tags as prerelease so the monorepo latest pointer does not move. The installer still treats a plain semver as a stable pin.

Facts used by the bridge:

- Install on a Mac with the upstream script. The pin is the env var on that one command: `CUA_DRIVER_RS_VERSION=0.62.1 /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"`. The installer places `CuaDriver.app` in `/Applications` and links `cua-driver` onto the user path. The bundle id keeps Accessibility and Screen Recording grants across upgrades. macOS 14 or newer.
- `cua-driver --version` prints a line such as `cua-driver 0.62.1`. `data.version` in JSON is the release. A top-level envelope `version` is not the release. Any other release is refused, and the action does not run.
- The action transport is `cua-driver call <tool>`. The JSON arguments are the stdin body, not process arguments, so typed text is not an argv entry. Stdout is one JSON value. This repository does not add the `@trycua/cua-driver` package.
- `cua-driver mcp` is the harness transport in the upstream docs. It proxies to `CuaDriver.app` so the grants stay on the app. This bridge does not use it for actions. A one-shot `call` is what a fake CLI can answer, and it is the same tool contract.
- A session label is not sticky across processes. Every call repeats `session` with the public label `maru` (not a hostname and not a bot id) so an element token from one call still works on the next.
- An app snapshot is three calls: `list_apps`, then `list_windows` for that pid, then `get_window_state` with `pid`, `window_id`, and `include_screenshot`. A desktop snapshot or screenshot uses `get_desktop_state`. Action tools take `element_token`. They do not take `element_index` or `snapshot_id`.
- Coordinate actions use `target` `{ "kind": "desktop", "display_id": "primary" }` and `delivery_mode` `foreground`. A ref action uses `delivery_mode` `background`.
- `click`, `double_click`, `right_click`, `drag` (`from_x`, `from_y`, `to_x`, `to_y`), `scroll` (`direction`, `amount`), `type_text`, `press_key`, `hotkey` (`keys`), and `set_value` are the action tools this bridge calls.
- `cua-driver permissions status --json` is read-only. The published examples do not fix one JSON shape, so the parser accepts a nested `permissions` object, the same fields at the top level, the strings `granted`, `denied`, `not_required`, and `unknown`, and booleans (`true` granted, `false` denied). Anything else is `unknown`.
- `cua-driver permissions grant` launches `CuaDriver.app` so the prompts belong to the app. The person then allows Accessibility and Screen Recording under System Settings, Privacy & Security. The bridge does not toggle those boxes itself.

### Aside

Official pages, fetched 2026-11-25:

- [Developers](https://docs.aside.com/help/developers). The CLI is installed with the upstream script (`aside --version`). The MCP server is `aside mcp` over stdio. A client config is command `aside` and args `["mcp"]`. CLI sessions are removed about 15 minutes after they finish and do not appear in the browser chat list. Keeping them is an explicit `aside settings save-sessions true`. The exception is `aside mcp --computer-use`, which always keeps one task on the chat list per server. This bridge does not run `save-sessions` and does not pass `--computer-use`.
- [Tasks](https://docs.aside.com/help/tasks). Incognito mode runs a task without normal browser profile state, so it does not keep a normal browsing-history entry. The public name of this mode is Incognito. The help pages do not document a flag named `--no-history`.
- [Troubleshooting](https://docs.aside.com/help/troubleshooting). Computer Use is off until the person turns it on in Aside, and it needs Accessibility and Screen Recording for the Aside app. Tasks that run in the cloud or by remote control cannot use Computer Use.
- [Privacy](https://docs.aside.com/help/privacy). Deleting history by hand is a separate user action. It is not how this bridge avoids a record.

The official pages do not publish an MCP tool list or a JSON schema. A third-party skill dump, [lidge-jun/aside-skill](https://github.com/lidge-jun/aside-skill) (read 2026-11-25), names `exec`, `repl`, and often `memory_search` on `aside mcp`. `repl` matches the official `aside repl` script surface. `exec` hands a prompt to Aside's agent and is not this bridge. The same notes describe a `chrome` global inside `repl`. That global is not in the official help page.

No-history in this spec, given those sources:

- Do not invent `--no-history`, `--computer-use`, or `save-sessions` on this bridge.
- Start the existing MCP client against `{ transport: "stdio", command: "aside", args: ["mcp"], cwd: null }`. One session per bot keeps the child alive between calls.
- `listTools`, then pick a tool whose name is the Maru call (`snapshot`, `act`, `click`, `drag`, `scroll`, `type`, `key`, `screenshot`). Pass the checked fields plus `incognito: true`.
- If that name is missing, use `repl` only for a browser task (a url, or an app that is a browser). The script argument is the schema string field `code`, `script`, `source`, `input`, or the only required string, otherwise `code`. The script calls `chrome.windows.create({ incognito: true, url })`, acts, prints one JSON line whose `history` is `incognito`, and closes the tab. Values are JSON-stringified into the script.
- If the schema lists properties, omits `incognito`, and sets `additionalProperties` to false, the call is refused. The bridge will not send a tool that cannot record the no-history flag.
- The result must contain `history: "incognito"` before any page text is returned. Other stdout is dropped. A native app such as Finder, when the server has no same-named tool and only `repl`, is refused. It does not fall through to cua-driver while the choice is Aside.
- If `aside --version` fails, the text is `Aside is not installed.` If `listTools` fails, the text is `Aside MCP did not start. Install Aside and run aside mcp.`

The `chrome` global is the third-party interface above. If a future Aside CLI removes it, the `repl` path fails closed and does not open a normal window.

## Design

### Routing

The device choice is the whole backend. `cua-driver` is the default. `aside` sends every supported tool to Aside, including Finder. There is no browser-only split.

`url`, when present, must be `http`, `https`, or omitted (`about:blank` for a browser script). Other schemes are refused on both backends. On the cua-driver path a url is not opened by this bridge. The desktop action still runs. Aside receives the url on its tool arguments, or inside the `repl` script.

`desktop_shell`, `desktop_file_put`, and `desktop_file_get` are refused on a Mac. They are not run on the host. `desktop_shell` stays inside the Linux container (spec 0045).

### Session

A Mac session is a row in `desktop/sessions.json` with `backend: "mac"`. Older rows omit `backend` and stay Linux. The container field is a label `mac-desktop-<bot>`, not a Docker container. `viewPort` is 0 and `viewPath` is null, because this host session has no noVNC stream.

Start on a darwin daemon writes that row and does not call Docker. Stop, remove, and idle stop of a `mac` row do not call Docker. Idle stop still applies. Take over and hand back are the same fields as Linux.

The daemon learns its platform from the process. Tests pass a platform on the desktop context. A linux daemon keeps the Docker start path.

### Tools

Tool names stay the ones in spec 0045. `desktop.call` is still the daemon method. Its `name` is the tool without the `desktop_` prefix. Host tools `mac_status`, `mac_setting`, and `mac_guide` run before a session lookup and only on a darwin daemon.

| Call | cua-driver |
| --- | --- |
| snapshot, no app | `call get_desktop_state` with `include_screenshot` false |
| snapshot, app | `list_apps`, `list_windows`, `get_window_state` with `include_screenshot` false |
| screenshot, no app | `call get_desktop_state` with `include_screenshot` true |
| screenshot, app | the same lookup with `include_screenshot` true |
| click, drag, scroll at coordinates | `click`, `drag`, or `scroll` on the desktop target, foreground |
| type | `type_text` with the text in the stdin JSON |
| key, or act press | `press_key`, or `hotkey` when the combo contains `+` |
| act by ref | `element_token` (a leading `@` is removed). click, double_click, right_click, type_text, set_value, or scroll |

Scroll maps the sign of `dy` to `up` or `down` and uses the absolute value as `amount`. A ref scroll uses direction `down` and amount `3`. `clear` is `set_value` with an empty value. `set-value` and `select` are `set_value`. `focus`, `toggle`, `check`, `uncheck`, `expand`, and `collapse` are `click`.

The bridge checks `cua-driver --version` before a cua-driver action. A missing binary or a release other than 0.62.1 returns the install line and does not run the action.

An app name that is not a short display name is refused before any process starts. A missing app says `No running app matches <name>.` A missing window says `<name> has no window.`

### A Mac that is not the primary

When the primary is a home server, a bot there still operates the person's Mac. The Mac runs `maru serve --join` (spec [0027](0027-classify-server.md) §2.9).

- **Start.** `desktop.start { bot, device }` with the id of a joined device that is not revoked stores a session with `backend: "remote"` on the primary and starts nothing there: no container and no Docker call. The container field is the label `remote-desktop-<bot>`, `viewPort` is 0, and `viewPath` is null. `maru desktop start <bot> --device <id or name>` is the command. `--no-device` starts the desktop on the machine the server is running on. A later start without `device` keeps the device. A device that is offline refuses the start with the offline sentence of spec 0027. A bot with a desktop running on the primary must stop it first (`conflict`). A `device` that is not a joined device keeps the old meaning, a label on a local session.
- **Call.** `desktop.call` on a remote session checks the pause and the approval on the primary, then asks the device with the device request `desktop.call { bot, name, arguments }`. The device accepts only the action tools (snapshot, act, screenshot, click, drag, type, key, scroll, shell, file_put, file_get, task). It opens its own session for the bot on the first action, the host session on a Mac, and runs the action with that Mac's backend choice. It answers `{ ok, text, image }`. A screenshot travels back as base64 parts of at most 512 KiB and is stored in the primary's media store. The device stores no picture. One action waits 60 seconds for the device, and a task waits ten minutes. The sessions lock is not held while the device works.
- **Stop.** Stop and remove on the primary change the stored session, then ask the device `desktop.stop { bot, remove }`. A device that does not answer keeps its session until it is asked again. Idle stop on the primary marks the session stopped and asks the device the same `desktop.stop`.
- **Offline.** A call to a device with no connection fails `unavailable` with "device <name> is offline. Maru must be running on it. …". Nothing falls back to the primary's own desktop.
- **Bots.** A bot's turn may call `desktop.list`, `desktop.start`, `desktop.stop`, and `desktop.call`. The approval of `desktopCallEffect` still applies.

### desktop_task

`desktop_task { bot, task, url? }` hands a browser task in plain words to Aside's own agent on the Mac and returns its report. `desktop.call` names it `task`, and `maru desktop task <bot> [--url <url>] <task>` is the command.

- It works with either backend choice, because it is an explicit hand-off to Aside and not one of the shared tools. It needs a Mac session, on the primary or on a joined device. On a Linux desktop it answers with the advice to start the desktop on a Mac.
- The task is 1 to 8,000 characters. `url`, when present, must be `http` or `https`, and is appended to the prompt as "Start at <url>".
- The bridge checks `aside --version`, lists the tools of `aside mcp`, and calls the first of `exec`, `task`, or `run_task`. The prompt goes in the schema's string field `prompt`, `task`, `input`, `message`, or `query`, otherwise the only required string, otherwise `prompt`. Process arguments stay `mcp`.
- The report is the text of the MCP result, with secrets masked like device output (spec 0027 §2.9) and cut at 20,000 characters. A result marked as an error is `ok: false`.
- This tool does not claim no-history mode. The task runs in the person's signed-in browser, which is its purpose.
- Approval: a task whose words include send, post, pay, delete, publish, share, invite, buy, or purchase is a `send` effect. A bot's call stops with `confirmation_required`, or waits for approval on the connector path, before anything reaches the Mac. A password or a one-time code is typed by the person in the interactive terminal of `device.exec` (spec 0027). It is not a field of `desktop_task` and it is not collected in the chat. The `maru` skill tells a bot to do this Mac work itself.

### Aside setting

The choice lives in `desktop/mac.json` as `{ "backend": "cua-driver" }` or `{ "backend": "aside" }`, written by a temp file and rename, mode `0600`. A missing file means `cua-driver`. An older file `{ "aside": true }` is read as `aside`, and `{ "aside": false }` is read as `cua-driver`. Writes always store `backend`. `mac_setting` accepts `backend`, and still accepts `aside` true or false so one app update does not drop the saved choice. The response line is `{ "backend": "cua-driver" }` or `{ "backend": "aside" }`.

`mac_status`, `mac_setting`, and `mac_guide` are handled before a session lookup. The bot id is ignored for those names. They are available on a darwin daemon.

`maru agent ls` shows cua-driver when `cua-driver --version` exits 0, and Aside when `aside --version` exits 0. The stored version is that first output line, even when it is not the pin. The probe is not a worker engine. A missing binary is absent from the list and does not drop the other CLI or the worker engines. The agent report has no reason field. This spec does not add one. Why a backend cannot be used, and the fix, are fields on `mac_status`, which the app already reads.

`mac_status` is one JSON line plus the permission lines. The JSON is:

```json
{
  "backend": "cua-driver",
  "cuaDriver": { "installed": true, "version": "0.62.1", "pinned": true, "reason": null },
  "permissions": { "accessibility": "granted", "screenRecording": "denied" },
  "aside": { "installed": false, "version": null, "reason": "Aside is not installed." },
  "install": "CUA_DRIVER_RS_VERSION=0.62.1 /bin/bash -c \"$(curl -fsSL https://cua.ai/driver/install.sh)\""
}
```

`cuaDriver.reason` is the install sentence when the binary is missing or not pinned. It does not lead with the grant command in that case. When the pin matches and Accessibility or Screen Recording is denied, the reason is the grant sentence. `aside.reason` is `Aside is not installed.` when `aside --version` fails, and null otherwise. Clipboard text and other status fields are not copied into the JSON or the following lines.

### Permissions in the app

On a darwin desktop build, Settings has a Computer use section. It offers two choices, cua-driver (default) and Aside (no history). It shows the pinned cua-driver release or the install line, Accessibility, Screen Recording, and a button that runs `cua-driver permissions grant`. When cua-driver is missing or unpinned, the section shows the install sentence. When a permission is denied, it shows the grant sentence: run `cua-driver permissions grant`, then allow Maru Server (or CuaDriver, for a cua-driver installed on its own) in System Settings, Privacy & Security. With the cua-driver bundled in Maru.app, the server runs it embedded and Grant asks under Maru Server (spec [0058](0058-mac-server-helper-app.md#bundled-cua-driver)). When Aside is not installed, the Aside choice is disabled and the row says Aside is not installed. The cua-driver choice stays enabled so the person can switch back. When the server is not connected the section says to connect to this Mac's Maru server. Since #2195 the Settings section is removed for now; the server, CLI, and app bridge code stay.

### Screenshots and private text

A screenshot's base64 is stored with the media store, same as Linux, and the bot sees a scale line plus a media id. The bytes are not the tool text. Image fields (`screenshot_png_b64`, `screenshot_base64`, `image_base64`, `imageBase64`, `png_base64`, `screenshot`, and a long base64 `data`) are lifted onto the media path and stripped from the text. Snapshot text is the tree (`tree_markdown`, then `tree`, then `markdown`, otherwise one line per element of `element_token`, role, and label). When the reply has a `snapshot_id`, each tree row's `[N]` becomes its token `[<snapshot_id>:N]`. That text is returned to the bot and is not written to the daemon log. There is no clipboard tool. Status parsing keeps permission states only.

### Approval

`desktopCallEffect` is unchanged. A bot caller whose action would send, pay, delete, or post still throws `confirmation_required` and does not run. That includes the Mac path, because the check happens before the bridge.

## Security

- cua-driver and Aside are spawned with `shell: false`. User text is not a host shell string.
- cua-driver text sits in the stdin JSON. The process arguments are `call` and the tool name.
- Aside MCP process arguments stay `mcp`. Text is a JSON-RPC argument on that child's stdin. A `repl` script JSON-stringifies values.
- Coordinate numbers, key combos, app names, and refs are checked before they are placed in a payload.
- A Mac session never receives Docker arguments.
- While the choice is Aside, a failed no-history check does not fall through to cua-driver or to a normal window.
- Outbound send, pay, delete, and post stop for approval.
- Screenshots follow the existing media grace (24 hours) for unreferenced media.

## Test plan

- Pure tests for the cua-driver payload: Finder snapshot is an app lookup, Hangul is inside the stdin JSON and not in argv, coordinate click, drag, and scroll use the desktop target, and a negative `dy` scrolls up.
- Aside selection plans every supported tool, including Finder, as Aside. A `repl` fallback script contains `incognito: true` and the url, and the MCP args are `mcp` with no `--computer-use` and no `save-sessions`. Finder with only `repl` is refused.
- Shell and file copy are refused and do not spawn.
- A missing binary or a release other than 0.62.1 does not run the action and returns the install line.
- Screenshot text has no base64. The media id is stored.
- A bot caller with text `pay` throws `confirmation_required` and does not spawn.
- Status text drops clipboard and other non-permission fields. A missing binary does not lead with the grant command. A denied permission names `cua-driver permissions grant`.
- The setting file defaults to `cua-driver`, migrates `{ "aside": true }`, and round-trips. Switching back to `cua-driver` does not call the MCP client on the next snapshot.
- Stop, remove, and idle of a Mac session do not call Docker.
- The settings section renders cua-driver selected, disables Aside when it is missing, keeps cua-driver selectable, shows the install line, and asks for a connection when the server is down.
- A server-hosted bot's snapshot runs on the joined Mac's fake cua-driver, and `desktop_task` runs on that Mac's fake Aside MCP. A task that pays is refused before the Mac is asked. A secret piped into a command on that Mac is absent from the result, the audit row, the daemon log, and the conversation.

- Two daemons, a Linux primary and a joined daemon that stands for a Mac with a fake cua-driver and a fake Aside MCP: a start stores a remote session and runs nothing, snapshot and type reach cua-driver on the Mac, a screenshot is stored on the primary, a task reaches Aside's `exec` with the prompt and the start page, a bot's task that would publish stops before the Mac, an offline Mac is named, and a stop reaches the Mac's session.
- Task planning: an empty or long task and a non-web url are refused, the tool and its prompt field are chosen from the schema, and the report is masked.

Tests use fakes only. They do not run a cua-driver or Aside binary installed on the machine. A live Finder rename, a live native form, and a live Aside history check are not part of the unit suite.

## Open questions

- The permissions JSON shape is not fixed upstream. The parser accepts the shapes in the coverage check and treats the rest as unknown.
- Aside's official MCP tool schema is unpublished. Same-named tools are preferred. `repl` plus the third-party `chrome` global is the fallback, and it fails closed if that global disappears.
- `maru agent ls` cannot say why a CLI is unusable, because the agent report has no reason field. The app status line carries that reason.
- A live success walk on a Mac is still unmeasured here.
