# 0018. Agent-first conversations, bot-to-bot messages, and groups

- Status: implemented (phases 1–4)
- Milestone: M2 (Desktop workspace)
- Issue: #192 (phase 3: #208, phase 4: #238), #1836 (team reply routing), #1831 (skip by default, one-line reads, cost per post), #1832 (team plans)
- Related: [PRODUCT.md](../PRODUCT.md) §4–§6, [POSITIONING.md](../POSITIONING.md), [DESIGN.md](../../DESIGN.md), [FUTURE.md](../FUTURE.md) F2, specs [0001](0001-assistant-panel.md)·[0002](0002-routines-and-briefings.md)·[0004](0004-memory-and-profile.md)·[0006](0006-classify-bots-and-skills.md)·[0010-bot-appearance](0010-bot-appearance.md)·[0011](0011-hide-test-sessions.md)·[0013](0013-m2-workspace-shell.md)·[0027](0027-classify-server.md)

Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

## Decisions

Decisions recorded for #192 (2026-11-17). Patterns come from public design notes on persistent agent UIs (bot roster, presence, bot computer, routines in the transcript) and from workspace-vs-chat practice (brief / decisions / results as files). Maru stays generic and open source; product names in Sources are references only.

| # | Topic | Decision |
| --- | --- | --- |
| a | Conversation model | One conversation per bot: the bot's `main` conversation (spec 0027 §2.3). Older Maru chat sessions are hidden entirely. There is no "previous chats" list. There is no New topic and no topic divider: imported older chats appear in time order above today's messages (spec 0027 task 4.8d). The title bar’s `+` button opens **New bot** (`bot.create`) with the sidebar expanded or collapsed. |
| b | Sidebar | A **bot roster**. Pinned bots sit in a grid at the top of the expanded sidebar. Unpinned bots appear in the Created bots section below, open by default. Pin / unpin / hide. Layout steps (wide / medium / rail) follow sidebar width (#225). Unpinned rows show a name, an avatar, and a last-message preview. A pinned tile centers its avatar above its name. An avatar carries the working status mark while its bot has a running turn, and the artwork stays unframed. Rail hover shows the name and the current action when one exists. |
| c | Bot delete | Users can delete a bot from Maru. That removes the bot row and its conversations, with a confirmation dialog. |
| d | Routines in the conversation | Routine results appear as cards in the bot's main conversation, ordered by time. There is no separate Briefings tab (owner decision 2026-11-19, see [Routines as cards](#routines-as-cards-in-the-bot-conversation)). Quiet runs show nothing. Routine schedules are structured rows on the server (spec 0027 §2.5). |
| e | System events | The transcript can show system events: routine created / changed, settings changed, bot-to-bot messages, background-task notices. |
| f | Bot-to-bot and teams | Bots may message each other (reverses spec 0001's "specialists do not message each other" rule). Team chats hold up to **6** bots (owner decision #442: UI says "Team" everywhere; internal keys and wire markers stay `group`). The Chief of Staff splits the work. Replies show the sending bot. Each bot keeps its own conversation and memory. |
| g | Bot computer | Three levels: status icon, pinned preview panel, full-screen takeover. Related later work for a dedicated agent VM stays in [FUTURE.md](../FUTURE.md) F2; this spec covers the Maru UI levels. Tool sources return when Maru's loop gets computer and browser tools (spec 0027 §1 item 43). |
| h | Account vs per-bot | Tools and skills are **account-wide**. Memory, routines, and work files are **per bot** (shown in a **bot info** panel). Long work leaves brief / decisions / results as files in the bot workspace. |
| i | Ship order | Four implementation PR phases (below). This PR is docs only. |

## Goal

Treat the bot, not the chat thread, as the primary object in the Desktop panel. One persistent conversation per bot, a roster sidebar, routines and system events in the transcript, optional bot-to-bot and small groups, and a quiet path into each bot's computer.

## User stories

- I open Maru and pick a bot from the roster; I am always in that bot's one conversation, not choosing among many past chats.
- When the topic changes I keep talking in the same conversation; older chats sit above today's messages in time order, with no divider.
- I pin the bots I use every day to the top of the roster.
- I see the three-bar working mark while a bot's turn is running, with no outline around the avatar and no status mark while it is idle. I hover for the current action.
- I delete a bot I no longer need, confirm once, and the bot and its conversations are gone.
- A morning briefing lands as a card in my chat with the bot, at the time it ran, and I reply to it in the normal composer.
- When a bot creates a routine, changes a setting, messages another bot, or finishes background work, I see a system event in the transcript.
- I ask the Chief of Staff to coordinate a small group (up to eight bots); replies show who spoke; each bot still has its own memory.
- I glance at a bot computer status icon, pin a preview while I stay in chat, or take over full screen when the bot needs me.
- I open bot info and see that skills are shared across my account while this bot's memory, routines, and work files stay with it.
- After a long research job I find `brief`, `decisions`, and `results` files in the bot workspace instead of hunting through prose.

## Scope

| In | Out |
| --- | --- |
| Spec + updates to 0001 / 0002 / 0011 | Runtime code in this PR |
| One `main` conversation per bot; hide older Maru chats | Migrating or deleting old imported chat sessions automatically (open question) |
| Roster sidebar (pinned and unpinned lists), status on avatar | Redesigning avatar art (stays [0010](0010-bot-appearance.md)) |
| Bot delete with confirmation → bot row and conversations removed | Soft-delete / archive of bots |
| Routine result cards in the bot conversation | Changing the routine schedule shape or card delivery |
| System event rows in the transcript | A separate activity-only product surface for those events |
| Bot-to-bot messages; groups of ≤6; Chief of Staff routing | Team shared bots for multiple humans ([0006](0006-classify-bots-and-skills.md) out of scope) |
| Bot computer UI levels (status / preview / takeover) | Shipping FUTURE F2 dedicated VM as part of phase 4 |
| Account-wide tools/skills; per-bot memory, routines, work files; bot info panel | Moving skill storage off the account |
| DESIGN.md updates in the implementation PRs that change chrome | Token / contrast changes in this docs PR |

## Design

### One conversation per bot

- Canonical conversation: the bot's `main` conversation (spec 0027 §2.3). A bot has exactly one.
- Opening a bot always focuses that conversation. The sidebar has no Recent / previous-chats list.
- Older Maru-created chat keys for that bot (for example historical `agent:<id>:maru-…` chats) stay out of the UI entirely. Spec [0011](0011-hide-test-sessions.md) is retired: no session list remains, so there is nothing to filter.
- There is no **New topic** action and no topic divider: the feature is dropped (spec 0027 §1 item 23). Imported older chats are part of the one conversation and appear in time order above today's messages, separated only by day stamps. A day stamp appears above the first visible message and after any gap of more than one hour between messages, including when a conversation crosses midnight. The title bar’s `+` button opens the **New bot** dialog (`bot.create`) in both sidebar layouts. Workers have their own conversation; routine runs are shown from the routines table (spec 0027 §2.3, §2.5).
- **New bot** asks only for a name and an avatar (one of the twelve shapes and one of the eight avatar colours). The dialog title is sentence case, "New bot". A large centred preview sits above a centred name field (placeholder "Name your bot"). Shapes are unboxed; the selected shape has a subtle ring. Colour swatches are small circles, about 32px, in two rows. Cancel and Create sit at the bottom right. Create stays disabled until the name is non-empty. Enter creates (except on Cancel and Close, which keep their own action) and Esc cancels. Create sends the name only: the bot's fallback chain head is the server default, no role title, and no starting instructions. The model stays editable in the composer and in Settings → Account → Model fallbacks. Bot info still shows a role title when the bot has one, and Edit bot still changes the avatar and display name. The dialog closes on Create and shows a dimmed placeholder until `bot.create` returns a real id ([0023](0023-optimistic-mutations.md)).

### Bot roster sidebar

```text
┌─ sidebar (wide) ──────────┐
│   ●       ●       ●       │  pinned bot grid
│  Name    Name    Name      │
│ Created bots ▾            │  open by default
│ · Bot name · preview      │  unpinned list (last main message)
│ · Bot name · preview      │
│ ▸ Hidden bots N           │  collapsible
│ Account …                 │
└───────────────────────────┘
```

- Pinned bots: three columns in the wide sidebar and two in medium. Each tile centers a `--size-avatar-lg` avatar above its one-line name. Long names end in an ellipsis. While a bot works, its tile shows the working state through the avatar mark only; the activity label and elapsed time stay in the hover tooltip and accessible name. Dragging over either half of a tile shows the insertion line on that side. The collapsed rail shows avatars in the same order and accepts vertical reordering.
- Unpinned: the collapsible Created bots section starts open. Its list has rows with a `--size-avatar-md` avatar, name, and a one-line preview of the bot's `main` conversation that uses the row's full width and ellipsizes only at the real edge, or the worker subtitle when one is active.
- Pin / unpin / Hide bot from the bot context menu in this order: Pin / Unpin, Quick chat, Hide bot / Show in roster, Mute / Unmute notifications, Bot info, Edit bot (opens the Edit bot dialog in [0010](0010-bot-appearance.md)), separator, Delete bot (danger). Open and Move up / Move down are omitted from the menu; clicking the row opens the bot, and drag or `Alt+Arrow` keys reorder bots within their section. The team context menu omits Open as well. Hidden ids and their order live in Maru Server client prefs ([spec 0089](0089-hidden-bots.md)), falling back to `maru.hidden-bots` on a server without `prefs.hidden.set`.
- Hidden bots sit in their own collapsible section (`Hidden bots N`) in the expanded sidebar, always the last section of the roster—after both Bots and Teams regardless of section order—using the same section header and chevron disclosure as Bots and Teams, collapsed by default, and not a drag target for section reordering. The header tooltip explains that personal chats in the section do not notify while team messages still do. Its rows use the normal bot row, reorder by drag and `Alt+Arrow`, and keep their unread count in a quiet badge. Bots can be dragged between Hidden bots and Pinned or Bots, hiding or unhiding them at the drop position with pin and hide exclusive; during a drag the section stays visible as a drop target even when empty, and a collapsed section opens after a short hover. The collapsed rail never shows hidden bots.
- In the expanded sidebar, pinned tiles and unpinned rows use `--bg-hover` for both hover and selection.
- Rail: pinned avatars, divider, then Bots and Teams in the expanded sidebar's order with a divider between the two sections; hidden bots never appear in the rail. Each hovered or keyboard-focused bot reveals its name and current action in an extension to the right; the active bot uses an avatar-tinted background and the active team uses the app accent. A divider separates the bottom controls for New team, Connect apps, updates, and the account. The sidebar toggle and New bot are in the title bar. Dragging below the medium minimum snaps to the rail; the toggle restores the last expanded width.
- Sidebar status uses the shared `StatusMark` at the avatar's lower left (spec [0116](0116-team-row-status.md)). A running turn, live non-stale Worker, computer activity, or running computer tool shows the unframed working mark: three round-ended `--text-success-primary` bars with staggered motion, no backplate, border, or avatar ring, and a 1px `--bg-sidebar` separation per stroke. Waiting on an ask card, approval draft, waiting Worker, or blocked team step shows a `--size-dot` `--text-warn-primary` dot with a `--bg-sidebar` ring, and takes priority over working. Idle draws nothing. The mark follows the runs and Workers the desktop already receives, not the roster's stored `status` field, which stays `idle` after the move to Maru Server. Unread replies stay on the count badge. It is labelled Computer in use while `isComputerActive` holds and Working for a plain running turn. Hover and the accessible name name the current action when one exists, and say Working while a turn is running. PRODUCT.md §4.9 steerability is unchanged.
- Hover (and accessible name) shows the current action string when one exists.
- Name and title use resolved appearance ([0010](0010-bot-appearance.md)); title is the bot's short role line (the appearance's `role` field, spec 0027 §1 item 25).
- Bots added or removed outside Maru (the `maru` CLI or another paired client) show up without reconnecting. A `bot` event means a bot row changed; its payload is the row, not a roster. Maru applies it and keeps the list from `bot.list`. The same read runs when the window gains focus and every three minutes while connected, and it does not run while disconnected. One read is in flight at a time. The sidebar updates only when the roster changed. Chats of a removed bot leave the index. If the open bot was removed, the view moves to the default bot, or to no bot when the roster is empty.
- On a cold start or reconnect to an already paired server, the desktop sidebar shows the last validated cached roster (bot and team names, ids, membership, list order, pins and hidden ids) read-only with a reconnecting notice while the live `bot.list` and `prefs.get` responses are in flight. Cached data is scoped to the pairing, address and server data identity, is cleared on unpair, server switch, address change or identity mismatch, never flashes another server's roster, and never merges back or triggers writes; see spec [0134](0134-desktop-roster-cache.md).
- Maru reopens the last chat after a restart, including the restart that installs an update. Each time the open chat changes, the app saves its bot and conversation (or team) and the server's data id on this device, not on the server; the update restart saves this state to disk before it quits. On launch, once the server is connected and the roster has loaded, that chat opens the normal way, scrolled to the newest message. If its bot or conversation is gone, or the server's data id differs, the default bot opens instead. A chat the person opens before the roster is ready wins over the saved one.

### Delete bot

- Bot menu → Delete → confirmation Dialog naming the bot and that the bot and its conversations will be removed.
- On confirm: `bot.delete { id, key }`, which archives the bot row and removes its folder and conversations (spec 0027 §2.4). Appearance overrides and pin state for that id are cleared through `prefs`.
- Audit per [0003](0003-approvals-and-safety.md). Failure shows the server's error; the bot stays.

### Routines as cards in the bot conversation

- When a routine for bot `id` finishes with output, Maru shows a result card in that bot's `main` conversation, placed by time among the chat messages. The card shows the time, the routine name, and the Markdown body together. Routines are rows on the server with structured schedules (`weekly`, `every`, `once`); a run is a turn in `main` (spec 0027 §2.5). Only the presentation is Maru-side.
- There is no separate briefing conversation. A routine run writes its card into `main`, and the client draws a `card` row as a card with a static header (spec 0027 §2.5).
- A quiet run shows nothing in the chat, sends no `notice`, and adds no unread. A run with nothing to say ends with `maru send --quiet`; there are no magic reply tokens.
- Routine cards count as unread on the bot, like its replies ([0024](0024-notifications-and-unread.md)). There is no separate briefing count.
- The user replies under a card with the normal composer. Cards have no "Ask about this" action.
- Routine schedules are edited from the UI and from the bot (`maru routine …`, `routine.create` / `update` / `delete` / `run`). Upcoming routines controls in the rail stay ([0002](0002-routines-and-briefings.md) #71 / #89).
- History. Phase 2 (#203) merged the cards into the main chat with Briefings as a filter. A later revision moved them to a separate Briefings tab because briefing output buried the conversation. That was reversed on 2026-11-19: the feed belongs in the bot's chat, and quiet runs are hidden so they no longer add noise.

### System events

Transcript rows (not assistant bubbles) for at least:

| Event | When |
| --- | --- |
| Routine created / changed | User or bot defines or edits a routine |
| Settings changed | Relevant bot or account setting change that should be visible in context |
| Bot-to-bot message | In a 1:1 chat, a single message with no reply yet stays a plain `Message from <bot>` row with its text. `<bot>` is the sender bot's name from the record or appearance, never a UUID id or a session key when a name exists, and `another bot` when no name exists. After a reply, one closed row for the whole exchange (each bot's avatar and name, `{avatar} {bot} ↔ {avatar} {bot}`, with no count); opening it shows each message with its sender and time. A team thread still draws a `bot-message` row as a message from the sending bot. |
| Background task notice | Background run started / finished / failed for this bot ([0005](0005-background-runs.md)) |

Events are readable, actionable where useful (open routine, open other bot, open run), and never embed secrets or personal payloads.

### Bot-to-bot messages and teams

- Specialists **may** message each other and wait when the work needs it. Spec 0001's earlier "do not message other agents" rule is reversed for this product direction; fire-and-forget delegation to a specialist session remains valid when no reply is required.
- **Team chat:** at most **6** bots in one room. The Chief of Staff (default coordinator agent) splits work across members. Each reply shows the sending bot's avatar and name.
- Each bot keeps its own `main` conversation and per-bot memory ([0004](0004-memory-and-profile.md)). The team thread is shared context for the job; it does not merge memories.
- **Same bot, separate messages.** A team chat is like a group chat in a messenger next to a 1:1 chat: the same bot with the **same memory** (SOUL, profile, memory, skills, ongoing work), but **separate messages** (issue #1470). When the user names a bot in a team, that bot answers there itself, in its seat of that team (below), never in its `main`. Nobody relays or paraphrases its answer. What the bot learns in one chat reaches the other only through memory.

#### Phase 3 design (resolved)

| Piece | Decision |
| --- | --- |
| Team session | A `team` conversation owned by the coordinator bot, created with `team.create` (`team.update`, `team.delete` change it). `team_members` stores the conversation, the bot, and the role (spec 0027 §2.3). |
| Maru metadata | Members, name, and roles live in `team_members` on the server, so every device sees the same team. Pinned bots, teams shown in the sidebar, and appearance overrides are client prefs (`prefs.teams.set`, spec 0027 §2.4) when a server is paired; with no server they stay on the device. There is no local member list for a server team. |
| Create UI | Sidebar → Teams → hover the heading → plus (or use New team in the collapsed rail): name + checkboxes (2–8 bots). Coordinator is always included and locked. |
| Team list | The expanded sidebar shows teams under Teams, a collapsible section open by default. Show up to four overlapping avatars at `--size-avatar-sm` in two columns. Overlay the `+N` count for remaining members at the center of the grid in bold white text with a soft dark shadow. Keep the team name and total aligned across rows. Hovered and selected rows both use `--bg-hover`. |
| Routing | Spec [0064](0064-team-chat-routing.md) decides per post which members answer, work, or read, from the thread, the names, the quoted message, and each member's scope (Jev when a TypeSafe key is set, else the leader, else the rules in the next rows). A post that names members runs only the named members. A reply to one member's message that names nobody, including the answer to its choice card, runs only that member. Every other member gets at most the post as context, with no turn and nothing queued behind its running turn (#1836). The default role is **skip**: a member gets `read` only when the router says the post changes or blocks its current work, and a read row enters its next turn as one line, `[team] <author>: <gist>`, not the full post (#1831, spec [0083](0083-team-routing-skip-by-default.md)). When a post gives `work` to one or more members, the server runs a **plan** (#1832, spec [0084](0084-team-plans.md)): the workers are steps, Jev's `after_i` choices or the leader's `team_plan` tool order them, a step receives the post plus the final answers and files of the steps it waits on, workers stay quiet, and the answerer writes one report after the last step. The rows below are where each member acts and today's rules. |
| User post (unaddressed) | `conversation.send` on the team conversation stores the user's post and starts one turn for the leader. The text stored for the model is the user's post, with no preamble (spec 0027 §2.3). |
| Seat | Each member that answers in a team has one `seat` conversation for that team: owned by the member bot, linked to the team (`team_id`), created on the first post that names it. A seat is a normal conversation on the server, so its turns, queue, stop, retry, edit, approvals, ask, key, and hand-off cards, reactions, and unread work as in any chat. `bot.list` leaves seats out; the team conversation lists them as `seats: [{bot, conversation}]` (optional field), and a change to a seat sends a `conversation` event for its team. |
| User post (addressed) | A post that names members starts that member's turn in the member's seat of this team, and not the leader's. The server routes it; the client sends the post once (spec 0027 §2.3). The server also stores the post once in the team conversation, under the client's id, with no turn; the leader's model context leaves it out. Each member's turn records the team, and every row of that turn reads back with `team = {conversation, post}` (issue #1456). Nothing of that turn is written to the member's `main`, so its rows, runs, and model context stay out of the 1:1 chat, and the 1:1 chat's rows stay out of the seat's model context. The turn loads the bot's SOUL, profile, memory, and skills as a 1:1 turn does. |
| Reply to a member | A team post that replies to a member's message (`replyTo` a row in that member's seat) goes to that member even when the text does not name it, and the server checks `replyTo` against that seat. Other named members get the post with the quoted text and no `replyTo`. A reply to an older row of the member that still sits in its `main` (untagged history) goes to that member's seat with the quoted text and no `replyTo`. A reply to a row in the same team conversation goes to that row's stored author bot id when it is a current member of the team; the server never infers the author from the display name. A row written by the person, a bot that is not a current member, or a message in another team's conversation does not name an author, and the post routes as unaddressed. If the quoted row is gone the send fails with `not_found`, and the app shows a fixed sentence, never the server's text. The reply chip names the member who wrote the message. |
| Addressing | `@` plus the bot id or name, outside a word, an email address, and a line that starts with `>`; or the member's name at the start of the post followed by a comma or colon. The longest name wins. A name that is not a member names nobody. Naming the leader routes to the leader's `main`. |
| Direct preamble | None. The server stores the user's post as written and the model reads no preamble. |
| Why a seat, not `main` | Earlier builds ran a member's team turn in its `main` and hid the rows there (issue #1456). That kept team rows, runs, and model context in the 1:1 chat and left every feature keyed by the open chat (approvals, cards, queue, Esc, trace) missing in the team. A seat keeps one bot's two chats apart, as a messenger does, while memory stays shared. So the team conversation holds coordinator traffic and the person's posts, each seat holds one member's answers, and the team thread is a merged view of them. |
| Migration | The server moves every turn tagged with a team out of the member's `main`, with its rows, into that member's seat of the team (created then), keeping their order. Rows from before the tag stay in `main`. |
| Older peers | An app from before seats still opens a team chat against a newer server: it shows the team conversation (the person's posts and the leader's answers); members' answers show only in a newer app. A newer app against an older server (no `seats` field) keeps the old view: member rows tagged in each member's `main`. |
| Team thread | The team view shows the team conversation and each member's seat, under that member and linked to the post. Against an older server it shows each member's `main` rows tagged with this team instead, and rows from before the tag join by name: a user row in the member's `main` that names the member, and that bot's answers after it (spec 0027 §2.3). A `bot-message` event row draws as a message from the sending bot. The 1:1 exchange fold does not apply in the team thread. Rows are sorted by time; each reply carries its author. Live replies show as soon as they arrive. |
| Chat features in a team | Everything a 1:1 chat does works the same in the team chat, across the team conversation and its seats: the approval view shows approvals raised in any of them; ask, key, and hand-off cards from a seat draw in the thread and are answered there; the queue strip lists queued posts of every seat and Send now sends that item; Esc stops the running turns of the team and its seats; the work trace shows each working bot; reply, reactions, edit, and regenerate act on the row's own conversation. |
| Attribution | In the team thread, each entry renders as an attributed bubble (avatar + name) from its author, or as the owner's bubble for a user row. Working-for headers, standalone tool steps, and No reply are omitted. At most one activity row per working bot sits after the messages, showing its animated character avatar and a shimmering thinking or step label, with no typing pill. The avatar animates while the bot works and stays still under reduced motion, and its size and position match a message speaker so the answer grows from the same row without a jump. The row can expand to reveal that bot's recorded activity. When two or more bots are working, their rows fold into one group row with overlapping avatars and one label, and activating it shows the per-bot rows. |
| Direct bot-to-bot | `bot.message` writes an `event` row of type `bot-message` in the recipient's `main` and starts a turn, which waits behind the recipient's running or queued turns unless the message is urgent (spec 0027 §2.3); a single message with no reply yet stays a `Message from <bot>` row in that 1:1 chat, and the whole exchange is one closed row once the other bot answers (spec 0027 §2.3). `<bot>` is the sender bot's name from the record or appearance, stored on the row as `senderName`. It is never a UUID id or a session key when a name exists, and it is `another bot` when no name exists. In a member's own 1:1 chat, a row that came from a team conversation draws as a compact `from team <name>` system event. A team exchange leaves no row, run, or `Answered in <team>` line in a member's 1:1 chat; a notice for a seat row opens the team. Against an older server that still keeps tagged team rows in `main`, those rows draw as one `Answered in <team>` line per post that opens the team, with no unread and no notice. A `bot.message` sent from a team turn stores its origin (`team`, `post`, sender conversation) on the bot-message row and tags the receiver's turn. The receiver still runs in its `main` with its own context, but its answer is also delivered to the sender's seat conversation as a reply event tagged with the team and post, which starts the sender's follow-up turn there. The team thread shows the receiver's answer once, attributed to that bot and linked to the post, even when the sender does not relay it; the receiver's `main` folds the rows into one `Answered for <team>` line per post, with no unread and no notice. A failure of the receiver's turn is reported to the team origin the same way. Team-internal bot-to-bot messages are also recorded in the team conversation as a visible `bot-message` event row with `from`, `to`, `text`, and `createdAt`, `turn` null, and unread false, so the team chat shows the exchange in order and sends live `message` events: team-origin sends, replies, and failures; sends and replies of a seat or team turn without a post when both bots are members; handoffs whose source is a team or team seat; and direct messages between two bots that share exactly one team (nothing is recorded when they share none or more than one). A handoff from a 1:1 `main` chat is not recorded in the team, and a reply delivered directly into the team conversation is not duplicated. The mirror row carries no `key`, `teamOrigin`, or `turnPrompt`, so idempotency, exchange caps, and model context stay unchanged. The `event` message carries optional `from` and `to` bot ids on `bot-message` rows, and older clients keep reading `text` as before. A send from outside a team behaves as before. |
| Agent-to-agent policy | There is no switch. Bot-to-bot messages are always available (spec 0027 §1 item 65). |
| Caps | UI enforces 2–8 members inclusive of the coordinator; the protocol refuses a team outside that range. |

A direct `main` post uses the same name rules. Candidates are every live bot except the bot of that chat. Each other name is a candidate handoff: the bot of the chat reads the message and decides. If it is work for that bot, it sends a brief it wrote with `maru bot message --handoff`, the chat shows `Handed to <name>`, and the mentioned bot's reply comes back as a linked card. If the mention is only a reference, nothing is sent and the chat shows a muted `Not handed off to <name>` note, with the bot's reason when it gave one. A mention of the current bot, or of a bot that is not live, stays ordinary text. A handoff does not mention the sender back while it has no reply yet. A team post is unchanged and does not hand off.

A team thread shows merged messages in time order. Rows that share a timestamp keep team-conversation, direct-post, then direct-reply order within each source's transcript order. Day stamps and the New divider use that sorted list. While the team conversation has older rows not yet loaded, member rows older than its oldest loaded row stay hidden and appear in place as older team pages load. A seat page reaches further back in time than a team page full of steps, so without this a week-old member reply would sit right above the New divider and the chat would open there (#1815). Activity rows have no timestamp and sit after every message. There is one row per working bot, showing its animated character avatar and one short shimmering label: the current or latest step label, or "Thinking" while waiting for the first recorded activity or answer text, using the same light sweep as a 1:1 chat. The avatar size and position match a message speaker so the answer grows from the same row without a jump. With reduced motion or forced colors the avatar stays still and the label keeps the static running emphasis. There is no typing pill. Activating a row with details toggles its tool steps, subagents, and distinct status text. Idle bots have no row. The coordinator comes first when that bot is working, then the other ids in alphabetical order. A bot is working when the team view holds a running `turn` for it: a running turn on the team conversation counts as the coordinator, and a running turn in a member's seat (or, against an older server, its `main`) counts as that member. A finished turn does not leave an activity row. With two or more working bots, the rows sit inside one group row that shows their avatars overlapping in the same order and one label: "A and B are thinking…" or "A and N others are thinking…" when every bot is thinking, otherwise the first bot's live step or "N bots working". Activating the group shows or hides the per-bot rows. That choice holds while two or more bots keep working and resets after.

### Bot computer (three levels)

| Level | UI | Intent |
| --- | --- | --- |
| Status | Icon (for example in the chat header / title chip) while the computer is active | Reassure without pulling attention |
| Preview | Pinned side panel; watch without leaving the conversation | Glance |
| Takeover | Full-screen remote view; user controls, then hands back | Help when blocked |

The pane keeps working for Workers. Computer and browser tool sources return when Maru's loop gets those tools (spec 0027 §1 item 43). A dedicated always-on agent VM remains [FUTURE.md](../FUTURE.md) F2.

#### Phase 4 design (resolved)

| Piece | Decision |
| --- | --- |
| Sources | Running turn steps whose tool is a computer / node / screen tool (desktop), a browser tool (browser), or `shell` (terminal on the server host); live Workers from [0021](0021-orchestrated-jobs.md); and the bot's stated activity ("Browsing …") as a fallback. MCP prefixes are stripped before matching. |
| Frame | The latest image a bot or tool posted in the transcript (never a user upload), else the step's text output. Maru never synthesizes a screen. |
| Status | Title chip icon and a small roster avatar mark while a computer step runs, a non-stale Worker is live, or the activity names browsing / screen work. |
| Preview | The conversation's second column. Worker rows and the status icon open the same column; a Worker source renders the existing Worker pane, a tool source a matching "Computer" pane. One Workers watch per window stays owned by the conversation and is shared with the status icon. |
| Takeover | Full-window overlay; Esc returns to preview. Workers use their existing take control / release / steer path behind the shared Watching pill. Browser tool frames hand over to a maximized workspace browser pane. Server-host tools are watch-only. No new action path bypasses approvals. |
| Bot info | Dialog from the roster context menu and the title-bar bot pill: identity, pin, memory link (Settings → Memory, [0020](0020-memory-and-artifacts.md)), routine rows (enable / run now / edit / new), work files via `bot.files.*` (`work/`, `artifacts/code/`, `artifacts/logs/`), link to Settings → Account. |
| Account | Settings → **Account** replaces "Models & accounts": shared skills (`skill.list`), connectors and their states (spec [0028](0028-connectors.md)), then model accounts ([0019](0019-model-accounts.md)). Each list fails independently. |

### Account-wide vs per-bot; bot info; work files

| Layer | Scope |
| --- | --- |
| Tools and skills | Account-wide (shared capability) |
| Memory | Per bot (`MEMORY.md`, journals) |
| Routines | Per bot |
| Work files | Per bot workspace |

- **Bot info** dialog: identity, title, pin state, memory entry points, routines summary, workspace files, link to shared skills/tools. In a focused 1:1 chat, the title bar also toggles a right-hand panel with bot identity, Activity (routines) and Library (work files and bot memory). It sits beside the chat in wide windows and overlays the edge of the workspace in narrow windows.
- Long work should leave durable files in the bot workspace (suggested names, not mandatory filenames): brief, decisions, results (and sources when useful). Chat remains the instruction surface; files are what you reopen next week. Aligns with POSITIONING.md (artifact over chat-only) without copying any third-party file layout.

### Implementation phases (separate PRs)

| Phase | Ships |
| --- | --- |
| 1 | Roster sidebar + one conversation per bot + bot delete (+ DESIGN.md chrome for roster) |
| 2 | Routine cards in the bot conversation + system events (#203; the Briefings filter it added is removed) |
| 3 | Bot-to-bot messages + groups (≤6) + Chief of Staff split |
| 4 | Bot computer levels + settings / bot-info split (account tools vs per-bot memory·routines·files) |

## Security and approvals

- Delete bot and any bot mutation need confirmation and audit ([0003](0003-approvals-and-safety.md)).
- Bot-to-bot and group traffic must not leak account secrets into transcripts or system events.
- Computer takeover follows the same approval gates as other exec / browser actions (PRODUCT.md §4, FUTURE F2 when a dedicated VM exists).
- Work files stay in the bot workspace; sharing a Maru Bot package still strips memory and secrets ([0006](0006-classify-bots-and-skills.md)).

## Test plan

Docs PR (#192):

- `npm run check` on the branch (includes markdownlint).
- Grep that 0001 no longer forbids bot-to-bot messaging; 0002 points at in-conversation routine cards; 0011 notes the roster / no-Recent world.
- No personal data, private paths, or migrated note contents in the new text.

Implementation phases (later):

- Phase 1: opening any bot binds its `main` conversation; there is no New chat or topic divider; older Maru chat keys stay hidden; pin grid reflows with sidebar width; delete confirms and removes the bot and its conversations (fake server); appearance and pin state clear.
- Phase 2: a fake routine run renders a card in `main` in time order; a quiet run renders nothing and adds no unread; no Briefings tab is reachable; system event fixtures render and stay free of secrets.
- Phase 3: team capped at 6; leader split; reply attribution; per-bot memory unchanged; fixtures for `bot.message` and for a post that names a member; a seated team whose team page has older history opens with no member row older than the oldest loaded team row, and that row appears once the older team page loads.
- Phase 4: status → preview → takeover transitions; bot info shows account skills vs per-bot memory/routines/files; long-run fixture writes brief/decisions/results into the workspace.

## Open questions

1. Should Maru offer a one-time cleanup of orphaned historical chat rows left by the import, or only hide them?
2. ~~Exact Gateway RPC for agent deletion and required scopes.~~ Resolved in phase 1: Gateway `agents.delete` with `operator.admin` (`AgentsDeleteParams.agentId`, optional `deleteFiles`). Spec 0027 replaces this with `bot.delete`.
3. ~~Where the group thread is stored.~~ Resolved in phase 3: dedicated Gateway session `agent:<coordinator>:group-<slug>` plus Maru-local `maru.bot-groups` for members/name (label synced via `sessions.create` / `sessions.patch`). Spec 0027 replaces this with a `team` conversation and `team_members` (§2.3).
4. ~~How much of FUTURE F2 (dedicated VM) is required before phase 4 preview/takeover is useful on computer tools alone.~~ Resolved in phase 4: none for status and preview. Takeover control is real for Workers and the local browser pane; server-host tools stay watch-only until F2.
5. Shared context for direct answers. An addressed bot sees its seat (the posts addressed to it and its own answers), not the leader's or other members' messages, and the leader does not see seat exchanges. A later change may add a short digest of recent team messages to both.

## Sources

Public references for the product direction (not dependencies, not copied UI):

- [Designing Grok Bot for a world of persistent agents](https://x.ai/news/designing-grok-bot) — roster, presence, computer levels, routines and system events in the transcript, account tools vs per-bot context, group size ~6.
- [Grok Bot FAQ](https://docs.x.ai/grok-bot/faq)
- [Channels put agents in one room](https://openbot.run/news/channels-put-agents-in-one-room)
- [AI agent workspace vs chat history](https://openbot.run/guides/ai-workspace-vs-chat) — brief / decisions / results as workspace files beside chat.
