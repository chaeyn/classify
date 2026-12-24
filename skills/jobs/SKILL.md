---
name: jobs
description: Write and update Worker records under work/jobs so every Classify client shows live Workers (local agents, cloud agents, CI/PR). Use when launching background or tmux agents, Cursor Cloud Agents, or GitHub Actions/PRs the bot waits on. Present these to humans as Workers; the CLI package is `@chaeyn/classify-jobs`.
---

# jobs (Workers)

Keeps one JSON **Worker** record per orchestrated task in the bot workspace at `work/jobs/<id>.json` (spec 0021). Classify Desktop merges these with native Gateway subagent and cron sources and shows them as Workers (inline rows + Worker pane). Write a record only for work handed to another agent or system (a local or cloud agent, CI, a PR); the bot's own shell commands are not Workers.

Script folder: the `scripts/` next to this file. `$SKILL` is this folder's path.

## Safety

- Never put secrets, tokens, cookies, or personal host paths in Worker records.
- Progress lines stay short and redacted. Log paths are relative workspace paths when possible.
- Adapters are optional. They use credentials already available in the environment (`gh`, Cursor agent APIs) and never commit those values.
- Fixtures and examples use synthetic ids (`test-box`, `example.com`).

## CLI

Dependency-free Node scripts (no npm install inside the skill). Invoke `job.mjs` and `launch.mjs`; product language is **Workers**.

```bash
node $SKILL/scripts/job.mjs start --id <id> --title "…" --kind local-agent [--where-kind gateway|node|cloud|unknown] [--where-label "gateway host"] [--session agent:<id>:main] [--agent <agentId>] [--progress "…"] [--url https://…] [--pr-url https://…] [--log-path work/jobs/<id>.log] [--stoppable] [--native-ref session:…] [--jobs-dir <dir>]
node $SKILL/scripts/job.mjs update --id <id> [--status running|waiting|blocked|queued] [--progress "…"] [--url …] [--pr-url …]
node $SKILL/scripts/job.mjs finish --id <id> --status done|failed|cancelled [--progress "…"]
node $SKILL/scripts/job.mjs list [--status running] [--json]
node $SKILL/scripts/job.mjs reconcile [--jobs-dir <dir>]
```

`reconcile` settles tmux Workers whose supervisor is gone: a closed window finishes the record as `done`, an exited agent as `done` or `failed` by its exit code, and a Claude Code session whose last turn ended as `done`. It also refreshes a Claude Worker's `transcript`. The launcher runs it before each launch; run it from a heartbeat or cron on the Gateway host to settle Workers sooner.

Default `--jobs-dir` is `work/jobs` under the current working directory (the agent workspace). Override with `CLASSIFY_JOBS_DIR` (the legacy `MARU_JOBS_DIR` is still read) or `--jobs-dir`.

`start` for `local-agent` / `terminal` declares `capabilities` and a `control` file channel at `work/jobs/<id>.control.json` so Desktop can steer/stop.

## Launcher wrapper

Start any agent CLI in tmux (or as a plain child process) under a supervisor that keeps the Worker record live and applies Desktop's follow-ups, stop, and release from the control inbox:

```bash
node $SKILL/scripts/launch.mjs \
  --id 20261117-demo \
  --title "Demo local agent" \
  --engine claude \
  --prompt "…" \
  --cwd . \
  [--bin /path/to/any-agent-cli] \
  [--agent <agentId>] [--session agent:<id>:main] \
  [--tmux-session jobs] \
  [--runs-root ~/.maru/runs|none] \
  [--no-tmux] \
  [--wait]
```

- The CLI starts the supervisor in the background and returns once the agent runs. With a systemd user manager it runs as its own transient unit (`systemd-run --user --collect -p KillMode=none`), so cleaning up the caller's process group or cgroup does not kill it; otherwise it is a detached child. `--wait` runs the supervisor in the foreground until the agent exits.
- The record carries `instruction` (the prompt), `engine`, and a redacted `output` tail (escape codes stripped, credential-looking lines replaced with `[redacted]`), refreshed about once a second. Classify shows them as the Worker's conversation.
- Claude Code (`--engine claude`, including a `--bin` wrapper script that execs Claude Code, or any `--bin` named `claude`) starts with `--session-id <uuid>`, which the record keeps as `claudeSessionId`. The supervisor reads that session's JSONL under `CLAUDE_CONFIG_DIR` and `~/.claude` `/projects/` (a wrapper may set its own config dir) and keeps the record's `transcript` in step: prompts, replies, and one row per tool call with its outcome. When the latest turn ends (`stop_reason: end_turn`) the Worker is `done`; a follow-up opens it again. Other engines have no transcript, so Classify shows their terminal.
- With tmux: window `jobs:<id>` and `attach: { kind: "tmux", target }`. The launcher also registers the window as a spec 0005 run under `--runs-root` (default `MARU_RUNS_ROOT`, else `~/.maru/runs`; `none` turns it off) with `notify=0`, and pipes the output to that run's `tty.log` (`work/jobs/<id>.log` links to it). Classify lists the run at that location, so Take control opens it in a terminal pane. Point `--runs-root` at the root set for this machine in Settings → Workspaces (remote hosts default to `~/dev/maru-runs`).
- With `--no-tmux`: the agent is the supervisor's child; follow-ups are written to its stdin, one line each.
- Control actions: `steer` → `tmux send-keys` (or stdin), `stop` → kill the window or the child and `finish` as `cancelled`, `release` → ack. The agent exiting finishes the record as `done` (or `failed` on a non-zero exit without tmux).
- Engines: `claude` → `claude`, `cursor` → `cursor-agent`. `--bin` runs any other CLI; `--engine` then only names it. The prompt is passed after `--`.

