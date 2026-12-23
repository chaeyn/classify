# 0041 plan. Import history from Grok Bot, Codex, and Claude Code

- Status: draft (task list for review)
- Related: spec [0041](0041-agent-history-import.md) (the design; section numbers below point there), spec [0027](0027-classify-server.md) §3.3 (the OpenClaw import these issues reuse)

## Goal

Eleven issues that build spec 0041, in dependency order. Each one is one agent run of about 90 minutes, one branch, and one pull request. Nothing here is implemented yet.

## Order and dependencies

| # | Title | Side | Depends on |
| --- | --- | --- | --- |
| 1 | `fix(server): read current Claude Code and Codex records in the transcript followers` | server | none |
| 2 | `feat(server): add import.run and maru import for agent sources` | server, protocol | none |
| 3 | `feat(server): import Claude Code sessions as finished Workers` | server | 1, 2 |
| 4 | `feat(server): import Codex sessions as finished Workers` | server | 1, 2 |
| 5 | `feat(server): import memory files and skills from Claude Code and Codex` | server | 2 |
| 6 | `feat(server): import Grok Bot bots and workflows` | server | 5 |
| 7 | `feat(server): apply a Grok Bot export's memory, profile, and routines` | server, memory-import | 6 |
| 8 | `feat(server): stage import data from ssh and joined devices` | server, protocol | 2 |
| 9 | `feat(server): accept an import upload from the desktop's computer` | server, protocol | 8 |
| 10 | `feat(desktop): import history from Settings` | desktop | 2, 9 |
| 11 | `test(server): rehearse every agent import on synthetic fixtures` | server, docs | 3, 4, 7, 8 |

- Issues 1 and 2 have no dependency and can run at the same time.
- After 2: issues 3, 4, 5, and 8 can run at the same time (3 and 4 also wait for 1).
- After 5: issue 6, then 7. Issue 9 follows 8. Issues 6 and 7 can run beside 8 and 9.
- Issue 10 can start with fake data once 2 has merged, and lands after 9.
- Issue 11 is last.

## Rules for every issue

- Follow AGENTS.md: run `npm run check` and report the command and the result in the pull request.
- Tests build synthetic fixtures in temporary folders (`test-box`, `Test Person`, `/home/test/demo`, UUIDs like `00000000-0000-4000-8000-000000000001`). No test reads a real `~/.claude`, `~/.codex`, or Grok Bot folder. `HOME`, `CLAUDE_CONFIG_DIR`, and `CODEX_HOME` point into the temporary folder.
- A test never runs the real `ssh`. It puts a dummy `ssh` in a temporary folder and builds `PATH` with `systemPath()`.
- An issue that changes a contract updates the spec it names in the same pull request.
- No new dependency. tar is the system `tar`, SQLite is not opened, and front matter is read and written line by line, as `descriptionFrom` in `apps/server/src/skills/skills.ts` already does.
- A server issue changes nothing under `apps/desktop`. The desktop issue changes nothing under `apps/server`.

## 1. fix(server): read current Claude Code and Codex records in the transcript followers

**Problem.** The followers miss record shapes that current CLIs write. Codex `custom_tool_call` items make no step and their outputs settle nothing, and a `<turn_aborted>` user message shows as a user row. Claude Code compaction summaries and command or notification wrappers (`<command-name>`, `<task-notification>`, `<system-reminder>`, …) show as user rows. The importer will feed whole files through the same followers, so every gap becomes visible history.

**Proposal.** Spec 0041 §3.1 (Content, Skipped as rows) and §3.2 (`response_item` payload types, Hidden user text).

- `codex-transcript.ts`: `custom_tool_call` opens a step (summary from `input`), `custom_tool_call_output` settles it as `done`, and `<turn_aborted>` is a hidden prefix.
- `claude-transcript.ts`: skip `isCompactSummary`, and skip user text that starts with a tag of the §3.1 list.
- Export a helper that feeds a follower one line at a time and returns the rows each line added and the rows it changed, which the importer uses to stamp times (§2.1).

**Acceptance criteria.**

- [ ] A synthetic Codex file with a custom tool call shows one step that ends `done`.
- [ ] A synthetic Claude Code file with a compaction summary and each listed tag shows none of them as user rows.
- [ ] The line-at-a-time helper and the chunk follower give the same final rows for the same file.
- [ ] Existing follower tests pass unchanged.

