# Install Classify: steps for an AI agent

You are an AI agent on the user's computer. The user asked you to install Classify, for example with "<repo link> install this on my Mac". This file is everything you need. Follow the steps in order. Every step has a check. Do not go to the next step until the check passes. The install takes about 5 minutes.

People read the same steps in [docs/install.md](docs/install.md).

## Rules

- **Never ask for a secret in chat.** No passwords, tokens, API keys, or sign-in codes. Model accounts and app sign-ins happen in the Classify app.
- **No GitHub sign-in is needed.** The repository is public and the installer reads public release files. Do not run `gh auth login` and do not clone the repository.
- **Ask before `sudo`** and before anything that needs the user's password. Give the user the command and let them run it in their own terminal.
- **Do not change git config, shell profiles, or ssh config** without asking.
- **Stop and report** when a check still fails after the fix in this file. Quote the last error line. Do not guess other fixes that delete data.

## What you will install

| Part | Where | What it is |
| --- | --- | --- |
| Classify desktop app | a Mac, `/Applications/Classify.app` | The app the user works in |
| Classify Server | the same Mac (the app installs it), or a Linux or Mac computer the user reaches over ssh | Runs the bots and keeps the data. The command is `classify` (`maru` is kept as an alias) |

Both come from the stable release feed `https://releases.classify.chaeyn.com/desktop/0/latest/`. The installer is `https://classify.chaeyn.com/install.sh`; run `sh install.sh --help` for every option.

## Step 1. Check this computer

```sh
uname -sm
```

**Check:** prints `Darwin arm64` (the desktop app and the usual path), or `Linux …` (you are installing Classify Server on a Linux computer: skip to Step 4 and run its install command here, without ssh).

**If it prints `Darwin x86_64`:** stop. The desktop app is built for Apple Silicon only. Tell the user Classify does not run on this Mac yet.

## Step 2. Install the desktop app

You need only `curl`. You do not need Homebrew, Node, or npm: the app brings its own server runtime, and Classify installs tmux itself in the background.

```sh
curl -fsSL https://classify.chaeyn.com/install.sh | sh
```

The installer downloads the stable app zip that `latest-mac.yml` names, checks its SHA-512, and copies `Classify.app` into `/Applications` (or `~/Applications` when `/Applications` is not writable).

**Check:** the last line is `maru install: done (channel=0/latest)`, and the app version matches the feed:

```sh
curl -fsSL https://releases.classify.chaeyn.com/desktop/0/latest/latest-mac.yml | grep '^version:'
defaults read /Applications/Classify.app/Contents/Info.plist CFBundleShortVersionString
```

Both print the same version (use `~/Applications/Classify.app` if the installer said so).

**If the installer fails:**

- `checksum mismatch` or `download failed`: run it again once. If it fails again, stop and report the line.
- `is not writable and no TTY to ask for sudo`: run it again with `MARU_INSTALL_DIR="$HOME/Applications"` in front of `sh`.

The Beta line is optional: put `MARU_CHANNEL=beta` in front of `sh`, and use `…/desktop/0/beta/` in the check above.

## Step 3. Choose where Classify Server lives

Ask the user one question:

> Classify Server holds your bots and conversations and keeps working while the app is closed. Should it run on **this Mac** (good for trying Classify; bots stop when the Mac sleeps) or on **another computer you sign in to with ssh** (recommended when that computer stays on)?

For **this Mac**, go to Step 5. The app installs and starts the server itself when it first opens. Running `install.sh --server` on a Mac only prints a note saying so; do not run it.

For **another computer**, do Step 4 on that computer.

## Step 4. Install Classify Server on a Linux computer

On the user's Linux computer, either here (if Step 1 printed `Linux`) or through ssh as `<host>`.

For ssh, first check that key login works without a prompt (Classify uses ssh with `BatchMode`):

```sh
ssh -o BatchMode=yes <host> 'uname -sm'
```

It prints `Linux …` or `Darwin …`. **If it asks for a password or fails:** the user sets up key login and accepts the host key once in their own terminal (`ssh <host>`). Do not handle their keys or passwords. On a Mac host, install the app there instead (Step 2) and skip the rest of this step.

**Check the tools on the host:**

```sh
ssh <host> 'node -p process.versions.node; npm --version; df -h ~'
```

