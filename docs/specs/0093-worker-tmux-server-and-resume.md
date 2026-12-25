# 0093. One tmux server per Worker, and resume the session after an interruption

- Status: accepted
- Date: 2026-12-15
- Issue: #2010
- Related: spec [0021](0021-orchestrated-jobs.md) (Workers), spec [0027](0027-classify-server.md) (Maru Server, Workers, terminals), spec [0005](0005-background-runs.md) (runs and tmux targets), spec [0048](0048-joint-update.md) (feature lists), spec [0088](0088-connect.md) (terminal state sync), [ADR 0055](../adr/0055-worker-tmux-server-and-resume.md)

## Goal

A tmux command, crash, or test on one Worker cannot end another Worker. A Worker that was interrupted continues its own agent session when it is rerun, so it keeps the work it already did and sees its uncommitted changes. Running Workers survive a Maru Server restart.

## Problem

All Workers on a device shared one tmux server (`maru-runs` on the default socket), so any tmux command, test, or crash on that server ended every Worker at once. A Maru Server restart under the service manager killed the same server. On rerun after `interrupted`, the launcher started a fresh agent session without `--resume`, so the Worker lost its context and had to rediscover its own uncommitted changes.

## Decisions

1. **One tmux server per Worker.** Each Worker gets its own tmux server and session named `maru-w-<worker id>` on the socket `-L maru-w-<worker id>`. The existing target format stays `<session>:<window>`, so a new Worker target is `maru-w-<id>:<run id>`; a legacy Worker target is `maru-runs:<run id>`. The prefix `maru-w-` is reserved for Worker servers. Non-Worker runs stay on `maru-runs` on the default server. Local desktop terminals use the `maru-term` session on its own socket `-L maru-term` (updated 2026-12-22, issue #2389); remote terminals stay on `maru-term` on the default server.
2. **The Worker shell sees only its own tmux server.** The launcher unsets `TMUX` and `TMUX_PANE` before it calls tmux, and every tmux call in the launch script carries `-L <worker session>`. Inherited and lent environment values named `TMUX` or `TMUX_PANE` do not reach the Worker's process; the Worker gets the `TMUX` that its own tmux server sets.
3. **Every caller finds the Worker's server.** The session name decides the socket: a session whose name starts with `maru-w-` uses `-L <session>`; any other session uses the default socket, except the local desktop `maru-term` session, which uses `-L maru-term`. Remote terminals keep the default socket. The runner, server, ssh source, terminal attach, Connect terminal state, and joined device requests use this rule for launch, discovery, capture, steer, stop, attach, and listing. Remote discovery lists the default server and every `maru-w-*` server named by a run's `tmux_target` in the same shell round trip.
4. **Old Workers keep working.** A target on `maru-runs` or another non-`maru-w-` session still reads from the default socket, so Workers started before this change keep their terminal, steer, stop, and listing until they end. There is no mass move. A rerun of an old Worker launches on that Worker's own new server. Remote terminals never move. Local `maru-term` windows left on the default server after the upgrade simply become invisible; restored panes show as ended and offer a new terminal, and the default server is neither listed nor killed for them.
5. **The server exits with the Worker and stale servers are reaped.** A Worker server holds one session and one window; when the Worker stops or its agent exits, the window closes and tmux exits the server. A failed launch closes its window. On server start, the reaper kills every `maru-w-*` server on the device that no current Worker row names; it never touches the default server or `maru-term`.
6. **Rerun after `interrupted` resumes the session.** Before it drops the old window, the launcher reads the previous run's state, including a legacy Worker target on `maru-runs` and a run whose tmux server is gone. When the previous run is `interrupted` (its window vanished without `ended_at`, `exit_code`, `result.md`, or `.done`), it finds the run's transcript by the run marker `/run id/result.md` in the first user message, including a message that Claude Code wrapped in its slash-command tags:
   - Claude Code: the `.jsonl` file under the Claude projects folder; its file stem without `.jsonl` is the session id.
   - Codex: the rollout `.jsonl` file under the Codex sessions folder; the session id is `payload.id` of its `session_meta` line (the UUID in the rollout file name is the fallback).
   - The Worker's Claude account folder is used when the Worker has an account. The lookup works on the primary, on an ssh device (the same remote find as transcript following), and on a joined device through a `worker.resume` device request.
   It then launches the same Worker, folder, owner, and account with `claude --resume <session>` or `codex resume <session>` and a short continue prompt (`Continue the task where you left off...`). When resume is not possible (the session is missing, the previous run or its folder is gone, or its state or target cannot be read), the launcher or joined device logs one `worker-rerun` line with the Worker id and reason, and falls back to a fresh run with the original prompt plus a note to check the workspace for uncommitted work. A rerun after `done`, `failed`, or `cancelled` starts fresh from the original prompt as today. ACP engines keep today's rerun; SDK Workers already resume their own session.
7. **A server restart keeps tmux Workers running.** The service settings stop the service manager from killing the rest of the unit's processes when Maru Server restarts, and the new server reattaches by tmux target on start instead of settling Workers as interrupted. Under systemd the user unit sets `KillMode=process`: a restart or stop signals only the main process, so each Worker's tmux server and agent stay alive, and the restarted server reads their live windows again. Under launchd the plist sets `AbandonProcessGroup=true`, so launchd does not kill the remaining processes in the job's process group when the job exits, and `KeepAlive` starts the server again. An update runs the new build's `maru service install --update`, which rewrites the unit or plist only when its template changed; the restart helper reloads systemd units and boots the launchd job out and back in, so the new settings take effect without a manual reinstall. Processes left behind by an explicit stop exit when their Worker ends; the next start reattaches to any still running. ACP and SDK agents run inside the server process and keep today's restart behavior.
8. **Resource cost.** Each tmux server costs about 5 MB, measured on the home server. This is acceptable for the isolation it buys.

There is no automatic rerun of tmux Workers today. If one is added after a host tmux or server restart, it uses the same resume decision as `worker.rerun`.

## Design details

### Worker session name

`workerSession(workerId)` is `maru-w-<workerId>` when the id uses only `A-Za-z0-9._-` and fits 64 characters; otherwise it is `maru-w-<16 hex chars of sha256(workerId)>`. The name is safe as a tmux socket name and as part of `tmux_target`. All places derive the socket with `socketOfSession(session, local)`: `session` starting with `maru-w-` returns `session`; on a local source `maru-term` returns `maru-term`; anything else returns null (the default server). Remote sources pass `local = false`, so their `maru-term` stays on the default server.

Local terminal creation, listing, attach, input, resize, close, stale-viewer reaping, foreground reads, and cleanup call every local server operation with `-L maru-term`. The open script starts that server itself when it is missing, so its priority is the app's normal priority. The app never creates, lists, or kills the default tmux server for local terminals.

The launch script receives the Worker session as `place.session`. It writes `tmux_target` as `<session>:<key>` as before and uses `tmux -L <session>` for `has-session`, `new-session`, `new-window`, `wait-for`, `pipe-pane`, and `kill-window`. The cleanup trap and `abandonLaunch` use the same socket. The stop path already kills the window; the server exits when its last window closes.

### Scratch TMPDIR

Every run folder has a `tmp/` folder (mode 0700). `run.sh` exports `TMPDIR` to that folder after it sources `env.sh`, so a tmux Worker keeps scratch with its run under the runs root even when the inherited environment sets another `TMPDIR`. Local ACP and SDK Workers use `<data dir>/tmp/workers/<worker id>` and each bot run uses `<data dir>/tmp/bots/<bot id>` (ADR 0064).

### Clients and compatibility

- `worker.tmux` still holds `<session>:<window>`. Old apps and servers read it as before.
- The runner's `TmuxTarget` still holds `session` and `window`; a shared helper adds `-L` from the session name to every tmux invocation and terminal pty command.
- A joined device derives its Worker socket from the `worker` id in `worker.start`. Its `worker.resume` request is new; the primary checks the device feature list and falls back to `worker.start` on a device that does not list it, so an old joined device still reruns fresh. Both sides stay readable across updates because the target format did not change.
- A Worker request that names a legacy `maru-runs` session still uses the default socket, which is how old Workers finish cleanly.

## Security

- Worker session names are validated and shell-quoted; `-L` receives only the validated name. The existing checks in `parseTmuxTarget` apply unchanged.
- A reaped server is killed only when its socket name starts with `maru-w-` and no Worker row references it.
- No prompt, transcript, or environment value is logged or written to the Worker row by this change.

## Test plan

All tests use private `TMUX_TMPDIR` sockets, never the default tmux server.

- Runner: worker session names and socket selection; launch script uses `-L`, writes `maru-w-<id>:<key>`, and unsets `TMUX`/`TMUX_PANE`; local discovery lists windows from worker sockets; remote discovery lists default and worker sockets in one script; terminal attach creates viewers on the Worker's socket.
- Server: two Workers on private sockets; killing one Worker's tmux server (`kill-server` on its own socket) ends only that Worker while the other keeps running and steers; stop closes the Worker server; old `maru-runs` Worker still steers and stops; stale `maru-w-*` server is reaped on start and `maru-runs`/`maru-term` are untouched.
- Resume: an interrupted Claude Code Worker reruns with `claude --resume <session>` and the continue prompt, including a slash-command prompt and a legacy `maru-runs` target after its tmux server is gone; an interrupted Codex Worker reruns with `codex resume <session>`; a missing session or gone previous run starts fresh with the original prompt plus the uncommitted-work note and logs `worker-rerun` with the reason; a done or cancelled Worker reruns fresh; an interrupted Worker with an account resumes in the same Claude account folder.
- Server restart: a running Worker on its own server stays `running` across a daemon restart and keeps steering; the systemd unit has `KillMode=process` and `OOMPolicy=continue` and the launchd plist has `AbandonProcessGroup` true; an update rewrites a unit whose template changed and leaves an unchanged one alone.
- Joined device: a Worker starts on its own server; rerun after interruption resumes through `worker.resume`, and an old device without the request falls back to `worker.start`.
- Terminal: terminal open and `terminal.openState` find a Worker on its own server and stream its screen and input.
