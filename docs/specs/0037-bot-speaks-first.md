# 0037. A bot can speak first

- Status: accepted (with first implementation)
- Milestone: after M2
- Issue: none yet
- Related: spec [0027](0027-classify-server.md) (§2.3 turns and unread, §2.5 routines and the scheduler), spec [0002](0002-routines-and-briefings.md) (quiet runs), spec [0033](0033-bot-hooks.md) (a run started from outside), spec [0032](0032-get-started-and-bot-templates.md) (New bot)

## Goal

Today a bot's turn starts from a user message, a routine, a hook, a Worker event, or another bot's message. A routine answers with a card and reads no chat history. Nothing lets a bot come back to an open chat by itself and say something there as an ordinary reply.

This spec adds three ways for a bot to start talking, all built on one new turn trigger, `wake`:

1. **Follow-up.** In a turn, the bot runs `maru later --in <minutes> <note>` (or `--at <time>`). At that time the server starts a turn in the same conversation, with the chat history, and the reply is an ordinary assistant message.
2. **Check-in.** A per-bot interval. On each tick the bot looks at what is open and speaks only if something needs the user. Otherwise it ends with `maru send --quiet` and leaves no reply.
3. **Greeting.** A bot made in the app's New bot dialog says hello first, before the user writes.

## User stories

- I ask my bot to look at a build in twenty minutes. It runs `maru later --in 20 "check the build"`, and twenty minutes later it tells me in the same chat whether the build passed.
- I turn on a check-in every hour for my assistant bot. When a Worker it started has finished, or a reminder I asked for is due, it tells me in one short message. When nothing needs me, nothing shows up.
- I create a bot in the app, and before I type anything it tells me who it is, what it can do, and asks what I need.
- I list the follow-ups a bot has waiting with `maru later ls`, and cancel one with `maru later rm <id>`.

## Scope / non-goals

| In | Out |
| --- | --- |
| Turn trigger `wake`, the `wakes` table, two bot columns | A desktop screen for follow-ups or check-ins (CLI only for now) |
| `wake.list / create / cancel`, `maru later [ls / rm]` | A `wake` change event. `wake.list` is read on demand |
| `bot.update { checkIn }`, `maru bot set --check-in / --no-check-in`, `bot.checkIn` in `bot.list` | Check-ins in team or Worker conversations (only `main`) |
| `bot.create { greet: true }`, the app's New bot dialog greets, `maru bot add --greet` | A greeting on import. Imports never greet |
| `maru send --quiet` ends a wake turn with no reply | Hiding the steps of a quiet wake turn (see Open questions) |

## Design

### The `wake` trigger

A wake turn is a turn with trigger `wake` and a fixed prompt stored in `turns.prompt`. The context is the conversation history plus that prompt as one hidden user-role message at the end, the same way a `worker`, `bot`, or `connect` turn is built (`contextFor` in `apps/server/src/loop/context.ts`). No user row is stored.

A wake turn is an ordinary work turn: it waits behind a running user turn in the same conversation (`queued`), and a user turn waits behind it. Its reply is one `assistant` row with `post: "reply"`, written unread like any reply, with the same turn notice. Nothing marks the reply as a wake reply.

A wake turn that ends with `maru send --quiet` ends `done` and stores no assistant row, so it adds no unread and sends no notice. This is the routine's quiet path (`hushRoutineTurn`), extended to `wake`. The steps the turn ran stay on the turn like any turn's steps.

### Prompts

One constant each, in `apps/server/src/wakes/prompts.ts`:

- **Follow-up:** "This is the follow-up you scheduled earlier with maru later. Your note: <note>. If there is something to tell the user now, say it. If not, run maru send --quiet and say nothing."
- **Check-in:** "This is a scheduled check-in, not a message from the user. Look at what is open in this conversation, in your memory, and in your Workers. If something needs the user (a result, a question, a reminder that is due), say it in one short message. If nothing does, run maru send --quiet and say nothing."
- **Greeting:** "The user just created you and has not written yet. Greet them in two or three sentences, based on your instructions: who you are and what you can do. End with one question about what they need."

The note is the bot's own text from an earlier turn. It is quoted into the prompt as is, clipped to 1000 characters.

