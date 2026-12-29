# 0024. Notifications, Dock badge, and one unread source of truth

- Status: accepted (with first implementation)
- Milestone: M2 Desktop workspace
- Issue: #268 (notifications, unread), #269 (new-messages pill, see spec 0020)
- Related: spec 0020 (thread stick-to-bottom), spec 0021 (Workers), DESIGN.md (Sidebar count badge, Settings)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.
- Updated 2026-12-14 for macOS communication notifications (#1899): the bot avatar is large, the app icon small, with a fallback to Electron's `Notification`.
- Updated 2026-12-16 for catch-up on return (#2085): a blurred window or hidden app marks nothing read; rows that arrive then stay unread until the window is focused.
- Updated 2026-12-29 for #2599: opening a chat always lands at the newest message and follows, so the chat becomes read instead of landing at the NEW divider.

## Goal

The owner hears about a finished bot reply, a request for input without watching the window. The sidebar badge, the Dock badge, and the NEW divider tell the same story about what is unread.

## Problem (audit, 2026-11-18)

| Piece | What existed | Why it did not work as a feature |
| --- | --- | --- |
| System notification | `briefingNotice` in the main process | Fired only for briefing (cron) sessions. Ordinary replies and Workers never notified. Only "window unfocused" was checked, not "another bot is open". |
| Dock badge | `app.setBadgeCount` in approvals | Showed pending approvals only. Unread replies never reached it. |
| Sidebar badge | `CountBadge` with `agent.unread` | Counted unread *sessions*, so five replies from one bot read as 1. |
| NEW divider | `firstUnreadId` with a renderer-only `readAt` | `readAt` lived in renderer memory and was set only when leaving a session, so it disagreed with the badge. |
| Read marking | `markRead` on open and on any change to the open session while focused | Marked read while the user was scrolled up. Replies that arrived while unfocused stayed unread after refocus. |
| Settings | none | No on/off, sound, preview, or mute. |

## User stories

- A bot finishes a reply while Maru is in the background or another bot is open: one macOS notification, title = bot name, body = the plain first line of the reply. Clicking it focuses Maru and opens that bot's chat at the newest message, at the bottom and following, which marks the chat read.
- A Worker the bot started finishes, fails, or needs my input: one notification under the bot's name.
- The conversation I am looking at, focused, never notifies.
- A turn that posts progress messages and then a final reply, or a delivery mirror of the final, gives one notification.
- The Dock badge shows the total unread replies and clears as I read.
- Settings → Notifications: notifications on/off, sound on/off, show message preview on/off, and per-bot mute. The bot's ... menu has Mute / Unmute notifications. Settings persist across restarts.
- macOS Focus / Do Not Disturb applies as for any app. Maru never bypasses it.

## Scope

| In | Out |
| --- | --- |
| Turn-end notices for every conversation (bot chats, routines, team threads) | Notifications for Workers of bots whose Workers pane is not open: the desktop only lists those per open bot (spec 0021) |
| Worker finished / failed, any conversation needing input | Custom sounds, notification grouping per bot, reply-from-notification |
| Dock badge owned by one module (unread + pending approvals) | Windows / Linux taskbar badges beyond what `app.setBadgeCount` does |
| Unread count and read-through `seq` per conversation, kept on the server (spec 0027 §2.3) | Per-device unread counts (the server's values are the same on every device) |
| Settings section + per-bot mute | Per-conversation mute |

## Design

### Unread source of truth (server)

The server stores, per conversation, the read-through `seq` and the count of `assistant` and `card` rows after it (spec 0027 §2.3). An assistant row that carries `exchange` (a bot-to-bot reply) does not count and sends no notice. The client renders those two values:

- `unreadCount`: the server's unread count for the conversation.
- `readThrough`: the conversation's read-through `seq`.

`bot.list` returns the bots and their conversations with each conversation's `readSeq` and unread count, and a `read` event or a `conversation` event updates the roster, which re-broadcasts the index, so every device shows the same numbers without polling.

A conversation is **being read** when it is the open conversation, the window is focused, and the renderer reports that its thread is at the bottom (`following` in spec 0020). A blurred window or hidden app marks nothing read, so rows that arrive then stay unread until the window is focused again. Becoming read (open, refocus, or scrolling back to the bottom) calls `conversation.markRead` with the newest `seq` it has shown; the call sends nothing when the server already reads zero unread or is read through that `seq`, and the other devices update from the `read` event. Leaving a conversation that was being read (opening another chat or pane, or scrolling up from the bottom) also calls `conversation.markRead` with the newest `seq` shown, even when the server reads zero unread. Rows that do not count (progress notes, steps, events, the person's own messages) would otherwise leave the read-through `seq` behind, and a reply that arrived later would put the NEW divider above rows the person already saw (#1781). A routine card counts in the bot's main conversation like a reply (spec [0018](0018-bot-first-conversations.md)); there is no separate briefing count.

The renderer reports the bottom state with `assistant.reading(conversation, atBottom)`. The NEW divider sits above the first assistant row with a `seq` after the `readThrough` captured when the conversation opens, skipping a row that carries `exchange`. Opening or returning to the chat always lands at the newest message and follows, with or without the divider; the divider stays in the thread as a marker while the chat remains unread (for example while the window is unfocused), and scrolling up reveals it. The divider disappears when the server reports no unread messages in the open conversation or accepts a message sent there. The sidebar badge sums `unreadCount` per bot. The Dock badge sums `unreadCount` over all conversations, plus pending approvals, leaving out a hidden bot's `main` conversation (spec [0089](0089-hidden-bots.md)); a hidden bot's row still shows its count in the quiet style.

### Turn coalescing

A `notice` event is the unit of notification (spec 0027 §2.3): the server sends one per finished turn, and it carries the bot, the conversation, the `seq` to open at, a title, and the first plain line of the text. A quiet routine run sends none, and a turn that ended with nothing to show sends none, so the client needs no settle window, grace period, or burst collapse. A hidden bot's `main` conversation sends no `reply` or `worker` notice; its `failed`, `input`, and `approval` notices and every team or seat notice still send (spec [0089](0089-hidden-bots.md)).

A Worker's status line (done, failed, cancelled, stale, needs-input, a pr-watch update) never notifies and never counts as unread, on desktop or on the phone (#1814). It starts a bot turn, and the bot's own reply notifies as usual. The server sends no `notice` for a Worker, a Worker that flips between `running` and `needs-input` makes no notice, and the desktop also drops a Worker status line that an older server sends as `failed` or `input`. A person-facing request for input that is not a Worker status line keeps notifying as `input`.

### Gating

One pure function decides whether a notice is shown:

1. Notifications off → none.
2. The bot (the owner bot for a Worker) is muted, or the notice's conversation is in `mutedTeams` → none.
3. Window focused and the notice's conversation is visible (the open conversation, or a Worker of the open conversation) → none.

Shown notices use `silent: !sound`. With preview off the body is "New message" ("Needs your input"). The body is the first non-empty line with Markdown stripped (headings, emphasis, code ticks, link syntax, list and quote markers), cut to the existing notice length. Electron's `Notification` goes through Notification Center, so macOS Focus applies with no extra code. Each notice gets its own `id` and the conversation's session key as `groupId` (the macOS thread). Reusing one `id` per conversation made macOS remove the old notice before it showed the new one, so the sound played before the banner. Once the new notice is shown, the conversation's older notices are closed, which keeps one per conversation in Notification Center.

Clicking a notice focuses the window and pushes `open-session` for the conversation (the bot's main conversation for a routine card). The view opens at the newest message and follows the bottom, so a focused click marks the conversation read; if the chat stays unread (for example while the window is unfocused), the NEW divider sits above the first unread reply.

### macOS communication notifications (#1899)

On macOS the notice is a communication notification: a small native addon (`apps/desktop/src/main/macos-communication-notifications.mm`, built by `scripts/build-macos-communication-notifications.mjs` for arm64 and x64) posts through `UNUserNotificationCenter` with an `INSendMessageIntent` whose sender `INPerson` carries the bot's avatar as an `INImage`, donates the intent, and applies `content.updating(from:)`. Notification Center draws the avatar large on the left and Maru's app icon small at its lower right, like a messaging app. The title is the bot name, the body is unchanged, and a click opens the same conversation as before.

The avatar is the same `CharacterAvatarIcon` the sidebar and Dock draw, rendered by the renderer as a 96 pt PNG at 2x (192 × 192 px) and sent to the main process over `notice-avatar:drawn`. The main process caches one PNG per bot in `notification-avatars/` under the app's user data directory, keyed by bot and look, and passes its file URL to the addon. A new look replaces the cached file.

The native path is used only when the addon loads, macOS is 11 or later, and the app carries the `com.apple.developer.usernotifications.communication` entitlement. `Info.plist` lists `INSendMessageIntent` in `NSUserActivityTypes`. If the addon or entitlement is missing (a dev build, an unsigned build, an older macOS), the notice falls back to Electron's `Notification` with no error. Linux and Windows always use Electron's `Notification` and are unchanged. An approval notice uses the same native path with the bot name as sender.

The entitlement is on in every Developer ID signed build (release, Beta, and a signed `npm run mac:local`), and off in dev and unsigned builds. It is a restricted entitlement: macOS refuses to start an app that claims it unless an embedded provisioning profile authorizes the signature, and notarization does not check this. Beta `20261214.0-beta.7` claimed it with a profile for another certificate and did not launch (#1912). So the signed app holds all of these:

- The main app is signed with `build/entitlements.mac.app.plist`: the entitlements of `build/entitlements.mac.plist` plus `com.apple.application-identifier` (`SPT4X66Z4V.com.chaeyn.classify`), `com.apple.developer.team-identifier`, and the communication entitlement.
- `build/classify-developer-id.provisionprofile` is embedded as `Contents/embedded.provisionprofile`. It lists the Developer ID certificate the build signs with and grants those entitlements.
- Helpers keep `build/entitlements.mac.plist` and claim no restricted entitlement.

The sign hook checks these before it signs (`apps/desktop/scripts/provisioning-profile.cjs`). The package step fails when the profile does not list the signing certificate (the `CSC_NAME` hash from `CSC_LINK`), has expired, or does not grant an entitlement outside `com.apple.security.*` that the app claims, when the app claims one with no profile, or when a helper would inherit one. A new certificate therefore needs a new profile before the next signed build.

### Phone push (spec 0082)

Maru Server pushes the same notices to a paired phone through APNs ([spec 0082](0082-push-notifications.md)). The rules follow this section, applied on the server:

1. The phone registered a token (notifications on in the app) → it can get a push.
2. A `notice` of kind `reply`, `failed`, or `input`, and an approval that becomes `pending`, are pushed. A backup notice is not.
3. The phone reports the chat it shows with `push.viewing`. While one of its sockets shows the notice's conversation, it gets no push.
4. The desktop app reports activity with `push.activity` (spec 0082). While any desktop app of the account is active, the server sends no push at all, so the phone stays quiet while the person works at the computer. The desktop reports active while `powerMonitor.getSystemIdleTime()` is inside the idle timeout and the app runs, sends a heartbeat every 30 seconds, and reports inactive when the timeout passes and on quit. The server treats a heartbeat as live for 2 minutes, so a lost heartbeat resumes push. Desktop notifications are unchanged.

The idle timeout is "Send to phone after the computer is idle for" in Settings → Notifications: 1, 5, 10 (default), 15, or 30 minutes. It is a desktop setting, stored as `phonePushIdleMinutes` in `notifications.json`; the server never stores it.

With preview off the body is the generic text above ("Needs your approval" for an approval). The badge is the Dock badge's sum: unread counts plus pending approvals. Per-bot and per-team mute stay desktop settings.

### Settings

`notifications.json` under the app's user data directory: `{ enabled, sound, preview, mutedBots, mutedTeams, phonePushIdleMinutes }`, parsed at the boundary like the updater settings. Older files omit `mutedTeams` and read as none, and omit `phonePushIdleMinutes` and read as 10. IPC: `notifications:get`, `notifications:save`, `notifications:changed`. Settings → Notifications holds three switches, the "Send to phone after the computer is idle for" select (1, 5, 10, 15, 30 minutes), and a list of bots with a mute switch each. The bot's ... menu toggles the same `mutedBots` entry. A team's menu toggles `mutedTeams` by that team's session key (`withTeamMuted`), which mutes the team without muting the bot's other chats.

### Dock badge

`main/dock-badge.ts` owns `app.setBadgeCount`. Approvals and the assistant each set their own source; the badge shows the sum.

### Client wiring (spec 0027, task 1.14d)

- **Counts.** Each server conversation (main and team) is a `Session` with `unreadCount` = the server's unread count and `readThrough` = its read-through `seq`.
- **Read marking.** `main/server/unread.ts` marks a conversation read with `conversation.markRead`.
- **NEW divider.** The divider sits above the first assistant row with a `seq` after the `readThrough` captured when the conversation opens (`firstUnreadAfterSeq`).
- **Notifications.** Each `notice` event passes through the same `gateNotice` (enabled, muted bot, muted team, focused and open). With preview off the body is "New message", "Reply failed", "Needs your input", or "Needs your approval". A click opens the notice's conversation, which lands at its newest message and follows the bottom. A team notice, from the leader or from a member's seat, opens the team chat with its roster and routing, not the leader's or the member's own chat.
- **Dock badge.** The `server-unread` source is the server's unread counts of the bots the roster shows, summed with pending approvals.
- **Reactions, edit, and resend** call `message.react`, `conversation.edit`, and `conversation.retry` (1.8d). The `reaction` event from the server is applied to the same per-actor set as the call's result, so there is no optimistic copy that has to be reconciled.

## Security & approvals

No new outward action. Notification bodies use text the user already receives. Settings hold no secrets.

## Test plan

- Unit: each shown notice has a fresh `id` and its conversation as `groupId`; a conversation's older notice closes only after the new one is shown.
- Unit: the communication payload carries the sender name, avatar file and thread; the native notifier is used only on macOS with the addon and entitlement; a missing addon, entitlement, macOS version, or cached avatar falls back to Electron's `Notification`; the renderer draws one 2x PNG per bot and redraws when the look changes; the avatar cache keeps one file per bot.
- Unit: gating (off, muted bot, muted team, visible, other bot open, unfocused), plain first line, settings parser, unread count and `readThrough` from a `read` event and an index reload, Dock badge sum.
- Unit: desktop activity is true inside the idle timeout and false at it; the activity heartbeat repeats while active, reports inactive on the transition and on stop, and starts again after a reconnect. Settings parser accepts 1, 5, 10, 15, 30 and rejects other values.
- Unit: a quiet routine run neither notifies nor adds unread; a visible routine reply notifies with the bot's main chat as its target.
- Renderer: an `open-session` for a team key opens the team view; sidebar badge sums replies and routine cards, and is not drawn when the bot is in `mutedBots`; the divider uses `readThrough`; Notifications settings and the bot menu toggle `mutedBots`; a team's menu toggles `mutedTeams`.
- Maru Server bots: two protocol clients on `FakeClassifyServer` show the same count, read-through `seq`, divider, and Dock badge; a read on one updates the other from the `read` event with no new `bot.list` or `conversation.read`; a scrolled-up or unfocused reader marks nothing; rows that arrive while the window is unfocused stay unread until the window is focused; leaving a chat read at the bottom moves the read-through `seq` past progress notes shown after the last reply, so a reply that lands afterwards gets the divider (#1781); a notice shows once, follows preview, sound, and mute, and its chat opens at its newest message.
- Unit (`provisioning-profile.test.ts`, synthetic profiles on Linux): the check passes for a matching certificate and grants, including a wildcard grant, and fails for another certificate, a name instead of a hash, a missing grant, an expired profile, restricted entitlements with no profile, and a helper with a restricted entitlement. The committed profile and entitlements pass.
- Real macOS app: the signed Beta launches, and a bot notice shows the bot's avatar.
- Real macOS app: notification appearance, sound, click-to-open, Dock badge, Focus mode. Agents cannot run these on Linux CI.

## Open questions

None for this slice.
