# 0111. Desktop transcript cache

- Status: accepted
- Issue: #2394
- Related: spec [0027](0027-desktop-performance.md) (desktop performance bench and rules), spec [0020](0020-thread-stick-to-bottom.md) (thread behaviour), spec [0097](0097-desktop-half-2045.md)

## Goal

Switching between chats in the desktop app reuses the transcript the renderer already holds instead of reading it from the server again. Pages loaded with `loadOlder` stay loaded across switches, live events keep cached transcripts current, and a server reset or reconnect refreshes them. Opening the same chat again sends no `conversation.read`, `conversation.queue.list`, or `approval.list` call.

## What was wrong

- `apps/desktop/src/renderer/assistant/store.ts` calls `load(nextKey)` on every change of the open session (`dispatch`, when `subscribedKey` changes or a placeholder session resolves). `load` always calls `api.openSession` and dispatches `history`, replacing the transcript with the newest page.
- `apps/desktop/src/main/server/assistant.ts` (`readNewest`, used by `openSession`) always runs `conversation.read` (newest 50 messages by default), `conversation.queue.list`, and `approval.list`.
- `state.transcripts` already survives session switches and live `message` events already update a ready transcript for closed chats, but the cache was ignored when the chat opened again.
- `history` and `backfill` reset `historyPaging` through `withOlderPage`, and `readNewest` overwrites `loaded.oldest` with the newest page's first seq, so older pages loaded with `loadOlder` were dropped and had to be fetched again.
- Team views reload every member transcript on entering the group, on `snapshot`, and on reconnect (`refreshTeamMembers()` with `onlyMissing = false`).
- `index.serverDataId` is never checked in the renderer, so a transcript cached from one server would be shown after pairing to another.
- `state.transcripts` is never evicted in a running app.

## Scope

| In | Out |
| --- | --- |
| Reusing a ready transcript on session switch in the renderer; a small IPC call for unread open instead of `openSession` | Server-side result cache (`conversation.read` stays the source on a fresh read) |
| Keeping older pages and the paging cursor across switches and across a fresh newest page | Changing `PAGE_LIMIT` or the `conversation.read` shape (`after` cursor is not added) |
| Merging a newest page into a cached transcript when the rows are contiguous; replacing on a gap | Worker and child transcript panes (`loadChild`, `loadTranscript`) |
| Main-process `loaded` cursor kept on refresh when older pages exist | Changing the Worker pane, streaming, or timeline rendering |
| Bounded cache (least-recently-used sessions and a message cap) | Persisting transcripts to disk |
| Invalidating the cache on server reset or server identity change | Changing `conversation.read` paging (`before`) semantics |

## Design

### Renderer cache (`apps/desktop/src/renderer/assistant/store.ts`)

On a session switch (`dispatch` when `nextKey !== prevKey`, when a placeholder session becomes real, and the equivalent `select-session`/`open-session` paths):

- No session key (group view, draft view, agent view): call `api.noteOpen?.(null)` so the open-session state in main process is released as today, and do not call `openSession`.
- `state.transcripts[key]?.status === 'ready'`: do not call `api.openSession`. Call `api.noteOpen?.(key, newestSeq)` where `newestSeq` is the largest numeric `seq` in the cached messages, so unread still marks the session open. Keep the transcript, `historyPaging`, reactions, queues, and outbox as they are.
- `status === 'loading'`: do nothing (a read is already in flight).
- Missing or `failed`: call `load(key)` as today (fresh read, resets paging).
- Forced reload: the `replaceId` send failure path calls `load(sessionKey, true)`; a forced load drops the cached transcript and paging, dispatches `history-requested`, and reads the newest page.

`load` keeps the existing failure behaviour (transcript `failed`). `history` dispatch and the `history` event apply take an optional `keepOlder` flag:

- Previous transcript `ready` and `keepOlder`: merge the fetched newest page into the previous messages with `upsertMessages(previous.messages, event.transcript.messages)` (keeping older rows), merge live rows from `historyReads`, keep `historyPaging[sessionKey]` unchanged.
- Otherwise: replace as today and reset paging through `withOlderPage`.

Team view: entering a group, `snapshot`, and reconnect call `refreshTeamMembers(true)` (only missing). Live-run `index`/`run`/`message` reloads of a member still call `loadMember`; `loadMember` passes `{ keepOlder: true }` when that member's transcript is already `ready`, and the `history` event then carries `keepOlder` to merge instead of dropping older member pages.

### Main process (`apps/desktop/src/main/server/assistant.ts`)

`loaded` keeps the paging cursor of a conversation as `{ oldest, newest, more }`, where `newest` is the largest message `seq` the renderer holds for that conversation:

- Set from the newest page and merged held rows on `readNewest`.
- Advanced on every live `message` frame pushed to the renderer for that conversation (`pushRow`, `applyMessage`).
- Reset on an explicit fresh `openSession` (renderer has no cache) and in `loadOlder` only for `oldest`/`more`.

`readNewest(conversationId, keepOlder)`:

- Fresh open (`keepOlder = false`): set `loaded` to the newest page (`oldest` first seq, `newest` last seq, `more`) and return the page.
- Refresh with `keepOlder = true` (backfill refresh and member/child read with a cached transcript):
  - If the newest page is empty or its first seq is `<= previous.newest + 1`, the rows are contiguous with what the renderer holds. Keep `previous.oldest` and `previous.more`, update `newest`, and mark the result `keepOlder: true` so the renderer merges.
  - Otherwise there is a gap. Reset `loaded` to the newest page and mark the result `keepOlder: false` so the renderer replaces and resets paging.
