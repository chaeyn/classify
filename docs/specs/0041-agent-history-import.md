# 0041. Import history from Grok Bot, Codex, and Claude Code

- Status: draft (design only, nothing built)
- Related: spec [0027](0027-classify-server.md) (§2.3 Workers and transcripts, §2.9 devices, §3.1 layout, §3.3 OpenClaw import), [0027 phase 4 import checklist](0027-phase4-import-checklist.md) (report shape), [0041 checklist](0041-agent-history-import-checklist.md) (the owner's real run), spec [0020](0020-memory-and-artifacts.md) (memory files), spec [0004](0004-memory-and-profile.md) and `packages/memory-import` (Grok Bot export), spec [0006](0006-classify-bots-and-skills.md) (Grok Bot to Maru Bot mapping), spec [0036](0036-skill-improvement-loop.md) (skills on disk), plan [0041 plan](0041-agent-history-import-plan.md)

## Goal

A person who used Grok Bot, Codex, or Claude Code before Maru brings that history with them in one command or one Settings screen:

- the coding sessions they ran in Codex and Claude Code, readable in Maru like any finished Worker,
- the memory and instruction files those tools kept,
- the skills they wrote,
- their Grok Bot bots with their memory, profile, routines, and skills.

The import is read-only on the source, can run again without duplicating anything, never copies a secret, and works when the data sits on another device.

## Decisions

| # | Decision |
| --- | --- |
| a | Sources are `claude-code`, `codex`, and `grok-bot`. `openclaw` stays as it is (spec 0027 §3.3). |
| b | A Codex or Claude Code session becomes a **finished Worker** of the bot the person picks, with a stored transcript. It never enters a bot's `main` conversation. |
| c | Transcript rows come from the existing followers (`followClaude`, `followCodex`), fed one line at a time so each row gets that line's time. Follower gaps found in current CLI files are fixed in the followers, which also fixes live Worker transcripts. |
| d | Memory and instruction files from Codex and Claude Code are copied into the picked bot's `memory/imported/<source>/`. They are not merged into `facts.md` or `profile.md`. |
| e | Grok Bot is imported mainly from an **export bundle that Grok Bot makes itself**. Maru ships an export skill (§3.4). The person adds it to Grok Bot and asks for an export; Grok Bot reads its own bots, instructions, skills, routines, group chats, and chats, and writes one zip in the Maru format. `maru import grok-bot --bundle <zip>` and Settings → Import read it. The app data folder and the older `grok-bot-export` JSON (`packages/memory-import`) stay as fallbacks. An existing file with other content is never overwritten; the new version goes to `import/<source>-<date>/` for a manual merge. |
| f | Grok Bot routines become `routines` rows that are **disabled**. The person turns each one on. |
| g | User-written skills from all three tools become account-wide skills (`skills/<name>/`). A name that already exists with other content is skipped. Built-in and vendor-managed skills are skipped. |
| h | Grok Bot chat history is not copied message by message: it lives on the vendor's server, and the local store is an empty cache. Instead the export skill has Grok Bot read each chat and write the facts worth keeping as memory (§3.4), so what the chats taught a bot comes along. |
| i | Config files (`settings.json`, `config.toml`, `~/.claude.json`) and every credential file are never read or copied. |
| j | Dedupe uses the existing `import_sources` table with source ids prefixed by the source name. No new table and no migration. |
| k | One server method, `import.run`, does every import. `maru import <source>` and Settings → Import both call it. |
| l | Data on another device is first **staged** on the primary as a tar of a fixed allowlist of paths, then read by the same local reader. ssh devices, joined devices, and the desktop's own computer differ only in how the tar travels. |
| m | The report has the same shape as the OpenClaw report: counts per kind on both sides, then one `- <kind> <item>: <reason>` line per skipped item. |

## 1. What is imported

### 1.1 Claude Code

| Item | Becomes | Notes |
| --- | --- | --- |
| Session file (`projects/<project>/<session>.jsonl`) | Finished Worker, engine `claude`, with a `worker` transcript conversation | §2.1 |
| Pull request links in a session (`pr-link`) | The Worker's `links.prUrl` (the last one) | |
| Session title (`ai-title`) | Worker title | |
| Auto memory (`projects/<project>/memory/*.md`) | `bots/<bot>/memory/imported/claude-code/<project name>/<file>` | §2.3 |
| Global instructions (`CLAUDE.md` at the root) | `bots/<bot>/memory/imported/claude-code/CLAUDE.md` | |
| User skills (`skills/<name>/SKILL.md` and its folder) | `skills/<name>/` | §2.4 |
| Custom slash commands (`commands/<name>.md`) | `skills/<name>/SKILL.md` | §2.4 |
| Subagent transcripts (`<session>/subagents/agent-*.jsonl`) | Skipped, counted as `subagent` | The parent session shows the call as a step |
| Settings, hooks, permissions, plugins, MCP servers, prompt history, file history, tool-result spill files | Not read | |

### 1.2 Codex

| Item | Becomes | Notes |
| --- | --- | --- |
| Rollout file (`sessions/YYYY/MM/DD/rollout-*.jsonl`, `archived_sessions/rollout-*.jsonl`) | Finished Worker, engine `codex`, with a transcript conversation | §2.1 |
| Thread name (`session_index.jsonl`) | Worker title | |
| Global instructions (`AGENTS.md` at the root) | `bots/<bot>/memory/imported/codex/AGENTS.md` | |
| Memories folder (`memories/**/*.md` except `memories/skills/`) | `bots/<bot>/memory/imported/codex/memories/<same path>` | |
| User skills (`skills/<name>/`, except `skills/.system/`) and generated skills (`memories/skills/<name>/`) | `skills/<name>/` | |
| Custom prompts (`prompts/<name>.md`) | `skills/<name>/SKILL.md` | Same conversion as Claude commands |
| `config.toml`, `auth.json`, `rules/`, every SQLite file, `history.jsonl`, shell snapshots, logs | Not read | Titles come from `session_index.jsonl`, so the SQLite state is not needed |

### 1.3 Grok Bot

| Item | Becomes | Notes |
| --- | --- | --- |
| Bot (`agents/<id>/profile.json`) | `bots` row | §2.5. Bots listed in `deleted-agents.json` are skipped |
| Bot description | `instructions.md` of a new bot | Only when the bot is created by this import |
| Bot title and avatar color | `bots.appearance` role title and colour | The avatar shape has no Maru field and is dropped |
| Memories, user facts, journal entries (`grok-bot-export` JSON) | `memory/facts.md`, `memory/episodic/`, `profile.md` | Through `packages/memory-import` (§2.5) |
| Routines (export JSON) | Disabled `routines` rows | Unconvertible schedules stay in the report |
| Skill inventory (export JSON) | Nothing. The report lists the skill names | The export holds names and descriptions only, not skill bodies |
| User workflows (`workflows/<name>/SKILL.md`) | `skills/<name>/` | §2.4 |
| Built-in skills (`managed-skills/`, `plugin-skills/`) | Skipped, counted | The vendor ships them |
| Local chat store (`agents/<id>/store.db`), subagent logs (`agent-transcripts/`), attachments, assets | Not imported | Out of scope (§7) |
| App settings (`settings.json`) | Not read | It holds connector and account settings |

## 2. Where it lands

### 2.1 Sessions become finished Workers

A session becomes one `workers` row and one `worker` conversation, written in one transaction:

| Column | Value |
| --- | --- |
| `bot` | The bot named by `--bot` (required for `claude-code` and `codex`) |
| `conversation` | That bot's `main` conversation (the Worker's started-by conversation). Nothing is written in it |
| `kind`, `engine` | `local-agent`, and `claude` or `codex` |
| `status` | `done` |
| `seen` | 1, so the dock's "N Workers finished" line does not count it |
| `title` | §3.1 and §3.2 per source, clipped to 120 characters |
| `prompt` | The first user row's text, clipped to 8000 characters, or `(imported session)` when there is none |
| `device`, `folder` | The device the file was read on, and the session's working folder |
| `capabilities` | `["transcript"]` only. Steer, stop, rerun, and terminal do not apply |
| `links` | `{ prUrl }` when the session has a pull request link, else null |
| `started`, `updated` | The time of the first and of the last record that has one |
| `transcript conversation` | The new `worker` conversation, titled like the Worker |

