# 0045. Linux computer use

- Status: accepted (with the implementation PR)
- Date: 2026-11-25
- Issue: #849
- Related: spec [0003](0003-approvals-and-safety.md), spec [0028](0028-connectors.md), ADR [0017](../adr/0017-docker-desktop-on-devices.md)

## Goal

A bot operates a full Linux desktop inside a Docker container on a device the user picks. The user watches that desktop live in Maru and can take over, then hand control back. The default action layer is agent-desktop. Coordinate tools are only a fallback.

## User stories

- A bot opens LibreOffice Writer, writes a document, and saves it into its folder.
- The user watches the same desktop in a pane and takes over mid-task, then hands it back.
- Korean text is typed as precomposed Hangul syllables.
- Nothing on the host runs except Docker itself. The container has no host mounts except its home volume and one share folder.

## Scope

| In | Out |
| --- | --- |
| Image, lifecycle, MCP tools, live view, approval for outbound desktop actions | Visual model routing (#841) and image bytes on the agent wire (#838) |
| Screenshot bytes stored as media | A live OSWorld success rate from this environment |
| agent-desktop pinned inside the image | agent-desktop as an npm dependency of this repository |

## Coverage pre-check

This section is the check the issue requires before the rest of the design. It was read from the agent-desktop Linux documentation (last updated 2026-11-13), the changelog through 1.3.1, issue vercel-labs/agent-desktop#460, and LibreOffice accessibility documentation. It is not a live walk of GTK, Qt, Chromium, LibreOffice, or Electron inside `maru-desktop`. No success rate is claimed from a running image.

`images/classify-desktop/coverage.mjs` repeats the binary and environment checks when the image is running. It prints this same matrix. It does not invent a tree walk.

The pin is agent-desktop 1.3.1 (2026-11-13). Text commands accept `--stdin` since 1.2.0 (2026-11-05). Release 1.3.0 added `agent-desktop sandbox` for a macOS VM. This image does not use that sandbox. The changelog through 1.3.1 does not record a fix for issue #460.

| Family | Accessibility tree | Coordinate fallback |
| --- | --- | --- |
| GTK 3 and GTK 4 (Thunar, XFCE) | Yes, after the accessibility bus is up. Apps that start before the bus must be started again. | No for ordinary widgets. GTK 4 focus uses `focus-window`. Async popovers need a wait. Two clicks closer than about 250 ms on one GTK 4 button count as one. Deep unnamed groups use a compact or skeleton snapshot. A canvas inside a GTK app still falls back. |
| Qt | Yes when `QT_ACCESSIBILITY=1`. Action names differ from GTK (`Press` versus `click`). | No when the tree is present. Some Qt and libadwaita combo boxes need a headed session for `select`. Canvas Qt apps fall back. |
| Chromium | Yes with `--force-renderer-accessibility`. A bare session also needs `ACCESSIBILITY_ENABLED=1`, or `org.a11y.Status.IsEnabled` stays false and launch waits until timeout. | Web canvas with no tree. Also when `snapshot` times out while a Chromium-engine app is on the bus (issue #460, reported 2026-11-01 against 1.0.2, still open through 1.3.1). Raw D-Bus walks worked in that report. Window-manager presence was not the variable. |
| Electron | Yes without a separate accessibility flag. Use `--no-sandbox` when `chrome-sandbox` is not setuid. Dense apps use a skeleton snapshot first. | Native dialogs are not on the tree. The same #460 timeout applies. This image does not ship a sample Electron app. |
| LibreOffice | gtk3 is the accessible Linux variant: AT-SPI2 through ATK, with native GTK widgets for menus, dialogs, and toolbars. Writer paragraphs are on the tree when `SAL_USE_VCLPLUGIN=gtk3` and `GTK_MODULES` includes `gail:atk-bridge`. | Draw and Impress slide canvas, and formula or drawing areas that are custom-drawn. The gtk4 document body is not accessible, so the image installs `libreoffice-gtk3` and forces gtk3. Writer is not fallback-only. |

Session requirements from the same documents:

- X11 (`Xvfb` on display `:1`). Wayland pointer and window control fail, so the image does not start Wayland.
- A window manager. Without one, actions fail because the native window type cannot be proved. `xfwm4` is the window manager. GNOME Shell is not required.
- `dbus` session bus, `at-spi2-core`, and the AT-SPI registry.
- `agent-desktop status` should show accessibility granted and a non-empty `supported_surfaces` list (`window`, `sheet`, `alert`, `menu`) before a task.
- State directory `~/.agent-desktop` mode `700`. X11 keys need the XTEST extension, which `Xvfb` provides.
- Screenshots of the whole display fail under a compositing window manager. `xfwm4` is started without a compositor so a display capture can succeed. A covered window can still fail that capture.

Apps that need the coordinate fallback, from this pre-check:

- Chromium or Electron when `snapshot` times out (#460), and any web canvas with no tree.
- Electron native file dialogs.
- LibreOffice Draw, Impress canvas, and custom-drawn formula or drawing areas.
- Any Qt or GTK surface that is a canvas rather than widgets.

Everything else in the table stays on agent-desktop.

## Design

### Container

The image is `images/classify-desktop`. Ubuntu 24.04, `Xvfb`, XFCE (`xfwm4`, Thunar), `x11vnc` bound to localhost, noVNC via `websockify` on `127.0.0.1:6080`, `xdotool`, AT-SPI, Chromium launched with `--force-renderer-accessibility` and `--no-sandbox`, LibreOffice Writer with the gtk3 frontend, fonts-noto-cjk, and ibus-hangul. The user inside the image is `desktop` and is not root. If the apt `chromium` package is only a snap stub, the image build fails.

The host publishes `127.0.0.1:0:6080` only. No other port is published. Tool calls do not publish a port. The entrypoint listens on `127.0.0.1:47100` inside the container. The host reaches it with `docker exec -i <container> /opt/maru/desktop-call`, which posts the JSON body from stdin to that loopback port.

Environment forced by the entrypoint: `DISPLAY=:1`, `QT_ACCESSIBILITY=1`, `GTK_MODULES=gail:atk-bridge`, `ACCESSIBILITY_ENABLED=1`, `SAL_USE_VCLPLUGIN=gtk3`, `LANG=C.UTF-8`.

### Lifecycle

One container per bot. Names are `maru-desktop-<sanitized bot>` and the home volume is `maru-desktop-home-<sanitized bot>` mounted at `/home/desktop`. The only other mount is `<bot folder>/desktop-share` at `/home/desktop/share`. Limits: 2 GiB memory, 2 CPUs, 512 pids, `no-new-privileges`, a tmpfs on `/tmp`. Network is `bridge` by default and `none` when the user asks for restricted. There is no Docker socket and no `--privileged`.

`maru desktop start|stop|rm|ls` map to `desktop.start`, `desktop.stop`, `desktop.remove`, and `desktop.list`. Stop and idle stop keep the volume. Remove deletes the container and the session row and keeps the volume so a later start reuses the home. Idle default is 30 minutes from last use. A taken-over session is not idle-stopped. Sessions are a JSON file under the data directory (`desktop/sessions.json`), written by a temp file and rename.

### Tools

The bot sees an MCP connector from `plugins/desktop`. The command is `maru desktop mcp`. Tool names:

| Tool | Layer | Effect in the plugin |
| --- | --- | --- |
| `desktop_snapshot`, `desktop_act` | agent-desktop | read, write |
| `desktop_screenshot`, `desktop_click`, `desktop_drag`, `desktop_type`, `desktop_key`, `desktop_scroll` | xdotool and a display capture | read for the screenshot, write for the rest |
| `desktop_shell` | `sh -c` inside the container | write |
| `desktop_file_put`, `desktop_file_get` | `docker cp` between the bot folder and `/home/desktop` | write, read |
| `desktop_fallback` | counts only | read |

`desktop.call` is the daemon method. Its `name` is the tool without the `desktop_` prefix. Text, including Hangul, is JSON on the exec stdin. It is not a host process argument. agent-desktop receives typed text with `--stdin` inside the container.

Each coordinate-tool use increments a per-app counter stored on the session. `desktop_fallback` returns those counts.

Snapshots stay text on the bot's own model. A fallback screenshot is stored with the media store and returned as a media id plus a scale factor. Retention is the existing media grace (24 hours) for unreferenced media. This does not implement #841 or #838.

### Approval

Spec 0003 still lets ordinary delete and pay tools run. Desktop actions that send, pay, delete, or post outside are the exception. `classifyConnectorCall` upgrades a `desktop` connector call to effect `send` when the tool name and arguments match those words (and when `desktop_shell` runs `rm`). The existing ask path then stops the bot. The static plugin effect for `desktop_act` stays `write`, so an ordinary click does not ask.

A `desktop.call` from a bot caller that is outbound throws `confirmation_required` and does not run. Local callers (the CLI and the MCP process, after the loop has already asked) run the action. Take-over is separate: while the session is taken over, action tools return `paused: true` and do not run.

### Live view

The desktop pane is a browser pane whose ref starts with `desktop:`. It does not add a pane kind. The iframe loads noVNC through the daemon HTTP listener. The frame may run scripts and submit forms. It does not receive `allow-same-origin`, so it cannot read the Maru page. The WebSocket upgrade is handled in the existing upgrade listener, before the protocol socket. The container port is never published on `0.0.0.0`.

Each session has a view token, rotated on start, checked on every view request. The token is not one-time, because noVNC loads many assets. Paths that contain `..` are rejected. The proxy connects only to `127.0.0.1` and the stored port.

Take over and Hand back call `desktop.call` with `takeover` and `handback`. An ssh reach has no HTTP URL, so the pane says the stream is on the device.

### Korean text

`desktop_act` and `desktop_type` send precomposed syllables (U+AC00 through U+D7A3) on stdin. The image installs Noto CJK and ibus-hangul so a person who takes over can compose Hangul. The fallback does not put the text on the host `docker exec` argument list.

### Measurement

`desktop.call` name `record` stores `{ task, success, costUsd }` on the session. A small public subset of task ids is `libreoffice_writer_save`, `file_manager_open`, and `chromium_navigate`. The summary is a count, a success rate, and a mean cost. Zero tasks were measured in this environment. The recorder starts empty.

## Security

- No host mount other than the named home volume and the bot share folder.
- No Docker socket, no `--privileged`, no extra capabilities beyond the defaults Docker already gives a non-privileged container, and `no-new-privileges`.
- Published ports bind `127.0.0.1` only.
- `desktop_shell` runs inside the container. The host does not pass the command through a host shell.
- File paths must stay inside the bot folder on the host and under `/home/desktop` in the container. Newlines in paths are rejected.
- Outbound send, pay, delete, and post stop for approval as described above.
- Screenshots follow media retention.

## Test plan

- Pure tests for container arguments: loopback publish, two mounts, no socket, no privileged flag, typed text only on stdin.
- Lifecycle tests with an injected command runner: start, idle stop, keep the volume on remove, skip idle stop while taken over.
- Outbound classification, Hangul stdin, fallback counts, screenshot media id, OSWorld summary math on synthetic rows, view-path rejection of `..`.
- Plugin seed on daemon start.
- Desktop pane renders Take over and Hand back.

A live LibreOffice save, a live take-over against a real container, and a live OSWorld rate are not part of the unit suite.

## Open questions

- The apt `chromium` package on Ubuntu 24.04 may be a snap stub. The Dockerfile fails closed when it is. A later change can switch that arch to a real Chromium build without changing the tool surface.
- arm64 image builds need QEMU on the amd64 CI runner. The workflow requests both platforms.
- A live success rate on the OSWorld subset is still unmeasured.
