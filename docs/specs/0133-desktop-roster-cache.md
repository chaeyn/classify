# 0133. Desktop roster cache

- Status: accepted
- Issue: #2714
- Related: issue [#2712](https://github.com/chaeyn/classify/issues/2712) (mobile roster cache), spec [0111](0111-desktop-transcript-cache.md) (desktop transcript cache), spec [0018](0018-bot-first-conversations.md) (bot roster), spec [0027](0027-classify-server.md) (Classify Server client prefs)

## Goal

On a cold start or reconnect to a known pairing, the desktop sidebar shows the last validated roster and pins immediately while the live `bot.list` and `prefs.get` responses are still in flight. The cached view is read-only and marked reconnecting. Live server data and events replace it, and cached metadata never crosses a pairing, address or server data identity.

## Scope

| In | Out |
| --- | --- |
| Persisted minimal sidebar metadata for bots, teams, team membership, list order, pins and hidden ids | Messages, previews, attachments, credentials, bot configuration, approvals, routines, feature flags or unrelated preferences |
| Main-process cache in the per-app cache folder beside `server-media` | Renderer localStorage as the roster source, mobile, server and protocol changes |
| Scope and invalidation on pairing, address, unpair and `serverDataId` | Scroll behavior, transcript cache policy, changing `bot.list` or `prefs.get` |
| Cached index marked read-only and reconnecting; live data and events win | Offline editing or queuing actions from cached state |

## Design

### Cache file

`apps/desktop/src/main/server/roster-cache.ts` owns the versioned snapshot (`version: 1`, `device`, `reach`, `dataId`, `roster` and `prefs`). It serializes only:

- bots: `{ id, name }` in list order;
- teams: `{ id, name, coordinatorId, memberIds }` in list order;
- prefs: `pins` and `hidden` id arrays in order.

Live data is converted through `cachedRosterFromLive` and `cachedPrefsFromLive`; raw `bot.list` results and unrelated prefs never enter the file. Parsing enforces the exact key set, protocol ids, limits, team membership against cached bots, unique lists and a non-empty `dataId`; corrupt, older or newer snapshots are discarded. Writes use a temporary file in the same folder with mode `0600` and an atomic rename. The path comes from `rosterCacheFile` in the per-app cache directory (`~/Library/Caches/com.chaeyn.classify/server-roster/roster.json` on macOS, the XDG cache folder on Linux, `LOCALAPPDATA` on Windows).

The cache coordination object keeps the active pairing and address scope, the confirmed server data identity, the latest live roster and latest live prefs. It exposes a cached snapshot only while both live pieces have not superseded it, and writes a new snapshot only when scope, `dataId` and both live pieces are present. Every scope change bumps an epoch: stale async reads and queued or in-flight writes are ignored, and `clear` removes the file.

### Lifecycle

- The service sets scope from the paired device and address. A matching snapshot becomes readable after its async load. A file for another device or address is removed and never shown.
- On a connected hello the service confirms `hello.dataId`. A different or missing data identity clears the snapshot and file (fail closed); the client also clears its in-memory roster and reads `bot.list` again when the identity changes on reconnect.
- `bot.list` success marks the client roster ready and supersedes the cached roster; the client sends `bot.list` and `prefs.get` as before, alongside each other on connect.
- Live roster updates (`bot`, `conversation`, `read`, create/delete results) refresh the live roster copy; live prefs replacements and events refresh the live prefs copy. The snapshot is rewritten with both.
- Unpair, pairing a different server and moving to a different address clear the snapshot and file before the new connection starts. Forgetting a handover does not touch the roster cache.

### Prefs readiness

`createServerPrefsService` exposes the cached pins and hidden list as `{ synced: true, cached: true, ... }` until live prefs arrive. While only cached prefs exist, setters do nothing and no `prefs.*.set` call or first-connect migration runs from cached values. Migration still uses the local prefs offered by the renderer. A live `prefs.get` response or `prefs` event replaces the cached snapshot; a data identity change drops the live prefs too.

### Renderer

- `AssistantIndex.rosterCached` marks the cached or reconnecting index. `cachedServerIndex` builds agents, main and team sessions, and server teams from cached metadata and never reports the connection as live. The live index marks itself cached only while reconnecting with an existing live roster.
- While `rosterCached` is set, the store does not call `openSession`, team member reads, routine transcript reads, or child reads. When the live index arrives, the open session loads and transcripts catch up.
- When `ClientPrefsSnapshot.cached` is set, the renderer shows cached pins and hidden ids read-only: pin, unpin, hide, and drag list writes are ignored until a live snapshot arrives.
- The sidebar adds `data-roster-cached` and a quiet status line, `Reconnecting… Cached roster, read-only` (or the collapsed icon with the same accessible label). Delete and other server-gated actions treat it as disconnected.

## Security and approvals

- The cache holds names, ids, team membership, order, pins and hidden ids only, in the user's private cache folder, never in the repository or on the server. No new permission or approval path exists.
- A stale, foreign, corrupt or identity-mismatched cache fails closed to the existing loading path. Cached state triggers no server writes or transcript reads and cannot mark the connection live.

## Test plan

- `roster-cache.test.ts`: allowlisted serialization, order, strict parsing, corrupt and old schemas, atomic file writes, scope mismatch, data identity mismatch or missing identity, live supersession, clear, stale async reads and writes, and disk failures.
- `roster-cache.service.test.ts`: delayed `bot.list` and `prefs.get` cold start with cached bots, teams, pins and hidden; first-run cache miss with both requests alongside; data identity mismatch cold start and reconnect; unpair and server switch without old items; foreign address and device files; no migration of cached prefs; read-only prefs setters; live event cache refresh and restart restore.
- `store.test.ts`, `clientPrefs.test.ts`, `Sidebar.test.tsx`: cached index does not read transcripts and is replaced by live data; cached pins and hidden ids ignore writes until live; sidebar shows the reconnecting read-only notice and disables server actions.
- `media-cache-dir.test.ts`: roster cache path on macOS, Linux and Windows.
- `scripts/bench-roster-cache.mjs`: measures first visible roster and full live sync separately before and after under simulated response latency; see the PR for results and methodology (local process timings, not real Mac numbers).
