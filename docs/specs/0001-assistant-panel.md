# 0001. Assistant panel

- Status: draft
- Milestone: M1 (replacing the previous assistant setup); the conversation and roster model is updated in M2 by [0018](0018-bot-first-conversations.md)
- Issue: #7, #192 (agent-first conversations, bot-to-bot messages)
- Related: [PRODUCT.md](../PRODUCT.md) §5·§6, [ADR 0002](../adr/0002-foundational-decisions.md), specs [0002](0002-routines-and-briefings.md)·[0003](0003-approvals-and-safety.md)·[0004](0004-memory-and-profile.md)·[0005](0005-background-runs.md)·[0018](0018-bot-first-conversations.md)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

## Goal

Talk to the Maru Server assistant inside Maru Desktop, and see the work and results of several specialist agents in one panel.
What used to mean moving between a separate chat room for each bot is brought into one panel.

## User stories

- As a user, I want to talk to the Chief of Staff agent in the panel and see the answer stream in.
- As a user, I want the Chief of Staff to hand work that belongs to a specific domain (for example research, a team project, briefings, social trends) to the matching specialist agent.
- As a user, I want to receive a specialist agent's result directly in that agent's session, without the Chief of Staff relaying it again.
- As a user, I want to attach files (PDF, images, documents) to a question.
- As a user, I want to see in the panel whether background work is running, finished, or failed.
- As a user, I want to handle approval requests right in the panel. (spec 0003)

## Scope

| Included (M1) | Excluded |
|---|---|
| Agent (bot) list and conversations | Web and iOS panels (M5, M6) |
| Send chat, receive streaming, stop | Voice input (M6) |
| Attachment upload | Tiled pane layout (M2, spec 0013) |
| Progress display for background runs | Routine editing UI (M1 has only the list and on/off, spec 0002) |
| Run steps and Workers shown inside the conversation, follow-up messages to a Worker | |
| Showing and handling approval prompts | UI for **creating** agents (managed through settings and templates; **deleting** is M2, spec 0018) |
| Agent status display | |

M2 ([0018](0018-bot-first-conversations.md)): each bot has one conversation, `agent:<id>:main`. The old Maru chat list (Previous chats / Recent) is hidden. The sidebar is a roster with a grid of pinned bots and a list of unpinned ones, and the status set is idle · thinking · working · waiting · blocked · done.

## Design

### Connection

- The panel lives in the Electron renderer. The main process holds the server connection as one client WebSocket. The renderer only receives events over IPC. The device private key exists only in main. (PRODUCT.md §4.4, spec 0027 §2.4)
- Methods used: `bot.list`, `conversation.read`, `conversation.send`, `conversation.stop`, `conversation.edit`, `conversation.queue.*`, `message.react`, `routine.list`, `routine.run`, `approval.list`, `approval.resolve`. Approvals arrive as `approval` events (spec 0027 §2.4).
- `conversation.send` accepts `interrupt: true`, which ends the running turn as `interrupted` and starts the new turn at once. The server holds waiting turns, and `conversation.queue.*` lists, edits, reorders, deletes, and sends them now. There is no `steer`, `followup`, or `collect` (spec 0027 §1 item 12).
- One connection receives the events of every conversation. There are no per-chat subscriptions, so opening another chat, a Worker pane, or a pop-out window never requires unsubscribing. Each pane window still has its own renderer store (spec 0027 §2.4).
- When the connection drops, the client reconnects with the last `seq` it applied and receives the events after it. If the log no longer has them, it receives `reset` and reads again starting from `bot.list`. The client does no deduplication (spec 0027 §2.4).
- The `conversation.read` response that is read when a chat opens also carries the `eventSeq` up to which that page is current. Only events that arrive after the response are applied on top, and rows already in the page are not drawn again. So an answer that arrives while loading neither disappears nor is drawn twice (spec 0027 §2.4).

### Agent setup and routing

Each bot has a `bots` row, one instruction file, and its own folder. Each bot has one conversation, `main` (spec 0027 §2.3, §3).

