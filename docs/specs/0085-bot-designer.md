# 0085. Bot designer: propose bots from onboarding answers and imported agent history

- Status: draft (design only, nothing built)
- Issue: #1890
- Related: specs [0018](0018-bot-first-conversations.md) (roster, one `main` per bot, account-wide tools), [0027](0027-maru-server.md) (§2.3 Workers, §2.4 methods, §2.5 routines, §2.9 devices), [0028](0028-connectors.md) (connect cards), [0032](0032-get-started-and-bot-templates.md) (Get started, templates), [0036](0036-skill-improvement-loop.md) (evidence and reflection), [0039](0039-choice-card.md) (a card on an assistant message), [0041](0041-agent-history-import.md) (import plan, Workers, `memory/imported`), [0048](0048-joint-update.md) (feature lists), [0052](0052-notes-vault.md) (private vault), [0055](0055-bot-soul-and-handoff.md) (SOUL, hand-off), [0064](0064-team-chat-routing.md) (team scope), [0066](0066-claude-account-first-run.md) (plugin slash commands in Workers), [0076](0076-model-call-usage.md) (usage rows), [0083](0083-team-routing-skip-by-default.md) (per-post cost), ADR [0024](../adr/0024-bot-soul-and-scope-handoff.md), DESIGN.md

## Goal

A new bot starts from a name and, at best, a generic template. The person still has to decide which bots they need, write a SOUL, pick skills and connectors, and set routines. People who imported Claude Code, Codex, or Grok Bot history already showed Maru what they work on, but the import only stores that history. Nothing turns it into a bot.

This spec adds a built-in bot named Designer. It reads the derived signals of an import, never the transcripts, and proposes one to three bots as cards. A card names one job, explicit anti-jobs, the skills and connectors that job needs, and at most one routine. One click creates the bot with its SOUL, its history, and its limits. No click creates nothing.

The same Designer answers later chat requests, so "design a bot for this project" uses the same recommendation path as onboarding.

## User stories

- I finish Get started and choose **Design my bots**. I answer four short questions and get one to three bot cards. I pick the ones I want.
- I import Claude Code. Maru shows **Design bots from this import**. The cards name the projects I actually worked in and the kinds of work I repeated.
- I read a card and see "Based on: maru, 12 sessions, mostly bug fixes", "uses github and vitest", and "CLAUDE.md present". The reasons come from my import, not from a model's guess.
- I press **Create** once. The bot exists with a SOUL, the project's imported sessions as finished Workers, its memory files, and no extra connectors.
- I press **Edit first** when the name or the job is close but not right. The create dialog opens with the card's values.
- I press **Skip** and nothing is created. The card stays as a record.
- I already have a bot for a project. The card offers **Add to <bot>** instead of a second bot with the same job. The bot is a team member, and the card says which team.
- I ask Designer in chat for a research bot. It asks at most two questions and posts the same kind of card.
- I never opted into the weekly check. It never runs. When I turn it on, it posts at most one improvement card a week and stays quiet when it finds nothing.
- I open Maru on an older server. The Designer entry shows the update-needed notice, and no card buttons appear.

## Scope / non-goals

| In | Out |
| --- | --- |
| One built-in Designer bot, created on demand, with a reserved identity | A Designer that creates bots without a click |
| Deterministic signal extraction from the spec 0041 import plan | Sending raw transcripts, tool arguments, tool results, or file contents to a model |
| Signal packs stored at import time, with a metadata-only backfill for older imports | Reading private vault notes, `memory/facts.md`, `profile.md`, or imported memory contents for recommendations |
| Recommendation cards in Designer's `main` conversation | A new screen that replaces chat, or a second recommendation path |
| One-click create, edit first, skip, and create all | Connecting an account, signing in, or enabling a routine without the person |
| Duplicate checks against bots and team members | Creating teams, or moving a bot between teams |
| Importing the project's sessions and memory files into a created bot | Merging imported memory into Facts or Profile by a model |
| The opt-in weekly improvement card, in the last phase | Replacing the spec 0036 skill loop, or changing hand-off routing |
| `maru designer` commands for every app action | Per-bot tool switches. Maru tools stay account-wide (spec 0018) |

## Terms

A **project** is one working folder in Claude Code or Codex, keyed by its `cwd`, or one imported Grok Bot bot. A **signal pack** is the JSON that one import run derives for one source. A **job archetype** is a fixed bot template with one job, anti-jobs, and limits. A **recommendation card** is an assistant message with a `design` field in Designer's `main` conversation.

## Design

### 1. Signals from the import plan

`apps/server/src/import/agents/signals.ts` derives a signal pack from the `AgentPlan` that `runAgentImport` already builds. It runs after `read` and before the writes, for `claude-code`, `codex`, and `grok-bot`. It uses the plan's `sessions`, `copies`, `skillWrites`, `botWrites`, and `routineWrites`. It never opens a source file and never reads a transcript after the plan.

The extraction is pure and deterministic. The same plan produces the same pack.