**Files likely touched.** `apps/server/src/engines/claude-transcript.ts`, `apps/server/src/engines/codex-transcript.ts`, `apps/server/src/engines/transcript.ts`, their tests.

**Depends on.** None.

## 2. feat(server): add import.run and maru import for agent sources

**Problem.** The only import is `maru import openclaw`, a local command that the desktop cannot call and that has no notion of a device.

**Proposal.** Spec 0041 §4.1 to §4.3, §2.2, and the local half of §5.

- Protocol: `import.run { source, bot?, device?, from?, export?, dryRun }` answering `{ report, folder }`, and the `import` event `{ source, stage, done, total }`.
- Server: a source registry keyed by source name. Each entry has its allowlist table (§3), its default root, and a pure reader from a staged folder to planned items. This issue ships the registry, the staging folder life cycle (create 0700, remove at end and at the next start), the one-at-a-time lock (`conflict`), the report renderer in the OpenClaw shape, the report folder reuse through `import_sources` (`<source>:report`), the `import` events, the audit row, and dry run. Local reads copy the allowlisted files into staging the same way remote reads will, so later issues read only staging.
- CLI: `maru import claude-code|codex|grok-bot` with the flags of §4.2, sent over the socket. `maru import openclaw` keeps its local path.
- A test-only source with two kinds proves the frame.

**Acceptance criteria.**

- [ ] `maru import codex --dry-run` without `--bot` is a usage error. With an unknown bot it is `invalid_params`.
- [ ] Two calls at once: the second gets `conflict`.
- [ ] With the test source: dry run and real run print the same report, the dry run leaves no folder and no `import_sources` row, and a second real run adds nothing.
- [ ] A staged folder left by a killed run is removed by the next run.
- [ ] A file outside the allowlist is never copied into staging (a fixture puts `auth.json` and `.credentials.json` beside allowed files).
- [ ] `maru import openclaw` behaves exactly as before.

**Files likely touched.** `packages/protocol/src/methods.ts`, new `apps/server/src/import/agents/registry.ts`, new `apps/server/src/import/agents/stage.ts`, new `apps/server/src/import/agents/run.ts`, `apps/server/src/import/model.ts` (report renderer reuse), `apps/server/src/cli/import.ts`, `apps/server/src/cli/run.ts`, the daemon's method table, `docs/specs/0027-classify-server.md` §3.3 (one line pointing to spec 0041).

**Depends on.** None.

## 3. feat(server): import Claude Code sessions as finished Workers

**Problem.** Claude Code sessions stay in `~/.claude/projects` and are invisible in Maru.

**Proposal.** Spec 0041 §1.1 (sessions), §2.1, §2.2, and §3.1.

- Reader: walk staged `projects/*/*.jsonl`, take the session id from the file name, the folder from `cwd`, the title from the last `ai-title` (else `summary`, else the first user row), and `links.prUrl` from the last `pr-link`. Feed lines through the helper of issue 1 and stamp each new row with the line's `timestamp`.
- Skip a session whose first user row names a folder under `<data dir>/runs/` or that is already a stored Worker transcript. Count subagent files under `<session>/subagents/` as `subagent`.
- Writer: one transaction per session: Worker row (§2.1 table), `worker` conversation, rows with source ids `claude-code:<session>:<uuid>:<n>`. On rerun, append new rows and update the state of stored steps only.

**Acceptance criteria.**

- [ ] A fixture with two sessions imports two `done` Workers under the given bot, with `seen` 1, capabilities `["transcript"]`, the right title, folder, times, and `prUrl`.
- [ ] Rows keep their order and each row's time is its line's time.
- [ ] A session whose first prompt names `<data dir>/runs/<id>` is skipped with `a Maru Worker`.
- [ ] A secret in a user message is stored as `[redacted]`.
- [ ] Appending a tool result and a reply, then running again, settles the step and adds one row. Nothing else changes.
- [ ] No `notice` is sent and no turn starts.

**Files likely touched.** New `apps/server/src/import/agents/claude-code.ts` and its test, a shared `apps/server/src/import/agents/sessions.ts` (Worker and row writer, shared with issue 4), `apps/server/src/import/agents/registry.ts`.

**Depends on.** 1, 2.

## 4. feat(server): import Codex sessions as finished Workers

**Problem.** Codex rollouts stay in `~/.codex/sessions` and are invisible in Maru.

