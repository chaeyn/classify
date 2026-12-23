# 0008. Gateway connection settings

- Status: superseded by [spec 0027](0027-classify-server.md) §2.9 (devices) and §2.13 (what changes in the app); kept as the historical record
- Milestone: P (public alpha) / desktop
- Issue: #51 (URL + token), #57 (Cloudflare Access), #60 (device pairing)
- Related: PRODUCT.md §4 (security), §5.1 (external access), spec 0001 (assistant panel), spec 0003 (approvals), ADR 0006

Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

Updated 2026-11-24: the desktop stores the device key in `userData/device.json` and Cloudflare Access in `userData/connection.json`. On startup it renames `gateway-device.json` and `gateway-connection.json` when the new file is absent, so an upgraded app keeps pairing and Access.

## Goal

This spec records the Gateway connection screen the desktop app shipped. That screen is removed: the server listens on loopback only, a same-machine client uses the Unix socket, and another device pairs with a one-time code that expires in ten minutes (`maru device add`, `maru device pair <name>`, `POST /pair`). There is no Gateway URL, token, or scope to enter. Spec 0027 §2.9 and §2.13 supersede this spec; the sections below stay as the historical record.

## Problem

The app read the Gateway token from `OPENCLAW_GATEWAY_TOKEN` or from `~/.openclaw/openclaw.json`. On a client Mac that file holds the token of a different, local Gateway, so the connection to the remote Gateway failed. The approvals module read only the environment and showed "token missing". Finder and Dock launches do not inherit shell variables, so the workaround needed `open --env` or `launchctl`.

A Gateway published as `wss://` behind Cloudflare Access also needs the Access service token headers on every WebSocket upgrade. Those credentials belong in the same connection settings, encrypted like the Gateway token.

A remote Gateway also requires device pairing. Loopback connects are approved silently, but a connect through a tunnel is remote, so the Gateway answers `pairing-required` until the owner approves the device. The bridge kept its device key in a plain-text file and stopped retrying after the first pairing failure, so Maru never got past that answer.

## User stories

- I enter the Gateway URL and token once in Settings, test them, and save. The assistant and approvals reconnect right away.
- I can replace or clear the token, but I can never read it back from the UI.
- For a remote Gateway behind Cloudflare Access, I also save the Access Client ID and Client Secret. Test connection tells me when Access rejected the request, when Gateway auth failed, or when the host is unreachable.
- When the app has no working connection, I see what to do instead of a blank window.
- The first time I connect to a remote Gateway, Maru tells me it is waiting for approval and shows the exact command to approve it. I approve once on the Gateway host, and Maru connects without a restart.

## Scope

| In | Out |
| --- | --- |
| One main-process connection module for the assistant and approvals | Several saved Gateways or profiles |
| Token and optional Cloudflare Access pair in Electron `safeStorage`, encrypted at rest | Password auth |
| Settings → Connection: URL, token, Access Client ID/Secret, Test connection, Save, live status | Starting or managing an SSH tunnel from the app |
| Connect empty state in the main window | Plain-text storage when the OS has no keyring |
| Access headers on `wss://` non-loopback WebSocket upgrades | Sending Access headers to loopback or `ws://` URLs |
| One device identity per install, its key encrypted in `safeStorage`, shared by every connection | Approving the pairing request from inside Maru |
| Pairing wait state with retry and backoff, device tokens stored per Gateway | Admin or pairing scopes |

## Design

### Resolution order

The main process resolves `{ url, token, cloudflareAccess, source }` in this order:

1. **Saved settings.** When saved, they win as a unit. A cleared token or Access field stays cleared and never falls back.
2. **Environment.** `MARU_GATEWAY_URL`, `OPENCLAW_GATEWAY_TOKEN`, and optional `MARU_CF_ACCESS_CLIENT_ID` / `MARU_CF_ACCESS_CLIENT_SECRET` (both Access vars required together).
3. **Local OpenClaw config.** The `gateway.auth.token` in `~/.openclaw/openclaw.json`, only when the URL is loopback and nothing is saved.

The default URL is `ws://127.0.0.1:18789`. "Keep" in a draft keeps the saved secret. It keeps an environment or local secret only while the URL stays the same, so a local token never follows a remote URL.

### Storage

`userData/gateway-connection.json` (mode 0600) holds `{ version, url, token, cfAccessClientId, cfAccessClientSecret }`. Secret fields are the base64 output of `safeStorage.encryptStringAsync`, which the macOS Keychain backs. When `safeStorage` reports no encryption, saving a secret fails with a clear message, and the Connection section says the OS has no secure storage. See ADR 0006.

### Cloudflare Access headers

When both Access credentials are set and the Gateway URL is `wss://` and not loopback, the Node bridge passes `CF-Access-Client-Id` and `CF-Access-Client-Secret` as `edgeAuthHeaders` on the WebSocket upgrade (via `@openclaw/gateway-client`). Loopback and `ws://` URLs never receive them.

### Device identity and pairing

