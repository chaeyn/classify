# 0022. Required tools setup (tmux)

- Status: accepted
- Milestone: M2 Desktop workspace
- Issue: #244
- Related: [0007](0007-one-line-installer.md), [0005](0005-background-runs.md), ADR [0008](../adr/0008-workspace-locations.md)

## Goal

After installing Maru, and again inside the desktop app, the user can see which host tools Runs and terminals need, install the missing ones with an explicit command, or copy that command. Detection and install recipes live in one shared catalog used by `scripts/install.sh` and the app.

## User stories

- I run the one-liner installer and, unless I pass `--no-deps`, a missing `tmux` is installed or I am told the exact command.
- On macOS, Maru uses Homebrew when it is present; when it is missing, the installer prints the Homebrew install one-liner and continues without installing Homebrew itself.
- On first launch (and later via Settings → Setup check) I see the tools Maru needs (tmux) for this computer and each configured runs location, with Install or Copy command for anything missing.
- When a run cannot start because `tmux` is missing, the UI links me to Setup check instead of a bare error.

## Scope

| In | Out |
|---|---|
| Shared catalog (id, why, level, detect, per-OS install) | Windows package installs |
| `install.sh` `--no-deps`, deps after app install, dry-run plan | Silent Homebrew bootstrap |
| Settings → Setup check + first-run open when required tools missing | Auto-sudo without a confirmation dialog in the app |
| Link from New run / New terminal missing-tmux copy to Setup check | Changing plain-pty terminal fallback |
| README / CONTRIBUTING notes | Gateway one-liner |

## Design

### Shared catalog

`apps/desktop/src/shared/required-tools.ts` is the source of truth:

| Tool | Level | Platforms | Detect |
|---|---|---|---|
| `tmux` | required | darwin, linux | `command -v tmux` |

Install recipes: Homebrew / apt / dnf / pacman / zypper for package tools; Agent CLIs (Claude Code, Codex, Copilot, Kiro, Auggie, Grok Build, Antigravity, Cursor, Qwen Code, OpenCode, Pi, DeepSeek Harness) are not part of the catalog. Settings → Models shows, per device, whether each engine's CLI is installed and signed in (from `agent.list`) with its install command.

_Updated 2026-12-01 (issue 1232): Claude Code and Cursor CLI rows removed from Setup check._ `install.sh` embeds the same package commands; a unit test fails if they drift from the catalog.

### Installer

_Updated 2026-12-04 (issue 1384): `install.sh` no longer installs host tools; see Background install below. The steps in this section describe the installer before that change._

After a successful app install (and in `--dry-run` as a plan only):

1. Skip entirely when `--no-deps`.
2. Detect missing required tools for this OS.
3. macOS: if `brew` exists, `brew install …` for missing packages; if not, print the Homebrew install one-liner and skip package installs.
4. Linux: pick apt / dnf / pacman / zypper; with a TTY ask before `sudo`; without TTY or sudo, print the exact command.
5. Idempotent: already-present tools are skipped.

### App Setup check

- Settings section **Setup check**.
- Snapshot: for local + each remote location, list catalog tools that apply, present/missing, and the install command for that host’s OS/package manager.
- **Install** opens a confirm dialog that shows the exact command, then runs it through the location’s existing `exec` (local or ssh) with a longer timeout.
- **Copy command** uses the runs clipboard helper.
- First window: if any local required tool is missing and the user has not dismissed Setup check, open Settings on that section once.
- The New terminal missing-tmux note includes an “Open Setup check” control. (New run, which had the same link, was removed on 2026-11-23.)

### Maru Server from Get started

The Get started step "Choose where Maru lives" (spec [0038](0038-main-device.md), First run) runs the same installer as the Maru Server row of Setup check, `install.sh --server --service`, on this computer or on an ssh host, from its own dialog. Before it installs, one probe script reads the OS, Node (24 or newer), npm, tmux (3.2 or newer), free space in the home folder (1 GB), whether Maru Server is installed, the port in its `config.json`, and on Linux whether the user lingers. A server that is already installed is not installed again. The pairing code comes from `maru device pair` on that computer, so the person types nothing. Setup check keeps its own Install Maru Server row.

### Background install

_Issue 1384._ `install.sh` installs the app (or the server) and finishes. It never waits on a package manager and never asks for sudo.

When `maru serve` starts in a real process, it installs what is missing, one tool at a time, without blocking the daemon:

| Tool | Platforms | Missing or different | Unattended install |
|---|---|---|---|
| tmux | macOS, Linux | `tmux -V` fails | macOS: `brew install tmux` when Homebrew exists. Linux: the package manager of the host as root, or with `sudo -n` when sudo needs no password. |
| cua-driver | macOS, without a bundled copy in Maru.app | `cua-driver --version` is not the pin in `apps/server/src/desktop/mac-pin.ts` | The installer files of the pinned release tag, each checked against its SHA-256 pin, run as `CUA_DRIVER_RS_VERSION=<pin> /bin/bash <temp>/install.sh` |

- On a Mac with the desktop app, the cua-driver bundled in `Maru.app` (spec [0058](0058-mac-server-helper-app.md#bundled-cua-driver)) is used instead: the row is `present` with `bundled: true`, or `failed` when that copy reports another release, and no installer runs.
- A pin change ships with a release, so the next daemon start sees a different version and reinstalls the pin. A Mac never keeps a cua-driver Maru does not speak.
- Anything that would prompt (no Homebrew, sudo with a password, no known package manager) is not run. Setup check shows the exact command, as before.
- Each tool ends as `present`, `installed`, `manual`, or `failed`. The daemon writes the states and, for a failure, a short reason to `<data dir>/deps/status.json` (exit code only, never installer output). Setup check reads that file with its existing probe, on this computer and on each ssh host, and shows "Installing …" and the failure reason with the command. The main device's row in Settings → Devices shows the cua-driver line through `computer.status.reason`. A joined Mac's row does not yet (its status travels as a device request with no reason field).
- Logs name the tool, the version, and the result (`deps-install`). They never carry installer output or anything from the screen.
- `install.sh --no-deps` writes `{"background":false}` to `<data dir>/deps/settings.json` before the service starts, which turns the whole background install off. A later plain install removes the file. `MARU_NO_DEPS=1` in the daemon's environment does the same. Only macOS Accessibility and Screen Recording for cua-driver stay a person's step, through Grant (spec [0057](0057-mac-computer-use-connector.md)).
- The background install never pipes a download into a shell. It fetches `install.sh`, `_install-rust.sh` and `_install-common.sh` from the pinned release tag (`cua-driver-rs-v<pin>`), not from cua.ai, whose copy changes with every release. It hashes each file against `CUA_DRIVER_INSTALLER` in `mac-pin.ts` and runs them from a temp folder only when all match. On a mismatch or a failed download it installs nothing, records the reason in `deps/status.json`, and Setup check shows it with the manual command `CUA_DRIVER_INSTALL`. A pin bump changes the version and the hashes together, and `mac-pin.test.ts` fails when the installer record names another release. The installer then fetches the release archive and checks it against the release's `SHA256SUMS` itself; Maru does not pin the archive (follow-up).

## Test plan

- Catalog unit tests (levels, platforms, command selection, detection parsing).
- `install.sh`: `sh -n`, shellcheck, `--dry-run` / `--no-deps` flag parsing and the settings file; sync test vs catalog.
- Background install: install on a Mac (brew, cua-driver), pin change, failure reporting, Linux without passwordless sudo, and the off switch (`apps/server/src/deps/background.test.ts`, `run.test.ts`).
- Setup check renderer tests (list + link from launch dialogs).
- `npm run check`.
