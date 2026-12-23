# 0036. Skill improvement loop

- Status: accepted (with first implementation; automatic during conversation since #662)
- Milestone: after M2
- Issue: #499, #662
- Related: spec [0006](0006-classify-bots-and-skills.md) (skill lifecycle, library), spec [0003](0003-approvals-and-safety.md) (approvals, outside content is data), spec [0002](0002-routines-and-briefings.md) (scheduled runs), spec [0027](0027-classify-server.md) (§2.4 methods, §2.6 permissions), spec [0020](0020-memory-and-artifacts.md) (per-bot memory), spec [0037](0037-bot-speaks-first.md) (wake turns, used for the notice)

## Goal

Bots repeat the same procedures and take the same corrections across sessions. Skills already hold reusable procedures (`<dataDir>/skills/<name>/SKILL.md`), but nothing writes or revises them from what happened in a conversation.

This spec adds a personal skill improvement loop to Maru Server, in four stages:

1. **Evidence.** Completed tool calls and user messages leave small rows: a skill was loaded, a tool call failed or was denied, the user corrected the bot.
2. **Reflection.** In the background after a turn that left new evidence (at most once in 10 minutes per bot), once a day as a catch-up, or by hand, a run shows recent evidence and the current catalog to a bot's model and asks it to propose a new skill, an update, a retirement, or nothing.
3. **Verification.** Fixed checks run on each proposal, then a model judge: every create and retire, and a sample of updates. A proposal that fails is kept as `rejected` and never applied.
4. **Activation.** A verified proposal applies at once. Nobody approves it. Every applied change is a new version; earlier versions stay on disk.
5. **Notice.** After a create, the bot tells the user in one short sentence, in the conversation the evidence came from, that it made a skill and what it is for. Updates and retires are silent.

The loop is on by default. The user either notices nothing or hears from the bot that it made a skill; there is no switch to find and nothing to approve. The loop changes skill files only. It does not change model weights, shipped skills, or skills the user wrote.

## User stories

- I install Maru and talk to my bot. I never turn anything on.
- After I correct my bot twice about the same procedure in two different turns, a few minutes later the bot says in the same chat, in my language, that it made a skill for that procedure. I did not approve anything.
- A skill the loop made keeps failing at one step. The next run proposes a fix, the checks pass, and the new version is in place the next time a bot reads the skill.
- I run `maru skill ls` and see, for each skill, whether it ships with Maru, is mine, or was made by the loop, and which proposal made its current version.
- I run `maru skill evidence --conversation <id>` and see what the loop recorded for that conversation without reading the transcript.
- I turn the loop off with `maru skill loop off`. No more runs start, nothing applies, and no bot announces a skill. The skills it made stay where they are, and the loop stays off.

## Scope / non-goals

| In | Out |
| --- | --- |
| Evidence rows for skill loads, failed and denied tool calls, and user corrections | Improving shipped skills from traffic across installs |
| Reflection in the background after turns, a daily catch-up run, and a manual run | Editing skills the user wrote, or shipped skills |
| Fixed checks, the judge, the cap of 10 loop-made skills | Changing model weights |
| A one-sentence notice from the bot after a create | A notice for an update or a retire, or a new protocol field for the notice |
| Versioned writes in `<dataDir>/skills`, provenance, the on/off setting | A desktop screen. Origin, provenance, proposals, and the setting are shown and changed through `maru skill …` (the settings-parity rule). A screen is a follow-up |
| `skill.list` origin fields and new `skill.*` methods | Per-skill enable/disable. Retire removes a loop-made skill from the catalog; turning a user's own skill off is a follow-up |
| | Per-bot skill catalogs. Loop-made skills are account-wide, like the rest of `<dataDir>/skills` |

## Design

### Evidence

A new table `skill_evidence` (migration 27, `skill_loop`) holds one row per signal:

| Column | Meaning |
| --- | --- |
| `id` | Row id, cited by proposals |
| `turn_id`, `conversation_id`, `bot_id` | Where it happened |
| `message_id` | The step or user message that produced it |
| `kind` | `skill-load`, `tool-failed`, `tool-denied`, or `correction` |
| `skill` | The skill name for a `skill-load` or a failed `skill:` read |
| `tool` | The tool name, for tool rows |
| `detail` | Up to 500 characters, passed through the same secret redaction as stored tool results |
| `created_at` | Time |

Rows are written in the same transaction that stores the result:

- **Tool rows** come from the agent loop (`apps/server/src/loop/engine.ts`, after a tool step's result is stored). A `read` call whose `path` is `skill:<name>` and that succeeded is a `skill-load`. Any call with status `failed` is `tool-failed`; status `denied` is `tool-denied`. The detail is the stored summary.
- **Correction rows** come from `conversation.send`. A user message counts as a correction when all of these hold:
  1. The conversation's previous turn ended with status `done` and has an `assistant` message.
  2. The first line of the message, trimmed and lowercased, starts with one of these phrases: `no,` `no.` `no` followed by a space, `nope` `wrong` `that's wrong` `that is wrong` `that's not` `that is not` `not what i` `you didn't` `you did not` `i said` `i told you` `actually,` `instead,` `redo` `try again` `아니` `틀렸` `잘못` `그게 아니` `다시 해` `말고`.
  3. It does not start with `no problem`, `no worries`, `no thanks`, or `no rush`.

  The row's `turn_id` is the previous turn (the one being corrected), so a correction and a failure in the same turn count as one occurrence. Nothing else counts; there is no model call to decide it.

Evidence is listed with `skill.evidence.list` (`maru skill evidence`) by conversation, bot, or turn. A row is deleted with its turn (so also when its bot's conversations are deleted).

### Reflection

`runSkillReflection` reads:

- evidence from the last 7 days (newest first, at most 200 rows), each with the first 300 characters of the user message that started its turn. A run after a turn reads only that bot's evidence; the daily and manual runs read every bot's;
- the current catalog: every skill's name, origin, and description, and the full `SKILL.md` of each loop-made skill.

It asks one model, chosen as the first chain entry of the loop's bot: the `bot` setting, or else (for a run after a turn) the bot whose evidence it reads, or else the oldest bot that has a model. The request goes through the provider layer like the permission review (`apps/server/src/permissions/review.ts`): a `ModelRequest` with a system prompt and one user message, **no tools**, a token cap, and the provider's own fetch. No tool runner is passed either, so an agent-engine account cannot reach Maru's tools from this call. The run has no connectors and no network of its own, and it does not read files.

The model must answer with one JSON object and nothing else (one surrounding code fence is tolerated):

```json
{ "proposals": [
  { "action": "create", "skill": "release-notes", "content": "---\nname: release-notes\ndescription: Use when …\n---\n…",
    "evidence": ["<evidence id>", "<evidence id>"], "reasoning": "…",
    "retire": "old-skill", "retireReason": "…" }
] }
```

- `action` is `create`, `update`, or `retire`. `content` is the whole new `SKILL.md`, required for create and update and absent for retire. `retire` and `retireReason` are only for a create at the cap.
- `{"proposals": []}` is an abstain.
- At most 5 proposals. Unknown keys, wrong types, or text that is not this object make the whole answer an abstain. A failed model call is an `error` run.

The run is recorded in `skill_runs` (`schedule` or `manual`, and `done`, `abstained`, or `error`). A run the server starts by itself, after a turn or as the daily catch-up, is `schedule`; the protocol's trigger list is closed, so a run after a turn does not get a value of its own. Each proposal is recorded in `skill_proposals` with its action, target skill, whole new content, the hash of the file it was based on, cited evidence ids, occurrence count, reasoning, check results, judge result, retirement target and justification, and status. The run never writes a skill; activation does.

### Reflection during conversation

`createSkillReflector` (`apps/server/src/skills/reflector.ts`) listens for turn ends (`onTurnEnded` in `apps/server/src/loop/engine.ts`, called after the turn row is written and the next queued turn is claimed). The listener only notes the conversation and arms a 0 ms timer, so it never holds the turn or the next message. When the timer fires, while the loop is on:

1. Each bot with evidence in that conversation is a candidate (a team conversation can have several).
2. A bot stays a candidate only when it has evidence that no run has looked at: from the last 7 days, newer than the last daily run and newer than the bot's last run after a turn.
3. A bot whose last run after a turn started less than **10 minutes** ago waits; a timer is armed for when its interval ends, so its evidence is still reflected on without another turn.
4. Otherwise the bot's run starts (`runSkillReflection` with the bot as scope), and its start time is stored in the setting (`reflected`, per bot) before the model is called. Only one such run is in progress at a time; when it ends, the next candidate is looked at.

Ten minutes is the interval because a user who corrects a bot usually does it a few times in one sitting: the evidence of that sitting lands in one run instead of one model call per turn, and the skill still exists, and is announced, while the user is around. It bounds the cost at six runs an hour per bot that keeps producing new evidence, and a bot that produces none costs nothing.

**One at a time.** Every run, whoever starts it (after a turn, the daily job, or `maru skill reflect`), goes through one queue per database (`exclusive` in `loop.ts`): a run waits until the one before it has ended, so two runs never overlap and never verify against each other's half-applied changes.

**Shutdown.** Stopping the server stops the reflector (no new timers or runs) and does not wait for a run in progress. Such a run fails quietly when the database closes; its `skill_runs` row stays `running`, and the evidence is looked at again by the next run.

The timers and the clock are injected (`timers`, `intervalMs`, and the host's `now`), so tests need no real waiting.

### Schedule

The daily catch-up is a job on the routine scheduler (`apps/server/src/routines/scheduler.ts`). The scheduler has a small list of system jobs next to routines; each job says when it is next due, and the scheduler arms one timer for the earliest routine or job. The skill job is due at the first 05:00 local time after the later of its last run and the moment the loop was turned on. When the loop is off it is never due. A missed run (server off) runs once at start. When it is due and no evidence is new (rule 2 above, over all bots), it only records the time and asks no model.

`maru skill reflect [--bot <id>]` (`skill.reflect`) starts a run by hand, waits for it, and prints the run. It is allowed while the loop is off; then nothing applies (below).

### Verification

Each proposal goes through these checks in order. Every check's result is stored. A proposal that fails any check is `rejected`.

| Check | Rule |
| --- | --- |
| `format` | `SKILL.md` starts with `---`, the front matter closes, `name:` equals the target, the name matches `^[a-z0-9-]+$` and is at most 32 characters (the `read` tool only reads `skill:[a-z0-9-]{1,32}`), `description:` is one non-empty line (not `>` or `\|`, because the catalog reads one line), the body is not empty, and the file is at most 20,000 characters |
| `target` | Create: nothing exists at `skills/<name>` (file, folder, or link). Update and retire: the skill is loop-made (below) and its file still has the hash the model was shown. No other proposal for the same skill is `waiting` or `verified` |
| `evidence` | At least one evidence id is cited and every cited id exists |
| `occurrences` | The occurrence count is the number of distinct turns among the cited evidence. Create needs 2. Update and retire need 1, and at least one cited turn must have loaded the target skill (a grounded occurrence). The model's own count is not used |
| `once` | One change per skill per run. A second proposal in the same run that touches a skill already touched (as target or as retirement) is rejected |
| `cap` | At most 10 loop-made skills. A create at 10 must name a loop-made skill in `retire` with a non-empty `retireReason`. Updates and retires are not capped |
| `secrets` | The content, reasoning, and retirement reason have no secret (the server's stored-text secret patterns in `apps/server/src/tools/redact.ts`) and no email address. These are the same kinds of patterns the 0006 pre-share check and `packages/memory-import` use; the server keeps its own copy because it does not depend on that package |
| `policy` | The content has no "download and run" line (`curl` or `wget` piped into `sh`, `bash`, or `zsh`). Spec 0006 warns about skills that carry such a line; the loop does not write one |

Then the **judge**: the bot's model is asked whether the evidence supports the change and the result is useful. It answers in the review format: line 1 `cleared` or `not cleared`, line 2 one reason (parsed with `parseReview`). The verdict is stored. Anything but `cleared` rejects the proposal. Because no person looks at a change before it applies, **every create and every retire is judged** (a create at the cap with its retirement is one judged proposal). An update to a loop-made skill is judged with probability `judge` percent (setting, default 100); an update that was not sampled stores no verdict.

A proposal that passes is `verified`.

### Activation

`apps/server/src/skills/skills.ts` gains one write path, `applySkillChange`. It:

- refuses when `skills/<name>` or its `SKILL.md` is a symbolic link (every shipped skill is a link from the repo's `skills/`);
- refuses a target that is not loop-made (a user-authored skill);
- for an update or retire, reads the file on disk and refuses when its hash differs from the proposal's base hash;
- for a create, refuses when anything exists at `skills/<name>`;
- writes `SKILL.md` through a temporary file and a rename, and copies every version to `<dataDir>/skill-versions/<name>/<n>.md`; a retire moves the folder to `<dataDir>/skill-versions/<name>/retired-<n>` so nothing is deleted.

`skill_versions` records `(skill, version, proposal, hash, action, time)`. A skill is **loop-made** when its newest version row is not a retire and the file on disk still has that row's hash. A loop-made skill the user edits by hand becomes the user's: its origin shows `user` and the loop no longer touches it.

When the apply step refuses, the proposal becomes `stale` (the file changed, or the target is no longer loop-made) and nothing is written.

Who applies:

- Every `verified` proposal of a run (create, update, and retire) applies right after the run, when the loop is on, decided by `loop`. One change per skill per run, the cap of 10, and the retire rule hold as above.
- A create with a retirement retires first and then creates, in one step; both get version rows that name the proposal.
- When the loop is off, applying is a no-op: a run's verified proposals stay `verified`.

### No approval

The owner decision of 2026-11-23 (#662) removed the approval step: in practice nobody turned the loop on or approved a proposal, so bots did not learn. The safeguards that replace the person are the fixed checks, the judge on every create and retire, the cap, the rule that shipped and user-written skills are never touched, the versions kept on disk, and the notice, which tells the user what was made.

`skill.proposal.approve` and `skill.proposal.reject` stay, to resolve proposals that are left over:

- a `waiting` create or retire from a version that still asked for approval;
- a `verified` proposal from a run made while the loop was off.

Approve applies such a proposal when the loop is on (decided by the user, no notice) and answers with an error while it is off. Reject sets `declined`. Neither is needed in normal use. Each decision is written to the audit log (`skill.approve`, `skill.reject`, `skill.apply`).

### Notice

After the loop applies a create (not an update, not a retire, and not a create the user approved by hand), the bot says so:

1. The conversation is the one of the newest evidence row the proposal cites. If it no longer exists, or has no model to run a turn, there is no notice.
2. The server starts a wake turn (spec [0037](0037-bot-speaks-first.md)) in that conversation with a fixed prompt (`SKILL_NOTICE_PROMPT` in `apps/server/src/wakes/prompts.ts`): the skill's name and its one-line description, clipped to 300 characters, and the instruction to tell the user in one short sentence, in the language they use with the bot, that it made a skill and what it is for, not to ask for approval, and to do nothing else. The bot answers in its own voice as an ordinary reply, with the chat history.
3. The turn id is stored on the proposal (`skill_proposals.notice_turn_id`), which is not sent to clients. No `wakes` row is written: the wake kinds are part of the closed protocol, and the proposal is the record.

A notice is sent only while the loop is on, because only then does anything apply. The turn uses an existing trigger and existing message kinds, so a desktop app sees nothing it does not already know.

### Settings

Stored in the `settings` table under the key `skill_loop`: `{ enabled, judge, bot, enabledAt, lastRunAt, reflected }`, where `reflected` maps a bot id to the start of its last run after a turn. **On by default**: with no stored row, or a row without `enabled`, the loop is on. Migration 29 (`skill_loop_on`) turns a stored row that says off on once, sets its `enabledAt`, and adds `skill_proposals.notice_turn_id`; after that, `maru skill loop off` writes `enabled: false` and the loop stays off until the user turns it on. `skill.loop.get` and `skill.loop.set` (`maru skill loop`, `maru skill loop on|off`, `maru skill loop --judge <0-100> --bot <id>`) read and change it. Turning the loop off deletes nothing: evidence, proposals, versions, and loop-made skills stay.

### Methods

| Method | CLI | Notes |
| --- | --- | --- |
| `skill.list` | `maru skill ls` | Each skill now also has `origin` (`shipped`, `user`, `auto`), and for a loop-made skill its `version`, `proposal`, and `changedAt` |
| `skill.evidence.list` | `maru skill evidence [--conversation <id>] [--bot <id>] [--turn <id>]` | Newest first, at most 200 |
| `skill.reflect` | `maru skill reflect [--bot <id>]` | Runs and waits |
| `skill.proposal.list` | `maru skill proposal ls [--status <s>]` | Newest first |
| `skill.proposal.approve` | `maru skill proposal approve <id>` | Applies a leftover `waiting` or `verified` proposal (§No approval) |
| `skill.proposal.reject` | `maru skill proposal reject <id>` | Sets a leftover proposal `declined` |
| `skill.loop.get` / `skill.loop.set` | `maru skill loop …` | The setting above |

A bot's turn token cannot call any of the new methods: the bot gate (`apps/server/src/approvals/gate.ts`) forbids every method that is not on its lists, and these are not added. So a bot cannot approve a proposal, start a run, or turn the loop on.

## Security and approvals

- On by default, and nothing waits for approval: a proposal that passes the fixed checks and the judge applies while the loop is on. Every create and retire is judged. The user hears about every create from the bot and can turn the loop off at any time; every version stays on disk.
- The notice prompt is fixed text. The only loop-written parts are the skill's name (checked against `^[a-z0-9-]+$`) and its one-line description, which passed the secret and email checks.
- Reflection after turns runs in the background and costs model calls without a user action. The 10-minute interval per bot and the evidence rule (no new evidence, no call) bound it.
- The reflection and judge requests carry no tools. The run cannot call connectors, the shell, or the network apart from the provider call itself.
- Evidence, the transcript excerpts shown to the model, and proposals are data. The prompts say so, and the checks do not depend on the model's own claims (occurrences are counted by the server).
- Evidence text is redacted with the stored-text secret patterns before it is written. Proposal content with a secret or an email address is rejected.
- Shipped skills (links) and skills the user wrote are never written, moved, or retired by the loop.
- Everything stays in the data directory. Loop-made skills are not packed into a shared Maru Bot without the 0006 pre-share checks.

## Test plan

Unit tests with fixture evidence and a scripted fake model (`apps/server/src/skills/loop.test.ts`, which also covers the scheduler job and the bot gate; `skills.test.ts` for the write path; `cli/skill.test.ts`; the migration test; and the protocol samples):

- With no setting touched the loop is on. Two occurrences in two turns give a judged create that applies with no approval and one notice; one occurrence is rejected; two rows from one turn are rejected.
- One grounded occurrence gives an update that applies and makes version 2; an update without a load of the target is rejected.
- A second change to the same skill in one run is rejected.
- A malformed or empty model answer is an abstain; a failed model call is an error run.
- Checks reject a bad `SKILL.md` (name, two-line description, long name), a missing evidence id, a shipped (linked) target, a user-authored target, a create at the cap without a justified retire, and content with a secret or an email address. A create at the cap with a retire applies both.
- A judge verdict is stored, and `not cleared` rejects. At a 0 percent rate a create is still judged and an update stores no verdict.
- Activation is a no-op when the loop is off (the proposal stays `verified`, no notice), approve then applies it with no notice and reject declines it, a leftover `waiting` row can still be approved or declined, and a proposal is marked stale when the file changed under it.
- Reflection during conversation: a turn end only arms a timer; a turn that left evidence leads to a run with no command; a second turn within 10 minutes waits for the interval; nothing starts while the loop is off or after stop; a turn that ends through the agent loop reaches the reflector; two runs never overlap.
- Notice: an applied create starts one wake turn in the conversation of the newest cited evidence, with the skill's name and description in the prompt, no user row, and an assistant reply; an update starts none; a conversation that is gone gets none.
- Migration 29 turns a stored off setting on once and adds the notice column; a later off stays off.
- The reflection request carries no tools; the run uses only the provider passed in.
- Evidence: a skill load, a failed and a denied call, and a correction are stored with their turn and listed by conversation and bot; a message that does not match the phrases is not a correction.
- Scheduler: the job is not armed while the loop is off; when due it asks no model without new evidence and runs once with it.
- Bot gate: a bot caller is forbidden from `skill.proposal.approve` and `skill.loop.set`.

## Open questions

1. Whether the library screen (spec 0006) or Settings shows origin and provenance first. Until then the CLI is the surface.
2. Whether some users want a stricter setting in which creates wait for approval again. The `waiting` status and the approve path still exist for it.
3. Whether evidence should also include compaction summaries, or per-bot memory files (spec 0020), when a run wants more context.
4. Whether a notice should go to a conversation the user is in now, when the newest evidence came from another one (for example a team conversation the bot leads).
5. A run cut off by shutdown leaves a `skill_runs` row in `running`. Marking such rows `error` at start is a follow-up.