### Data

Migration **27** (`wakes`):

- Rebuilds `turns` so the `trigger` CHECK allows `wake`. Every column and the index `turns_conversation` are kept; foreign keys are off while the table is rebuilt, as in migrations 12 and 13. Migration 12 keeps its own frozen list of triggers, so the shipped migration does not change.
- Creates `wakes`: `id`, `bot_id` (references `bots`), `conversation_id` (references `conversations`), `kind` (`follow-up`, `check-in`, `greeting`), `due_at`, `note` (null except for a follow-up), `created_at`, `state` (`waiting`, `fired`, `cancelled`), `turn_id` (the turn it started, null until then), `source_turn_id` (the turn that created a follow-up, null when the user created it). Indexes on `(state, due_at)` and `(bot_id, state)`.
- Adds `bots.check_in_minutes` (null, or 15 to 1440) and `bots.check_in_next_at`.

A follow-up is a `waiting` row until it fires or is cancelled. A greeting and a check-in that fired are written as `fired` rows, so every wake turn they start has a row that names its kind. The skill loop's notice (spec [0036](0036-skill-improvement-loop.md) §Notice) is also a wake turn; it writes no `wakes` row, and its skill proposal records the turn. A skipped check-in writes no row. Rows that are not `waiting` and older than 30 days are deleted by the scheduler.

`deleteBot` deletes the bot's wakes, and the wakes of every conversation it deletes, before it deletes those conversations.

### Protocol

- `TURN_TRIGGERS` gains `wake`.
- `bot` gains optional `checkIn: integer 15..1440 | null`. The server always sends it.
- `bot.update` takes optional `checkIn: integer 15..1440 | null`. Null turns check-ins off.
- `bot.create` takes optional `greet: boolean` and `greetingLanguage: en | ko`.
- `wake { id, bot, conversation, kind, dueAt, note: text | null, state, turn: id | null, createdAt }`.
- `wake.list { bot? } -> { wakes }`: the `waiting` wakes, soonest first.
- `wake.create { id, note } + { bot?, at?, inMinutes? } -> wake`: exactly one of `at` and `inMinutes`. A repeated `id` returns the same row.
- `wake.cancel { id, key } -> {}`: a `waiting` wake becomes `cancelled`. Cancelling it again answers `{}`, so a resend is harmless; cancelling one that already fired is `conflict`. A bot that names another bot's wake gets `not_found`.

**Compatibility.** The schema is closed. A client that does not know `wake` rejects a `turn` frame with that trigger, and a client that does not know `checkIn` rejects a `bot` frame that carries it. So the desktop app must be updated before a server with this change is deployed. The server does not try to hide the new values from older clients.

### Who may call what

- A bot's turn token may create, list, and cancel only its own wakes. A follow-up it creates goes into the conversation of its current turn. `bot`, when given, must be its own.
- The user (local socket or a paired device) may list and cancel any wake, and may create one for a bot (`bot` is required); it goes into that bot's `main` conversation.
- `bot.update` and `bot.create` stay user methods, as today.

### Limits

- Due between 1 minute and 30 days from now. `inMinutes` is 1 to 43200.
- At most 10 `waiting` wakes per bot.
- The note is 1 to 1000 characters.
- A turn that was itself started by a wake may create at most one follow-up. A bot cannot loop on itself faster than the 1-minute floor, and each wake turn can only hand on one more.

### Check-ins

`bot.update { checkIn: n }` stores the interval and sets the next due time to now plus `n` minutes. `checkIn: null` clears both. When a check-in is due, the scheduler looks at the bot's `main` conversation. With no turn there that is running or queued, it starts a wake turn with the check-in prompt and writes a `fired` row. With one, it skips this check-in; nothing is queued. Either way the next one is due one interval after the time it fired or was skipped. (Issue #1659.) A check-in also skips when nothing changed since the last one that fired: the server compares a fingerprint of the newest `user` or `event` row in the `main` conversation, the bot's Workers (count and newest update), and its waiting follow-ups (`bots.check_in_fingerprint`). A bot's own replies are not part of it. An unchanged fingerprint makes no model call and writes one `skipped_calls` row (spec [0078](0078-skipped-model-calls.md)). After 24 hours without a fired check-in, the next one fires anyway, so memory-only reminders are still looked at once a day. The fingerprint also covers the connectors: each connector's enabled flag and each connection's state and tool list, so a connection that needs sign-in again or a changed tool list makes the next check-in fire (spec 0078).

