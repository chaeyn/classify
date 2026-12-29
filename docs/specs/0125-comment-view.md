# 0125. Comment view: attach quoted message text with comments to a message

- Status: proposed (pending review)
- Date: 2026-12-29
- Issues: [#2604](https://github.com/chaeyn/classify/issues/2604) (server, protocol, routing), [#2605](https://github.com/chaeyn/classify/issues/2605) (desktop)
- Related: spec [0112](0112-chat-find.md) (chat find and CSS highlights), spec [0104](0104-composer-team-mentions.md), spec [0105](0105-team-routing-work-context.md), spec [0112](0112-command-workers.md)

## Problem

When a person wants to ask about one part of a chat message or ask for that part to be rewritten, they have to quote the whole message with Reply or copy text into their own prompt by hand. Selecting a passage in a long reply and commenting on it takes several steps, and after sending, the person loses the link back to the exact part they meant.

A desktop-only markdown merge would not survive another client, an edit, a team seat, or a future mobile reader. The quote, its comment, and the link back to the source message need to live in the protocol message so every surface can carry and read them.

## Goal

Let a person select text inside a chat message bubble, save a short inline comment for that selection, and attach the pair to the composer like a file attachment. The person can attach several selections from one or more messages, add their own message text, and send. The sent user message keeps the quote and comment chips; clicking a chip jumps to the source message, flashes it, and briefly highlights the quoted passage. Team chat routes the post using the source authors, and each seat sees the resolved quotes and comments in its prompt.

## Scope and non-goals

In scope:

- Protocol field `comments` for message text selections on `conversation.send`, `conversation.edit`, and `message.user`, plus feature key `message-comments`.
- Server validation, storage, edit behavior, model prompt serialization, conversation previews, and team chat routing and seat delivery.
- Desktop selection popover, composer chips and draft persistence, sent bubble chips, jump to source with quote highlight, and edit message comments.
- Compatibility with old clients, old servers, and clients that do not render comments yet.

Out of scope:

- Mobile comment UI rendering (the protocol is ready; a follow-up mobile issue can add read-only chips and jump when mobile has the loaded message). Today mobile ignores the field and still shows message text and attachments.
- CLI flags for comments (no `classify send` change is needed, and no new RPC method is added).
- Comments on bot or system messages, and comments in the message queue card (a queued message keeps its comments in stored data and the model sees them when the turn runs; the queue list still shows text only).
- Editing attachments from the desktop edit flow; only comment chips are editable there.
- Global search inside comments.

## Design

### Protocol

Add near `attachment` in `packages/protocol/src/model.ts`:

```ts
export const MESSAGE_COMMENTS_MAX = 20;
export const COMMENT_QUOTE_MAX = 1000;
export const COMMENT_TEXT_MAX = 1000;

// Client input on conversation.send and conversation.edit.
export const commentInput = object(
  { source: id, quote: string({ min: 1, max: COMMENT_QUOTE_MAX }) },
  { comment: string({ min: 1, max: COMMENT_TEXT_MAX }), occurrence: count },
);

// Stored and returned on message.user; author is server-filled.
export const messageComment = object(
  { source: id, quote: string({ min: 1, max: COMMENT_QUOTE_MAX }) },
  { comment: string({ min: 1, max: COMMENT_TEXT_MAX }), occurrence: count, author: label },
);
```

Why a separate field instead of adding entries to `attachments`:

- `attachment` is bound to a media row (`media`, `name`, `type`, `size`) and `bindAttachments` rejects anything without matching stored media. A quote comment has no media and must not create one.
- Old clients and mobile already render `attachments` as files; putting comments there would show broken file rows or fail attachment validation on old servers.
- `comments` can be optional and independently gated by a feature key, so a new desktop never sends it to an old server.

Field meaning:

- `source`: id of the source message in the same conversation. In a team conversation it may also be a message in a seat conversation of that team (`conversations.kind = 'seat'` and `team_id = teamId`), because the team thread merges member seat replies. The source must be an existing `user` or `assistant` message with text. A replaced source is accepted while it exists; the jump is simply disabled when the message is no longer in the loaded thread.
- `quote`: the selected text, trimmed, 1 to 1000 characters. The server does not require it to be a literal substring of the stored markdown; rendered bubble text can differ from raw markdown (for example around emphasis or code). It is display and prompt text, and the jump highlight query.
- `comment`: optional inline comment, trimmed, 1 to 1000 characters. An empty or whitespace-only comment is omitted and is not sent as an empty string.
- `occurrence`: optional zero-based index of this quote among its exact matches in the rendered source bubble text, used to pick the repeated occurrence for highlight and jump. Defaults to 0. It is a hint: if no match is found at that index, the client falls back to the first match or only flashes the message.
- `author`: response-only snapshot of the source sender's display name set by the server at send time; absent when the source was written by the person (a message whose author is not a bot). It lets prompts and unloaded clients name the source; clients cannot set it (the server ignores a client-supplied value and resolves it from the source row).

Rule for an empty body on input: `text` may be empty when at least one comment has a non-empty `comment`. If `text` is empty, at least one comment must carry comment text; a quote-only attachment with no body is rejected (`invalid_params`). If `text` is non-empty, comments may all have empty comments (quote-only selections).

`replyTo` and `comments` may coexist: `replyTo` stays the single formal reply target and `comments` carries zero or more marked selections. They do not share limits.

Wire changes:

- `packages/protocol/src/features.ts`: `export const MESSAGE_COMMENTS_FEATURE = "message-comments";`
- Advertise it in the hello `features` list in `apps/server/src/protocol/dispatch.ts`.
- `conversation.send` params: add optional `comments: array(commentInput, { max: MESSAGE_COMMENTS_MAX })`.
- `conversation.edit` params: add optional `comments: array(commentInput, { max: MESSAGE_COMMENTS_MAX })`.
- `message.user`: add optional `comments: array(messageComment, { max: MESSAGE_COMMENTS_MAX })`. The server omits the field when empty, like `replyTo`.
- `teamRouteLogContext` in `packages/protocol/src/model.ts`: add optional `comments: array(object({ author: nullable(label), authorName: nullable(label), quote: string({ max: 1000 }), comment: string({ max: 1000 }) }), { max: MESSAGE_COMMENTS_MAX })` so routing inspections show what the router saw. Old clients ignore it.

### Server

Create a small shared module `apps/server/src/conversations/comments.ts` with validation, author resolution, and prompt rendering.

- `resolveComments(db, conversationId, inputs, options)` validates and normalizes client input before anything is stored. It trims `quote` and `comment`, drops an empty comment, checks the 20 item and 1000 character limits (schema already caps them), checks the empty-body rule with `text`, and looks up each `source` row.
  - Main conversation: the source row's `conversation_id` must equal `conversationId`.
  - Team conversation: the source row must be in the team conversation or in a seat whose `conversations.team_id` is that team.
  - The source kind must be `user` or `assistant`. Missing source or wrong conversation returns `not_found`; other violations return `invalid_params`. Validation runs inside the send/edit transaction before the message or turn is inserted, so a bad comment stores nothing.
  - When the source row has a non-null `author_bot_id`, resolve the bot name and store it as `author`; otherwise omit `author` (the person wrote it). Store only validated `messageComment` objects in `messages.data.comments`.
- `messages.ts`:
  - Add `commentsOf(value)` next to `attachmentsOf`, reading valid stored comment entries and skipping malformed ones like `attachmentsOf` does.
  - In `toMessage` for `kind: "user"`, add `comments` when non-empty.
  - `conversation.send` and `conversation.edit` both go through `resolveComments`; `conversation.send` stores the resolved array in the message data.
- `conversations/edit.ts` (`editMessage`) and `loop/engine.ts` (`editConversation`):
  - `comments` omitted on edit: keep existing stored comments (so an old desktop that edits text only never wipes comments).
  - `comments` provided (including an empty array): replace stored comments; an empty array removes the field.
  - Validate with the same rules before editing; an edit that leaves both text and all comments empty is rejected as `invalid_params`.
  - Attachments keep their current behavior; when both `attachments` and `comments` are provided, update both in the kept data, preserving `replyTo` and other fields.
- `loop/engine.ts` send paths:
  - Non-team conversation: resolved comments go into the user message data and nowhere else.
  - Team conversation: the validated comments are stored on the person-visible team post row (`storeTeamPost`, or the `leaderInTeam` `storeUserSend` delivery whose message id is the post id). Seat delivery copies never store `comments`; their prompt text carries the rendered comment block inline (see below). This keeps the original source ids on the team post for jump, and avoids broken source ids inside a seat conversation.
- `loop/context.ts`:
  - When a user message has `comments`, add a marked-selections block before the person's body, after the existing `replyTo` quote block. Use the stored `author` snapshot: `From Ada:` for a bot source, `From the person:` when `author` is absent.
  - Exact shape (fake example):

    ```text
    The person marked parts of earlier messages:
    1. From Ada:
       > The weekly report goes out at 09:00.
       Comment: move this to 10:00?
    2. From the person:
       > keep the current retry count
       Comment: actually raise it to five

    Please update both.
    ```

  - Quote lines are blockquoted (`>` prefix, empty lines as `>`). A comment line is emitted only when the comment is non-empty. Entries are numbered in the order the client sent them.
  - When `text` is empty (comment-only message), omit the body and add `The person did not write a separate message; the marked comments above are the request.` after the block.
  - `replyTo` serialization is unchanged when there are no comments. When both exist, `Replying to ...` stays first, then the marked-selections block, then the body.
- Previews and catch-up:
  - `apps/server/src/bots/bots.ts` newest preview and `apps/server/src/conversations/catch-up.ts` line text fall back to the first non-empty comment or quote excerpt when `text` is empty, so a comment-only send does not produce a blank row in lists for clients that do not render comments.

### Team routing and seat delivery

Extend `apps/server/src/conversations/teams.ts`:

- `teamPostFacts(db, teamId, body, replyTo, comments = [])` resolves comments with the same team-aware validation and exposes them on `TeamPostFacts` as `comments` (with `author` snapshots) and `commentMembers` (distinct member bots whose messages were selected, each with `{ botId, inSeat }`). Missing source is `not_found` before routing starts, matching `replyTo`.
- `rulesRoles` and the route's addressed set (`finish`, `planFor`) treat member bots referenced by comments like the single `replyTo` author today: distinct referenced member bots plus explicit `@` mentions become `answer` roles; when only a person's own message or no member is referenced, the existing named/leader fallback applies. Explicit mentions still win over old quoted state as before.
- Every seat delivery that receives a turn gets the existing `replyTo` quote block (when not kept as an id), then the rendered comment block inline in its text with resolved author names, quotes, and comments, then the body. The seat delivery keeps `replyTo` only for the existing own-message-in-my-seat case; it does not receive a `comments` field. Passive read copies also carry the inline block so a leader that reads the post sees the same content.
- Plan inputs: all places that build a team prompt from post text (`planAnswererInput`, `stepDelivery`, `planStepInput`, `planReportInput`, and the blocked-step question) use the post text with the rendered comment block so the answerer, workers, and report see the marked selections. Use a helper that reads stored comments from the post row and formats them with the batched author snapshot; it does not need a second source lookup.

Extend `apps/server/src/conversations/team-route.ts`:

- `TeamRouteInput` gains `comments: readonly RouteComment[]` where each entry has the source member bot id (or null), author display name (or null), quote, and comment. `routeInput` fills it from `TeamPostFacts`, clipping long text the same way `quotedText` is clipped for prompts.
- Both routing backends see the comments: the leader prompt adds a marked comments section with author, quote, and comment; the Jev state includes them. When `post` is empty (comment-only send), the routing heuristics use the comment text as the ask instead of seeing an empty string.
- `logContext` writes the clipped comments to the new optional `teamRouteLogContext.comments` field.
- `quotedState` stays for `replyTo`; comments are a separate list so both can appear in the same post.

### Desktop UI

This section is the requirement for the desktop issue. All UI strings are en/ko; all tests use synthetic quotes only.

Selection popover:

- In personal and team chat, dragging a non-empty text selection inside a message body (`.bubble`, excluding buttons, the actions row, and the attachment area `.attachment-list` / `.attachment-card`) opens a small popover anchored just below the selection rect. A selection that spans more than one message bubble is ignored.
- If there is not enough space below, place the popover above the selection; clamp it inside the viewport horizontally and vertically. It contains only one input and a Save button.
- Focus the input on open. Save on Enter or Save click; Enter must not save while a Korean/Japanese IME composition is active (`event.isComposing` and keyCode 229 guard). Escape and an outside pointer click close the popover without adding a chip.
- Do not intercept native copy (`Cmd+C` / `Ctrl+C`) or the browser context menu anywhere in the bubble. Copying while the popover is open still copies the selection.
- Labels: the saved chip can be previewed while typing; the popover accepts an empty comment (a quote-only selection is valid when the composer already has body text). The input caps at 1000 characters; a selection longer than 1000 characters disables Save and shows a short hint to select a shorter part. When 20 comment chips are already attached, Save is disabled with the limit hint.
- Hide the popover and comment affordances when the server does not advertise `message-comments`; never send `comments` to an old server. Check the feature with `useServerFeature(MESSAGE_COMMENTS_FEATURE)` and also guard the main-process call.

Saving and composer chips:

- Saving extracts the selected text (trimmed), its source message id (from the bubble's `data-message-id`), the sender display name if known, and the occurrence index: count exact matches of the quote before the selection inside the bubble text, using the same text collection the highlight uses. It adds `{ source, quote, comment?, occurrence }` to the composer's comment list.
- When an identical selection (same `source`, `quote`, and `occurrence`) is already attached, Save updates that chip's comment instead of adding a duplicate.
- Show comment chips in the composer bar next to file attachments, in the same wrapping area and with the same draft lifecycle. Each chip shows a short quote excerpt and the comment (or a quote-only marker). Clicking the chip opens its inline editor with the same input and Save/Cancel rules; a separate reveal button jumps to the source message and highlights the quote; a remove button deletes the chip.
- Store comment chips in a `composerComments` store keyed by `draftKey` alongside `composerAttachments`, so switching conversations and back restores both files and comments. Clear comments on send like files. When the composer is in edit mode, initialize comment chips from the message's existing comments and send the edited array with `conversation.edit`; sending an empty array removes all comments, while leaving them untouched preserves them.
- Send is allowed with empty composer text when file attachments exist or at least one comment chip has non-empty comment text. Ready condition mirrors file uploads: files still uploading block send.

Sent bubble and jump:

- A sent user bubble shows its comment chips next to the reply quote and above the bubble attachments/content. Each chip shows the source sender (from the loaded source message or the `author` snapshot), a quote excerpt, and the comment.
- Clicking a chip calls `thread.jumpTo(source)` (scroll, flash, active message). When the source is already loaded (`LoadedContext`), also highlight the quoted span briefly:
  - Reuse the text-node walker and skip rules from `chatFindHighlight.ts` (skip buttons, scripts, styles, `.attachment-list`, `.attachment-card`, `aria-hidden`). Search the rendered text for the exact `quote`; pick match number `occurrence`, falling back to the first match, then to the case-insensitive first match. If the quote spans multiple text nodes, build one Range over them.
  - Register a separate CSS highlight name (for example `chat-comment-quote-<owner>`) with the same registry pattern and a dedicated `--comment-quote-highlight-bg` variable. Never replace `chat-find-*` highlights. Clear the comment highlight after about 2 seconds, on the next jump, and on unmount. When `CSS.highlights` or `Highlight` is unavailable, or no range matches, keep the flash only.
  - If the source is not loaded, the chip is disabled with the same affordance as `ReplyQuote` (`LoadedContext` false, "earlier message" behavior). For team chat, source ids come from the merged team thread (team messages and member seat replies); `jumpTo` and `LoadedContext` must work for those merged rows.
- Keep `data-message-id` and flash behavior unchanged; highlight work runs after the message is mounted in the DOM (retry on animation frame or wait for commit when the jump pages in an older window).

Desktop main and shared types:

- `apps/desktop/src/shared/assistant.ts`: add `CommentRef` (`source`, `quote`, `comment?`, `occurrence`, `sender`) and optional `comments` on `Message`; add comments to `SendInput`.
- `apps/desktop/src/main/server/assistant.ts`: map server `message.user.comments` into `Message.comments`, resolving sender from the last message or the stored `author` snapshot. Pass `comments` to `conversation.send` and `conversation.edit` only when the connected server advertises the feature. Edit currently refuses changing files; it must send comments even when files are unchanged, and must not send `comments` when the feature is missing.
- Fake server and fixtures: support `message-comments` in features, store and return comments, validate source ids in the same conversation, and add synthetic comment fixtures for personal and team chat.

### Compatibility and clients that do not render comments

- Old desktop and mobile parse server frames in open-fields mode, so unknown `comments` on `message.user` is ignored and text, attachments, and `replyTo` render as today.
- Old clients never send `comments`; old servers reject unknown params fields, so the desktop feature gate is required before sending. When the feature is missing, the selection popover and comment UI stay hidden and nothing is sent.
- A text-only edit from an old desktop preserves stored comments because `comments` is omitted on the wire.
- A comment-only message (empty `text`) shows an empty body on old clients until mobile adds comment rendering. Server preview and catch-up fall back to the comment text so lists stay readable. Mobile read-only chips and jump are a follow-up and need no protocol change.

### Security and approvals

- Comments are user content stored in the existing message row and sent to the same model in the same turn; there is no new file access, network call, connector, or approval type.
- Source validation restricts ids to the same conversation (or team seats for team chat) and kinds to user or assistant; arbitrary ids do not pass validation. Limits (20 items, 1000 characters per quote and comment) bound storage and prompt size.
- The feature is gated by a server feature key for wire compatibility, not as an access-control boundary. No token, personal data, or screenshot content goes into the spec or tests; examples are synthetic.

## Test plan

Protocol:

- `messageComment` and `commentInput` parse valid items, reject an empty quote, over-limit strings, and arrays over 20; `occurrence` accepts zero and positive integers.
- `message.user` parses with and without `comments`; `commentInput` ignores no server-only fields; `MESSAGE_COMMENTS_FEATURE` is exported and advertised.
- Old params and old message payloads (no comments) parse unchanged.

Server:

- `conversation.send` stores and returns comments; `message.user.comments` includes `author` for bot sources and omits it for the person; empty comment fields are omitted.
- Validation rejects: missing source, source in another conversation, source in another team's seat, non-user/assistant source, >20 items, empty quote, over-length quote/comment, and empty text with no non-empty comment. A rejected send stores no message and no turn.
- Comment-only send with two quotes and one comment stores and is accepted; comment-only send with quote-only items is rejected.
- `replyTo` plus `comments` coexist and both appear in the model prompt.
- `loop/context.ts`: the prompt shows the numbered marked-selections block with author, quote lines, and comment lines; comment-only adds the "no separate message" note; `replyTo` order is unchanged. A team leader turn sees stored `author` names even when the source was a seat message.
- `conversation.edit`: omitted comments preserve existing ones; provided comments replace them; empty array clears; text-only edit preserves; edit to empty text and empty comments rejects; attachments and `replyTo` survive both cases.
- Team chat: sending with comments referencing a member seat answer routes to that member without an @ mention; two different member sources produce answer roles for both; explicit mentions still win as today. Source validation accepts team conversation and same-team seat messages, rejects another team's seat.
- Seat prompts contain the rendered comment block for quoted sources outside the seat; team post row keeps structured comments with original source ids; plan answerer, step, and report prompts include the post's rendered comments.
- Team route log context includes clipped comments; leader and Jev inputs contain the comments; a comment-only team post is routed using its comment text.
- Preview and catch-up show comment/quote fallback for empty text.
- Old client path: send/edit without `comments` succeeds; old params shape accepted.

Desktop:

- Selection popover appears below/above the selection, stays inside the viewport, triggers only for a selection inside one `.bubble` and not over buttons or attachments, and ignores a selection spanning two bubbles.
- Enter saves; Enter during IME composition does not; Escape and outside click close; Cmd+C copy still copies the selection.
- Empty comment saves a quote-only chip when composer has text; comment-only chip saves; over-length selection and 20-chip limit disable Save with a hint.
- Chips persist per `draftKey` across conversation switches, update instead of duplicating identical selections, edit inline, reveal, and remove; files and comments restore together; send clears both.
- Edit mode loads existing comments, preserves them when untouched, updates, and removes them with an empty array; feature-missing server hides the popover and sends no `comments`.
- Sent user bubble renders chips; clicking a chip jumps, flashes, and highlights the exact occurrence (including repeated phrase and multi-node markdown quote); unloaded source is disabled like `ReplyQuote`; unsupported `CSS.highlights` falls back to flash only; comment highlight never replaces chat find highlights and cleans up.
- Team chat: selecting in a merged member seat reply, sending, and jumping back to the source works; source sender is shown from loaded message or `author`.
- Fake server supports comments and the feature key; fixtures use synthetic text; ui audit state and en/ko strings updated where the desktop change adds visible controls.

## Open checks

Verify during implementation; stop and report if one fails.

1. Selection extraction and match count agree between the popover (at save time) and the jump highlight after the message re-renders, including selections crossing bold, inline code, and line breaks in markdown.
2. Wait for the jumped-in message to mount before applying the highlight after paging an older window; highlight must not be attached to a stale or duplicated element.
3. Team merged thread `LoadedContext` includes member seat reply ids, so a comment chip in team chat can jump to a seat source and highlight it.
4. Old server (no `message-comments`) never receives `comments` from a new desktop; old desktop editing text preserves comments on a new server; mobile reads a message with comments without a frame parse error.
5. Comment-only sends keep previews and catch-up readable; confirm the empty-body rendering on old clients is acceptable until mobile rendering follows.
6. Comment highlight and chat find highlight can be active at the same time without overwriting each other, and both clear on unmount and navigation.
7. Korean IME Enter during composition is ignored on the selection popover in Electron on macOS and the Linux test build.
8. Prompt size with 20 long quotes and comments stays within the existing context budget handling; routing prompt clipping keeps team routing inputs bounded.

## Done when

- A person can select text in a personal or team chat message, save a quote and comment, attach several selections from one or more messages, and send with or without body text; the model receives clearly separated source, quote, and comment blocks.
- Sent user bubbles show comment chips that jump to the source message, flash it, and highlight the quoted passage when loaded; unloaded sources are disabled.
- Desktop edits messages with comments without losing them on old-client text edits, and old servers and clients keep working without errors.
- Team chat routes comment selections using the source authors, seats and plans see the comments inline, and team post rows keep original source ids.
- Protocol, server, desktop tests pass; open checks are reported.