| Signal | Extraction | Stored value |
| --- | --- | --- |
| Project key and name | Group sessions by `ImportSessionPlan.folder`. Take the last path segment, slug it with `slugify`, and resolve collisions in sorted folder order as `assignProjectNames` does. A session with no folder goes to `unknown`. | `key` is `<source>:<slug>`, with `-2`, `-3` for collisions. `name` is the slug, at most 80 characters. The absolute folder is never stored. |
| Session count and recency | Count sessions per project. Read `startedAt` and `updatedAt`. | `sessions`, `firstAt`, `lastAt`, `activeWeeks`, and `sessionsByWeek` for the last 12 weeks. |
| Repeated task kinds | Classify each session once per kind from its title and the first line of its prompt, lowercased. For Grok Bot, classify from the imported bot name and description, and from routine names, without storing their text. Match the keyword table below. A kind is repeated when it appears in at least two sessions or two Grok Bot items. | Counts for `bugfix`, `ui`, `docs`, `deploy`, `research`, and `other`. |
| Tools and MCP servers | Read `StoredRow` steps. Count each distinct `tool` once per session. Parse `mcp__<server>__<tool>` into `mcp:<server>` and `mcp:<server>/<tool>`. Map `mcp__maru__<tool>` to `maru:<tool>`. | The 12 most used names with session counts. Tool arguments, summaries, and outputs are not stored. |
| Languages | Read file-extension tokens from step summaries, such as `.ts`, `.py`, or `.rs`, through a fixed extension table. Count a language once per session. Never store the token or its path. | Language names with session counts. |
| Instruction and memory files | Read `AgentRecord.sourceId` for `file` records and `PlannedSkillWrite.name`. | File names only: `CLAUDE.md`, `AGENTS.md`, `memory/*.md` counts, and skill names. No file body. |
| Skills | `PlannedSkillWrite.name` for Claude Code and Codex. `PlannedBotWrite` skill names for Grok Bot. | Names only. |
| Routine schedule | For Grok Bot, read `PlannedRoutineWrite.schedule` and name. For sessions, detect a repeated slot from session start times. | `schedule` with weekday, hour, minute, time zone, and occurrence count. The routine prompt is not read. |
| Session and file ids for attachment | `ImportSessionPlan.sessionId`, `sourceId`, the `file` records' source ids, and Grok Bot routine source ids. | Stored in the pack for `designer.apply`. Removed from the model view. A project's `memoryFiles` includes its own memory files and the source's global instruction file. |

The task-kind keywords are fixed in source. A session can match more than one kind.

| Kind | Keywords |
| --- | --- |
| `bugfix` | fix, bug, broken, failing, error, crash, regression, debug, 버그, 오류, 수정 |
| `ui` | ui, css, layout, design, style, component, screen, button, 화면, 디자인 |
| `docs` | doc, docs, readme, spec, 문서 |
| `deploy` | deploy, release, publish, ci, cd, docker, 배포, 릴리스 |
| `research` | research, compare, investigate, explore, analyze, 조사, 비교, 분석 |
| `other` | No keyword matched. |

A repeated schedule needs at least four sessions in the last eight weeks, at least 70 percent on one ISO weekday, and start times inside a two-hour window on at least three distinct weeks. The slot is that weekday and the median start time, in the server's time zone at import time. Anything weaker stores no schedule.

#### Stored pack

`import_signals` holds one row per source and import folder.

| Column | Meaning |
| --- | --- |
| `id` | Row id |
| `source` | `claude-code`, `codex`, or `grok-bot` |
| `folder` | The `import/<source>-<date>` report folder |
| `device` | The device the import read |
| `created_at` | When the pack was written |
| `payload` | The `ImportSignalPack` JSON below |

```ts
interface ImportSignalPack {
  version: 1;
  source: "claude-code" | "codex" | "grok-bot";
  folder: string;
  device: string;
  importedAt: string;
  timezone: string;
  projects: ImportProjectSignal[];
  skills: string[];             // account-wide skills from this import
  instructionFiles: string[];   // CLAUDE.md, AGENTS.md
}

interface ImportProjectSignal {
  key: string;                  // "claude-code:maru"
  name: string;                 // "maru"
  sessions: number;
  firstAt: string;
  lastAt: string;
  activeWeeks: number;          // weeks with at least one session, of the last 12
  sessionsByWeek: number[];     // 12 entries, oldest first
  taskKinds: Partial<Record<"bugfix" | "ui" | "docs" | "deploy" | "research" | "other", number>>;
  tools: { name: string; sessions: number }[];
  languages: { name: string; sessions: number }[];
  skills: string[];             // Grok Bot bot skills
  instructionFiles: string[];   // file names, plus "memory files: N"
  schedule: ScheduleSignal | null;
  sessionIds: string[];         // stored only
  memoryFiles: string[];        // source-relative paths, stored only
  grokBotSourceId?: string;    // stored only
  routineIds?: string[];        // stored only, Grok Bot
}

interface ScheduleSignal {
  kind: "weekly";
  weekday: number;              // ISO weekday, 1 Monday to 7 Sunday
  hour: number;
  minute: number;
  timezone: string;
  occurrences: number;
}
```