**Proposal.** Spec 0041 §1.2 (rollouts), §2.1, §2.2, and §3.2.

- Reader: walk staged `sessions/*/*/*/rollout-*.jsonl` and `archived_sessions/rollout-*.jsonl`. The first line must be `session_meta`, else the file is skipped as `unsupported format`. Session id from `payload.id`, folder from `payload.cwd`, title from the newest `session_index.jsonl` line for that id, else the first user row. Rows through the helper of issue 1, stamped with each line's `timestamp`, with source ids `codex:<session>:<line number>:<n>`.
- The same Maru-Worker skip as issue 3. Use the Worker and row writer of issue 3. If issue 3 has not merged yet, add the writer here and let issue 3 reuse it (whichever lands first owns it).

**Acceptance criteria.**

- [ ] A fixture with a CLI rollout and a desktop-app rollout imports two Workers with the right titles from `session_index.jsonl`.
- [ ] Developer messages, reasoning, token counts, and `<environment_context>` produce no rows.
- [ ] A file whose first line is a bare header object is skipped as `unsupported format`, and the other files import.
- [ ] Rerun after appending lines adds only the new rows.

**Files likely touched.** New `apps/server/src/import/agents/codex.ts` and its test, `apps/server/src/import/agents/sessions.ts`, `apps/server/src/import/agents/registry.ts`.

**Depends on.** 1, 2.

## 5. feat(server): import memory files and skills from Claude Code and Codex

**Problem.** Memory files, global instructions, and the skills a person wrote for these CLIs do not reach their Maru bot.

**Proposal.** Spec 0041 §1.1, §1.2 (memory, instructions, skills, commands, prompts), §2.3, §2.4, and §2.6.

- A file lander used by every source: copy into `bots/<bot>/memory/imported/<source>/…` through the bot file writer, write when absent, done when equal, otherwise leave in place and put the new file under `import/<source>-<date>/files/`. Only `.md` and `.txt`. `containsSecret` withholds a file.
- A skill lander: copy a folder (regular files only, 2 MB and 200 files at most) through the skill writer's `create`. Slug the name, rewrite the front matter `name` when it differs, done on the same hash, `exists` otherwise.
- A command and prompt converter (`commands/**/*.md`, `prompts/*.md`) to a `SKILL.md`, with grouped names `<group>-<name>`.
- Claude Code: `CLAUDE.md`, `projects/*/memory/*.md` (project name from the newest session's `cwd`, with `-2` for repeats), `skills/*` except `synced`, `commands/`. Codex: `AGENTS.md`, `memories/**/*.md` except `memories/skills/`, `skills/*` except `.system`, `memories/skills/*`, `prompts/`.
- Spec 0020: add `memory/imported/` to the folder layout as durable memory that is never loaded into the prompt.

**Acceptance criteria.**

- [ ] Fixture memory files land at the paths of §2.3, mode 0600, byte for byte.
- [ ] A changed destination is left in place, and the new file is under `import/…/files/` with a `file` report line.
- [ ] A memory file with a fake token is not copied, and the token appears nowhere in the data directory or the report.
- [ ] A skill whose name exists with other content is reported `exists` and the existing skill is unchanged.
- [ ] A command with `argument-hint` and `allowed-tools` becomes a skill whose front matter has only `name` and `description`.
- [ ] A skill folder containing a symlink imports without the symlink.

**Files likely touched.** New `apps/server/src/import/agents/files.ts`, new `apps/server/src/import/agents/skills.ts`, `apps/server/src/import/agents/claude-code.ts`, `apps/server/src/import/agents/codex.ts` (create the files when issues 3 and 4 have not merged), `apps/server/src/skills/skills.ts` (only if `create` needs to accept extra files), `docs/specs/0020-memory-and-artifacts.md`.

**Depends on.** 2.

## 6. feat(server): import Grok Bot bots and workflows

> Changed after review: the main Grok Bot input is the export bundle of spec 0041 §3.4. Issue 6 ships the export skill and reads the bundle's bots, instructions, skills, files, and groups; issue 7 lands its facts, episodes, profile, and routines; the app folder and the older export JSON become a follow-up issue. The tracking issues carry the current text.

**Problem.** A person moving from Grok Bot has to recreate each bot by hand.

**Proposal.** Spec 0041 §1.3, §2.5 (Bots), §3.3 (the app data folder).

- Root: `--from`, else the layout search of §3.3 in the platform's app data folder, accepted only when exactly one folder qualifies.
- Reader: `agents/*/profile.json` minus `deleted-agents.json` keys, and `workflows/*/SKILL.md`.
- Writer: bots with the id rule of §2.5 (`<slug>`, then `<slug>-2`), `instructions.md` with `## Role` and the description for new bots, appearance colour and role title, source ids `grok-bot:<uuid>`. Workflows through the skill lander of issue 5. `managed-skills/` and `plugin-skills/` are counted as `skipped` without being staged.

**Acceptance criteria.**

- [ ] A fixture folder with three bots, one of them deleted, imports two bots with the right names, colours, role titles, and instructions.
- [ ] A bot whose slug is taken by an unrelated bot gets `<slug>-2`. A rerun reuses the same bots and changes none of their files.
- [ ] Without `--from`, a temporary app data folder with exactly one qualifying folder is found. With two, the call asks for `--from`.
- [ ] `settings.json` and `store.db` in the fixture are never staged.

**Files likely touched.** New `apps/server/src/import/agents/grok-bot.ts` and its test, `apps/server/src/import/agents/registry.ts`, `apps/server/src/bots/bots.ts` (only to reuse the id slug rule).

**Depends on.** 5.

## 7. feat(server): apply a Grok Bot export's memory, profile, and routines

**Problem.** `packages/memory-import` turns a Grok Bot export into a review folder, and a person then copies files and types `maru routine add` lines by hand.

**Proposal.** Spec 0041 §2.5 (Export JSON, Routines).

- `--export <folder>`: parse and convert with `packages/memory-import` as it is. Expose from the package an in-memory result of the conversion (the same content its CLI writes to disk) so the server needs no temporary output folder. The package CLI keeps working.
- Match export bots to app bots by trimmed, case-insensitive name, else create a bot (source id `grok-bot:name:<lowercase name>`).
- Land `facts.md`, `episodic/*.md`, and `profile.md` with the §2.3 rule, the 4 KB profile cap, and redaction lines as `secret` report lines.
- Routines that convert become disabled `routines` rows with the export's timezone (else the server's). Others become `routine` report lines with memory-import's reason. The skill inventory becomes report lines.

