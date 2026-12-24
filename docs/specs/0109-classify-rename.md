# 0109. Product rename from Maru to Classify

- Status: accepted
- Issue: #2276

## Goal

Rename the user-facing product from **Maru** to **Classify** across the desktop app, mobile app, web site, CLI, domains, and documentation without breaking existing installs, active user data on macOS/Linux, auto-updates, OAuth return URLs, push notifications, or running bots.

## Confirmed decisions (2026-12-21)

1. **Bundle IDs:** Unify Desktop (macOS), iOS, and Android main apps to `com.chaeyn.classify` (one Apple App ID carrying both macOS Developer ID and iOS Distribution/APNs profiles). Update the server APNs topic in `apps/server/src/push/sender.ts` to `com.chaeyn.classify`. Keep macOS helper sub-IDs distinct: `com.chaeyn.classify.server` and `com.chaeyn.classify.cua-driver`.
2. **Existing stale `Classify` folder on macOS:** Older pre-rename `~/Library/Application Support/Classify` folders (and `Classify.bak*`) may be removed or overwritten cleanly when migrating active data from `~/Library/Application Support/Maru`.
3. **Domains:** Move user-facing endpoints to `classify.chaeyn.com` (plus `releases.classify.chaeyn.com`, `relay.classify.chaeyn.com`, `google.classify.chaeyn.com`) while keeping `*.maru.chaeyn.com` active as transition aliases/redirects.
4. **GitHub repository:** Rename `chaeyn/maru` to `chaeyn/classify` once Phase 1–2 PRs and release configs are ready (GitHub automatically redirects `chaeyn/maru`).

## Scope and non-goals

### In scope

