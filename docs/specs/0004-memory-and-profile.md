# 0004. Memory and profile

- Status: accepted (panel, M1); the M2 extension is [0020](0020-memory-and-artifacts.md)
- Milestone: M1 (replacing the previous assistant setup); the M2 Desktop workspace is spec 0020
- Issue: #7, #70; M2 #212
- Related: [PRODUCT.md](../PRODUCT.md) §12.4, specs [0001](0001-assistant-panel.md)·[0005](0005-background-runs.md)·[0008](0008-gateway-connection-settings.md)·[0018](0018-bot-first-conversations.md)·[0020](0020-memory-and-artifacts.md)·[0027](0027-classify-server.md)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

## Goal

Move the way agents remember the user into Maru Server's memory files, and let the user view and edit them in the panel.
Define the procedure for privately importing the memory, user facts, and skills of a Grok Bot export.

## User stories

- As a user, I want every agent to use the same user profile (form of address, time zone, tone, writing rules).
- As a user, I want each agent to remember the decisions and facts of its own domain separately.
- As a user, I want work records, such as background run results, kept as a journal by date.
- As a user, I want to view memory in the panel and fix or delete what is wrong.
- As a user, I want to keep the memory and skills built up in a Grok Bot export. They must never enter the repository.

## Scope

| In (M1) | Out (M1) | M2 ([0020](0020-memory-and-artifacts.md)) |
|---|---|---|
| Shared user profile | Moving memory into the Maru DB (revisited in M3) | Per-bot folder map of `memory/`, `work/`, `artifacts/` |
| Per-agent memory | Notes and knowledge store (M3) | Settings → Memory (a tab per type, delete, export, retention, History) |
| Journal (work records) | | Per-turn loading budget and warning, background cleanup, speaks-up |
| View and edit in the panel | | |
| Grok export import procedure | | |

## Design

### Three layers

| Layer | File | Scope | Content |
|---|---|---|---|
| User profile | `profile.md` (formerly `USER.md`) | Shared by all agents | Form of address, time zone, language and tone, banned writing expressions, affiliation (as a generalized role), approval preferences. Written as directives, each with the date it was observed and an active / superseded mark. |
| Agent memory | `bots/<id>/memory/facts.md` (formerly `MEMORY.md`) | Per agent | Decisions, facts, and progress in the agent's domain. Each item carries an "(as of date)". |
| Journal | `bots/<id>/memory/episodic/YYYY-MM-DD.md` | Per agent | Background run results, meeting and work summaries. One line holds the time, run name, exit code, duration, and a summary of the result. |

- The shared profile is one `profile.md` in the data folder, and every bot refers to it. There are no copies (spec 0027 §3.1).
- When a preference changes, the old item is marked superseded and a new item is written. Two contradicting active items never exist.
- The Chief of Staff writes memory itself. There is no separate memory agent. (spec 0001)
- Since spec [0062](0062-long-term-memory.md), Maru also saves lasting facts when history is folded, retires a replaced item to `memory/superseded.md`, and reminds a bot of matching memory from its other chats.
- The journal is not summarized automatically. Dreaming was removed; a user who wants it creates an ordinary routine (spec 0027 §1 item 30).

### What does not go into memory

- Secrets, tokens, account passwords, payment information.
- Rules meant to last. Rules go in the bot's `instructions.md` or in a skill.
- Other people's personal information, beyond the minimum a task needs.

### Panel