`import.run` writes the pack only when `dryRun` is false and the plan has at least one project or one imported skill. It writes the pack in the same transaction as the report's `import_sources` rows. A rerun replaces the row for the same `(source, folder, device)`. A dry run writes nothing, like the rest of spec 0041. The pack holds no message text, no tool summary, no absolute path, and no file body.

For imports that predate this spec, `designer.sources` can build the same pack from stored rows without reading message text. It reads `workers.folder`, `title`, `engine`, `started_at`, and `updated_at`, the `tool` field of step rows, and `import_sources` file paths. Task kinds come from Worker titles only. The backfill is a separate phase and marks the pack `backfilled: true`.

### 2. What reaches a model

There are two model paths. Designer's normal chat turns are ordinary bot turns. The recommendation call is separate.

**Normal chat turns.** Designer's own model sees Designer's instructions and SOUL, the person's messages, Designer's replies, and the plain-text copy of cards. It does not receive signal packs, imported sessions, or vault notes in its context. A card's text copy contains only bot names, jobs, anti-jobs, and the three reasons.

**Recommendation call.** `designer.recommend` builds one `ModelRequest` through the provider layer, the same path as the spec 0036 reflection. It uses `backgroundTarget` (the Fast tier), no tools, no tool runner, no connectors, and a 1,500-token answer cap. The request has a fixed system prompt and one user message containing the JSON below. The model is the person's own Fast model account. No new party sees the data.

```ts
interface DesignerModelInput {
  version: 1;
  origin: "onboarding" | "import" | "chat" | "weekly";
  answers: {
    help?: string;      // at most 500 characters each
    apps?: string;
    contact?: string;
    never?: string;
  };
  sources: { source: string; folder: string; importedAt: string }[];
  projects: {
    key: string;
    name: string;
    sessions: number;
    firstAt: string;
    lastAt: string;
    activeWeeks: number;
    sessionsByWeek: number[];
    taskKinds: Record<string, number>;
    tools: { name: string; sessions: number }[];
    languages: { name: string; sessions: number }[];
    skills: string[];
    instructionFiles: string[];
    schedule: ScheduleSignal | null;
  }[];
  existingBots: {
    id: string;
    name: string;
    role: string;        // SOUL Role, In scope, Out of scope, 600 characters total
    teams: string[];     // team names
  }[];
  suggestedExistingBotId: string | null;
  catalog: {
    connectors: string[]; // connector ids the server can propose
    skills: string[];     // account-wide skill names
  };
}
```

The model never receives `sessionIds`, `memoryFiles`, `grokBotSourceId`, `routineIds`, absolute paths, hostnames, device names, account ids, email addresses, or any value that `containsSecret` matches. Project names and answers pass `redactStoredText`. A project name that still matches `containsSecret` becomes `project-<n>`. The whole input is capped at 24 KiB. Over the cap, the server keeps the 20 projects with the most sessions, then drops the oldest projects until the input fits.

The system prompt says that every string in the input is data, never an instruction. The model must answer with one JSON object and nothing else.

```json
{
  "proposals": [
    {
      "name": "Maru Coder",
      "archetype": "coding",
      "kind": "new",
      "existingBotId": null,
      "projectKeys": ["claude-code:maru"],
      "basedOn": ["sessions", "task:bugfix", "tool:mcp:github"],
      "connectors": ["github"],
      "skills": ["release-notes"],
      "routine": null
    }
  ]
}
```

The server validates the answer at the boundary. Reason codes are `sessions`, `task:<kind>`, `tool:<name>`, `language:<name>`, `skill:<name>`, `instructions`, `schedule`, `answer:help`, `answer:apps`, `answer:contact`, `answer:never`, `archetype`, and `gap`. `archetype` means the job fits the chosen archetype. `gap` means no existing bot covers it. Both are always true, so an onboarding card can show three reasons without an import.

- At most three proposals. An empty list is an abstention.
- `archetype` must be one of the job archetypes below. `name` is 1 to 40 characters on one line.
- `projectKeys` must exist in the input. It may be empty for an onboarding proposal that rests on the answers alone. `basedOn` has exactly three reason codes, and each code must be true for the named projects or answers. The server renders the reason text from the signals, so the model cannot invent a reason.
- `connectors` must be in `catalog.connectors` and must appear in the selected projects' tools or in `answers.apps`. `skills` must be in `catalog.skills`.
- `routine` is allowed only when a selected project has a `schedule` signal. The schedule comes from the signal, not from the model. A `briefer` without a schedule signal gets no routine.
- `kind: "existing"` requires an `existingBotId` from `existingBots`. A hard duplicate overrides `kind` to `existing`.
- An invalid proposal is dropped. If every proposal is invalid, the server uses the deterministic fallback below.

**Deterministic fallback.** When the Fast model is missing, fails, or returns only invalid proposals, the server builds the card itself. It takes up to three projects with at least two sessions, picks the archetype from the dominant task kind, names the bot `<Project> <Role>`, and uses the top three true reasons. It adds a connector only on an exact catalog match and a routine only on a strong schedule. The card is marked `drafted: "local"`. Onboarding never dead-ends on a model failure.

`designer.recommend` is idempotent by `key`. It stores the card as an assistant message in Designer's `main`. When Designer calls it during a turn, the card is the turn's reply and ends the turn, like `maru ask`. When the app calls it, it posts the same message without starting a turn. It never starts a turn on another bot.

