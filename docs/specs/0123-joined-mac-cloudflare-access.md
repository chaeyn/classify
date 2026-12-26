# 0123. Desktop passes Cloudflare Access credentials to the joined Mac server

- Status: accepted (with the implementation PR)
- Date: 2026-12-26
- Issue: [#2581](https://github.com/chaeyn/classify/issues/2581)
- Related: issue #2580 (server and CLI contract), spec [0071](0071-one-mac-install.md) (one Mac install), spec [0027](0027-classify-server.md) §2.9–§2.10, spec [0038](0038-main-device.md) (reach record), spec [0008](0008-gateway-connection-settings.md) (desktop connection settings)

## Goal

When the desktop app reaches the main device behind Cloudflare Access, the joined Classify Server on this Mac can join and reconnect through the same tunnel. Today only the desktop's own connection carries `CF-Access-Client-Id` and `CF-Access-Client-Secret`, so `classify join` and the joined daemon fail with Access 302/403 while the app itself connects.

## Contract from #2580

- Environment: `CLASSIFY_CF_ACCESS_CLIENT_ID` and `CLASSIFY_CF_ACCESS_CLIENT_SECRET`, with `MARU_CF_ACCESS_CLIENT_ID` and `MARU_CF_ACCESS_CLIENT_SECRET` as aliases; `CLASSIFY_*` wins. CLI flags never accept the secret. A partial pair is ignored without failing, writing a file, or logging a value.
- File: `<dataDir>/cloudflare-access.json`, mode 0600, written atomically with exact JSON `{"clientId":"…","clientSecret":"…"}` (indented with a trailing newline, as the CLI writes it). `dataDir` resolves `CLASSIFY_HOME`, then `MARU_HOME`, then an existing `~/.classify`, then `~/.maru`.
- Read priority: the joined server reloads env then the file on every dial; any env key wins over the file.
- `classify join` sends the headers when the pair is valid in its environment and writes the file on success. Re-joining without env and another primary moves the old file aside under `before-join-*`.
- Headers attach only to non-loopback `https:` and `wss:` URLs.

## Desktop integration

- **Join and rejoin.** `joinThisMac` and `rejoinThisMac` run `classify join` with a child environment copied from the Mac host's environment, with all four Access keys removed. When the desktop has a complete pair, the two `CLASSIFY_CF_ACCESS_*` keys are set for that command only; the parent `process.env` is untouched. A missing or partial pair leaves all four keys absent.
- **Credential source.** The desktop reads the pair from its existing `loadCloudflareAccess` path (sealed `connection.json` or environment) and passes it to the mac-server manager as a provider, not a global. `loadCloudflareAccess` reads `CLASSIFY_CF_ACCESS_*` before the `MARU_CF_ACCESS_*` aliases.
- **Sync and restart.** After a successful join, before the service starts, the manager writes or deletes `<dataDir>/cloudflare-access.json` (using the same data-dir resolution as the server). For an already joined server it compares the file with the provider on each plan run, and on a primary reach change: a write, rotation, or clear updates or removes the file and restarts the LaunchAgent with `launchctl kickstart -k`. An unchanged file and reach do nothing.
- **No secrets in service files.** `service install` runs with the four Access keys stripped from its environment, and the launchd plist carries only `MARU_HOME`, `PATH`, and the service marker. The daemon reads the 0600 file itself.
- **Secret hygiene.** The desktop logs only "Cloudflare Access set" or "not set" for the joined server, never the client secret, file contents, or command arguments. The file is written to a temporary name with mode 0600, chmodded, and renamed inside a 0700 data directory.

## Tests

- `apps/desktop/src/main/mac-server/role.test.ts`: join and rejoin pass both `CLASSIFY_CF_ACCESS_*` keys and strip all four stale keys; unset and partial pairs pass none; command arguments are unchanged.
- `apps/desktop/src/main/mac-server/access.test.ts` and `data-dir.test.ts`: exact file JSON and 0600 mode, rotation, clearing, partial pairs, stale file cleanup, and data-dir resolution order.
- `apps/desktop/src/main/mac-server/service.test.ts` and `install.test.ts`: manager sync writes/rotates/clears the file and restarts the agent, reach changes restart, service install receives no Access key or secret, and existing join paths are unchanged when no pair is configured.
- `apps/desktop/src/main/connection/config.test.ts`: `CLASSIFY_CF_ACCESS_*` priority and partial-pair handling.

Not verified here: a live join and reconnect through a real Cloudflare Access tunnel.