The rows are made by the follower of the engine. The reader feeds the file **one line at a time** and gives every row that a line adds the time of that line. A row that a later line changes in place, such as a step whose result arrives, keeps its first time. Every text, tool name, and step summary passes `redactStoredText` before it is stored, as live Worker transcripts do (spec 0027 §2.3). `raw` stays null, because sessions are large and the source file stays on disk.

The import emits no `notice`, starts no turn, and does not count anything as unread. It sends the usual `worker` and `conversation` events so open clients list the new Workers.

**Sessions Maru already has.** A session that a Maru Worker ran is already stored as that Worker's transcript. The reader skips a session whose first user row names a folder under the data directory's `runs/`, which is the same test the daemon uses to find a Worker's file (spec 0027 §2.3, Finding the file). It also skips a session whose file is already the source of a stored Worker transcript. Both are reported as `session <id>: a Maru Worker`.

**A session that grows.** A rerun reads the whole file again. Rows whose source id is stored are not written again, except that a stored `step` row takes the new state when its result has arrived since. New rows are appended in order, and the Worker's `updated` moves. A session that is still being written is imported as it is now, and the next run adds the rest.

### 2.2 Ids and dedupe

Every written item records `(kind, source_id, row_id)` in `import_sources` (spec 0027 §3.3). The kinds already allowed are enough:

| Item | Kind | Source id |
| --- | --- | --- |
| Session Worker | `worker` | `claude-code:<session id>`, `codex:<session id>` |
| Its transcript conversation | `conversation` | Same as the Worker |
| Transcript row | `message` | `claude-code:<session id>:<record uuid>:<n>` and `codex:<session id>:<line number>:<n>`, where `<n>` counts the rows that one line adds, from 0 |
| Grok Bot bot | `bot` | `grok-bot:<agent id>`, or `grok-bot:name:<lowercase name>` for an export bot with no app bot |
| Routine | `routine` | `grok-bot:<bot source id>:routine:<index in the export>:<sha256 of name and instruction, 12 hex>` |
| Copied file, memory file, or skill | `file` | `<source>:<device id>:<path relative to the source root>`; `row_id` is the destination path relative to the data directory |
| Report | `file` | `<source>:report`, so a later run reuses the same `import/<source>-<date>/` folder, like OpenClaw |

Session ids are UUIDs that the CLIs write into the file (checked: the Claude Code file name equals `sessionId` on every line, and the Codex `session_meta` id equals the UUID in the rollout file name), so the same session read from two devices is one Worker. File ids include the device, because two machines have different files at the same path.

A second run with no new source data writes nothing and prints the same report.

### 2.3 Memory and instruction files

Files are copied byte for byte into `bots/<bot>/memory/imported/<source>/…` through the bot file writer (spec 0020), with mode 0600. This folder is new in the spec 0020 layout. It is durable memory, so the cleanup of spec 0020 never removes it, and it is not loaded into the prompt. The bot reads it with its file tools when it needs to. The report names the folder so the person can move lines into Facts or Profile by hand.

- `<project name>` for Claude Code auto memory is the last path segment of the `cwd` of that project's newest session, made into a slug (`a-z0-9-`). When the project has no session, it is the project folder name. Two projects with the same name get `-2`, `-3` in the order of their folder names.
- A destination that exists with the same bytes counts as done. A destination that exists with other bytes is left in place, the source is written to `import/<source>-<date>/files/<same relative path>`, and the report has a `file` line.
- Only `.md` and `.txt` files are copied. Others are counted as `file <path>: not text`.

### 2.4 Skills

Each imported skill goes through the skill writer's `create` change (spec 0036), which refuses a name that exists.

