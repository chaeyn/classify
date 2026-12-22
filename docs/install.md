# Install Classify

This guide installs the Classify desktop app on your Mac and Classify Server on your Mac or on another computer you reach with ssh. It takes about 5 minutes.

Using an AI coding agent? Give it the repository link and ask it to install Classify. It follows [INSTALL_FOR_AGENTS.md](../INSTALL_FOR_AGENTS.md), which has the same steps with a check after each one.

## What you need

- A Mac with Apple Silicon (M1 or newer). The desktop app is built for macOS arm64 only.
- For a server on Linux: Node 24 or newer with npm, `make`, `python3`, a C++ compiler, and 1 GB of free disk. Classify installs tmux 3.2 or newer in the background. On a Mac the app brings Classify Server and its Node.

## 1. Install the app

```sh
curl -fsSL https://classify.chaeyn.com/install.sh | sh
```

The installer reads the stable feed at `https://releases.classify.chaeyn.com/desktop/0/latest/`, downloads the app zip it names, checks its SHA-512, and copies `Classify.app` into `/Applications`. Add `--dry-run` (after `sh -s --`) to see the plan without installing. `MARU_CHANNEL=beta` installs the Beta line instead. You need no Node, npm, or Homebrew: Classify installs tmux itself in the background.

Prefer to download it yourself? Get the stable DMG from the [latest release](https://github.com/chaeyn/classify/releases/latest).

## 2. Install Classify Server

Classify Server holds your bots and conversations and keeps working while the app is closed. Pick one place.

**This Mac.** Nothing to install: the app installs and runs Classify Server on this Mac when it first opens (step 4). Bots stop when the Mac sleeps. On a Mac, `install.sh --server` only prints a note saying so.

**Another computer over ssh.** Recommended when a computer stays on. Make sure `ssh <host>` works with a key and no prompt, then run the installer there. On a Mac host, install the Classify app there instead.

```sh
ssh <host> 'curl -fsSL https://classify.chaeyn.com/install.sh | sh -s -- --server --service'
ssh <host> '~/.local/bin/classify status'
```

`classify service install` turns on lingering on Linux so the server keeps running after you sign out. When it cannot, it prints a warning; run `sudo loginctl enable-linger $USER` there once.

The installer builds the server into `~/.local/share/maru-server`, links `~/.local/bin/classify` and `~/.local/bin/maru` (a compatibility alias), and with `--service` starts it as a systemd user service. The Mac app uses the same directory and links, and a launchd agent. `classify status` prints `status: running` when it works. The server listens on `127.0.0.1:8787` only. Its data is in `~/.maru`.

## 3. From a checkout

To install your own build, clone the repository and point the installer at it:

```sh
git clone https://github.com/chaeyn/classify.git "$HOME/maru-source"
MARU_SERVER_SOURCE="$HOME/maru-source" sh "$HOME/maru-source/scripts/install.sh" --server --service
```

## 4. Pair the app

Open Classify. The chat area shows **Get started**.

1. Under **Choose where Classify lives**, pick **This computer** or **Another computer I sign in to over ssh** (then pick your host). The app finds the server you installed, gets a pairing code from it, and connects.
2. **Connect an account** opens **Settings → Models**. Add an API key or sign in to a subscription. A Claude subscription uses Claude Code on the server computer.
3. **Create your first bot**, and send it a message.

To pair by hand instead, run `classify device pair "My Mac"` on the server. It prints a code that works once, for ten minutes. In **Settings → Connection**, enter the server address (`ws://127.0.0.1:8787` when the server runs on this Mac) and the code, and press **Pair**.

## 5. Stay up to date

The app updates itself. **Settings → Updates** has a **Channel** switch between Stable and Beta.

On a Mac, the app brings the next Classify Server with each update and swaps it in when it starts. To update a server on another computer, run the server install command again, or use the update button in the sidebar. For a checkout install, pull the source first:

```sh
git -C "$HOME/maru-source" pull --ff-only
```

The installer prints the command that restarts the service.

## When something goes wrong

- **The app does not connect.** The main window and **Settings → Connection** name the cause. **Settings → Connection → Diagnostics** has **Copy diagnostics** and **Open logs folder**. The app log is `~/Library/Application Support/Classify/logs/main.log`.
- **From a terminal**, `/Applications/Classify.app/Contents/MacOS/Classify --diag` prints the build, the connection without secrets, and the result of one connect attempt.
- **The server.** `classify status` and `classify doctor`. The server log is `~/.maru/logs/daemon.log`. Restart it with `launchctl kickstart -k gui/$(id -u)/com.maru.server` (macOS) or `systemctl --user restart maru.service` (Linux).
- **A missing tool.** `classify doctor` lists the tools each computer needs, with an Install or Copy command. Classify installs tmux (and cua-driver on a Mac) in the background the first time it starts, when that needs no prompt. Pass `--no-deps` to the installer, or set `MARU_NO_DEPS=1` for the server, to turn the background install off.
- **Remove a paired device.** `classify device ls`, then `classify device revoke <id>`.

Still stuck? Ask in [GitHub Discussions](https://github.com/chaeyn/classify/discussions) or [open an issue](https://github.com/chaeyn/classify/issues/new/choose).
