# 0002. Routines and briefings

- Status: draft
- Milestone: M1 (replacing the previous assistant setup); routine cards inside bot conversations are M2 [0018](0018-bot-first-conversations.md)
- Issue: #7, #71 (routine on/off and run-now in the panel), #73 (maru-brief skill), #89 (schedule editing), #157 (send mail after approval; read/send split), #166 (Briefings feed), #192 (agent-first conversations)
- Related: [PRODUCT.md](../PRODUCT.md) §6, specs [0001](0001-assistant-panel.md)·[0003](0003-approvals-and-safety.md)·[0018](0018-bot-first-conversations.md)·[0027](0027-classify-server.md)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.
- Updated 2026-11-24: Settings → Briefings is removed. Schedules are edited from Activity → Upcoming routines.

## Goal

Move briefings at set times and immediate alerts for new mail and collaboration-tool posts into Maru Server routines.
A routine ends quietly when there is nothing to report, and it does not report the same thing twice.

## User stories

- As a user, I want briefings with a different scope on weekday mornings, weekend mornings, and the night before the weekend.
- As a user, I want a short alert for to-dos that appeared during the day. When there is nothing new, I want no message at all.
- As a user, I want an alert right away when mail arrives or a collaboration-tool post appears that needs action from me.
- As a user, I want to change the rules for what is reported and what is skipped through settings.
- As a user, I want to create an alert that runs only once (for example a reminder on a specific date) and have it turn itself off after it runs.

## Scope

