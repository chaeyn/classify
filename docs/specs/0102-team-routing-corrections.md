# 0102. Team routing corrections: record them, learn rules, route by them

- Status: proposed
- Issue: #2164
- Related: specs [0064](0064-team-chat-routing.md) (team routing), [0094](0094-team-route-log.md) (route log), [0092](0092-team-answerer-scope.md) (one answerer), [0101](0101-team-memory.md) (team memory), [0048](0048-joint-update.md) (feature lists), [ADR 0058](../adr/0058-routing-rules-own-file.md), [ADR 0057](../adr/0057-team-memory-files.md)

## Goal

When a team post went to the wrong bot and someone corrects it, the next similar post goes to the right bot. The person can see, change, and delete what Maru learned.

## What happens today

`team_route_log` on the maintainer's server was read on 2026-12-17. It had 106 rows and no corrections.

| Fact | Number | What it means for the design |
| --- | --- | --- |
| Rows decided by Jev, by rules, by the leader | 96, 9, 1 | All three backends need the rules |
| Posts Jev was unsure about | 10 | |
| Of those, the leader call that failed | 9 | The rules fallback decides nearly every unsure post. With no name and no reply, it picks the leader |
| Person repeated a post with another bot's name | 2, after 6 s and 10 s | Re-mentions happen, and fast |
| `maru bot message` sent from a turn that answers a team post | 9 | 4 were not a handover: two status questions, one shared decision, one merge request |

The last row was classified by hand. It is why this spec does not read a handover out of `maru bot message`.

## Scope

| In | Out |
| --- | --- |
| Three correction sources, each written to `team_route_log` | Changing Jev's thresholds |
| Routing rules in team memory, learned and hand-written | Asking a model to generalize a post into a topic |
| Rules and recent corrections in Jev, the leader router, and the rules fallback | Fixing the leader router's failures. They need their own issue |
| `maru team handoff`, `maru team routing`, a Settings card, a thread row with **Undo** | A rule editor in Settings (spec 0101 h decided against one) |
| A replay of the stored log with and without rules | Rules that choose workers or readers. A rule picks only the answerer |

## Terms

- **Post**: a team post with a `team_route_log` row.
- **Answerers of a post**: the bots with role `answer` in the post's current `teamRoute.roles`.
- **First answerers**: the bots with role `answer` in the log row's `roles`. A correction never changes that column.
- **Correction**: one entry in the log row's `corrections`.
- **Routing rule**: one line in `teams/<team id>/memory/routing.md`.

## 1. Correction sources

| Source | Who | Trigger |
| --- | --- | --- |
| `handoff` | A bot that is answering the post, usually the leader | `maru team handoff <bot>` |
| `reroute` | The person | **Let another bot answer**, or `maru team reroute <post> <bot>` |
| `re-mention` | The person | The next post names another member and repeats or replies to the first post |

The issue calls the first source "leader". The stored value is `handoff`, because a member that is not the leader can also receive a wrong post. The server records the same `handoff` correction when an automatically routed post's answerer ends with `[out-of-scope]` naming one eligible member and the post moves to that member at once (spec [0128](0128-team-chat-message-reliability.md)).

### 1.1 Handoff

A bot cannot hand a post over today. `gateBot` refuses `team.reroute` for a bot, so leaders use `maru bot message`. That command sends a private message, and the other bot does not answer in the team thread.

New method `team.handoff`, params `{ bot, key }`, result `teamRoute`. It takes no post id, because the post is the one that the caller's turn answers. `bot` is an id or a display name.

Checks, in this order:

1. The caller is a bot. For any other caller: `forbidden`, "Use maru team reroute."
2. The caller's turn has `trigger = 'user'`, a `team_post_id`, no `plan_step`, and a team role that is missing or `answer`. Else: `forbidden`, "Only the bot that answers a team post can hand it over."
3. `bot` is a live member of that team and is not the caller. Else: `invalid_params`.
4. `bot` has no turn with the same `team_post_id`. Else: `conflict`, `<name> already had this post.` This stops two bots from handing a post back and forth.

A repeated `key` returns the first result before any check, as `team.update` does.

Then it does what `team.reroute` does. Move the body of `rerouteTeamPost` into `moveTeamPost(host, { post, bot, source })`, and call it from both methods. The handing bot becomes a reader, its turn keeps running, and its final answer is shown as usual.

Add `team.handoff` to the methods that `gateBot` lets through. Keep `team.reroute` refused for bots, because it accepts any post id.

**Telling the bot.** `teamRoleNote` returns an empty string for the role `answer`. For a turn that passes check 2, it returns `TEAM_ANSWER_NOTE`:

```text
Wrong bot? Run maru team handoff <bot>.
```

### 1.2 Reroute

`team.reroute` keeps its params and result. The correction gains the new fields of section 2. Choosing a bot that already answers stays a no-op and writes nothing.

### 1.3 Re-mention

