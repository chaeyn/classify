# 0082. Push notifications on the iPhone

- Status: accepted (with the first implementation)
- Date: 2026-12-13
- Updated: 2026-12-14 for #1876 (no phone push while a desktop is active); 2027-01-01 for #2773 and #2774 (APNs and mobile badges count only visible main chats, teams and unexpired pending approvals; mobile re-syncs on resume and reconnect)
- Issue: #1788
- Related: spec [0072](0072-mobile-app.md) (the mobile app), spec [0024](0024-notifications-and-unread.md) (notices, unread, gating), spec [0081](0081-approvals-away.md) (approvals away from the Mac), spec [0053](0053-secret-card.md) (secret card), spec [0027](0027-classify-server.md) (pairing, methods), spec [0048](0048-joint-update.md) (feature lists), [ADR 0046](../adr/0046-apns-sender-and-key.md)

## Goal

The owner's iPhone shows a notification when a bot replies, a turn fails, or a bot waits for an approval, while the Maru app is closed or shows another chat. Maru Server sends it through Apple Push Notification service (APNs). The APNs key never leaves the sealed secret store.

## User stories

- A bot asks me for the APNs key with a secret card (`maru ask --secret "APNs key" --to account:apns/<TEAM ID>.<KEY ID> "<why>"`). I paste the `.p8` file into the card on any paired app. The server checks the key with APNs first, and a refused key shows "APNs check failed: <reason>. Nothing was saved."
- I pair the phone. Right after pairing, the app asks to send notifications. I allow it, and the app registers its device token with the server.
- A bot finishes a reply while the app is in the background. The lock screen shows the bot's name and the first line of the reply, cut at 100 characters. The app icon's badge shows my unread replies in visible chats and teams plus waiting approvals that have not expired. Tapping the notification opens that chat.
- The app is open on that chat: no notification. The app is open on another chat: the server sends it, and the app shows the banner.
- A bot waits for an approval: one notification "Needs your approval", or the approval's summary when previews are on.
- Settings → Notifications turns notifications off (the server forgets the token) and "Show message preview" off (the body becomes "New message", "Reply failed", "Needs your input", or "Needs your approval").
- I work on my Mac, and my phone stays quiet. After the Mac has been idle for the timeout I chose (10 minutes by default), the next reply goes to the phone. Quitting Maru on the Mac resumes push at once.
- I revoke the phone in Settings → Devices. The server forgets its token in the same step.

## Scope

