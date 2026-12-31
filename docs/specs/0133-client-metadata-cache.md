# 0133. Client metadata cache

- Status: accepted (with the first implementation)
- Date: 2027-01-01
- Issue: #2712
- Related: spec [0072](0072-mobile-app.md) (mobile app), spec [0111](0111-desktop-transcript-cache.md) (desktop transcript cache), spec [0027](0027-maru-server.md) (pairing, hello, event replay)

## Goal

The home list appears at once on a cold start or reconnect with a pairing, from the last known roster metadata, and refreshes from the server once connected. Server responses and live events stay authoritative. This policy is shared by the mobile app and the desktop main process so both clients cache roster metadata the same way. The desktop transcript cache in spec 0111 is separate and keeps its own rules.

## Scope

| In | Out |
| --- | --- |
| Roster metadata cache: `bot.list` result (bots and conversations) and prefs (pins, hidden) | Message bodies, attachments, transcripts, credentials, `approval.list` results, server feature flags, settings |
| Per-pairing and per-server-address isolation, invalidation, atomic writes, validating parser | Server or protocol changes, new cache methods |
| Stale-while-revalidate on boot and reconnect; read-only cached view while unsynced | Offline mutations or queued actions |

## Policy

### Cache target

Only the roster metadata needed to draw the home list: the `bot.list` result (bots and conversations) and prefs (pins, hidden). Messages, attachments, transcripts, credentials, approvals, and server feature flags are never cached. Approvals and features are read live after connecting.

### Storage and isolation

- Each client stores the cache in an app-only cache directory excluded from device backups. On mobile this is `expo-file-system` `Paths.cache` under a dedicated subdirectory; on desktop it is the app cache folder.
- File names are a cryptographic hash of the server address and the paired device id. Cache files store no URL, device id, or credential.
- One JSON document per scope carries a schema version, a save timestamp, the optional server data identity, and the roster fields. Unknown shapes or versions are rejected.
- Writes are atomic (write a temporary file in the same directory, then move/rename over the target) so a crash cannot leave torn JSON.

### Invalidation

Discard the cache, and clear any in-memory roster state for the old scope, on:

- unpair or identity reset (clear the cache directory),
- `changeAddress` / server address change (discard the old address's scope before switching),
- server data identity change detectable from existing responses (for example a changed `dataId` in the hello response).

A cache scoped to one server address and device is never applied to another pairing or server, even briefly. A cached roster from one server must not be shown while another server is being paired or contacted.

### Sync order and stale-while-revalidate

1. On boot with a pairing and on reconnect, read the cache first and fill roster state so the home list renders immediately. Mark the roster as cached while it is not yet synced on the current connection.
2. Connect to the server. Fetch `prefs.get` in the same initial parallel request as `bot.list`, `approval.list`, and `app.version`, so pin order does not wait for open chats.
3. When the server roster and prefs arrive, replace cached fields, clear the cached marker, and persist the cache from the server response.
4. Server responses and live events (`bot`, `conversation`, `read`, `prefs`) always overwrite cached fields. The cache is only written from server responses.
5. On reload failure, keep the cached roster visible and read-only rather than clearing it.

### Read-only cached view

While the list shows a cached roster and the connection is not yet synced for this session, the list is read-only: roster mutations are unavailable (they already require a connection). The UI distinguishes cached content and reconnecting state using existing components and theme tokens; no new banner or toast placement.

### Validation and fallback

Parse cached JSON with a pure validating parser that accepts only the expected schema and version. Corrupt files, wrong versions, and mismatched shapes are discarded silently and the existing loading path runs. Cache code never throws into boot or reload.

## Measurement and regression tests

- Record cold-start time to first list (cache applied) and time to server roster sync (live `bot.list` applied) with lightweight timers. Compare before/after with a harness or unit test using a delayed fake server. Real-device cold-start numbers need a phone build and are noted as pending device verification.
- Regression tests: cache round-trip, schema validation rejection, corrupt-file fallback, discard on unpair/address change/identity reset, server-switch isolation proving the previous server's roster is never applied to a new pairing even briefly, and a cache-first path that resolves the roster before a delayed `bot.list` response.
- On mobile, the pure cache module is covered with `node --test`; file IO stays in a thin adapter outside the pure logic.

## Test plan

- Mobile: `node --test apps/mobile/src/lib/rosterCache.test.ts`, `node apps/mobile/src/lib/rosterCache.bench.mjs`, `npm run typecheck`, `npm run lint` in `apps/mobile/`.
- Device: cold start and reconnect timing on an iPhone build; cached list with connecting/syncing/offline banners; read-only rows while cached; server switch never shows the previous server.