- A skill folder is copied whole: `SKILL.md` and its other regular files, at most 2 MB in total and 200 files. Symlinks are not followed and not copied. A larger folder is skipped as `skill <name>: too large`.
- The Maru name is the source folder name made into a slug (`^[a-z0-9-]+$`). When the slug differs from the `name:` field in the front matter, the front matter is rewritten to the slug.
- A name that exists with the same `SKILL.md` hash is done. A name that exists with other content is skipped as `skill <name>: exists`. It is never renamed, because two skills that claim the same name confuse the bot.
- **A command or prompt file** (`commands/<name>.md`, `prompts/<name>.md`) becomes a skill. Its front matter keeps `description` (or the first non-empty body line, clipped to 200 characters, when there is none) and gets `name`. Other keys (`argument-hint`, `allowed-tools`, `model`) are dropped. The body is kept as it is, and `$ARGUMENTS` and `$1` placeholders stay as text. A nested command folder (`commands/<group>/<name>.md`) becomes `<group>-<name>`.

### 2.5 Grok Bot bots, memory, and routines

**Bots.** Each app bot becomes a bot whose id is the slug of its name, as `maru bot add` makes it. When that id is taken by a bot that does not come from this import, or is retired, the next free `<slug>-2`, `<slug>-3` is used. A bot that `import_sources` already maps is reused, and its name, appearance, and instructions are not touched again. A bot already mapped as `grok-bot:bundle:<lowercase name>` or `grok-bot:name:<lowercase name>` for the same trimmed name is reused, and no second source id is added. A new bot gets `instructions.md` with the description under the heading `## Role`, its name, and the appearance `{ colour: avatarColor, roleTitle: title }` (empty strings dropped).

**Export JSON.** `--export <folder>` names a folder of `grok-bot-export-*.json` files. They are parsed and converted by `packages/memory-import` (`parseExport` and the conversion in `convert.ts`), unchanged, so secret filtering, deduping, and the profile and journal split stay the same. The package exposes `materialize`, which returns that conversion and the files the CLI would write, without writing them. An export bot goes to the app bot whose name matches it (trimmed, case-insensitive). With no app folder, or no match, a bot is created from the export alone. The converted outputs land like this:

| memory-import output | Lands in |
| --- | --- |
| `bots/<bot>/memory/facts.md` | The bot's `memory/facts.md` |
| `bots/<bot>/memory/episodic/YYYY-MM-DD.md` | The bot's `memory/episodic/` |
| `profile.md` | The shared `profile.md` |
| `routines.md` entries | Disabled `routines` rows (below) |
| `skills.md` | Report lines only |
| `redactions.md` | Report lines `secret <file> <field>: withheld` (values never written) |

Each target follows the rule of §2.3: written when absent or equal, otherwise left in place with the new version under `import/grok-bot-<date>/`. `profile.md` keeps its spec 0020 soft cap. When the result is over 4 KB, the import writes it to the import folder only and reports it.

**Routines.** A routine whose schedule `packages/memory-import` can convert (`cron.ts`) becomes a `routines` row of its bot with `enabled` false, the instruction as the prompt, and the export's `timezone`. When the export names no time zone, the import tries the server's zone. One-shots are reported and not created. Event triggers, unconvertible schedules, and routines whose instruction held a secret are reported with the reason memory-import gives and are not created. The source id is `grok-bot:<uuid>:routine:<index>:<hash>` for an app bot, or `grok-bot:name:<lowercase name>:routine:<index>:<hash>` for a bot created from the export alone. The hash is the first 12 hex characters of the UTF-8 name, a NUL byte, and the UTF-8 instruction. A rerun reuses that row.

### 2.6 Secrets

- The allowlist (§3) never names a credential or config file, so they are neither staged nor read.
- Transcript text is redacted line by line with `redactStoredText`.
- A memory, instruction, or skill file in which `containsSecret` finds a match is not copied. It is reported as `secret <path>: withheld`. The value is never printed, logged, or written.
- The report and the log hold paths relative to the source root, counts, and ids. They never hold message text.

## 3. Source formats

These facts were checked against real local data of each tool in November 2026: Claude Code 2.1, Codex CLI and Codex Desktop rollouts from versions 0.13 to 0.16, and a Grok Bot app data folder with nine bots. A fact marked *not seen locally* comes from the tool's public behaviour and was not present in the checked data. The reader must accept its absence.

Every reader is a pure function from files to planned items. JSON is parsed at that boundary. A line or file that does not parse is skipped and reported with its path and line number, and the rest of the file still imports.

### 3.1 Claude Code

**Root.** `CLAUDE_CONFIG_DIR` when set and non-empty, else `~/.claude` on macOS and Linux, else `%USERPROFILE%\.claude` on Windows. `--from` overrides it.

**Allowlist** (relative to the root):

```text
CLAUDE.md
projects/*/*.jsonl
projects/*/*/subagents/*.jsonl
projects/*/memory/*.md
skills/*/**                 (not skills/synced/)
commands/**/*.md            (not seen locally)
```

Never read: `.credentials.json`, `settings.json`, `settings.local.json`, `remote-settings.json`, `policy-limits.json`, `history.jsonl`, `sessions/`, `session-env/`, `shell-snapshots/`, `file-history/`, `paste-cache/`, `plugins/`, `backups/`, `cache/`, `telemetry/`, `projects/*/<session>/tool-results/`, and any `*.jsonl.tmp`. Subagent files (`projects/*/<session>/subagents/*.jsonl`) are staged only so they can be counted, and their contents are not parsed. `~/.claude.json` (outside the root) is not read either.

**Layout.** `projects/<project>/` has one folder per working folder. `<project>` is the absolute folder path with every `/` and `.` replaced by `-` (for example `-home-test-person-work-demo`). Do not decode it, because the mapping is lossy. Read `cwd` from the records instead. In each project folder:

- `<session uuid>.jsonl`: one session, append-only.
- `<session uuid>/subagents/agent-<hex>.jsonl` with `agent-<hex>.meta.json` (`agentType`, `description`, `toolUseId`, …): one file per subagent run. Skipped and counted.
- `<session uuid>/tool-results/`: large tool outputs spilled to files. Not read.
- `memory/MEMORY.md` and other `memory/*.md`: the auto memory of that working folder. `MEMORY.md` is an index that links the topic files.

