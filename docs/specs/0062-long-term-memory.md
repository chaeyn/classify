# 0062. Long-term memory: items, capture, recall, and superseded items

- Status: accepted
- Issue: #1485, #1492
- Related: specs [0004](0004-memory-and-profile.md)·[0018](0018-bot-first-conversations.md)·[0020](0020-memory-and-artifacts.md)·[0027](0027-classify-server.md)·[0052](0052-notes-vault.md)·[0055](0055-bot-soul-and-handoff.md), issue #1470 (seats)

## Goal

A bot remembers what the person told it without the person asking, finds it again from any of its chats, and stops carrying items that were replaced. Token use does not go up.

## What was weak

| Area | Before | Weakness |
| --- | --- | --- |
| Saving | The bot edits `memory/facts.md` with its file tools, when it decides to. Only one template says so. | A stated fact or decision is lost when the chat is compacted. |
| Compaction | Old rows fold into one summary of at most 4,096 tokens in a fixed template (spec 0064, #1660). The dropped rows are read for the SOUL only (spec 0055). | Nothing durable is kept from them. |
| Loading | All of `facts.md` goes in the system prompt, cut with `slice(0, cap)`. | Over the cap the oldest lines stay and the newest are dropped. No ranking. |
| Old items | Spec 0004 says an old item is marked superseded. No code did it. | A replaced line is loaded on every turn and can contradict the current one. |
| Team and 1:1 | A seat and `main` share SOUL, profile, and `facts.md` (issue #1470). `history` searched one conversation. | A seat cannot find what the person said in `main`, and the reverse. |
| Search | `history` matched the query as one exact phrase, newest first. | "launch date" did not find "the date of the launch". |
| Evaluation | None. | A change to memory could not be shown to help. |

## Scope

| In | Out |
| --- | --- |
| Items in `facts.md`, `memory/superseded.md` | Moving memory into the database |
| Capture when history is folded, in the call that already runs | A model call per turn or per day for capture |
| Recall attached to the person's message; ranked `history` over the bot's chats and memory | Embeddings, a vector index, a new dependency |
| Facts section that keeps the newest items | Memory shared between different bots |
| A recall test set with a baseline | Judging answers with a model |
| Settings → Memory item list (follow-up PR) | Profile changes (`profile.md` stays as in spec 0004) |

## Design

### Items

`memory/facts.md` stays the store, so the notes vault (spec 0052) and Settings → Memory keep working. Maru reads it as items and never rewrites it only to read it.

- An item is one line that is not blank and not a heading. A list marker (`-`, `*`, `1.`) is not part of the text. Indented lines under a list item belong to that item.
- The date of an item is `(as of YYYY-MM-DD)` at its end, or `[YYYY-MM-DD]` at its start. An item with no date has none; file order then decides which is newer (later is newer).
- An item is superseded when its line has `(superseded` in it or is wholly struck through with `~~`. Spec 0004 asked for this mark; it is now read.
- `memory/superseded.md` holds items Maru retired: `- <text> (as of <date>) (superseded <date>: <the item that replaced it>)`. It is never loaded into the prompt. It is durable and cleanup never removes it.
- Maru writes an item as `- <text> (as of YYYY-MM-DD)` on its own line at the end of the file. A new item whose words are the same as an active item's is not written again.
- Retiring an item removes its line from `facts.md` and appends it to `memory/superseded.md` in one step. Text Maru did not write is otherwise left byte for byte.

### Capture

When compaction folds rows (spec 0027 §1 item 24), the background call that proposes SOUL changes from those rows (spec 0055) also returns lasting facts and decisions. There is no second call.

- The prompt adds up to 12 active items that share words with the dropped rows, numbered, so the model can say which one a new item replaces.
- The answer adds `"memories": [{"text": "...", "replaces": <number or null>}]`, at most 5, each at most 240 characters. The rules of spec 0004 hold: no secrets, no rules that belong in instructions, no other person's data beyond what a task needs.
- Only rows the person wrote and the bot's replies are read, as for the SOUL. A hand-off the bot was not meant to keep (spec 0055) is not read.
- Each memory is stored as an item with today's date. `replaces` retires that item first. Stored text passes the same redaction as stored tool output.
- Capture runs for `main` and for a seat. Both write the one `facts.md` of the bot.
- The bot is also told in one line of its commands text to keep lasting facts in `memory/facts.md` and to edit the old line when one changes. Before, only one template said so.

### Facts section

The Facts section of the system prompt holds active items only.

- Under the cap, the section is the file's text without superseded lines.
- Over the budget, the newest items are kept in file order and the rest are left out. The cut keeps 600 characters fewer than before, which is the room a recall note may use, so the Facts section and a note together never exceed the old cap of 12 000 characters. The cut note keeps its form (`facts: kept N of M characters`). Before, the first characters of the file were kept, which are the oldest.
- The section changes only when the file changes. This matters because the agent wire starts a new session, and sends the whole history again, when the system prompt changes.

### Recall

When the person starts a turn, Maru ranks what the bot knows against the person's message and attaches a short note to that message.

- Sources: active items that did not fit in the Facts section, and messages in the bot's other chats: its `main` and its seats (issue #1470), the person's messages and the bot's replies. Never another bot's chats, a quick chat, a Worker transcript, a hidden hand-off row, or a superseded item.
- Ranking is lexical (BM25) over words, and over pairs of characters for Korean, Chinese, and Japanese text. A newer source wins a tie. No model is called.
- A note is written only for a strong match: the source has at least two of the message's informative terms and at least half of them. Question words, common English words, and Korean particles are not informative. Most turns get no note.
- The note has at most 3 lines and 600 characters. Each line names its source and date: `(1:1 chat, 2026-12-01)`, `(team Alpha, 2026-12-02)`, `(memory, as of 2026-11-02)`.
- The note is computed once, stored on the person's message row (`recall` in the row's data), and replayed with it. It is never recomputed, so the prompt prefix stays the same on later turns and the agent session is reused. It is not shown in the app.
- A routine, hook, Worker, bot-to-bot, or retry turn gets no note.

This is how a team chat and a 1:1 chat share memory beyond `facts.md`: each seat keeps its own messages, and the bot is reminded in one of what was said in the other. Spec 0018 says a chat learns from another only through memory; recall is that memory.

### `history`

The `history` tool searches the same sources with the same ranking, plus this conversation and `memory/superseded.md`.

- A match no longer needs the words as one phrase. Results are ordered by score, then newest.
- A line from this conversation keeps its form (`<seq> <kind> <text>`). A line from elsewhere starts with its source: `[1:1 chat 2026-12-01]`, `[team Alpha 2026-12-02]`, `[memory]`, `[superseded]`.
- The limit, the clip of 500 characters per line, and redaction are unchanged. A quick chat still searches from the bot's `main`.

### Token use

| Part | Change |
| --- | --- |
| Model calls | None added. Capture rides on the existing background call, which gains at most 12 item lines of input and 5 short items of output. |
| Tools | None added. `history` keeps its name and parameters. |
| Facts section | Smaller when the file has superseded lines. When it is cut, 600 characters fewer than before. |
| Recall note | At most 600 characters (about 150 to 300 in the test set), only on a strong match, stored with the message. It replaces a `history` call, which costs a whole extra model step. This is the one place a turn can carry more text than before. |
| Commands text | One line added (about 40 tokens) in the system prompt. |

The test set prints the characters of memory per turn for the old and the new loading.

### Settings → Memory (#1492)

When the **Facts** type is chosen in Settings → Memory, the panel reads `memory/facts.md` and `memory/superseded.md` through `bot.files.*` (`expectedHash` / `baseModifiedAt` on every write) using the item rules above. No new protocol method is added.

- **Facts card:** lists active items from `memory/facts.md` in file order, showing each item's text and "as of" date when present. When active text exceeds the 12 000-character Facts cap, items left out by the 11 400-character selection (`12 000 - 600` recall room) carry a quiet **Not in Facts** mark and a summary note explains that they stay recalled on demand.
- **Per-item edit:** **Edit** opens an inline form for that item's text and optional `YYYY-MM-DD` date, replacing only that item's lines in `memory/facts.md` and leaving the rest byte for byte.
- **Per-item retire:** **Retire** removes the item's lines from `memory/facts.md` and appends `- <text> (as of <date>) (superseded <today>)` to `memory/superseded.md`. Writes check `baseModifiedAt` on `memory/facts.md` first and then `memory/superseded.md`; if the second write conflicts or fails, `memory/facts.md` is rolled back, both files reload, and a conflict alert appears.
- **Whole-file editor:** **Edit file** (or **View file** when read-only) keeps the existing raw Markdown preview/editor modal for `memory/facts.md`, alongside Refresh, Export, and Delete all.
- **Superseded card:** lists items from `memory/superseded.md` together with any inline-superseded lines in `memory/facts.md`, showing each item's text, "as of" date, superseded date, and the item that replaced it when present. **Restore** moves a retired item back into `memory/facts.md` (without duplicating an active item with the same normalized words) and removes it from `memory/superseded.md` (or unmarks an inline-superseded line in `memory/facts.md`); if the second write conflicts or fails, the first write is rolled back, both files reload, and a conflict alert appears. `memory/superseded.md` has a **View file** action and no Delete all button because it is durable.
- DESIGN.md describes the item list and `npm run ui:audit` covers the active item list, inline edit, over-budget items, the superseded list, and empty memory in light and dark themes and in English and Korean.

## Evaluation

`apps/server/src/memory/eval/` holds a recall test set of synthetic cases (English and Korean) and a baseline that reproduces the old loading and the old `history`. `npm run eval:memory` prints both, and the same run is a test in `npm run check`.

| Measure | Meaning |
| --- | --- |
| In context | The answer is in what the model is given with no tool call: the Facts section, the recall note, and the live rows. |
| Found by `history` | The answer is in the first 5 results for the case's keywords. |
| Stale | A replaced value is in the context. Lower is better. |
| Wrong note | A recall note on a question nothing stored answers. Lower is better. |
| Memory characters | Facts section plus recall note, mean and largest. |

Cases whose memory was captured use a scripted answer for the background model. They show that a captured item is stored, retires the old one, and is found. They do not measure how well a model extracts.

## Security and approvals

- Memory stays in the primary's data folder. Recall and `history` read only the bot's own chats and files.
- Captured and recalled text is redacted like stored tool output. The capture prompt forbids secrets and other people's data.
- Capture and retiring write inside `memory/` only. Nothing is deleted: a retired item is kept in `memory/superseded.md`.

## Test plan

- Items: parsing, dates, superseded marks, add without duplicates, retire, byte-for-byte text elsewhere.
- Facts section: superseded lines left out; newest kept over the cap; the cut note.
- Recall: found from a seat for a `main` message and the reverse; no note for a weak match, another bot, a quick chat, or a non-user turn; stored once and replayed unchanged.
- `history`: words apart, Korean text, other chats labelled, another bot's chat never returned.
- Capture: one background call returns SOUL proposals and memories; `replaces` retires; a malformed answer stores nothing.
- The test set runs in `npm run check` with floors on each measure.

## Open questions

1. Capture happens only when history is folded. A daily pass over the day's rows would catch more and costs a model call per bot per day; it stays out until the owner accepts that cost.
2. Whether a seat should also be reminded of other members' messages in the same team (spec 0018 open question 5).
