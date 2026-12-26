# 0038. Choose the main device and move it

- Status: in progress. Check and lock are built (#683): `primary.check`, `primary.status`, the record, the gate, and `maru primary check` and `maru primary status`. The reach record and the ssh port forward are built for the desktop app (#681). First run, "Choose where Maru lives", is built (#682). Carry to an ssh device is built (#684): `primary.move` up to `carried`, the bundle, the sealed secrets, `maru primary prepare`, `maru primary receive`, and `maru primary move`. Hand over and Go back are built (#685): the commit point, `primary.release`, `maru primary retire`, the `moved` answer, `primary.moved`, `maru primary follow`, `maru primary back` with `primary.abandon`, `maru primary forget`, and the delete after `keepUntil`. Settings → Devices and the app's `moved` banner are built (#686): the Main device pill and reach line, **Make this the main device…** with its four steps, Go back and Delete copy, and the banner. A joined device as the target is design only.
- Milestone: public alpha (first run with no setup, PRODUCT.md §14)
- Issue: #666
- Related: spec [0027](0027-classify-server.md) (§2.9 devices, §2.10 remote access, §3.1 layout, §3.2 backup), spec [0032](0032-get-started-and-bot-templates.md) (Get started, open question 3), spec [0022](0022-required-tools-setup.md) (Maru Server install), #665 and its pull request #676 (relative connector folder, Change address), #678 (Workers that never started), the task list in [0038-main-device-plan.md](0038-main-device-plan.md)

## Goal

Every install has one main device. It holds the bots, the conversations, and the settings, and it keeps working while the app is closed. Today a person never chooses it, and moving it takes a terminal on two machines.

This spec decides three things:

1. **First run.** The Get started step "Connect Maru Server" becomes "Choose where Maru lives", with three choices that the app carries out itself.
2. **The move.** Settings → Devices marks the main device, and **Make this the main device…** moves it to another device. `maru primary move <device>` does the same.
3. **Reach.** The app reaches a main device on another computer over an ssh port forward by default, or at an address the person gives.

**Words.** The app, the CLI messages, and the docs say "main device" (Korean "주 기기"). The protocol and code identifiers (`primary`, `maru primary`) keep that word, and the CLI command is `maru primary`. Both mean the same machine. "Main server", "primary device", "primary server", "메인 서버", and "주 서버" are banned in user-facing text. "Primary" alone is kept only for a bot's first model ("Primary model", "주 모델"). `wording.test.ts` fails on a banned variant. In a move, the **source** is the current main device and the **target** is the device that becomes the main device.

## User stories

- I install Maru on my laptop and pick my always-on computer from my ssh hosts. The app installs Maru Server there, connects, and I never open a terminal.
- I started with the main device on my laptop. Later I open Settings → Devices, press **Make this the main device…** on my home server, read what will not carry over, and press **Move**. A few minutes later the app is connected to the home server and my bots are there.
- The new main device does not work. I press **Go back** and the old one is the main device again.
- My second laptop was closed during the move. When I open it, the app says that Maru moved and asks once before it switches.

## Scope / non-goals

| In | Out |
| --- | --- |
| The step "Choose where Maru lives" with three choices | Automatic hand-over when the main device goes down |
| A reach record (`address` or `ssh`) for the app and for a joined device | Two main devices that stay in sync |
| The ssh port forward, kept by the process that dials | Moving between accounts |
| `primary.check`, `primary.move`, `primary.status`, and the `maru primary` commands | A client-only computer or a Windows host as the target |
| Sealed secrets carried to the target, with a named fallback | Adding this computer as a joined device during first run (follow-up) |
| The `moved` answer for other apps and joined devices | A server identity key, and a switch to a new address with no question (spec [0088](0088-connect.md) adds the key) |
| Go back and the 7-day copy on the old main device | Carrying an agent CLI's own sign-in (spec 0029) |
| | A move while a turn or a Worker runs. The person waits or stops it |
| | ssh with a password. A key or an agent is required |

## Design

### The reach record

One shape says how a process dials the main device. The desktop app stores it for its paired server. A joined device stores it in `join.json`. A move takes one as input.

```json
{ "kind": "address", "url": "wss://maru.example.com" }
```

```json
{ "kind": "ssh", "host": "test-box", "port": 8787 }
```

- `address` is the base URL a client dials today (spec 0027 §2.9). The Cloudflare Access headers still apply to it; joined devices read `CLASSIFY_CF_ACCESS_CLIENT_ID` and `CLASSIFY_CF_ACCESS_CLIENT_SECRET` (with `MARU_CF_ACCESS_*` aliases) or `cloudflare-access.json` (`0600`) in the data directory and attach them only to non-loopback `https:` and `wss:` requests.
- `ssh` names a host or an alias from the ssh config of the machine that dials, and the loopback port of Maru Server on that host.
- On the command line a reach is a URL, or `ssh:<host>` with an optional `:<port>`.
- The app's stored file becomes `{ version: 2, server: { reach, device, previous } }`. `previous` is the reach before the last move, or null. A version 1 file with `url` is read as an `address` reach.
- `join.json` gains `reach`. A file with only `primary` is read as an `address` reach.

### The ssh port forward

The process that dials keeps its own forward. The app keeps one for itself. A joined daemon with an `ssh` reach keeps one for itself. They share no port and no process, so one can stop without the other.

- The forward is the system `ssh` with `-N`, `BatchMode=yes`, `ExitOnForwardFailure=yes`, `ConnectTimeout=8`, `ServerAliveInterval=15`, `ServerAliveCountMax=3`, `ControlMaster=no`, `ControlPath=none`, and `-L 127.0.0.1:<local>:127.0.0.1:<port>`. `ConnectTimeout` keeps a host that does not answer from holding a check for minutes.
- `<local>` is a free port that the operating system gives at each start. It is not stored. The client dials `ws://127.0.0.1:<local>`.
- `<local>` is ready when it accepts a connection. Until then the status is connecting.
- When `ssh` exits, the owner starts it again with the back-off of the join link (1 second, doubling, 30 seconds at most). The back-off starts over once a forward is ready. The connection status shows the last line `ssh` printed.
- In the app, **Change address** opens the new reach and saves it only after a `hello` succeeds. A failed check shows the reason and leaves the saved reach as it was.
- `BatchMode` means `ssh` never asks for a password. A host that needs one fails the check with "ssh to `<host>` asks for a password. Set up a key, or use an address."
- The code is one module in `packages/runner`, next to `sshOptions`. The desktop app and the server both import that package already.

The forward is the default because it needs no extra software and reuses the access that installed the server. The server still listens on loopback only (spec 0027 §2.10).

### First run: choose where Maru lives

The step replaces "Connect Maru Server" in spec 0032. It shows one sentence, "The main device holds your bots and conversations and keeps working when this app is closed.", and three cards. No card is selected at first. A card opens a dialog that lists what the app will do, asks once, then shows one row per stage with the output. The step is done when the server status is connected, as today.

| Choice | Checks | Does |
| --- | --- | --- |
| **This computer.** "Good for trying Maru. Bots stop when this computer sleeps." | Node 24 or newer, npm, tmux 3.2 or newer, 1 GB free | Runs the installer with `--server --service`, asks the server for a pairing code, and pairs at `ws://127.0.0.1:8787`. This is today's install (spec 0022), run from the step |
| **Another computer I sign in to over ssh.** "Recommended when a computer stays on." | One probe script over ssh: the host answers with a key, Linux or macOS, Node 24 or newer, npm, tmux 3.2 or newer, 1 GB free, and whether Maru Server is already there. On Linux it also reads whether the user service outlives the ssh session | Installs over ssh, starts the service, runs `maru device pair <name>` over ssh for a code, starts the forward, pairs through it, and saves an `ssh` reach |
| **A computer that already runs Maru.** | The address is `ws://` or `wss://` and answers. The code is accepted | Pairs with an address and a code, as today, and saves an `address` reach |

- **The ssh host** is picked from the hosts of the ssh config (the list of spec 0025) or typed.
- **A host that already runs Maru Server** skips the install. The dialog says "`<host>` already runs Maru. This app will pair with it." The app still gets the code over ssh, so the person types nothing.
- **Node over ssh.** A non-interactive ssh shell does not read `~/.zshrc` or `~/.bashrc`, so a Node set up by nvm there is invisible. Every `maru` call over ssh puts `~/.local/bin` and the newest `~/.nvm/versions/node/*/bin` on `PATH`, and the Get started probe does the same. When the installer still finds no Node, the error says `node -v` must work over non-interactive ssh.
- **Same line.** A target that runs another protocol or schema gets the blocker "Maru on `<name>` is another version" with the install command for the channel of the main device: `curl -fsSL https://maru.chaeyn.com/install.sh | MARU_CHANNEL=<stable|beta> sh -s -- --server --service`.
- **Lingering on the target.** `maru service install` (which the end of a move runs) turns lingering on with `loginctl enable-linger <user>`. When that is refused it prints `warning: … run: sudo loginctl enable-linger <user>` and still installs; `maru primary receive` prints the same warning. `primary.check` adds a note when the target reports `Linger=no`.
- **Lingering.** When the Linux user service would stop at sign-out, the dialog shows a warning with the command that fixes it. The warning does not block.
- **This computer as a device.** The ssh choice does not add this computer as a joined device. That needs a second install on the laptop and doubles the ways first run can fail. Terminals on this computer work without it. Adding it is a follow-up in Settings → Devices.

**Failure handling.** The stages are Check, Install, Start, and Connect. A failed stage shows the reason and stops. The reason is the installer's last `maru install:` line, or the last line of `ssh`. **Try again** reruns from the failed stage. Every stage is safe to rerun: the install is skipped when the probe finds it, and a new pairing code replaces the old one. **Choose another place** returns to the cards. The app writes its paired-server file only after the `hello` succeeds, so a failure never leaves a half-paired app. A server that was installed stays installed, and the next try uses it.

### Settings → Devices

- The main device is the first row and has a **Main device** pill. Its muted line says how this app reaches it: "This app reaches it over ssh to `<host>`" or "This app reaches it at `<address>`", with **Change**. Change is the **Change address** form of #676 with both reach kinds. It checks the new reach with a `hello` before it saves. The address stays on one line. When it does not fit, it ends in an ellipsis; the full address is the hover text, and the text can be selected and copied. The kind line uses the width beside the actions. **Rename**, **Revoke**, and **Make this the main device…** stay on one line. The primary row keeps an empty Revoke slot so Rename lines up with the other rows.
- A row of kind `joined` that is online, and a row of kind `ssh`, has **Make this the main device…**. Client rows and offline rows do not.
- After a move, the row of the old main device has a muted line "Was the main device until `<date>`. Its copy is kept until `<date>`.", with **Go back** and **Delete copy**.

**Make this the main device…** opens a dialog with four steps.

1. **Check.** The dialog asks one question, "How will Maru reach `<target>`?", with **Over ssh** (prefilled with the device's alias) and **At an address**. Then it shows the result of `primary.check`: blockers in the danger color, notes, and the sign-in table (below). **Move** is enabled when there is no blocker. It asks once, and the confirmation names what will not carry over.
2. **Move.** One row per phase, updated from `move` events.
3. **Reconnect.** The app switches to the reach from step 1 and keeps its device key. When that reach does not work from this app, the app shows the reach form.
4. **Confirm or go back.** The dialog shows that the app is connected and that the counts of bots, conversations, routines, and skills match the source. **Send a test message** sends an ordinary message to the bot the person picks and shows the reply. **Done** closes the dialog. **Go back** is described below.

As built in #686:

- The app keeps the old main device in its paired-server file as `handover { device, name, at, keepUntil }`, next to `previous`. The device id is the main device's row when the app started the move. `at` and `keepUntil` come from the last `move` event, or are the reconnect time and seven days later when the event was lost. The row shows Go back and Delete copy until `keepUntil`, and the app clears `handover` after Delete copy or Go back.
- The Move step reads `primary.status` when the list loads and then the `move` events. A `moved` answer to the app's own dial also counts as the hand-over, because the source's last event can be lost when retire stops it.
- The reach from the Check step is the reach the source dials and the reach the app switches to. When it fails from this app, the step shows the reach fields with **Try again**.
- **Move** sends `withoutSecrets: true` when the check says the secrets do not carry, after the confirmation has named them.
- The counts are read with `bot.list`, `routine.list`, and `skill.list` just before `primary.move` and again after the reconnect. **Send a test message** uses `conversation.send` on the bot's main conversation and reads `conversation.read` until the turn ends.
- The app runs `"<server install directory>/bin/maru" primary back --yes` (or `forget`) through `/bin/sh` on this computer when `previous` is a loopback address, or over ssh to the host of an `ssh` `previous`, with the app's ssh options. Otherwise it shows `maru primary back` or `maru primary forget`. After Go back the app switches to `previous`.
- A `moved` answer to `hello` stops the app's retries until the person acts, like a refusal.

### The move

The source daemon runs every step. The app or the CLI only starts the move and watches it, so a closed app does not strand a move.

**The device rows.** A device row stands for a machine, and `kind` is its role. The move changes two kinds and no id: the target's row becomes `primary`, and the source's row becomes `joined` with a new public key. Pins and Workers that name a device keep pointing at the same machine. An ssh row whose host is the target needs no revoke, because that row is now the primary. No migration is needed.

**The record.** The source keeps `<data directory>.move.json` (mode 0600) beside its data directory, like the lock file of `maru restore`. It is outside the directory because the directory itself is renamed during the move.

```json
{
  "version": 1,
  "id": "…",
  "target": { "device": "…", "name": "test-box" },
  "reach": { "kind": "ssh", "host": "test-box", "port": 8787 },
  "phase": "locked",
  "startedAt": "…",
  "handedOverAt": null,
  "keepUntil": null,
  "copyDeletedAt": null,
  "devices": [{ "id": "…", "publicKey": "…" }],
  "reason": null
}
```

**Phases.** At most one of the two machines accepts writes in every phase.

| Phase | Source | Target |
| --- | --- | --- |
| (none) | Main device | Joined or ssh device |
| `locked` | Locked: reads only | Being prepared |
| `carried` | Locked | Restored and **held**: reads only, scheduler off |
| `handed-over` | Joined device. Answers `moved`. Keeps the copy | Main device |
| `cancelled` | Main device again | Held copy that nothing uses |
| `reverted` | Main device again | Told to stand down |

**Check** changes nothing. `primary.check { target, reach }` returns blockers, notes, the sign-in table, and what happens to secrets.

- Blockers on the source: a turn that is `queued` or `running`, a pending approval, a Worker that is `running`, `waiting`, or `blocked` on any device, another move, or a locked secret store. A Worker that never started (#678) does not block. It moves as a row.
- Blockers on the target: it is not an online `joined` device or an `ssh` device, it is not Linux or macOS, Node is older than 24, tmux is older than 3.2, free disk is under twice the size of the source's data directory plus 1 GB, a joined target runs another Maru version, or an ssh target already holds a main device with its own data. That data is never overwritten.
- Blocker on the reach: an `ssh` reach that does not connect from the source with a key.
- **Sign-in table.** One line per agent CLI, with the version and the sign-in state on the source and on the target, side by side. A CLI that is signed in on the source and not on the target is marked "Sign in on `<target>` after the move". An agent CLI's sign-in never moves, because Maru does not read a CLI's credentials (spec 0029).
- Notes: the joined devices and apps that will not follow by themselves (below).
- **Folders outside the data folder** (`folders`). The vault (`vault.path`), the folder of each Worker that ran on the main device, each connector's working folder, and the target of each symlink in the data directory, when it resolves outside the data directory. A folder inside another listed folder is left out. They do not move with the data. Each comes with the exact command that copies it to the same path on the target over ssh (`tar ... | ssh <alias> "mkdir -p ... && tar ... -xf -"`).
- **ssh devices from the target** (`ssh`). The source runs `ssh -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=yes <alias> true` on the target for each other ssh device and reports whether it answered, ssh's last line, and one fix for the failure class: a missing `Host` entry, an unknown host key, a missing key, or the network. An unreached device is a warning, not a blocker.

**Lock.** `primary.move { id, target, reach, withoutSecrets? }` runs the check again and writes the record with `locked`. From then on one gate refuses every method that is not on the list of read methods in `packages/protocol`, with `unavailable` and "The main device is moving to `<target>`." A method that is added later is refused by default. The scheduler fires no routine and no wake. `POST /hooks/<id>` answers 503 with `Retry-After`. `POST /pair` answers 503 too. Reads, `primary.status`, and the `move` events keep working.

As built in #683:

- The read list is `READ_METHODS` in `packages/protocol/src/read-methods.ts`. The gate is `MoveLock` in `apps/server/src/primary/lock.ts`, checked in `dispatch` after the bot gate.
- `Retry-After` is 60 seconds.
- `primary.check` returns `blockers`, `notes`, and `signIns`. Each blocker is `{ on, text, fix? }`, with `on` one of `source`, `target`, or `reach`. `fix` is the command that settles a target blocker (install Node 24 or tmux, or install the same line as the main device); the Check step shows it under the blocker with **Copy command**. An older server sends no `fix`. A queued or running turn and a Worker are named by id. The sign-in table comes from the `agent` rows of the primary and of the target.
- The target section has only what the source knows: the target is the primary, an app, or an offline joined device. The checks that run on the target, the reach check, and the secrets outcome come with the carry (#684).
- `primary.move` is not a method yet, because a lock with no carry after it would only freeze the source for 30 minutes. The carry adds it on top of `MoveLock.lock`.

As built in #684:

- `primary.move` runs the check again with the target section, refuses a blocker with `conflict`, writes `locked` and an audit row, and carries in the background. The move ends `carried` or `cancelled` with the reason. Until the hand-over is built, a `carried` source stays locked and is cancelled after 30 minutes like any other hold.
- The target section of `primary.check` comes from `maru primary prepare --check` on the target: the platform, Node, tmux, free disk, the protocol and schema versions, the sealing source, and what the data directory holds. The result gains `secrets: { carry, lost }`. `lost` names each account, connection, and hook with a stored secret when `carry` is false.
- Only an ssh device is a target. A joined device gets the blocker "Moving to `<name>` is not built yet. Add it as an ssh device and move to that.", and `primary.prepare` and `primary.receive` are not device requests yet. The reach is not checked apart from the device's own ssh alias.
- Over ssh the source runs `maru` from `~/.local/bin` with the forward options above. When the target has no `maru`, the source sends `<server install directory>/install.sh`, which `install.sh --server` now keeps, pinned to the release in `<server install directory>/version`.
- The bundle is written to `<data directory>.move.bundle` and removed after the pull. The source's future joined key waits in `<data directory>.move.key` (mode 0600) for the hand-over.
- `maru primary move` asks on a terminal, or takes `--yes`, and polls `primary.status` until the move leaves `locked`.

As built in #1737:

- **How apps reach the source.** The Check runs `tailscale status --json` and `tailscale serve status --json` on the source, and the target's probe reports the same. Each serve whose `/` handler proxies to the source's loopback port is a way apps reach it. When the target does not serve the same HTTPS port to its own loopback port (the ssh reach's port, or the source's port for an address reach), the Check adds a note with the URL and the exact command, for example "Apps reach `<source>` at `https://<host>:8443` through tailscale serve. `<target>` does not serve it. Run on `<target>`: `tailscale serve --bg --https=8443 http://127.0.0.1:8787`". A target without Tailscale gets a note that says to install it and sign in to the same tailnet first. It is a note, not a blocker, because the person can set it up after the move. A machine without `tailscale` reports nothing and gets no note. An older target sends no tailnet and is treated as one without Tailscale.
- `folders` and `ssh` are optional fields of the `primary.check` result, so an older server still answers a newer app. The old note "`<device>` is reached over ssh from `<target>` after the move" is gone, because nothing tested it.
- The folders are listed but not carried. `maru primary check` and the app print each with its copy command.
- A carry that fails at any step ends `cancelled` with the reason and releases the lock, so the source takes writes again. The app shows the reason and **Try again**, which reruns Check.

**Carry.**

1. The source prepares the target with `maru primary prepare`. It runs over ssh for an ssh device, after the installer has put the source's Maru version there. A joined device runs it when the source asks `primary.prepare` over the link (spec 0027 §2.9, asking a joined device). Prepare makes a stage directory `<data directory>.arrive` (mode 0700), makes an X25519 key pair in it, and reports the public key, the sealing source, and the versions.
2. The source writes the bundle: the archive of `maru backup` with two more members, `move/manifest.json` and `move/secrets.sealed`. The manifest has the move id, the row counts, the source's new joined public key, and the source's X25519 public key.
3. The target pulls the bundle with `maru primary receive --from <url>`: `GET /move/<id>/bundle` with a one-time token that the source passes on the command's standard input or in the ask. An ssh target reaches the source through a reverse forward of the same ssh command. A joined target uses the reach it already has.
4. Receive checks the archive as `maru restore` does and checks the move id. A joined target sets its joined directory aside as `<data directory>.joined`. Receive restores, writes the secrets into the target's own store, applies the two row changes, writes `arrival.json` with `held`, installs the service, starts it, and waits for `/healthz`. The phase is `carried`.

Prepare and receive are safe to rerun. Each one reads what is on disk, and a second run replaces the stage or a held copy. Receive refuses a data directory that is neither joined nor held.

**Hand over.**

1. The source dials the target through the reach as the joined device it is about to be. `primary.status` there must name the same move and the same counts.
2. The source writes `handed-over` with `keepUntil` seven days ahead. This write is the commit point. The record also stores the id and public key of every paired device, for the `moved` answer.
3. The source calls `primary.release` on the target, which ends the hold and starts the scheduler.
4. The source asks each online joined device `primary.moved`, closes every client connection with `moved`, and starts a detached `maru primary retire`. Retire stops the service, renames the data directory to `<data directory>.moved`, writes a joined data directory with the reach and the new key, installs the joined service, and starts it. It leaves the old sealing key in place, because Go back needs it.

**When a step fails.** Before the commit point, the source unlocks, writes `cancelled` with the reason, and is the main device again. Nothing the person had is changed. The target's held copy does nothing and the next receive replaces it. The source also cancels a move that is still `locked` or `carried` after 30 minutes, or when the daemon restarts in one of those phases. After the commit point, a restart of the source finishes the remaining steps. Both `primary.release` and retire are safe to repeat.

As built in #685:

- `primary.move` hands over in the background after `carried` and ends `handed-over`. `maru primary move` waits for `handed-over` or `cancelled`.
- The check before the commit point is the move id in the target's `primary.status`. The counts are checked by receive, from the manifest.
- After the commit point the source refuses writes with "The main device moved to `<target>`." until retire stops it. A held target takes `primary.release` from the source's device and nothing else that writes.
- Retire runs as its own transient user unit on Linux (`systemd-run --user`), because stopping the service ends every process in its group. On macOS it runs detached.
- The source does not close client connections with `moved` itself. Retire stops the service, the clients dial again, and the joined daemon on the same port answers `moved`.

**A follow-up that was due** during the lock fires once on the target, and a check-in is skipped, by the start-up rules of spec 0037.

### Secrets

The move carries the sealed secrets, sealed for the target.

- The source reads every entry of its store and seals them as one blob in the container format of `secrets.enc`, with a raw 32-byte key. The key is HKDF-SHA256 of an X25519 exchange between the target's prepare key and a key pair that the source makes for this move. The salt is the move id.
- The target's public key reaches the source over ssh, or as the answer to the ask. A joined target also signs it with its device key, and the source checks the signature against the stored public key. A tunnel between the two machines cannot swap the key.
- Receive opens the blob in memory to refuse a changed one, and keeps the blob, still sealed, beside the prepare key in `<data directory>.arrive`. The held daemon opens it again at its first start, writes each entry with its own secret store, and deletes the stage. Only the running service has the systemd credential, so receive cannot seal under it. The entries are then sealed under the target's own systemd credential or Keychain item. The plain text is never written to disk, is never in the backup archive, and is never logged.
- `maru backup` does not change. A backup still has no secrets.

**The exact fallback.** When the target has no sealing source that works unattended (none, or one that needs `maru unlock`), the bundle has no `move/secrets.sealed`. The check then lists by name every model account, connector connection, and hook that has a stored secret. `primary.move` is refused with `confirmation_required` until the caller sends `withoutSecrets: true`. After the move those entries need their key or sign-in again, as after `maru restore` today.

A ChatGPT plan token rotates on refresh. After the target has refreshed one, the copy on the old main device holds a dead token, so that account needs a new sign-in after a Go back.

### How other paired apps and joined devices learn the new address

The server cannot know the address each client uses. A tunnel host name that the person points at the target needs no change on any client, because the device keys moved with the database. For everything else there is one answer, `moved`.

- **The answer.** While the record is `handed-over`, the old main device answers every `hello` on its loopback port with the error `moved`. It first checks the signature against the device keys in the record, so only a device that was paired at the move gets the answer. The error carries `moved { name, address, at }`. `address` is the URL of the move's reach when that reach is an `address`. For an `ssh` reach it is the target's tailnet address on the same HTTPS port, `wss://<target tailnet name>:<port>`, when apps reached the source through tailscale serve and the target is on a tailnet; the move record keeps it as `apps` when the move starts. Otherwise it is null, because an ssh alias means nothing on another machine. A joined daemon accepts a WebSocket on that port only for this answer.
- **An app** that gets `moved` shows a banner: "Maru moved to `<name>` on `<date>`." With an address the banner has **Switch**, which checks the address with a `hello` and saves it. Without one it has **Choose how to reach it**, which opens the reach form. The mobile app shows the same banner with **Switch**, or **Set address**, which opens Settings → Connection. There **Change address** checks a typed address with a `hello` and saves it, keeping the device key, so the phone needs no new pairing code. The app never switches without that one press, because the old machine could be taken over later and Maru Server has no identity key that an app could check.
- **A joined device that is online at the move** is told over the link it already trusts, with the ask `primary.moved { address }`. With an address it checks it with a `hello`, rewrites `join.json`, and reconnects. A later write of that file, including the event cursor, keeps the reach from this follow. This is no new trust: a joined device already runs what its primary asks.
- **A joined device that is told later**, by a `moved` answer to its own dial, does not follow by itself. It logs the answer, and `maru status` shows "the primary moved to `<name>`". `maru primary follow <reach>` on that device checks the reach and rewrites `join.json`, keeping the device key.
- **When the old main device is switched off**, nothing can answer. The app shows its ordinary "cannot connect" state, and the person uses **Change** in Settings → Devices or Settings → Connection. The check step names the apps and joined devices this applies to before the move, so the person sees it first.

**Compatibility.** `moved` is a new error code in a closed schema. An app that does not know it shows a connection error. Update the apps before the first move.

### Go back, and the copy on the old main device

- **What is kept.** `<data directory>.moved` on the old main device, with its `secrets.enc` and its sealing key. A joined target also keeps `<data directory>.joined`.
- **How long.** Seven days from the hand-over. The joined daemon on the old main device deletes the copy and the old sealing key at its first start or daily check after `keepUntil`. The record stays, so the `moved` answer keeps working.
- **Where the person deletes it.** **Delete copy** on the device's row in Settings → Devices, or `maru primary forget` on that machine.
- **Go back** is `maru primary back` on the old main device. It tells the target to stand down (`primary.abandon`), stops the joined service, puts `<data directory>.moved` back, installs the primary service, starts it, and writes `reverted`. The target stops acting as a main device. A target that was a joined device puts its joined directory back.
- **What Go back loses.** The copy is as of the lock. Everything done on the new main device after the move is lost, and the confirmation says so. To keep that work, move again in the other direction instead.
- **A target that does not answer.** Go back says "`<target>` could not be told to stop. If it still runs, it keeps acting as a main device. Stop Maru there first." and asks again before it continues.
- **As built in #685.** Go back writes `reverted` before it starts the primary service, so the restarted daemon accepts writes at once and does not try to finish the hand-over. A target that was told to stand down keeps its data, answers reads, and refuses writes with "This device stopped acting as the main device. The main device went back to the computer it moved from." `maru primary back` and `maru primary forget` ask once on a terminal, or take `--yes`. Back writes its audit row into the restored database. Forget writes its row into the joined device's local database, and the delete after `keepUntil` writes one with the actor `maru`. On Linux the old sealing key is the systemd credential beside the user unit. On macOS it is the Keychain item.
- **In the app.** The app runs `maru primary back` and `maru primary forget` for the person when the old main device is this computer or the ssh host of `previous`. Otherwise it shows the command to run there.

### Protocol and commands

| Method | Answered by | Meaning |
| --- | --- | --- |
| `primary.check { target, reach }` | Main device | Blockers, notes, sign-in table, secrets outcome. Changes nothing |
| `primary.move { id, target, reach, withoutSecrets? }` | Main device | Starts the move. A repeated `id` returns the same move |
| `primary.status {}` | Any daemon | The move in progress or the last one, the hold, and `keepUntil` |
| `primary.release { move }`, `primary.abandon { move }` | Target | Only the source's device may call them |

The `move` event is a passing event with the move and its phase, like `account.signIn`. It is not stored, because the source's database is frozen. Three device requests are added: `primary.prepare`, `primary.receive`, and `primary.moved`. The `hello` error gains the code `moved` and the optional `moved` object.

| Command | Does |
| --- | --- |
| `maru primary check <device> [--reach <reach>]` | `primary.check` |
| `maru primary move <device> [--reach <reach>] [--without-secrets] [--yes]` | Prints the check, asks once, runs `primary.move`, and prints each phase. The default reach of an ssh device is `ssh:<its alias>`. A joined device needs `--reach` |
| `maru primary status` | `primary.status` |
| `maru primary back`, `maru primary forget` | Host commands on the old main device, like `maru restore`. Not socket methods |
| `maru primary follow <reach>` | Host command on a joined device |
| `maru primary prepare`, `maru primary receive`, `maru primary retire` | Run by the move. Not listed in the help |

`<device>` is a device id or a unique device name, resolved as in `maru worker start --device`.

## Security and approvals

- A move is a risky action (PRODUCT.md §4). `primary.move`, `maru primary back`, and `maru primary forget` each ask once and write an audit row. A bot's turn token cannot call any `primary.*` method.
- The bundle route needs a one-time token, exists only while a move is `locked`, and serves one move. The token is never a command argument.
- Secrets leave the source only sealed to a key that the target made for this move. The copy on the old main device stays sealed under its own key until it is deleted.
- `moved` is answered only to a device whose signature matches a key that was paired at the move. An app asks before it follows the answer.
- The server still binds loopback only. The forward and the reverse forward bind `127.0.0.1` on both ends.

## Test plan

- Reach: version 1 files and `join.json` without `reach` are read as addresses. The forward restarts after `ssh` exits. A password prompt fails with the named reason. Tests use a dummy `ssh` in a temporary folder.
- First run: each choice per stage (pass, fail, try again, already installed) with a fake target. `npm run e2e:get-started` walks "This computer". UI audit states for the cards, the ssh check, and a failed stage.
- Check: one test per blocker. A Worker that never started does not block. The sign-in table for a missing and a different sign-in.
- Lock: a write method is refused and a read is answered. No routine fires. A restart while `locked` cancels the move.
- Carry: two daemons in temporary folders move a database with bots, conversations, routines, skills, a plugin connector, and secrets. The target has the same counts, the connector starts, and the secrets open under the target's key. A bundle with a wrong token, a wrong move id, or a changed blob is refused. The fallback lists the right names and needs `withoutSecrets`.
- Hand over: at no point do both daemons accept a write. A failure before the commit point leaves the source as it was. A restart after it finishes the move. The old main device answers `moved` to a paired key and refuses an unknown one.
- Go back and forget: the old main device is the primary again with its data and secrets. The copy is deleted after `keepUntil`, and `moved` still answers.
- Desktop: the Devices rows, the four dialog steps, the banner, and Go back with a local, an ssh, and an unreachable old main device.
- Protocol samples and the settings parity list cover the new methods.

## Open questions

1. **Windows clients.** The forward is the default on every platform that has the system `ssh`. Nobody has run it on Windows OpenSSH yet. Until someone does, the Windows build should offer the address choice first.
2. **A macOS target over ssh.** The Keychain is often closed to a session that has no window. If the target's store cannot seal there, the move uses the fallback. A real macOS target has to confirm which case applies.
3. **Terminals on the old main device.** The move does not block on open terminals, and their tmux sessions keep running. Whether the app reattaches them once the machine is a joined device is not checked here.
4. **The default folder.** A setting that means "a folder on the main device" names a path that may not exist on the target. The check does not test it yet.
5. **Seven days** is a judgment. The owner may prefer a longer time or no automatic delete.