`skills/synced/` holds skills that the vendor syncs from the account (folders named by ids, with a `manifest.json`). It is skipped.

**Records.** One JSON object per line, with `type` saying what it is. The reader uses:

| `type` | Fields used | Use |
| --- | --- | --- |
| `user` | `uuid`, `sessionId`, `timestamp` (ISO 8601), `cwd`, `isSidechain`, `isMeta`, `isCompactSummary`, `message.content` | User text and tool results |
| `assistant` | `uuid`, `timestamp`, `isSidechain`, `isApiErrorMessage`, `message.id`, `message.content`, `message.stop_reason` | Text and tool calls |
| `ai-title` | `aiTitle` | Title; the last one wins |
| `pr-link` | `prUrl`, `prNumber`, `prRepository` | `links.prUrl`; the last one wins |

All other types are ignored without a report line, and so are unknown future types. Types seen locally and ignored: `attachment`, `system` (subtypes `turn_duration`, `stop_hook_summary`, `informational`, `compact_boundary`, `away_summary`), `last-prompt`, `mode`, `permission-mode`, `queue-operation`, `file-history-snapshot`, `file-history-delta`, `api-request`, `api-request-blob`, `api-request-shape`, `cost-state`, `tools-used`, `atis-latch`, `ended-by-model`, and `session-owner`. `session-owner` holds account ids and must never be stored.

**Content.** `message.content` of a `user` record is a string or an array of blocks: `text` (`text`), `tool_result` (`tool_use_id`, `content`, `is_error`), and `image`. An `assistant` record's content is an array of `text`, `thinking`, and `tool_use` (`id`, `name`, `input`) blocks. The CLI writes **one block per line**, so the lines of one model reply share `message.id`, and only the last has `stop_reason` `end_turn`. `tool_use` lines have `stop_reason` `tool_use`. Each line stands alone for the follower. `thinking` blocks are not stored. A `user` record with a `tool_result` also has a top-level `toolUseResult` with the structured result, which is not read.

**Skipped as rows.** `isSidechain` true (older versions wrote subagent lines into the main file this way; *not seen locally* in 2.1), `isMeta` true, `isCompactSummary` true (the summary the CLI writes after compacting, counted as `compaction`), and user text that starts with one of these tags: `<command-message>`, `<command-name>`, `<command-args>`, `<local-command-stdout>`, `<local-command-stderr>`, `<local-command-caveat>`, `<system-reminder>`, `<task-notification>`, `<bash-input>`, `<bash-stdout>`, `<bash-stderr>`. `[Request interrupted by user]` and `[Request interrupted by user for tool use]` become no row. The follower ends the step as it does today.

**Title.** The last `ai-title`. When there is none, the first user row's text on one line, clipped. Older versions wrote `summary` records (`summary`, `leafUuid`) as titles (*not seen locally*), and the reader takes `summary` as the title when there is no `ai-title`.

**Example** (synthetic, shortened):

```json
{"type":"user","uuid":"u-1","sessionId":"00000000-0000-4000-8000-000000000001","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/home/test/demo","message":{"role":"user","content":"Add a test for the parser"}}
{"type":"assistant","uuid":"a-1","timestamp":"2026-01-02T03:04:09.000Z","message":{"id":"msg_1","role":"assistant","content":[{"type":"tool_use","id":"tu_1","name":"Read","input":{"file_path":"/home/test/demo/parse.ts"}}],"stop_reason":"tool_use"}}
{"type":"user","uuid":"u-2","timestamp":"2026-01-02T03:04:10.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu_1","content":"…"}]}}
{"type":"assistant","uuid":"a-2","timestamp":"2026-01-02T03:04:20.000Z","message":{"id":"msg_2","role":"assistant","content":[{"type":"text","text":"Added parse.test.ts."}],"stop_reason":"end_turn"}}
{"type":"ai-title","sessionId":"00000000-0000-4000-8000-000000000001","aiTitle":"Parser test"}
```

**Commands** (*not seen locally*). `commands/<name>.md` is Markdown with optional YAML front matter (`description`, `argument-hint`, `allowed-tools`, `model`). A subfolder groups commands.

**Skills.** `skills/<name>/SKILL.md` has YAML front matter with `name` and `description`, then the body, and may sit beside other files of the skill.

### 3.2 Codex

**Root.** `CODEX_HOME` when set and non-empty, else `~/.codex` on macOS and Linux, else `%USERPROFILE%\.codex` on Windows. `--from` overrides it.

**Allowlist:**

```text
AGENTS.md
session_index.jsonl
sessions/*/*/*/rollout-*.jsonl
archived_sessions/rollout-*.jsonl       (not seen locally)
memories/**/*.md
skills/*/**                             (not skills/.system/)
prompts/*.md                            (not seen locally)
```

Never read: `auth.json`, `config.toml`, `hooks.json`, `rules/`, every `*.sqlite` file and its `-wal` and `-shm`, `history.jsonl`, `shell_snapshots/`, `log/`, `plugins/`, `cache/`, `tmp/`, `models_cache.json`, `installation_id`, `version.json`.

**Layout.** Rollouts live under `sessions/<year>/<month>/<day>/` and are named `rollout-<local time YYYY-MM-DDThh-mm-ss>-<session uuid>.jsonl`. One rollout is one session (a thread), append-only. `session_index.jsonl` has one line per named thread: `{ id, thread_name, updated_at }`. When an id has several lines, the newest `updated_at` wins. `memories/` holds `MEMORY.md`, `memory_summary.md`, `raw_memories.md`, `rollout_summaries/<time>-<slug>.md`, `skills/<name>/SKILL.md`, and `extensions/…`. The checked SQLite files (`state_<n>.sqlite` with a `threads` table, `thread_history_<n>.sqlite`, `memories_<n>.sqlite`) are projections of the rollouts and the memories folder, so the reader does not need them.

**Records.** One JSON object per line: `{ timestamp, type, payload }`. Versions 0.13 and later add `ordinal` (an increasing integer) and sometimes `metadata`, which the reader ignores. The first line is always `session_meta`.

