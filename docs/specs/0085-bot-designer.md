# 0085. Bot designer: propose bots from onboarding answers and imported agent history

- Status: draft (design only, nothing built)
- Issue: #1890
- Related: specs [0018](0018-bot-first-conversations.md) (one `main` per bot, account-wide tools), [0028](0028-connectors.md) (connect cards), [0032](0032-get-started-and-bot-templates.md) (Get started, bot templates), [0036](0036-skill-improvement-loop.md) (corrections become skills), [0039](0039-choice-card.md) (a card on an assistant message), [0041](0041-agent-history-import.md) (import plan, Workers, `memory/imported`), [0048](0048-joint-update.md) (feature lists), [0055](0055-bot-soul-and-handoff.md) (SOUL, hand-off), [0064](0064-team-chat-routing.md) (team routing reads SOUL scope), [0066](0066-claude-account-first-run.md) (plugin commands in Workers), ADR [0024](../adr/0024-bot-soul-and-scope-handoff.md)

## Goal

A new bot starts from a name or a generic template (spec 0032). The person still has to decide which bots they need and write each one's SOUL, skills, connectors, and routines. People who imported Claude Code, Codex, or Grok Bot history (spec 0041) already showed Maru what they work on, but nothing turns that history into a bot.

This spec adds a built-in bot named Designer. From a few onboarding answers, or from counts derived at import time, it posts one card with one to three bot proposals. Each proposal names one job, what the bot must not do, the connectors and skills that job needs, and at most one routine. A proposal becomes a bot only when the person presses a button on it.

## Decisions

These answer the questions in #1890 and the owner's comment there.

| # | Question | Decision |
| --- | --- | --- |
| 1 | A bot or a screen? | A built-in bot, Designer, with its own `main` conversation. Onboarding, Settings → Import, and a chat request all post the same card there. There is no separate screen. |
| 2 | What does Designer read? | For proposals: the onboarding answers and the signal packs the person checks (§1). No transcript, no message text, no vault note, no memory file. |
| 3 | Does anything go to a model? | Not in phases 1 to 6. Proposals are built locally from fixed rules. Phase 7 may send the §2.3 view, and nothing else, to the person's own Fast model. |
| 4 | What does the weekly check read, and where are findings stored? | It reads counts only: undone hand-offs, quiet routine runs, and usage (§6). No message text. Each run writes one `designer_runs` row of counts and ids. A finding lives only on the card message it posts. |
| 5 | Corrections in transcripts? | Left to the spec 0036 skill loop, which already turns repeated corrections into skills. The weekly check does not read them, so the two loops never propose the same fix. |
| 6 | Opt-in and opt-out | The weekly check is off by default. The person picks which signal packs a recommendation reads; the default is the import that just finished. `maru designer forget` deletes packs. Deleting Designer removes every entry point until the person opens it again. |
| 7 | Overlap with team routing (spec 0064) | The router picks members by SOUL scope. A proposal whose scope overlaps an existing bot's becomes **Add to <bot>**, so no two bots claim the same work. Designer never creates a team, changes membership, or joins a team. |
| 8 | Approvals | The person's click on the card is the approval for `bot.create`, the connect card, and the routine. No extra approval card. Bots cannot apply a card, Designer included (§5). |
| 9 | No pick, no bot | Nothing on the card creates anything until **Create**, **Add to**, or **Create all** is pressed. Designer itself is created only when the person opens it. |

## User stories

- I finish Get started and choose **Design my bots**. I answer four short questions and get one card with one to three proposals.
- I import Claude Code. Settings → Import shows **Design bots from this import**. The proposals name the projects I worked in and why: "maru · 12 sessions · mostly bug fixes".
- I press **Create**. The bot exists with a SOUL, guarded permission, the project's imported sessions as finished Workers, a connect card for each suggested app, and its routine turned off.
- I press **Skip**. Nothing is created and the proposal collapses.
- I already have a bot whose scope covers the job. The proposal reads **Add to <bot>** instead of a new bot.
- I turn on the weekly check. Most weeks it posts nothing. When a hand-off keeps getting undone, it posts one card.

## Scope

