# 0089. Hidden bots sync, and their personal chats stay quiet

- Status: accepted
- Date: 2026-12-15
- Issue: #1969
- Related: spec [0024](0024-notifications-and-unread.md) (notices, unread, Dock badge), spec [0027](0027-classify-server.md) (client prefs), spec [0082](0082-push-notifications.md) (push badge), spec [0048](0048-joint-update.md) (feature lists)

## Goal

Some bots are rarely used one-on-one, so the person puts them under **Hidden bots**. A hidden bot stays out of the way in its personal chat only: its main conversation does not notify and does not count toward the Dock badge, while team messages still notify and count. The ordered hidden list lives on Maru Server like pinned bots, so every device shows the same list and order.

## Design

### Server storage and protocol

- Migration 87 adds `client_prefs_hidden (bot_id TEXT PRIMARY KEY, ord INTEGER NOT NULL)`. Row order is the order inside Hidden bots.
- `prefs.get` returns `hidden: string[]`. The field is optional in `clientPrefs` so a new app can read an older server's answer.
- `prefs.hidden.set { hidden, key }` replaces the list in order and answers `{ hidden }`. It is idempotent by `key` like `prefs.pins.set`. It appends a `prefs` event `{ change: "hidden", hidden }`.
- Pinned and hidden are exclusive. `prefs.pins.set` removes the listed bots from hidden, and `prefs.hidden.set` removes the listed bots from pins, in one transaction. Each changed list appends its own `prefs` event.
- `bot.delete` removes the bot's hidden row and appends a `prefs` hidden event when one was removed.
- The CLI has `maru prefs hidden ls`, `maru prefs hidden set [<bot> ...]`, and `maru prefs get` prints `hidden:` with the other lists.

### Notices and badges

- `writeTurnNotice` derives the notice kind from the message. A hidden bot's notice in its `main` conversation is skipped when the kind is `reply` or `worker`. `failed`, `input`, and `approval` notices are still written, and any notice in a team or seat conversation is written as usual.
- The APNs push badge sums unread counts from non-hidden `main` and all `team` conversations and unexpired pending approvals, leaving out a hidden bot's `main` conversation and non-inbox rows such as worker transcripts (spec [0082](0082-push-notifications.md)). Team conversations of a hidden bot still count.
- The desktop Dock badge and `built.unread` are computed in the app. The app reads `hidden` from client prefs and leaves hidden bots' `main` conversations out of that sum; the row keeps its unread count in the quiet muted style.

### Old peers

An old app parses the new `prefs.get` result with open fields and ignores `hidden`. A new app against an old server sees no `prefs.hidden.set` in `app.version` features (or gets `unknown_method`), treats it as `FeatureMissingError`, and keeps local hidden behaviour (`maru.hidden-bots`) until the server updates.

## Test plan

- Server prefs: set and order, idempotent key, pin/hidden exclusive both ways, delete bot cleanup, event shape on two clients, input validation, CLI commands.
- Protocol: old app open parsing ignores `hidden`; new app reads a response without it; missing method feature gate names the server update; event and method samples.
- Notices: hidden main reply skipped, hidden main failed/input/approval kept, hidden team and seat replies kept, unhidden reply kept.
- Push: hidden bot's main unread left out of the badge while its team unread stays in.
- Desktop app half: migration from `maru.hidden-bots`, server sync and feature fallback, Sidebar drag and reorder, Dock badge and quiet row style.
