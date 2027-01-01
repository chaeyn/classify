# 0021. Workers (device-independent live work)

- Status: draft
- Milestone: M2 (Desktop workspace)
- Issue: #232, #252 (control gaps), #293 (one Worker list per chat), #258 (Workers are delegated agents only), #259 (terminal Workers in the pane), #1499 (team chat lists every member's Workers)
- Related: [PRODUCT.md](../PRODUCT.md) §4.9, [DESIGN.md](../../DESIGN.md), specs [0005](0005-background-runs.md)·[0013](0013-m2-workspace-shell.md)·[0018](0018-bot-first-conversations.md)·[0020 memory/artifacts on #214](https://github.com/chaeyn/maru/pull/214), OpenClaw docs (exec / process, subagents, agents.files, automations)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

## Decisions

Owner request for #232 (2026-11-17), updated the same day: call them **Workers**. Maru stays generic and open source; no personal hosts, paths, or tokens in records, fixtures, or docs.

| # | Topic | Decision |
| --- | --- | --- |
| a | Truth | One Worker per bot, stored as a `workers` row on Maru Server (spec 0027 §3.2). Every Maru client reads the same set. |
| b | Writers | Bundled skill + dependency-free CLI (`skills/jobs`, `maru-job start\|update\|finish\|list`) plus optional launcher / cloud / CI adapters. Present as Workers in docs/UI; CLI package name stays `maru-jobs`. |
| c | Native merge | Workers are rows, not merged from other sources: the server starts the ones it launches, and a delegated agent is `local-agent` wherever it runs. Routine runs are shown from the routines table (spec 0027 §2.3). |
| d | UI | One Worker list per conversation, pinned above the composer (like Aside's subagent list), plus a "Started Worker" step in the turn that started each one (#293). Click opens a **Worker pane** (split or full) with live output and kind-aware controls. Roster subtitle shows active Worker count + most important one. One **Workers** rail list replaces Activity / Runs. Status changes show only in that list, never as rows of their own (desktop notifications still fire); stale TTL → `stale` + dismiss. |
| e | Control | Rows declare `capabilities`: steer, stop, and rerun are `worker.steer` / `worker.stop` / `worker.rerun` methods; adapters drain requests with `maru worker inbox`. Unsupported controls are hidden. |
| f | Retention | The server's daily job prunes ended Workers older than 30 days (spec 0027 §2.5). |
| g | Ship order | Three stacked PRs (below). |

## Goal

On any device, opening Maru shows every Worker a bot is orchestrating, live: local coding agents, cloud agents, CI runs, and PRs it is waiting on — and lets the owner steer, take control, or stop when the kind supports it.

### What is a Worker

A Worker is work the bot hands to another agent or system and then tracks. Nothing else is a Worker.

| Worker | Not a Worker |
| --- | --- |
| A local agent CLI started through the `maru-jobs` launcher (Claude Code, Cursor, Antigravity, any `--bin`): a `local-agent` or `terminal` Worker | The bot's own `shell` tool calls, foreground or background (a step of its turn, spec 0027 §2.3) |
| A cloud agent (Cursor Cloud and similar): a `cloud-agent` Worker | A routine run (shown from the routines table, spec 0027 §2.5) |
| A delegated agent the server starts itself | The bot's own tool calls (poll, log, kill) on its background command |
| A shell command the bot starts as a `command` Worker for long work (training, inference, evaluations, long builds), spec [0112](0112-command-workers.md) | A short command the bot runs in its own `shell` tool call |
| A CI run or PR the bot tracks (`ci`, `pr`) | |

The bot's own tool work shows in its turn, in the "Worked for" disclosure above its reply, one step per tool call like every other tool. A plain command is a Worker only when it is started as a `command` Worker; a one-off `shell` tool call is never a Worker.

## User stories

- I open Maru on a second device and see the same live Workers for a bot within seconds.
- The chat shows the bot's Workers as one list above the composer, and the turn that started each one says so; I click a Worker and get a Worker pane with output and controls.
- I launch a local coding agent with the wrapper, steer it from Maru, and watch it finish with the right status.
- Optional adapters keep a Cursor Cloud Agent and a GitHub Actions / PR Worker updated without personal config in the repo.
- Finished work becomes a quiet system event; a Worker that stops reporting shows as stale and I can dismiss it.

## Scope

| In | Out |
| --- | --- |
| Spec 0021 + shared `@chaeyn/classify-jobs` schema / validate / control | Copying or patching OpenClaw |
| Desktop list + watch + steer/stop/take-control/release over `worker.*` | Replacing tmux run attach (spec 0005) — Workers reuse it for take control |
| Skill CLI + launcher control pickup + optional cloud/CI adapters | Mandatory cloud credentials in Maru |
| Workers UI (inline rows, Worker pane, roster subtitle, rail list, stale, events) | Multi-human shared bots |

## Design

### Worker row

A Worker is a `workers` row on Maru Server (spec 0027 §3.2), read and written through `worker.list / start / steer / stop / rerun / dismiss`. There is no record file: the server is the only writer of a status, and every client reads the same row. Product language is **Workers**.

```json
{
  "id": "20261117-demo",
  "title": "Demo local agent",
  "kind": "local-agent",
  "device": "test-box",
  "status": "running",
  "startedAt": "2026-11-17T10:00:00.000Z",
  "updatedAt": "2026-11-17T10:05:00.000Z",
  "progress": "Installing deps",
  "prompt": "Fix the flaky login test and open a PR.",
  "engine": "claude",
  "activity": "Running the tests",
  "tmux": "maru-jobs:20261117-demo",
  "transcriptConversation": "worker-20261117-demo",
  "links": { "url": "https://example.com/job/1", "prUrl": "https://github.com/example/repo/pull/1" },
  "capabilities": ["steer", "stop", "rerun", "terminal", "transcript"]
}
```

| Field | Rules |
| --- | --- |
| `id` | Server id |
| `kind` | `terminal` · `local-agent` · `cloud-agent` · `ci` · `pr` · `command` · `other` (spec 0027 §2.3, spec [0112](0112-command-workers.md); no `subagent` and no `cron`) |
| `status` | `queued` · `running` · `waiting` · `blocked` · `done` · `failed` · `cancelled` · `stale` |
| `device` | The device the Worker runs on, and its folder (spec 0027 §2.12) |
| `capabilities` | Optional; defaults from kind. Values: `steer` · `stop` · `rerun` · `terminal` · `transcript` |
| `prompt` | The task the Worker was given. Shown as the first user turn of the Worker's conversation. |
| `engine` | Optional short name of what runs the Worker (`claude`, `cursor`, `codex`, …). The UI maps known names to "Claude Code", "Cursor", and so on. |
| `activity` | The latest step, worded as an action. |
| `transcriptConversation` | Optional. The Worker's own conversation, drawn with the chat's rows; the daemon stores it from the engine's session file, redacted (spec 0027 §2.3). |
| `tmux` | Optional `session:window`. Take control is `terminal.open` on it and needs it set. |
| `placement` | Why the Worker ran where it did ("pinned for this job", "most free memory", …). |
| Secrets | Forbidden in title, progress, links, or any other field (the validator rejects common token shapes) |

Package: `@chaeyn/classify-jobs` keeps the schema helpers the skill CLI and the adapters share (stale TTL, roster pick). The server owns the rows.

### Control

| Capability | Delivery | Who consumes |
| --- | --- | --- |
| `steer` | `worker.steer` writes to the agent's input at once | The daemon on the Worker's device |
| `stop` | `worker.stop` records the request on the row; every client shows "Stopping…" until the Worker ends | The daemon |
| `rerun` | `worker.rerun` starts the same prompt again where the engine or adapter supports it | The daemon |
| `terminal` | `terminal.open` on the Worker in control mode; release hands the keyboard back (spec 0027 §2.7) | The pane |
| Adapter requests | `maru worker inbox` when the adapter asks | `adapters/cursor-cloud.mjs` and `adapters/github.mjs` on each `sync` / `watch` pass |

A control shows only when the Worker has the capability; the others are hidden, never shown broken.

**Requests for an adapter.** Steer, stop, and re-run requests for a cloud or CI Worker wait on the server until the adapter asks for them with `maru worker inbox` (spec 0027 §2.3), so adapters keep no file protocol.

**Stops the server sees.** A Claude Code Worker in tmux ends as `failed` when its transcript or screen shows an `API Error:` line and no spinner is up, with that line in `progress` and in the inbox notice. A dead engine is never read back as `running` because its screen is readable. Completion files are trusted only in the assigned run folder. A Worker whose real work does not change (transcript rows or turn state, `progress`, `activity`, or the screen) for 10 minutes becomes `stale`; metadata-only transcript lines do not count as activity, so an ambiguous or silent Worker surfaces as `stale` rather than spinning or being marked successful. The owning bot gets a turn, and the person gets no notice. Any real change puts it back to `running`. A running Worker on a working screen is not closed on timeout alone. A `stale` Worker whose run ends, including when Maru Server restarts and its agent process ends, becomes `done`, or `cancelled` when a stop was requested, on the primary, a joined device, and an ssh device alike. An ssh device has no `maru` command, so its Worker never reports with `maru worker update`; the server reads its transcript instead, and bots are told not to ask for it. ACP engines have no such timer yet.

**Take control.** `terminal.open` on the Worker returns a short-lived ticket (spec 0027 §2.7). With tmux, the launcher also registers its window as a spec [0005](0005-background-runs.md) run under the runs root (`--runs-root`, `MARU_RUNS_ROOT`, else `~/.maru/runs`; `notify=0`, since the Worker row reports the finish). Desktop switches the Worker pane to Terminal and asks that terminal for the keyboard as soon as it attaches. Release hands the keyboard back. A Worker on a device that is not a location shows the `tmux attach` command instead.

### Read path (Desktop)

1. `worker.list` for the bot (`{ bot }`) or team (`{ team }`, falling back to one `{ bot }` call per member on older servers without `team` support) (spec 0027 §2.4), with a `worker` event for each status change.
2. Apply stale TTL (default 15 minutes without update on non-terminal status).
3. Ownership comes from the row: in a 1:1 chat a Worker is listed only under the bot whose turn started it (spec 0027 §2.3), so a bot switch never shows the previous bot's Workers. In a team chat, the Workers list shows every member's Workers that are still open or finished in the last day, with running Workers first, team-started ones first within each group, and newest start time first; each row shows its owner bot's avatar and name, and actions (open, stop, dismiss, steer, re-run, take control) target the owner bot. Opening the Workers list from a team opens a team view rather than the leader's bot computer, and opening one Worker opens it in its owner's context.
4. The renderer stops its Workers watch and the roster-subtitle poll while the window is hidden and reads once when it is shown again. Notifications do not depend on these polls.

### Write path (skill)

Agents and launchers report through the CLI: `maru worker start / update / finish / inbox / ls / steer / stop / rerun` (spec 0027 §2.1). The server owns the row; a remote client reads the same row through `worker.list`.

### Wake turns and coalescing

A Worker that ends, fails, or goes stale, and a tracked PR that changes state, start a `worker` turn for the owner bot in the Worker's conversation. A `worker` turn's final answer stays in the turn record (`turns.answer`) and is never written as an assistant message. A worker turn that posts nothing therefore leaves no assistant message, no unread count, no notice, and no "Worked for" row. To report something, the bot runs `classify send <text>`, which posts a visible message in a 1:1 or team chat; `classify send --quiet` ends the turn with nothing posted. The system note for a `worker` turn says the final answer is not shown and that reports use `classify send`.

While a work turn is active in the conversation, Worker and PR wake events coalesce into one queued `worker` turn. Its `turns.prompt` holds the event lines joined by newlines, and each later event appends a line to that prompt instead of starting another turn. An event already acknowledged by the running turn is dropped. A Worker end counts as acknowledged only when the running turn has a completed structured worker step for that Worker that is not `Started Worker`, a completed `classify worker update` or `finish` command with an ended status for that Worker, or an assistant or progress message that states the Worker id and its end next to it. Shell steps that start, list, or poll Workers do not count. A PR event counts as acknowledged when a step or message for that PR mentions its number. A newer PR state replaces the queued line for the same PR. Non-worker turns keep their existing queue behavior.

Each model call of the running work turn appends the queued `worker` turn's unacknowledged lines as a cue after the conversation, together with the handoff cue when one applies. A line acknowledged in the running turn drops out of that cue and out of the queued turn before it runs. Queued user and bot turns keep their order behind the `worker` turn.

The PR watch keeps the `checks-failed` and `checks-passed` wakes from #1442. A `merged` or `closed` state starts no wake turn when the owner bot already handled that PR in the Worker's conversation since tracking began: a bot-authored step or message there mentions the PR number or its URL.

### Finishing without a supervisor

The daemon is the only writer of a Worker's status (spec 0027 §2.3): a tmux window that is gone or an agent that exited ends the Worker as `done` (`failed` on a non-zero exit). A Claude Code turn ends when `result.md` or `.done` is present in the assigned run folder, or when the transcript says the current turn ended and the screen shows the idle input prompt with no active spinner. A completed elapsed label and the footer hint are idle output, not a spinner; metadata-only lines after `end_turn` keep the turn ended. When the evidence is ambiguous, the Worker becomes `stale` instead of spinning or being marked successful. For any other engine, an agent turn that ended marks the Worker `done`. The launcher's detached supervisor and its `job.mjs reconcile` pass are no longer needed, because the server survives a desktop restart and reattaches by tmux target.

### UI (phase 3)

- **Worker dock**, the conversation's one Worker list, pinned above the composer. While any Worker runs it lists only running Workers (newest start first; in a team chat, across every member with team-started ones first), so the "Workers · N running" header always counts its rows, and it collapses to that header. A finished Worker leaves the running list at once (its record's status, or a tmux Worker whose progress says "tmux window closed" or whose Maru run has no live window) and only shows in the "N Workers finished" line below until seen or dismissed. Each row: dot (or the owner bot's `--size-avatar-xs` avatar and name in a team chat), title, activity line, engine and model, elapsed time. The activity line is the latest transcript step worded as an action while live ("Editing launch.mjs", "Running npm run check"), else `progress`, else the last output line that has real words once spinner, box-drawing, and TUI chrome glyphs are stripped; a finished Worker puts `progress` before its last step and falls back to its status; a live Worker with nothing meaningful shows no line. Finishes from the last 30 minutes (or the last day for a team chat's member scope) the owner has not seen fold into that one "N Workers finished" line (alone once none runs) that opens the Workers pane or dismisses (calling `worker.dismiss` on each Worker's owner bot); opening, dismissing, or sending a message marks those finishes seen for the bot, keyed by Worker id and outcome rather than time (a stale Worker's `updatedAt` moves on every poll). Routine runs never appear.
- **Started Worker step.** The thread holds no Worker rows. The "Worked for" trace that was running when a Worker started gets one "Started Worker <title>" step, labeled from the step's arguments, unless another chat started the Worker (spec 0027 §2.3).
- **Status changes never add rows to the conversation.** A Worker finishing, failing, or stopping only changes its row in the Worker dock, so eight Workers reconciled at once still read as one "8 Workers finished" line, and a Worker from an earlier turn adds nothing to the current one. An end tells only the owner bot (spec 0027 §2.3, "Ends go to the owner bot"): no desktop notification announces a Worker that is done, failed, stopped, or stale, and the bot decides what is worth telling the person. A Worker that needs input still sends its notice. The app ignores a `worker` notice, and a `failed` notice whose line is a Worker's ended line, from a server older than this rule.
- **Settled status.** A Worker whose tmux target has no live window counts as done in every Worker surface (dock, rows, pane), even while its row still says running.
- **Workers pane** (a tab in the workspace side area, beside terminals, URLs, documents, and Notes; opening a Worker never adds a third column): the bot's (or team's) Workers list, or one Worker's own conversation. Reopening the same Worker focuses its tab. The list has a "Running" section (running or needing input) above a "Finished" section (done, failed, stopped, stale; failed rows marked), each newest first; finished Workers last updated more than three days ago (one day in a team chat) drop out of the list (the rows stay until retention prunes them), and an empty section is hidden. In a team chat, the list shows every member's Workers (team-started first, then newest start first), each row shows the owner bot's avatar and name, a wrapping row of member filter chips appears when two or more members have Workers, and opening one Worker opens it in its owner bot's context with Back returning to the team list and every control targeting the owner bot. The Worker dock keeps one list. A Worker with a `transcriptConversation` shows it as the bot's own turn, through the same Thread items as a chat: the prompt as the user bubble (unless the transcript starts with one), assistant Markdown bubbles, one collapsed step list per finished turn with its tool calls (timed "Worked for" when the server recorded the turn), a tool call without a status shown as running while the Worker is live, and, while the Worker is live, has not replied last, and no tool is running, one muted Thinking line under an untimed Working header (a running tool is the only live line). A finished turn with no text, steps, or progress leaves no empty row. Scrolling to the top loads older transcript pages. Any other Worker shows `prompt`, "Worked for", and its latest activity. A Worker with a tmux target gets a Conversation / Terminal toggle (Conversation by default, last choice remembered). Conversation is always available. Terminal shows the launcher's spec 0005 run live in the pane, watching until Take control, and Release returns it to watching. With no terminal capability for the Worker, Terminal stays visible but disabled, and a hint line it points to with `aria-describedby` reads "Add <host> as a location in Settings → Workspaces to watch this terminal, or run `tmux attach -t <target>` there." The composer "Send follow-up to worker" steers, and while a stoppable Worker is live its composer shows Stop beside Send (disabled "Stopping…" until the Worker ends; hidden without the `stop` capability); Take control, Release, Open link, Full screen, and Stop sit in one header menu. Switching bots or teams leaves the tab in place, like a terminal tab. DESIGN.md "Worker dock" and "Workers pane" hold the details.
- Roster subtitle / hover: active Worker count + `pickRosterWorker` (blocked → waiting → running → queued → stale).
- Workers open from chat cards, Worker rows, the subagent chip, subagent follow-ups, and the command palette **Workers** action, as tabs in the workspace side area. **New Worker** sits on that list. **New terminal** is a command palette action. There is no right sidebar. (New run and the separate run list were removed on 2026-11-23 because Workers cover them; see spec 0005.)
- Stale rows show "unknown/stale" and offer Dismiss.