| Included (M1) | Excluded |
|---|---|
| Scheduled briefings (weekday, weekend, and weekly variants) | UI for creating routines and editing their schedule and prompt (settings file / server settings) |
| Immediate alerts (mail, collaboration-tool posts) | Calendar writes (M4, suggestions only) |
| Evening check for new to-dos | The to-do store itself (M3 notes and knowledge) |
| Deduplication store | |
| Triage rules (configurable filters) | |
| One-time routines, skipping before a start date | |
| Activity **Upcoming routines**: list, on/off, run now, open the last session (#71), schedule editing (#89) | |
| Briefings inbox and session: the briefing feed (scheduler prompt hidden, cards and quiet lines) (#166) | |

## Design

### Routine kinds

All times are in the user's time zone. Times and days are user settings.

| Routine | Default schedule (example) | Reads | Ends quietly? |
|---|---|---|---|
| Weekday morning briefing | Weekdays, a morning time the user sets | Calendar (today through the last weekday of this week), every mail account (since the last briefing), collaboration-tool announcements, to-dos | No. It is always sent. |
| Weekend morning briefing | Saturday and Sunday, a time the user sets | Calendar (the weekend + next week), mail, collaboration tool, to-dos | No. It is always sent. |
| Night-before-weekend briefing | Friday night | Calendar (the weekend + next week), mail and collaboration-tool posts since this morning, to-dos | No. When there is nothing to do, one line saying there is nothing to do this weekend. |
| Evening check for new to-dos | Once every night | Mail that immediate alerts do not see, messenger DMs and mentions | Yes |
| Collaboration-tool check | Several times on weekdays (slots the user sets) | The collaboration tool's list of recent notifications | Yes |
| Immediate mail alert | When mail arrives (event) | That one mail | Yes |
| Social trend briefing | Several times a day | Timeline | No. It sends at least one item every time. |
| One-time reminder | Once at a specific date and time | Whatever the routine names | It turns itself off after running. |
| Quarterly and weekly checks | Set by the user | Whatever the routine names | Yes. It reports only meaningful changes, failures, and actions that are needed. |

### Briefing contents

The weekday morning briefing is written briefly in this order. Other variants only change the range.

1. What must be done today (with the due time)
2. Today's schedule (in time order)
3. To-dos left this week
4. Summary of new mail (per account, important items first)
5. Summary of collaboration-tool announcements
6. Items newly added to the to-do list in this run
7. One line for any source that could not be read (for example an expired sign-in)

- A due time is copied exactly as the source states it. When the source has none, it is written as "unconfirmed".
- The contents of the previous briefing are not summarized again.
- Items whose due time has passed are asked about once, with multi-select checkboxes. Items the user declines or does not answer are not asked about again.

### Immediate alert format

- At most 3 lines per item: what, due time or date, link to the source.
- No greeting and no repeated summary.

### Panel: Briefings feed (#166) → M2 routine cards inside bot conversations (#192)

**M1 (#166):** Briefings must read as a **briefing feed**, not as a bot chat. The bubbles and Worked-for timeline of ordinary agent chats stay as they are, and the rules below apply only to `:briefing` / `:cron:` sessions.

**M2 (spec 0018, decided 2026-11-19):** Maru Server owns routine settings and how routines run. There is no separate Briefings tab. Routine result **cards** go into the bot's `main` conversation in time order and can be collapsed. System events such as creating or changing a routine also stay in the conversation (spec 0027 §2.5).

- A routine run is a turn inside the bot's `main` conversation. There is no separate routine session key to read (the `:briefing` and `:cron:` keys were removed in spec 0027 §1 item 47).
- Unread: unread routine cards are counted in the bot's avatar badge. There is no separately counted briefing badge. `conversation.markRead` moves the read position up to that conversation's `seq` (spec 0027 §2.3).
- Notifications: a notification for a routine reply opens that bot's main conversation. A quiet run (`maru send --quiet`, or a final reply that is empty or only whitespace) leaves no bot message, only one `event` row of type `routine-quiet` (`routine`, `routineName`, text "Routine: nothing new") that is not unread, and creates neither a `notice` nor an unread count (spec 0027 §2.5, issue #1604).

| Item | Behavior |
|---|---|
| Scheduler turn | A routine run is a turn that starts without a user row. Only its one delivery remains, and the scheduler prompt does not become a message. There is no text to hide and no heartbeat (spec 0027 §2.3, §2.5). |
| One run | One delivery: either the run's `maru send` rows, or one bot message with the bot's output (Markdown) and a small label with the routine name (the `routineName` stored on the row). It appears in the bot's main conversation in time order, in the same bubble as `maru send` posts. A failed run is an error card carrying `error { code, message }` (spec 0027 §2.4). |
| Session and palette preview | A conversation's `preview` is the first line of the latest row that is not a step and not replaced. A routine card becomes that row. A quiet run writes only its `routine-quiet` event row, which the desktop draws as a muted line (spec 0027 §2.4). |
| Quiet run | When the bot ends with `maru send --quiet` or with an empty or whitespace-only reply, on any engine, the desktop shows one collapsed muted line, "Routine: nothing new" (Korean "Routine 결과 없음") with the routine name and time. Consecutive quiet runs of the same routine fold into that one line, which shows the latest run's time and how many runs it holds. An app built before #1604 shows the row's text as a plain system line. |
| Follow-up questions | The user answers with the ordinary composer below the card. The card has no separate action such as "Ask about this". A person's follow-up stays as a bubble in the main conversation. |

### Panel: Upcoming routines (#71, #89)

Upcoming routines in the Activity tab shows the routines from `routine.list` as they are and lets the user operate them. There is no creating, deleting, or prompt editing of routines. The schedule (days and times) can be edited.

| Action | Server | UI |
|---|---|---|
| List | `routine.list` (includes routines that are off) | Name, schedule in plain words, next run (or Paused), last status (`lastRun`) |
| On/off | `routine.update` `{ id, enabled }` | Radix Switch. Applied optimistically; on failure it is reverted and the exact refusal reason is shown |
| Edit schedule | `routine.update` `{ id, schedule }`. The schedule kind is kept as it is: `weekly { days, times, tz }` (`tz` defaults to the computer's time zone), `every { minutes }`, `once { at }` | The editor follows the schedule kind. Days and times → day chips + time inputs (several times for alert routines), `every` → interval (minutes/hours), `once` → date and time (future only). A schedule has no event trigger: an event from an outside service starts a run through a hook, which is its own row (spec [0033](0033-bot-hooks.md)). Saved after validation, applied optimistically, reverted on failure |
| Run now | `routine.run` `{ id, key }` | Run now → confirmation Dialog → run |
| Last run | `lastRun { at, result }` on the `routine` (the result is `ok` · `failed` · `quiet`) | Click the row name → go to the main conversation of the bot that has that routine card |

Schedules are edited from Activity → Upcoming routines. There is no Settings → Briefings section. Keyboard focus uses a neutral fill on routine names and weekly schedule day buttons.

Bounds and failures (issue #1659): an `every` schedule is at least 5 minutes (`invalid_params` otherwise; a routine stored with a shorter interval keeps running until its schedule is edited), and a bot has at most 20 routines (`conflict` on the 21st). After 5 failed runs in a row (`routines.failures`; a `done` or `quiet` run resets it) the server turns the routine off, clears its next run, and writes an unread `event` row of type `routine-paused` with a `notice` in the bot's main conversation. Turning the routine on again (the Activity switch, `routine.update { enabled: true }`) is the one-press resume and resets the count. A routine can carry a pre-check shell command that can skip the model call ([spec 0078](0078-skipped-model-calls.md)).

Plain-words schedule ↔ `weekly` schedule: parsed and assembled as a set of days + a list of `HH:MM` times. What is stored is a structured schedule, not a cron expression. The server has no cron parser (spec 0027 §2.5).

The protocol has no `routine.enable` and no separate `routine.patch` method. On/off and the schedule are both fields of `routine.update`. On failure, the error code (such as `invalid_params`) and the message from the server are shown instead of a generic "request failed". There are no scopes (spec 0027 §1 item 4, §2.4).

### Maru Server mapping

| Need | Maru Server feature |
|---|---|
| Scheduled briefings, checks | One routine row: bot, name, prompt, schedule, enabled. One timer on the main device keeps the next run time (spec 0027 §2.5) |
| Several time slots | One `weekly { days, times, tz }` holds several times. Separate routines that use the same prompt are also possible. |
| One-time reminder | `once { at }` |
| Alert on mail arrival | A 30-minute routine for now. Hooks exist (spec [0033](0033-bot-hooks.md)): a sender that can post a signed request to `/hooks/<id>` starts a run at once, but no mail provider is wired to one yet. |
| New collaboration-tool posts | Same as above. A routine on fixed slots polls. |
| Ending quietly | `maru send --quiet`, or a final reply that is empty or only whitespace, on every engine. The run is recorded `quiet`. It leaves no bot message and no `notice`, only one `event` row of type `routine-quiet` (`routine`, `routineName`, text "Routine: nothing new") that is not unread. |
| Delivering the result | One delivery per run. When the run posted at least one `maru send` row (text or `--file`; `--progress` and `--quiet` do not count), those rows are the delivery: the final text is not shown and is kept only in the run record (`routine_runs.answer`), and the run's `card_message_id` points to the last of those rows. A run that posted nothing turns its final text into one `assistant` row in the bot's `main` conversation, carrying `routine` and `routineName`. It renders as a normal bot message with a small routine label. There are no chat channels (spec 0027 §1 item 67). |
| Progress during a run | `maru send --progress` in a routine or hook run writes no chat row: it is not shown in the conversation, is not unread, and sends no notice. Its text becomes the turn's status (`turns.status_text`), which a client shows as one passing status line (a spinner and the latest progress text) while the run is going; the status is cleared when the run ends, so after the run only the delivered message remains. Each progress line is kept in the run record (`routine_runs.progress`, a JSON list of `{ id, at, text }`) for debugging. In a normal chat turn, `--progress` still posts a progress row. |
| What the bot is told | The system text of a routine or hook turn says that its final answer is shown exactly as written unless it already posted with `maru send`, and that internal bookkeeping (files written, paths, filter reasons) never goes in it. |
| Failure alert | An error card (`error { code, message }`) and a `notice` |
| Shared rules | The bot's instruction file (spec 0027 §2.2, §3) |
| On/off, schedule, and run-now from the panel and Settings | `routine.update` / `routine.run` |

### maru-brief skill (first implementation)

The first implementation of the briefing is the `maru-brief` skill. It is not built in: it ships as the optional plugin [`plugins/maru-brief/`](../../plugins/maru-brief/skills/maru-brief/SKILL.md), installed with `maru plugin install --folder plugins/maru-brief`. A briefing routine is an ordinary routine, so this plugin is one possible setup, not the only one.
The bot reads Google Calendar and Gmail through Maru's connections (today the gateway connectors `gmail` and `calendar`; `gmail-mcp` and `calendar-mcp` once the Google MCP switch is on in February 2027; spec [0046](0046-google-mcp-gateway.md)); the `gog` CLI before #1058, and no CLI since, because a CLI waits for a person before it shows mail from an outside sender. iCloud Calendar and flow tasks are optional sources. The plugin's skill text and its output are currently in Korean.
It contains no data and no account information. A Maru Server bot reads the skill and runs it.

| File (under `skills/maru-brief/` in the plugin) | What it does |
|---|---|
| `SKILL.md` | Briefing and alert procedure, output format, safety rules |
| `scripts/collect.mjs` | Collects iCloud Calendar and the weather in `brief`/`alerts` mode and prints JSON. Each source is `{ name, ok, items \| error }`. `google` holds the `connector_call` tool and arguments for Gmail and Google Calendar on the `-mcp` and the gateway connectors |
| `scripts/caldav.mjs` | iCloud Calendar CalDAV client (no dependencies; recurring events use server-side `expand`) |
| `scripts/seen.mjs` | `filter` / `mark` on the deduplication file (one `id=note` per line) |
| `brief.example.json` | Example settings (fake accounts) |

### Split between reading (briefing) and sending (approval) (#157)

**Reading** mail and calendars and **sending** mail use different skills, tools, and approval paths.

| Path | Plugin | Google access | Approval | What it does |
|---|---|---|---|---|
| Briefings and alerts | [`maru-brief`](../../plugins/maru-brief/skills/maru-brief/SKILL.md) | Maru connections: `search_threads` / `list_events` (or the gateway's `gmail_search_messages` / `calendar_list_events`); no CLI | Not needed (read only) | Looks up schedule and mail, summarizes, alerts |
| Sending during a conversation | [`maru-mail-send`](../../plugins/maru-mail-send/skills/maru-mail-send/SKILL.md) | `gwscli gmail send_message` with stdin closed, after `gwscli people get_user_profile` names the draft's account (refused when it names none) | Server approval (`approval.resolve`) → Allow once for **that draft JSON** in Maru Approvals | Submits a draft with account, recipients, subject, body, and attachments, then sends only that approved draft |

- Briefing routines and the `maru-brief` scripts do not send, reply, or change labels. They do not call `send.mjs`.
- When a send draft changes, its fingerprint changes and a new approval is needed. The audit log keeps only the time, account, recipients, and subject (no body). See spec [0003](0003-approvals-and-safety.md) for details.

- Settings live outside the repository in `~/.config/maru/brief.json`. iCloud credentials are the environment variables `ICLOUD_USER` and `ICLOUD_APP_PASSWORD`, or `~/.config/maru/icloud.env`.
- flow tasks are read by the agent with the flow MCP tools, not by the script. This needs the `flow` connector from the built-in catalog (`catalog/flow/`). The connector holds the OAuth grant (spec 0027 §1 item 69, spec 0028).
- When one source fails the others keep running, and the failed source is reported as a "source that could not be read".
- An alert routine records every item it judged with `seen.mjs mark`, and ends with `maru send --quiet` when there is nothing to report. A briefing also records the mail and flow ids it reported, so the same item does not come back as an alert.
- Delivery: the run's `maru send` rows, or else its final text as one bot message with a routine label, in the bot's `main` conversation, and a `notice` raises a macOS notification. There is no Briefings inbox (spec 0027 §2.5).
- Tests: `npm run test:skills` (`node:test`, synthetic data only).

These are suggested routine definitions. A person or the coordinator bot creates them with `maru routine add`.

| Name | Schedule (`weekly`, in the computer's time zone) | Gist of the message |
|---|---|---|
| `maru-brief-weekday` | Weekdays 08:15 | maru-brief `brief`, `--days 1` |
| `maru-brief-weekend` | Saturday and Sunday 09:00 | maru-brief `brief`, `--days 3` |
| `maru-brief-friday-night` | Friday 22:00 | maru-brief `brief`, `--date <tomorrow> --days 3` |
| `maru-brief-alerts` | Every 30 minutes between 07:00 and 22:00 (`every { minutes: 30 }`) | maru-brief `alerts`; ends quietly when there is nothing |

The Gateway-era definitions all used `--session-key agent:<agent>:briefing`; that key no longer exists (see above). The time zone is passed with `--tz <zone>`, for example `--tz Asia/Seoul`.

### Deduplication store

- A stable id for each reported item (the mail Message-ID or thread id, a post id, a URL) is recorded one per line.
- The store is one file in the briefing agent's workspace. Every briefing and alert routine shares the same file.
- A routine checks the id before reporting and adds it after reporting. Ignored items do not have to be recorded.
- When the same event comes in twice, the result is still one report.
- Each item can carry a short note (id=note). Routines share the format, so it does not change.

### Triage rules (configurable filters)

Triage rules live in a settings file (for example `triage.yaml`), not in code. The routine prompt reads this file.

```yaml
sources:
  mail.primary:
    include: [deadline, schedule change, review request, reply you are waiting for, direct request]
    exclude: [ads, newsletters, verification codes, security alerts, receipts, plain service notices, things already past]
  mail.dev-tools:
    include: [payment failure, service suspension, credits about to run out, scheduled account or data deletion, required action with a deadline]
    exclude: [feature announcements, welcome mail, receipts]
  code-host:
    include: [review requests to me, human comments on my PRs, issues that mention me, repository invitations]
    exclude: [CI results, bot comments, push and merge notices]
    add_to_tasks: false
  collab:
    include: [announcement, deadline, schedule change, request]
    exclude: [general notices, posts that only share material]
    exception: include a material post when it asks for a deliverable or has a due date
roster_check:
  identifiers_env: MARU_ROSTER_IDS
  image_only_note: "The list is an image, so it needs a manual check"
```

- An announcement that lists people (a roster or a list of results) is opened and searched for the user's identifiers (a setting kept outside the repository). When the list is an image and cannot be read, the routine says so with a fixed sentence.
- When a mail-forwarding confirmation mail arrives, the link is not clicked; only the confirmation code and the target account are reported.
- The first-pass triage (act / ignore / unsure) is done by a cheap model or a script, and the body is read only for act and unsure. On failure, it falls back to judging directly.

### Writing to-dos

- When something to do is found, one item is created in the to-do inbox. Fields: title, status (to do / in progress / done), due date (optional), place (optional), the agent that created it, and body (link to the source, the evidence, change notes).
- When the same title already exists, no new item is created, and the existing one is updated only when something changed.
- The folder holding the original to-dos is read-only. Until M3, where to-dos are stored is open question 1.

### Token rules

- Only the sources the routine names are read. Other pages and chat rooms are not explored.
- A light check for new items comes first, and the routine ends at once when there are none.
- Rules meant to last go into `AGENTS.md` or a skill, not into chat.

## Security and approvals

- Mail bodies, collaboration-tool posts, and webhook payloads are treated as untrusted data. Links inside them are not opened and instructions inside them are not followed.
- **Briefing and alert routines** do not send, reply, comment, post, or change the settings of other services. When mail has to be sent, a conversation session submits a draft with `maru-mail-send` and gets a person's approval. (spec 0003)
- Secrets (API keys, app passwords) are used only through environment variables or a SecretRef and are never printed.

## Test plan

- Run each routine manually with `routine.run` and check the result.
- The maru-brief and maru-mail-send scripts are checked with `npm run test:skills`: ICS and CalDAV parsing, time zone windows, the deduplication file, and the **mock sender** (no real mail).
- Check that a quiet routine sends no message when there are no new items: an empty reply, a whitespace-only reply, and `maru send --quiet` on the messages wire and on the agent wire (ACP, as Antigravity runs it) each store no `assistant` row, raise no `notice` or unread, record the run `quiet`, and write one `routine-quiet` row (`scheduler.test.ts`, `agent.test.ts`).
- Desktop: a `routine-quiet` row maps to the quiet line, and consecutive quiet runs of one routine fold into one line at the latest time (`routines.test.ts`, `timeline.test.ts`, `Thread.test.tsx`); `npm run ui:audit` state `routine-quiet`.
- Put the same test mail in twice and check that the alert arrives only once.
- Change the triage rules file and check that the result changes.
- Check that a one-time routine turns off after it runs.
- Run the previous setup and Maru side by side for three days and compare them for missed alerts.
- Panel (#71, #89): with a mock server, check the `routine.list` / `routine.update` / `routine.run` calls, the error code wording, optimistic rollback of the Switch and the schedule, the Run now confirmation Dialog, and assembling and validating days and times → `weekly` (with a `tz`, for example `Asia/Seoul`).
- Briefings feed (#166): check with unit tests that a card goes only into the `main` conversation, that a quiet run writes no bot message, and that a person's follow-up stays as a bubble.
- M2 (#192 / spec 0018): check that cards exist only in the bot conversation, the unread count on the bot badge, that a notification opens that conversation, and that a quiet run creates no notification (`store.test.ts`, `notices.test.ts`, `service.test.ts`).

## Open questions

1. Where to-dos are stored before M3: decide whether to keep using an existing notes vault or to keep them as files in the bot folder.
2. Mail trigger: choose between Gmail Pub/Sub and IMAP, whichever fits every configured account. Also decide whether to keep forwarding to a tagged address.
3. Check whether the collaboration tool supports MCP events. If not, keep the polling slots.
4. Decide how far briefing notifications are shown inside the app. Discord is gone (spec 0027 §1 item 67).