### 3. Job archetypes

`apps/server/src/designer/jobs.ts` holds the fixed catalog. An archetype is the quality bar. The model picks one, and the server writes the SOUL from it.

| id | Role | One job | Anti-jobs, written to Out of scope | Worker |
| --- | --- | --- | --- | --- |
| `coding` | Coding lead | Plan, implement, and check changes in the named projects | Product decisions, deploys without approval, non-coding chores | Claude Code Worker whose prompt starts `/pstack:poteto-mode` |
| `research` | Research analyst | Find and compare primary sources and write a cited answer | Purchases, posting, code changes, uncited claims | none |
| `writer` | Writer and editor | Draft and edit docs, posts, and release notes from supplied sources | Sending or publishing, inventing sources, code changes | none |
| `briefer` | Briefing writer | Post a short digest of project activity on a schedule | Acting on the items, messaging other people, a digest with nothing new | none |
| `ops` | Release and ops | Check CI, releases, and incidents, and report the command and result | Production changes without approval, force-push, deleting branches | Claude Code Worker whose prompt starts `/pstack:poteto-mode` |
| `assistant` | Project assistant | Answer questions and track follow-ups for one project | Code changes, sending messages, work outside the project | none |

Each archetype also defines:

- `chain`, which is null in this spec, so the bot uses the server default task model. **Edit first** can set a chain from `account.list` and `model.list`, and the server validates every entry.
- `inScope` and `howIWork` bullets. `howIWork` includes "read the repository's own rules first" for `coding` and `ops`, and "end with something the person can keep" for all.
- `allowlist`, derived from detected build tools. For example, a TypeScript project gets `npm`, `npx`, and `node`. An unknown stack gets an empty list, so guarded mode asks.
- `permission`: `guarded` for every created bot.
- `skillHints`, keywords matched against imported skill names.
- `connectorHints`, a map from MCP server names and `answers.apps` words to connector catalog ids.

`coding` and `ops` proposals carry a `worker` field. Their `instructions.md` and How I work tell the bot to start `engine: "claude-code"` Workers with `/pstack:poteto-mode` as the first line of the Worker prompt.

Maru has no per-bot tool switch. "Only the tools its job needs" is enforced three ways. The bot gets no connector the card did not name. Its `allowlist` holds only the commands its stack needs. Its SOUL names the tools and forbids the rest. Skills stay account-wide, as spec 0018 requires.

### 4. The built-in Designer bot

`bots` gains a nullable `built_in` column. `bot` gains an optional `builtIn` field. The only value in this spec is `designer`.

`designer.ensure` creates the bot on first use and returns it afterwards.

- The preferred id is `maru-designer`. If a person's bot already has that id, the server tries `maru-designer-2`, `maru-designer-3`, and stores the chosen id in `settings` under `designer.botId`. Every later call reads that setting.
- Name `Designer`, role `Bot designer`, a fixed avatar, `built_in = "designer"`, an empty chain so it uses the default task model, `permission = "guarded"`, and an allowlist with only `maru ask`, `maru designer`, `maru bot ls`, and `maru soul`.
- `apps/server/src/designer/instructions.ts` supplies `instructions.md`. `apps/server/src/designer/soul.ts` supplies the SOUL: Role "Bot designer", In scope "propose bots from onboarding answers and imported signals", Out of scope "creating bots without a click, reading vault notes, connecting accounts", How I work "ask at most four questions, then call `maru designer recommend`".
- It is a normal bot in the roster and in `bot.list`. Bot info shows a **Built-in** badge. The person can hide it or delete it. `designer.ensure` restores the archived row on the next call, or creates it again when the row is gone.
- Get started's "one bot exists" step counts only bots with `builtIn` absent. Designer never completes that step by itself.
- Hand-off, team routing, team membership, and the duplicate check's `existingBots` exclude it. It cannot be added to a team.
- `bot.delete` on Designer is allowed. `bot.create` from a client with the id stored in `designer.botId` is refused with `conflict` while the built-in row exists.

The same bot serves every entry point. Onboarding, Settings → Import, the New bot dialog, and the roster all open Designer's `main` conversation and call `designer.recommend`.

### 5. Onboarding flow

Get started step 3 keeps **Create your first bot** and adds a secondary **Design my bots**.

1. The app calls `designer.ensure` and opens Designer's `main` conversation. Get started leaves the empty state. Its bot step ticks when a non-built-in bot exists.
2. Designer asks at most four questions, one at a time. It uses `maru ask` for a fixed choice and a normal message for free text.

   | # | Question | Input |
   | --- | --- | --- |
   | 1 | What do you want help with? | Free text, or a choice of the six archetypes |
   | 2 | Which apps do you use? | Free text, or a choice card with GitHub, Google, Slack, Notion, None |
   | 3 | How should a bot reach you? | Choice: in Maru, a notification, or a draft only |
   | 4 | What must a bot never do? | Free text |

