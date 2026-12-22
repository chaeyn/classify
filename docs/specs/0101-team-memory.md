# 0101. Team memory: rules every member reads

- Status: proposed
- Issue: #2143
- Related: specs [0004](0004-memory-and-profile.md) (memory layers), [0062](0062-long-term-memory.md) (items), [0074](0074-second-brain.md) §4.4 (Facts snapshot), [0084](0084-team-plans.md) (plans), [0091](0091-settings-trim.md) (Memory page), [0095](0095-token-half-2043.md) (token budget), [0102](0102-team-routing-corrections.md) (team routing corrections), [ADR 0057](../adr/0057-team-memory-files.md), [ADR 0058](../adr/0058-routing-rules-own-file.md)

## Goal

The person sets a working rule for a team once, through any member, and every member follows it from its next turn. The rule stays on the main device. It never goes into the repository, `profile.md`, or a copy per bot.

Today the rule goes into one bot's `memory/facts.md` or SOUL. Members share only the recent thread (`recentTeamLines`, 12 lines of 300 characters), so the rule soon leaves that window.

## Scope

| In | Out |
| --- | --- |
| One rules file per team, read in the team conversation and seats | Rules shared by several teams |
| `maru team memory` for members and the person | Automatic capture of team rules from history |
| A row in the team thread with **Undo** for each change | A rule editor in Settings |
| Team memory on Settings → Memory | Enforcing a rule in code, such as blocking a model |
| Team rules at the start of a Worker prompt started from a team conversation or seat | Linking team memory into the notes vault |

## Decisions

| # | Question | Recommendation |
| --- | --- | --- |
| a | Storage | `teams/<id>/memory/facts.md` and `superseded.md`, in the item format of spec 0062 |
| b | Where members see it | In full in the team conversation and all its seats. In a 1:1 chat only by recall and `history`. Workers started from the team conversation or a seat get the active rules in a fixed block at the start of their prompt; a start can omit them |
| c | Who writes | The person, and any member that answers the person. Other turns need an approval card |
| d | How a write shows | One row in the team thread with the rule and **Undo** |
| e | Prompt | The last fixed section of the system prompt, snapshotted per session, with later changes sent in the turn note |
| f | Size | A hard cap of 600 tokens. Every rule is always in the prompt |
| g | Precedence | Person's newest message, Instructions, team memory, SOUL, Facts |
| h | UI | Teams join the bot picker on Settings → Memory. Delete one and Delete all |
| i | Migration, sync, backup | No migration. The main device holds it. Backup already covers it |

## Design

### a. Storage

`facts.md` holds one rule per line: `- <rule> (as of YYYY-MM-DD)`. Editing or removing a rule moves the old line to `superseded.md` with `retireItem`. `readMemoryText` and `writeMemoryText` (`bots/files.ts`) take a bot id today. They change to take a memory folder, so bots and teams share one implementation. Routing rules use a second file, `teams/<team id>/memory/routing.md`, in the same item format with their own cap, lock, methods, and `superseded.md` lines (ADR 0058, spec 0102).

Alternatives: a database table, a copy in each member's `facts.md`, or a field on the conversation row. ADR 0057 says why each was rejected.

### b. Where members see it

The section is added when the conversation's `kind` is `team` (the leader answers there) or `seat` (every other team turn, including plan steps, reads, Worker reports, and wakes). The team is the conversation id or its `team_id`. A quick chat never gets it.

In a member's 1:1 chat the rules are not in the prompt. Recall and `history` search them as one more source, labelled `(team Alpha rule, as of 2026-12-01)`, for each team the bot is in now. Recall needs two matching terms, so it can miss a rule. That is acceptable because the rules are for team work.

A Worker started from the team conversation or a seat gets the team's active rules at the start of its prompt, before the bot-written prompt:

```text
# Team rules

Rules the person set for this team. Follow them. Keep these rules out of files, commits, and messages outside the team.

- <rule> (as of YYYY-MM-DD)
```

The rules use the same 600-token cap as the member prompt, keeping the newest rules that fit. A team with no rules adds nothing. A bot or person starting a Worker can leave the rules out for that start with `withoutTeamRules` (`classify worker start --without-team-rules`). A Worker started from a 1:1 or quick chat gets no team rules.

