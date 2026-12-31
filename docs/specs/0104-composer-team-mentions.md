# 0104. Composer: mention a team with `#`

- Status: accepted (with the implementation PR)
- Date: 2026-12-17
- Issue: #2207
- Related: spec [0018](0018-bot-first-conversations.md) (team chat), spec [0064](0064-team-chat-routing.md) (team routing), spec [0027](0027-classify-server.md) (Maru Server conversations)

## Goal

In a 1:1 or team chat, typing `#` opens a picker of teams, inserts a team mention, renders it as a chip in the composer and the sent message, and keeps the mention as a reference in the current conversation when sent.

## Scope

| In | Out |
| --- | --- |
| `#` team picker in the 1:1 and team composers, filtered by team name | `#` picker for bots or channels outside Maru |
| Inserted token `#Team Name`, one editing unit like `@` mentions | Editing a sent message to move it to another team |
| Team chip rendering in the composer and sent bubbles; click opens the team | Switching conversations or cross-posting when a `#` team token is sent |
| Reference-only `#Team` mentions that send in the current conversation | Server-side cross-posting into a second conversation |
| Korean IME composition safe while typing, filtering, and deleting | Multiple teams in one message beyond the first `#` token |
| Sidebar-style team avatar tile in the `#` picker | Changing `@` bot mention behavior |

## Design

### Trigger and token

`findMentionTrigger` returns the marker (`@` or `#`), the target kind (`agent` or `team`), and the query. `#` uses the same word-boundary, no-leading-space, quoted-line, and active-selection rules as `@`. An issue number such as `#2207` or a Markdown heading `# Title` never matches a team because no team name matches or the space after `#` rejects it.

`formatTeamMentionToken` inserts `#Display Name` for the team's readable display name (falling back to its name, then its id). Two teams that share a name fall back to `#id` when the id is a readable slug, like bot mentions do. The picker inserts the token followed by a space. The completed token is one editing unit for Backspace, Delete, selection widening, arrow keys, word keys, and command-left/right, through `mentionRanges` and `tokenizeTeamMentions`.

### Picker and rendering

`MentionPicker` accepts a target kind. The team picker uses the same listbox, keyboard navigation, active descendant, click-to-pick, Esc dismissal, and one-line ellipsized option layout as the bot picker. Each team option shows the team's display name, never an id or handle, beside a compact sidebar-style team avatar tile (`TeamAvatarTile`) built from the team's members. The tile fits the composer row at `--size-avatar-sm` for one, two, three, four, and five or more members, with a ring matching the option background on both idle and highlighted rows; a team option without members falls back to the `#` mark. The picker lists the teams from `BotTeam` records, so server teams and local legacy teams work alike.

`tokenizeTeamMentions` recognises `#Team Name` (and keeps `@Team Name` for existing text) as a team mention with `target: 'team'`, while `@` bot mentions still win a name tie with a team. `MentionText` renders both forms as `.mention-chip` with `data-team-id`, using `--accent-text`; the composer mirror keeps one text run and colours the token through a CSS Custom Highlight range with the same fallback (`.mention-ink` spans only when Custom Highlight is unavailable), so its line breaks match the textarea and the caret stays on the rendered text.

### Sending and references

A message that contains `#Team` is a reference, not a redirect. A normal send from a 1:1 chat or from a team chat always stays in the current conversation: `store.send` is called with no session-key override, so the message goes to the current session key with its reply link and comments intact, and the active view never switches to the mentioned team. An edit stays in the current conversation too. Clicking a sent `#Team` chip still opens that team's chat, the same path as the sidebar.

## Security and privacy

No new protocol method, field, permission, approval, or storage key. Team names are already visible in the sidebar. The desktop keeps a team's name, id, and member names only for display; no token is sent to another device or service.

## Test plan

- Desktop unit: `findMentionTrigger` for `#` boundaries and mixed `@`/`#`; `formatTeamMentionToken` with collisions and UUIDs; `tokenizeTeamMentions` for `#Team`, bots winning `@` ties, issue numbers, headings, quotes, Korean text and particles; mention deletion and caret stepping over `#Team`; `findTeamMention` picks the first `#` team only.
- Desktop UI: `#` opens the team picker in 1:1 and team composers, renders `TeamAvatarTile` with the team's members (falling back to the `#` mark when members are missing) and keeps compact picker ring and size rules; filters, inserts `#Team Name` and a trailing space with Enter/Tab/click without sending, Esc closes for that `#`, the composer highlights the token, Korean IME composition does not break it, and a sent `#Team` renders as a clickable team chip.
- Sending: a send in a 1:1 chat or a team chat with `#Team` calls the server-assistant send with the current session key, keeps the reply link and comments, and does not switch views; editing does not switch views either.
- Server delivery: resolving a `#Team` mention from the roster and sending to its team session key delivers `conversation.send` to the team conversation on the fake Maru Server.
- `npm run check`.
