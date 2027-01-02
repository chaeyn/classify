# 0039. A bot asks for one pick with a choice card

- Status: accepted (with first implementation)
- Milestone: after M2
- Issue: #687
- Related: spec [0027](0027-classify-server.md) (§2.3 turns, `conversation.post`), spec [0037](0037-bot-speaks-first.md) (a turn that ends with no reply row), spec [0028](0028-connectors.md) (connect and draft cards), spec [0042](0042-run-card.md) (a card that runs one maru command)

## Goal

When a bot needs the person to pick one of a few options, it writes a numbered list today, and the person types an answer. That is slow on a phone, the answer is free text the bot has to parse, and nothing marks the question as still open.

A bot posts a **choice card** instead: one question and two to six options, single choice. The person answers with one tap or one key, and the card shows the answer on every client.

## User stories

- My bot asks "하나 골라 주세요" with three options. I tap the second row. The row shows as chosen with Undo for three seconds, then the bot's next turn starts with my pick.
- Keyboard focus is inside the card. I press `B`. That picks the second option the same way.
- I would rather explain. I use Reply on the card, or type in the chat, and send "do both". The card is marked as answered in chat, and the bot reads my words.
- I press Reply on a message next to an open card, then start typing. The card does not answer from my first letter.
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

The card is drawn in place of the bubble (DESIGN.md, Choice card). Horizontal padding inside the card and the left inset of each option row are about half the previous token spacing; the vertical rhythm stays the same.

- Letter keys `A` to `F` answer a card only while keyboard focus is inside that card. The composer never answers a card from a letter key, even when it is empty or has a reply or edit intent. A key never fires while an input method is composing or with a modifier held.
- Picking a row, by click or by a key inside the card, marks it chosen and shows Undo for three seconds before anything is sent. The pending pick and the locked state after sending belong to the chat, keyed by conversation and message id, so a row remount inside the thread keeps them. Undo reopens the card and sends nothing. A double click sends once. Leaving the chat or closing the window inside those three seconds sends nothing and leaves the card open. A server answer that arrives during those three seconds wins and cancels the pending send. The label is sent to the card's own conversation. A keyboard pick moves focus to Undo, and Undo moves it back to the chosen row; neither takes focus from the composer.
- A row ignores a mouse click that was not preceded by pointer movement onto that row, so a click aimed at a Reply button near the card cannot pick a row that moved under the pointer when the thread followed new content.
- An open card has a Reply action in its header. It starts a normal reply to the card in the composer and never picks an option. Reply and Undo share one action slot so the card keeps its height and option row positions when Undo appears.
- Screen readers hear the chosen option and the cancelled answer through the thread's status region.

## Security & approvals

`conversation.post` is already open to a bot turn for its own conversation. A choice card sends nothing outside Maru and needs no approval.

## Test plan

- `apps/server/src/conversations/choice.test.ts`: `maru ask` from a turn posts a card with keys A to C and the plain-text copy, ends the turn with no reply row, a picked row is recorded on a second client, a typed message marks the card answered by text, three open cards answered oldest first or newest first all record their own pick, a late reply to an answered card leaves the other cards open, and two to six options are enforced.
- `apps/desktop/src/renderer/assistant/ChoiceCard.test.tsx`: rows with key badges, the three-second Undo window, Undo reopening the card and sending nothing, one send for a double click with the label and `replyToId`, a pick keeping its chosen row and Undo and sending once to the card's conversation when a running work row before the card finishes and the card remounts inside the undo time, the locked state surviving a remount after sending, a server answer winning during the undo time, no send and an open card when the chat unmounts inside the undo time, keys working only while focus is inside the card and never from the composer after a reply, focus moving to Undo after a keyboard pick and back to the chosen row after Undo without taking focus from the composer, the open card's Reply action starting a normal reply, the answered-by-text state, several open cards that still answer in any order, Korean labels and announcements, and the answered-in-chat state.
- `apps/desktop/src/renderer/assistant/choiceCardReply.layout.test.ts`: in Electron, clicks on the real Reply buttons above and below an open card do not pick an option, including when the thread follows new content and the card moves under the pointer; the card keeps its layout when Undo replaces Reply.
- `npm run ui:audit` states `choice-card-open`, `choice-card-undo` (a picked card during the undo time), `choice-card-picked`, `choice-card-text`, and `choice-card-several` (one picked card above two open ones).

## Open questions

- Should a phone client show the keys at all, or only the rows?