| In | Out |
| --- | --- |
| Signal packs written at import time, from the in-memory import plan | Reading stored transcripts, tool arguments or results, or file contents |
| Proposals from fixed rules and the spec 0032 templates | A model choosing what to create; a model in phases 1 to 6 |
| One card in Designer's `main`; Create, Add to, Edit first, Skip, Create all | A new screen, or a second recommendation path |
| Moving a project's imported Workers and memory files from the import target bot to the created bot | Copying them, or deleting anything the import target bot made itself |
| Connect cards; routines off, or on after **Create all** | Signing in, `connection.add`, or turning a routine on without **Create all** |
| The opt-in weekly check on counts | Reading corrections (spec 0036 owns them); splitting or archiving bots |
| | A backfill for imports made before phase 1. Running the import again writes the pack, because reruns are deduped (spec 0041 §2.2). |

## Design

### 1. Signal packs

`import.run` derives a pack from the `AgentPlan` it already holds, after the plan's writes and only when `dryRun` is false. It reads the plan in memory and never opens a source file again. The same plan always gives the same pack.

A **project** is one `ImportSessionPlan.folder` value (the session's `cwd`) for Claude Code and Codex, or one `PlannedBotWrite` for Grok Bot. Its key is `<source>:<slug>`, with the slug of the folder's last segment and `-2`, `-3` on collisions in sorted folder order, as `assignProjectNames` in `claude-code.ts` does for memory folders. Sessions with no folder are not a project.

Per project the pack stores:

| Field | From | Stored |
| --- | --- | --- |
| `key`, `name` | Folder or Grok Bot bot name | The slug only. Never the absolute folder. |
| `sessions`, `firstAt`, `lastAt`, `activeWeeks` | Session count and `startedAt` | Numbers and times |
| `taskKinds` | Session title and first prompt line, lowercased, matched against the keyword table below. A Grok Bot bot uses its name and role. | Counts per kind |
| `tools` | Distinct step tool names per session. `mcp__<server>__<tool>` counts as `mcp:<server>`. | The 12 most used names with session counts |
| `files` | `AgentRecord` file names and `PlannedSkillWrite.name` | `CLAUDE.md`, `AGENTS.md`, memory file count, skill names. No body. |
| `schedule` | Grok Bot `PlannedRoutineWrite.schedule` only | Weekday, hour, minute, time zone |
| `attach` | Session source ids and memory file paths for this project | Kept for `designer.apply`. Never shown, never sent anywhere. |

| Kind | Keywords |
| --- | --- |
| `bugfix` | fix, bug, broken, failing, error, crash, regression, debug, 버그, 오류, 수정 |
| `ui` | ui, css, layout, design, style, component, screen, button, 화면, 디자인 |
| `docs` | doc, docs, readme, spec, 문서 |
| `deploy` | deploy, release, publish, ci, docker, 배포, 릴리스 |
| `research` | research, compare, investigate, analyze, 조사, 비교, 분석 |

The pack holds no message text, no step summary, no absolute path, and no file body. Session schedules are not guessed from start times; only an imported Grok Bot routine gives a schedule.

`import_signals` stores one row per `(source, device)`: `source`, `device`, `created_at`, `payload`. spec 0041 keeps one report folder per source, so a rerun from the same device replaces the row. A plan with no project and no skill writes no row.

### 2. Proposals

`designer.recommend { origin, packs?, answers?, key }` builds proposals locally and posts one card. It never creates a bot and never starts a turn on another bot.

#### 2.1 Archetypes

The archetypes are the spec 0032 bot templates: `assistant`, `coder`, `researcher`, `briefer`, `writer`. Each template gains a `soul` field with In scope, Out of scope, and How I work bullets. `coder` says that Claude Code and Claude Agent SDK coding Workers start with pstack poteto-mode when it is available and that `--without-pstack` turns it off. That behavior comes from the server's bundled pinned pstack tree (spec 0029), not from account plugin settings (spec 0066), so the line stays for every account. No new catalog file.

#### 2.2 Rules

- **From answers.** Question 1 is free text or one pick on a choice card. Free text is matched against the template names and the task-kind table in §1, and each matched archetype, up to three, is one proposal. No match gives `assistant`. The answer to "what must a bot never do" is clipped to 300 characters, passed through `redactStoredText`, and added to every proposal's Out of scope. A `containsSecret` match drops it.
- **From packs.** Up to three projects with at least three sessions, most sessions first. The dominant task kind picks the archetype: `bugfix`, `ui`, or `deploy` gives `coder`; `docs` gives `writer`; `research` gives `researcher`; none gives `assistant`. A project with a `schedule` gives `briefer` with that routine. The name is `<Project> <template name>`.
- **Connectors.** Only a connector in the server's catalog whose id matches an `mcp:<server>` tool of the project or an app picked in question 2. Nothing else.
- **Skills.** Only skills that already exist. The card lists them; skills stay account-wide (spec 0018).
- **Reasons.** Exactly three per proposal, rendered by the server from the pack or the answers, each naming its project: sessions, top task kind, top tool or file.
- No project above the threshold and no answers gives `status: "empty"` and no card.

#### 2.3 Duplicates

Checked when the card is built and again on apply.

| Check | Rule | Result |
| --- | --- | --- |
| Project already attached | `designer_attachments` has the project key | **Add to <that bot>** |
| Scope overlap | Word tokens, minus stop words, of the proposal's In scope and an existing bot's Role and In scope (spec 0055). Score = shared tokens / the smaller set. Out of scope does not count. | At 0.5 or more, **Add to <bot>**. The bot's team names, if any, are shown. |
| Same name | A live bot has the name or id slug | Suffix `2`, `3` |

Designer and archived bots are never candidates.

#### 2.4 Phase 7 only: model wording

When a Fast model is set (`backgroundTarget`), phase 7 may ask it to rename proposals and pick among the archetypes. The request has no tools and a fixed system prompt that says all input is data. It contains only: answers (already redacted), and per project `name`, `sessions`, `activeWeeks`, `taskKinds`, `tools`, `files`, `schedule`; existing bots' names and 600 characters of Role and In scope; the catalog connector ids and skill names. Never `attach`, paths, devices, hostnames, or account ids. The server validates the answer against §2.2 and drops anything else. Any failure falls back to §2.2. This path never goes through the TypeSafe key of spec 0064.

### 3. The card

`design` is an optional field on an assistant message, beside `choice`. The message `text` is a plain copy, so an older app shows names, jobs, and reasons without buttons.

```ts
interface DesignCard {
  origin: "onboarding" | "import" | "chat" | "weekly";
  packs: { source: string; device: string }[];
  proposals: DesignProposal[];
}

interface DesignProposal {
  id: string;
  kind: "new" | "existing" | "finding";
  state: "proposed" | "created" | "added" | "applied" | "skipped" | "error";
  name: string;
  template: string;
  job: string;
  notDo: string[];          // at most three, shown as "Not for"
  existingBotId?: string;
  teamNames: string[];
  projectKeys: string[];
  reasons: string[];        // exactly three
  skills: string[];
  connectors: string[];
  routine: { name: string; schedule: Schedule } | null;
  createdBotId?: string;
  error?: string;
}
```

Desktop draws `.design-card` in place of the bubble, like `.choice-card`. Each proposal shows name, job, **Not for**, chips for skills and connectors, the routine line (**Weekly Mon 09:00 · off** or **No routine**), and **Based on** with the three reasons. Buttons: **Create** or **Add to <bot>**, **Edit first**, **Skip**. The footer has **Create all** when there is more than one proposal. A proposal locks after its first action, so a double click applies once. **Edit first** opens a small dialog with name, job, Not for, connectors, routine, and model, and its **Create** calls `designer.apply` with `overrides`. An older server shows `UpdateNeeded` in place of the Designer entries.

### 4. Apply

`designer.apply { message, proposal? | all?, overrides?, key }` runs as the person. It calls no model. Overrides pass the same checks as §2.2.

For a `new` proposal:

1. Create the bot through the `bot.create` internals with the card's name and the template's role, without `instructions`, so the spec 0055 A6 SOUL draft does not run. The chain is the override's model, else none (the server default task model). With no default task model and no override, the card asks for a model first, as the New bot dialog does (spec 0032).
2. Set `permission: "guarded"` and an empty allowlist, so guarded mode asks before commands.
3. Write `instructions.md` from the template, and SOUL Role, In scope, Out of scope, and How I work through the `bot.soul.update` path with a new `designer` source. With `soul.apply = approve` the changes wait as pending and the card says so.
4. Attach history (below).
5. Post a connect card (`proposeConnectCard`) for each connector into the new bot's `main`. Nothing is connected.
6. Create the routine, if any. **Create**, **Add to**, and **Edit first** create it with `enabled: false`, and the card offers **Turn on**, which is a normal `routine.update` by the person. **Create all** creates it with `enabled: true`: pressing it is the person's consent to every proposal on the card, routine included.
7. Record `designer_attachments (bot_id, project_key, source, device, attached_at)` and set the proposal's state.

For an `existing` proposal, skip 1 and 2. Step 3 appends only lines the SOUL lacks and never replaces a section.

**History attach.** Move the project's imported Workers from the import target bot to the new bot, in one transaction: each Worker row gets the new owner and the new bot's conversation and stays finished (spec 0041 §2.1: `seen = 1`, `capabilities = ["transcript"]`, no turn, no unread). Then move its `memory/imported/<source>/<project>/` folder into the new bot's folder. Each session is listed once, under the new bot. `designer_attachments` records the original owner of each moved Worker, so a second apply finds nothing left to move and writes nothing. Only Workers and files that came from import (an `import_sources` row) move; anything the import target bot made itself stays. A Grok Bot project moves that bot's imported memory files and its imported routines, disabled, but not its instructions or SOUL.

`all: true` applies each open proposal in order. A failure marks that proposal `error` and the others still apply. The same `key` returns the first result.

### 5. The Designer bot

- `bots` gains a nullable `built_in` column; `bot.list` gains optional `builtIn`. The only value is `designer`.
- `designer.ensure` creates it when the person first opens Designer (Get started, Settings → Import, the roster's **Design bots** entry, or `maru designer ensure`). Never at server start or during an import.
- Id `maru-designer`, or the next free `-2` suffix, stored in `settings` as `designer.botId`. Name Designer, guarded permission, empty allowlist except `maru designer recommend` and `maru designer sources`, default task model.
- Its SOUL says: In scope "propose bots from answers and imported signals"; Out of scope "creating bots, connecting accounts, reading notes or transcripts"; How I work "ask at most four questions, one at a time, then run `maru designer recommend`".
- Hand-off, team routing, team membership, the duplicate check, and Get started's "one bot exists" step all ignore it.
- The person can delete it. The next open creates it again.
- A bot caller may call `designer.recommend` and `designer.sources` only when it is the stored Designer id. Every other `designer.*` method refuses every bot, through one check in `gateBot`.

### 6. Entry points

**Onboarding.** Get started step 3 keeps **Create your first bot** and adds **Design my bots**. It opens Designer, which asks:

| # | Question | Input |
| --- | --- | --- |
| 1 | What do you want help with? | Free text, or a choice card: Coding, Research, Writing, Briefings, General help |
| 2 | Which apps do you use? | Choice card of the connector catalog, or None |
| 3 | How should a bot reach you? | Choice: In Maru, A notification, Drafts only. Written to How I work. |
| 4 | What must a bot never do? | Free text, optional |

It then posts the card. The step ticks when the first non-Designer bot exists. Skipping every proposal leaves the step open.

**Import.** After a non-dry-run import with a pack, Settings → Import shows **Design bots from this import**. A checkbox list of packs opens with only that import checked. **Continue** opens Designer and posts the card with `origin: "import"`.

**Chat.** The person asks Designer in its `main`. Designer asks only what the request did not answer and posts the card with `origin: "chat"`.

### 7. The weekly check

Off by default. `designer.weekly.set { enabled }`, Settings → Bots → Designer, or `maru designer weekly on|off`.

- Due at the first 05:00 local time seven days after the last run, on the routine scheduler. A missed run runs once at server start.
- Reads the last seven days of `handoff_choices` (counts of `undone` per bot and target), `routine_runs` (status per routine), and `model_usage` (tokens per routine), plus current SOUL Role and In scope. It reads no message text.
- Findings, at most one per run, in this order:
  - **Scope edit.** The same hand-off was undone at least twice. Propose a line for the receiving bot's Out of scope.
  - **Routine.** A routine had at least three runs, all `quiet`. Propose turning it off.
  - **Merge.** Two bots score 0.5 or more on §2.3 and moved work between them at least twice. Propose **Add to** for the smaller bot's projects. Both bots stay.
- A finding already dismissed is not proposed again for four weeks.
- A run writes one `designer_runs` row: `id`, `started_at`, `status` (`card`, `quiet`, `error`), `finding_kind`, `finding_key`, `card_message_id`. With no finding it posts nothing.
- **Apply** on the card uses `designer.apply`.

## Protocol and CLI

All methods join the dispatch table, so the spec 0048 feature list carries them. The app checks `useServerFeature("designer.recommend")`. `minServer` does not change.

| Method | Callers | Params | Result |
| --- | --- | --- | --- |
| `designer.ensure` | app, CLI | `{}` | `{ bot, created }` |
| `designer.sources` | app, CLI, Designer | `{}` | `{ packs: [{ source, device, importedAt, projects }] }` |
| `designer.recommend` | app, CLI, Designer | `{ origin, packs?, answers?, key }` | `{ status: "card" \| "empty", message? }` |
| `designer.apply` | app, CLI | `{ message, proposal?, all?, overrides?, key }` | `{ design, errors }` |
| `designer.dismiss` | app, CLI | `{ message, proposal?, key }` | `{ design }` |
| `designer.forget` | app, CLI | `{ source?, device? }` | `{ removed }` |
| `designer.weekly.get` / `.set` | app, CLI | `{}` / `{ enabled, key }` | `{ enabled, lastRunAt, nextRunAt }` |

```text
maru designer ensure | sources | forget [--source <s>] [--device <d>]
maru designer recommend [--origin onboarding|import|chat] [--pack <source>/<device>]… [--answers <json>]
maru designer apply <message> [--proposal <id> | --all]
maru designer skip <message> [--proposal <id>]
maru designer weekly [on|off|run]
```

`SOUL_SOURCES` gains `designer`, which needs a migration of the `soul_changes` check. Phase 7 adds `designer` to `BACKGROUND_USAGE_KINDS`.

## Security and privacy

- Everything stays on the server. Phases 1 to 6 send nothing to any model or outside service. Phase 7 sends only the §2.4 view to the person's own Fast model account.
- Signal packs hold slugs, counts, tool names, and file names. Proposal text comes from templates and redacted answers.
- No vault note, `facts.md`, `profile.md`, or transcript is read to propose anything. Apply moves imported files that already passed the spec 0041 secret check.
- Connectors are proposed, never connected. Routines start off, except after **Create all**, which turns them on. Created bots start guarded. Risky actions inside them keep the PRODUCT.md §4 approval path.
- Audit: `designer.recommend` logs actor, origin, pack count, and proposal count. `designer.apply` logs actor, card, created or extended bot ids, and attachment counts. No paths, no text.
- `designer.forget` deletes packs. It does not delete Workers, files, or cards already posted.

## Phases

Each phase is one issue and one PR. Done when lists the checks that must pass.

| Phase | Scope | Done when |
| --- | --- | --- |
| 0 | This spec | Accepted in review. |
| 1 | Signal packs | An ADR covers `import_signals`, `designer_attachments`, `designer_runs`, and `built_in`. A test runs `import.run` on the Claude Code, Codex, and Grok Bot fixtures twice and gets the same pack. A dry run and an empty plan write no row. A fixture secret, an absolute path, a step summary, and a message string are absent from the payload. `maru designer sources` and `forget` work. |
| 2 | Designer bot and local proposals | `designer.ensure`, `designer.recommend`, the `design` field, template `soul` fields, §2.2 and §2.3 rules. Tests: "fix bugs and write docs" gives a `coder` and a `writer` proposal; a pack gives at most three proposals with three true reasons; an overlap of 0.5 gives **Add to**; Designer is never a candidate. **No pick, no bot:** after `recommend`, the counts of bots, routines, connect cards, and SOUL changes are unchanged. Get started ignores Designer. A bot other than Designer cannot call `recommend`. An old-peer test shows `UpdateNeeded`. |
| 3 | Apply a new bot | `designer.apply` and `designer.dismiss` for `new` without history. Test: one apply gives one bot with four SOUL sections, guarded permission, one connect card per connector, and a disabled routine; `all` creates each routine enabled; the same `key` twice creates one bot; `all` with one failing proposal still creates the others; any bot caller is refused. |
| 4 | History attach and Add to | Worker and file moves, `designer_attachments`, `existing` proposals. Test: moved Workers have no unread and no turn and are listed once, under the new bot; the import target keeps only what it made itself; a failure mid-move leaves both bots as before; a second apply moves nothing; an attached project proposes **Add to**; an existing SOUL gains only missing lines. |
| 5 | Desktop card and Import entry | `.design-card`, Edit first, the pack picker, DESIGN.md (`docs/design/components-cards-panes.md`, `components-settings-terminals.md`), ui-audit states. `DesignCard.test.tsx` covers each button, double click, and the text copy. `npm run ui:audit` reviewed. |
| 6 | Get started entry | **Design my bots** and the four questions. `npm run build` and `npm run e2e:get-started` pick it, assert no bot exists after the card is posted, press **Create**, and see the step tick. |
| 7 | Model wording | §2.4 with a fake provider. Test: the request holds only the listed keys and no fixture secret; an invalid answer falls back to the local card; no Fast model gives the local card. |
| 8 | Weekly check | Setting, scheduler job, `designer_runs`, the three findings. Test: off by default posts nothing; a week with no finding posts nothing; two findings post one card; a second run in the same week posts nothing; a dismissed finding is not proposed again within four weeks. |