P2 is the new post and P1 is the earlier one. The check runs in `sendPost`, after `sendConversation` has stored P2. It does not run for a post that returned early (plan stop, plan replace, or a paused plan), because such a post has no routing decision.

**Choose P1:**

1. If P2 has `replyTo`, look at the target message. If it is a routed post of this team, P1 is that post. If it is an assistant message whose turn has a `team_post_id`, P1 is the post with that id. Otherwise there is no correction.
2. If P2 has no `replyTo`, P1 is the team's newest log row other than P2's own.

**Record a correction only when all of these hold:**

| # | Condition |
| --- | --- |
| R1 | P2 names exactly one member, N (`facts.named`) |
| R2 | P1 named no member and replied to no member (`context.named` is empty and `context.quotedAuthor` is null) |
| R3 | N has no `answer` or `work` role in P1's current roles |
| R4 | P1 is at most `RE_MENTION_WINDOW_MS` old (5 minutes), or at most `RE_MENTION_REPLY_WINDOW_MS` old (30 minutes) when P2 has `replyTo`. Age is `host.now()` minus P1's `created_at` |
| R5 | P2 refers to P1, by one of the three tests below |

**R5 tests.** `stripped(x)` and `routingTerms(x)` are defined in section 3. P1's text is `context.post`. P2's text is clipped to 2,000 characters, like a stored post.

- **Repeat.** `stripped(P1)` and `stripped(P2)` are not empty and are equal ignoring case. Or they share at least 2 terms and their Jaccard similarity is at least `REPEAT_SIMILARITY` (0.6). Jaccard similarity is shared terms divided by all distinct terms of both.
- **Bare name.** `stripped(P2)` has no letter or digit, P2 has no attachment, and P2 has no `replyTo`.
- **Bare reply.** P2 has `replyTo`, and `contentWords(stripped(P2))` is empty, as in "@Ada do this".

`from` is P1's answerers, `bot` is N, and `post` is P2's id. P1's `teamRoute` and its running turns do not change, because P2 is already on its way to N.

**Why 0.6.** In the 106 rows, 103 posts follow another post in the same team. Both re-mentions score 1.00. So does one post that was sent again with no name, which R1 excludes. Every other pair scores at most 0.29. Dividing by the shorter post instead does not separate them: an ordinary follow-up reaches 0.63.

**Cases.** Each row is a test. The team is Lead (leader), Ada, and Scout. P1 is "upload a beta", answered by Lead, unless the row says otherwise.

| P2 | After | Correction? | Reason |
| --- | --- | --- | --- |
| "@Ada upload a beta" | 10 s | Yes | Repeat |
| "Ada, please upload a beta" | 1 min | Yes | Repeat; "please" is a stop word |
| "@Ada" | 20 s | Yes | Bare name |
| "@Ada do this", replying to P1 | 20 min | Yes | Bare reply |
| "@Ada do this", replying to Lead's answer to P1 | 20 min | Yes | Bare reply |
| "@Ada the sidebar flickers" | 1 min | No | R5: a new topic |
| "@Ada do this", no reply | 10 s | No | R5: "this" may be something else |
| "@Ada" with a screenshot attached | 20 s | No | R5: the screenshot is the post |
| "@Ada also test this", replying to P1 | 1 min | No | R5: it adds a second bot |
| "@Ada what do you think of this plan?", replying to Lead's answer | 1 min | No | R5: it asks for an opinion |
| "@Ada @Scout upload a beta" | 10 s | No | R1: two names |
| "upload a beta" | 10 s | No | R1: no name |
| "@Lead upload a beta" | 10 s | No | R3: Lead already answers |
| "@Ada upload a beta", P1 was "@Lead upload a beta" | 10 s | No | R2: the person chose Lead |
| "@Ada upload a beta" | 6 min | No | R4 |
| "@Ada upload a beta", with another post between them | 1 min | No | P1 is the newest row only |

**A false positive that stays.** A person who wants a second opinion can repeat the same question to another bot within 5 minutes. The text is the same as a correction, so Maru records one. The thread row shows the learned rule, and **Undo** removes it.

## 2. The correction record

Only the log row gets the new fields. The type is `teamRouteLogCorrection` in `packages/protocol/src/model.ts`, used by `teamRouteLogRow.corrections`:

```text
{
  bot: id,                                          // the bot that should answer
  at: timestamp,
  source?: "handoff" | "reroute" | "re-mention",
  from?: [id],                                      // answerers just before the correction, at most 8
  post?: id,                                        // re-mention only: P2
  dropped?: true                                    // the person removed what this taught
}
```

- The new fields are optional, because stored rows and older servers have only `bot` and `at`.
- `teamRoute.corrections` on the message stays `{ bot, at }`. An older server parses stored `teamRoute` data with closed fields. A new field there would hide the whole `teamRoute` after a downgrade.
- `corrections` is a JSON column, so there is no migration. The cap of 50 entries stays.
- `recordTeamRouteCorrection` takes the full record. It does not append a `re-mention` when the last entry has the same `bot`.
- `maru team route-log` prints `corrections=<source>:<bot>`, or only `<bot>` for an old entry.

