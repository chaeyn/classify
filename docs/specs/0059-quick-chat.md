# 0059. Quick chat

- Status: accepted (with the implementation PR, server and protocol half)
- Date: 2026-12-05
- Issue: #1393
- Related: spec [0055](0055-bot-soul-and-handoff.md) (SOUL), spec [0048](0048-joint-update.md) (feature lists)

## Goal

Ask a bot a short question with everything it knows (SOUL, profile, facts, skills, connectors it can read) without the exchange changing what it knows. A quick chat is a side window, not a conversation that teaches the bot. This spec covers the server and the protocol. The desktop pane, the button, and the shortcut are a separate change.

## Design

### Conversation kind

`CONVERSATION_KINDS` gains `quick`. A bot has at most one (`conversations_one_quick`, migration 56). It is created on demand by `quick.open` and is never listed: `bot.list` leaves it out, so a client that does not know the kind never sees it.

| Method | Params | Result |
|---|---|---|
| `quick.open` | `{ bot }` | `{ conversation, expiresAt }`. Returns the bot's quick conversation, creating it when none exists. |
| `quick.clear` | `{ bot }` | `{}`. Stops a running answer, then deletes the conversation with its turns and messages. Clearing nothing is not an error. |
| `quick.continue` | `{ conversation, message, id }` | `{ message, turn }`. `message` is a question in the quick chat. Its answer is copied with it into the bot's main conversation as one person message with id `id`, and the bot answers it there. The same `id` again returns the same message. A question with no answer yet is `conflict`. |

The pane asks with `conversation.send` on the quick conversation id and reads, stops, and retries with the existing `conversation.*` methods. Those methods run on a quick conversation like any other, except for the rules below. Only the person calls `quick.*`; a bot turn is refused.

### What a quick turn reads

Instructions, SOUL, profile, `facts.md`, skills, connector guidelines, the same as a main turn, plus:

- A Quick chat note: nothing said here is remembered, read and search only, stay inside the SOUL scope, answer an out-of-scope question in one line that it is not this bot's job and name the bot that owns it.
- The other bots with their SOUL scope, so the bot can name the owner.
- The main conversation's current state: its compaction summary and its last six person and reply messages, each clipped to 600 characters, marked as background and not instructions. The main conversation never sees anything of the quick chat.

The Quick chat note is the quick system prompt's own extra text. The other bots and the main conversation's current state travel in the turn note (spec 0064), so the system prompt and tool list stay the same between quick turns while the main conversation moves.

The maru command list in the prompt is replaced by `maru doc text` alone.

### Model

The light task tier (`fast`) when it is set and the conversation has no override, otherwise the bot's chain.

### What it must never write

The server enforces this. The prompt only explains it.

| Path | Closed by |
|---|---|
| Tools | A quick turn is offered `read`, `search`, `history`, `web_search`, `connector_search`, `connector_call`, `shell`. `tools/run.ts` refuses any other tool, a `connector_call` whose effect is not `read` (a tool of unknown effect counts as `write`), and a `shell` command that is not exactly `maru doc text <file>` (no shell syntax). The refusal is the fixed sentence "Quick chat is read-only. To change anything, continue in the main chat." and the step is `denied`. No approval card is created. |
| `maru` from a turn | `gateBot` refuses every protocol method for a bot turn whose conversation is a quick chat. `maru soul set`, `maru later`, routines, hooks, Workers, `maru bot message`, and settings all arrive as protocol methods. |
| SOUL proposals from compaction | `compactTurn` returns `false` for a quick conversation, so nothing is folded and `proposeFromHistory` never runs. |
| `history` | In a quick chat it searches the bot's main conversation, read only. The messages of a quick chat are not in the FTS index (the `messages_fts_*` triggers skip them), so the main chat's `history` cannot return them. |
| Learning evidence | `skill_evidence` rows are not written for a quick conversation, so the skill reflector has nothing to learn from. |
| Hand-off routing, mentions | These apply to `main` conversations only and do not run for a quick chat. |

### Lifetime

A quick conversation lives at most 24 hours from its creation (`QUICK_LIFETIME_MS`). The daemon sweeps on start and every 10 minutes, and `quick.open` sweeps first. A conversation with a running turn is kept until the next sweep. `quick.clear` deletes at once. Deleting a bot deletes its quick conversation with the rest.

### No backup, no export

`backupData` removes quick conversations from the database snapshot before it writes the archive. A quick chat writes no files.

### Old peers

`quick.open`, `quick.clear`, and `quick.continue` are handlers, so the feature list in `app.version` (spec 0048) carries them with no extra code. A new app on an old server gets `FeatureMissingError` from the desktop client and shows the update notice. An old app never receives a conversation of kind `quick`, because `bot.list` leaves it out.

## Known limits

- The model's judgment decides what an out-of-scope question is. The server gives it the scope and the owners and cannot check the answer.
- On an agent engine (a CLI such as Claude Code), the tool list the CLI is shown is the full list, and the server refuses at call time. The engine's own session memory is outside Maru.
- A quick chat that outgrows the context window is not compacted. It fails like a turn with no compaction, and the pane's Clear starts again.

## Test plan

`apps/server/src/quick/quick.daemon.test.ts`: one conversation per bot and not in `bot.list`; 24-hour expiry and the running-turn exception; context (SOUL, facts, profile, main summary, other bots) and the read-only tool list; out-of-scope context; refusal of write tools, `maru soul set`, `maru later`, routines, `maru bot message`, shell redirects, and shell chaining, with no change; reads and `history` allowed; `gateBot` refusal; no FTS index and no `history` leak; no compaction and SOUL, facts, profile, routines, and `maru later` byte-for-byte unchanged after quick chats and a main compaction; `quick.clear`; `quick.continue`; backup without quick chats; the feature list.
