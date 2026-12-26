# 0057. Mac computer use as a connector

- Status: accepted (with the implementation PR)
- Date: 2026-12-03
- Issue: #1305
- Related: spec [0046](0046-mac-computer-use.md) (cua-driver pin, permission parsing), spec [0054](0054-iphone.md) (a connector routed to a joined device), spec [0028](0028-connectors.md), spec [0048](0048-joint-update.md) (feature lists).

## Goal

A bot drives the apps on a Mac with cua-driver by default, with no setup in chat. It opens an app, reads a window, clicks and types, and saves a screenshot of one window. The person's only step is one **Grant** in Settings → Devices.

## User stories

- A person joins a Mac that has cua-driver. Maru adds a `mac/<name>` connection for it without being asked.
- Settings → Devices shows, for that Mac, the cua-driver release, Accessibility, and Screen Recording, and a **Grant** link while a permission is off.
- A bot opens Maru on that Mac, clicks a sidebar item, and gets a PNG of the Maru window, with no terminal step.
- The person is typing on the Mac. The bot is told so before it acts, and asks first.

## Scope

| In | Out |
| --- | --- |
| A catalog connector `mac`, routed to a Mac like the iPhone connector | Changing the `desktop_*` tools or the Aside backend (spec 0046) |
| Seeding that connector when a device reports cua-driver | Installing cua-driver for the person |
| `computer.status`, `computer.grant`, `computer.call` device requests | Whole-screen screenshots |
| `computer.status` and `computer.grant` methods, with `maru computer status` and `maru computer grant` | An "in use" badge in the app while a bot acts (follow-up) |

## Design

### Data

The device request `computer.status` answers:

```json
{ "installed": true, "version": "0.62.1", "pinned": true, "accessibility": "granted", "screenRecording": "denied", "idleSeconds": 12 }
```

The method `computer.status { device }` answers the same fields except `idleSeconds`, plus `device` and `reason` (the install sentence, the grant sentence, or null). `computer.grant { device, key }` and the device request `computer.grant {}` answer `{ ok, text }`. `computer.call { tool, arguments? }` answers `{ ok, text, image }`, where `image` is `image/png` or null and a picture travels as base64 parts of at most 699,052 characters.

### Tools

| Tool | cua-driver | Effect |
| --- | --- | --- |
| `mac_list_apps` | `call list_apps` | read |
| `mac_open_app { app }` | `open -a <app>` (no shell) | write |
| `mac_list_windows { pid }` | `call list_windows` | read |
| `mac_get_window_state { pid, window_id }` | `call get_window_state`, `include_screenshot` false | read |
| `mac_screenshot { pid, window_id }` | `call get_window_state`, `include_screenshot` true | read |
| `mac_click` | `call click` with `element_token` and the last read's `ui_tree_revision` (background), or `x`, `y` on the desktop target (foreground) | write |
| `mac_type_text { text }` | `call type_text`, into an element by `element_token` and `ui_tree_revision`, or the focused field | write |
| `mac_hotkey { keys }` | `call press_key` for one key, `call hotkey` for more. A punctuation key goes as its character (`=`, `-`, `,`, `.`, `/`, `;`, `'`, `[`, `]`, `\`, `` ` ``), and its name (`equal`, `minus`, `comma`, `period`, `slash`, and so on) is mapped to that character | write |

Every call repeats `session: "maru"`. JSON goes on stdin; argv is only `call` and the tool name. App names, tokens, and key names are checked against fixed patterns before any process starts.

cua-driver 0.62.1 takes only `element_token` and refuses `element_index` as an unknown argument. A call that passes `element_index` is refused before cua-driver runs with "Use element_token from mac_get_window_state." `get_window_state` returns `tree_markdown` with rows such as `- [14] AXButton (7)`, a `snapshot_id` such as `s000000a1`, and a `ui_tree_revision`. The token of row 14 is `s000000a1:14`, so Maru rewrites each row's `[14]` to `[s000000a1:14]` before the bot sees it. The device keeps the last `ui_tree_revision` of each window and sends it with an element click or type, so cua-driver refuses an action on a window that changed since the read.

A live window can retire a token between the read and the click. cua-driver 0.62.1 refuses `stale_element_token` when a newer read of the window replaced the snapshot, or when the retained element no longer shows the role, title, description, and identifier that the read printed (`observed_identity_is_current`). A web view that re-renders, such as the Maru window while a bot runs, does the second. On that refusal the device re-reads the window once with the same `session`, `pid`, and `window_id`, and retries the click or type once with the new token, only when exactly one row of the new read has the same role chain above it, the same role, and the same title, description, or `id=`, and exactly one row of the old read had it too. A row with none of those, a row that is gone, renamed, moved under another role, or one of several alike is not retried: the bot gets the refusal. The device keeps the parsed rows of the last four reads of each window, so a token from a read before a screenshot still finds its row.

A refused call answers with cua-driver's own reason: `refusal`, `error`, or the reply itself, read for `message`, `detail`, `error`, `reason`, or `hint`, prefixed with `code`, followed by `suggestion`, and cut at 600 characters. A reply with a top-level `code` and a `hint` or `suggestion` counts as refused even at exit 0. When `next_call.tool` names a tool, the text ends with `Next: call mac_<tool>.`, so a closed window answers `window_id_not_found` and sends the bot back to `mac_list_windows`. Plain stdout or stderr is used when the reply is not JSON. "cua-driver failed" is left only when there is no text at all. The replies in `apps/server/src/computer/fixtures/cua-driver-0.62.1/` are built from the 0.62.1 source the refusal reported in #1383, and the closed-window reply reported in #1417.