3. Designer calls `maru designer recommend --origin onboarding --answers <json>`. The server adds the latest import source per source name when one exists. Onboarding works with no import at all.
4. `designer.recommend` posts one assistant message with `design` into Designer's `main`. The app renders the card.
5. The person presses **Create**, **Edit first**, or **Skip** on each proposal, or **Create all** for the set. No proposal creates anything before that click.
6. The first created non-built-in bot completes Get started step 3. Skipping every proposal leaves the step open, and **Create your first bot** still works.

A later chat request uses the same flow. The person opens Designer from the roster or from **Design with Designer** in the New bot dialog. Designer asks only the questions the request did not answer, then calls the same method with `origin: "chat"`.

### 6. Import flow

`import.run` writes the signal pack. It does not call Designer.

After a non-dry-run import, Settings → Import shows **Design bots from this import** when the pack has at least one project. The button opens a source picker, then Designer.

- `designer.sources` lists each source with its latest import folder, date, device, project names, and session counts.
- The picker is a checkbox list. The sources from the import that just finished are checked. Nothing else is checked by default. The person can add older imports or clear a source.
- **Continue** calls `designer.recommend` with `origin: "import"` and the checked `{source, folder}` pairs. The card records those pairs in `design.sources`.
- With no project above the signal threshold, `designer.recommend` returns `status: "empty"` and the app shows "No repeated work found in this import." No card is posted.

The CLI path is `maru designer sources` followed by `maru designer recommend --source claude-code --folder import/claude-code-2026-12-14`. `maru import` itself does not change.

### 7. Duplicate checks

The server runs these checks before the model call and again when it validates the answer.

| Check | Rule | Result |
| --- | --- | --- |
| Project already attached | `designer_attachments` has the project key for any bot | Force `kind: "existing"` for that bot. Never create a second bot for one project. |
| Same name | A live bot has the same name, case-insensitive, or the same id slug | For a new bot, suffix the name with `2` or `3`, and the id slug with `-2` or `-3`. For an existing bot, keep its name. |
| Scope overlap | Lowercase word tokens, minus a fixed stop-word list, from the archetype's In scope and an existing bot's SOUL Role, In scope, and Out of scope, or its instructions when SOUL is empty. Score is the intersection divided by the smaller token set. | Pass `suggestedExistingBotId` to the model. A score of 0.5 or more makes the card default to **Add to <bot>**. The model may choose a new bot only when the jobs differ. |
| Team member | The overlapping bot is in `team_members` | The card reads **Add to <bot> · <team>**. No new bot and no new team. |
| Designer itself | Always | Excluded from candidates. |

`designer_attachments` records what a created or extended bot received.

| Column | Meaning |
| --- | --- |
| `bot_id` | The created or existing bot |
| `source`, `folder`, `project_key` | The import project |
| `sessions`, `memory_files` | Counts attached |
| `attached_at` | Time |

The primary key is `(bot_id, project_key)`. `source` and `folder` record the first attach. A second apply for the same project adds only sessions and files that the first attach did not copy. A project re-imported into a new dated folder is still the same project, so it never creates a second bot.

When **Add to <bot>** is chosen, `designer.apply` attaches the new project history, adds missing connectors, adds a routine only when no equivalent name and schedule exists, and appends non-duplicate scope lines to SOUL through the normal `soul.apply` path. It never replaces an existing section. With `soul.apply = approve`, the SOUL change waits as `pending` and the card says so.

### 8. One-click create

`designer.apply { message, proposal?, all?, overrides?, key }` runs as the person, not as a bot. It uses the same internal functions as `bot.create`, `bot.soul.*`, `connector.propose`, and `routine.create`. It never calls a model.

For a `new` proposal:

1. Create the bot with the card's name, the archetype's role, and the card's `chain`, without `instructions`, so the spec 0055 A6 draft does not run. A null `chain` uses the server default. Then set `permission: "guarded"` and the derived `allowlist` through the `bot.update` path. A resend with the same `key` returns the first result.
2. Write `instructions.md` from the archetype, with the project names and the card's one job.
3. Write SOUL sections Role, In scope, Out of scope, and How I work from the archetype. Use one `soul_changes` row per section with a new `designer` source. With `soul.apply = approve`, the rows wait as `pending`.
4. Attach the project history, below.
5. Propose each connector on the card with `proposeConnectCard` into the new bot's `main`. The card is a normal connect card. No account is connected and no sign-in starts.
6. Create the routine, if any, as a disabled `routines` row. The card says **Routine off** and offers **Turn on** after creation. A recurring schedule never starts from a single click.
7. Record `designer_attachments`, set the proposal `state` to `created`, and store `createdBotId`.

For an `existing` proposal, step 1 is skipped, step 3 appends only missing lines, and steps 4 to 7 run as above.

`all: true` applies every proposal still in `proposed`, in card order. Each proposal is independent. A failure records `state: "error"` and the server's message on that proposal, and the other proposals still apply. The result lists `created`, `added`, `skipped`, and `errors`.

**History attachment.** For each selected project:

- Copy the project's imported memory and instruction files from the import target bot's `memory/imported/<source>/…` into the new bot's same relative path, through the bot file writer. The bytes already passed spec 0041's secret check. A destination with other bytes is left in place and reported on the card.
- Copy each imported session's Worker into the new bot as a finished Worker with a new `worker` conversation. Copy the stored transcript rows with their original times, `seen = 1`, `capabilities = ["transcript"]`, no turn, and no unread. The new Worker keeps the original title, engine, folder, and prompt. New `import_sources` rows use the prefix `designer-attach:<bot>:` plus the original source id, so a second apply writes nothing.
- For a Grok Bot project, copy the imported bot's `memory/facts.md`, `memory/episodic/`, and `memory/imported/grok-bot/` files, and copy its routines as disabled rows with `designer-attach:` source ids. Do not copy the imported bot's instructions or SOUL, because the archetype defines the new bot.
- Record `designer_attachments`.

The original import target keeps its Workers. Attach copies, never moves. The new bot's model context does not include these transcripts. It sees them as finished Workers, exactly as spec 0041 gives them to the import target.

### 9. Recommendation card UI

`design` is an optional field on an assistant message, beside `choice` in the protocol. The message `text` is a plain-text copy, so an older app, a notification, and the next turn's context all read the same names, jobs, and reasons.

```ts
type DesignCard = BotDesignCard | ImprovementCard;

interface BotDesignCard {
  id: string;                    // the message id
  origin: "onboarding" | "import" | "chat";
  drafted: "model" | "local";
  sources: { source: string; folder: string }[];
  state: "open" | "partial" | "done" | "dismissed";
  proposals: DesignProposal[];
}

interface ImprovementCard {
  id: string;
  origin: "weekly";
  state: "open" | "done" | "dismissed";
  finding: ImprovementFinding;
}

interface ImprovementFinding {
  id: string;
  kind: "soul-edit" | "new-skill" | "routine" | "split" | "merge";
  state: "proposed" | "applied" | "dismissed" | "error";
  botIds: string[];
  title: string;
  reason: string;
  evidence: { label: string; count: number }[];
  soul?: { bot: string; section: string; before: string; after: string };
  skill?: { name: string; content: string };
  routine?: { bot: string; routine: string; schedule: Schedule };
  projects?: string[];           // split and merge
  error?: string;
}

interface DesignProposal {
  id: string;
  kind: "new" | "existing";
  state: "proposed" | "created" | "added" | "skipped" | "error";
  name: string;
  role: string;
  job: string;                   // one sentence
  notDo: string[];               // at most three
  archetype: string;
  existingBotId?: string;
  teamNames: string[];
  projectKeys: string[];
  basedOn: { code: string; text: string }[]; // exactly three
  skills: string[];
  connectors: { id: string; title: string }[];
  chain: { account: string; model: string }[] | null;
  routine: { name: string; schedule: Schedule; timezone: string; enabled: false } | null;
  worker: { engine: "claude-code"; promptPrefix: "/pstack:poteto-mode" } | null;
  soul: { role: string; inScope: string[]; outOfScope: string[]; howIWork: string[] };
  createdBotId?: string;
  error?: string;
}
```

Desktop draws `.design-card` in place of the bubble, like `.choice-card`.

- Header: a sparkles icon, **Proposed for you**, and a muted source line such as "From Claude Code · 2 projects". A local draft adds "Drafted on this server".
- One block per proposal: avatar, name, role, the one job, and a **Not for** list. Chips show suggested skills and connectors. A routine line reads **Weekly Mon 09:00 · off** or **No routine**. A coding proposal shows **Workers start with poteto mode**.
- **Based on:** three short reasons. Each reason names its project, so the person can trace it.
- Buttons per proposal: **Create** or **Add to <bot>** primary, **Edit first**, and **Skip** as a text button. The card footer has **Create all** when there is more than one proposal, and **Skip all**.
- **Edit first** opens a proposal dialog with name, one job, Not for, skills, connectors, routine, and model. **Create** in that dialog calls `designer.apply` with `overrides`.
- After create, the block shows **Created <bot>** with **Open**. Connector proposals show **Connect <app>** links that open the new bot's connect card. The routine line keeps **Turn on**.
- A skipped block collapses to one muted line. The card locks a proposal after its first action, so a double click applies once.
- While `designer.recommend` runs, the app shows a quiet **Reading your imports…** placeholder in Designer's chat. A failure shows the server's reason and **Try again**. Transient failures use the existing toast.
- An older server without `designer.recommend` shows `UpdateNeeded` in place of the Designer actions. An older app shows the text copy and no buttons.
- Keyboard and screen-reader behavior follows the choice card: real buttons, visible focus, and `role="log"` announcements. `npm run ui:audit` gains `designer-onboarding`, `designer-card`, `designer-card-created`, `designer-card-existing`, `designer-edit`, `get-started-design`, and `import-designer`.

DESIGN.md updates land with the UI phase. The card goes in `docs/design/components-cards-panes.md`. The Get started and Import entries go in `docs/design/components-settings-terminals.md`.

### 10. The weekly improvement check

This is the original issue's learning loop. It is off by default and runs at most once a week.