| `type` | `payload` fields used | Use |
| --- | --- | --- |
| `session_meta` | `id`, `timestamp`, `cwd`, `originator`, `cli_version` | Session id, folder, start |
| `response_item` | `type` and the item fields below | Rows |
| `event_msg` | `type` (`task_started`, `task_complete`, `turn_aborted`) | Turn ends, as the follower reads them |

`response_item` payload types:

| `payload.type` | Fields | Row |
| --- | --- | --- |
| `message` | `role` (`user`, `assistant`, `developer`), `content` array of `input_text` or `output_text` blocks with `text`, `phase` on assistant messages (`commentary` or `final_answer`) | `user` or `assistant` row. `developer` messages are skipped |
| `function_call` | `name`, `arguments` (a JSON string), `call_id` | `step` row, summary from `arguments` |
| `function_call_output` | `call_id`, `output` (a **string** in current versions) | Settles the step as `done` |
| `custom_tool_call` | `name`, `input` (a string), `call_id`, `status` | `step` row, summary from `input` |
| `custom_tool_call_output` | `call_id`, `output` (an array of `{ type, text }`) | Settles the step as `done` |
| `reasoning`, `additional_tools` | | Not stored |

Ignored record types seen locally: `turn_context`, `world_state`, `compacted` (a compaction with `replacement_history`), `token_usage_record`, and the `event_msg` types `token_count`, `item_completed`, and `thread_settings_applied`. Older versions also wrote `event_msg` `user_message` and `agent_message` (*not seen locally*), which mirror `response_item` messages, so they are ignored to avoid double rows.

**Hidden user text.** A user message whose text starts with `<environment_context>`, `<user_instructions>`, or `<turn_aborted>` is not a row. `<turn_aborted>` is new compared with the follower of today.

**Version differences.** A file whose first line is not a `session_meta` record (the earliest Codex releases wrote a bare header object and unwrapped items, *not seen locally*) is skipped as `session <file>: unsupported format`. `originator` tells the CLI (`codex-tui`), the desktop app (`Codex Desktop`), and other clients apart. All of them are imported the same way.

**Title.** `thread_name` from `session_index.jsonl`, else the first user row clipped.

**Example** (synthetic, shortened):

```json
{"timestamp":"2026-01-02T03:04:05.000Z","type":"session_meta","ordinal":0,"payload":{"id":"00000000-0000-4000-8000-000000000002","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/home/test/demo","originator":"codex-tui","cli_version":"0.16.0"}}
{"timestamp":"2026-01-02T03:04:06.000Z","type":"response_item","ordinal":1,"payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Fix the failing build"}]}}
{"timestamp":"2026-01-02T03:04:09.000Z","type":"response_item","ordinal":2,"payload":{"type":"function_call","name":"exec_command","arguments":"{\"cmd\":\"npm test\"}","call_id":"call_1"}}
{"timestamp":"2026-01-02T03:04:30.000Z","type":"response_item","ordinal":3,"payload":{"type":"function_call_output","call_id":"call_1","output":"…"}}
{"timestamp":"2026-01-02T03:04:40.000Z","type":"response_item","ordinal":4,"payload":{"type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"The build passes now."}]}}
```

**Prompts** (*not seen locally*). `prompts/<name>.md` is a Markdown prompt with optional front matter (`description`, `argument-hint`).

### 3.3 Grok Bot

Grok Bot has two inputs. Either one or both may be given.

