# 0039. A bot asks for one pick with a choice card

- Status: accepted (with first implementation)
- Milestone: after M2
- Issue: #687
- Related: spec [0027](0027-classify-server.md) (§2.3 turns, `conversation.post`), spec [0037](0037-bot-speaks-first.md) (a turn that ends with no reply row), spec [0028](0028-connectors.md) (connect and draft cards), spec [0042](0042-run-card.md) (a card that runs one maru command)

## Goal

When a bot needs the person to pick one of a few options, it writes a numbered list today, and the person types an answer. That is slow on a phone, the answer is free text the bot has to parse, and nothing marks the question as still open.

A bot posts a **choice card** instead: one question and two to six options, single choice. The person answers with one tap or one key, and the card shows the answer on every client.

## User stories

- My bot asks "하나 골라 주세요" with three options. I tap the second row. The card locks with that row checked, and the bot's next turn starts with my pick.
- The composer is empty and focused. I press `B`. That answers the card the same way.
- I would rather explain. I type "do both" and send it. The card is marked as answered in chat, and the bot reads my words.
- A client that does not draw choice cards shows the question and the options as text.

## Scope / non-goals

| In | Out |
| --- | --- |
| `maru ask`, the `choice` field on an assistant message, the answer stored on the card | More than one pick, free-text fields, or a submit button |
| The desktop card, keys A to F, the answered-by-text state | A choice card from the desktop or from a routine card's buttons |
| The plain-text copy in `text` | Changing an answer after it is given |

## Design

### Data

An assistant message may carry `choice`:

```ts
choice: {
  question: string            // 1 to 500 characters
  options: { key: "A" | … | "F"; label: string; description?: string }[]  // 2 to 6
  answer?: { by: "option"; key } | { by: "text" }
}
```

A label is 1 to 80 characters and a description 1 to 200 characters on one line. The server gives the keys A, B, C, … in the order the bot named the options. The row is stored like any assistant message, with `post: "reply"`, and its `text` is a plain-text copy:

```text
하나 골라 주세요

A. Merge
B. Wait — until CI is green
C. Close
```

Anything that reads only `text` shows that copy: the model context of the next turn, previews, notifications, and `maru conversation read`. A desktop build from before this spec refuses a frame with the new field, like every protocol change, and needs the update that draws the card.

### Asking

`maru ask [--option <label>[=<description>]]… <question>` runs inside a turn. It calls `conversation.post` with `post: "ask"` and `choice: { question, options[{ label, description? }] }`. The CLI refuses fewer than two or more than six options (`maru ask takes 2 to 6 options, got 1`), an empty or repeated label, and a label over 80 characters, before anything is posted. The method checks the same bounds.

The server stores the card, marks it unread, raises a reply notice, and ends the turn as `done`, like `maru send --quiet` ends a quiet routine run: the card is the turn's reply, so no reply row follows, and the engine stops. The bot's skill text and the per-turn command list tell it to use `maru ask` instead of a numbered list when a reply needs one pick, and to write nothing after it. In a routine run the card is the run's output.

### Answering

The answer is an ordinary `conversation.send`, so it starts the bot's next turn like any message.

- **Pick a row.** The client sends the option's label with `replyTo` set to the card. The server sees a reply to the card whose text is one of its labels and stores `answer: { by: "option", key }`.
- **Reply to a card.** A reply to a card touches only that card. Other text stores `answer: { by: "text" }` on it, and a reply to a card that already has an answer changes nothing. Every other open card stays open, so several open cards can be answered in any order (#1163).
- **Type instead.** Any other message in the conversation stores `answer: { by: "text" }` on every open card there.

The server writes the answer in the same transaction as the message and sends a `message` event for the card, so every client locks it. A card with an answer never changes again.

### Desktop

The card is drawn in place of the bubble (DESIGN.md, Choice card). Horizontal padding inside the card and the left inset of each option row are about half the previous token spacing; the vertical rhythm stays the same. Pressing a row, or its key while the composer is empty and focused, sends the answer. Only the newest open card listens for keys, and a key never fires while an input method is composing or with a modifier held. The row locks before the server answers, so a double click sends once.

## Security & approvals

`conversation.post` is already open to a bot turn for its own conversation. A choice card sends nothing outside Maru and needs no approval.

## Test plan

- `apps/server/src/conversations/choice.test.ts`: `maru ask` from a turn posts a card with keys A to C and the plain-text copy, ends the turn with no reply row, a picked row is recorded on a second client, a typed message marks the card answered by text, three open cards answered oldest first or newest first all record their own pick, a late reply to an answered card leaves the other cards open, and two to six options are enforced.
- `apps/desktop/src/renderer/assistant/ChoiceCard.test.tsx`: rows with key badges, one send for a double click with the label and `replyToId`, a key from an empty composer, the answered-by-text state, and a second open card that still answers after the first one is picked.
- `npm run ui:audit` states `choice-card-open`, `choice-card-picked`, `choice-card-text`, and `choice-card-several` (one picked card above two open ones).

## Open questions

- Should a phone client show the keys at all, or only the rows?
