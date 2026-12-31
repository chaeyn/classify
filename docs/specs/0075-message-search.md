# 0075. Search the text of past conversations

- Status: accepted
- Date: 2026-12-11
- Issue: [#1667](https://github.com/chaeyn/maru/issues/1667)
- Related: spec [0027](0027-classify-server.md) (the server and its protocol), spec [0059](0059-quick-chat.md) (quick chat is kept out of the index), spec [0048](0048-joint-update.md) (feature lists), spec [0112](0112-chat-find.md) (find inside one open conversation)

## Goal

Typing a word from a message that is a month old into ⌘K finds it, and opening the hit lands on that message in its conversation.

## Today

⌘K matches bot names, chat titles, and the last preview line. The server already keeps a full text index of messages (`messages_fts`, SQLite FTS5, spec 0027), but no method reads it for the app.

## Design

### Method

`message.search` is a read method. The person calls it. A bot gets `forbidden`.

| Params       | Meaning                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------- |
| `query`      | Words. Every word must appear. The last word also matches as a prefix, so a half-typed word finds its message. |
| `conversation` | Restrict results to this main chat or team before applying the limit. Include visible assistant replies in that team’s seats, returning the seat ID and speaker for navigation. |
| `bot`        | Only this bot's conversations.                                                                                 |
| `from`, `to` | Inclusive time bounds on the message time.                                                                     |
| `limit`      | 1 to 50, default 20.                                                                                           |

The answer is `hits`, each with `message`, `conversation`, `bot`, `seq`, `createdAt`, and a `snippet` of about 14 words with the matched words between « and ». An empty or word-less query returns no hits.

What is searched: `user` and `assistant` rows that are not replaced, in `main` and `team` conversations. Quick chat is never indexed. Steps, events, cards, files, and progress rows are not text the person wrote or read as a message. Global searches omit seat, worker and briefing conversations. Scoped team searches exclude seat prompts, read and work turns and plan steps.

Order: the most recently added message first (row order, not message time, so a large import does not push its old rows to the top). This lets SQLite stop after `limit` rows. Measured on a 150 000 row database on local disk: common words in 3 to 6 ms, and a common word with a date range that matches only the oldest rows in 45 ms (it reads every match). A query on a rare word takes about 1 ms.

`maru conversation search <text> [--bot <id>] [--from <time>] [--to <time>] [--limit <n>]` prints one hit per line.

### Desktop

- The server list is called through the assistant API (`searchMessages`). The main process turns `conversation` into the chat's session key from the roster and drops a hit whose conversation the app cannot open.
- ⌘K runs the search after 150 ms of no typing, from two characters, in the root list only (not after `>`). A **Messages** section follows **Chats**. A row shows the bot's avatar and name, the date, and the snippet with the matched words in medium weight.
- Filters are words in the same box: `bot:<name>` (a start of the bot's name, or its id), `from:YYYY-MM-DD`, `to:YYYY-MM-DD` (whole local days). A bot that does not exist finds nothing. A bad day is ignored.
- Opening a hit selects its chat and asks the thread to reveal the message. The thread loads older pages until the message is in it (or the start is reached), scrolls to it, and flashes it, like a jump to a quoted message.
- A server without `message.search` in its feature list gets no section and no notice. The palette is otherwise unchanged. The client refuses the call without sending it (spec 0048).

## Out of scope

Searching what a bot did (steps and tool output), search inside one open chat (spec [0112](0112-chat-find.md)), and a screen of its own for results.

## Test plan

- Server: a message from a month ago is found with a marked snippet; every word is required and the last word is a prefix; Korean words; team rows in and quick, replaced, and step rows out; bot and date filters and the limit.
- Protocol: sample params and results parse; `maru conversation search` is listed for the method.
- Desktop: the main process maps hits to chats and sends the filters; the palette shows bot, date, and snippet, sends the parsed filters, and opens the chat; one character or `>` sends no search; the store keeps one message to reveal until it is shown.