### Security

- No secrets in records or log tails shown in the UI (redact common patterns; store only short progress lines).
- Stop / steer run through `worker.stop` / `worker.steer` with audit ([0003](0003-approvals-and-safety.md)).
- Fixtures use synthetic ids (`test-box`, `example.com`).

### Bot-managed bots and teams (#2390)

Owner decision on #2390 (2026-12-22, option A). The approval shape is the `ask` approval of [0003](0003-approvals-and-safety.md); spec 0027 §2.6 holds the same rule for Maru Server.

| Acting bot | `bot.create`, `bot.update`, `team.create`, `team.update` | `bot.delete`, `team.delete`, `team.update` that removes a member |
| --- | --- | --- |
| permission `full` | allowed with no approval card | one approval card |
| any other permission mode, or no bot row | forbidden | forbidden |

- **Batch card.** `bot.apply` takes `{ key, changes }`, where each change is `bot.delete`, `team.delete`, or `team.update` (without its own key). One `ask` approval card lists every change in `summary` and `detail`; `allow-once` applies them in order, `deny` and expiry apply none. The result is `{ applied }`, one entry per change (`bot.delete { id }`, `team.delete { id }`, `team.update { id, team }`), and a repeated key replays the stored result. Single-call `bot.delete`, `team.delete`, and `team.update` keep their own cards. The `ask` shape does not change, so older apps show and answer the batch card.
- **Guard rails.** The server reads the acting bot's real record, not a caller-supplied value, and rejects before a card is made: changing its own permission mode, fallback chain, task tier, effort, allowlist, or orchestrator flag; creating or updating a bot with a permission mode broader than its own; updating or deleting a bot whose permission mode is broader than its own; deleting itself; deleting the last orchestrator bot (also across the items of a batch); and removing a bot with broader permissions from a team. Rank order is `read-only` < `guarded` < `workspace` < `full`; a missing permission mode reads as `full`.
- **Audit and notice.** Every applied bot-initiated change writes an audit row with actor `bot:<id>`, action equal to the method, and the readable change as its target. One visible `bot-change` event message names the actor bot and every change. It lands in the team conversation when the actor works in a team or seat, else in the actor's conversation, or the actor's main conversation when the acting conversation was deleted.
- **CLI.** `classify bot rm <id> [<id> ...]` and `classify team rm <id> [<id> ...]` use `bot.delete` / `team.delete` for one id and `bot.apply` for several. `classify bot apply --json <json> | --file <path>` sends a JSON array of `bot.delete`, `team.delete`, and `team.update` changes (id and fields, no keys) to `bot.apply`. A server without `bot.apply` shows the update-needed error.