- `openSession` in IPC uses `keepOlder = false`. `readSession` in IPC takes an optional `{ keepOlder }` from the renderer (the Worker pane sends false; `loadMember` sends true when the transcript is ready).
- `refresh()` (server `reset`, a `replaced` message frame, an unconfirmed send landing) always calls `readNewest` with `keepOlder = true` and emits `backfill` with `keepOlder`, plus `reset: true` when it comes from a server reset. The `backfill` event also keeps `replace: true` for the gap path so existing senders stay compatible; `keepOlder: true` tells the renderer to merge and keep `historyPaging` and `reactions`.
- `approval.list` and `conversation.queue.list` stay in `readNewest`; with the renderer cache they run only on a fresh open or a refresh, not on every switch.

### Renderer `backfill` event

When a `backfill` arrives for a session:

- No ready transcript: keep current behaviour (no transcript created).
- Ready transcript and `keepOlder: true`: `upsertMessages(transcript.messages, event.messages)` merged with `historyReads` live rows; keep `historyPaging` and the loaded range. If `reset: true`, reload reactions for that session with `loadReactions`.
- Otherwise (gap, or `replace: true` without `keepOlder`): replace messages and reset paging through `withOlderPage` as today.

### Invalidation

- Server identity: remember the last defined `index.serverDataId`. When it changes to a different defined value, clear `transcripts`, `historyPaging`, `historyReads`, `reactions`, `queues`, and `pendingQueues` for all sessions; the next open reads fresh. A transition to or from `undefined` during a disconnect keeps the cache so a reconnect to the same server does not lose it.
- Server reset: the server sends `reset` on reconnect when replay is not possible (`apps/server/src/protocol/events.ts`). Main refreshes every conversation in `loaded`, emitting `backfill` with `reset: true`; the merge/gap rule above applies and reactions reload.
- Reconnect with replay: replayed `message` frames update ready cached transcripts through the existing `message` handler.
- Eviction: on the next open of an evicted session the transcript is missing, so `load` runs and main resets its cursor.

### Cache bound

- Constants in the store, e.g. `MAX_CACHED_TRANSCRIPTS = 12` and `MAX_CACHED_MESSAGES = 4000` across ready transcripts.
- Track access order in state (`transcriptOrder`: a list of session keys, most recent last), moved when a transcript becomes ready or is opened.
- After a transcript or view change, evict the oldest non-open `ready` sessions until both limits fit. Never evict the open session, a `loading` session, or one with a pending `historyReads` entry. Evict `transcripts[key]` and `historyPaging[key]` together; reactions and queues are small and stay.
- `npm run bench:desktop` measures heap growth after 20 bot switches; the result must stay flat with the cache in place.

### IPC and API

- `AssistantApi.noteOpen?(sessionKey: string | null, newestSeq?: number): Promise<void>` in `apps/desktop/src/shared/assistant.ts`, channel `assistant:note-open` in `ASSISTANT_CHANNELS`, exposed from `apps/desktop/src/preload/index.ts`, handled in `apps/desktop/src/main/assistant/ipc.ts`.
- `SessionHistory` gains `keepOlder?: boolean`; the `backfill` push in `AssistantPush` gains `keepOlder?: boolean` and `reset?: boolean`. `AssistantApi.readSession(sessionKey, options?: { keepOlder?: boolean })` passes the option to main; callers that omit it (Worker pane) keep the fresh behaviour.
- The main handler calls `unread.open(sessionKey)` and, when `newestSeq` is present, `unread.shown(sessionKey, [{ seq: newestSeq }])` so `newest` is seeded without a server read. The existing `openSession` handler keeps calling `unread.open` and `unread.shown` for fresh reads.
- Optional on `AssistantApi` so existing fakes and test stubs keep working; the store calls it with `?.`.

## Security & approvals

- The cache lives only in the renderer process memory; nothing new is written to disk or sent to the server.
- No new permission or approval path. A server identity change clears the cache so one server's chat rows cannot be shown as another server's.

## Test plan

- `store.test.ts`:
  - Switching away and back to a ready session calls `noteOpen` with the newest seq and sends no second `openSession`; the transcript and `historyPaging` are unchanged.
  - A live `message` for a closed cached session appears on reopen without `openSession`.
  - Loading an older page, switching away and back keeps the older rows and the paging cursor; the next `loadOlder` is not called until the user scrolls to the top again.
  - `backfill` with `keepOlder: true` merges new rows, keeps older rows and `historyPaging`; `replace: true` without `keepOlder` replaces and resets paging; `reset: true` reloads reactions.
  - Changing `index.serverDataId` to another value clears cached transcripts; reconnect (same dataId) keeps them.
  - Failed transcript reloads on open; forced reload after a failed edit/resend reads again and resets paging.
  - Eviction: opening more than `MAX_CACHED_TRANSCRIPTS` sessions evicts the least recently used non-open session and its paging, never the open one; the message cap trims likewise.
  - Team view: entering a group reuses cached member transcripts and only reads missing members.
- `apps/desktop/src/main/server/assistant.test.ts`:
  - `openSession` emits no `backfill`; a refresh after `loadOlder` with contiguous rows keeps the `loadOlder` cursor and marks `keepOlder`; a refresh with a gap resets the cursor and emits the replace form.
  - `reset` refreshes every loaded conversation and sets `reset: true`; live `message` frames advance the tracked newest seq.
- `apps/desktop/src/main/server/unread.test.ts` / IPC test: `noteOpen` does not call `conversation.read` and marks the session open; `noteOpen(null)` releases it.
- `npm run check` and `npm run bench:desktop`: compare reopen timings (latest messages on screen, whole thread mounted) and heap growth after 20 bot switches before and after; the reopen timing improves and heap growth does not grow with the number of switches.