| Role | What it does |
|---|---|
| Chief of Staff (the default agent) | Handles short general tasks itself. When the domain is clear, it hands a self-contained brief to a specialist agent; when a team or coordination is needed, it splits the work. It also writes memory itself. |
| Specialist agents (N) | Each covers only its own domain. It reports results to the user in its own conversation (`agent:<id>:main`). **It can send messages to other bots and wait for them** (M2 spec 0018; the earlier "agents do not message each other" rule is withdrawn). |
| Briefing agent | Handles only scheduled briefings and immediate alerts. It is not a general conversation partner. (spec 0002; in M2 results also appear as cards in the conversation of the bot that owns the routine) |

- The routing table (domain → agent id) lives in the Chief of Staff's `AGENTS.md`. It is not put in code.
- Delegation uses a Worker (`worker.start`). The owning bot is the bot of the turn that delegated, and when the Worker finishes a new turn starts in that conversation. When no answer is needed, the Chief of Staff does not ask for status or relay the result again after delegating. When bot-to-bot messages or a team (up to 8) are needed, spec 0018 and spec 0027 §2.3 apply.
- When a delegation happens, the panel shows one line "→ handed to `<agent>`" (or a system event) in the Chief of Staff's conversation, and marks that bot as unread.

### Screen

[DESIGN.md](../../DESIGN.md) is the reference for appearance and UI behavior. The items below only list what each area contains.

