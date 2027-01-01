# 0030. Headless sign-in and memory of the engines

- Status: draft (measurements for review; measured on 2026-11-22)
- Milestone: Maru Server on a small home server (spec 0027 §2.9 placement, spec 0029 engines)
- Issue: none (docs PR)
- Related: spec [0027](0027-classify-server.md) (§2.9 placement), spec [0029](0029-subscription-engines.md) (vendor pages for each engine), `apps/server/src/engines/acp-engines.ts`, `apps/server/src/accounts/claude-login.ts`, `apps/server/src/accounts/codex-login.ts`, `apps/server/src/providers/agent/index.ts`, `apps/server/src/workers/launch.ts`, `apps/server/src/workers/place.ts`

## Goal

Maru Server is meant to run on a home Linux server with 16 GB of RAM, swap that is nearly full, and no browser. This spec answers two questions for that host:

1. Can each subscription engine sign in on a headless server, and does the command Maru runs today match what the real CLI accepts?
2. How much memory do the daemon and each engine use, is `ENGINE_MEMORY_FLOOR` right, and how many Workers should run at once?

## Method

All checks ran on a Linux server with 188 GB RAM and 20 cores (Ubuntu 20.04, glibc 2.31), not on the home server. About 173 GB was available during the runs, so nothing was under memory pressure and no page was pushed to swap.