**Acceptance criteria.**

- [ ] A synthetic export with two bots, one matching an app bot by name, writes facts, episodic days, and profile to the right places.
- [ ] An existing `facts.md` with other content is left in place, and the new one is under the import folder.
- [ ] A cron routine becomes a disabled routine with the right schedule. A mail-triggered routine is reported and not created.
- [ ] A rerun creates no second routine and no second bot.
- [ ] The `packages/memory-import` tests pass unchanged.

**Files likely touched.** `packages/memory-import/src/index.ts`, `packages/memory-import/src/convert.ts` (export the in-memory result), `packages/memory-import/README.md`, `apps/server/src/import/agents/grok-bot.ts`, `apps/server/src/routines/` (reuse the store's insert), `apps/server/package.json` (workspace dependency on the package, no new third-party code).

**Depends on.** 6.

## 8. feat(server): stage import data from ssh and joined devices

**Problem.** The CLI data often lives on another machine than the primary.

**Proposal.** Spec 0041 §5, §5.1, §5.2.

- Unpack: pipe a tar stream into the system `tar -x --no-same-owner --no-same-permissions -C <staging>` after checking each member name (list first with `tar -t` from a temporary file, refuse absolute paths and `..`).
- ssh: resolve the remote root (`printenv`), list regular files of the allowlist with a short `sh -c`, and stream `tar -cf -` back over the ssh options Workers use.
- Joined: a new `DEVICE_REQUESTS` row `import.files { source, from }` with parts `{ data }` of at most 512 KiB raw and result `{ files, bytes }`. The device handler uses the same registry allowlist and the system `tar`.
- `import.run` with `device` set picks the transport. An offline joined device is `unavailable`.

**Acceptance criteria.**

- [ ] A dummy `ssh` that runs the command locally against a fixture root stages exactly the allowlisted files.
- [ ] A crafted tar with a `../escape` member or an absolute path is refused and nothing is unpacked.
- [ ] A fake joined device streams a fixture in several parts, and the import result equals a local import of the same fixture except for the device in file source ids.
- [ ] An ask to an offline device returns `unavailable` and writes nothing.

**Files likely touched.** `apps/server/src/import/agents/stage.ts`, `packages/protocol/src/device-requests.ts`, `apps/server/src/join/requests.ts`, `packages/runner/src/ssh.ts` (reuse options only), `docs/specs/0027-classify-server.md` §2.9 (one line for the new request).

**Depends on.** 2.

## 9. feat(server): accept an import upload from the desktop's computer

**Problem.** A Mac that runs only the desktop app is neither a joined nor an ssh device, but it is where many people use Claude Code and Codex.

**Proposal.** Spec 0041 §5.3.

- `import.upload.start { source }` returns a ticket valid for 10 minutes. `PUT /import/<ticket>` takes a tar body up to 2 GB, signed like `PUT /media`, and unpacks it into staging with the checks of issue 8.
- `import.run { device: "upload:<ticket>" }` reads that staging folder, and removes it at the end. An unused ticket's folder is removed when it expires.

**Acceptance criteria.**

- [ ] An unsigned, expired, or reused ticket is refused.
- [ ] A body over the limit is `413`, and nothing is left on disk.
- [ ] Upload then import of a fixture tar gives the same report as a local import of that fixture.

**Files likely touched.** `apps/server/src/import/agents/stage.ts`, new `apps/server/src/import/agents/upload.ts` beside `apps/server/src/media/routes.ts` and `apps/server/src/media/auth.ts`, `packages/protocol/src/methods.ts`.

**Depends on.** 8.

## 10. feat(desktop): import history from Settings

**Problem.** The import exists only on the command line.

**Proposal.** Spec 0041 §4.4.

- Settings → **Import**: source, place (devices from `device.list` plus **This computer**), bot or export folder, **Check** (dry run) and **Import**, the report as Markdown, and the `import` events as one progress line.
- **This computer**: the main process builds the tar with the system `tar` from the allowlist (the same paths as spec 0041 §3; the desktop keeps a copy of the table with a test that compares it to the server's), uploads it with the ticket of issue 9, then calls `import.run`.
- Fake mode returns a canned report. Add the section to `STATES` in `scripts/ui-audit.mjs` and describe it in DESIGN.md.

**Acceptance criteria.**

- [ ] In fake mode, Check shows the report, and Import shows it again with a done state.
- [ ] Codex and Claude Code cannot start without a bot. Grok Bot needs none.
- [ ] A `conflict` answer shows "An import is already running" and keeps the form.
- [ ] Live check: against a local Maru Server with a synthetic `CODEX_HOME`, import from This computer and open one imported Worker's transcript. Pass when its rows match the fixture.
- [ ] `npm run ui:audit` covers the section at every size and theme.

**Files likely touched.** New `apps/desktop/src/renderer/assistant/ImportSettings.tsx` and its test, `apps/desktop/src/renderer/assistant/settingsNav.ts`, new `apps/desktop/src/main/import/upload.ts`, `apps/desktop/src/preload/index.ts`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** 2, 9.

## 11. test(server): rehearse every agent import on synthetic fixtures

**Problem.** Each issue tests its own part. Nothing proves that a whole run of each source is complete, repeatable, and free of secrets, which spec 0041 promises.

**Proposal.** A rehearsal test like the OpenClaw phase 4 exit test, plus a checklist for the owner's real run.

- One fixture per source with every record type of spec 0041 §3, the skip cases of §4.3, and one fake secret in each kind of input.
- For each source: dry run, real run, rerun. The three reports are equal, the counts match the fixture, every skipped line has its expected kind, and the fake secrets appear nowhere in the data directory, the report, the log, or the events.
- `docs/specs/0041-agent-history-import-checklist.md` in the style of the phase 4 checklist: back up, dry run, read the report, real run, rerun, and what each skip kind means.

**Acceptance criteria.**

- [ ] The rehearsal passes for `claude-code`, `codex`, and `grok-bot`.
- [ ] Removing the redaction call in any lander makes the test fail (checked once by hand and noted in the pull request).
- [ ] The checklist passes markdownlint.

**Files likely touched.** New `apps/server/src/import/agents/rehearsal.test.ts`, new `apps/server/src/import/agents/fixtures.test-util.ts`, new `docs/specs/0041-agent-history-import-checklist.md`.

**Depends on.** 3, 4, 7, 8.