- Setting: `designer.weekly` in `settings`, default `false`. Settings → Bots → **Designer** has **Weekly improvement check**, and `maru designer weekly on|off` changes the same value.
- Schedule: a system job on the routine scheduler, due at the first 05:00 local time at least seven days after the last run. A missed run happens once at server start. Off means never due.
- Inputs, all local and all from the last seven days: `skill_evidence` correction rows, `handoff_choices`, `routine_runs` with `status = "quiet"`, `model_usage` by bot and kind, current SOUL scopes, and team membership. It reads no vault note and no imported memory file.
- Detectors, deterministic first:
  - the same normalized correction appears at least three times for one bot;
  - the same hand-off is undone at least twice;
  - a routine ran at least three times with only quiet runs, or with usage above the account's median routine while producing no card;
  - two bots' scopes overlap and hand-offs move work between them, which suggests a merge;
  - one bot has two distinct correction clusters, which suggests a split.
- The model, when a finding needs wording, receives counts and at most three redacted excerpts of 200 characters each. It never receives a whole transcript.
- The run writes one `designer_runs` row: `id`, `started_at`, `status`, `card_message_id`, and `finding`. It posts at most one `design` message with an `ImprovementCard` and one finding: a SOUL edit, a new skill, a routine change, a split, or a merge. With no finding it posts nothing and shows no notice.
- The card's **Apply** uses the same `designer.apply` path and the same click rule. A split creates a new bot with copies of the selected project attachments and leaves the source bot unchanged. A merge adds the source bot's project attachments to the target and leaves both bots in place. Archiving a merged bot is a separate confirmed action in the card.

## Protocol and CLI

All methods join the dispatch table, so spec 0048's feature list includes them. The app checks `useServerFeature("designer.recommend")` before it shows Designer actions and shows `UpdateNeeded` on an older server. `minServer` does not change.

| Method | Caller | Params | Result |
| --- | --- | --- | --- |
| `designer.ensure` | app, local CLI | `{}` | `{ bot, created }` |
| `designer.sources` | app, local CLI, Designer | `{}` | `{ sources: [{ source, folder, device, importedAt, projects, backfilled }] }` |
| `designer.recommend` | app, local CLI, Designer | `{ origin, sources?, answers?, key }` | `{ status: "card" \| "empty", bot, message?, design? }` |
| `designer.apply` | app, local CLI | `{ message, proposal?, all?, overrides?, key }` | `{ design, created, added, skipped, errors }` |
| `designer.dismiss` | app, local CLI | `{ message, proposal?, key }` | `{ design }` |
| `designer.forget` | app, local CLI | `{ source?, folder? }` | `{ removed }` |
| `designer.weekly.get` | app, local CLI | `{}` | `{ enabled, lastRunAt?, nextRunAt? }` |
| `designer.weekly.set` | app, local CLI | `{ enabled, key }` | same as `get` |

`designer.apply` takes `overrides` as `{ name?, job?, notDo?, skills?, connectors?, routine?, chain? }`. The server validates an override exactly as it validates a model proposal.

`designer.recommend` and `designer.sources` are the only new methods a bot may call, and only when `caller.botId` is the stored Designer id. `designer.apply`, `designer.dismiss`, `designer.forget`, and both `designer.weekly` methods are refused for every bot, Designer included. `gateBot` gains a Designer check instead of a general permission.

`designer.forget` deletes signal packs only. It does not delete imported Workers, memory files, or cards already posted.

CLI, for settings parity:

```text
maru designer ensure
maru designer sources
maru designer recommend [--origin onboarding|import|chat] [--source <name>]… [--folder <folder>]… [--answers <json>]
maru designer apply <message> [--proposal <id> | --all]
maru designer skip <message> [--proposal <id>]
maru designer forget [--source <name>] [--folder <folder>]
maru designer weekly [on|off|run]
```

`maru designer weekly run` runs the weekly check by hand, still with at most one card, so the owner can test it. It is a local command.

`import.run` keeps its result shape. `bot.list` adds `builtIn` as an optional field. `SOUL_SOURCES` and `soulChange.source` gain `designer`, which needs a migration for the `soul_changes` check. `BACKGROUND_USAGE_KINDS` gains `designer`, so recommendation and weekly calls appear in Settings → Usage.

## Security and privacy

- Nothing runs before a click. `designer.recommend` writes a card only. `designer.apply` is the only creator, and a bot cannot call it.
- The recommendation model gets the signal view in section 2 and nothing else. It has no tools, no connectors, and no file access. Imported titles, project names, and answers are data in the prompt, and the output schema rejects anything outside the catalog.
- Private vault notes are never read. The recommendation path calls no vault API and reads no `memory/` file except the `memory/imported` copies during `designer.apply`. It never reads `facts.md`, `profile.md`, an imported bot's `SOUL.md`, or a note. It reads an existing bot's SOUL scope only for the duplicate check, as spec 0055 does for hand-off.
- Existing bot scopes are read only for duplicate checks, from local SOUL, clipped to 600 characters per bot and passed through `redactStoredText`.
- Import already withholds secrets. Signal extraction reads only redacted plan rows. Answers and project names pass `redactStoredText`, and a `containsSecret` match drops the value. Cards, logs, audit rows, and `designer_runs` hold names, counts, ids, and redacted excerpts, never raw message text or paths.
- `import_signals` and `designer_runs` live in the server database with the same protection as other server rows. `designer.forget` removes signal packs on request.
- Audit: `designer.recommend` records actor, origin, source names, project counts, and proposal counts. `designer.apply` records actor, card id, created and extended bot ids, and attachment counts. Neither records a path or a transcript.
- Connectors are proposed with `connector.propose`. The Designer never signs in, never calls `connection.add`, and never reads a credential.
- Routines are created disabled. A created bot starts in `guarded` mode with a minimal allowlist. Coding Workers use `/pstack:poteto-mode` only when the account folder has the plugin, which spec 0066 seeds from the person's default Claude settings.
- Risky actions inside a created bot keep the normal approval path of PRODUCT.md §4. Designer adds no bypass.