## Ship order

| Part | Delivers | Base |
| --- | --- | --- |
| 1 (this PR) | Spec 0021 Workers + `@chaeyn/classify-jobs` helpers + Desktop list/watch/control over `worker.*` | `main` |
| 2 | `skills/jobs` CLI (presented as Workers), launcher control pickup, optional Cursor Cloud / GitHub adapters + tests | part 1 |
| 3 | Inline Worker rows, Worker pane + controls, roster subtitle, Workers rail, stale + system events | part 2 |

## Worker gaps

The Gateway gaps this spec tracked (workspace file allowlists, create / delete, a materialized session, cron run shape, polling) are closed by Maru Server: Workers are rows with `worker` events (spec 0027 §1 item 36), and terminal attach is `terminal.open` over `/terminal/<ticket>` (spec 0027 §2.7).

One gap remains. **Provider control needs a running adapter.** Cursor Cloud / GitHub requests wait on the server until `cursor-cloud.mjs` / `github.mjs` `sync` or `watch` runs on the adapter's device with the user's credentials (`CURSOR_API_KEY`, `gh`), asked through `maru worker inbox`. Maru holds no provider credentials.

### Upstream issue draft (not posted; historical)

This draft was written for the OpenClaw upstream and is kept as the record of what spec 0021 needed before Maru Server.

