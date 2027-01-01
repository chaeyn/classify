# 0134. Desktop roster cache

- Status: accepted
- Issue: #2714
- Related: spec [0133](0133-client-metadata-cache.md) (shared client metadata cache policy), issue [#2712](https://github.com/chaeyn/classify/issues/2712) (mobile roster cache), spec [0111](0111-desktop-transcript-cache.md) (desktop transcript cache), spec [0018](0018-bot-first-conversations.md) (bot roster), spec [0027](0027-classify-server.md) (Classify Server client prefs)

## Goal

On a cold start or reconnect to a known pairing, the desktop sidebar shows the last validated roster and pins immediately while the live `bot.list` and `prefs.get` responses are still in flight. The cached view is read-only and marked reconnecting. Live server data and events replace it, and cached metadata never crosses a pairing, address or server data identity.

This spec covers the desktop main-process implementation of the shared policy in spec [0133](0133-client-metadata-cache.md).

## Scope

| In                                                                                                   | Out                                                                                                                          |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Persisted minimal sidebar metadata for bots, teams, team membership, list order, pins and hidden ids | Messages, previews, attachments, credentials, bot configuration, approvals, routines, feature flags or unrelated preferences |
| Main-process cache in the per-app cache folder beside `server-media`                                 | Renderer localStorage as the roster source, mobile, server and protocol changes                                              |
| Scope and invalidation on pairing, address, unpair and `serverDataId`                                | Scroll behavior, transcript cache policy, changing `bot.list` or `prefs.get`                                                 |
| Cached index marked read-only and reconnecting; live data and events win                             | Offline editing or queuing actions from cached state                                                                         |

## Design

### Cache location and file name

The cache directory is `server-roster` beside `server-media`, from `rosterCacheDir` in `apps/desktop/src/main/server/media-cache-dir.ts` (`~/Library/Caches/com.chaeyn.classify/server-roster` on macOS, the XDG cache folder on Linux, `LOCALAPPDATA` on Windows).

Each file is named `roster-<sha256 hex>.json`, where the digest comes from `rosterCacheFileName` in `apps/desktop/src/main/server/roster-cache.ts` using `node:crypto`. The hashed input is a canonical tuple of the cache version, the active reach (`address` URL, `ssh` host and port, or `key` server, public key and relays in order) and the paired device id. The file name and the document contain no URL, relay address, host, device id or credential. A different address, device, key or relay set maps to another file name and is never read for the active scope.

### Cache file

The versioned snapshot carries `version: 1`, an ISO `savedAt` timestamp, `dataId`, `roster` and `prefs`. It serializes only:

- bots: `{ id, name }` in list order;
- teams: `{ id, name, coordinatorId, memberIds }` in list order;
- prefs: `pins` and `hidden` id arrays in order.

Live data is converted through `cachedRosterFromLive` and `cachedPrefsFromLive`; raw `bot.list` results and unrelated prefs never enter the file. Parsing enforces the exact key set, protocol ids, limits, team membership against cached bots, unique lists, a non-empty `dataId` and a valid timestamp; corrupt, older, newer or legacy snapshots with raw pairing fields are discarded. Writes use a temporary file in the same folder with mode `0600` and an atomic rename.

### Lifecycle and invalidation

The cache coordination object keeps the active pairing and address scope, the confirmed server data identity, the latest live roster and latest live prefs. It exposes a cached snapshot only while the corresponding live piece has not superseded it, and writes a new snapshot only when scope, `dataId` and both live pieces are present. Every scope change bumps an epoch: stale async reads and queued or in-flight writes are ignored.

- The service sets scope from the paired device and active reach. A matching snapshot becomes readable after its async load.
- Leaving a scope, moving to another address, server switch and unpair clear the snapshot and remove the old scope's file; unpair and identity reset clear the cache directory, including any legacy `roster.json` and temporary files.
- On a connected hello the service confirms `hello.dataId`. A different or missing data identity clears the snapshot, resets cached live copies and removes the current scope file (fail closed). The client also clears its in-memory roster and reads `bot.list` again when the identity changes on reconnect.
- `bot.list` success marks the client roster ready and supersedes the cached roster; the client sends `bot.list` and `prefs.get` as before, alongside each other on connect.
- Live roster updates (`bot`, `conversation`, `read`, create/delete results) refresh the live roster copy; live prefs replacements and events refresh the live prefs copy. The snapshot is rewritten with both.
- Learning an additional Connect key reach from `connect.info` appends it to the stored pairing alternatives without switching the active reach, so the cache scope and file stay unchanged. Forgetting a handover does not touch the roster cache.

### Prefs readiness

`createServerPrefsService` exposes the cached pins and hidden list as `{ synced: true, cached: true, ... }` until live prefs arrive. While only cached prefs exist, setters do nothing and no `prefs.*.set` call or first-connect migration runs from cached values. Migration still uses the local prefs offered by the renderer. A live `prefs.get` response or `prefs` event replaces the cached snapshot. The service drops live and cached prefs on a server key or address change and on a changed or missing `dataId` from hello, then hydrates prefs again for the new connection.

### Renderer

- `AssistantIndex.rosterCached` marks the cached or reconnecting index. `cachedServerIndex` builds agents, main and team sessions, and server teams from cached metadata and never reports the connection as live. The live index marks itself cached only while reconnecting with an existing live roster.
- While `rosterCached` is set, the store does not call `openSession`, team member reads, routine transcript reads, or child reads. When the live index arrives, the open session loads and transcripts catch up.
- When `ClientPrefsSnapshot.cached` is set, the renderer shows cached pins and hidden ids read-only: pin, unpin, hide, and drag list writes are ignored until a live snapshot arrives.
- The sidebar adds `data-roster-cached` and a quiet status line, `Reconnecting… Cached roster, read-only` (or the collapsed icon with the same accessible label). Delete and other server-gated actions treat it as disconnected.

## Security and approvals

- The cache holds names, ids, team membership, order, pins and hidden ids only, in the user's private cache folder, never in the repository or on the server. File names are hashed scope identifiers and the document stores no pairing or credential data.
- A stale, foreign, corrupt or identity-mismatched cache fails closed to the existing loading path. Cached state triggers no server writes or transcript reads and cannot mark the connection live.

## Test plan

- `roster-cache.test.ts`: allowlisted serialization and saved timestamp, order, strict parsing, corrupt, old, legacy and extra-field schemas, hashed scope file names without pairing data, isolated scopes, atomic file writes and cleanup, data identity mismatch or missing identity, live supersession, clear, stale async reads and writes, and disk failures.
- `roster-cache.service.test.ts`: delayed `bot.list` and `prefs.get` cold start with cached bots, teams, pins and hidden; first-run cache miss with both requests alongside; data identity mismatch cold start and reconnect; missing data identity with a seeded cache; unpair and server switch without old items; foreign address, device and legacy files; address move discarding the old scope; `connect.info` key reach learning keeping the cache; no migration of cached prefs; read-only prefs setters; live event cache refresh and restart restore.
- `store.test.ts`, `clientPrefs.test.ts`, `Sidebar.test.tsx`: cached index does not read transcripts and is replaced by live data; cached pins and hidden ids ignore writes until live; sidebar shows the reconnecting read-only notice and disables server actions.
- `media-cache-dir.test.ts`: roster cache directory on macOS, Linux and Windows.
- `scripts/bench-roster-cache.mjs`: measures first visible roster and full live sync separately before and after under simulated response latency; see the PR for results and methodology (local process timings, not real Mac numbers).