- All user-facing product strings in desktop i18n, mobile UI, web landing site, and top-level docs.
- Desktop app identity (`Classify.app`, `com.chaeyn.classify`, `classify://` + `maru://` schemes), safe `userData` migration from `Maru`, `safeStorage` decrypt-failure recovery, and desktop build/notarization workflows.
- Mobile app display name, scheme, unified bundle ID (`com.chaeyn.classify`), and server APNs topic alignment.
- Server/CLI `classify` as the primary command name, the `classify` skill and bot prompt name, and `CLASSIFY_HOME` lookup with full backward compatibility for `maru`, `skill:maru`, and `~/.maru`.
- Cloudflare Worker custom domain aliases for `*.classify.chaeyn.com` alongside `*.maru.chaeyn.com`.
- Internal code identifiers, private npm workspace package names, and repository file and directory names left from Maru, renamed to Classify without changing persisted data or wire compatibility (#2438).

### Non-goals (keep unchanged for compatibility)

- Database filename (`maru.db`), systemd/launchd service migration of already-running daemons without an explicit release step.
- MCP tool identifiers (`mcp__maru__*`) and vault frontmatter keys, so existing tools, bots, and notes continue working.
- Removing `maru://`, the `maru` CLI binary, the `skill:maru` skill name, `MARU_HOME`, `~/.maru`, or `*.maru.chaeyn.com` aliases. The `maru` binary and `skill:maru` stay compatibility aliases for existing bots and scripts.
- Old transcripts and existing bots keep working: parsers accept both `classify` and `maru` commands, and the built-in skill is now `skills/classify/SKILL.md` with `skill:maru` resolving to it (falling back to a literal `maru` skill only when a custom data directory has no `classify` skill).

## Phased design

The rename ships in independently mergeable phases so each PR stays small, testable, and reversible.

### Phase 1: User-facing brand and copy (no breaking identity changes)

- **Desktop (`apps/desktop/src/shared/i18n/messages/*`):** Replace user-facing "Maru" strings (English and Korean) with "Classify" ("Classify Server" for server copy). Do not change CLI command examples, file paths, bundle IDs, `maru://` URLs, or internal package names in this phase.
- **Mobile (`apps/mobile/src/**`):** Replace user-facing copy with "Classify". Do not change `app.json` (`name`, `slug`, `scheme`, `bundleIdentifier`) or APNs topic in this phase.
- **Web and Docs (`apps/web/**`, `README.md`, `README.ko.md`, `INSTALL_FOR_AGENTS.md`):** Update product copy and titles to "Classify". Keep install URLs, CLI commands, and repo URLs pointing to currently live targets until Phase 3 / repo rename.

### Phase 2: Desktop app identity, safe `userData` migration, `safeStorage` recovery, and build pipeline

#### 2.1 App identity and build configuration

- `apps/desktop/src/main/appInfo.ts`: Set `APP_NAME = 'Classify'`. `userDataDir(appData)` resolves to `<appData>/Classify`.
- `apps/desktop/electron-builder.yml`:
  - `appId: com.chaeyn.classify`
  - `productName: Classify`
  - `executableName: Classify`
  - `protocols`: register both `classify` (primary) and `maru` (compatibility) schemes.
  - `mac.provisioningProfile`: point to the `com.chaeyn.classify` Developer ID provisioning profile provided by Release (keep build script check clear if missing).
  - `mac.extendInfo` usage descriptions (`NSCalendarsUsageDescription`, `NSMicrophoneUsageDescription`, etc.): update "Maru" to "Classify".
  - `publish.url`: keep `https://releases.maru.chaeyn.com/desktop/0/latest` until `releases.classify.chaeyn.com` is live and mirroring the same feed, so existing `Maru.app` installs auto-update cleanly.
- `.github/workflows/desktop-build.yml` and `.github/workflows/desktop-beta-build.yml`: update `Maru.app` assertions and artifact checks to `Classify.app`.

#### 2.2 Protocol scheme compatibility (`classify://` and `maru://`)

- `apps/desktop/src/main/sign-in-return.ts`:
  - Primary `RETURN_SCHEME = 'classify'`, plus `LEGACY_RETURN_SCHEMES = ['maru']` (or a `RETURN_SCHEMES` set containing `'classify'` and `'maru'`).
  - `isReturnUrl`, `returnTarget`, `inviteGateway`, and external-link checks accept both `classify://` and `maru://` so existing OAuth redirects, invites, and document links keep working.
  - `bench-mode.ts` registers `classify` (and `maru` if not already registered) as default protocol client.
- `apps/desktop/src/main/mac-server/role.ts` and `service.ts`: recognize both `classify://` and `maru://` reach URLs when comparing primary server records.

#### 2.3 Safe `userData` migration (`apps/desktop/src/main/identity.ts`)

Current `migrateUserData` returns early whenever `target` already contains any file in `CLASSIFY_ENTRIES`. On macOS, a stale pre-rename `~/Library/Application Support/Classify` folder can already exist alongside a newer active `~/Library/Application Support/Maru` folder; returning early would silently load stale data.

Rules for `migrateUserData(appData, target)`:

1. Add `['Maru']` as the first entry in `LEGACY_DIRS` (ahead of `['@chaeyn', 'maru-desktop']` and `['@maru', 'desktop']`).
2. Use a one-time marker file `.migrated-from-maru` inside `target`:
   - If `target/.migrated-from-maru` already exists, migration already ran; run `migrateSettingsFileNames(target)` and return `{ from: null, copied: [] }`.
3. When `target/.migrated-from-maru` does **not** exist:
   - Look for the first directory in `LEGACY_DIRS` that has at least one entry in `CLASSIFY_ENTRIES`.
   - If found (e.g. `<appData>/Maru`) and `target` already has stale pre-rename data (no `.migrated-from-maru` marker):
     - If `target` has no active newer data, or when migrating from `Maru` whose newest `device.json` / `connection.json` mtime is newer than `target`'s (or `target` lacks `device.json`), remove/replace stale `CLASSIFY_ENTRIES` and `Local Storage` in `target` (or clear the stale target folder cleanly) before copying from `Maru`, so stale pre-rename `Classify` data is never silently loaded.
     - Copy all present `CLASSIFY_ENTRIES` plus `Local Storage` (if present in source) with `recursive: true`, `force: true`, `preserveTimestamps: true`.
     - Write `target/.migrated-from-maru` (e.g. JSON with `{ from, at }`).
   - If no legacy directory has `CLASSIFY_ENTRIES`, leave `target` untouched (fresh install) and write `.migrated-from-maru` only if `target` already has `CLASSIFY_ENTRIES` or after migration completes.
4. Keep `migrateSettingsFileNames(target)` running on every call as today.
5. Never delete the source `Maru` folder during app startup migration, so rollback to a previous `Maru.app` build remains safe.

#### 2.4 macOS Keychain / `safeStorage` recovery

Electron's `safeStorage` stores its encryption key in macOS Keychain under `<APP_NAME> Safe Storage`. Changing `APP_NAME` from `Maru` to `Classify` (and `appId` to `com.chaeyn.classify`) means previously sealed tokens in `connection.json` / `device.json` (copied from `Maru`) cannot be decrypted by the new Keychain entry.

- Every caller of `secrets.decryptStringAsync` (`apps/desktop/src/main/connection/*`) must catch decryption errors cleanly (never crash startup or leave the app in a broken loop).
- On decryption failure of a stored credential/token, log a clear diagnostic line (never logging ciphertext or secrets), treat that credential as absent/needs-reconnect, and surface the normal reconnect/pair flow in the UI so the user can re-authenticate once and re-seal under `Classify Safe Storage`.
- Keep the existing `boundedSecrets` 10 s timeout protection intact.

#### 2.5 macOS helper bundle display names

- `apps/server/src/desktop/cua-bundled.ts` and `mac-permissions.ts`: recognize both `com.chaeyn.classify*` and legacy `com.chaeyn.maru*` bundle IDs when mapping to display names ("Classify", "Classify Server").

### Phase 3: CLI alias, mobile identity, Cloudflare domains, and repo URLs

#### 3.1 Server & CLI (`apps/server`)

- `apps/server/package.json`: expose both binaries in `bin`, with `classify` as the primary name:
  - `"classify": "./dist/cli/bin.js"`
  - `"maru": "./dist/cli/bin.js"`
- `apps/server/src/cli/**`: all user-facing usage, error prefixes (`classify:`), hints, help text, and the main command name use `classify`. `argv[0]` is not part of parsing, so `maru --help` keeps working. `scripts/install.sh` links both `~/.local/bin/classify` and `~/.local/bin/maru` and keeps its existing output lines.
- macOS desktop CLI link (`apps/desktop/src/main/mac-server/cli-link.ts`): the primary link is `~/.local/bin/classify`; `linkCli` also creates or updates the sibling `~/.local/bin/maru` pointing at the same launcher, checks both paths for foreign programs before writing, and `checkCli` and `loginCommandV` use `classify`.
- Bot prompts and skill (`apps/server/src/loop/context.ts`, `wakes/prompts.ts`, `bots/templates.ts`, `skills/classify/SKILL.md`): bots see `# Classify`, `classify ...`, and `skill:classify`. `readSkill(dataDir, "maru")` resolves to the shipped `classify` skill, falling back to a literal `maru` skill only when `classify` is missing. The `MARU_COMMANDS_TEXT` export name stays for callers.
- Command parsers, run cards, timeline helpers, quick and read-only shell checks, free-command detection, and eval matchers accept both `classify` and `maru` commands; the run-card approval address stays `"maru"`, and `--help` eval output renders `usage: classify <command> [options]`.
- `apps/server/src/daemon/paths.ts` (`resolveDataDir(env, home)`):
  1. If `env.CLASSIFY_HOME?.trim()` is non-empty, return `resolve(override)`.
  2. Else if `env.MARU_HOME?.trim()` is non-empty, return `resolve(override)`.
  3. Else if `existsSync(join(home, '.classify'))`, return `join(home, '.classify')`.
  4. Else return `join(home, '.maru')`.
  - This guarantees existing `~/.maru` servers keep using `~/.maru` without silently creating an empty `~/.classify`.
- Keep `DATABASE_FILENAME = "maru.db"` and existing systemd/launchd unit names compatible unless explicitly migrated.

#### 3.2 Mobile app (`apps/mobile`) and APNs (`apps/server`)

- `apps/mobile/app.json`:
  - `expo.name`: `"Classify"`
  - `expo.slug`: `"classify-mobile"` (verify EAS project linkage before changing if EAS is used)
  - `expo.scheme`: `["classify", "maru"]` (or primary `"classify"` with `"maru"` alias)
  - `expo.ios.bundleIdentifier`: `"com.chaeyn.classify"`
  - `expo.android.package`: `"com.chaeyn.classify"`
  - Update permission strings (`photosPermission`, etc.) from "Maru" to "Classify".
- `apps/server/src/push/sender.ts`: update `CHECK_TOPIC` to `"com.chaeyn.classify"` once Release has provisioned the unified APNs certificate/key.

#### 3.3 Cloudflare Workers and domains (`workers/*`)

- Add custom domains alongside existing `*.maru.chaeyn.com` routes (do not remove `*.maru.chaeyn.com` during transition):
  - `workers/install`: add `classify.chaeyn.com`. `releases.classify.chaeyn.com` is a custom domain on the `maru-releases` R2 bucket (not a route on this Worker), like `releases.maru.chaeyn.com`.
  - `workers/relay`: add `relay.classify.chaeyn.com`.
  - `workers/google-mcp`: add `google.classify.chaeyn.com` (update OAuth client metadata / redirect URIs in Google Cloud Console before switching `ISSUER`).
- `.github/workflows/site-publish.yml`: verify `https://classify.chaeyn.com/` (and keep `maru.chaeyn.com` redirect check if applicable).

#### 3.4 GitHub repository rename (`chaeyn/maru` → `chaeyn/classify`)

- Update repository URLs in `package.json`, `README.md`, `README.ko.md`, `apps/web/*`, and release/update links after the GitHub rename.

### Phase 4: Internal names (#2438)

Internal code identifiers, private npm workspace package names (`@chaeyn/classify-*`, root package `classify`, `packages/classify-jobs`), the mobile native module (`classify-selectable-text`, `ClassifySelectableText*`), assets, scripts, fixtures, and documentation filenames use Classify. Compatibility names stay unchanged: installer, service, and external `MARU_*` environment variables, `mcp__maru__*`, `~/.maru`, `maru.db`, the `maru` CLI alias, `skill:maru`, `maru://`, the legacy `maru.json` plugin manifest fallback, legacy plugin and skill names (`maru-brief`, `maru-mail-send`, `maru-jobs`), tmux runtime names, protocol wire headers and token prefixes, and stored browser/OS keys. Internal and test-only environment variables use `CLASSIFY_*`.

## Security and approvals

- Never fall back to storing unencrypted tokens when `safeStorage` fails after the app identity change; always re-prompt/re-pair and re-seal under `Classify Safe Storage`.
- Never log decrypted or encrypted secrets during migration or recovery.
- Changing macOS `appId` resets macOS TCC permissions (Calendar, Reminders, Contacts, Mail, Microphone, Accessibility); note this in the beta release notes so users know to re-grant permissions once.

## Test plan

1. **Unit tests (`apps/desktop/src/main/identity.test.ts`):**
   - Fresh install with no legacy dirs creates no spurious migration.
   - Active `Maru` dir with no `Classify` dir copies `CLASSIFY_ENTRIES` + `Local Storage`, runs `migrateSettingsFileNames`, and writes `.migrated-from-maru`.
   - Active `Maru` dir when a stale pre-rename `Classify` dir already exists (without `.migrated-from-maru`) overwrites stale data with `Maru` data and writes `.migrated-from-maru`.
   - Second launch after `.migrated-from-maru` exists is a no-op and does not overwrite newer `Classify` edits.
   - Source `Maru` directory is not deleted.
2. **Unit tests (`safeStorage` recovery):**
   - Simulated `decryptStringAsync` rejection returns a clean unauthenticated/reconnect state without throwing unhandled rejections.
3. **Unit tests (`sign-in-return.test.ts`, `bench-mode.test.ts`, `external-link.test.ts`):**
   - Both `classify://` and `maru://` URLs are accepted for sign-in returns, document links, and invite gateways.
4. **Unit tests (`apps/server/src/daemon/paths.test.ts`):**
   - `resolveDataDir` precedence: `CLASSIFY_HOME` > `MARU_HOME` > existing `~/.classify` > `~/.maru`.
5. **Release / manual smoke test (Maru Release):**
   - Signed and notarized `Classify.app` launches on macOS with an existing `~/Library/Application Support/Maru` and stale `Classify` folder, migrates cleanly, handles Keychain re-seal gracefully, and connects to the server.
   - Auto-update from `Maru.app` to `Classify.app` via the beta feed works.
