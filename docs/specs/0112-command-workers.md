# 0112. Command Workers with a live Markdown progress view

- Status: accepted
- Issue: #2457
- Related: spec [0021](0021-orchestrated-jobs.md) (Workers), spec [0027](0027-maru-server.md) (Classify Server), spec [0093](0093-worker-tmux-server-and-resume.md) (one tmux server per Worker), spec [0110](0110-worker-folder-guard-and-worktrees.md) (folder guard and worktrees), [ADR 0009](../adr/0009-cleanup-safety-rules.md) (cleanup safety)

## Goal

Long work that is not a coding agent — training runs, VLM or batch inference, evaluations, long builds — runs as a **command Worker** on the primary or an ssh device instead of a detached `nohup`/background shell process. While it runs, the person sees a live Markdown report in the Worker pane, refreshed every N seconds from a file the command writes, with a progress bar for countable work and the last output lines when there is no report yet. The Worker ends on its exit code, can be stopped and re-run, and wakes the owner bot once when it finishes.

## Problem

Bots leave long work as detached shell processes for two reasons:

- The `shell` tool description (`apps/server/src/tools/catalog.ts`) tells bots to detach with `nohup cmd >file 2>&1 &` or `ssh -f -n host cmd >/dev/null 2>&1`. A foreground call is killed after 10 minutes (`SHELL_LIMIT_DEFAULT_MS` in `apps/server/src/tools/run.ts`).
- A Worker can only launch a coding agent CLI (`terminal` / `local-agent` with an agent engine, `apps/server/src/workers/launch.ts`). There is no Worker path for a plain shell command: `workers.kind` has no `command` value and nothing reads progress from the command.

The Worker pane already renders multi-line `progress` as Markdown (`isWorkerProgressReport`, `formatWorkerReport`), `worker` events push row changes to every client, and rows already have device placement, folder, tmux attach, stop, rerun, exit tracking through a run folder, and a finish wake turn for the owner bot.

## Scope

| In | Out |
| --- | --- |
| New Worker kind `command`: a shell command in tmux on the primary or an ssh device | Starting a command Worker from the desktop Start Worker dialog (bots start it from `classify worker start`; the dialog stays agent-only for now) |
| `command`, `progressFile`, `progressEverySeconds` on `worker.start` and Worker rows, CLI flags, DB migration | Joined-device command Workers (refused with a placement error for now) |
| Live Markdown `progress` polled every N seconds from the progress file, output-lines fallback, raw `activity` line | Client-side polling timers (the server pushes `worker` events as before) |
| Exit-code finish (`done` / `failed` / `cancelled`), stop, rerun, terminal attach, no steer, no 10-minute stale timer | New Markdown syntax or parser for progress bars (a bar is Markdown text in inline code or a fence) |
| Shell tool description and kill note, `MARU_COMMANDS_TEXT`, `skills/classify/SKILL.md`, worker guides, spec 0021 | Team rules on a command prompt (no model reads it) |
| Desktop kind label, report-first view, activity-only dock rows | Changing the same-folder Worker guard or worktree defaults |

## Design

### 1. Protocol and database

- `WORKER_KINDS` (`packages/protocol/src/model.ts`) gains `command`. `apps/desktop` kind labels and `packages/maru-jobs/src/schema.ts` (`WORKER_KINDS`) learn `command` too; UI label is "Command" / "명령".
- Migration 100 (name `command_workers`; 99 is `worker_tokens`) rebuilds `workers` so its `kind` CHECK includes `'command'`, and adds nullable columns `command TEXT`, `progress_file TEXT`, and `progress_every_seconds INTEGER CHECK (progress_every_seconds IS NULL OR progress_every_seconds BETWEEN 1 AND 300)`. `prompt` stays `NOT NULL`: for a command Worker the server stores `Run command: <command>` (clipped to `workerStoredPrompt`) so the pane bubble and list rows read naturally.
- `Worker` row gains optional `command`, `progressFile`, `progressEverySeconds`. `workerProgress` and `worker.update`'s `progress` cap rise from 2000 to 4000 characters (`PROGRESS_MAX` 4000); `activity` stays 500.
- `worker.start` params gain optional `command` (1–8000 chars), `progressFile` (relative path, 1–4096 chars), `progressEverySeconds` (integer 1–300), and `prompt` becomes optional in the schema. Server validation:
  - `kind: "command"` requires `command`, refuses `engine`, `model`, `account`, `adapter`, `adapter-arg`, `worktree`, and ignores the bot's Worker engine/model defaults and the worktree setting. A missing `prompt` is filled with `Run command: ...`. Team rules are never added.
  - Other kinds refuse `command`, `progressFile`, and `progressEverySeconds`.
  - `progressFile` is resolved under the Worker folder: absolute paths, paths that normalize outside the folder, empty paths, NUL/newline are refused with `invalid_params`. Default is `.classify-progress.md` in the Worker folder. The absolute device path is exported as `CLASSIFY_WORKER_PROGRESS`.
  - `progressEverySeconds` defaults to 10 when the kind is `command`.