> **Title:** Let operator clients create and delete agent workspace files under a scoped path
>
> **Problem.** Clients that coordinate background work keep small JSON files in the agent workspace (for example `work/jobs/<id>.json` and a request inbox next to it). Today a client can read them (`agents.workspace.list|get`) and rewrite an existing one (`sessions.files.set` with `expectedHash`), but cannot create or delete one: `agents.files.set` rejects names outside the bootstrap set (`unsupported file`), `sessions.files.set` returns `session_file_not_found` for a new path, and there is no delete. `sessions.files.*` also needs a materialized session.
>
> **Ask.** One of: (a) `expectedMissing: true` on `sessions.files.set` plus `sessions.files.delete`, under the same containment and hash rules; or (b) `agents.workspace.set|delete` (`operator.write`) with an optional configurable allowlist of writable workspace prefixes (for example `work/`), the 2 MiB / UTF-8 limits of `agents.files.set`, and the same `expectedHash` / `expectedMissing` preconditions. A workspace file-change event would let clients stop polling.
>
> **Why.** Device-independent control: any paired client could start, steer, and clean up background work without shell access to the Gateway host.

## Test plan

Part 1:

- Package tests: parse rejects secrets / bad links; stale TTL; roster priority.
- Server tests: `worker.list` returns the bot's Workers with a `worker` event on each change; `worker.steer` / `worker.stop` / `worker.rerun` reach the daemon; a stop shows "Stopping…" until the Worker ends.
- `npm run check`.