Alternatives:

- **In every chat of a member.** A bot in two teams would read both sets with no way to tell which applies. Each 1:1 request would grow by 245 tokens per team, about 11% on `chat` (computed from `perf/baselines.json`).
- **Seats only, nothing in 1:1.** It is simpler, but "what did we agree for the team?" then fails in a 1:1 chat.

### c. Who writes

```text
maru team memory ls [--team <id>]
maru team memory add <rule> [--team <id>]
maru team memory edit --old <text> <rule> [--team <id>]
maru team memory rm --old <text> [--team <id>]
```

`--team` defaults to the team of the turn's conversation. A member may name a team it belongs to from its 1:1 chat. `--old` is part of the current rule. When it matches no rule or several, the command fails and prints the rules, so two members cannot change the wrong line by a shifted number.

| Caller | Result |
| --- | --- |
| The person (CLI or app) | Applied |
| A live member, in a turn with trigger `user` and no team role or the role `answer` | Applied |
| A member in a plan step or passive read (role `work` or `read`) | Refused: "The answerer saves team rules." These turns also have trigger `user`, so the role must be checked. Otherwise two members save one rule twice |
| A member in a routine, hook, wake, Worker, or bot-message turn | An approval card (`requestApproval`) that shows the exact change |
| A bot outside the team, or a quick chat | Refused |

Every bot write is refused when `containsSecret` matches, or when `copiesUntrusted` finds text copied from a tool result or another bot. A rule is at most 240 characters (`ITEM_TEXT_CAP`). A rule with the same words as an active rule is not added again.

Alternatives:

- **Only the leader.** The person would still have to address the leader, which is the workaround the issue describes.
- **An approval card for every bot write.** It is safer against a page that tricks a bot in a `user` turn. It also asks the person to confirm what they just said.
- **Only the person.** It is the safest, but a rule said in chat would be lost unless the person also runs a command.

### d. How a write shows

Each change inserts one `event` row in the team conversation, also when the write came from a 1:1 chat: "Scout added a team rule: Workers commit once per step." The row carries `teamMemory { team, op, before, after, undone }`. It has **Undo**, sends no notification, and adds no unread mark. Undo applies the inverse change and is refused with "This rule changed since" when the rule is no longer the row's `after` text.

The row costs no tokens. `toContents` skips event rows without `turnPrompt`, and `recentTeamLines` reads only `user` and `assistant` rows. Older apps show the row's text as a plain line and ignore the new field.

### e. In the prompt

`composeSystem` adds `# Team memory` after Connectors. It comes last because a bot's 1:1 chat and its seats then share the longest prefix, and a changed rule leaves the sections before it cached. With rules, the section starts with this text:

```text
Rules the person set for this team. Follow them. When rules conflict, the order is Instructions, these rules, Soul, Facts. When the person sets, changes, or drops a rule for the team, run maru team memory add, edit, or rm. Keep these rules out of files, commits, and messages outside the team.
```

With no rules it is one line: "No rules yet. When the person sets a rule for the team, run maru team memory add." `MARU_COMMANDS_TEXT` gains only the name `team memory` in its list, so a chat outside a team pays about 4 tokens. The reference goes in `skills/maru/SKILL.md`.

**Changes during a session.** A changed system prompt starts a new Agent SDK session (`resumeFrom`, "system prompt changed") and sends the whole history again. The Facts snapshot avoids this by waiting for the next compaction or restart, which is too late for a rule. Team memory does both:

1. `sessionSources` snapshots the section with Facts, so the system prompt does not change.
2. While the file differs from the snapshot, `ModelRequest.note` carries the removed and added lines on each turn, as it already does for the SOUL's current work. When that is longer than the section, it carries the section.
3. The next compaction or restart takes a new snapshot, and the note ends.

`SECTION_TITLES` in `providers/agent/system-note.ts` must list `Team memory`. Without it, a live engine session treats the section as part of the one before it.

### f. Size

The rule lines are capped at **600 estimated tokens** (`estimateTokens`), not counting the section's own text. That is about 2,400 English characters or 25 rules. The cap is in tokens because a Korean character counts as one token and four English characters count as one, so a character cap would allow Korean rules four times the cost. `fitBudget` counts the section in the turn budget and never trims it. Facts are trimmed first.