The **effective correction** of a row is its last entry, when that entry is not `dropped` and its `bot` is not a first answerer. If the last entry points back to a first answerer, the person took the correction back, and the row has no effective correction.

## 3. Comparing posts

One new pure module, `apps/server/src/memory/routing-match.ts`, holds every text comparison of this spec. It has no database and no file access. The roster for a logged post is its `context.members`. The roster for P2 is `facts.roster`.

- **`stripped(text, roster)`**: drop the lines that start with `>`. Remove each member name that `namedMembers` would match, with its `@`, or with its `,` or `:` at the start. Join the lines, collapse whitespace, and trim. `namedMembers` and this function must share one matcher in `teams.ts`.
- **`contentWords(text)`**: split the lowercased text into words of letters and digits. Drop the words in `FOLLOW_UP_WORDS`. Pass the rest through `informative` from `memory/rank.ts`, which drops stop words and Korean particles. Return the distinct words. Export `informative`. Do not use `words` or `terms`, because they return every word when nothing informative is left.
- **`routingTerms(text)`**: `contentWords`, with each Chinese, Japanese, or Korean word longer than 2 characters split into 2-character pieces, as `terms` does.
- **`similarity(a, b)`**: the Jaccard similarity of two term sets, and 0 when either is empty.
- **`aboutOf(text, roster)`**: `stripped`, with `"` changed to `'`, cut to 80 characters. Cut at the last space when that keeps at least 40 characters. Never split a surrogate pair.

`FOLLOW_UP_WORDS` are words whose meaning depends on the thread. English:

```text
go on continue keep going ok okay yes yeah yep no nope sure thanks thank do done did it that this these those now next then again try check look see start stop wait
```

Korean, as code points because the docs are in English. They mean continue, again, do, did, check, yes, no, this, that, now, all, end, start, stop, and the usual short forms of OK:

```text
\uC774\uC5B4\uC11C \uACC4\uC18D \uB2E4\uC2DC \uD574 \uD574\uC918 \uD574\uC904\uB798 \uD574\uBD10
\uD558\uC790 \uD574\uB77C \uD588\uC5B4 \uB410\uC5B4 \uB3FC \uB418\uB098 \uD655\uC778
\uD655\uC778\uD574 \uD655\uC778\uD574\uBD10 \uD655\uC778\uD574\uC918 \uADF8\uB798 \uADF8\uB7FC
\uC751 \uB124 \uC608 \uC544\uB2C8 \uC544\uB2C8\uC57C \uC774\uAC70 \uADF8\uAC70 \uC800\uAC70
\uC774\uC81C \uC9C0\uAE08 \uB2E4 \uB05D \uB05D\uB0AC\uC5B4 \uC2DC\uC791 \uC2DC\uC791\uD574
\uBA48\uCDB0 \u3131\u3131 \u3147\u314B \u3147\u3147 \u3134\u3134
```

**`ruleMatches(about, post)`** decides when a rule applies without a model. A rule's `about` is one of two forms:

- **Full phrase** (the original form): a short sentence or phrase, such as `upload a beta`.
- **Keyword pattern**: a comma-separated list of 2 or more single words, such as `build, release, beta, stable` or `screen, display, bug, layout`. Keywords are lowercased and deduplicated when a rule is written. A phrase containing commas with punctuation or multi-word parts, such as `(ICT, FIX, ITCE) same thing.`, is not a pattern.

For a full phrase, A is `routingTerms(about)`, B is `routingTerms(stripped(post))`, and n is the number of shared terms. It matches when A is not empty and all of these hold:

- the shared terms come from at least 2 of the about's content words, or from 1 when it has only one;
- n / |A| is at least 0.6, so most of the rule is in the post;
- n / |B| is at least 0.2, so a long post does not match on two common words.

For a keyword pattern, each keyword matches when every one of its routing terms is in the post. The pattern matches when at least `max(2, ceil(keywords / 2))` keywords match, so one common keyword alone never selects a rule. When not all keywords match, the matched keyword terms are at least 0.2 of the post's terms, so a long post does not match on two common keywords; a post that matches every keyword of a learned rule matches through the post's length. The score's ratio is matched keywords over all keywords, and shared is the number of matched keywords. `patternOf(post, roster)` builds a compact pattern: `contentWords(stripped(post, roster))`, dropping words with digits, month and weekday names, and full roster member names, keeping the first 2 to 4 distinct words when at least 2 remain. `ruleSimilarity(a, b)` compares two abouts: two patterns by Jaccard over their keyword terms, a pattern against a phrase by the share of the pattern's terms in the phrase, and two phrases as before.

The first limit counts words, because one long Korean word gives several terms. Named members and quoted replies decide before rules in `decideTeamRoute`, and follow-up words are dropped by `contentWords`, so a pattern does not override them.