- The right rail (beside Activity / Library / Workers / Runs) has a **Memory** tab. It shows the selected agent's `profile.md` (profile directives), `memory/facts.md` (durable notes), and the recent `memory/episodic/YYYY-MM-DD.md` journal files.
- Reads use `bot.files.list` + `bot.files.read`, writes use `bot.files.write`, and deletes use `bot.files.delete`. They work inside the bot folder only (spec 0027 §2.4, §3.1).
- `profile.md` and `memory/facts.md` open in a Markdown editor-lite. Edit is a mono textarea, and Preview is the existing Markdown renderer. A confirmation dialog appears before saving.
- Conflict detection: the `hash` received on load (or `expectedMissing` when there is none) is sent with `bot.files.write`. If the file changed on the server, Maru does not overwrite it; it reads the file again and shows it.
- When the device cannot reach the main device, the tab is read-only and shows why saving is not possible ("primary unreachable"). There are no scopes (spec 0027 §1 item 4, §2.9).
- Journal date files are read-only in the panel. Deletion goes through the same `bot.files.delete` path and is written to the audit log. (spec 0003; the delete UI is follow-up work)
- **M2:** Settings → Memory becomes the full control screen, by type. The rail tab stays as a quick editor. The folder map, retention, background cleanup, and speaks-up are spec [0020](0020-memory-and-artifacts.md). Files use the names of spec 0027 §3.1 (`profile.md`, `memory/facts.md`, `memory/episodic/`) and are shown as Maru types (Profile / Facts / Episodic).

### Importing a Grok export

Run this procedure privately on the machine that hosts Maru Server. The export file, the converted output, and the checklist are never committed to the repository.

1. Put the export JSON in a private folder outside the repository. The file mode is 0600.
2. For each bot, extract `instructions`, `memories`, `user_facts`, `skills`, `routines`, and `apps`.
3. Collect the `user_facts` items common to every bot into a `USER.md` candidate. A person resolves duplicates and contradictions.
4. Move each bot's `memories` into the matching agent's `MEMORY.md`. "[journal]" items go to journal files by date.
5. Move the roles and rules in `instructions` to the bot's `instructions.md`, and repeated procedures to skills. Drop the old status-report (external notification channel) block.
6. Keep one copy of a skill duplicated across bots in the shared skills folder, and divide it with per-agent skill allowlists.
7. Recreate `routines` as routines of spec 0002 (`maru routine add`). Do not copy them as they are.
8. Issue new values for the secret placeholders in the export (masked tokens, webhook keys) and put them in the sealed store.
9. Check for missing items with the private parity checklist.
10. On the repository side, check that `git status` is clean and that a grep for personal data finds nothing.

- **Import Memory** in the Control UI was removed. A Grok export is imported only with the one CLI below.
- Steps 2 to 4, the routine proposals, and the secrets report are done with the [`packages/memory-import`](../../packages/memory-import/README.md) CLI. The tool contains no data, and its input and output stay in a private folder outside the repository. The import only reads the source and never changes it (spec 0027 §3.3).

### Local agent memory plugin (follow-up, optional)

**Sessions and memory that stay on the Mac**, from Aside, Codex, Claude Code, and similar tools, are not part of the required M1 scope. The core memory store is not merged with them. An **optional plugin** only looks them up and promotes selected items. There is no automatic two-way sync.

- Planning text: [`FUTURE.md`](../FUTURE.md) **F4**
- Its path and timing are separate from the one-time Grok import above. Grok = a server migration; F4 = a local, ongoing source on the Mac
- A promotion still uses this spec's panel, `bot.files.write`, secrets grep, and audit rules

## Security and approvals

- Memory files exist only in the main device's data folder. A client reads them only to show them on screen (spec 0027 §2.9).
- Before an import result is applied, grep it for secrets that may have been mixed in.

## Test plan

- Change the form of address in the shared profile and check that two agents both use the new one.
- Tell one agent "remember this" and check that it goes only into that agent's `MEMORY.md`.
- Edit one line of memory in the panel and check that the next session reflects it.
- After an import, compare the memory and skill items of the private checklist one by one.

## Open questions

1. Confirm whether the shared profile stays one `profile.md` (spec 0027 §3.1) or each bot folder gets a link to it.
2. Decide whether to turn on memory search across agents (QMD backend) in M1.
3. Decide whether to move memory storage into the Maru DB in M3. (PRODUCT.md §12.4)
4. Decide when to start the local agent memory plugin (F4) and the order of adapters (for example, Aside first).
5. The M2 folder layout and the delete path are tracked in spec [0020](0020-memory-and-artifacts.md) and in the file layout of spec 0027 §3.1.
