# 0064. Team chat routing: answer, work, or read, by context

- Status: accepted
- Issue: #1487, #1549, #1552 (the Settings section for the key), #1583 (explicit mentions), #1836 (a reply or mention runs only that member), #1831 (skip by default, one-line reads, cost per post), #1832 (team plans), #2024 (route log), #2498 (routing thread progress, choice, and quoted text), #2499 (choice selections and specialist work requests), #2548 (follow-ups in the thread, Jev margin, leader timeout log)
- Related: specs [0018](0018-bot-first-conversations.md) (team chat), [0027](0027-classify-server.md) §2.3, [0055](0055-bot-soul-and-handoff.md) (SOUL scope), [0053](0053-secret-card.md) (secret card), [0048](0048-joint-update.md) (features), [0083](0083-team-routing-skip-by-default.md) (skip by default and per-post usage), [0084](0084-team-plans.md) (ordered steps and one report), [0094](0094-team-route-log.md) (route log), [ADR 0033](../adr/0033-typesafe-sdk-for-team-routing.md), [ADR 0049](../adr/0049-team-post-usage-accounting.md), [ADR 0050](../adr/0050-team-plan-execution.md)
- Updated by: spec [0092](0092-team-answerer-scope.md) (no split inside the answerer's scope, only the answerer speaks, seat thread context, one delivery per member per post), spec [0102](0102-team-routing-corrections.md) (routing rules and corrections), spec [0105](0105-team-routing-work-context.md) (member current work and last message, team scope without Ongoing work)

## Goal

A team post reaches the bots the conversation points to, without the person tagging the bot they are already talking to. A bot can also get a post only to know about it, without answering. Team chat keeps working with no TypeSafe key.

## What changes

Before this spec a team post reached bots by fixed rules (spec 0027 §2.3). A post that named no member went to the leader. A post that named members went to each of them, and each answered. A reply to a member's message went to that member too. None of this read the thread, so a follow-up to the bot the person was talking to went to the leader when the person forgot the name.

Now a router picks a role for each member, per post:

| Role | What the member does |
| --- | --- |
| **answer** | Replies in the thread. Usually one bot. |
| **work** | Starts or continues a task from the post. Reports only when done or blocked. |
| **read** | Gets the post as context in its seat, with no turn. Its next turn sees one line, `[team] <author>: <gist>`, not the full post. Only when the post clearly cuts into its work in progress does it get a turn now, which ends with no reply unless it finds a conflict or a blocker. |
| **skip** | Does not get the post. A member with no role is skipped. This is the default (#1831). |

## Scope

| In | Out |
| --- | --- |
| The four roles, decided per post on the server | Routing inside a direct (`main`) chat; that stays the hand-off of spec 0055 |
| Jev (TypeSafe System One) as the first router when a key is set | A shared Maru key for Jev |
| The leader bot as router when Jev is missing, unsure, or fails | A switch that turns routing off |
| Today's rules when both routers fail | Tuning thresholds from logged corrections |
| "Let another bot answer" in the post's More actions menu | A permanent routing row under each post, a per-team "Route with Jev" switch |
| Settings → Team routing to enter, test, and remove the TypeSafe key (#1552) | A key per team or per bot |

## Design

### Inputs

The router reads, per post:

- the post text, clipped to 2,000 characters;
- the last 18 messages of the routing thread (the team conversation and every seat, in time order), each clipped to 450 characters with head and tail kept (first about 60%, `…`, last about 40%) and labelled with its author (`person` or the bot's name, with `(progress)` or `(choice)` after the name when the row is a progress row or a choice card). The routing thread reads the team conversation's user, assistant, and progress rows, each seat's answer rows, visible bot messages (progress rows with `send`), and choice cards (`data.choice`), and leaves out plan-step rows, step rows, and event rows. The answering-bot thread keeps the last 12 lines clipped to 300 characters with head and tail kept;
- the members named in the post (spec 0027 §2.3 name rules);
- the author and text of the quoted message, when the post replies to a message; a row in the team conversation names its stored author bot id only when that bot is a current team member, and no author is inferred from a display name; the text is trimmed and clipped head+tail to 400 characters;
- the last answerer in the routing thread, when one exists: the bot of the newest answer row (a bot line not marked `(progress)` or `(choice)`) after the newest person line. It is passed as `lastAnswerer` in Jev's state and as `Last answerer in the thread` in the leader prompt;
- each member's id, name, and SOUL scope excerpt (spec 0055: Role, In scope, Ongoing work, Out of scope, in that order), clipped to 600 characters. Ongoing work is what lets the router tell whose work a post touches;
- the team's active routing rules and up to 5 recent corrections that teach (spec [0102](0102-team-routing-corrections.md)), when either list is nonempty.

### Backends, in order

1. **Jev, when a TypeSafe key is set.** One `systemOne` call (SDK `@typesafe-ai/sdk`) with the inputs as `state` and these questions:
   - `answerer`: a `choice` over the members (keys `m0`…`m5`, each described by the bot's name) plus `none`. The question says that a follow-up goes to the member the person has been talking to, a post about one member's area goes to that member, and small talk, greetings, and general questions go to the leader;
   - for each member `i`: `read_i`, a `noul` "Does the latest post change, contradict, or block a task <bot> is working on right now?", and `work_i`, a `noul` "Does this post give <bot> a task to do?".

   The answerer is the chosen member when its probability is at least **0.6**, or when it is at least **0.5** and leads the second choice by at least **0.2**. Below that, or when the call fails or takes longer than **3 s**, Jev is unsure and the next backend runs. A post that names members is never unsure: only the named members answer, and Jev's `answerer` pick is not added (other members, including the leader, may still get `work` or `read`). `none` accepted by the same rule means no member answers. A member is a worker when `work_i` is at least **0.7**. Else it is a reader only when `read_i` is at least **0.7**, and the reader gets a turn only when `read_i` is at least **0.85** (#1831: the default is skip). Readers are ranked by `read_i`, highest first. The client retries nothing (`maxRetries: 0`).

   The wording and the thresholds come from the labelled test set (`apps/server/src/conversations/team-route-eval`, `npm run eval:team-route`). The first wording, "Should <bot> read this post as context?", scored every member 0.5 to 0.9 on every post, small talk too.
2. **The leader as router.** One request to the leader bot's first usable model (its model chain, as a turn would use it) with the same inputs and one tool, `team_route { answer, work, read, alert }`: `answer` is a member id or null, `work`, `read`, and `alert` are lists of member ids. `read` lists members whose own ongoing work the post changes, most affected first. `alert` lists the readers whose work in progress the post contradicts or blocks; they get a turn. The prompt gives the leader the same rules as Jev's questions: small talk has no reader and no worker, and most posts have no reader. Only a call of that tool counts; free text, an unknown id, or no answer within **8 s** is a failure. A failure logs the team, post id, outcome, reason, latency, and model to the daemon log (`team route leader`) and records the attempt's outcome in the route log; neither log holds prompt text. The request writes no row and starts no turn.
3. **Today's rules.** The quoted member's author and every named member answer, the quoted author first. With neither, a matching routing rule, then a matching recent correction (spec [0102](0102-team-routing-corrections.md)), picks the answerer; with no match, the last answerer in the routing thread answers when the post is a follow-up: the last answerer is the leader, the last answerer has left the team (then the leader answers), or the post continues the exchange with a follow-up word (such as `also`, `then`, or `again`). Otherwise the leader answers.

After a router answers, the server applies fixed rules in this order:

- when the post names members, only the named members get **answer**; else, when it replies to a member's message (the answer to its choice card included), only that member gets **answer**. The router's `answer` pick is ignored, and no other member gets **work** or a reader's turn: the others may only **read**, with no turn and nothing queued (#1836);
- a member has one role: answer beats work, work beats read;
- at most **3** workers, in roster order (leader first), and at most **2** readers, in the router's order;
- a decision in which no member answers or works counts as a failure, and the next backend runs.

These rules are the same for Jev and for the leader.

### Deterministic answerer fixes (#2499)

After a backend produces roles, and before a plan runs, the server corrects two recurring answerer mistakes from the post, the routing thread, and the members' SOUL In scope text. No bot name is hard-coded.

- **Choice selection.** When a post answers a pending choice card in the routing thread (a line marked `(choice)`) by choosing an option by label, by key letter, or by option number in a short reply (`1`, `1번`, `option 1`, `2번으로`), the server resolves the chosen option's text from the card. The answerer becomes the live member named in the option, or else the non-asking member whose SOUL In scope best covers the option's action. The bot that posted the card is never chosen. Explicit mentions of another member keep their priority. When no card, option, or member can be resolved, normal routing stands. This applies on the Jev path and on the leader and rules fallback paths.
- **Specialist work requests.** When the post names no member, replies to no member, matches no routing rule or correction, and asks to build, release, deploy, or implement or change UI or app behavior, the specialist whose SOUL In scope covers that work is preferred over the leader, whose scope may overlap. If the router picked the leader as answerer, the specialist replaces the leader and works inside its scope (`answererInScope`). If another member answers, the specialist is assigned `work` unless it already answers or works. On a thread follow-up, the last answerer keeps the answer instead of being replaced by the specialist, who gets `work` when different; a work request with no prior answer still goes to the specialist. Small talk and non-work requests keep normal routing.

The Jev `answerer`, `own_i`, and `work_i` questions and the leader router system and prompt text state the same guidance; the deterministic fix is the final guarantee when a model still picks the leader or the questioner.

The decision is `{ backend, roles: [{ bot, role }] }`. `backend` is `jev`, `leader`, or `rules`.

### Where each member acts

The storage keeps the two shapes of spec 0018:

- **Leader in the team conversation.** When the leader's role is answer, the post does not name the leader, and the post does not reply to a member's message, the post is stored in the team conversation as an unaddressed post is today, with one leader turn there.
- **Seats.** Every other member with a role, and the leader in any other case, gets the post in its seat of the team, as a named post does today: a user row with the team tag and a turn. A reader with no turn gets only the row: it carries the team tag in its own data, starts nothing, and costs no model request. The quoted text and `replyTo` follow spec 0018. The team post is then stored once in the team conversation with no turn.

A post can use both: the leader answers in the team conversation while members read or work in their seats.

The turn's team tag carries the role: `team = { conversation, post, role }`. `role` is optional on the wire. A missing role means answer, so older rows read as before.

### What a role does in a turn

- **answer** runs as today.
- **read**, with no turn: the row is part of the seat's history, so the bot's next turn there reads it. In the turn's context a read row is one line, `[team] <author>: <gist>`: the person's name (or `person`) and the post with whitespace collapsed and cut at about 120 characters, with a leading quoted block dropped. The full text stays in the row, one `history` search away (#1831).
- **read**, with a turn: the system text says the post is shared for context only, that the bot must not answer in place of the answerer, and that it ends with no text unless it finds a conflict or a blocker, starting that reply with `[conflict]` or `[blocker]`. A final answer that does not start with one of them writes no chat row; the text is kept in `turns.answer`.
- **work**: the system text says to start or continue the task the post asks of this bot and to post one short report when the work is done or blocked, not a chat answer. A final answer that is only an acknowledgement ("OK", "Noted") writes no chat row, as for a Worker turn.

### Plans (#1832)

A post with at least one `work` member runs as a plan (spec [0084](0084-team-plans.md)). The routing decision is unchanged: the #1836 addressed rule still limits who may work, `answer` still beats `work`, and workers are still capped at 3. The plan is the execution of that decision:

- workers become steps, and the answerer is the single `answer` member or the leader;
- Jev's `after_i` choices order the steps, or the leader's `team_plan` tool does when Jev cannot express the order;
- a step's input is the post plus the results of the steps it waits on, never another seat's transcript;
- a step's final answer is stored in its seat with `planStep` and is not a reply in the team thread;
- when every step ends, the answerer gets one turn with the post and all results and writes the only reply;
- a blocked step pauses the plan and the leader asks once, and the person's next post resumes it.

The post's `teamPlan` drives the plan card. `teamRoute` remains the routing record, and `done` gains each step's bot as it finishes.

### Sending

`conversation.send` on a team waits for the router before it stores the post, so the stored post and its turns are those of the decision. Posts to one team are routed one after another in the order they arrive, so a fast decision never overtakes a slow one. A repeated send with the same id while the post is being routed waits for that decision and returns the same result. The person's own app shows the post as sending until then. The method's result is unchanged: `turn` is the leader's turn in the team conversation, or the first seat turn.

When the leader is busy, its turn on the post waits in the team conversation while the members' turns start in their seats. The post is then delivered, not queued: it shows in the thread at its send time, and the queue strip lists only the leader's waiting copy as "Waiting for <leader>" with Send now and Cancel, and no Edit (spec 0027 §2.3 Queue, issue #1576).

### What the post carries

The team post (the user row in the team conversation) carries the decision as `teamRoute`:

```text
teamRoute: {
  backend: "jev" | "leader" | "rules",
  roles: [{ bot, role: "answer" | "work" | "read" }],
  done: [bot],                       // members whose turn on this post finished
  corrections?: [{ bot, at }]        // "Let X answer instead", newest last
}
```

`done` gains a member when its turn for this post ends with state `done`, and the post sends a `message` event. A reader with no turn joins `done` when its next turn in that seat ends with state `done`, if the turn started after the post arrived. The field is optional; an older app ignores it.

### What the person sees

- **No permanent routing row.** The answering bot already appears as the next message (and its live activity row while running), so the post shows no routing row or read receipts under the bubble while running or after (#1549). The post still carries `teamRoute` on the message and server routing is unchanged.
- **Correction.** A routed team post's message actions (**More actions** menu) ends with a **Let another bot answer** submenu listing the team members that do not answer ("Let Scout answer instead"). Choosing one calls `team.reroute { post, bot, key }` (`maru team reroute <post> <bot>`): the member gets an answer delivery in its seat, members that answered become readers (their running turns go on), and `corrections` records the choice. A member that already answers is a no-op. `team.reroute` is a new method, so the submenu shows only when `useServerFeature("team.reroute")` is true and at least one other member can answer. A bot that is answering a post can hand it to another member with `team.handoff { bot, key }` (`maru team handoff <bot>`); the handoff is silent, the handing bot becomes a reader, its turn keeps running, and the reply from that turn is kept in the turn record instead of the team thread. An automatically routed post whose answerer ends with `[out-of-scope]` and names one eligible member is handed over at once the same way, with a `handoff` correction and no card, countdown, or leader wake; uncertainty returns the post to the leader (spec [0128](0128-team-chat-message-reliability.md)). A person's later post that names another member and repeats or replies to an earlier post records a `re-mention` without changing the earlier post's roles. The message's `teamRoute.corrections` entries stay `{ bot, at }`; the route log holds each correction's source and earlier answerers (spec [0102](0102-team-routing-corrections.md)).

### The TypeSafe key

The key is stored like a web search key (ADR 0031): sealed in the secret store under `typesafe`. It gets there two ways, and both replace any key already there:

- Settings → Team routing, or `maru typesafe set`, through `typesafe.set`;
- the secret card target `account:typesafe/<id>` (`maru ask --secret … --to account:typesafe/<id>`). The id is ignored.

The server reads the key for each post and sends it only to TypeSafe, so a saved or removed key takes effect on the next team post with no restart.

#### Methods

| Method | Params | Result |
| --- | --- | --- |
| `typesafe.get` | `{}` | `{ status, last4?, checkedAt? }` |
| `typesafe.set` | `{ apiKey }` | the same state |
| `typesafe.test` | `{}` | the same state |
| `typesafe.remove` | `{}` | the same state |

`status` is `none` (no key), `set`, or `invalid` (TypeSafe refused the key the last time it was used). `last4` is the key's last four characters, sent only when the key has at least 12. `checkedAt` is when the key last worked in a check or a routing call that recorded it.

- **`typesafe.set`** makes one small `systemOne` call with the new key: one `noul` question and a one-field `state`, through the same client the router builds (`maxRetries: 0`, 3 s). When TypeSafe answers, the key is sealed and the state is `set`. When TypeSafe refuses it (HTTP 401 or 403), the call fails with `invalid_params` ("TypeSafe refused the key: … Nothing was saved."). When TypeSafe cannot be reached or fails another way, it fails with `unavailable` and nothing is saved either.
- **`typesafe.test`** makes the same call with the stored key. A refused key turns the state to `invalid` and is returned as the state, not as an error. An unreachable service fails with `unavailable` and leaves the state as it was. With no key it fails with `invalid_params`.
- **`typesafe.remove`** deletes the sealed key and its check record. Team posts route by the leader from the next post.
- A routing call that TypeSafe refuses (401 or 403) also turns the state to `invalid`, and a later routing call that works turns it back to `set`. Other routing failures change nothing.

The check record is one row in `settings` under `typesafe.key`: `{ check: "ok" | "invalid", at, last4 }`. It holds no part of the key beyond `last4`. A record whose `last4` does not match the stored key is ignored, so a key sealed by the secret card starts as `set`. Error messages have the key cut out before they leave the server. Nothing writes an event, a message row, or a log line with the key.

The four methods are Settings methods of a paired app or the local `maru` command. A bot cannot call them (`gateBot` refuses any method not on its lists); a bot that needs the key offers the secret card. `typesafe.get` is a read method.

`maru typesafe status`, `maru typesafe set` (reads the key from the terminal, never from an argument), `maru typesafe test`, and `maru typesafe rm` call the same methods.

#### Settings → Team routing

A section under Bots, next to Web search. It checks `useServerFeature('typesafe.get')` first; an older server shows the update-needed notice and is never asked.

- A lede: with the person's own TypeSafe key, Jev picks who answers each team post; without one, the team's leader picks. The key stays on Maru Server, and each team post goes to TypeSafe with its recent thread, the team's routing rules, and recent corrections.
- **TypeSafe key**: one card. The first row is the status line: "Not set" (muted), "Set · ••••1234" (or "Set" with no `last4`), or "Invalid key · ••••1234" (error tone) with "TypeSafe refused this key. Paste a new one." With a key, the row has **Test** and **Remove** text buttons. Test reads "Testing…" while it runs and then shows "Works" after the key, or the invalid line.
- Under it, a masked key field with a show/hide button and a primary **Save** that reads "Checking…" while the server tests the key. The value lives only in the field and is cleared after a save. A refused key is a red line under the field with `aria-invalid`, and the value stays for another try. Other failures are an error status line under the card.

#### Team chat hint

When the server lists `typesafe.get` and the state is `none`, the **Let another bot answer** submenu of a post routed by the leader or the rules ends with a separator and "Jev routing is off · Set up", which opens Settings → Team routing. The hint adds nothing under the bubble, so the post stays as quiet as #1549 made it. A post routed by Jev, a set key, or an older server shows nothing.

## Security and privacy

With a key, each team post goes to TypeSafe with its recent thread, the team's routing rules, and recent corrections, and member scopes go to TypeSafe. Without a key nothing leaves the person's model accounts. The key is never logged or returned.

## Test plan

- With a faked Jev client: a post with no names after a thread with a member, a post naming one bot after a thread with another, and a reply to a member's message each route as the thread points.
- Explicit mentions (both Jev and leader backends): when a post names members and the router still picks the leader (or another unmentioned member) as `answer`, only the named members answer and the leader gets no answer turn even while busy; the leader may still get `read` when the post touches its work.
- Without Jev: the same three cases through a faked leader `team_route` result give the same roles.
- Both routers failing gives today's rules.
- A reader gets a row and no turn, and its next turn reads the row as one line and marks the post read. A reader's turn, when one runs, ends silently unless flagged; a worker's acknowledgement writes no row.
- The rules cap readers at two and treat a decision with only readers as a failure, for both routers.
- A Jev `read_i` below 0.7 gives no read row, 0.7 to 0.84 gives a read row with no turn, and 0.85 or more gives a reader turn (#1831). The #1836 rule still gives other members no turn and at most a read row.
- With a TypeSafe key in `TYPESAFE_API_KEY`, `npm run eval:team-route` runs the labelled set through Jev and prints answer accuracy, read and work precision and recall, readers, model turns, router tokens and read-context tokens per post, and latency.
- `done` and `team.reroute` change the post; a team post shows no routing row under the bubble and "Let another bot answer" works from More actions (`npm run ui:audit`).
- A key saved with `typesafe.set` routes the next team post with `backend: jev`, and after `typesafe.remove` the next post falls back. A refused key on `typesafe.set` saves nothing; on `typesafe.test` or a routing call it turns the state to `invalid`. The key appears in no response, event, row, or error message, and a bot cannot call the methods.
- The routing thread includes progress notes and choice cards with their markers, leaves out plan-step, step, and event rows, and keeps head and tail of overlong lines. The answering thread stays 12 lines x 300 characters. Quoted reply text and author reach the Jev state, the leader prompt, and the route log.
- A choice card answered by label, key letter, or option number routes to the member named in the option or whose SOUL In scope covers it on Jev, leader, and rules paths, and never to the bot that posted the card. An unresolved choice falls back to normal routing.
- A build, release, deploy, or UI/app change request goes to the specialist whose SOUL In scope covers it instead of the leader, as answerer or as `work` when another member answers. Named mentions, quoted replies, and routing rules keep their priority.
- A team with a leader and an App member: after the leader answers, the next post without a mention routes to the leader rather than the App specialist when Jev or the leader is unavailable or unsure and the rules fallback runs; a first work request with no prior answer still routes to the specialist; a follow-up after the last answerer left the team routes to the leader. Named mentions and quoted replies keep their precedence.
- A Jev answerer pick with top probability 0.55 and second choice 0.27 (lead of 0.28) is accepted; ambiguous splits (0.55 versus 0.45) and low picks (0.45) stay unsure.
- A leader routing timeout records a `timed out` attempt and logs `team route leader` with the outcome and reason, without prompt text.
- The routing thread's last answerer is passed as `lastAnswerer` to Jev and as `Last answerer in the thread` to the leader prompt.
- The app maps each method to the update notice on a server that lacks it, without sending it. Settings → Team routing renders not set, set, invalid, and the old-server notice in light and dark (`npm run ui:audit`).

## Open questions

1. Whether the thresholds hold up outside the test set. It has few posts that touch another member's work, so the read thresholds rest on about ten positive examples. Corrections are recorded on the post so they can be tuned later. The 0.7/0.85 thresholds of #1831 were set without a live key in the implementation environment; re-run `npm run eval:team-route` with one and adjust them if the labelled set says so.