Node 24 or newer, npm, and at least 1 GB free. The build also needs `make`, `python3`, and a C++ compiler. If any is missing, give the user the install command for that host (for example `sudo apt-get install -y build-essential python3` on Debian or Ubuntu, and Node 24 from <https://nodejs.org>) and wait. If `node` is installed but not found over ssh, it is only on the interactive `PATH` (nvm, for example); ask the user how they load it, and put that in front of the commands below. tmux is installed by Classify in the background; `classify doctor` shows whether it is ready.

**Install and start the server.** The host needs no GitHub sign-in. Run this on the host, or through ssh:

```sh
ssh <host> 'curl -fsSL https://classify.chaeyn.com/install.sh | sh -s -- --server --service'
```

It downloads the release source, builds the server into `~/.local/share/maru-server`, links `~/.local/bin/classify` and `~/.local/bin/maru`, and starts a systemd user service. It takes a few minutes.

**Check:**

```sh
ssh <host> '~/.local/bin/classify status'
```

The first line is `status: running`, and a line reads `http: 127.0.0.1:8787`.

**Check that the server keeps running after the user signs out:**

```sh
ssh <host> 'loginctl show-user "$(id -un)" -p Linger --value'
```

If it prints `no`, ask the user to run this on the host: `sudo loginctl enable-linger $USER`.

**If it fails:**

- `Classify Server needs Node 24 or newer`: upgrade Node on the host and run it again.
- `npm ci failed`: the C++ compiler, `make`, or `python3` is missing. Install them and run it again.
- `classify status` cannot reach the daemon: run `~/.local/bin/classify doctor` and read `~/.maru/logs/daemon.log`. Restart with `systemctl --user restart maru.service`.
- `add ~/.local/bin to PATH`: this is a note, not an error. Use the full path `~/.local/bin/classify` (or `~/.local/bin/maru`). Ask before editing the user's shell profile.

## Step 5. Pair the app with the server

Open the app:

```sh
open -a Classify
```

Ask the user to do this in the app (you cannot click for them):

1. The chat area shows **Get started**. Under **Choose where Classify lives**, pick **This computer** for a server on this Mac, or **Another computer I sign in to over ssh** and then pick or type `<host>`.
2. The dialog lists what it will do. Confirm. It installs the server when it is not there yet, gets a pairing code by itself, and connects.

**Check:** the app shows the server step as done, and the server lists a device of kind `client`:

```sh
~/.local/bin/classify device ls                 # this Mac
ssh <host> '~/.local/bin/classify device ls'    # another computer
```

**If the dialog fails:** it shows the stage and the reason. **Try again** reruns from that stage.

**Manual fallback:** print a one-time code on the server computer:

```sh
~/.local/bin/classify device pair "My Mac"
```

It prints `code: <code>` and the time it expires (ten minutes). Ask the user to open **Settings → Connection** in the app, enter the server address (`ws://127.0.0.1:8787` for a server on this Mac) as **Server address** and the code as **Pairing code**, and press **Pair**. The code works once.

## Step 6. Connect a model and send a test message

The user does this in the app. Never ask for API keys in chat.

1. **Connect a model account.** Get started → **Connect an account** opens **Settings → Models**. The user adds an API key or signs in to a subscription there. A Claude subscription uses Claude Code on the server computer; Get started lists whether it is installed.
2. **Create the first bot.** Get started → **Create your first bot**, then **Create**.
3. **Send a test message**, for example `Hello. What can you do?`

**Check:** the bot replies in the app. On the server, `~/.local/bin/classify bot ls` lists the bot.

**If there is no reply:** the conversation names the cause (for example a model account that is not usable). Open **Settings → Models** and check the account ring is green. For connection problems, **Settings → Connection → Diagnostics** has **Copy diagnostics** and **Open logs folder**.

## Step 7. Updates

The app and a Mac server update themselves. The update button in the app's sidebar also updates a paired server on another computer. To update it by hand, run the Step 4 install command again; the installer prints the command that restarts the service.

## Done

Tell the user:

- where the server runs (this Mac, or `<host>`),
- the app version from Step 2,
- that questions and feedback go to [GitHub Discussions](https://github.com/chaeyn/classify/discussions) and bugs to [GitHub issues](https://github.com/chaeyn/classify/issues/new/choose).