- Capabilities for a live command Worker: `stop`, `rerun`, `terminal`. Started capabilities copy `CAPABILITIES` in `apps/server/src/workers/workers.ts`; ended capabilities stay `rerun`.

### 2. Launch, run, and finish

- `LAUNCH_KINDS` (`apps/server/src/workers/launch.ts`) includes `command`. Placement uses the existing device rules (`--device`, settings device, same-folder guard) without agent installation checks; a joined device is refused with a clear "command Workers run on the primary or an ssh device" placement error. `--folder` and `--env NAME` work as for agent Workers; the folder must exist.
- Launch reuses the Worker's own tmux server and run folder (`maru-w-<id>`, spec 0093): the command text is written to the run folder, `sh -lc <command>` (or `sh -c`, login PATH for tools in profiles) runs from the Worker folder, stdout and stderr are also captured to `<run folder>/output.log`, and `exit_code` / `ended_at` are written when the command exits. `links.logPath` is `<run folder>/output.log`.
- Environment additions for the command: `CLASSIFY_WORKER_PROGRESS` = absolute progress file path, `CLASSIFY_WORKER_ID`, `CLASSIFY_RUN_DIR`. Lent env settings (`--env`) and unset names apply as for other launched Workers; `TMUX`/`TMUX_PANE` stay isolated.
- Exit semantics: exit 0 becomes `done`; a non-zero exit becomes `failed` (unless a stop was requested, then `cancelled`) with `exit code N`; a stop sends C-c, then closes the window, as for agent Workers; a stop requested before exit ends `cancelled`. A missing exit code when the window dies becomes `failed` ("terminal closed without an exit code"). `rerun` starts the same command and progress settings in a new run folder and clears the previous report first.
- A running command Worker stays `running` while its tmux window is alive. Skip the 10-minute stale sweep (`stale`), screen prompt parsing, transcript following, and `needs-input` checks for `kind: "command"`; the process exit code or a dead window is the source of truth. The finish wake turn for the owner bot stays as for other Workers and runs once when the row reaches a terminal status.
- A single command run that outlives the 10-minute shell limit is not a problem for the Worker; it runs until it exits or the person stops it.

### 3. Live Markdown report refreshed every N seconds

- The command writes Markdown to `$CLASSIFY_WORKER_PROGRESS` (atomic replace: write a temp file in the folder, then `mv`). While the command runs, the Worker watcher (2-second tick) reads the file for each command Worker when `progressEverySeconds` has elapsed since its last read. Due Workers on one device are read in one device exec (batched with delimiters) so several Workers on gpu do not add one ssh call each.
- Each read is clipped to 16 KiB before parsing. The stored report is `redactStoredText` then clipped to `PROGRESS_MAX` (4000) characters with a final truncation line `[report clipped]` when it was cut. CRLF is normalized to LF and leading/trailing blank lines are trimmed.
- When the report changed, the server stores it as `progress`, derives a one-line plain `activity` from the first non-empty Markdown line (strip heading hashes, list bullets, task checkboxes, emphasis and backtick markers, collapse spaces, clip to 200 characters), and flushes one `worker` event. Unchanged content updates nothing and sends no event, so idle jobs do not spam clients.
- Missing or empty file: build a fallback report from the last 12 meaningful lines of `<run folder>/output.log` (ANSI escapes and CR stripped, blank lines dropped, each line clipped to 200 characters) inside a Markdown code fence. This lets a script that only prints logs show live output without writing a report; once the file has content, the file wins. Empty reads never erase the last non-empty report.
- On finish or failure, do one final read before settling the status so the final report survives. Keep the last report after the Worker ends; when the Worker failed, append `Failed with exit code N` (or set `progress` to `exit code N` when no report exists). Rerun clears the old report.
- Formatting uses the existing GFM Markdown renderer: headings, inline code, tables, task lists, fenced blocks, links. For countable work the script draws a bar in Markdown, for example `` `[██████░░░░░░░░] 47%` `` with "step 470/1000, loss 0.41, eta 8m"; no new bar parser. For work without a percentage (long build, test run), the script writes the current step or relies on the output-lines fallback.

### 4. CLI, prompts, and docs