### Approval

`write` tools are allowed in full mode, which is every bot's mode today (`resolveMode`). `mac_hotkey` with Return or Enter, and `mac_type_text` whose text says send, post, pay, delete, publish, buy, or purchase, are a `send` effect and always ask.

### Routing

`withMacComputer` wraps the MCP client the same way `withIphoneDevice` does. A connection of the `mac` connector names its Mac in the plain field `host`. When that device is the primary, the primary's own `MacComputer` runs the call (only on darwin). Otherwise the primary asks the joined device. `listTools` answers the fixed tool list without asking the Mac, so a connection is usable as soon as it is added, and problems surface on the call:

- cua-driver missing or not 0.62.1: the install sentence from spec 0046.
- Accessibility or Screen Recording not allowed: "… is not allowed for <process>. Open Maru Settings > Devices and press Grant for this Mac, then allow <process> in System Settings > Privacy & Security." When `check_permissions` reports `source`, `<process>` names the actual responsible process (`Maru Server`, `CuaDriver`, or another host process with a reminder to run `maru service install`); without `source` it names `cua-driver` and `Maru Server (or CuaDriver, for a cua-driver installed on its own)`. With the cua-driver bundled in Maru.app, status reads `check_permissions` from the embedded daemon and restarts it automatically after a grant, and Grant asks under Maru Server (spec [0058](0058-mac-server-helper-app.md#bundled-cua-driver)).
- The Mac offline: "<name> is offline. Open Maru on <name> or wake it, then try again."
- A Mac on an older Maru: the feature-missing sentence of spec 0048.

### Default connection

After `agent.report` from a joined device, or the primary's own detection, includes `cua-driver`, the primary installs the shipped `mac` catalog plugin when it is missing and adds the connection `mac-<device>` labelled from the device name, with `host` set to the device id, then tests it. A settings flag `computer.seeded.<device>` makes this happen once, so a connection the person removed is not added again. When a joined Mac rejoins under the same `machine_id`, `machine.report` rebinds the existing `mac` connection from the revoked joined device id to the new device id, marks `computer.seeded.<device>`, and removes any stale duplicate `mac` connections for that machine instead of adding numbered copies. Only a Mac reports `cua-driver`: detection skips it on any other platform, so a Linux host with a `cua-driver` binary gets no `mac` connection.

### In use

Before each call the Mac reads `HIDIdleTime` from `ioreg -c IOHIDSystem`. When the last input was less than 30 seconds ago and more than 2 seconds after the bot's own last action, the person is using the Mac. Read tools still run and start their text with "The person used this Mac N seconds ago. Reading is allowed. Before mac_open_app, mac_click, mac_type_text, mac_hotkey, ask them, then pass in_use_ok: true." Read tools have no `in_use_ok`. Write tools stop with "The person used this Mac N seconds ago. Ask them before you act, then call this tool again with in_use_ok: true." and do nothing until the bot passes `in_use_ok: true`.

Every argument a tool's result names is in that tool's schema, or in the schema of the tool the sentence names. cua-driver 0.62.1 ends a cut tree with "Pass a larger max_elements, or query/max_depth to reach the rest.", so `mac_get_window_state` takes `query` (1 to 200 characters), `max_elements` (1 to 20000), and `max_depth` (1 to 200) and passes them to `get_window_state` unchanged. A test reads every in-use sentence, every refusal, and a cut tree, and fails on an argument the tool would reject.

### App

Settings → Devices adds a computer-use line to an online main or joined device whose `computer.status` says cua-driver is installed. The line shows the release and both permissions; **Grant** runs `computer.grant` and then reads the status again, and returning focus to the Maru window while a permission is still missing re-checks automatically. A server that does not list `computer.status` is not asked, and a device on an older Maru shows nothing, because neither can say whether that computer has cua-driver.

### Skill

The plugin ships the `mac` skill: list apps, open the app, list windows, read the window, act by element index, read again, window-only screenshots, the in-use rule, and what to tell the person for each failure.

## Security

- Processes are spawned with `shell: false`. Typed text is only in stdin JSON.
- A screenshot is one window. There is no whole-screen tool on this connector.
- When `get_window_state` answers without `screenshot_png_b64`, `mac_screenshot` reports cua-driver's `screenshot_error` (code, reason, suggestion). With no reason in the reply it names the reply's size and field names, never its contents. An image sent as an MCP `image` content block is read too.
- Read text is not written to the daemon log.
- The bot cannot call `computer.status` or `computer.grant`; they are app and CLI methods.

## Test plan

- Fake cua-driver: open, list, read, click by index, Hangul text kept out of argv, window screenshot in parts, missing or other release, denied permission, in-use stop and `in_use_ok`, a non-Mac runs nothing, malformed arguments run nothing.
- Hints: every argument named in an in-use sentence, a refusal, or a cut tree is accepted by the tool that returned it or by a tool the sentence names. `query`, `max_elements`, and `max_depth` reach `get_window_state`.
- Effects: Return and sending text ask, a click is allowed.
- Seeding: once per device, not again after removal, connection connected.
- Routing: a joined Mac through device requests, an offline Mac, a Mac on an older Maru, the primary Mac.
- App: the line and Grant, Check again, an older server not asked, no line without cua-driver. The main service names an older server.
- ui:audit: `settings-devices-computer` and `settings-devices-computer-ready`.

## Open questions

- A live run on a Mac with cua-driver 0.62.1 is not measured here: click and type by `element_token`, the `HIDIdleTime` reading while cua-driver acts, and `open -a Maru`.
- The app does not yet show that a bot is using the computer while it acts.
