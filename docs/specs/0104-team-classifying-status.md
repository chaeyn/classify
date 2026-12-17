# 0104. Team chat: show the leader bot as Classifying... while routing decides

- Status: proposed
- Issue: #2206
- Related: specs [0064](0064-team-chat-routing.md) (team routing), [0083](0083-team-routing-skip-by-default.md) (skip by default), [0084](0084-team-plans.md) (team plans), [0048](0048-joint-update.md) (feature lists), [0102](0102-team-routing-corrections.md) (routing corrections)

## Goal

A person who posts in a team chat sees a live bot row at once, even while the router is still deciding. The leader bot shows **Classifying...** from the moment the server accepts the post. When routing picks another member, the status moves to that member. When the chosen bot starts its turn, the normal working row or the reply replaces it.

Today the server waits for Jev or the leader router before it stores the post and its turns. The only visible sign of the post until then is the person's own sending bubble. On the beta the router call took up to 2 to 3 seconds, so the team thread showed no bot row for that time.

## Scope

| In | Out |
| --- | --- |
| Ephemeral server event that names the member whose row shows **Classifying...** | A persisted routing row under the post (spec 0064 keeps none) |
| Desktop activity row for the leader and the chosen member | Progress for other long server work |
| A fake-model bench measuring send to first visible status | Changing the routing model, thresholds, or order |

## Event

New protocol event `team.classifying`, data `{ conversation, post, bot }`, where `post` is the send's message id and `bot` is a member id or `null`.

| When | `bot` | Result in the team thread |
| --- | --- | --- |
| Routing starts for a post | Team leader | The leader's row shows **Classifying...** |
| A decision names a bot other than the leader | Chosen answerer | The row moves from the leader to that member |
| The post is stored and its turns exist, or the send fails | `null` | The classifying row clears |

The event is an ephemeral frame through `hub.pass`, not a stored row. A reconnecting app does not replay a stale status. Old apps skip the unknown event kind. The desktop lists it in `EVENT_NAMES`, so the server sends it only after the app reports the event in `features.report` (spec 0048).

The chosen bot is the decision's answerer. When it has no answer role, it is the first worker. A passive reader never becomes the target. When the decision keeps the leader, no move event is sent.

## Desktop

`createServerAssistant` maps the event to a `team-routing` push and keeps the active entries for the snapshot. The renderer stores the entries by team session. A team timeline adds one typing row for an active entry when no running row exists for that member. The row carries the `classifying` flag and uses the key `typing-<member>`, the same key a real run row uses, so the row turns into the working row without a jump.

`TeamActivityRow` shows `Classifying...` (Korean: `분류 중...`) as the shimmering row label. It is not expandable. The accessible name stays `{name}: {label}`. A real running row for the same member takes precedence and removes the classifying row for that member. Reconnecting clears all active entries before fresh events arrive.

`Classifying...` is a new i18n key, `chat.thread.classifying`.

## Fake-model bench

`apps/server/bench/team-status.mjs` starts the built daemon with `fake-model.mjs`, creates a two-bot team, connects as a paired app over WebSocket, and sends five posts. The fake model's response delay stands in for the router call. The bench timestamps the send frame and the first event that makes a bot row: `team.classifying`, or the first `turn` event before this change. It reports send to classifying status and send to the turn.

The target after this change is a send to first status within one 60 Hz frame (16.7 ms) with a 2,000 ms fake-model delay. Before, the gap equals the router delay plus the send path.

## Tests

- Server: a held router emits `team.classifying` for the leader before the decision resolves, moves it to the chosen member, and clears it with `null` after the turns exist and when the send fails. A decision that keeps the leader emits no move.
- Protocol: the event sample parses and rejects unknown fields.
- Desktop server assistant: the event pushes the mapped team session key and appears in `snapshot().routing`, and a reconnect clears it.
- Desktop timeline and row: an active entry adds a `classifying` typing row for that member; it moves when the entry changes; a running run for that member replaces it; `Thread` renders **Classifying...** and the accessible name.
- Bench: five runs with the delay show the status within one frame and the cause before the change.