A write over the cap is refused: "Team memory is full. Merge or remove a rule first." If someone edits the file by hand past the cap, the newest rules that fit are used, and the prompt and Settings say so.

Alternative: allow a larger file and recall the rest, as for Facts. Rejected, because recall matches words. "Draft the launch note" shares no word with "reports are at most five lines", so that rule would be missing exactly when it applies.

### g. Precedence

1. Permissions and approvals, which code enforces. A rule cannot waive a card.
2. The person's newest message.
3. The bot's Instructions, which the person wrote for that bot.
4. Team memory.
5. The bot's SOUL, then its Facts.

`profile.md` describes the person and rarely conflicts. A rule about team work wins over it. The order is in the section's text and is not checked by code. A member that sees a conflict with its own SOUL or Facts follows the team rule and corrects its own line.

Alternative: team memory above Instructions. One rule would then bind every member without exception, but the person could not give one bot an exception in its Instructions.

### h. Settings → Memory and the thread

- The picker has two groups, Bots and Teams. A team shows one **Team memory** card with each rule, its date, **Delete**, and **Delete all** with typed confirmation, as on the Facts card. A line shows how full it is. There is no Files card.
- Superseded rules are not shown. The thread rows are the history.
- The page has no editor, as spec 0091 decided for Facts. The person tells a member or uses the CLI.
- A server without `team.memory.read` shows `UpdateNeeded` in place of the card (`useServerFeature`).

Alternative: a team card under each member bot. The same rules would appear under several bots, and Delete would look as if it applied to one of them.

### i. Protocol, migration, sync, and backup

| Method | Params | Result |
| --- | --- | --- |
| `team.memory.read` | `team` | `rules: [{ text, date }]`, `tokens`, `cap` |
| `team.memory.change` | `team`, `key`, and one of `add`, `edit`, `remove`, `clear`, `undo` | the rules after the change, and the thread row's id |

Both are features under spec 0048. Neither adds an event kind or raises `minServer`.

- **Concurrency.** Members share one file, so `team.memory.change` runs one change per team at a time, as `serial` does for a SOUL. It writes to a temporary file and renames it. A repeated `key` returns the first result.
- **Migration.** None, and no database change. Existing teams start empty. Maru does not guess which facts are team rules. The person asks a member to save them, and that member removes its own copy.
- **Joined devices.** They hold no copy. Bots run on the main device, and apps read through the method.
- **Backup and moving the main device.** `backupData` walks the data folder, so `teams/` is included.
- **Deletion.** `team.delete` removes the folder. So does `bot.delete` when it leaves a team with fewer than two members and drops it. Removing a member leaves the rules with the team.

## Token cost

Measured with `bench:tokens` on the `team` scenario (two bots, 7 model requests), 5 runs per cell, on `0f853792` plus a throwaway patch that added the section. The fake memory has 8 rules (671 characters). The patch gave the two bots different Instructions. The stock bench gives them the same text, so the second seat reads the first seat's cache and the cost looks lower than for a real team.

| Wire | Input, none | Input, 8 rules | Cost, none | Cost, 8 rules |
| --- | ---: | ---: | ---: | ---: |
| `agent` | 19,236 | 20,951 (+8.9%) | 12,039 | 13,080 (+8.6%) |
| `chat` | 16,727 | 18,449 (+10.3%) | 5,786 | 6,340 (+9.6%) |
| `responses` | 16,772 | 18,487 (+10.2%) | 6,055 | 6,675 (+10.2%) |
| `subscription` | 24,757 | 26,479 (+7.0%) | 12,858 | 13,903 (+8.1%) |
| `antigravity` | 13,408 | 15,124 (+12.8%) | 4,617 | 5,169 (+12.0%) |

**A typical team memory adds 245 tokens to each team request.** `agent` is the Claude Agent SDK with an API key, and `chat` is chat completions. Cost is in input-token equivalents, as in the [cost report](../perf/2027-01-cost.md). The spread is 0 except on `subscription`, where one run in each cell restarted on a model change. The share is high because bench requests are short, about 2,700 tokens. The 245 tokens stay the same as history grows.

