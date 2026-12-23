# 0112. Find in the open chat thread

- Status: accepted
- Date: 2026-12-23
- Issue: [#2449](https://github.com/chaeyn/classify/issues/2449)
- Related: spec [0075](0075-message-search.md) (server and ⌘K search across conversations, which leaves in-chat find out of scope), spec [0020](0020-thread-stick-to-bottom.md) (thread follow), spec [0027](0027-desktop-performance.md) (thread rendering performance)

## Goal

Typing a word from the open chat thread finds it in place on the desktop app. Find starts with the newest 100 messages, so typing never scans the whole conversation, and an explicit action searches older history. No server method or protocol change is involved.

## Shortcut and focus

- With a chat pane focused, Cmd+F on macOS or Ctrl+F elsewhere opens the find bar inside that chat pane and focuses its input. Focus in the composer counts; focus in messages, the thread, or the pane itself counts.
- Find does not take the shortcut from PDF, terminal, browser, document, or other non-chat panes. Open dialogs, menus, and blocking overlays win, and IME composition is ignored.
- With the find input focused, Cmd+F selects the query so typing replaces it.
- Esc closes the bar, clears highlights, and restores the focus that was active before it opened. Closing restores bottom-follow when the thread was following before find opened.
- Switching conversations closes the bar and clears the query and highlights. Find does not mark messages read or change conversation state.

## Search model

- The default window is the newest 100 user and assistant message bubbles in the loaded conversation, including team replies and streaming draft text. Rows that are not message bubbles (work traces, steps, runs, events, day stamps, cards) are excluded.
- Text is the displayed bubble text: the team preamble is stripped the same way the timeline strips it. Matching is case-insensitive plain substring matching. An empty query has no matches and no highlights.
- Match counts come from the message data, memoised by query, window size, and the window's messages. Scrolling never recomputes matches, and typing never scans outside the window. Counts never rescan DOM text.
- Find never calls the server and never loads older history on its own. Scrolling or jumping near the top while the bar is open does not trigger `loadOlder`.

## Scope and older history

- The bar labels the window ("Last 100 messages").
- When older history exists (`older` is `more`/`loading`, or more messages are loaded than the window covers), the bar offers **Search older messages**.
- Activating it extends the window by another older page (`FIND_WINDOW_STEP` messages) and calls `loadOlder` when the server has more. Query, input focus, and highlights stay.
- At the start of history, a query with no hits says there are no matches in the conversation.

## Ordering, status, and navigation

- Matches are ordered newest message first, then in text order within a message. The newest match is active on open and whenever the query changes.
- Enter and the next button move to older matches and wrap; Shift+Enter and the previous button move to newer matches and wrap.
- The polite live status shows `2 of 7` for several matches, `1 match` for one, `No matches`, or `No matches in the conversation` at history start. An empty query clears the status.
- The active match is kept while content streams, so new streamed matches do not yank the view.

## Highlighting and scrolling

- Matches are drawn with the CSS Custom Highlight API through `Range` objects and `CSS.highlights`, styled from the `--chat-find-highlight-*` tokens with distinct active and other colours in light and dark themes. No React DOM is mutated. The code is a no-op when the API is unavailable.
- Selecting a match mounts its row through targeted `fromKey` mounting when progressive rendering hid it, without mounting the whole thread, then scrolls it into view. It leaves keyboard focus in the find input.
- Opening find pauses bottom-follow so streaming growth does not move the view; closing resumes normal follow.

## UI

- The bar uses the existing terminal find-bar look with design tokens, sits inside the chat pane below the title bar and above the composer, and wraps in narrow panes.
- The bar has a labelled search input with placeholder, the scope label, the live status, Search older messages, previous, next, and close buttons with accessible names and tooltips. All copy is localised in English and Korean. Reduced motion keeps jumps instant.

## Out of scope

Server or protocol changes, `message.search` / ⌘K cross-conversation search (spec 0075), regex or case modes, mobile, and new dependencies.

## Test plan

- Window and older history: 120+ messages; a term only in the oldest messages outside the 100 window is not found at first; the scope label shows Last 100 messages; Search older messages loads the older page and finds it; a term in the newest 100 is found without loading older pages; scrolling near the top never auto-loads older history; history start reports no matches in the conversation.
- Ordering and status: newest match active first, Enter / Shift+Enter and the buttons wrap, counts update, empty query clears, Korean labels and status.
- Shortcut scoping: Cmd+F / Ctrl+F opens and focuses the chat find input from the composer, selects query text on Cmd+F again; PDF, terminal, and document panes, open dialogs, and IME composition do not open it; Esc closes, clears highlights, and restores focus.
- Highlights: stubbed `CSS.highlights` / `Highlight` registers active and other ranges, switches the active range, clears on close, query clear, and conversation switch, uses token styles, and does not crash without the API.
- Scrolling: jumping to an unmounted match in a 1,000-row thread mounts its row without mounting the whole thread and scrolls it into view; bottom-follow pauses while finding and resumes on close.
- Conversation: switching conversations clears the query and highlights and closes the bar.