- `classify worker start --kind command --title <title> --command <sh> [--progress-file <relative path>] [--progress-every <seconds>] [--folder <path>] [--device <name or id>] [--env NAME]... [--id <id>] [--conversation <id>] [--bot <id>]`. `--prompt` is optional for this kind (filled with `Run command: ...`); `--engine`, `--model`, `--account`, `--worktree`, `--adapter` are refused with a clear usage error. `worker update --progress` accepts 4000 characters. Other CLI subcommands are unchanged; `steer` fails with "this Worker does not take steer".
- Shell tool description (`apps/server/src/tools/catalog.ts`): remove the `nohup` / `ssh -f -n` detach advice. Say a shell call is killed after 10 minutes and that work expected to take more than 2 minutes, or anything to watch (training, VLM or batch inference, evaluation, long build), goes in a command Worker via `classify worker start --kind command ...`; do not detach background processes.
- When the shell call is killed at its limit, append one line to the result telling the bot to start a command Worker for work that takes this long. When the command exits while a background child still holds its output, append the same pointer.
- `MARU_COMMANDS_TEXT` (`apps/server/src/loop/context.ts`) adds one line: work over about 2 minutes or to watch runs as a command Worker with `classify worker start --kind command`; write Markdown (heading, bar in inline code, table, task list) to `$CLASSIFY_WORKER_PROGRESS`; do not poll, the finish wake reports the result; report the title and end the turn.
- `skills/classify/SKILL.md` `## classify worker` documents the command kind, flags, defaults, the `$CLASSIFY_WORKER_PROGRESS` path, a small Markdown template, that the server reads progress and exit code on primary and ssh (a command on an ssh device must not call `classify worker update`), and that it has no steer. `skills/maru-jobs/SKILL.md` and `docs/guide/run-a-worker.md` (and its `docs/ko` twin) gain a "long command as a Worker" section. Spec [0021](0021-orchestrated-jobs.md) "What is a Worker" lists a command Worker and replaces the "no exec kind" line; spec [0027](0027-maru-server.md) §2.3 mentions the command kind.

### 5. Desktop

- kind label for `command` ("Command" / "명령"); Worker pane report (conversation) view is the default view for a command Worker even when the global view preference is Terminal; Terminal stays one click away through the existing attach capability.
- `RecordTranscript` renders the live multi-line `progress` report as Markdown and updates on `worker` events. The instruction bubble shows `Run command: ...`; no follow-up composer because `steer` is absent from capabilities.
- Dock and finished rows never show raw Markdown: `workerActivityLine` prefers a one-line `activity` over a multi-line `progress` in every status (live and finished), and falls back to the first plain line of a multi-line report when activity is missing.
- No time-based bar in the client: the server's `worker` event is the refresh. The pane keeps showing the last report after the Worker ends.

## Security and approvals

- Starting a command Worker is the same trust class as the bot's existing `shell` tool and other Worker starts: the bot already runs shell commands and starts agent Workers with full access in a folder. No new credentials or network calls are added. Approvals stay as they are for `shell`.
- Command text, progress report, and the fallback output are stored as Worker data (redacted with `redactStoredText`, capped), visible to the owner bot and the person. Lent `--env` secrets are passed to the command environment as for agent Workers and are not copied into Worker rows.
- The progress path is validated inside the Worker folder; the server only reads the resolved file (and `<run folder>/output.log`), never an arbitrary path from the command.
- Docs and fixtures use synthetic titles, commands, and paths; no host names or personal data in the public repository.

## Test plan

- Protocol schema tests: `command` kind, optional `prompt` and new `worker.start` fields, foreign-kind refusals, progress cap 4000, sample rows and `device-requests` samples refreshed.
- Migration and DB tests: version 99 rebuild accepts `command` kind and the three new columns, keeps existing rows and indexes.
- Server launch tests (tmux test world, primary and ssh): `worker.start --kind command` runs `sh -lc` in the folder, exports `CLASSIFY_WORKER_PROGRESS`, writes `output.log`/`exit_code`; exit 0 -> `done`, exit 7 -> `failed` with `exit code 7`, stop -> `cancelled`, rerun -> new run folder and cleared report; joined device refused; engine/model/account/worktree/adapter refused; same-folder guard applies; capabilities are stop/rerun/terminal; steer fails.
- Progress tests with a fake clock and source: file written -> `progress` and plain `activity`, one event; unchanged -> no event and no `updatedAt` change; missing file -> fenced last-12 output lines fallback; empty read does not erase; over-cap clip with `[report clipped]`; secret redaction; final read before settle; batch read across two Workers on one device; silent command Worker stays `running` past 10 minutes while its window is alive; dead window settles.
- CLI tests: `--command`, `--progress-file`, `--progress-every`, optional `--prompt`, refused flags, usage text, `worker update` 4000-char progress.
- Desktop tests: command kind label, report view default with Markdown bar, table, task list and live `worker` event update, no steer composer, dock/finished rows show plain activity (not Markdown), instruction bubble shows `Run command: ...`.
- Prompt/tool tests: shell tool description no longer mentions `nohup` / `ssh -f -n`; killed-at-limit and held-output notes point to command Workers; `MARU_COMMANDS_TEXT` names command Workers; skill/doc snapshots if present.