## Optional adapters

Optional helpers for Workers the daemon cannot observe on its own: a Cursor Cloud Agent or a GitHub Actions run / PR. The adapter never writes a Worker record. The daemon is the only writer: it spawns the adapter's `watch` while the Worker is live, the adapter mirrors the provider into the row through the daemon's socket, and the daemon stops the child when the Worker ends.

```bash
classify adapter key set cursor-cloud      # reads the key from a prompt or stdin, seals it, never echoes it
classify adapter key set github
classify adapter key rm cursor-cloud
```

- The key is sealed in the daemon's secret store and passed to the adapter child in its environment only (`CURSOR_API_KEY`, `GH_TOKEN`). It is not in any Worker row, event, message, or log.
- `watch` drains `worker.inbox` over the daemon socket (`CLASSIFY_SOCKET`, or legacy `MARU_SOCKET`, else `$MARU_HOME/server.sock`) each pass, applies `steer` / `stop` / `rerun` at the provider, then writes the provider's status, progress, and links into the Worker. It repeats every `--every` seconds (default 30, at least 1) until the Worker is done, failed, or cancelled.
- A Worker whose adapter has no key becomes `needs-input` with the command to run. An adapter that exits non-zero while the Worker is still live finishes it as `failed` with `adapter exited with code N`.
- Start one through `worker.start` with an `adapter`, or the CLI:

```bash
classify worker start --id <id> --title "…" --kind cloud-agent --prompt "…" --adapter cursor-cloud --adapter-arg agent-id=<cloud-agent-id> [--adapter-arg every=30]
classify worker start --id <id> --title "…" --kind ci --prompt "…" --adapter github --adapter-arg repo=owner/name --adapter-arg run-id=<id>
classify worker start --id <id> --title "…" --kind pr --prompt "…" --adapter github --adapter-arg repo=owner/name --adapter-arg pr=<number>
```

### Cursor Cloud Agents

```bash
CURSOR_API_KEY=… node $SKILL/adapters/cursor-cloud.mjs watch --id <worker-id> --agent-id <cloud-agent-id> [--every 30]
```

- Uses the Cloud Agents API (`https://api.cursor.com/v1/agents/…`) with the user's own API key (Bearer). The key is never written to a record or printed. `CURSOR_API_BASE` overrides the host for tests.
- Status comes from the agent's latest run (`CREATING` → queued, `RUNNING` / `WAITING_FOR_BACKGROUND_WORK` → running, `FINISHED` → done, `CANCELLED` → cancelled, `ERROR` / `EXPIRED` → failed). The agent URL and the run's PR URL become links.
- Controls: `steer` → `POST /v1/agents/<id>/runs` (`delivery: "steer"` while a run is live, otherwise a follow-up run); `stop` → cancel the live run; `rerun` → a new run with the previous task.

### GitHub Actions / PR

```bash
node $SKILL/adapters/github.mjs watch --id <worker-id> --repo owner/name --run-id <id> [--every 30]
node $SKILL/adapters/github.mjs watch --id <worker-id> --repo owner/name --pr <number> [--every 30]
```

- Uses `gh` with the user's existing auth. Never prints tokens.
- An Actions run is a `ci` Worker: status from `gh run view`; `rerun` → `gh run rerun` (`--failed` when it failed); `stop` → `gh run cancel`.
- A PR is a `pr` Worker: waiting while open (progress shows the check summary), done when merged, cancelled when closed; `rerun` re-runs the failed runs on the PR's head branch. A pull request cannot be cancelled, so `stop` reports that and leaves the Worker live.

## Long command as a Worker

For training, batch inference, evaluations, or a long build that is not an agent CLI, start a `command` Worker through the server CLI instead of a detached shell process:

```bash
classify worker start --kind command --title "Evaluation" --command "python eval.py" --progress-file reports/progress.md --progress-every 10
```

Write Markdown to `$CLASSIFY_WORKER_PROGRESS` with an atomic replace (temp file, then `mv`), and let the command exit with its result code. The server reads the report and exit code on the main device and ssh devices; it becomes **Done** on exit 0 and **Failed** with the exit code otherwise. A command Worker has stop, rerun, and terminal, and no steer.

## When to use

1. Before a long local/cloud/CI wait, `start` a Worker (or use `launch.mjs`).
2. While working, `update` progress occasionally (at least before the Desktop stale TTL, default 15 minutes).
3. On completion, `finish` with the terminal status.
4. Prefer this over ad-hoc notes in chat so every Classify device sees the same live Worker.
