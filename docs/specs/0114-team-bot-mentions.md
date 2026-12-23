# 0114. Team thread: mention the receiving bot on bot-to-bot messages

- Status: accepted (with the implementation PR)
- Date: 2026-12-23
- Issue: [#2459](https://github.com/chaeyn/classify/issues/2459)
- Related: spec [0018](0018-bot-first-conversations.md) (bot exchanges and team threads), spec [0027](0027-classify-server.md) (the `exchange` field), spec [0104](0104-composer-team-mentions.md) (mention rendering)

## Problem

In a team thread, a bot-to-bot message from `maru bot message` draws as a bubble under the sending bot. The person can see who spoke but not which bot the message was addressed to. The stored `exchange` already names the two bots, so the thread can show the receiver without changing the message or server data.

## Design

### Recipient mention

The mention is display-derived. In a team thread only (`teamThread === true`), a bubble whose message carries `exchange.bots` with two distinct non-empty bot ids shows one leading line inside `.bubble` above the body: `@Recipient`, rendered through `MentionText` with the existing `.mention-chip` style, the recipient's `--mention-color`, and the existing click behaviour that opens that bot's chat. `.message-addressee` wraps the line using design tokens only.

The recipient is the id in `exchange.bots` other than the sender. The sender comes from the bubble's speaker from the timeline (`speakerAgentId` / `speakerFromItem`), falling back to `message.senderId`, then to the agent id in `provenance.sourceSessionKey`. When the exchange is missing, has fewer or more than two ids, repeats an id, has no sender, the sender is not in the pair, or the recipient is not in the thread's known mention members, the bubble is left exactly as before.

The token comes from `formatMentionToken(recipient, members)` when `tokenizeTeamMentions` resolves that token back to the recipient alone. If it does not, `@<id>` is tried the same way; if neither resolves, no synthetic mention is shown. Raw uncoloured `@text` is never added.

### Suppression

No synthetic mention is added when:

- `tokenizeTeamMentions` already finds an `@` mention of the recipient in `message.text`;
- `message.text`, after leading whitespace and case-insensitive comparison, starts with a plain spelling of the recipient (`displayName`, `name`, or `id`) followed by end of text, `님`, whitespace, comma, or colon. The body stays as sent.

`message.text` is never changed. Copy, copy as Markdown, search, reactions, the message menu, and the stored transcript still use the original text. No server, protocol, storage, bot prompt, unread, or read-mark change is made. No new i18n strings or dependencies are added; the mention text is the bot's `@name`.

### Scope

In scope: team threads, both directions of an exchange, and a message that already names the recipient (no duplicate).

Out of scope: 1:1 chats, worker and subagent threads, person posts, bot answers to the person without `exchange`, `forUser` handoffs, editing the stored text, and changing mention behaviour in the composer or existing body text.

## Test plan

- `teamExchangeMention.test.ts`: both pair orders, sender fallbacks, missing or invalid pairs, unknown sender or recipient, non-team threads, person posts, bot answers, `forUser` handoffs, existing mention and leading-name suppression, name-collision token fallback, and no text mutation.
- `teamExchangeMention.ui.test.tsx`: both directions render a chip inside `.bubble` with `.mention-chip` styling and call `openMention` for the recipient; an existing recipient mention and a leading recipient name add no second mention; person posts, answers without exchange, handoffs, and 1:1 threads add none; body text is unchanged.
- UI audit state `team-bot-mentions` renders fake bot-to-bot messages in both directions plus an existing `@` mention and a leading-name message.