Maru connects as an operator UI client: client id `gateway-client`, mode `ui`, display name "Maru (desktop)", role `operator`, and the scopes `operator.read`, `operator.write`, `operator.approvals`, and `operator.admin` (needed for `cron.update` / `cron.run` from the Activity rail). Every connect, loopback included, carries the device identity and signs the Gateway's `connect.challenge`. The `@openclaw/gateway-client` package builds and signs the payload. Maru generates the Ed25519 key pair and supplies the storage callbacks.

- **Identity.** One key pair per install, generated on first launch. `userData/gateway-device.json` (mode 0600) holds the device id, the public key, and the private key sealed with `safeStorage`. The device id is the SHA-256 of the raw public key. Only the main process decrypts the private key. Without secure storage, Maru uses a key for the current run only and writes nothing, so a remote Gateway asks for approval again after a restart.
- **Device tokens.** After approval the Gateway issues a device token in `hello-ok`. Maru seals it in the same file, keyed by the Gateway origin and role, so a token from one Gateway is never sent to another.
- **Waiting for approval.** When connect fails with `PAIRING_REQUIRED` and this device has never been approved (no saved device token / scopes), the assistant and approvals connections close and retry with backoff (1 s growing to 30 s). The Gateway reuses the pending request for the same device. The UI shows "Waiting for approval on your Gateway", the short device code, and `openclaw devices approve <request id>`. The next retry after approval connects normally.
- **Scope upgrade fallback.** When connect fails with `PAIRING_REQUIRED` because Maru asked for more scopes than this device already has (typically adding `operator.admin` after an older pairing with read/write/approvals), Maru reconnects immediately with the saved approved scopes. Chat, sessions, runs, and approvals keep working. A non-blocking banner reads "Routine and memory editing need operator.admin approval — request \<id\>" with a Retry approval action. Maru retries the full-scope connect every 5 minutes and on that action. Memory write and routine edit UI already degrade through missing-scope errors until the owner approves the upgrade. First-time pairing (no saved scopes) is unchanged.
- **Revoked or removed device.** The Gateway answers `AUTH_DEVICE_TOKEN_MISMATCH` or `PAIRING_REQUIRED`. The client clears the stale device token, and the retry loop sends a fresh pairing request. If a fallback connect with saved scopes also gets `PAIRING_REQUIRED`, Maru treats it as real pairing and shows the waiting state.
- **Shared identity.** The assistant, approvals, and Test connection all open their bridge through one main-process function with one device registry, so the Gateway sees one Maru device.

### IPC

Typed channels in `src/shared/connection.ts`:

| Channel | Direction | Payload |
| --- | --- | --- |
| `connection:get` | renderer → main | returns `ConnectionView` |
| `connection:save` | renderer → main | `{ url, token, cfAccessClientId, cfAccessClientSecret }` → `SaveResult` |
| `connection:test` | renderer → main | same draft → `ok \| pairing-required \| failed \| invalid`. `pairing-required` carries the request id and device id. `failed` carries a `ConnectionProblem`. |
| `connection:copy-diagnostics` | renderer → main | puts the diagnostics report on the clipboard |
| `connection:open-logs` | renderer → main | opens `userData/logs` |
| `connection:changed` | main → renderer | `ConnectionView` |

`ConnectionView` is `{ url, hasToken, hasCfAccessClientId, hasCfAccessClientSecret, source, status, canSaveToken, deviceId, deviceUnsavedReason }`. The device id is a public-key hash, not a secret. Secrets go from renderer to main only on save or test, and main never sends them back. Save and test accept calls only from the main window.

### Reconnect

Every save fires a config change. The assistant service drops its bridge and connects with the new settings. Approvals dispose their service and bridge and open new ones. The app does not restart.

### Test connection

Test opens a throwaway bridge with the draft settings and waits up to 8 s. It returns the same `ConnectionProblem` the live status uses (next section), or `timeout` when nothing answers.

### Connection problems

Nothing that stops a connection is reported as a bare "connection lost". The bridge keeps the error of the failed attempt (`message`, error `code`, HTTP status of a rejected upgrade) on its `reconnecting` status. The main process maps that, a pause detail code, or a bridge that cannot be built to a `ConnectionProblem { code, detail }`:

| Code | From |
| --- | --- |
| `dns` | `ENOTFOUND`, `EAI_AGAIN` |
| `tls` | `CERT_*`, `ERR_TLS_*`, self-signed chains |
| `timeout` | `ETIMEDOUT`, or Test getting no answer in 8 s |
| `unreachable` | refused, unreachable host, any other socket error |
| `upgrade-rejected` | the upgrade got an HTTP answer other than 401 or 403 |
| `access-rejected` | `EDGE_ACCESS_REJECTED` pause, or a 401 or 403 upgrade |
| `gateway-auth-failed` | an `AUTH_*` pause detail code |
| `gateway-refused` | any other pause, or approvals that cannot load |
| `insecure-url` | the Gateway client refused plain `ws://` to a remote host |
| `invalid-config` | the bridge could not be built from the settings |
| `identity-unavailable` | reserved for a device identity that cannot be created |
| `app-error` | the renderer could not reach the main process |
| `closed` | a live connection dropped; detail is the close code and reason |

