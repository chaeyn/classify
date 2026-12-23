# 0055. One tmux server per Worker, and resume the session on rerun

- Status: accepted
- Date: 2026-12-15
- Issue: #2010
- Related: spec [0093](../specs/0093-worker-tmux-server-and-resume.md), spec [0021](../specs/0021-orchestrated-jobs.md), spec [0027](../specs/0027-classify-server.md), spec [0005](../specs/0005-background-runs.md), [ADR 0013](0013-replace-openclaw-with-classify-server.md), [ADR 0052](0052-connect-key-reach.md)

## Context

Every Worker on a device ran as a window in one tmux session, `maru-runs`, on the default tmux server. Any tmux command, test, crash, or `kill-server` on that server ended every Worker on the device. A Maru Server restart under systemd or launchd ended the same server because it was in the service's process group or cgroup.

The run launcher also shared one server for all Workers, so a process or script that inherited `TMUX` from another server could target the wrong one. When a Worker was interrupted and rerun, the launcher started a fresh agent CLI session with the original prompt. The Worker lost its conversation context and had to rediscover its uncommitted changes.

## Decision

1. **Give each Worker its own tmux server and session named `maru-w-<worker id>`**, selected with `tmux -L <name>`. The existing `tmux_target` format `<session>:<window>` stays; a Worker target is `maru-w-<id>:<run id>` and all code derives the socket from the `maru-w-` session prefix. Non-Worker runs and terminals keep the default server and their current session names. Old Workers on `maru-runs` keep working until they end.
2. **Clear and isolate the tmux environment.** The launch script unsets `TMUX` and `TMUX_PANE` before it runs tmux, passes `-L` to every tmux command, and filters those names from the Worker's lent environment so the Worker only has the `TMUX` its own server sets.
3. **Resume the agent session after an interruption.** On `worker.rerun` of an interrupted Claude Code Worker, locate the run's Claude `.jsonl` transcript by its run marker and start `claude --resume <session id>`. For an interrupted Codex Worker, locate its rollout file and start `codex resume <session id>`. A missing session falls back to a fresh run with the original prompt and a note about uncommitted work. Other endings and engines keep today's rerun.
4. **Keep tmux Workers alive across a Maru Server restart.** The systemd user unit sets `KillMode=process`; the launchd plist sets `AbandonProcessGroup` true. The restarted server reattaches by `tmux_target` and does not settle live Workers as interrupted. ACP and SDK agents still end with the server.
5. **Reap stale Worker servers.** A Worker server exits naturally when its window closes. On start, Maru kills `maru-w-*` sockets that no current Worker row references, and never touches the default server or `maru-term`.

## Consequences

- Killing, crashing, or restarting one Worker's tmux server affects only that Worker. Other Workers stay live and steerable.
- A Worker rerun after `interrupted` keeps its agent context, and a Worker that was never interrupted reruns fresh as before. Session lookup adds transcript file reads on rerun and a remote find on ssh devices.
- A joined device gains the `worker.resume` device request; the primary checks the device feature list and falls back to `worker.start` on an older device. The target format stays readable by both releases.
- Under systemd and launchd, tmux servers outlive an explicit `stop` of Maru Server until their Workers end. That is intentional so the next start reattaches; the reaper cleans servers whose Worker rows are gone.
- Each tmux server costs about 5 MB, measured on the home server.
- No database migration is needed; `tmux_target` strings already carry the session name.