**The app data folder** (`--from`). This is the folder of the Grok Bot desktop app's data. It is not under the home folder in a fixed place, so the reader finds it by its layout. A folder qualifies when it has an `agents/` folder in which at least one `<uuid>/profile.json` exists, and a `source-map.json` or `deleted-agents.json` at the root. Without `--from`, the reader looks one level down in the platform's app data folder (`~/Library/Application Support/` on macOS, `%APPDATA%\` on Windows, `${XDG_CONFIG_HOME:-~/.config}/` on Linux) and uses the folder only when exactly one qualifies. Otherwise it asks for `--from`. The folder's own name was not checked on a real install (open question 1).

Allowlist:

```text
deleted-agents.json
agents/*/profile.json
workflows/*/**
```

Never read: `settings.json` (connector instructions, accounts, machine ids), `agents/*/settings.json`, `agents/*/store.db`, `agents/active-agent.json`, `agents/audit-outbox.json`, `source-map.json` (used only to recognise the folder), `managed-skills/`, `plugin-skills/`, `agent-transcripts/`, and `agents/*/attachments/` and `agents/*/assets/`.

- `agents/<uuid>/profile.json`: `{ name, description, title, avatarShape, avatarColor, namedBy, serverId, harness }`. The reader uses `name` (required, trimmed), `description`, `title`, and `avatarColor`. `serverId` and `harness` (`temporal` in all checked bots) show that the bot runs on the vendor's server.
- `deleted-agents.json`: `{ version: 1, agents: { <uuid>: { serverId, upstream } } }`. A bot whose uuid is a key here is skipped as `bot <name>: deleted`.
- `workflows/<name>/SKILL.md`: a skill the person made, with YAML front matter (`name`, `description`, optional `metadata`). Imported as in §2.4.
- `agents/<uuid>/store.db` (not read): a SQLite cache with tables `kv`, `blobs`, `transcript_entries (seq, id, entry)`, and `automation_completion_inbox`. In the checked install `transcript_entries` was empty for every bot, and the `kv` value `metadata` is an opaque encoded string. The history lives on the vendor's server. This is why decision h holds.
- `agent-transcripts/<id>/<id>.jsonl` (not read): logs of sandbox subagent runs, lines `{ role, message: { content: [...] } }` with no timestamps or ids.

**The export JSON** (`--export`). A folder of `grok-bot-export-*.json` files, `format: "grok-bot-export"`, `version: 1`, as `packages/memory-import` documents and parses: `bots[]` with `name`, `memories[]`, `user_facts[]`, `skills[]` (`name`, `description`), and `routines[]` (`name`, `instruction`, `trigger`, `schedule_cron`, `schedule_text`, `timezone`, `paused`, `skills[]`). Bots split across files merge by name, as memory-import already does. Nothing new is defined here.

Archives that a bot wrote by itself, such as `.tgz` folders of Markdown notes, are not a Grok Bot format and are not read.

### 3.4 The Maru export bundle (Grok Bot)

Grok Bot keeps its bots, chats, and routines on the vendor's server, so no local file holds all of it. Grok Bot itself can read all of it. Maru therefore ships a skill that Grok Bot runs, and reads what it writes. This format is Maru's own; it is not shared with any other tool.

**The skill.** `skills/grok-bot-export/SKILL.md` in the repository, written for Grok Bot as the reader. The person gets it from Settings → Import (**Save the export skill**) or with `maru import grok-bot --save-skill <dir>`, adds it to one Grok Bot bot, and asks that bot "Export my bots for Maru". The skill tells Grok Bot to:

1. List every bot and every group chat, and leave out the bot that runs the export and this skill.
2. Ask once: which bots and group chats, and whether to include each bot's workspace files (shown with their total size). Wait for the answer.
3. Read each chat and write what the bot must keep as short facts: preferences, names, decisions, recurring work, open tasks. One fact per line, in the chat's language, never a quote of a whole message, never a secret. At most 100 facts per bot and 60 per group chat, 400 characters each. Dated events go to `episodes` instead, one entry per day.
4. Write facts about the person that every bot should know to `profile`, at most 40, 300 characters each.
5. Copy each skill folder the person made, the avatar image, and the agreed workspace files. Leave out anything that looks like a key, token, password, private key, or `.env` file, and nested archives.
6. Write `maru-export.json` last, zip the folder to `~/Downloads/maru-from-grok-bot-<YYYY-MM-DD>.zip` (written as `.part` first, then renamed), and tell the person the path and the counts, including what it could not read.

**Layout of the zip.**

```text
maru-export.json
bots/<key>/avatar.<png|jpg|webp>      optional
bots/<key>/skills/<name>/SKILL.md     and the files the skill uses
bots/<key>/files/**                   only when the person agreed
```

`<key>` is a short lowercase slug unique in the file (`[a-z0-9-]{1,40}`). Paths are relative, use `/`, have no `..`, and no entry is a link.

**`maru-export.json`** (synthetic example):

```json
{
  "kind": "maru-export",
  "version": 1,
  "from": "grok-bot",
  "createdAt": "2026-01-02T03:04:05Z",
  "timezone": "Europe/Berlin",
  "profile": ["Prefers short answers.", "Works in UTC+1."],
  "bots": [
    {
      "key": "research",
      "name": "Research",
      "title": "Market research",
      "color": "#3b82f6",
      "avatar": "bots/research/avatar.png",
      "instructions": "You track competitors and summarise news every morning.",
      "skills": ["weekly-digest"],
      "routines": [
        { "name": "Morning digest", "prompt": "Send the news digest.", "schedule": { "cron": "0 8 * * 1-5" }, "timezone": "Europe/Berlin", "on": true },
        { "name": "Check in", "prompt": "Ask how the week went.", "schedule": { "everyMinutes": 10080 }, "on": false }
      ],
      "triggers": [{ "name": "New mail", "prompt": "Sort the mail.", "when": "a new email arrives" }],
      "facts": ["Reports are in EUR.", "Competitors to watch: Acme, Globex."],
      "episodes": [{ "date": "2025-12-30", "text": "Agreed to drop the weekly call." }],
      "files": true
    }
  ],
  "groups": [
    { "name": "Launch room", "topic": "Product launch", "instructions": "Plan the launch.", "lead": "research", "members": ["research"], "facts": ["Launch date is in March."] }
  ]
}
```

Fields: `name` (required, 1 to 80 characters), `title` (up to 80), `color` (`#rrggbb`), `instructions` (up to 20,000), `skills` (folder names under the bot), `schedule` is exactly one of `cron` (five fields), `everyMinutes` (5 or more), or `at` (an ISO time, once). `triggers` are tasks started by an event; Maru has no equivalent yet, so they are reported only. Unknown fields are ignored. A file with another `kind`, a `version` above 1, no `bots`, or invalid JSON is refused as a whole with the reason. A single bad item (a bot with no name, a routine with two schedules, a path that escapes) is skipped and reported; the rest imports.

**Where it lands.**

| Bundle item | Lands in |
| --- | --- |
| Bot | A bot by the id rule of §2.5; appearance `{ colour, roleTitle }`, avatar as the bot's avatar media |
| `instructions` | The bot's `instructions.md`, under §2.3 |
| `facts` | The bot's `memory/facts.md` as a list, under §2.3 |
| `episodes` | `memory/episodic/YYYY-MM-DD.md`, under §2.3 |
| `profile` | The shared `profile.md`, under §2.3 and the 4 KB cap of §2.5 |
| Skill folder | An account skill through the lander of §2.4 |
| `files` | The bot's `work/imported/grok-bot/` |
| Routine | A disabled `routines` row (§2.5), `on` kept only as a report note |
| Trigger | A report line `trigger <bot>/<name>: no equivalent` |
| Group | A team (`team.create`) with `lead` as coordinator and `members`; its `instructions` and `facts` go to the coordinator's `memory/imported/grok-bot/<group>.md` |

Source ids: `grok-bot:bundle:<lowercase bot name>` for a bot (an app-folder or export import of the same trimmed name reuses that bot and does not add a second source id); `grok-bot:bundle:<lowercase bot name>:routine:<sha256>`, where the hash is the first 12 hex characters of the UTF-8 name, a NUL byte, and the UTF-8 prompt; `grok-bot:bundle:group:<lowercase name>`. A rerun with a newer bundle reuses bots and teams, adds new routines and skills, and puts changed text under the import folder by §2.3.

Facts, profile lines, and the entries of one episode day are a Markdown list, one item per line, each starting with `-` and a space. Episodes that share a date share `memory/episodic/YYYY-MM-DD.md`. A group file is the group name, then `## Instructions` and `## Facts` when those fields are present. `on` is reported as `routine <bot key>/<name>: on` or `off` and the row stays disabled. A profile whose UTF-8 form is over 4 KB (4096 bytes) is reported as `file profile.md: over 4 KB` and is written only under the import folder.

Every text field and every copied file goes through `containsSecret` (§2.6) even though the skill is told to leave secrets out. The zip is read with size limits: 200 MB in total, 10,000 entries, 20 MB per file outside `files/`.

## 4. Flow

### 4.1 Server method

`import.run { source, bot?, device?, from?, export?, bundle?, dryRun }` on the primary. It answers `{ report, folder }`, with the report as Markdown and `folder` relative to the data directory.

- `source`: `claude-code`, `codex`, or `grok-bot`.
- `bot`: required for `claude-code` and `codex`. It must exist and must not be archived, else `invalid_params`. Refused for `grok-bot`.
- `device`: the device the data is on. The default is the primary. See §5.
- `from`: the source root on that device, else the default of §3.
- `export`: `grok-bot` only, a folder on the same device.
- `bundle`: `grok-bot` only, a zip made by the export skill (§3.4), on the same device or uploaded with the ticket of §5.3.
- `dryRun`: plan and report, write nothing. This includes no staging leftovers, no report folder, and no `import_sources` rows. The dry-run report equals the report of the real run that follows it, line for line.

`import.exportSkill` takes no parameters and answers `{ text }`, the same text as `skills/grok-bot-export/SKILL.md`. It writes nothing. Settings → Import reads it. `maru import grok-bot --save-skill <dir>` writes that text to `<dir>/SKILL.md` and does not call the daemon.

One import runs at a time on a primary. A second call gets `conflict` with the source that is running. While it runs, the server sends `import` events `{ source, stage, done, total }`, where `stage` is `staging`, `reading`, or `writing`, at most twice a second. A client that is not listening loses nothing. The method writes in one transaction per session, per bot, and per file, so a crash leaves whole items, and the next run converges (§2.2). The staging folder from a crashed run is removed at the start of the next one.

The method is recorded in `audit` (actor, source, device, counts, never paths of personal files).

### 4.2 CLI

```text
maru import claude-code --bot <id> [--device <name>] [--from <dir>] [--dry-run]
maru import codex       --bot <id> [--device <name>] [--from <dir>] [--dry-run]
maru import grok-bot    [--bundle <zip>] [--from <dir>] [--export <dir>] [--device <name>] [--dry-run]
maru import grok-bot    --save-skill <dir>
maru import openclaw    [--from <dir>] [--dry-run]          (unchanged)
```

The three new sources are clients of the socket and call `import.run`, so the daemon must be running. `openclaw` stays a local command. The CLI prints the report and exits 0. With no data found it prints the report with zero counts and still exits 0.

### 4.3 Report

`import/<source>-<UTC date>/report.md`, in the shape of the OpenClaw report:

```text
| Kind | Source | Imported |
| --- | --- | --- |
| sessions | 42 | 40 |
| messages | 9120 | 9120 |
| steps | 5311 | 5311 |
| memory files | 12 | 11 |
| skills | 3 | 2 |

Skipped:
- session 00000000-0000-4000-8000-00000000000a: a Maru Worker
- session sessions/2025/05/01/rollout-….jsonl: unsupported format
- subagent 00000000-0000-4000-8000-000000000003/agent-1: subagents are not imported
- skill demo-skill: exists
- secret memories/MEMORY.md: withheld
- file projects/-home-test-demo/memory/MEMORY.md: left in place
```

Kinds per source: `claude-code` and `codex` count `sessions`, `messages` (user and assistant rows), `steps`, `memory files`, and `skills`. `grok-bot` counts `bots`, `memories`, `facts`, `episodic days`, `routines`, and `skills`. Skip kinds are `session`, `subagent`, `compaction`, `transcript` (a line that did not parse), `bot`, `routine`, `skill`, `file`, `secret`, and `skipped` (a built-in or not-read item, counted in one line per folder). A rerun with nothing new prints the same counts.

### 4.4 Desktop

**Settings → Import** is a new settings section, shown while a Maru Server is paired. It uses `import.run`:

1. Pick the source (Claude Code, Codex, Grok Bot).
2. Pick where the data is: the devices from `device.list` that can be read (primary, joined, ssh), plus **This computer** when the app's own machine is not one of them (§5.3). A client device is not a place.
3. For Claude Code and Codex, pick the bot whose Workers the sessions become. Check and Import stay disabled until a bot is chosen. Grok Bot sends no bot.
4. For Grok Bot, optionally pick the data folder and the export folder. **Save the export skill** writes the text from `import.exportSkill` to a `SKILL.md` the person chooses, and writes nothing if they cancel. One line reads: In Grok Bot, ask "Export my bots for Maru". That line and the button are one settings row, with the same padding as the Source rows. The selects and buttons on the Source rows share one width. A file picker takes the bundle zip.
5. **Check** runs a dry run and shows the report. **Import** runs it for real and shows the report again, with the status `Imported.` Both show the `import` events as one progress line (`Staging 2 of 10`, `Reading 1 of 1`, `Writing 4 of 40`).

On **This computer** the main process packs the allowlist with the system `tar` and uploads it with the ticket of §5.3, then calls `import.run` with `device: "upload:<ticket>"`. A chosen bundle zip is the member `bundle.zip`, and `bundle` is `bundle.zip`. Export files are members `export/grok-bot-export-*.json`, and `export` is `export`. On another device those paths are sent as `bundle` and `export` on that device.

A second import shows exactly `An import is already running` and leaves the form as it is. The section remembers nothing. A rerun is the same choices. Get started does not change. The new section goes into `STATES` of `scripts/ui-audit.mjs` and into DESIGN.md.

## 5. Data on another device

The reader always runs on the primary over a local folder. For any other device, the allowlisted files are first copied into a staging folder, `import/<source>-<date>/staging/<device id>/`, which is removed when the run ends. The copy is a tar stream of exactly the allowlist of §3, created on the device by the system `tar` and unpacked on the primary by the system `tar` with `--no-same-owner --no-same-permissions` into the staging folder. Only regular files are listed, so no symlink crosses. Every path is relative, and the primary refuses a member whose path is absolute or contains `..` before it unpacks. A dry run stages too, and removes the folder afterwards. Source ids carry the original device id (§2.2), so the staged copy and a later local read are the same item.

The allowlist is one table in the server, per source. The same table drives the local reader's walk, the ssh command, and the joined-device request. The desktop upload keeps a copy of those three arrays, and a test fails when the copy drifts.

### 5.1 ssh device

The primary runs `ssh <alias> -- tar -cf - -C <root> <paths…>` with the ssh options it uses for Workers, and pipes the output into the local unpack. The root is `--from` or the remote default, found by running `printenv CLAUDE_CONFIG_DIR CODEX_HOME HOME` over the same connection first. Globs are expanded by a short `sh -c` on the remote that lists regular files matching the allowlist. Grok Bot over ssh needs `--from`, because the layout search of §3.3 is not run remotely.

### 5.2 Joined device

A new device request `import.files { source, from }` (a row in `DEVICE_REQUESTS`, spec 0027 §2.9). The device resolves the root and the allowlist with the same code, runs its own `tar -c`, and sends the stream as parts `{ data }` of at most 512 KiB of raw bytes each (base64 in the frame, under the 1 MB frame limit), then answers `{ files, bytes }`. The ask has no idle timeout while parts flow, the default 30 seconds otherwise. An offline device is `unavailable`, and the method reports it and writes nothing.

### 5.3 This computer (desktop upload)

When the person picks **This computer** and the app's machine is not the primary, a joined device, or an ssh device, the desktop main process makes the tar itself with the system `tar` (`bsdtar` on macOS, `tar.exe` on Windows 10 and later) from the same allowlist, and uploads it with `PUT /import/<ticket>`. It streams the tar from disk with Node's `fetch` and a `content-length` header, as attachments do (spec 0051). Electron's `net.fetch` refuses a stream body with `content-length`.

`import.upload.start { source }` answers `{ ticket, path, expiresAt }`. `path` is `/import/<ticket>`. The ticket is valid for 10 minutes. `PUT /import/<ticket>` is signed like a media upload (spec 0027 §2.8): the `x-maru-device`, `x-maru-expires`, and `x-maru-signature` headers cover `mediaSignedText` for `PUT` and that pathname. A query string is ignored. The body limit is 2 GB. An unsigned, expired, or reused ticket is `401` on that `PUT`. A body over the limit is `413`, and nothing is left on disk.

The bytes are unpacked into `import/upload/<ticket>` with the checks of §5. Member names are listed before unpack. An absolute path or `..` is refused. A symlink, a hard link, or any member that is not a regular file or a directory is refused. Paths outside the allowlist are dropped, except two names that Settings → Import packs into this upload: `bundle.zip`, and `export/grok-bot-export-*.json`. `import.run` with `device: "upload:<ticket>"` reads them when `bundle` is `bundle.zip` and `export` is `export`, and only then. The folder is mode 0700. `import.run` takes `device: "upload:<ticket>"`, reads that folder, and removes it when the run ends, including a dry run. It refuses an unknown, expired, reused, or not-yet-uploaded ticket, and a ticket issued for another source, and it leaves a folder it did not read. An unused ticket's folder is removed when the ticket expires. The upload never leaves the primary's staging folder.

## 6. Security

- Read-only on the source: no file under a source root is written, renamed, or locked. SQLite files are not opened.
- The allowlist is the only way a path reaches the reader. A path outside it is never staged, even when it is under the root.
- Nothing in an imported file runs: no hook, no command, no script of a skill. An imported skill is plain files until a bot reads it.
- No secret reaches the database, a bot folder, the report, the log, or an event (§2.6). The audit row has counts only.
- Staging folders are mode 0700 and are removed at the end of every run and at the start of the next.

## 7. Out of scope

- Grok Bot chat history, attachments, assets, and sandbox subagent logs (§3.3).
- Claude Code and Codex subagent transcripts as their own Workers.
- Settings, permissions, hooks, model choices, MCP servers, and plugins of any of the three tools. A connector is added again with `maru connector add` (spec 0028).
- Prompt history files (`history.jsonl`), which repeat the user rows of the sessions.
- Images and other binary attachments inside sessions. The row keeps its text, and an image block adds no media.
- Grok Build (`~/.grok`) and other ACP CLIs, which keep no session files Maru can read. Their Workers are live (spec 0027 §2.3).
- Merging imported memory into `facts.md` or `profile.md` by a model. A person does it from Settings → Memory.
- Removing an import. Imported Workers are removed like other Workers, and `import_sources` keeps their ids, so a rerun does not bring them back.

## 8. Open questions for the owner

1. **Grok Bot folder name.** The layout search (§3.3) finds the app data folder without its name, but the macOS folder name was not checked on a real install. Confirm it so the desktop can point there directly.
2. **Grok Bot chat history.** The export skill turns chats into facts (§3.4). If the vendor later offers a full history export, should a later spec read it into each bot's `main`?
3. **Imported instructions.** `CLAUDE.md` and `AGENTS.md` often hold standing preferences. Should a later step propose lines from them as `profile.md` candidates, the way memory-import does for Grok Bot user facts?

## Test plan

- Synthetic fixtures only, built by a helper in each test: a Claude Code root, a Codex root, a Grok Bot app folder, and a `grok-bot-export` file, each with the record types of §3, plus a line that does not parse, a session a Maru Worker ran, a secret in a memory file, and a skill whose name exists.
- Import, then import again: the second report equals the first, and no row is added.
- Append lines to a session and import again: only the new rows are added, and a step settled by an appended line changes state.
- Dry run then real run: same report, and the dry run left no file or row.
- Every source: `grep` the database and the data directory for the fixture's secret string and find nothing.
- Staging: a dummy `ssh` in a temporary `PATH` streams a tar of a fixture root. A tar member with `..` or an absolute path is refused. A joined-device test uses the device request with a fake device.
- Upload: an unsigned, expired, or reused ticket is refused. A body over the limit is `413` and leaves nothing on disk. A fixture tar uploaded with a signed ticket imports to the same report as a local import of that fixture.
- Followers: the new record shapes of §3.1 and §3.2 produce the same rows when fed live as when fed by the importer.
