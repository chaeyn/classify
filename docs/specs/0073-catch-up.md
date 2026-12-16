# 0073. Catch-up after being away

- Status: accepted (with the implementation PR)
- Date: 2026-12-10
- Issue: #1646
- Related: spec [0024](0024-notifications-and-unread.md) (unread and the read position), spec [0048](0048-joint-update.md) (feature lists), spec [0039](0039-choice-card.md) (choice card), spec [0042](0042-run-card.md) (run card), spec [0064](0064-team-chat-routing.md) (team seats)

## Goal

When the person comes back after an hour or more and three or more new messages arrived in a chat, the chat opens with a short catch-up at its top: what the bots did, and what needs the person's decision. Each line jumps to its message.

## User stories

- I come back from lunch. Chief has 6 new messages. I open the chat and see "Merged the docs pull request" under Done and "Which launch date?" under Needs your decision. I click the question and the thread scrolls to the card.
- I already read the summary. I close it, and it does not come back for the same messages.
- No fast model is set. The catch-up still lists the open question, the run that waits for approval, and the Worker that failed.

## Scope

| In | Out |
| --- | --- |
| One-bot chats and team chats (the team conversation and its seats) | Worker transcripts, quick chats, the briefing |
| The away time measured in the app: no input, the window not focused, or the app closed | Away time from other devices of the person |
| A summary by the fast task model, kept per conversation and read position | Summaries by the chat's own model |
| A list of decisions and finished work found in the rows when no model answers | A notice, a toast, or a system notification |
| Dismissal kept on the server per conversation and read position | A setting to turn the view off |

## Trigger

The rule lives on the server, in `catchUpDue(awayMinutes, count)`: a catch-up is due when `awayMinutes` is at least 60 (`CATCH_UP_AWAY_MINUTES`) and `count` is at least 3 (`CATCH_UP_MIN_MESSAGES`).

- **Away.** The renderer starts the clock when it loads and keeps the time of the last input in the window (a key or pointer press, or pointer movement and wheel while the window has focus, or the window gaining focus) in `localStorage` (`maru.lastActiveAt`, written at most every 30 seconds). Input that comes 60 minutes or more after the last one is a return, and its gap is the away time. Opening the app counts the gap since the last saved input, so a closed app counts as away. A return counts for chats opened, or already open, during the next hour. The clock notifies subscribers with the away minutes when a return happens.
- **Count.** The rows after the read position that the unread count counts (spec 0024: assistant, card, and file rows, sent progress, no exchange rows). In a team chat the count also takes the seat rows written after the read position's time.
- **Read position.** The `readSeq` the app captured when it opened the chat, before the open marks it read. For a chat that stays open, it is the `readSeq` before the return marks it read, taken from the window blur or the latest read position while focused. It is the key for the cache and the dismissal.

## Protocol

Both methods are app methods with no CLI command (`HANDSHAKE_METHODS`). Only the person may call them: the local `maru` CLI or a paired app. A bot or a joined computer gets `forbidden`.

| Method | Params | Result |
| --- | --- | --- |
| `conversation.catchUp` | `{ conversation, after, awayMinutes }` | `{ catchUp: CatchUp \| null }` |
| `conversation.catchUp.dismiss` | `{ conversation, after }` | `{}` |

`CatchUp` is `{ after, through, count, source, done, decide }`. `source` is `model` or `structure`. `done` and `decide` hold at most 6 items of `{ message, kind, text }`, with `text` at most 200 characters.

| Kind | List | From |
| --- | --- | --- |
| `note` | done | a model line |
| `worker` | done | a Worker of the chat that ended `done` after the read position and that the person has not seen |
| `file` | done | an assistant row with attachments or a file post |
| `question` | decide | a model line |
| `ask` | decide | a choice card with no answer |
| `approval` | decide | a run card with no outcome, or a secret card with no outcome that has not expired |
| `failed` | decide | a card with an error (a failed routine run), or an unseen Worker that ended `failed` after the read position |

A Worker counts as ended after the read position when its last change is later than the row at the read position and its `seen` flag is still off, so a Worker the person opened before leaving stays out. A Worker item points at the first bubble written at or after that change, so the jump lands on the bot's report.

The server answers `null` when the rule is not met or when the catch-up was dismissed for that read position. An unknown conversation is `not_found`.

## Summary

With a fast task model set (`backgroundTarget`), the server sends the rows after the read position to that model, one line per user, assistant, and card row (`[n] Author: text`, each cut at 300 characters). When the lines pass 12,000 characters, the oldest are left out. The model answers JSON with `done` and `decide` lines that name a row by number. Lines that name an unknown row are dropped. The view keeps the structural decisions first, then adds the model's questions for other rows. `done` holds the model's lines.

The model's lines are stored in `catch_ups` (migration 67) under the conversation and read position, so a second read makes no model call. The count and the structural lists are worked out again on every read, so a card answered since then leaves the decisions. Model questions about a row that already has a structural decision are not stored. The model call shares the 8-second limit of the other fast calls. With no fast model, a timeout, or an answer that is not the JSON shape, the server answers the structural lists with `source: "structure"` and stores nothing, so a later read can still get a summary.

`conversation.catchUp.dismiss` sets `dismissed` on the same row, so the view does not come back for that read position. A later read position is a new row.

## Desktop

- `useCatchUp(sessionKey, readSeq)` asks when a chat opens at a new read position, and again when the person returns to the open chat (window focus or first input after an hour), when the server lists `conversation.catchUp` (`useServerFeature`) and the away time is at least an hour. The return check uses the read position captured before the return marks the chat read. Rows that arrive while the window is not focused or the app is hidden stay unread, so the check sees them (spec 0024). A card for an earlier read position is dropped when the chat opens at a new one. A server without the method shows nothing: the person did not ask for the view, so it shows no update notice.
- The main process maps the session key to the conversation (`main/server/catch-up.ts`) over the `catch-up:get` and `catch-up:dismiss` channels.
- The card sits above the thread, inside the conversation column, and stays when the chat is marked read. It is described in DESIGN.md (Catch-up card).

## Test plan

- Server (`apps/server/src/conversations/catch-up.test.ts`): the trigger rule at its edges; rows that do not count; the structural lists with an open choice card, a pending run card, a failed routine card, a sent file, a finished and a failed Worker, an answered card and an old Worker left out; the fallback is not stored; one model call per read position, refs mapped to rows, unknown refs dropped, structural decisions kept first; the prompt cap keeps the newest rows; a non-JSON answer falls back; dismissal per read position; seat rows in a team; callers (paired app and CLI allowed, bot and joined computer refused).
- Desktop: the main service maps the session key and reports an old server's `FeatureMissingError` as `outdated`; the IPC refuses bad arguments; the away clock reports a return with its minutes; the card's lists, jump, dismiss, and empty state; the open chat shows the card above the thread, jumps, dismisses with the read position, and asks nothing when the person was away less than an hour; coming back to an already open chat asks with the read position before the away rows and shows the card, and rows that arrive while the window is unfocused stay unread until it is focused.
- UI audit: `chat-catch-up` (model lines) and `chat-catch-up-structure` (no model).