Later parts: skill CLI start/update/finish/list + control poll; launcher exit mapping; UI inline rows / Worker pane / dismiss stale / finished system event.

End to end (`apps/desktop/src/main/assistant/workers.e2e.test.ts`): the renderer Workers API → `worker.list` → the real `launch.mjs` supervisor → a dummy agent CLI that echoes each line it reads. It checks the prompt and activity reach the snapshot the UI reads, a follow-up reaches the agent and shows in its output, Stop ends it as `cancelled`, and, when tmux is installed, Take control returns an attachable `session:window` that Desktop's run discovery lists as a live run (and as stopped after Stop).

## Open questions

1. Default stale TTL (15m) vs per-kind overrides for CI waits.
2. Whether a dismissed Worker id hides the row on every device (the row's `seen` value already syncs; dismissal of a stale row is a second flag).

## Sources

- [OpenClaw exec / process](https://docs.openclaw.ai/tools/exec)
- [OpenClaw subagents](https://docs.openclaw.ai/tools/subagents)
- [OpenClaw automations / cron](https://docs.openclaw.ai/automation/cron-jobs/how-it-works)
- [OpenClaw agent workspace](https://docs.openclaw.ai/concepts/agent-workspace)
- `@openclaw/gateway-protocol` 2026.11.3 (`agents.files.*`, `agents.workspace.*`, `sessions.processes.*`, `cron.runs`)
- Owner comment on #232 (Workers rename + Aside-like inline + Worker pane)