Other variants, as added cost over no team memory:

| Variant | Tokens per request | `agent` | `chat` |
| --- | ---: | ---: | ---: |
| No rules yet, one line | 24 | +0.8% | +1.0% |
| 8 rules in the system prompt (recommended) | 245 | +8.6% | +9.6% |
| 8 rules in the turn note instead | 245, sent again each turn | +28.5% | +29.7% |
| At the cap, 26 rules | 676 | +23.8% | +26.3% |

A rule edited before the last two turns, over the same run with no edit:

| Delivery | `agent` | `chat` | `subscription` |
| --- | ---: | ---: | ---: |
| System prompt changes at once | +5,903 (+45%) | +2,571 (+41%) | +550 (+4%) |
| Snapshot plus note (recommended) | +268 (+2%) | +133 (+2%) | +269 (+2%) |

The change at once writes the whole prefix and history again, so its cost grows with the conversation.

## Security and privacy

- A rule reaches every member, so a planted rule spreads further than a planted fact. The turn check, the copied-text check, the approval card, and the visible row with Undo limit it. A page that makes a bot rephrase an instruction in a `user` turn can still add a rule. The row shows it.
- Rules leave the main device only in model requests and in prompts of Workers started from the team. The section tells the model not to publish them. This is an instruction, not a guarantee.
- A bot's shell can write the file directly and skip the checks, as with `profile.md` today. The next turn's note still shows members the change, but there is no row.

## Phases

Each phase is one PR with `Part of #2143`. Phase 2 needs Phase 1. Then Phase 3 (needs Phase 2) and Phase 4 (needs Phase 1) can run in parallel.

### Phase 1. Store, methods, and CLI

Files, both methods, the caller table, event rows with undo, deletion, the four commands, and the `skills/maru/SKILL.md` section with its line index.

Done when:

- Tests cover each row of the caller table, including a plan step and a passive read.
- Tests cover a full memory, a secret, copied text, a duplicate, an `--old` with zero and two matches, a repeated `key`, two changes at once, and an undo after a later change.
- A backup and restore keeps the rules. Deleting a team, or a bot that leaves one member, removes the folder. A new team with a reused id starts empty.
- An old server gives `maru team memory ls` the update message, not a raw error.

### Phase 2. The prompt section

The section, snapshot, change note, `SECTION_TITLES`, and cap. `bench:tokens` gets a Team memory part, and the `team` scenario gets the 8 fake rules and different Instructions per bot.

Done when:

- Tests show the section in the team conversation and a seat, and not in a 1:1 or quick chat. The system prompt is the same before and after a rule changes, the next turn's note has the change, and a compaction ends the note.
- `bench:tokens --runs 5 --scenario team` adds at most 255 tokens per request with 8 rules and 30 with none. The PR states the numbers, and `perf/baselines.json` has the new `team` values. The other scenarios add at most 5 tokens per request.
- `eval:bot-turn` gets 4 cases: save a rule the person sets for the team, edit one, keep a personal preference out of team memory, and follow a team rule that conflicts with the SOUL. The old cases score no worse.

### Phase 3. Recall and `history`

Done when:

- Tests show a team rule recalled in a member's 1:1 chat with its label, and never for a bot outside the team.
- `eval:memory` loses no case that was found before and adds no wrong note.

### Phase 4. Settings and the thread row

Done when:

- The picker lists teams, and Delete and Delete all work. The thread row has Undo. An old server shows `UpdateNeeded`.
- `npm run ui:audit` covers an empty team, 8 rules, a full memory, and the thread row, in both themes and in English and Korean. The design files for settings and chat messages describe them.

## Recorded decisions

The owner answered the open questions on 2026-12-17 (issue #2143):

1. Yes. A member that answers the person saves a rule directly, with **Undo** in the thread. Automatic turns need an approval card (c).
2. No. A member's 1:1 chat gets team rules by recall only (b).
3. Yes. A bot's Instructions win over team memory (g).
4. Reversed on 2026-12-22 for issue #2381. Workers started from a team conversation or seat get the team's active rules at the start of their prompt, and a start can omit them with `withoutTeamRules` (b). Phase 3 keeps recall and `history` only.
5. Yes. 600 tokens, about 25 rules, is enough (f).
