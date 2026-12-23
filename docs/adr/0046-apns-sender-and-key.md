# 0046. Maru Server sends iPhone pushes through APNs with a sealed token key

- Status: accepted
- Date: 2026-12-13
- Issue: #1788
- Related: spec [0082](../specs/0082-push-notifications.md), spec [0053](../specs/0053-secret-card.md) (secret card), [ADR 0031](0031-web-search-keys.md) (card target form), [ADR 0013](0013-replace-openclaw-with-classify-server.md) (Maru Server)

## Context

The mobile app (spec 0072) shows new replies only while it is open. iOS delivers a notification to an app that is not running only through Apple Push Notification service (APNs). Maru Server is the one process that sees every reply and approval, and it runs on the owner's computer, not on a hosted service. The owner has an Apple Developer account, so APNs credentials are available.

APNs takes either a TLS client certificate per app or a signing key (`.p8`) per team that signs short-lived tokens. Whatever Maru keeps must not leak through the database, a backup of it, logs, or events.

## Decision

1. **Maru Server sends directly to APNs.** No relay or hosted push service sits in between. The server holds the key, opens HTTP/2 sessions to Apple's production and sandbox origins, and picks the origin from each device token's environment.
2. **Token auth with a `.p8` key, not a certificate.** One key serves every app of the team, does not expire every year, and needs no keychain on the server. The server signs an ES256 JWT (`kid`, `iss`, `iat`) and reuses it for 40 minutes.
3. **The key is one sealed entry and nothing else.** The secret card target `account:apns/<TEAM ID>.<KEY ID>` takes the `.p8` text, normalizes it, checks it with one APNs request, and seals `{ teamId, keyId, key }` as the entry `apns`. There is no database column, no settings row, and no `last4`. The `account:` form keeps the protocol's target pattern, so an older app reads the card, as for web search keys.
4. **Device tokens are rows, the viewing state is memory.** `push_tokens` holds one token per paired `client` device, with its environment, topic, and preview choice. Which chat the app shows is kept on the socket that reported it, so it goes away with the socket.
5. **A pure decision and a thin sender.** One pure function turns a `notice` or `approval` event, the registered devices, and the viewing state into payloads. An in-process hub subscriber feeds it and a small APNs client sends. The client is an interface, so an FCM client can sit beside it later with `environment` and the provider as data on the row.
6. **Failures settle quietly.** An invalid token is dropped. A refused key stops all sending until the key is saved again, with one log line. Other failures log one line and drop that push. No retry loop.

## Consequences

- Push works with no Maru-run infrastructure, but only while the owner's server is running and online.
- Each owner who builds the app uses their own bundle id and their own key. The server sends to whatever topic the app registered.
- A database copy or a backup holds device tokens but never the key. A device token is useless without the key.
- Android needs an FCM client and a second credential later; the token table and the client interface already allow it.
- The fake APNs server in the tests stands in for Apple. A change in Apple's API shows up only on a real device.