- Left (M2 spec 0018): the **bot roster**. Pinned bots are a grid fitted to the sidebar width; the rest are a list below. Name, avatar, title, pin/unpin. The avatar shows status (idle / thinking / working / waiting / blocked / done), and hover shows the current action. During M1, an agent tile grid + a Recent list is acceptable. Recent and the "previous chats" list are removed once 0018 starts.
- Center: the selected bot's **single conversation** (`agent:<id>:main`). "New chat" is a topic divider inside the same conversation. Messages are rendered as Markdown and code blocks are syntax-highlighted. Routine result cards and system events follow specs 0018 and 0002.
- The scroll-to-bottom button animates to the latest content, including content that arrives mid-scroll. Manual scrolling cancels the animation. With reduced motion, the button goes straight to the bottom.
- A reply does not widen the thread. A fenced code block scrolls horizontally inside its own box, a wide table scrolls inside a wrapper, and long words and links wrap in the bubble. The code block is focusable. Cmd or Ctrl+A, while focus or the selection is inside that block, selects only its code. Outside a code block, and in the composer, select-all is unchanged. The message Copy action still copies the whole message. (issue #922)
- Right (collapsible): the Activity, Library, and Workers tabs (the M2 rail is spec 0013). Activity has running and recent runs and Workers, pending approvals, and the next routine run time. Library has the files exchanged in the conversation. Workers has the Workers of the open conversation.
- While streaming, tool progress (the progress draft) is shown as one line, and it is replaced when the final answer arrives.
- An answer is one bubble per turn. Progress notes and files are separate rows that the bot leaves with `maru send`. There is no handling that hides delivery mirrors or control tokens (such as `NO_REPLY`) (spec 0027 §1 item 21, §2.3). (issue #173)
- A CLI agent is an `agent` account, and its answer for each turn is the single text of the last model step. The explanation before a tool call stays as that step's narration; it is drawn in the trace and does not become a bubble. Progress remarks the CLI leaves on its own do not become a second answer either. The answer of a turn started by an event, with no user row, is shown as is (spec 0027 §2.3).
- System events written by the server (routine created, bot-to-bot message, Worker started, model switched, turn failed) are shown as one collapsible `event` row, not as a user bubble. They are told apart by type; the text is not parsed. A message from another bot shows the sending bot's name and avatar (spec 0027 §2.3). (issue #190)

- A stop event adds no separate chat line. A turn observed running or with saved work shows its elapsed time in the left-aligned work trace. A queued turn cancelled before starting has no elapsed line.

### Work in progress and Workers

What the assistant is doing is shown right inside the conversation.

- During a 1:1 chat run, the first visible tool step or progress report opens the work trace automatically. If the user closes it, its toggle shows a localized summary of the current tool or subagent, the latest completed step when tools are between calls, a newer progress report, or the latest server status. Its label stays on one line and truncates long text. Before any step or report it can show left-aligned "Thinking" text with a light sweep. The first recorded activity or reply text replaces it, and gaps between tool calls keep the latest activity summary. Retry statuses use the same light sweep with a spinner before the text. Both stay static with reduced motion. The first reply text dismisses the waiting line and puts the running "Working for" timer above the reply. Consecutive tool steps are always grouped in the 1:1 trace, including when there are no reports. Reports appear in order between groups. Text streamed before a tool call is preserved as a report directly before that call, including after reopening the chat. Each group starts collapsed under a localized summary of the active or latest step. The next tool joins that group until a report starts a new one. New steps preserve the group’s open state. The trace collapses when the reply starts. On completion it returns to the collapsed state and the header reads "Worked for 21s" above the answer. The collapsed header leaves an 8px gap before the answer. A completed reply with recorded timing retains that line even if it used no tools, including when history is reopened. The line is expandable only when there are details. A turn ends with an answer or an error (spec 0027 §2.2). In a team thread each working bot gets one activity row at the bottom (spec 0018). (issue #223, #799, #874)
- When a 1:1 turn the person started begins with a tool and no opening report, show a localized introduction based on that first tool. A turn the person did not start (a Worker ending, a bot message, a wake, a routine) never gets one, so a quiet one leaves no row (issue #1634). An actual opening report or tool narration already in the trace takes precedence.
- Opening a tool group lists each tool with its icon and original label. Running tool labels shimmer. Command labels stay in place when the motion ends. Accessible descriptions expose the execution status. Expanding a step animates its arguments and result downward as code blocks. A step is one `step` row, which may also carry the tool arguments and the result (spec 0027 §2.3). Live steps arrive as `message` events, and past steps arrive in the `conversation.read` page. The same labels are used for a Worker's transcript.
- When a run creates Workers, a "Running N Workers" group is shown. Each Worker is one line with a color dot, label, current activity, engine, elapsed time, and an in-progress spinner or a done mark (spec 0027 §2.3).
- A Worker is found by its owning bot and the conversation that started it. `worker.list` returns only that bot's Workers (spec 0027 §2.3).
- Workers are not put in the left list. They open only from the Worker group in the parent conversation and from the right panel. Agent status and unread counts also count only bot conversations.
- While at least one Worker is running, an "N Workers" chip is shown above the composer.
- Clicking a Worker line opens that Worker in the "Workers" tab of the right panel. It shows a back button, the Worker label, the task instruction (as a user bubble), and the steps and answer, and it updates live from `worker` events. Finished turns keep their text and step lists; a finished turn with nothing to show leaves no empty row. The composer at the bottom ("Send follow-up to Worker.") sends to that Worker (`worker.steer`).
- Tool input and output are only rendered, never executed. Long output is truncated.
- Tool detail chevrons point right when closed and down when open. Keyboard focus emphasizes disclosure labels and icons.

### Delivery of a sent message

- Each message the app sends gets a client key (a UUID). The key is the message id on `conversation.send`, and the server treats a repeated id as the same message: it returns the stored message and its turn and starts no second turn.
- A send that fails because the connection was lost (`unavailable`) leaves the row **unconfirmed** ("Connection lost. Checking whether it was sent…"), not failed. The app then reads the conversation (and the main conversation of each member bot, where a team post lands) for that key: at once, and again after each reconnect until the check answers.
- If the server has the message, the row becomes delivered and is replaced by the server's copy on the next load. If it does not, the row shows "Not sent" with **Retry sending** (a red pill icon) and **Delete** (an X icon) to the left of the user bubble, and the reason beneath it. Retry sends the same key at once, so retrying never posts the message twice. Delete removes the failed local row at once with no confirmation; a failure that cannot be retried shows only Delete. While a retry is in flight the row shows a spinner on the Retry pill and both actions are disabled. The buttons are native controls in the Tab order with labels, tooltips, and Enter/Space activation.
- Delete never touches server history: failed and pending rows live in the local outbox, while transcript messages are delivered. Only a `failed` local row can be discarded; `unconfirmed`, `sending`, and delivered rows are left alone.
- When a transcript loads, a pending or failed local row whose key matches a server message id is removed, so no failed copy stays next to a message the server has.
- An edit (`replaceId`) has no client key and keeps the old behaviour: a failed edit shows "Not sent" and reloads the chat; Delete removes the leftover local row.

### Message queue

The composer stays open while a turn is in progress. The server owns the queue: a message entered with Enter/Send always goes to `conversation.send`, and when the conversation already has a running turn the server keeps the new turn waiting (spec 0027 §2.3). The strip above the composer lists those waiting turns (the same pattern as Codex and Claude Code).

| Name | What it does |
|---|---|
| Default | When the running turn ends, fails, or is stopped, the server starts the first waiting turn |
| Send now | Interrupts the running turn and starts that waiting turn at once (`conversation.queue.sendNow`) |
| Edit | Edit the text of a waiting turn in place (`conversation.queue.edit`) |
| Order | Change by dragging or with the keyboard (↑/↓) (`conversation.queue.move`) |
| Delete | Remove the waiting turn (`conversation.queue.remove`) |

- The strip shows `conversation.queue.list` when a chat opens or reloads, and each `conversation.queue` event replaces it. So every waiting message shows, whatever started the running turn: this device, another device, a bot message, a wake, a Worker report, or a retry.
- Edit, move, delete, and Send now change the strip at once and put it back if the server refuses, with a toast.
- A waiting message is shown only in the strip. Its bubble joins the thread when its turn starts.
- The composer counts as running while any non-routine turn of the conversation runs, not only a turn this device started. Stop is shown only then.
- Send now interrupts every running turn of the conversation except a routine run.
- Older versions kept a queue in `localStorage` (`maru.messageQueue`). On the first connected start after an upgrade, the app sends what is left there to the server once, in order, and deletes it.

### Message actions

Each message gets the actions users expect from mainstream chat apps. Appearance and keyboard behavior follow the Message toolbar, Message shortcuts, Reply quote, and Reaction chips rows of [DESIGN.md](../../DESIGN.md). On a completed assistant reply, the reserved toolbar row responds to hover even when its icons are hidden.

| Action | Applies to | Protocol |
|---|---|---|
| Reply | Every delivered message | `replyTo` on `conversation.send`. The server finds the body of the quoted message, passes it to the model along with the new message, and stores it as `replyTo` on the user row. It can only point at a message in the same conversation (spec 0027 §2.4). |
| Copy | Every message | Local. The Markdown source (the default for the toolbar Copy) or plain text with formatting removed. The app's permission handler denies `navigator.clipboard`, so main's `clipboard.writeText` is called through a preload IPC (`clipboard:write-text`). On success a Copied feedback is shown; on failure, a short toast. |
| Edit and resend | The user's last message | `conversation.edit { conversation, message, text, key, attachments? }`. Later messages are kept as replaced and the turn runs again. If `attachments` is omitted, the original files are used unchanged (spec 0027 §2.3). |
| Regenerate | The agent answer after the last user message | Rewinds to that question and sends it again with the same body and reply target. There is no separate regenerate method. |
| React | Every delivered message | `message.react`. A reaction is a row of message, who (the user or a bot), and emoji. A reaction the user puts on a bot message is delivered as one line in that bot's next turn; a reaction does not start a turn (spec 0027 §2.3). |
| Jump to the quoted message | A user message that is a reply | Local. Disabled when the quoted message is not in the loaded history. |
| Time | Every message | The time on hover or focus, and the full date in the tooltip. |

- Editing is not deleting. The server keeps the later messages as replaced. So it is not subject to the approval flow (PRODUCT.md §4) (spec 0027 §2.3).
- Edit and regenerate are hidden while a run is in progress or the server cannot be reached.
- The reaction list shows who reacted (the user or a bot). The server records user reactions as one person (spec 0027 §2.3).

### Attachments

- Files are attached by drag and drop or by pasting. The main process uploads a file with `PUT /media` and puts the returned media id on `conversation.send` (spec 0027 §2.8).
- The size limit is 1 GB per file (`ATTACHMENT_MAX_BYTES`). Files over 50 MiB go in parts so that each request stays under Cloudflare's 100 MB request body limit (PRODUCT.md §5.1). Upload progress, cancel, and errors are in spec 0051.
- Image attachments are shown as previews in the composer before sending and in sent and received messages. In sent and received messages (1:1 and team, user and bot alike) they sit **above** the text bubble with the same alignment. Each image uses a 200px square preview (`--size-image-chat`, larger than the 72px composer chip and capped at the message width) cropped to fill the tile. Multiple thumbnails wrap within the message width. The bubble keeps only the text and the chips of non-image files. A message with images only does not draw an empty bubble. The name and size are shown with each image, and if the image fails to load it falls back to a type icon and the name. Images load with `loading="lazy"`, and a message card asks main for its thumbnail only when the card comes near the thread viewport, at twice the 200px tile edge on the long edge (capped at 1440px); small composer and inline thumbnails use 144px, so no large bitmaps stay in memory. A thumbnail main already sized for the tile is used without a second renderer decode, and the lightbox fetches a 2048px rendition when opened. The composer preview uses a `blob:` URL made with `URL.createObjectURL` and revokes it on removal and on send. Even when the MIME type is empty, the extension decides whether a file is an image.
- Renderer CSP: `img-src` is `'self' data: blob: https:` (for remote transcript previews; `http:` is not allowed), and `connect-src` allows only `'self' data: blob:`. Object URL thumbnails need `blob:`, and `http(s):` is kept out of `connect-src` so the renderer cannot send data to arbitrary hosts.
- The preview source is one media reference. The reference carries the name, type, and size, so a thumbnail or file chip is drawn before the file is fetched. Main fetches `GET /media/<id>` with the device signature header or a short signed query, keeps it in a cache in the app data folder (40 MB per file, 256 MB total, oldest cleared first), and uses it for thumbnails, opening, and revealing in the folder. If the fetch fails (server unreachable, 401/404), the chip stays. A file sent by a bot is a `maru send --file <path>` row, so it has the same reference shape (spec 0027 §2.8). A non-image file can be opened and saved (Save as…) from its chip. Any other reference the browser cannot open directly stays as a metadata-only chip, and a thumbnail is drawn only when a loadable URL or an absolute path on this device (`file://` or `/…`) is known. The lightbox shows the original source, or a 2048px rendition made by main when there is no original. Reading and opening local paths and revealing them in the folder use only the main/preload IPC (`local-files:*`) and `webUtils.getPathForFile`; the renderer does not read arbitrary paths. The same rules apply when history is loaded again and to images in assistant answers.
- A non-image file is shown as a card with a type icon (pdf, text/markdown, code, archive, audio, video, spreadsheet, document, generic), name, and size. If it has a local path, a click opens it in the default app, and the menu can reveal it in the folder. An `http(s)` attachment opens in the system browser.
- A message image gets a small one-line action bar at its top-right corner on hover and focus (Copy image, Save as…, Open in default app, Reveal file; at tile widths of 210px or less it shrinks to a single `…` menu button) and a context menu, so most of the image is not covered. The context menu items are Copy image, Save image as…, Open in default app, and Reveal file. Copy image copies the original image bitmap through main's `clipboard:write-image` IPC instead of the renderer's `navigator.clipboard` (permission denied): main reads local paths and server media (`/media/<id>`) directly (cache included), and for anything else the renderer passes the bytes on screen and main decodes them with `nativeImage` and writes a PNG. Only for a remote image whose pixels cannot be read is the link copied instead, with a toast saying so. The file name is not copied.
- Clicking a thumbnail opens a photo-only Radix Dialog lightbox over the dimmed app scrim, sizing the image up to 90% of the window on each side, less room for the close button row and the previous/next buttons, with `--radius-xl` corners and a single close button in the top-right corner (no toolbar or caption). Esc and clicking the scrim close it. With several images in the same message (or the composer), the viewer opens on the clicked image, ←/→ and previous/next buttons beside the image move between them, and a position such as `2 / 4` shows at the top next to the close button; none of them covers the image (issue #1630). It stops at the ends without wrapping: the previous button is hidden on the first image, the next button on the last, and a single image shows neither. ←/→ do not switch images while zoomed in. Several images in one message draw as one grid above the text (issue #1628). Trackpad pinch (`wheel` with `ctrlKey`), mouse wheel, double-click, and `⌘+`/`⌘-`/`⌘0` (`Ctrl+`/`Ctrl-`/`Ctrl0` off macOS) zoom from fit up to 800% without triggering app page zoom, showing a brief zoom percentage badge near the bottom; drag and trackpad two-finger scroll pan when zoomed in, and switching images or closing resets to fit. Right-clicking the image opens the menu with Copy image, Save image as…, Open in default app, Show in Finder / Show in folder (when local), Zoom to fit / Actual size, and a copyable Details section (name, pixel size, file size, type, and alt text when distinct from the name).

### Agent status

- The earlier setup sent each bot's status to an external notification channel. Maru replaces this with the server's `bot`, `conversation`, and `worker` events. There are no chat channels and no external delivery (spec 0027 §1 item 67).
- M2 roster status set (spec 0018): `idle` · `thinking` · `working` · `waiting` · `blocked` · `done`. The working / idle / needs-you / error dots of the M1 UI map onto this set.
- Status text and hover actions never contain personal data, links, or file contents.

## Live view of work

A visible work trace keeps its header in place as its body opens below it. When a model is thinking, its spinner appears before "Thinking". A run's streaming reply shows only the reply text whenever the same run already has a visible trace for its status.

Under PRODUCT.md §4.9, everything the assistant starts is visible live in the panel and can be steered. There are three kinds.

| Kind | Where it is shown | Steering |
|---|---|---|
| Chat run | The Working-for trace and tool steps inside the conversation | Stop (`conversation.stop`), the message queue above the composer (sent automatically when the run ends · Send now) |
| Worker | A row in the activity rail → detail in the right rail | Follow-up instruction composer, stop |
| Claude Code background run | A row in the activity rail → the live terminal (spec [0005](0005-background-runs.md#live-terminal)) | Type directly into the terminal, stop |

- Every running item shows its elapsed time, what it is doing now (the current tool or step, or the last terminal line), and how to open, stop, and instruct it.
- A finished item shows its status and the first line of the result; opening it leads to the full result.

## Security and approvals

- The approval flow and audit follow spec 0003.
- Links and instructions inside received messages are not executed. The panel only renders.
- The renderer turns on `contextIsolation` and receives no secrets (API keys, the device private key) (spec 0027 §4).

## Test plan

- Connect to a Maru Server on an always-on machine, send the Chief of Staff a message, and receive a streamed answer.
- Check that one domain question causes a delegation and that the result appears once, only in the specialist agent's session.
- Attach one PDF and receive a summary of its contents.
- Disconnect the network, reconnect, and check that the missed messages are filled in.
- Deny one approval request in the panel and check the audit log.

## Open questions

1. List of specialist agents: decide whether to carry over the roles of the earlier bots as they were or to merge some of them.
2. Result reporting path: confirm with a prototype the model in which specialist agents report results under the rule that a bot called by name in a team conversation answers in its own `main` (spec 0027 §2.3). Look at direct reports to the user and bot-to-bot messages (spec 0018) together.
3. The Discord channel is gone (spec 0027 §1 item 67), so decide how far notifications are shown only inside the app.
4. For M2 details such as bot deletion, the roster, and team session keys, see the open questions of spec 0018.
