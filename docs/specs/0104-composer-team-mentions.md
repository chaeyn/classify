# 0104. Composer: mention a team with `#`

- Status: accepted (with the implementation PR)
- Date: 2026-12-17
- Issue: #2207
- Related: spec [0018](0018-bot-first-conversations.md) (team chat), spec [0064](0064-team-chat-routing.md) (team routing), spec [0027](0027-classify-server.md) (Maru Server conversations)

## Goal

In a 1:1 or team chat, typing `#` opens a picker of teams, inserts a team mention, renders it as a chip in the composer and the sent message, and delivers the message to that team's conversation the same way posting in that team chat does.

## Scope

| In | Out |
| --- | --- |
| `#` team picker in the 1:1 and team composers, filtered by team name | `#` picker for bots or channels outside Maru |
| Inserted token `#Team Name`, one editing unit like `@` mentions | Editing a sent message to move it to another team |
| Team chip rendering in the composer and sent bubbles; click opens the team | Server-side cross-posting into a second conversation |
| Routing a normal send to the mentioned team's conversation and opening that team chat | Multiple teams in one message beyond the first `#` token |
| Korean IME composition safe while typing, filtering, and deleting | Changing `@` bot mention behavior |

## Design

### Trigger and token

`findMentionTrigger` returns the marker (`@` or `#`), the target kind (`agent` or `team`), and the query. `#` uses the same word-boundary, no-leading-space, quoted-line, and active-selection rules as `@`. An issue number such as `#2207` or a Markdown heading `# Title` never matches a team because no team name matches or the space after `#` rejects it.

`formatTeamMentionToken` inserts `#Display Name` for the team's readable display name (falling back to its name, then its id). Two teams that share a name fall back to `#id` when the id is a readable slug, like bot mentions do. The picker inserts the token followed by a space. The completed token is one editing unit for Backspace, Delete, selection widening, arrow keys, word keys, and command-left/right, through `mentionRanges` and `tokenizeTeamMentions`.

### Picker and rendering

`MentionPicker` accepts a target kind. The team picker uses the same listbox, keyboard navigation, active descendant, click-to-pick, Esc dismissal, and one-line ellipsized option layout as the bot picker. Each team option shows a `#` mark and the team's display name, never an id or handle. The picker lists the teams from `BotTeam` records, so server teams and local legacy teams work alike.

`tokenizeTeamMentions` recognises `#Team Name` (and keeps `@Team Name` for existing text) as a team mention with `target: 'team'`, while `@` bot mentions still win a name tie with a team. `MentionText` renders both forms as `.mention-chip` with `data-team-id`, using `--accent-text`; the composer mirror keeps one text run and colours the token through a CSS Custom Highlight range with the same fallback (`.mention-ink` spans only when Custom Highlight is unavailable), so its line breaks match the textarea and the caret stays on the rendered text.

### Routing

A normal send whose first `#Team` token names another team posts the message to that team's conversation (`store.send` with the team's session key, which main sends as `conversation.send` to the team conversation). The app switches to that team chat so the outbox and the team's reply are visible. A `#Team` token naming the current team sends in place. An edit stays in the current conversation. A reply to a message in another conversation drops the reply link when the send is routed to a team. No server cross-post is added; the message lives in the team conversation exactly as if posted there.

## Security and privacy

No new protocol method, field, permission, approval, or storage key. Team names are already visible in the sidebar. The desktop keeps a team's name and id only for routing and display; no token is sent to another device or service.

## Test plan

- Desktop unit: `findMentionTrigger` for `#` boundaries and mixed `@`/`#`; `formatTeamMentionToken` with collisions and UUIDs; `tokenizeTeamMentions` for `#Team`, bots winning `@` ties, issue numbers, headings, quotes, Korean text and particles; mention deletion and caret stepping over `#Team`; `findTeamMention` picks the first `#` team only.
- Desktop UI: `#` opens the team picker in 1:1 and team composers, filters, inserts `#Team Name` and a trailing space with Enter/Tab/click without sending, Esc closes for that `#`, the composer highlights the token, Korean IME composition does not break it, and a sent `#Team` renders as a clickable team chip.
- Routing: a send in a 1:1 chat with `#Team` calls the server-assistant send with the team's session key and opens the team chat; a send in a team chat can route to another team; editing does not route; a reply routed to another team drops the reply link.
- Server delivery: resolving a `#Team` mention from the roster and sending to its team session key delivers `conversation.send` to the team conversation on the fake Maru Server.
- `npm run check`.