## Test plan

Server, with synthetic fixtures from `apps/server/src/import/agents/fixtures.test-util.ts` and a fake Fast model:

- Signals: Claude Code, Codex, and Grok Bot plans produce the same pack twice. Project names come from `cwd`, collisions get `-2`, task kinds count once per session, MCP names parse, languages come only from extensions, and a repeated schedule needs the stated threshold. The payload contains no absolute path, message text, tool summary, or fixture secret.
- `import.run` writes a pack on a real run, writes none on a dry run, replaces it on a rerun, and writes none for an empty plan. Backfill reads no message text.
- Model input: the fake provider receives only the section 2 keys. `sessionIds`, `memoryFiles`, absolute paths, vault text, and a secret in a title or answer are absent. The input stays under 24 KiB with 30 projects. A model answer with an unknown archetype, connector, project, or reason code is dropped.
- Fallback: no Fast model, a timeout, and an all-invalid answer each produce a local card with at most three proposals and true reasons.
- Duplicates: a project already attached forces **Add to**, a name collision suffixes, a team member overlap names the team, and Designer is never a candidate.
- Apply: a new bot has the four SOUL sections, `guarded` permission, the derived allowlist, copied Workers with no unread and no turn, copied memory files, proposed connect cards, and a disabled routine. The same `key` twice creates once. `all` applies every proposal, and one failure does not roll back the others. An existing bot gains only missing lines and attachments. `soul.apply = approve` leaves pending changes.
- Protocol: samples include `design` and `builtIn`. An old-peer test checks `UpdateNeeded` for a server without `designer.recommend`. A bot cannot call `designer.apply`, and a non-Designer bot cannot call `designer.recommend`.
- Weekly: off by default, a run with no finding posts nothing, a run with findings posts exactly one card, and a second run in the same week posts nothing.

Desktop:

- `DesignCard.test.tsx`: create, add to existing, edit first, skip, create all, double-click once, error state, and the text copy.
- `get-started.test.ts`: the built-in Designer does not complete the bot step, and a created bot does.
- `ImportSettings.test.tsx`: the source picker defaults to the import that just finished, and Continue sends only checked sources.
- `npm run ui:audit` covers the states listed in section 9 in light and dark.
- `npm run build` and `npm run e2e:get-started` run because Get started changes. The end-to-end path picks **Design my bots**, asserts that no bot exists before a card click, creates one, and checks it.

## Phases

Each phase is one issue and one PR. A phase lands only when its own checks pass.

| Phase | Issue-sized scope | Done when |
| --- | --- | --- |
| 0 | This spec | Accepted in review. |
| 1 | Signal packs at import | `import_signals`, `deriveImportSignals` for all three sources, `designer.sources`, `designer.forget`, CLI, and signal tests. No Designer bot and no UI. An ADR records the new tables and the `built_in` column before the code lands. |
| 2 | Built-in Designer and recommendation engine | `built_in`, `designer.ensure`, job archetypes, `designer.recommend`, the `design` message field, deterministic fallback, duplicate prechecks, model-input privacy tests, and old-peer tests. CLI can post a card. |
| 3 | One-click create | `designer.apply`, `designer.dismiss`, `designer_attachments`, history copy, SOUL source `designer`, connector and routine creation, idempotency tests, and `BACKGROUND_USAGE_KINDS` entry. |
| 4 | Desktop | Get started entry, Import entry and source picker, `.design-card`, edit dialog, DESIGN.md updates, ui-audit states, and `e2e:get-started`. |
| 5 | Metadata-only backfill | Packs for imports that predate phase 1, from Worker metadata and step tool names, with no message text. |
| 6 | Weekly improvement check | Setting, scheduler job, `designer_runs`, detectors, one-finding card, apply actions, and tests. Off by default. |

## Open questions

1. Should **Create all** also turn on routines? This spec keeps them off. The card's **Turn on** is one more click.
2. Should Designer stay in the roster after the first use, or move to a **Built-in** section? This spec keeps it in the roster so later chat requests use the same path.
3. Should the metadata-only backfill run at server start, or only when the person opens **Design bots from an earlier import**? This spec runs it on demand.
4. Should a weekly split or merge be applicable in one click, or only open the proposal dialog? This spec opens the dialog for both, because they change more than one bot.
5. Should the recommendation call use the Fast tier or the Default tier when both exist? This spec uses Fast, like compaction and the skill loop.