### Greeting

`bot.create { greet: true }` starts one wake turn in the new bot's `main` right after the bot and its folder exist, so the turn reads the bot's instructions. It greets only when a turn could run: when the main conversation's chain (its model override and the bot's chain; there is no account-wide default) is not empty. A repeated `bot.create` with the same id greets once: the greeting row is the record. The app's New bot dialog sends `greet: true` with the resolved app language, including the operating system preference in System mode. The language applies to the greeting turn. `maru bot add` greets only with `--greet`. `maru import` never sends it.

### Scheduler

The routine scheduler (`apps/server/src/routines/scheduler.ts`) also fires wakes. Its one timer is armed for the soonest of the next routine, the next waiting follow-up, and the next check-in. At start-up:

- A follow-up that came due while the server was off fires once, however late.
- A check-in that came due while the server was off is skipped: its next due time moves forward by whole intervals to the first one after now.

`wake.create`, `wake.cancel`, and `bot.update` with `checkIn` re-arm the timer.

### Commands

| Command | Method |
| --- | --- |
| `maru later --in <minutes> <note>`, `maru later --at <time> <note>` [`--bot <id>`] | `wake.create` |
| `maru later ls [--bot <id>]` | `wake.list` |
| `maru later rm <id>` | `wake.cancel` |
| `maru bot set <id> --check-in <minutes>` / `--no-check-in` | `bot.update` |
| `maru bot add ... --greet` | `bot.create` |

`maru bot ls` shows the check-in interval in its own column (`check-in 60m`, or `-`).

## Security and approvals

A wake turn runs with the bot's own permissions, approvals, and connectors, like any turn. The prompts are fixed text; the only bot-written part is the follow-up note, which the bot wrote itself in an earlier turn of the same conversation. A note is never shown as a user message. A bot cannot create a wake for another bot or in another conversation, and the per-bot cap and the one-follow-up-per-wake rule keep a bot from filling the schedule or running on itself. A check-in is set only by the user.

## Test plan

- Migration: a database at version 26 with turns and messages migrates; rows, the index, and the foreign keys from `messages` and `workers` still hold; a `wake` turn can be stored; migration 12's SQL text is unchanged.
- `wake.create`: due range, note length, the cap of 10, `at` or `inMinutes` and not both, a bot cannot name another bot, a second follow-up from one wake turn is refused, a repeated id returns the same row.
- `wake.list` and `wake.cancel` for a bot (own only) and for the user (any).
- Scheduler: a due follow-up starts a wake turn in its conversation with the history and the hidden prompt, stores no user row, and the reply is an unread assistant row; a follow-up missed while the server was off fires once at start; a check-in fires with no active turn and is skipped with one; a missed check-in is skipped to the next interval.
- `maru send --quiet` in a wake turn ends it `done` with no assistant row and no unread.
- `bot.create { greet: true }` with a chain starts one greeting turn; without a chain it does not; a repeat greets once.
- `deleteBot` with waiting wakes succeeds.
- CLI parsing for `maru later` and the new `maru bot` flags.
- Protocol samples and the settings parity list cover the new methods.
- `npm run e2e:get-started`: the greeting arrives as the bot's first message, then the first question is answered.

## Open questions

- A quiet wake turn still leaves its tool steps in the chat (the shell call that ran `maru send --quiet`, and whatever it looked at). A check-in every 15 minutes could fill a chat with them. Hiding or removing the steps of a quiet wake turn is a follow-up.
- A desktop screen for waiting follow-ups and the check-in setting, and a `wake` change event so it stays live.
- Whether a check-in should also run in a team conversation the bot leads.
- A retry of a failed wake turn is a `retry` turn with the stored prompt, and a retry with a prompt reads only its own turn, as a retried routine does. It loses the chat history a wake turn had. Keeping the history on a retried wake is a follow-up.