- **Sign-in.** No sign-in was completed, and no logout was run. Each login command ran as a "dry flow": a throwaway `HOME` (plus the CLI's own home variable, such as `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME` or `COPILOT_HOME`), no `DISPLAY`, `BROWSER=true`, a pseudo-terminal, and standard input held open but empty. The output was read for at most 20 seconds, then `timeout` ended the process. No code was pasted and no link was opened. An engine counts as headless ("yes") only when the CLI itself printed a link that does not point at the local machine and then waited or asked for a code. Below, codes and query values are replaced by placeholders.
- **Memory.** A sampler walked the process tree from the engine's first process through `/proc/<pid>/task/*/children` every 0.5 s and summed `VmRSS` from `/proc/<pid>/status` and `Pss` from `/proc/<pid>/smaps_rollup`. It also kept each process's `VmHWM` as a cross-check. A small ACP client sent `initialize`, then `session/new` (with `authenticate` first for Cursor, as Maru does), waited 15 s (the idle window), and on engines signed in on the server sent one `session/prompt` ("Reply with the single word ok."), denied every permission request, and was ready to cancel 3 s after the first answer. No flag that skips permissions was used. Engines that are not signed in on the server ran with a throwaway `HOME`. Figures are MiB.
- **Versions.** Claude Code 2.1.330 (the installed CLI), `@agentclientprotocol/claude-agent-acp` 0.108.1 with `@anthropic-ai/claude-agent-sdk` 0.3.326, whose bundled CLI is 2.1.326; `codex-cli` 0.171.0; GitHub Copilot CLI 1.0.114; `auggie` 1.2.2; `kiro-cli` 3.5.0; `grok` 1.0.92; `agy` 1.5.14; `cursor-agent` 2026.11.17-f532c45; Node 24.16.0 for the daemon. Codex, Copilot and Auggie were installed with `npm install --prefix` into a scratch folder. `kiro-cli` came from the vendor's release manifest (`kirocli-x86_64-linux-musl.tar.gz`, whose sha256 matched the manifest), unpacked into a scratch folder. The installer was not run, because this glibc is older than the 2.34 that the glibc build needs.

## 1. Headless sign-in

| Engine | CLI and version checked | Mode | Works headless | Command | Notes |
|---|---|---|---|---|---|
| Claude | `claude` 2.1.330 | pasted code | yes | `claude auth login` | Observed, both in a pseudo-terminal and over pipes with `BROWSER=true` as Maru runs it: "Opening browser to sign in…", "If the browser didn't open, visit:", `https://claude.ai/oauth/authorize?<opaque>`, then "Paste code here if prompted >", and it waits. The link is an opaque short form with no local redirect in it. Maru runs `claude auth login`: matches. |
| Codex | `codex-cli` 0.171.0 | device code | yes | `codex login --device-auth` | Observed: "Follow these steps to sign in with ChatGPT using device code authorization", the link `https://auth.openai.com/codex/device`, "Enter this one-time code (expires in 15 minutes)" `<XXXX-XXXXX>`, then it waits. Plain `codex login` starts a callback server on `localhost:1455` (redirect to `127.0.0.1`) and prints "On a remote or headless machine? Use `codex login --device-auth` instead." When `CODEX_HOME` names a folder that does not exist, the CLI prints "Error loading configuration" and exits 0. Maru runs `codex login --device-auth`: matches. |
| Copilot | `copilot` 1.0.114 | device code | yes | `copilot login --device-code` | Observed: "To authenticate, visit `https://github.com/login/device` and enter code `<XXXX-XXXX>`", "Waiting for authorization...". It also writes the code to the terminal clipboard (OSC 52). The help says a non-interactive Linux process with no display uses the device flow by default. Maru runs `copilot login --device-code`: matches. |
| Auggie | `auggie` 1.2.2 | pasted code (a JSON reply) | yes, with `--json` | `auggie auth login --headless --json` | Observed: with `--json`, "Using manual authentication flow.", a link on `auth.augmentcode.com` (`client_id=auggie-cli-json-paste`, no redirect), "Copy the entire JSON response and paste it below.", and it waits. Without `--json` it picks the manual flow only when it sees an ssh session ("Detected SSH session."); with the ssh variables unset it sends the browser to `127.0.0.1:<port>`, which does not work headless. `auggie login` now prints "Use `auggie auth login`; top-level authentication commands are no longer supported." When this was measured, Maru had no sign-in command for Auggie, only the `AUGMENT_SESSION_AUTH` token, and its hint named `auggie token print`, which still runs but no longer appears in the help. Fixed since: Maru runs `auggie auth login --headless --json` as a pasted-code sign-in and types the pasted JSON into the CLI as one line, and the token hint says "the session JSON from a signed-in machine". No sign-in was completed, so the shape of the JSON reply is not confirmed. |
| Kiro | `kiro-cli` 3.5.0 | device code | yes, with `--license free` | `kiro-cli login --license free --use-device-flow` | Observed: "Confirm the following code in the browser", "Code: `<XXXX-XXXX>`", "Open this URL: `https://view.awsapps.com/start/#/device?user_code=<code>`", then a "Logging in..." spinner. Without `--license`, `kiro-cli login --use-device-flow` first draws a "Select login method" menu (Builder ID, Google, GitHub, Your Organization) and prints no link. When this was measured, Maru ran `kiro-cli login --use-device-flow`, its parser found no link in the menu, and after `DEVICE_CODE_TIMEOUT_MS` the start failed with "Kiro sign-in did not start". Fixed since: Maru runs `kiro-cli login --license free --use-device-flow`. The Google, GitHub and organization choices were not tried. |
| Grok | `grok` 1.0.92 | device code | yes | `grok login --device-auth` | Observed: "To sign in, open this URL in your browser:", `https://accounts.x.ai/oauth2/device?user_code=<code>`, "Confirm this code in your browser:" `<XXXX-XXXX>`, "Waiting for authorization...". Same as 1.0.89. Maru runs `grok login --device-auth`: matches. |
| Antigravity | `agy` 1.5.14 | pasted code | yes | `agy acp --login` | Observed: "Open this link in a browser to log in with Google:", a link on `accounts.google.com` whose `redirect_uri` is `https://antigravity.google/oauth-callback` (not the local machine), then "Then paste the authorization code, or the full URL of the page you land on, and press Enter:", and it waits. Same with the ssh variables unset. Maru runs `agy acp --login`: matches. |
| Cursor | `cursor-agent` 2026.11.17-f532c45 | link only | yes | `NO_OPEN_BROWSER=1 cursor-agent login` | Observed earlier on the same version: one link on `cursor.com` (`loginDeepControl?challenge=<v>&uuid=<v>&mode=login&redirectTarget=cli`), no code, and it waits. New: over ACP, signed out, `authenticate` with `cursor_login` answers error -32602 whose message is "Failed to open browser for login. Please visit: `https://cursor.com/loginDeepControl?<query>`", so `authenticate` itself starts a sign-in. Maru runs `cursor-agent login` with `NO_OPEN_BROWSER=1`: matches. |

Maru's parsers (`deviceCodeIn`, `signInLinkIn` and `loginUrlIn` from the built server) were run over each captured output. They found the link and code for Codex, Copilot, Grok and Kiro with `--license free`, the link for Claude, Auggie and Antigravity, and nothing for Kiro without `--license`.

For Antigravity on the local daemon or a joined worker, Maru first checks the
legacy CLI token file. When that cannot confirm a login, it asks `agy acp` to
open a session in a temporary empty folder. A successful session confirms the
saved login, including credentials managed by the OS keyring. The ACP
authentication-required response means signed out. Other failures leave the
state unknown. Maru closes the process without sending a prompt.

## 2. Memory

| Process | Idle RSS | Turn peak RSS | PSS where known | How measured |
|---|---|---|---|---|
| Maru daemon, `maru serve` | 101 | not measured as a separate process | 56 | The built CLI, a throwaway `MARU_HOME`, loopback, a fixed free port, 20 s idle after start. `VmHWM` 102. |
| Maru daemon, one turn | 99 | 107 | 51 idle, 60 peak | A Node script that boots the daemon in-process with `startDaemon`, the way `apps/server/src/test/phase1-exit.test.ts` does, with a fake messages provider that streams 600 short chunks over about 12 s, one `conversation.send`. `VmHWM` 107. The engine trees below are separate processes and are not in this figure. |
| Claude: the adapter as Maru runs it, plus its `claude` | 431 | 536 | 336 idle, 402 peak | `npx --yes @agentclientprotocol/claude-agent-acp@0.108.1` with `CLAUDE_AGENT_ACP_PROTOCOL=v1` and Maru's `_meta.claudeCode.options` (no tools, no setting sources, no saved session), no MCP server, one turn answered "ok". The tree is `npm exec` (`VmHWM` 95), `sh`, the adapter's Node process (142) and the SDK's bundled `claude` 2.1.326 (250), plus two short `claude auth status --json` checks (118 and 84) at start. Start-up peak 509. |
| Codex: plain `codex` in tmux | 225 | turn not measured: not signed in on this server | 201 | `codex` 0.171.0 in a tmux pane, throwaway `CODEX_HOME`, left on its sign-in screen. The TUI (100 to 111, `VmHWM` 364 at start) starts a managed `codex app-server` (85) and its `pid-update-loop` (38), and clones `openai/plugins` with git at first start. Start-up peak 365. The app-server pair detaches and keeps running after the TUI exits (about 123 together). |
| Copilot: `copilot --acp` | 313 | turn not measured: not signed in on this server | 274 | Throwaway `HOME`. `session/new` answered "Authentication required". A Node wrapper (`VmHWM` 49) starts the native binary (287), which starts a second, shorter one (198). Peak 336. |
| Auggie: `auggie --acp` | 298 | turn not measured: not signed in on this server | 249 | Throwaway `HOME`. `session/new` returned a session with model `unknown/unknown` although nothing was signed in. `VmHWM` 301. |
| Kiro: `kiro-cli acp` | 72 | turn not measured: not signed in on this server | 76 | Throwaway `HOME`. Signed out, it answers `session/new` with "Authentication required… Then reconnect to start the Kiro agent", so its agent never started. A lower bound. `VmHWM` 72. |
| Grok: `grok agent stdio` | 211 | 201 | 214 | Signed in on the server. One turn answered "ok" (`end_turn`). The peak of the whole run was 212, during idle. `VmHWM` 212. |
| Antigravity: `agy acp` | 224 | 235 | 225 | Signed in on the server. The turn answered with the plan's "Individual quota reached" notice instead of a model reply, so this is a short turn. `VmHWM` 224 in a second idle run. |
| Cursor: `cursor-agent acp` | 210 | turn not measured: not signed in on this server | not readable | Throwaway `HOME`, `authenticate` then `session/new` ("Authentication required"). `smaps_rollup` could not be read for this process. `VmHWM` 215. |

PSS can come out slightly above RSS for one process, because `VmRSS` is a counter the kernel updates lazily while `smaps_rollup` walks the pages. Where PSS is far below RSS (the daemon, Claude), the pages are shared with other Node processes on this server; on a host with fewer Node processes PSS moves toward RSS.

### The floor

`ENGINE_MEMORY_FLOOR` in `apps/server/src/workers/launch.ts` is 2 GiB for every engine. `placeInputFor` passes it to `placeWorker` in `apps/server/src/workers/place.ts`, where `problemOf` drops a device whose free memory is below the floor. That free memory is the memory available to a new process, read by `availableMemory()` in `apps/server/src/devices/available-memory.ts` for the primary and for a joined device. On Linux it is `os.freemem()`, which is `MemAvailable`. On macOS `os.freemem()` counts only free pages, so it is the free, inactive, purgeable, and speculative pages of `vm_stat` times its page size, at most the total memory, read asynchronously and kept for five seconds, with concurrent reads sharing one pending probe, and `os.freemem()` when `vm_stat` fails or its output does not parse. An ssh device reports `MemAvailable` from `/proc/meminfo`, or the same `vm_stat` sum on macOS. Swap is not counted. The primary is never dropped by the floor.

The measured engine trees are 0.07 to 0.54 GiB at their peak, so the floor is four to seven times a bare engine. A bare engine is not what a Worker uses, though: in real work the engine starts shells, builds, test runners and language servers as its children, and none of that was measured here. A floor of 2 GiB is therefore not too low for an engine plus a modest tool run. It is not too high for a 16 GB host either: it refuses a device only when less than 2 GiB is available, and a host whose swap is nearly full is close to running out of memory at that point. The spread between engines (about 0.3 GiB at the peak) is small next to what the tools add, so per-engine floors are not justified. The code is not changed.

Two limits of the floor remain. It never applies to the primary, which is the only device of a home server install. And it reads free memory once per placement with no reservation: Workers started together all see the same figure, and an engine reaches its full size only one to three seconds after it starts.

## 3. Proposal: a Worker cap for a 16 GB host

Budget for a 16 GiB host whose swap is nearly full (so swap gives no headroom):

| Item | GiB | Source |
|---|---|---|
| Operating system and other services | 1.0 | assumption |
| OpenClaw on the same host | 2.0 | assumption; not measured here |
| Free memory kept for page cache and bursts | 2.0 | equal to the floor, so placement's own test stays true |
| Maru daemon | 0.15 | measured peak 0.11, rounded up |
| One Claude chat account kept warm | 0.5 | measured Claude tree 0.54 at its peak; the agent provider keeps it for up to 10 minutes (`CLAUDE_IDLE_MS`) |
| Left for Workers | 10.35 | |

Each Worker gets 2 GiB: the largest measured engine tree (0.54 GiB, Claude) plus an assumed 1.5 GiB for the tools one turn runs. 10.35 / 2 is 5.2. **The proposed cap is 4 concurrent Workers on such a host.** The fifth Worker's share (about 2.3 GiB) stays as margin for the Codex app-server daemons that outlive their Worker, for engines not measured during a turn, and for tool runs larger than assumed. With chat-only turns and no tools, four Workers would use about 2.2 GiB.

The server cannot enforce this today. There is no setting for concurrent Workers; placement knows only the floor, and the floor never applies to the primary. The smallest follow-up is a per-device limit on running Workers (a settings value, unlimited by default) that `problemOf` checks next to the floor, for the primary too. It can count with what exists: `countDeviceWorkers` already feeds the `workers` field of the capacity report. This spec does not build it.

## Follow-ups found

- Kiro (fixed): Maru runs `kiro-cli login --license free --use-device-flow` (Builder ID), so the sign-in prints its link. Still open: Identity Center needs `--license pro`, `--identity-provider` and `--region`.
- Auggie (fixed): Maru offers `auggie auth login --headless --json` as a pasted-code sign-in beside the token. The token hint no longer names `auggie token print`; it asks for the session JSON from a signed-in machine. Still open: one completed sign-in, to confirm the JSON reply.
- Spec 0027 §2.9 says the floor applies to claude, codex and cursor; the code applies it to all eight engines.
- Claude: Maru starts the adapter through `npx`, which keeps an `npm exec` process of about 95 MiB alive beside each adapter. Starting the adapter's own entry point with Node would save that.
- Codex: the TUI starts a `codex app-server` daemon that keeps running after the Worker ends (about 123 MiB per `CODEX_HOME`), and Maru does not stop it.

## Not measured

- A turn on Codex, Copilot, Cursor, Kiro and Auggie: none is signed in on this server.
- A model reply on Antigravity: the turn returned the plan's quota notice.
- Any turn that uses tools, on any engine. Tool processes are expected to dominate a Worker's memory.
- The Claude adapter with Maru's MCP server attached; the session was opened with no MCP server.
- Kiro's agent after sign-in; signed out, `kiro-cli acp` does not start it.
- Cursor's PSS (`smaps_rollup` not readable).
- A daemon turn through a real provider or through the Claude agent wire; the turn used an in-process fake provider.
- OpenClaw's memory.
- Any figure on the 16 GB host itself, on macOS, or under memory pressure and swap.
- Kiro's Google, GitHub and organization device flows; a completed sign-in on any engine.