`ConnectionState` carries it on `reconnecting` and `unavailable`, and the approvals link carries it on `offline`. `src/shared/problems.ts` holds the headline and next action for each code. DESIGN.md shows how the UI presents them.

### Secure storage on macOS

On macOS, Electron's async `safeStorage` waits for the Keychain and never answers "unavailable". A Keychain that stalls on a prompt would hold startup before any window or connection. Every secure storage call therefore has a 10 s deadline. A stall or a refusal falls back to an in-memory device identity, and `deviceUnsavedReason` names the cause in Settings, the log, and `--diag`.

### App identity and data folder

`app.setName('Maru')` runs before ready, and `userData` is `<appData>/Maru` (`~/Library/Application Support/Maru` on macOS, `~/.config/Maru` on Linux). Menus, notifications, the Keychain prompt, and the folder all say "Maru". On the first launch with this folder, Maru copies its own files (`gateway-*.json`, `runs-settings.json`, `approvals-audit.jsonl`, `audit/`, `logs/`) from `@chaeyn/classify-desktop`, else `@maru/desktop`. It copies once, only while the new folder has none of them, and never changes or deletes the old folder. Sealed secrets that the new name's Keychain or keyring entry cannot open count as unreadable. Maru keeps the sealed connection fields and creates a new device identity, which the Gateway owner approves once more.

### Log and diagnostics

`userData/logs/main.log` (mode 0600, rotated to `main.1.log` at 512 KB) records startup with version and build commit, the data-folder copy, the resolved connection (URL, source, whether a token and Access pair are set), device identity storage, and each status change with its problem. Every line passes through redaction: the current token and Access pair are replaced wherever they appear, and credential-looking headers and fields are masked.

The diagnostics report holds the version and build commit, data folder (home shown as `~`), settings source, whether secrets are set, secure storage, device code and whether it is saved, status, and the last 20 log lines. When connected (or a `--diag` attempt succeeds) on approved scopes after a scope-upgrade pairing, the report also lists the scopes in use and the pending upgrade (missing scopes and request id). Settings → Connection copies it. `Maru --diag` prints it to stdout with the result of one real connect attempt (with the same scope fallback as the live connection) instead of the status, and exits 0 when the Gateway answered (`ok` or pairing required), 1 otherwise. The build commit comes from `GITHUB_SHA` or `git rev-parse` at build time, with `-dirty` for uncommitted changes, so two builds with the same version can be told apart.

### UI

DESIGN.md covers the Connection form (including the Cloudflare Access card), the connect empty state, and the connection banner link.

## Security and approvals

- The Gateway token, the Access pair, the device private key, and device tokens never reach the renderer, `main.log`, the diagnostics report, `--diag` output, or a file in plain text.
- Maru never approves its own pairing request and never asks for `operator.pairing` (approving other devices). It does request `operator.admin` so memory writes and cron controls work once the Gateway grants it; until then it falls back to previously approved scopes.
- Saving connection settings is a local, reversible change, so it does not go through the approval path.

## Test plan

- Unit: resolution order, save and clear with a mock `safeStorage`, restart read-back, the keep-secret rule, no secure storage, Access header gating for loopback/`ws://`, Access-rejected vs auth-failed probe results, the reconnect on save, and an IPC test that no reply or push carries secrets. Device registry: same id across reloads, no plain-text key or token on disk, tokens isolated per Gateway, no secure storage. Assistant and approvals retry after `pairing-required` and keep the pairing state across retries. Scope fallback: full-scope `pairing-required` with saved scopes reconnects without admin, surfaces the pending upgrade, retries full scopes on a timer and on demand; first-time pairing (no saved scopes) still waits. Probe/`--diag` report scopes in use and pending upgrade after fallback.
- Problems: socket failure codes, pause detail codes, and close reasons map to problem codes. The bridge keeps the failed attempt's error on `reconnecting`. A Keychain that never answers or refuses yields an in-memory identity with a reason, not a hang. The log rotates and redacts. The data-folder copy runs once and leaves old folders alone. The diagnostics report holds no secrets or home path.
- Renderer: the empty state opens Connection settings, a DNS failure shows its headline, action, and cause instead of "Connection lost", Copy diagnostics and Open logs folder call main, save sends a replace or clear draft, Access fields save, and an invalid URL disables Save.
- Live: `--diag` under xvfb against a real Access-published Gateway (pairing required, exit 0), an unknown host (`dns`), no Access pair (`access-rejected`), and a wrong token (`gateway-auth-failed`). The built app under xvfb against a real Access-published Gateway. Save through Settings, then reach connected and complete one chat round trip. Confirm Test reports Access rejected without the Access pair. With a new device, confirm `openclaw devices list` shows the pending request, approve it with operator scopes, and confirm the app connects and completes a chat round trip without a restart.

## Open questions

- Linux hosts without a keyring cannot save secrets. An opt-in for Electron's plain-text backend could come later if someone needs it.