As a check, every post of the 106 that could teach was used as a rule against the other posts of its team. 8 pairs matched. In 5 of them the two posts had different answerers: 4 are the two re-mentions read in both directions, and 1 is a false match on two common words. Without the last limit, 12 pairs matched and 7 had different answerers.

## 4. From a correction to a rule

### 4.1 Which corrections teach

Every correction is recorded. A correction teaches only when all of these hold:

1. It is the row's effective correction.
2. The post named no member and replied to no member (`context.named`, `context.quotedAuthor`), and its message has no `replyTo`. Otherwise the router did not choose the answerer, or the post depends on the quoted message.
3. `contentWords(aboutOf(post))` has at least 2 words and `patternOf(post, members)` returns a pattern. "Go on" belongs to whoever was talking, and a post of only digits or member names gives no pattern, so neither becomes a rule. In the 106 rows this excludes 11 posts, and all 11 depend on the thread.
4. `containsSecret` is false for the whole stored post.
5. `bot` is a live member of the team.

A correction that fails any of these also never appears as an example (section 5).

### 4.2 The file

`teams/<team id>/memory/routing.md`, one rule per line:

```text
- Posts like "build, release, beta, stable" are answered by Classify Release [bot:maru-release learned] (as of 2026-12-17)
- Posts like "invoice questions" are answered by Ada [bot:ada] (as of 2026-12-18)
```

A rule is `{ about, bot, learned, date }`. `about` is 1 to 80 characters: a full phrase or a comma-separated keyword pattern. The id in the marker decides the bot. The name is for a person who opens the file. Every reader shows the bot's current name, so renaming a bot breaks nothing. On a write of `routing.md`, display names in lines with a `[bot:<id>]` marker are refreshed to the bot's current name, keeping the id, learned mark, and date; hand-typed lines without a marker, broken lines, unknown ids, and superseded lines are left as written.

`activeItems` splits the file into items. Parse each item's text with this pattern, where group 1 is `about`, 2 the name, 3 the id, and 4 the learned mark:

```text
^Posts like "([^"]+)" are answered by (.+?)(?: \[bot:([A-Za-z0-9][A-Za-z0-9._:-]*)( learned)?\])?$
```

The line format is the same for full phrases and keyword patterns, so older servers and files keep parsing it. The rule text shown by the server, Settings, and the CLI is `Posts like "<about>" are answered by <name>` for a phrase and `Posts matching keywords "<about>" are answered by <name>` for a pattern.

- A line without a marker was typed by hand. Resolve its name against the members by id, then by name, ignoring case.
- A line that does not parse, or whose bot is not a live member, is **inactive**. The router skips it. Keep it in the file when you write other rules. `maru team routing ls` and Settings show it with "not used". When the bot joins the team again, its rules work again.
- Do not write lines with `addItem`. It cuts text at 240 characters, which could cut the marker. Build the line and use `appendLine`. Remove a line with `retireItem`, which returns the line for `superseded.md`.

### 4.3 Learning

`learnFromCorrection` runs after a correction is recorded, under the same per-team lock as `team.memory.change`. Export `serial` from `memory/team.ts`. `memory/team-routing.ts` holds the store.

The **same rule** for an `about` is the active rule with the highest `ruleSimilarity`, when that is at least 0.6. A correction learns `patternOf(post, members)`, so a learned rule stores a compact keyword pattern instead of the full post text. Re-learning the same post finds the same pattern, and finds a legacy full-phrase learned rule that contains the pattern's keywords.

| Same rule exists? | Its bot | Its origin | What happens |
| --- | --- | --- | --- |
| No | | | Add a learned rule |
| Yes | The same | Learned | Set its date to today |
| Yes | The same | Written by the person | Nothing |
| Yes | Another | Learned | Replace it with the new rule. The newest correction wins |
| Yes | Another | Written by the person | Nothing. The person's rule wins |

Automatic learning and its reversal insert no thread row. The learned rule is listed in Settings → Memory and `maru team routing ls`, where the person can delete it.

When a row's last correction points back to a first answerer, the person took the correction back. Remove the learned rule that is the same rule for that post, if it names one of the row's earlier corrected bots.

Learning is idempotent. A second run for the same correction finds its own rule and changes only the date.

### 4.4 Caps

- At most **20 rules** (`ROUTING_RULE_CAP`).
- At most **600 tokens** (`ROUTING_TOKEN_CAP`), measured with `estimateTokens` over the rule texts, without markers and dates. An English rule is about 15 to 30 tokens.
- A learned rule that does not fit retires the learned rule with the oldest date, and the first line when dates are equal. It repeats this until the new rule fits. If only the person's rules are left and it still does not fit, it is not learned.
- A rule from `team.routing.change` that does not fit is refused: "Routing rules are full. Remove a rule first."
- If the file is over a cap after a hand edit, the router uses the newest rules that fit.