| In | Out |
| --- | --- |
| APNs over HTTP/2 with token auth (a `.p8` key) | Certificate auth |
| Sandbox and production per device token | Android and FCM (the token row and the client interface leave the seam) |
| Replies, failed turns, input requests, approvals (never a Worker status line, #1814) | Backup notices, per-bot mute on the phone, reply from a notification |
| One thread per conversation, badge = unread + waiting approvals | Notification service extensions, rich media |
| Settings: notifications on/off, preview on/off | Phone notification settings on the desktop beyond the idle timeout |
| No phone push while a desktop app is active (spec 0024) | Push while a desktop is active, for any reason |

## Design

### The key

The secret card target `account:apns/<TEAM ID>.<KEY ID>` takes the `.p8` file. Both ids are 10 capital letters or digits. The target reuses the `account:` form, so the protocol's target pattern stays the same and an older app still reads the card, as `account:exa/...` and `account:typesafe/...` do.

On Save the server:

1. Normalizes the text. The card's field is one line, so newlines may be gone: the `BEGIN`/`END` lines and all white space are dropped, the rest is decoded from base64 and read as a PKCS #8 key. It must be an EC P-256 key, else `invalid_params` with a fixed message that never repeats the value.
2. Checks the key: it signs a token and sends one request to the production origin for a device token of 64 zeros. A `403` refuses the Save with "APNs check failed: <APNs reason>. Nothing was saved." A `5xx` or no answer refuses the Save as `unavailable`, since it says nothing about the key. Any other answer, such as `400 BadDeviceToken`, means APNs took the key.
3. Seals one entry, `apns`, holding `{ teamId, keyId, key }` with the key as PEM. No database column holds any of it.

The card stores `last4` as empty for this target, and `--check` is refused on it (the check always runs).

### Device tokens

Migration 79 adds `push_tokens (device_id PRIMARY KEY REFERENCES devices, token, environment 'sandbox' | 'production', topic, preview, updated_at)`.

| Method | Params | Result |
| --- | --- | --- |
| `push.register` | `{ token: hex, 64..200, environment: "sandbox" \| "production", topic: bundle id, preview: boolean }` | `{}` |
| `push.unregister` | `{}` | `{}` |
| `push.viewing` | `{ conversation: id \| null }` | `{}` |
| `push.activity` | `{ active: boolean }` | `{}` |

- Only a paired `client` device that is not revoked may call them. A bot turn, the local CLI, and a joined computer get `forbidden`, the rule of `approval.resolve` (spec 0081).
- `push.register` stores or replaces the caller's one row. The app calls it on every connect, so it is idempotent. `push.unregister` deletes the row and is idempotent too.
- `device.revoke` deletes the device's row in the same transaction.
- `push.viewing` is kept in memory on the connection that sent it, so it is gone when that socket closes. It needs no database and is allowed while the main device moves, like `document.open`.
- `push.activity` is the desktop app's report for phone push. It is kept in memory on the connection that sent it, so a closed socket forgets it at once. The desktop sends `{ active: true }` as a heartbeat while the person uses the computer, `{ active: false }` when the system has been idle for the timeout in Settings → Notifications, and `{ active: false }` again on quit. It is allowed while the main device moves, like `push.viewing`.
- The methods have no `maru` command. They are in the server's feature list (spec 0048). The app calls `push.register` on every connect and stays quiet on `unknown_method` from an older server.

### When the server sends

An in-process hub subscriber reads `notice` and `approval` events, starting at the newest `seq`, so nothing old is sent after a restart.

- A `notice` of kind `reply`, `failed`, or `input` (spec 0024) is sent. `backup` and `worker` are not.
- An `approval` whose state is `pending` is sent once per approval id.
- Each registered device is skipped while one of its sockets reports viewing the notice's conversation. A device that is offline, in the background, or on another chat gets the push.
- Nothing is sent while any desktop app of the account is active. The server treats a desktop as active for 2 minutes after its last `{ active: true }` heartbeat. A desktop that reports `{ active: false }`, closes its socket, or stops answering heartbeats stops suppressing push, so the next notice goes to the phone. Desktop notifications are unchanged (spec 0024).

The payload, built by one pure function:

```json
{
  "aps": {
    "alert": { "title": "<bot name>", "body": "<preview or generic body>" },
    "thread-id": "<conversation id>",
    "badge": 3,
    "sound": "default"
  },
  "conversation": "<conversation id>"
}
```

- The body is the notice's first line as plain text (Markdown dropped, as on the desktop), cut to 100 characters with an ellipsis. With preview off, or with no text, it is the generic body of spec 0024. An approval's body is its summary. Tool output, file contents, and private-folder data never reach it: the notice carries only the first line the person would see in the chat.
- `badge` is the sum of the unread counts of the non-hidden bots' `main` conversations and all `team` conversations, plus approvals still pending and unexpired, the same sum as the desktop's Dock badge. A hidden bot's `main` conversation does not add to it; its team conversations do (spec [0089](0089-hidden-bots.md)). `worker`, `briefing`, `quick`, and `seat` conversations do not add to it.
- An approval outside a conversation has no `thread-id` and no `conversation`.

### The APNs client

- HTTP/2 with Node's `http2`, one session per origin, opened again after `close` or `goaway`. Origins: `https://api.push.apple.com` for a `production` token and `https://api.sandbox.push.apple.com` for a `sandbox` token. Tests pass their own.
- Headers: `authorization: bearer <JWT>`, `apns-topic: <the row's topic>`, `apns-push-type: alert`, `apns-priority: 10`.
- The JWT is ES256 with `kid` = key id, `iss` = team id, and `iat`. It is reused for 40 minutes and signed again when the key changes.

| Answer | What the server does |
| --- | --- |
| 200 | Nothing more |
| 410, or 400 with `BadDeviceToken` or `DeviceTokenNotForTopic`, or `Unregistered` | Deletes that device's row (only if the token is still the one sent) and logs one line with the device id |
| 403 | Logs one line and sends nothing more until the key is saved again |
| Anything else, or no answer | Logs one line with the device id, the status, and the reason, and drops that push |

With no `apns` entry, or a locked store, nothing is sent and nothing is logged.

### The app

The app (`apps/mobile/`, spec 0072) uses `expo-notifications`:

- Push runs on iOS builds only: not on Android, in Expo Go, or in demo mode.
- On each connect the app sends `push.viewing`, then `push.register` (or `push.unregister` when notifications are off). The first connect after pairing asks for permission, so the app never asks at first launch. An `unknown_method` answer from an older server stops push calls until the next connect, with no notice.
- It reads the native APNs token with `getDevicePushTokenAsync`, not an Expo push token. The environment comes from `aps-environment` in the app's embedded provisioning profile (`development` registers `sandbox`, `production` registers `production`). Where the profile says nothing, a debug build registers `sandbox` and any other build `production`. The JavaScript `__DEV__` flag alone describes the bundle, not the signing, so it is only the fallback. The topic is the running app's bundle id.
- It calls `push.viewing` with the open chat while a chat is focused and the app is active, and `null` when it leaves the chat or goes to the background, and again after each reconnect. A notification that arrives in the foreground for the open chat is not shown.
- Tapping a notification opens its conversation, also on a cold start (`getLastNotificationResponseAsync`). The app reads `conversation` from the push payload.
- Settings → Notifications, right after General, holds "Notifications" and "Show message preview" (on by default). Changing preview registers again. Disconnecting from the server sends `push.unregister` first.
- While connected with permission, the app sets the icon badge to its own sum: visible `main` and `team` conversations (a hidden bot's `main` is left out; worker transcripts, seat rows, quick chats, and briefings are excluded) plus pending approvals whose `expiresAt` is still in the future. A timer re-evaluates at the earliest approval expiry so an expired approval drops without an event. The app applies the badge again on returning to the foreground and on connection or reconnect transitions, even when the count is unchanged or 0, so a value set by a pushed payload does not stay on the icon. Badge updates stay off in demo mode, Expo Go, and without notification permission.
- The bundle id is `com.chaeyn.classify`. `APP_VARIANT=development` (the EAS `development` profile) makes it `com.chaeyn.classify.dev`. The `expo-notifications` config plugin adds the `aps-environment` entitlement.

## Security

- The `.p8` key lives only in the sealed entry `apns`. It is never in a database row, a log line, an error, an event, an audit row, or the card (`last4` is empty).
- The JWT and the device token are never logged, returned in an error, or stored outside `push_tokens.token`. Log lines name the device id only. An APNs reason is shown only when it is a plain word.
- A push carries the first line of a message the person already receives, or a generic body when preview is off. It never carries tool output, file contents, or private-folder data.
- Only a paired phone can register a token, so a bot cannot redirect notifications.

## Test plan

Server tests run against a fake APNs server (`http2.createServer` on 127.0.0.1) that verifies the JWT with the test key's public key (`apps/server/src/push/push.daemon.test.ts`, `core.test.ts`):

- The secret card seals a key APNs accepts, and the key text and the JWT are in no database row, no file under the data directory, and no log line. A key pasted as one line works. A 403, a 5xx, or a text that is not a P-256 key stores nothing.
- `push.register` replaces the token, `push.unregister` stops pushes, a bot turn, the local CLI, and a joined computer are `forbidden`, and revoking the phone deletes its row.
- A reply sends one push with the title, a body of at most 100 characters, the thread, the badge, and the topic, to the sandbox or the production origin by the token's environment. The JWT is reused for the next push.
- The badge counts the unread counts of non-hidden `main` and all `team` conversations, plus unexpired pending approvals. Worker transcripts for hidden and visible owners, `briefing`, `quick`, `seat`, hidden `main`, and expired approvals stay out, and a push with no visible unread carries a zero badge.
- Viewing the conversation suppresses the push; viewing another one, or a closed socket, does not.
- An active desktop suppresses the push; `{ active: false }`, a closed socket, or a lost heartbeat sends it again. A bot turn, the local CLI, and a joined computer cannot report activity.
- Preview off sends the generic body. An approval sends one push.
- 410 deletes the row, and the next reply sends nothing to that device.
- No key: nothing is sent or logged. A 403 stops sending until the key is saved again.
- The server lists the push methods in its feature list.
- App: `npm run typecheck` and `npm run lint` in `apps/mobile/`; `node --test apps/mobile/src/lib/unread.test.ts apps/mobile/src/lib/badge.test.ts` for the mobile badge sum and resume/reconnect/0 re-sync with a fake notifications module.

### Not verified on a device

Nothing here has run on an iPhone or against Apple's servers. The APNs requests follow Apple's documentation and pass against the fake server only. A development build with the entitlement, a paired phone, and a real key are needed to check delivery, the badge, tap-to-open, and foreground suppression.
