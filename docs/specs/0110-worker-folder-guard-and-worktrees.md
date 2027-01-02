# 0110. One Worker per folder, with a git worktree option

- Status: accepted
- Issue: #2381
- Related: spec [0021](0021-orchestrated-jobs.md) (Workers), spec [0093](0093-worker-tmux-server-and-resume.md) (one tmux server per Worker), [ADR 0009](../adr/0009-cleanup-safety-rules.md) (worktree cleanup)

## Goal

Two Workers on one device do not share a checkout by accident. Starting a second Worker in a folder that already has an active Worker on that device fails with the running Worker named, unless the start asks for its own git worktree.

## Scope

| In | Out |
| --- | --- |
| Same-folder guard on the selected device in `worker.start` | Locking a folder across devices |
| `worktree` on `worker.start` and the CLI `--worktree` / `--no-worktree` flags | Changing existing git worktrees or branches |
| `worktree` setting as the default per-Worker worktree in a git folder | A desktop setting control in this change |

## Design

- The guard runs after placement picks a device and before the Worker row is created. It matches active Workers (`status NOT IN ('done', 'failed', 'cancelled', 'stale')`) by device and folder, ignoring trailing slashes.
- A match refuses the start with `conflict` and names the Worker, folder, and device. The message tells the caller to use `worktree` or another folder.
- `worker.start` takes an optional `worktree` boolean. `true` creates a worktree, `false` skips it, and omitted follows the `worktree` setting (default off).
- With worktree enabled, the server runs `git -C <folder> rev-parse --show-toplevel` on the selected main or ssh device. A git folder gets a new worktree at `<repo parent>/wt/<worker id>` on branch `worker/<worker id>` from `HEAD`. The Worker's stored folder is the worktree path, so reruns stay there.
- An explicit `worktree: true` in a folder that is not a git repository fails with `invalid_params`. A joined device refuses an explicit worktree; the setting falls back to the requested folder there.
- A default worktree setting in a non-git folder falls back to the requested folder. The same-folder guard still applies.

## Security

Paths and branch names come from the validated Worker id and the device's git output, and pass through the runner shell quoting. No new credentials or network calls are added.

## Test plan

- `workers/place.test.ts`: the folder guard compares device and normalized folder.
- `workers/launch.test.ts`: a second Worker in the same folder conflicts and creates no row; another folder starts; `worktree: true` creates the worktree and branch and runs there; a non-git folder is refused; the setting creates per-Worker worktrees in git folders, falls back in a plain folder, and `worktree: false` overrides it.
- `cli/worker.test.ts`, `cli/settings.test.ts`, `settings/settings.test.ts`: CLI flags, setting storage, and events.
- Protocol schema tests accept the optional boolean and reject non-booleans.

For bot-launched coding tasks tied to a user request, see [0136](0136-request-workers.md). The scheduler prefers separate git worktrees and queues conflicting folders when isolation is unavailable. Interactive starts retain the setting and conflict behavior above.