### 4.5 The thread row

Each person-initiated add, edit, remove, or clear inserts one `event` row in the team conversation, as spec 0101 d does: no notification, no unread mark. Automatic learning and automatic removal do not insert a row, and newer desktop and mobile apps hide a stored `learn` row. `data.type` is `team-routing`, and the new optional event field is:

```text
teamRouting: {
  team: id,
  op: "learn" | "add" | "edit" | "remove" | "clear",
  before: [{ about, bot, learned }],
  after: [{ about, bot, learned }],
  undone: boolean
}
```

The texts are:

```text
Learned a routing rule: <rule>
<actor> added a routing rule: <rule>
<actor> changed a routing rule: <old rule> -> <new rule>
<actor> removed a routing rule: <rule>
<actor> cleared all routing rules
```

`<rule>` is the line without marker and date. A retired rule that made room for a learned one is in `before`, and the text does not mention it.

**Undo** removes every rule in `after` and adds every rule in `before`. It is refused with "This rule changed since." when a rule in `after` is gone or changed, or when a rule in `before` now has the same rule as another bot's. It sets `undone`.

### 4.6 Changing and deleting

| Method | Params | Result |
| --- | --- | --- |
| `team.routing.read` | `{ team? }` | `{ rules: [{ text, about, bot, learned, active, date }], tokens, cap, max }` |
| `team.routing.change` | `{ key, team? }` and one op below | the same, and `message`, the thread row's id |

`bot` in the result is null for a line that does not parse. `cap` is the token cap and `max` the rule cap.

| Op | Params | Effect |
| --- | --- | --- |
| `add` | `about`, `bot` | Adds a person's rule. When the same rule is learned, it replaces it. When the person wrote it: `conflict`, "That rule already exists." |
| `edit` | `old`, and `about`, `bot`, or both | Changes the rule and removes its learned mark. With neither: `invalid_params`. When the result is the same rule as another one: `conflict`, as for `add` |
| `remove` | `old` | Removes one rule |
| `clear` | | Removes every rule |
| `undo` | `message` | Undoes one thread row |

- `old` selects a rule by its whole text first, then by a part of it, ignoring case. No match or several fail with the list of rules, as `maru team memory` does. The whole text comes first because one rule's text can contain another's.
- `bot` is an id or a name of a live member.
- `about` is cleaned like `aboutOf`, but text over 80 characters is refused, and so is text with no content word. A comma-separated keyword list is normalized to lowercase, deduplicated keywords, so `classify team routing add --bot maru-release build, release, beta, stable` writes the pattern `build, release, beta, stable`.
- Who may call it, and the checks on a bot's text, are those of `team.memory.change` (spec 0101 c). Reuse `resolveTeam`, `botAccess`, `copiesUntrusted`, `containsSecret`, and the `key` memory. A removed rule needs the same access as an added one.

**Deleting must hold.** When a rule is removed, cleared, edited, or undone, the corrections that taught it must stop teaching. For each retired rule, set `dropped: true` on every correction in that team's log rows whose `aboutOf(post)` has a similarity of at least 0.6 to the retired `about`, or that a retired keyword pattern matches. `clear` drops all of the team's corrections. Undoing the removal brings the rule back but leaves `dropped` set. A later correction is a new entry without `dropped`, so the person can still teach the same thing again. A rule that learning itself replaced or retired for room does not drop anything.

### 4.7 CLI

```text
maru team handoff <bot>
maru team routing ls [--team <id>]
maru team routing add --bot <bot> <about> [--team <id>]
maru team routing edit --old <text> [--bot <bot>] [<about>] [--team <id>]
maru team routing rm --old <text> [--team <id>]
```

`ls` prints one rule per line with its date, then `learned` or `not used` where it applies, then `<tokens> of 600 tokens`. An `unknown_method` answer becomes `FeatureMissingError`, as in `cli/team-memory.ts`.

## 5. Feeding the router

`routeInput` reads the rules and the recent corrections once per post. Every backend gets the same value, a new optional field of `TeamRouteInput` and `teamRouteLogContext`:

```text
routing?: {
  rules: [{ about, bot }],                 // active rules, newest date first, then later line first, at most 20
  corrections: [{ post, from: [id], bot }] // newest first, at most 5
}
```

The field is left out when both lists are empty. A team that never corrected anything sends exactly today's request.

**Recent corrections** are the effective corrections that teach (4.1), from this team's rows with `updated_at` in the last 30 days. `post` is `aboutOf` the post. Leave out one whose same rule names another bot, so the router never reads two opposite answers. Read at most the 50 newest rows with a correction:

```text
WHERE conversation_id = ? AND corrections <> '[]' AND updated_at >= ? ORDER BY updated_at DESC LIMIT 50
```

### 5.1 Order of evidence

This order is the same in all three backends:

1. Named members and a reply to a member decide, as today (#1836). Rules are not used.
2. A post that only continues the current exchange goes to the member the person was talking to.
3. A routing rule.
4. A recent correction.
5. Scope, then the leader.

`finish`, `planFor`, the thresholds, and the order of the backends do not change. A rule does not override a sure answer from Jev. Jev reads the rule and the thread, and only it can tell a continued exchange from a new request with similar words.

### 5.2 Jev

`quoted` is `{ author, text }` when the post replies to a message, with the quoted author's name and the quoted text clipped head+tail to 400 characters, and `null` with no reply. The thread uses the routing thread limits of spec 0064 (18 lines x 450 characters, head+tail) and carries the `(progress)` and `(choice)` markers.

`jevState` gains two keys when `routing` is present, with names instead of ids:

```text
routingRules: [{ postsLike: "upload a beta", answeredBy: "Maru Release" }]
corrections: [{ post: "upload a beta", routedTo: "Maru PM", shouldBe: "Maru Release" }]
```

The `answerer` question gains this text at its end. Leave out the sentence for an empty list:

```text
 routingRules are this team's rules: a post like postsLike goes to answeredBy, even when another member's scope fits or another member spoke last, unless the post only continues the current exchange. corrections are recent posts that went to the wrong member, routedTo, and should have gone to shouldBe. Treat a similar post the same way.
```

The other questions do not change.

### 5.3 The leader router

`LEADER_SYSTEM` gains one line after its second line:

```text
When routing rules are listed, a post like a rule goes to that rule's member, even when another member's scope fits or another member spoke last, unless the post only continues the current exchange. Treat a post like a past correction the same way.
```

`leaderPrompt` gains these blocks between the members and the recent thread. Leave out a block with no entries:

```text
Routing rules of this team:
- Posts like "upload a beta" are answered by Maru Release (id maru-release)

Recent corrections, newest first:
- "upload a beta" went to Maru PM and should have gone to Maru Release (id maru-release)
```

`leaderPrompt` adds `Quoted message: <text>` after `Replying to a message by: ...` when the post replies to a message, and uses `person` as the quoted author's name for a person's message.

`leaderPlanPrompt` does not change.

### 5.4 The rules fallback

`rulesRoles(facts)` keeps its behavior for a named member or a quoted author. With neither, `decideTeamRoute` looks for a match before it picks the leader:

1. Among `routing.rules`, take those for which `ruleMatches(about, post)` is true. Choose the highest n / |A|, then the highest n, then the first in the list.
2. With none, do the same over `routing.corrections`, with `post` as the about.
3. With a match, that bot gets `answer`. With none, the leader answers.

The `rules` attempt stores the match in `response`, which is null today: `{ "matched": "rule" | "correction", "about": "...", "bot": "..." }`. Other callers of `rulesRoles` do not change.

### 5.5 Cost

Twenty rules are at most 600 tokens and five corrections about 200. A Jev call is about 1,660 tokens today ([benchmark](../benchmarks/team-routing.md)). A typical team with 5 rules adds about 150 tokens. These are estimates from the caps. The router PR states measured numbers. `TEAM_ANSWER_NOTE` adds about 10 tokens to each answering turn.

## 6. Failure handling

Recording and learning never change a route that was already made, and never delay or fail a post.

| Failure | Result |
| --- | --- |
| The re-mention check throws | The post is sent and routed. No correction |
| The log row is missing, or its update fails | `team.reroute` and `team.handoff` still move the post. No correction, so no rule |
| `routing.md` cannot be read while routing | Route without rules. Corrections may still be used |
| `routing.md` cannot be written | The correction stays in the log. No rule and no thread row |
| The thread row fails after the file write | The rule applies and is listed, without **Undo** (as in ADR 0057) |
| The server stops between the correction and the rule | The correction still works as an example for 30 days. There is no repair job |
| The team is deleted while learning waits for the lock | Learning checks the team again under the lock and stops. It must not create the folder again |
| A bad line in `routing.md` | That line is inactive. The others work |

`sendPost`, `moveTeamPost`, and their callers start learning without waiting for it, and catch every error. Log a failure with the team id and the error's name only, never the post or the rule. For tests, export `routingLearned(db)`, a promise that settles when the pending learning of that database is done.

The re-mention check itself is synchronous and runs inside the team's send queue. The correction is therefore in the log before the next post of the team is routed. The rule may follow a moment later.

## 7. Security and privacy

- A learned rule copies at most 4 topic keywords, at most 80 characters in all, from the person's own post. It comes from a `user` row, never from a tool result or a bot's text.
- A post that contains a secret teaches nothing. `containsSecret` sees the whole stored post, not only the 80 characters.
- With a TypeSafe key, the rules and up to 5 corrections go to TypeSafe with each post. Text from an old post is then sent again later. Change `typesafe.intro` in both languages, and the lede in spec 0064, to say: "each team post goes to TypeSafe with its recent thread, the team's routing rules, and recent corrections."
- Nothing is written to a process argument, an environment variable, or a log line. The replay reads the key from `TYPESAFE_API_KEY`.
- A bot can hand over only the post it is answering, to a member that has not had it.
- A planted rule can send posts to the wrong member of the same team. It gives no bot new rights. Person-initiated changes show a thread row, and every learned rule is listed in Settings → Memory and `maru team routing ls`.
- Deleting a team removes the log rows and the folder.

## 8. Old peers

There is no migration, no new event kind, no device request, and no change to `minServer` or `minDesktop`.

| Peer | What it sees |
| --- | --- |
| Older app, newer server | Extra fields are ignored. The thread row shows as a plain line without **Undo**. Rules are learned and used |
| Newer app, older server | `useServerFeature('team.routing.read')` is `missing`, so the Settings card shows `UpdateNeeded`. A `teamRouting` row needs `team.routing.change` for **Undo** |
| Newer `maru` command, older server | `team handoff` and `team routing` print the update message |
| A row written before this change | Its corrections have no `source` or `from`. They still teach. The example leaves out who answered first: `routedTo` is absent for Jev, and the leader prompt says only "should have gone to" |
| Server downgraded | `routing.md` keeps the same line format: an older server parses a keyword pattern as a full phrase and applies it more narrowly, while names in the file may show the older display name until a newer server writes it. Messages still parse, because they did not change. Keyword patterns need no protocol field or feature gate |
| Joined device | Nothing. Teams live on the main device |

## 9. Desktop

- **Thread row.** `TeamRoutingRow` looks and works like `TeamMemoryRow`, with the method `team.routing.change`. Person-initiated rows show it; rows whose op is `learn` from an older server stay hidden. Share one component if only the method and the text differ.
- **Silent handoff.** A bot that hands a team post off does not post its reply in the team thread; only the receiving member answers.
- **Settings → Memory, team view.** A **Routing rules** card follows the **Team memory** card: each rule with its date, "Learned" when it is learned, "Not used" when it is inactive, **Delete**, and **Delete all** with typed confirmation. A line shows the count and how full it is. Empty text: "No routing rules yet. Maru adds one when you let another bot answer."
- There is no editor. The person tells a member, or uses `maru team routing edit`.
- Both languages, through the message catalogs.

## 10. Measurement: replaying the log

The replay answers two questions. Do rules send corrected posts to the right bot? Do they move posts that were already right?

`npm run replay:team-route` runs `apps/server/src/conversations/team-route-eval/replay-run.test.ts`. It is skipped unless `TEAM_ROUTE_REPLAY` is set.

| Variable | Value |
| --- | --- |
| `TEAM_ROUTE_REPLAY` | A file from `maru team route-log --jsonl`, kept outside the repository |
| `TEAM_ROUTE_LABELS` | Optional. A JSON file `{ "<post id>": "<bot id>" }`, also outside |
| `TYPESAFE_API_KEY` | Optional. Without it, only the rules backend runs |

**Labels.** The right bot for a row is, in this order: its entry in the labels file, its effective correction, or a re-mention found by running section 1.3 over the stored rows in time order. Rows without a label are the control group. The log has no `replyTo`, so the replay finds only repeats and bare names.

**Runs.** Each row goes through `decideTeamRoute` with its stored context, so a scope that changed later has no effect. Any stored `routing` is removed first. The leader router is faked to return null.

| Arm | Rules and corrections given |
| --- | --- |
| A | None |
| B, repeat | Those taught by all labelled rows, including the row itself |
| C, later | Those taught only by labelled rows before this one |
| D | As B, with rules but no corrections |

B shows whether the same post goes to the right bot next time. It contains its own answer, so it is not an accuracy for new posts. C is the honest number, and with few labels it will be small. D shows whether the examples add anything. If D equals B on every row in the Jev runs, the PR says so, and the maintainer decides whether to keep them.

**Report.** For each backend and arm: labelled rows correct, as a count such as "3 of 4". For the control group: rows whose answerer differs from arm A. Run arm A twice with Jev and report how many rows differ between the two runs. That is the noise, and a smaller difference means nothing. Print row numbers, bot ids, and counts. Print no post text unless `TEAM_ROUTE_REPLAY_TEXT=1`. Do not put post text or real bot names in the PR.

**Expected before anything is built.** A throwaway script ran section 3 over the 106 rows on 2026-12-17. It found the 2 re-mentions. In both, the right bot is the team's leader, so the rules fallback picks it with or without a rule. These two rows can therefore show a gain only for Jev. The maintainer must supply labels for the misrouted posts in the issue, such as "upload a beta", for the rules backend to show one. A rule from that post matched only that post among the 106.

**Pass.** In the rules backend, arm B is right on every labelled row that teaches, unless two labelled rows conflict. With Jev, arm B is right on at least as many labelled rows as arm A, and the control group changes no more than the noise. If it changes more, the PR lists the row ids for the maintainer to judge.

## 11. Test plan

Fake Jev answers come from what it was sent: the fake picks the member that `state.routingRules` names, and the leader when the key is absent. A fake that ignores its input proves nothing.

**Corrections**

- Each row of the table in 1.3, through `conversation.send`, read back with `team.routeLog`.
- A bot's `team.handoff` moves the post: the new bot answers in the thread, the handing bot's turn reply stays out of the thread and in the turn record, and the log has `source: "handoff"` with the right `from`. It is refused in a plan step, a passive read, a routine, a wake, and a 1:1 chat, and for a bot that had the post. A bot still cannot call `team.reroute`.
- `team.reroute` from the app and from the CLI records `source: "reroute"`. The message's `teamRoute.corrections` still has only `bot` and `at`.
- A repeated `key`, and P2 sent twice with the same id, record one correction.
- With a trigger that makes every `team_route_log` update fail, posts, reroutes, and handoffs still work.

**Rules**

- Each of the three sources leads to a rule in the routing rules list and no thread row; person-initiated changes keep a thread row.
- Each row of the table in 4.3. Two learnings at once for one team keep both rules.
- A learned rule stores a compact keyword pattern from the post, with filler, names, digits, and dates dropped. Manual add and edit store and normalize keyword patterns, and full-phrase rules still parse and match.
- A keyword pattern matches varied same-topic posts and not unrelated posts, single-keyword posts, follow-ups, named mentions, or quoted replies. Named and quoted members still decide before a matching pattern.
- A stale bot name in a `routing.md` line with `[bot:<id>]` is refreshed on write to the current name, keeping its id, learned mark, and date. Hand-typed lines without a marker, broken lines, unknown ids, and superseded lines are unchanged.
- No rule from: a named post, a reply, "go on", its Korean equivalent, and a post with a secret. Each still has its correction in the log.
- Moving a post to Ada and then back to Lead leaves no rule.
- The 21st learned rule retires the oldest learned rule and never a person's rule. `add` is refused when full.
- Remove, clear, edit, and undo each stop the old correction from teaching: the next similar post goes to the leader in the rules fallback. A new correction teaches again.
- A renamed bot keeps its rules under the new name. A removed member's rule is inactive, and active again when the bot returns. A hand-typed line works. A broken line is kept and skipped.
- `old` equal to one rule's text selects it, although a longer rule contains it.
- Every row of the caller table in spec 0101 c, for `team.routing.change`.
- Deleting the team removes the file, also when learning was waiting for the lock. A backup and restore keeps it.
- The members' system prompt, recall, and `history` contain no routing rule.

**Routing**

- After one correction of "upload a beta" to Ada, the post "upload the beta build" goes to Ada in each backend: Jev (the fake above), the leader (a fake provider that reads the prompt), and rules (both routers fail). Before the correction, all three pick the leader.
- With rules present: a named member still wins, a reply to a member still wins, and an unrelated post goes to the leader.
- With no rules and no corrections, routing adds no rules block or sentences; the thread and quoted reply input are those of spec 0064.
- `context.routing` and the matched rule are in the log row.
- An unreadable `routing.md` does not stop a post.

**Protocol, desktop, and evals**

- Samples and parity entries for the three new methods. `team.routing.read` is in the read methods.
- The catalog, `UpdateNeeded`, and Undo tests that team memory has, for the new card and row.
- `npm run ui:audit` covers the card when empty, with 8 rules, full, and with an unused rule, and the thread row, in both themes and languages.
- `npm run eval:team-route` is no worse than before, with the same key.

## 12. Phases

Each phase is one PR with `Part of #2164`. Phase 3 needs 2, and 2 needs 1. Phase 4 needs 2.

1. **Corrections.** Sections 1, 2, and 3, without `aboutOf` and `ruleMatches`. `team.handoff`, its note, the CLI command, and `skills/maru/SKILL.md` with its line index. Nothing is learned yet.
2. **Rules.** Section 4, both methods, `maru team routing`, the skill section, and the thread row's data.
3. **Routing and measurement.** Sections 5 and 10, the TypeSafe text, and the replay numbers in the PR. Report `bench:tokens --scenario team` for the new note.
4. **Desktop.** Section 9, and the design files for chat messages and settings.

Each phase updates the specs it changes: 0094 (record shape, "Out of scope"), 0064 (inputs, rules fallback, privacy), and 0101 (the second file).

## Decisions to confirm

1. **`handoff` instead of `leader` as the source name**, because any answering member can hand a post over. Recommended.
2. **Only `maru team handoff` counts as a handoff.** A leader that still uses `maru bot message` teaches nothing. Counting every message would have been wrong in 4 of 9 cases.
3. **Maru learns from one correction, without asking.** The thread row with **Undo** is the check. The alternative is to wait for a second similar correction, which would let the same mistake happen twice.
4. **A rule does not override Jev when Jev is sure.** The replay shows whether that is enough. If it is not, a match in section 5.4 could decide before Jev does.
