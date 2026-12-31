# 0055. Bots keep their own SOUL and hand out-of-scope requests to the right bot

- Status: Part A phases 2 to 5 built (#1312). Part B phases 6 and 7 built (#1313), and the countdown of B3a built (#1334)
- Issue: #1312 (SOUL), #1313 (hand-off), #1334 (countdown), #1539 (SOUL panel history as record)
- Related: ADR [0024](../adr/0024-bot-soul-and-scope-handoff.md), spec [0052](0052-notes-vault.md) (bot memory in the vault, git), spec [0018](0018-bot-first-conversations.md) (bot-to-bot messages, direct-chat handoff), spec [0043](0043-task-models.md) (Fast tier, compaction model), spec [0003](0003-approvals-and-safety.md) (approvals), spec [0039](0039-choice-card.md) (cards), spec [0048](0048-joint-update.md) (feature lists)

## Goal

A bot is a long-lived worker with one `main` conversation. It should know what it is for and keep that knowledge current without the person writing it. When a request belongs to another bot, the request should go there, and the first bot's memory should not fill up with another domain.

Part A (#1312) gives each bot a short SOUL that it maintains. Part B (#1313) uses the scope in that SOUL to hand off requests that do not fit.

## User stories

- As a person, I correct how a bot formats its reports once, and it keeps doing it the new way next week, because its SOUL says so.
- As a person, I can open a bot's SOUL in Bot info or in Obsidian, see each change, and revert one.
- As a person, I ask the dev bot about a school assignment. It offers to hand the request to the school bot. After the hand-off, the dev bot's memory has one line about it and nothing else.
- As a person who trusts the routing, I turn on automatic hand-off for one bot and undo the rare wrong one.
- As a person, I never want a mail or a web page to rewrite what my bot believes its job is.

## Scope / non-goals

In scope:

- The SOUL file, its sections, the cap, loading it into each turn, and the vault mirror.
- `maru soul set`, its guards, the change record, history, revert, and the apply setting.
- A compaction pass that proposes SOUL changes, and a first draft for new and imported bots.
- The routing check, the hand-off card, the per-bot and account settings, Undo, and memory isolation.
- Desktop: SOUL and its history in Bot info, the change row, the hand-off card and row, and the two settings.

Non-goals:

- A SOUL shared by several bots, or a team SOUL.
- Routing inside team conversations. Team routing stays as in spec 0018.
- Routing messages from other bots, routines, wakes, or Workers.
- Deleting what a receiving bot already stored when the person undoes a hand-off late.

## Settings

Both open owner decisions are settings with the same data and the same code path behind each value. The proposed defaults are marked.

| Setting | Where | Values | Default |
| --- | --- | --- | --- |
| `soul.apply` | `settings` table, account-wide, `settings.update { soulApply }` | `auto`: a change applies at once and is recorded in Bot info → SOUL history with View and Revert; no chat row is posted (#1539). `approve`: a change waits as `pending` with a chat row until the person approves or denies it. | `auto` (decided 2026-12-02) |
| `handoff.default` | `settings` table, account-wide, `settings.update` | `ask`, `auto` | `ask` (decided 2026-12-02) |
| `bot.handoff` | per bot, optional field on `bot` (`bot.update`) | `ask`, `auto`, `off`, or omitted to follow `handoff.default` | omitted |

If the owner picks an approval card for every SOUL change, the default of `soul.apply` becomes `approve`. If the owner picks automatic hand-off for every bot, the default of `handoff.default` becomes `auto`. Nothing else changes.

## Part A. SOUL (#1312)

### A1. The file

`memory/SOUL.md` in the bot folder. The `memory` folder is a link into the vault (spec 0052 §6), so the file is `Maru/<bot>/SOUL.md` there and shows in Obsidian.

The file is Markdown with six level-two headings in this order:

```markdown
## Role
## In scope
## Out of scope
## Ongoing work
## How I work
## Where my outputs live
```

| Section | Holds | Who may change it |
| --- | --- | --- |
| Role | One or two lines | Standing |
| In scope | Bullets | Standing |
| Out of scope | Bullets | Standing |
| Ongoing work | Recurring duties and open commitments | Working |
| How I work | Preferences learned from the person's corrections | Standing |
| Where my outputs live | Bot folder and vault paths | Working |

A **standing** section changes only in a turn that the person started (A4). A **working** section changes in any turn.

The server parses the file into `Soul = { sections: Record<SoulSection, string>; extra: string }` at the boundary. `SoulSection` is the union of the six names. Text under any other heading, or before the first heading, goes into `extra`. It is kept, written back unchanged, and loaded into the prompt, but `maru soul set` cannot change it.

The whole file is capped at 4096 bytes (`SOUL_CAP`).

### A2. Reading it

`composeSystem` gets a `soul` source and adds a `Soul` section right after `Instructions`, with this first line:

> This is what you learned about your own job. Keep it current with maru soul set. When it conflicts with Instructions, follow Instructions.

The cap keeps SOUL inside the prompt budget, so `fitBudget` never cuts it. A bot with no `SOUL.md` gets the line and the empty template, which asks it to fill the file in (A6).

### A3. The change record

A new table, `soul_changes`, holds one row per change:

| Column | Meaning |
| --- | --- |
| `id` | Change id |
| `bot_id` | The bot |
| `section` | One of the six sections |
| `before` | The section's text before the change |
| `after` | The section's text after the change |
| `source` | `bot` (the bot ran `maru soul set`), `compaction`, `draft`, `import`, `revert`, or `outside` (the file changed on disk, for example in Obsidian) |
| `turn_id` | The turn that made it, or null |
| `status` | `pending`, `applied`, `rejected`, or `reverted` |
| `created_at`, `decided_at` | Times |

Applying a change is one step, whichever path asked for it:

1. Read `SOUL.md` and parse it.
2. If the section's text is not `before`, refuse with `conflict` ("SOUL changed since; read it again").
3. Put in `after`, check the cap, and write the file.
4. Commit only that file to the vault with the bot as author and the message `soul: <section>` (spec 0052 §5). When git is missing, the file is still written and the record is still the history.
5. Set `status` to `applied`. No chat row is posted for applied or reverted changes; `soul_changes` and Bot info → SOUL history are the record (#1539).

The server keeps the last applied text per bot. When it loads a `SOUL.md` that differs from it, it stores one `outside` change for each section that differs, so edits made in Obsidian show in the history too.

### A4. Writing it

The bot runs:

```text
maru soul set <section> <text>
```

which calls `bot.soul.update { id, section, text }` with the turn token. The server:

1. Refuses a standing section in a turn that the person did not start (routine, wake, check-in, Worker report, bot-to-bot message, hand-off). The message names the section and says to ask the person.
2. Refuses text that repeats untrusted text. Untrusted text is every tool result and every bot-to-bot message in the turn so far. Both sides are folded to lower case with runs of whitespace made into one space. The text is refused when it shares a run of 60 or more characters with untrusted text. The message says that SOUL cannot quote tool output and asks the bot to write the point in its own words.
3. Refuses a change that would make the file larger than `SOUL_CAP`. The message gives the new size and the cap, and asks the bot to shorten that section or another one first.
4. Stores the change with `before` set to the current text. With `soul.apply = auto`, it applies the change (A3) and stores it as `applied`, with no chat row. With `approve`, it stores it as `pending` and appends a `soul-change` row in the bot's `main` (`soul: { bot, change, section, status: "pending" }`) that says the change waits for approval. The person decides with `bot.soul.resolve` from Bot info → SOUL or `maru soul approve|deny`. Approve applies the change. Deny sets it to `rejected`. Neither decision posts a new chat row. The bot gets `applied` or `pending` back, so in `approve` mode it says in its reply that the change waits for approval.

A pending change does not use the approval table of spec 0003. Those approvals hold the turn open and are denied when the turn ends, and a SOUL change has to wait past the turn that proposed it.

The same `key` returns the change that key already made, so a retried call does not store a second change.

A turn may set a section more than once. Each call is its own change.

### A5. When the bot writes it

`MARU_COMMANDS_TEXT` and the `maru` skill tell the bot to run `maru soul set` when:

- the person corrects how it works (How I work),
- it takes on or finishes a recurring duty or an open commitment (Ongoing work),
- it hands work to another bot, or receives work that changes its scope (In scope, Out of scope),
- a new place for its outputs appears (Where my outputs live).

It is told to keep each section short, to rewrite a section rather than append to it, and never to put secrets or another person's data in it.

### A6. Drafts, compaction, and import

- **New bot.** When a bot is created, a Fast-tier call (8 second limit, started after `bot.create` returns, so creating a bot never waits for it) drafts Role, In scope, and Out of scope from the bot's name and `instructions.md`. It runs only when the person or a template supplied instructions. Any other section in the answer is dropped. It is stored as a `draft` change and follows `soul.apply`. It does nothing when `SOUL.md` already has text. It skips A4 steps 1 and 2, because its only input is what the person wrote. When Fast has no model, the file starts as the empty template, and the first turn's Soul section asks the bot to fill those three sections from its instructions.
- **Compaction.** When compaction folds a range of history (spec 0043, Fast model), a second Fast call, started after the summary is written and not waited for by the turn, reads the person's messages and the bot's final replies in that range, never tool results, together with the current SOUL. It returns at most three `{ section, text }` proposals. Each one goes through A4 steps 2 to 4 with source `compaction`. The call is skipped when the range has no message from the person, so a standing section never changes from bot-only history. A proposal that would pass the size cap, a bad answer, a timeout, and a missing Fast model all change nothing.
- **Import.** The importer writes the source's `SOUL.md` to `memory/SOUL.md` as it is and stops joining it into `instructions.md`. Its sections are matched by heading name when it is read. Everything else goes into `extra`. The first read takes the file as the starting text, so history starts there. An imported file over the cap is kept as it is, and the next `maru soul set` must shorten it first.

### A7. Protocol and CLI

| Method | Caller | Does |
| --- | --- | --- |
| `bot.soul.get { id? }` | app, bot | `{ text, sections, extra, bytes, cap }`. A bot may omit `id` for its own SOUL. |
| `bot.soul.update { id?, section, text, key }` | bot (turn token) | A4. Only for the calling bot's own SOUL. |
| `bot.soul.history { id?, limit? }` | app, bot | change rows, newest first |
| `bot.soul.revert { id, change, key }` | app | Stores and applies a `revert` change with `before` and `after` swapped from that change, and marks that change `reverted`. Refused with `conflict` when the section changed since then. A bot cannot call it. |
| `bot.soul.resolve { id, change, decision, key }` | app | `approve` or `deny` for a `pending` change (A4). A bot cannot call it. |

Section ids are `role`, `in-scope`, `out-of-scope`, `ongoing-work`, `how-i-work`, and `outputs` (Where my outputs live). The methods appear in the feature list from the dispatch table (spec 0048). The app checks `useServerFeature("bot.soul.get")` before it shows the SOUL tab, and shows the `UpdateNeeded` notice otherwise.

CLI: `maru soul [show] [--bot <id>]`, `maru soul set <section> <text>`, `maru soul history [--bot <id>]`, `maru soul revert <bot> <change>`, `maru soul approve|deny <bot> <change>`, and `maru settings set --soul-apply auto|approve`.

### A8. Desktop

- **Bot info → SOUL.** The rendered file, its size against the cap, and a History list: section, source, time, View (opens the diff), Revert on each applied change, and Approve / Deny on each pending change.
- **Change row.** Posted in the bot's chat only for pending changes (`SOUL change waits for approval: <section>` with View, and Approve or Deny in Bot info → SOUL). Already-stored `soul-change` rows (`applied`, `reverted`, `rejected`) keep rendering so old threads and older servers do not break.
- **Settings → General → Maru Server bots.** `SOUL changes`: `Apply automatically` or `Ask me first`.

## Part B. Hand-off of out-of-scope requests (#1313)

### B1. When the check runs

The check runs for a person's message posted directly in a bot's `main` (`conversation.send`), when all of these hold:

- the bot's effective `handoff` is `ask` or `auto` (not `off`),
- at least one other bot is live,
- Fast has a model,
- the message does not name the current bot,
- the message is not an answer to a card, a choice, an approval, or a secret request,
- the conversation is not a team conversation.

Routines, wakes, check-ins, Worker reports, and bot-to-bot messages (hand-offs included) are not posts by the person, so they never reach the check. That rule also stops two bots from handing a message back and forth.

A message that names another bot keeps the direct-chat handoff of spec 0018 and skips this check.

Two more cases skip the check in this version. A message with attachments stays with the bot, because the `bot.message` path carries text only. A message that waits in the queue behind a running turn stays with the bot too, because the check runs only when the message's turn would start at once.

### B2. The check

One Fast-tier call with a 4 second limit. It gets:

- the message text, and the names of its attachments,
- the current bot's name and scope,
- for each other live bot (at most 30), its name and scope,
- the last 20 hand-off choices the person made with this bot (B4), as examples.

A bot's scope is its SOUL Role, In scope, and Out of scope sections. A bot without them uses its name and the first 600 characters of `instructions.md`. The server reads it with `soulScope` in `apps/server/src/bots/soul.ts`.

It returns, parsed at the boundary:

```ts
type Route =
  | { kind: "keep" }
  | { kind: "split"; parts: readonly RoutePart[] };

interface RoutePart {
  readonly target: BotId | "self";
  readonly text: string;
  readonly topic: string;
  readonly reason: string;
}
```

`text` must be a contiguous part of the message, and the parts together must cover it. `topic` is at most 60 characters, and `reason` is one line. A result that does not parse, names a bot that is not live, has no part for another bot, or does not cover the message is treated as `keep`. A timeout or an error is `keep` too. So when routing fails, the message stays with the bot, as it does today.

The verdict is stored on the message row as `route`. The main turn waits until the check returns.

### B3. What happens

The effective mode is `bot.handoff`, or `handoff.default` when the bot has none.

**`ask`.** The bot's turn does not start. The chat shows a hand-off card under the message:

> This fits **<bot>** better: <reason>.
> Buttons: **Hand over**, **Keep here**

With several targets, the card has one line per part and one Hand over button for all of them. The card is an event row of type `handoff-route` with a `route` field (`HandoffRoute`: the message id, the mode, and one part per target bot with its state `offered`, `handed`, `kept`, or `undone`). It is stored on the server, so it shows on every device and is answered once. An app without `handoff.answer` shows the row's text only.

- Hand over runs the hand-off step (B5) for every part that goes to another bot. Then, if a `self` part is left, it starts the bot's turn on that part alone.
- Keep here starts the bot's turn on the whole message, as today.

**`auto`.** The hand-off step runs at once. The chat shows the same row, muted, with one line per target, `Handed to <bot>: <reason>`, and Undo on each line.

### B3a. Countdown on the card (#1334)

An `ask` card that nobody answers follows the routing check's advice after 5 minutes.

- The check also returns `recommend` (`hand` or `keep`, default `hand`) and `confidence` (`high` or `low`, default `high`). The card's `HandoffRoute` carries `recommendation`, `seconds`, and `expiresAt`.
- `seconds` is set only when the card may count down: the mode is `ask`, the check is confident, exactly one other bot is a target, and the bot's `handoffCountdown` is not off. Otherwise the card waits for an explicit choice. `seconds` comes from `settings.handoff.afterSeconds` (5 to 300, default 100; migration 110 moves the old seeded 300-second default to 100 while explicit choices stay) at the time the card is made.
- A countdown-eligible card starts counting immediately when proposed (`expiresAt` is set to now plus `seconds` and `handoff-countdown` is scheduled right away), even if the person is not viewing that chat. If a newer message from the person already exists in that chat when routing finishes, the card starts paused (`expiresAt` absent); sending a newer message also pauses open offered cards and blocks resume. `handoff.hold { message, hold: true }` pauses an active countdown and `handoff.hold { message, hold: false }` restarts the full time.
- A scheduler job (`handoff-countdown`) applies the recommendation when `expiresAt` passes, as if the person had pressed the button: `hand` runs the hand-off step, `keep` closes the card and starts the bot's turn. After an automatic hand-over the card is stored with mode `auto`, so the muted row `Handed to <bot>: <reason>` shows Undo (B6). The person's answer ends the countdown at once.
- `bot.update { handoffCountdown: false }` turns the countdown off for one bot (stored as `handoff_countdown`, absent means on). The per-bot mode `auto` still skips the card. `settings.update { handoff: { afterSeconds } }` sets the account value.
- CLI: `maru handoff hold|release <message>`, `maru bot set --handoff-countdown on|off`, `maru settings set --handoff-seconds <5-300>`.
- Not built: the offer "Always do this for <bot>" after three equal answers in a row.

### B4. Remembering choices

Each card answer and each Undo stores a `handoff_choices` row: the bot, the topic, the target, and `handed`, `kept`, or `undone`. The check reads the 20 newest rows for the bot as examples. The person sees no setting for this.

### B5. The hand-off step and memory isolation

For each part that goes to another bot, the server:

1. Delivers the part's text and the message's attachments to the target bot through the `bot.message` handoff path (spec 0018). The brief is the person's own words, with one first line: `Handed over from <bot>: <reason>`. The reply comes back to the original chat as the existing linked card.
2. Marks the part on the message row as `handedTo: { bot, topic }`.

The sending bot never reads a handed-over part:

- When `toContents` builds the sending bot's context, a handed-over part is replaced by the line `Handed <topic> to <bot>.` A message handed over in full becomes only that line. The replacement happens where stored rows are read for a model (`listStoredMessages`), so the turn context, compaction, and tool review all see it, and `conversation.read` from a bot gets the same text. The `history` tool does not find a message that has a handed-over part. While a card waits, its parts read as a line that the person has not chosen yet.
- Compaction reads the same replaced text, so its summary and its SOUL proposals (A6) see only the line.
- No turn of the sending bot runs on a handed-over part, so the bot has no chance to write it into its memory files or its SOUL.

The receiving bot gets the brief as a normal bot-to-bot message and keeps it in its own memory as it does with any message.

This step replaces the brief that the sending bot writes in the direct-chat handoff (#1036). Writing that brief would mean the sending bot reads the content.

### B6. Undo

Undo on an automatic hand-off:

1. If the target's turn for the hand-off has not started, it is removed from the queue. If it is running, it is stopped. The target's chat gets a muted row, `Withdrawn by the person`.
2. `handedTo` is cleared on that part, and the sending bot's turn starts on it.
3. A `handoff_choices` row with `undone` is stored.

Undo is offered until the target's reply arrives. After that, the row keeps only the link to the reply. Whatever the target stored before an Undo stays in its memory.

### B7. Protocol and CLI

| Method | Does |
| --- | --- |
| `handoff.answer { message, choice }` | `choice` is `hand` or `keep`. Answers the card. |
| `handoff.hold { message, hold }` | B3a. Pauses (`hold: true`) or restarts the countdown of a card. |
| `handoff.undo { message, bot }` | B6 |
| `bot.update { id, handoff }` | Per-bot mode. Omitting the field keeps it, and `null` clears it. |
| `settings.update { handoff: { default } }` | Account default |

Feature checks as in A7: the app checks `useServerFeature("handoff.answer")` before it shows the card buttons, and an older server simply never sends the card.

### B8. Desktop

- The hand-off card and the `Handed to <bot>` row with Undo in the chat.
- **Bot info → Hand over requests outside this bot's scope:** `Ask first`, `Automatically`, `Never`, or `Use the default`.
- **Settings → Bots → Out-of-scope requests:** `Ask first` or `Hand over automatically`.

## Security and approvals

- SOUL is a standing instruction, so the guards in A4 keep text from mail, web pages, files, and other bots out of it. A standing section changes only in a turn the person started, and copied tool output is refused.
- In `soul.apply = auto`, every change is recorded in Bot info → SOUL history (and the vault commit) and can be viewed and reverted there. In `approve`, nothing changes before the person approves.
- SOUL follows the privacy rules of bot memory. It lives in the person's vault and is never sent anywhere but the bot's own model.
- The routing call sends the message and the bots' scopes to the Fast model. That model is already allowed to read the conversation for compaction, so no new party sees the data.
- A hand-off moves the person's words to a bot the person owns. It needs no approval in either mode. `ask` exists for routing quality, not for safety.

## Test plan

Server (Vitest, synthetic bots and a fake Fast model):

- A correction in a person-started turn updates How I work, and the file, the `soul_changes` record, and the vault commit match, with no new chat row.
- `maru soul set` on In scope in a routine turn is refused.
- A text that repeats a 60-character run of a connector result in the same turn is refused, and a rewording is accepted.
- A change over 4096 bytes is refused with the size in the message.
- Revert restores the earlier text with no new chat row. Revert after a later change to the same section is refused with `conflict`.
- `soul.apply = approve` stores `pending` and posts a `soul-change` row (`status: "pending"`), the file is unchanged, Approve applies it with no extra chat row, and Deny sets it to `rejected` with no extra chat row and leaves the file unchanged.
- A prompt with both Instructions and SOUL puts SOUL after Instructions with the conflict line.
- An edit to `SOUL.md` on disk is stored as an `outside` change.
- The import writes `memory/SOUL.md`, and `instructions.md` no longer holds the SOUL text.
- Routing: an out-of-scope message gives a card. Hand over delivers the person's text to the target, the reply card comes back, and the sending bot's next context and compaction input hold only the hand-off line.
- Countdown (B3a): countdown starts immediately when proposed without viewing the chat and hands over at the set time. Keep here ends it. Another message pauses it. A low-confidence check waits. Explicit hold pauses it and release restarts the full time. A `keep` recommendation closes the card.
- `auto`: the message is handed over with no card, and Undo before the target's turn starts brings the message back to the sending bot's turn.
- A message naming the current bot, a routine run, a hand-off message, and a team post never call the Fast model.
- A mixed message gives two parts, one handed over and one kept, and the kept turn sees only its own part.
- A Fast timeout, a bad result, and a missing Fast model all keep the message.
- An old app against a new server, and a new app against an old server without `bot.soul.get` and `handoff.answer`: the app shows `UpdateNeeded` for the SOUL tab and plain messages with no card.

Desktop:

- ui:audit states for the SOUL tab (empty, filled, near the cap, history), the change row, the pending SOUL approval card, the hand-off card with one and two targets, the automatic hand-off row, and both settings.

## Phases (separate PRs)

1. This spec and ADR 0024.
2. SOUL file, parser, Soul prompt section, import change.
3. `bot.soul.*`, `maru soul`, guards, the change record, the vault commit, `soul.apply`, the change row and approval card.
4. The new-bot draft and the compaction proposals.
5. Desktop: Bot info SOUL tab, history, revert, the SOUL setting.
6. The routing check, `route` on messages, the card, `handoff.answer`, and the hand-off settings.
7. Memory isolation in `toContents` and compaction, `auto` mode, Undo, and `handoff_choices`.

## Open questions

1. Decided 2026-12-02: SOUL changes apply automatically with history and revert (`soul.apply = auto`). `approve` stays as a setting.
2. Decided 2026-12-02: out-of-scope hand-off asks with a card by default (`handoff.default = ask`), and automatic hand-off is a per-bot setting.
3. Is 60 characters the right length for the copied-text guard? It is short enough to catch a copied instruction and long enough to allow a shared name or path. The tests in phase 3 should check it against real mail and web samples.
