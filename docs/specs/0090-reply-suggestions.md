# 0090. Reply suggestions in the composer

- Status: draft (design only, nothing built)
- Date: 2026-12-15
- Issue: #1979
- Related: spec [0009](0009-composer-controls.md) (composer), spec [0043](0043-task-models.md) (task models), spec [0018](0018-bot-first-conversations.md) (bot chats and teams), spec [0064](0064-team-chat-routing.md) (team chat routing), spec [0064](0064-prompt-cache-hit.md) (prompt cache), spec [0073](0073-catch-up.md) (catch-up), spec [0076](0076-model-call-usage.md) (model call usage), spec [0048](0048-joint-update.md) (feature lists)

## Goal

After a bot answers, the empty composer shows the person's likely next message as faint ghost text. Tab fills it in. Enter still sends only what is typed. The suggestion is written in the person's own voice: their wording, language, and register, not the bot's. It is at most one line of the composer at its current width.

## User stories

- Chief finishes a release plan and asks whether to ship. The composer shows `베타 올려` in faint text. I press Tab, the text is filled in, and I press Enter.
- The bot lists three options. The composer shows `#1901은 빼고 베타 올려. 프로필은 따로 만들자`. I make the window narrower and the ghost text shortens to `#1901은 빼고 베타 올려.` I make it narrower still and the ghost text goes away, because no shorter cut keeps the meaning.
- I start typing `베타` and the rest stays. I type `보류` instead and the ghost text goes away.
- I type Korean. The ghost text never mixes into a syllable I am composing.
- I keep ignoring suggestions that open a new task. After a while Maru stops showing that kind, and keeps showing the short go-aheads I accept.
- I turn reply suggestions off in Settings, or only in one chat, and no more calls are made.

## Scope

| In                                                                  | Out                                                                  |
| ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| One-bot chats and team chats (the team conversation)                | The Worker composer, the Subagents composer, quick chats, seat views |
| One Fast-tier call per finished bot answer, only when a device asks | A suggestion per keystroke, or completion of a half-typed message    |
| Ghost text in the full chat composer, Tab to fill, Esc to hide      | Right Arrow or a click to accept                                     |
| The person's own earlier replies and a style summary as the voice   | Fine-tuning, embeddings, or any new model provider                   |
| Learning from accepted and ignored suggestions on the server        | Sharing what was learned across accounts                             |
| An account switch (default on) and a per-conversation switch        | A per-bot switch                                                     |
| Usage rows under Background calls                                   | A separate cost limit for suggestions                                |

## Design

### Data shape

The suggestion is a server row, not client state. Every device reads the same row for the same answer, and the outcome is derived on the server from facts the clients report.

```text
reply_suggestions                       new migration
  id               TEXT PRIMARY KEY
  conversation_id  TEXT NOT NULL        (deleted with the conversation)
  after_seq        INTEGER NOT NULL     the bot answer this follows
  bot_id           TEXT                 the bot that answered
  text             TEXT                 NULL when the model gave none or confidence was low
  cuts             TEXT                 JSON array of UTF-16 offsets, ascending, last = text length
  kind             TEXT                 go | choice | instruction | question | thanks | other
  confidence       REAL
  shown_at, used_at, dismissed_at   TEXT   facts reported by a client, first report wins
  outcome          TEXT                 accepted | edited | matched | ignored | dismissed | unseen
  message_id       TEXT                 the person's next message, once it arrives
  created_at       TEXT NOT NULL
  UNIQUE (conversation_id, after_seq)
```

The protocol value the app reads:

```text
ReplySuggestion { id, after, text, cuts: number[], kind }
```

`text` is at most 200 characters. `cuts` always holds at least one offset, `text.length`.

### Trigger

A device asks `conversation.suggestReply { conversation, after }` once, when all of these hold:

1. The account switch is on and this conversation is not switched off.
2. The server lists `conversation.suggestReply` in its features.
3. The newest message is a bot answer in a turn the person started (`chat` usage kind), and the turn ended with state `done`. A failed, stopped, or still running turn does not count. In a team chat, the newest person post has every `answer` and `work` member in `teamRoute.done`, and the newest message is a member's answer.
4. The newest message is not an open choice card, run card, or draft card, and no approval waits in the conversation. Those already have their own reply controls, and a choice card listens to letter keys in the empty composer.
5. The composer is empty: no text, no files, no reply or edit chip, no recording.
6. The conversation is open in a visible chat pane.

`after` is the `seq` of that bot answer. A conversation opened later, while the conditions still hold, asks then. Typing before the answer finishes means the composer is not empty, so no call is made.

The server answers from the row when one exists for `(conversation, after)`. Otherwise it makes the call. A second request for the same key while the call runs waits for that call. The server returns `{ suggestion: null }` without a call when a newer message than `after` exists, the account switch or the conversation switch is off, no Fast model is set, the person has fewer than 5 own messages in total, or the backoff in [Learning](#learning-from-outcomes) skips this answer. A null result is also stored, so the same answer never calls twice.

### What reaches the model

One request to the Fast task tier (spec 0043, `backgroundTarget`), with Fast's effort, through `askFast` and `meteredStream`. It goes only to the account Fast already uses. Nothing goes to TypeSafe or any other service. The request has a 6-second limit and an output cap of 160 tokens. A timeout or a parse failure stores a null row.

The prompt, in this order, so the stable part comes first and can be cached (spec 0064, prompt cache):

1. **System text.** Fixed. It says: write the next message this person would send, in their language, length, and register, never in the bot's style; answer `null` when the next message is not predictable; mark cut points; rate confidence. It asks for JSON only: `{"reply":"..."|null,"cuts":[...],"kind":"...","confidence":0.0}`.
2. **Style summary.** The stored summary, at most 600 characters, or nothing.
3. **Examples.** At most 6 pairs, chosen on the server (below). Each pair is the bot message, clipped to its last 400 characters, and the person's reply that followed it, clipped to 200.
4. **The conversation.** The last 8 messages before and including the answer, oldest first. Each is labelled `person` or the bot's display name. Person messages are clipped to 300 characters. Earlier bot messages are clipped to their last 300. The answer itself keeps its first 400 and last 1,600 characters, because the question a person answers is usually at the end.

What is replaced or left out:

| Item                                                             | Sent as                                         |
| ---------------------------------------------------------------- | ----------------------------------------------- |
| An image or file                                                 | `[image]` or `[file]`, with no name or contents |
| A choice card                                                    | Its question and option labels                  |
| A run card                                                       | Its reason, no command, no output               |
| Tool steps, step results, hidden run-card results, system events | Left out                                        |
| The bot's SOUL, memory, facts, skills, and system prompt         | Left out                                        |
| The person's name (`personName`), account ids, device names      | Left out                                        |
| Messages of other conversations                                  | Only the example pairs                          |

The model answers with `reply`, `cuts`, `kind`, and `confidence`. The server drops a reply that is empty, longer than 200 characters, holds a line break, or repeats the bot's last sentence. It drops a cut that is not ascending, not inside the text, or splits a word. It adds `text.length` when the model left it out. It stores `text = NULL` when the confidence is under the threshold for that kind.

### Examples

Examples are chosen on the person's server, with SQL over the stored messages. A candidate is a person message that:

- directly follows a bot message in the same conversation, within 30 minutes of it;
- is at most 200 characters, holds text, and is not a choice answer, a slash command, or only an attachment;
- was not sent from an `accepted` suggestion, so the model never learns from its own words;
- is from the last 90 days.

In a team chat, a candidate is a person post in the team conversation. A seat copy of a post is the same post and is used once. A message written by a bot, including a bot's message to another bot, is never an example and never counts as the person's voice. The same rule holds for every chat, so a team chat changes only where the candidates live.

Ranking: up to 3 pairs whose bot message matches the current answer best in `messages_fts` (`bm25`, a query built from the answer's last 300 characters, at most 12 terms), then the most recent candidates to fill 6, without duplicates. A pair with the same bot ranks first when scores tie.

### Style summary

One row in `settings` under `reply.style`: `{ text, builtAt, fromCount, throughSeq }`. `text` is at most 600 characters and describes the person's usual message length, language and script mix, register, punctuation habits, and up to 10 frequent phrases.

It is built by one Fast call from the person's last 200 own messages across all chats, each clipped to 200 characters, newest first, at most 12,000 characters in all. The same filters as examples apply.

It is rebuilt in the background after a suggestion request, never in its path, when:

- no summary exists and the person has at least 20 own messages; or
- 100 own messages arrived since `throughSeq`; or
- the summary is 14 days old and at least 20 own messages arrived since.

Only one build runs at a time. A failed build keeps the old summary and waits 1 hour before the next try.

### Ghost text

`Composer` gains a `suggestion` prop. `Conversation` owns the request and passes the value down.

Rendering uses the mirror layer the mention colour already uses (`.composer-highlight`): an `aria-hidden` element behind the textarea with the same font, padding, and wrapping. It holds the typed text in transparent ink, then the rest of the suggestion in `--text-quaternary`.There is no keycap or button; the hidden description tells screen readers that Tab inserts it. While the ghost text shows, the textarea's placeholder is empty so the two never overlap. The textarea gets `aria-describedby` pointing at a visually hidden line: "Suggested reply: <text>. Press Tab to insert." There is no live region, so a screen reader is not interrupted.

### One-line fit

The app picks the longest prefix that ends at a cut and fits on one line:

```text
fit(text, cuts, typed, width, measure) -> string | null
  for cut in cuts, longest first:
    candidate = text.slice(0, cut)
    if measure(candidate) <= width: return candidate
  return null
```

`width` is the textarea's content box width. `measure` measures text in the textarea's computed font on a canvas. The fit is computed again on a `ResizeObserver` change of the composer and when the font scale or pane zoom changes. A fit of `null` hides the ghost text. The model only marks a cut where the prefix stands on its own, so a cut never changes the meaning. When no cut fits, nothing shows.

### Keys and input

The composer state for one suggestion:

```text
hidden-ime   composing with an IME; ghost hidden
visible      draft is a prefix of the fitted text and the caret is at the end
mismatch     draft is not a prefix; ghost hidden, comes back if the draft is a prefix again
dismissed    Esc pressed; hidden until the next suggestion
filled       Tab pressed; the text is in the draft, no ghost
```

| Input                                         | When                                           | Effect                                                                                                                                              |
| --------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tab, no modifier                              | `visible`, no selection, mention picker closed | Inserts the rest of the fitted text, caret at the end. Does not send. Reports `used`                                                                |
| Tab                                           | any other state                                | Today's behaviour: the mention pick, or focus moves                                                                                                 |
| Shift+Tab                                     | always                                         | Today's behaviour                                                                                                                                   |
| Esc                                           | `visible`                                      | Hides the ghost text and reports `dismissed`. Comes after the mention picker in the Esc order and before the reply or edit chip and stopping a turn |
| Enter                                         | always                                         | Sends the typed text as today. An empty draft sends nothing. The ghost text is never sent                                                           |
| Typing, paste, voice text                     | any                                            | The draft is compared with the fitted text. A prefix keeps the rest visible, anything else is `mismatch`                                            |
| Caret moved away from the end, or a selection | `visible`                                      | Hidden until the caret is at the end again                                                                                                          |
| Up on an empty draft                          | `visible`                                      | Today's edit-last. The ghost text hides                                                                                                             |

The prefix compare is exact for Hangul and other scripts. For Latin letters it ignores case, and Tab inserts the suggestion's own remaining text.

IME: `compositionstart` moves to `hidden-ime` and `compositionend` compares again. `onKeyDown` already returns early for `isImeComposing`, so a Tab or Enter that ends a Korean syllable never accepts. A composing keystroke (`keyCode` 229) never changes state on its own.

The ghost text is never stored in `composerDrafts`. Switching chats and back reads the same server row, so no new call is made.

### Learning from outcomes

Clients report facts with `conversation.suggestReply.mark { suggestion, event, key }`, where `event` is `shown`, `used`, or `dismissed`. `shown` is sent once, the first time the ghost text renders on any device. The server keeps the first time of each fact.

When the person's next message arrives in that conversation, the server sets `message_id` and derives the outcome:

| Facts              | Next message equals the text up to one of its cuts | Outcome     |
| ------------------ | -------------------------------------------------- | ----------- |
| `used`             | yes                                                | `accepted`  |
| `used`             | no                                                 | `edited`    |
| `shown`, no `used` | yes (typed by hand)                                | `matched`   |
| `shown`, no `used` | no                                                 | `ignored`   |
| `dismissed`        | any                                                | `dismissed` |
| not `shown`        | any                                                | `unseen`    |

A new bot answer before any person message ends the row the same way, with no message. Equality trims spaces and ignores a final period.

The threshold for a kind is computed at request time from the last 40 rows of that kind whose outcome is not `unseen`. There is no stored learning state to drift or repair:

```text
score = accepted + matched + 0.5 * edited
rate  = score / shown
base  = 0.70                          set by the eval below
if shown < 10:        threshold = base
elif rate < 0.10:     kind is off for 7 days, then 1 in 5 answers may show it again
elif rate < 0.20:     threshold = base + 0.15
elif rate > 0.60:     threshold = max(0.60, base - 0.05)
else:                 threshold = base
```

A cost backoff applies before the call: when the last 20 shown suggestions in all kinds have a rate under 0.05, only 1 in 4 finished answers asks the model. The skipped answers store a null row with no call and no usage.

The base threshold and the kind list are set by `npm run eval:reply-suggest`, like `eval:team-route`. Its labelled set in `apps/server/src/conversations/reply-suggest-eval` is synthetic: invented chats and replies. The eval reports precision of shown suggestions and the share of answers that get one. A person can run the same eval on their own server against their own rows with `REPLY_SUGGEST_EVAL_DB=<path> npm run eval:reply-suggest`. That run prints numbers only and writes no text to the repo.

Rows keep `text` for 30 days. After that the text is cleared and the counts remain for learning.

### Team chats

The trigger waits for every answering and working member of the newest post (condition 3). The recent messages are the team thread as the router reads it (spec 0064, team chat routing): the team conversation and its seats in time order, each labelled. Seat copies of person posts are shown once. Examples follow the rule above, so only the person's own posts are the voice. The row's `bot_id` is the member whose answer is newest.

### Cost and usage

Two new background kinds in `BACKGROUND_USAGE_KINDS` (spec 0076):

| Kind            | What calls the model                                                 |
| --------------- | -------------------------------------------------------------------- |
| `reply-suggest` | One suggestion call. `bot_id` and `conversation_id` are the answer's |
| `reply-style`   | One style summary build. No bot, no conversation                     |

Neither row has a `turn_id`, so per-turn usage and the token bench do not change. Settings → Usage lists them under Background calls as "Reply suggestions" and "Reply style".

Estimate (guess, to check in phase 1 with real counts): about 3,000 to 5,000 input tokens and at most 160 output tokens per suggestion. The system text and style summary come first so the cache can reuse them. The style build is about 4,000 input tokens, at most once a day in practice. A person who ignores every suggestion pays a quarter of the calls after 20 shown ones.

### Settings

- Settings → General, a **Reply suggestions** switch with one line: "After a bot answers, suggest your next message. Uses the Fast model." Stored on the server as `settings.replySuggest` (default true) through `settings.update { replySuggest }`, so every device and the CLI agree.
- Under the switch, **Your writing style** shows the summary text and "Built <date> from <n> messages", or "Not built yet". **Reset** calls `conversation.suggestReply.reset`, which deletes the summary and every suggestion row. Learning starts again.
- The conversation menu has **Turn off reply suggestions here** and **Turn on reply suggestions here**, through `conversation.settings { replySuggest: false | null }`. Null follows the account switch.
- An older server shows the `UpdateNeeded` notice in place of the switch and the style block. The conversation menu items are hidden.
- CLI: `maru settings set --reply-suggest on|off`, and `maru settings get` prints `reply suggestions: on`.

### Protocol

| Method                            | Params                                                         | Result                                                                                         |
| --------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `conversation.suggestReply`       | `{ conversation, after }`                                      | `{ suggestion: ReplySuggestion \| null }`                                                      |
| `conversation.suggestReply.mark`  | `{ suggestion, event: "shown" \| "used" \| "dismissed", key }` | `{}`                                                                                           |
| `conversation.suggestReply.reset` | `{ key }`                                                      | `{}`                                                                                           |
| `settings.update`                 | adds optional `replySuggest: boolean`                          | `settings` adds optional `replySuggest` and `replyStyle: { text, builtAt, fromCount } \| null` |
| `conversation.settings`           | adds optional `replySuggest: false \| null`                    | the conversation row adds optional `replySuggest`                                              |

All three new methods are person methods. A bot cannot call them (`gateBot`). `mark` and `reset` are idempotent by `key`, and `mark` keeps the first time of each fact. They go in the non-CLI list of `settings-parity.ts` like `conversation.catchUp`. No new event: settings changes use the `settings` event and conversation changes the `conversation` event.

Old peers (spec 0048): each new method is a feature checked with `useServerFeature`. An old app never calls them, so an old app on a new server costs nothing. The new fields are optional, so an old app parses them and ignores them. `usage.tokens` parses `kind` with `oneOf(USAGE_KINDS)`, so phase 1 adds an old-peer test that an older app reads a result holding a `reply-suggest` row, and follows the repo's way of adding a kind if it does not.

## Security and privacy

- Text goes only to the account the Fast tier already uses. The table in [What reaches the model](#what-reaches-the-model) is the whole list.
- Examples and the style summary are built on the person's server and never leave it except inside that one request.
- The style summary is visible in Settings and can be deleted with Reset. Suggestion text is cleared after 30 days.
- A suggestion only fills the draft. Sending still needs Enter, so no message is sent without the person.
- No approval path changes.

## Test plan

- Server, prompt: a pure `buildSuggestPrompt(rows, examples, style)` gives the order above, the clip lengths, the replacements for files, cards, and steps, and leaves out SOUL, memory, `personName`, and step results.
- Server, examples: candidates follow a bot message within 30 minutes; choice answers, slash commands, attachment-only messages, accepted suggestions, and bot-authored messages are left out; a team post and its seat copies count once; FTS matches rank first, then recency.
- Server, calls: one call per `(conversation, after)` with two concurrent requests; a stored null is not called again; a newer message, the switches off, no Fast model, and fewer than 5 own messages return null with no call; a timeout and bad JSON store null; a reply with a line break, over 200 characters, or a cut inside a word is dropped or fixed.
- Server, learning: each outcome row from the table; thresholds at the boundaries 10, 0.10, 0.20, 0.60; the 7-day off and the 1-in-5 probe; the cost backoff skips with no usage row; 30-day text pruning keeps counts.
- Server, style: the three rebuild rules; one build at a time; a failure keeps the old summary and waits an hour; Reset deletes rows and summary.
- Server, usage: `reply-suggest` and `reply-style` rows with the right bot and conversation and no `turn_id`.
- Protocol: method samples, the old-peer tests for optional fields and the new usage kinds, the feature gate.
- Desktop: `fit` with a fake `measure` (longest cut that fits, a shorter cut at a narrower width, null when none fits); the request fires once and only under the six trigger conditions; Tab fills and does not send; Tab with the caret in the middle, a selection, or the mention picker open keeps today's behaviour; Esc order; Enter on an empty draft sends nothing; prefix typing keeps the rest; a mismatch hides and a prefix brings it back; Korean composition events hide the ghost and a composing Tab or Enter does not accept; marks are sent once; the keycap stops after 5 uses; the setting and conversation switch; the update notice on an old server.
- UI audit: add composer states with ghost text at the narrow and wide window sizes, light and dark, to `STATES` in `scripts/ui-audit.mjs`.
- Eval: `npm run eval:reply-suggest` on the synthetic set sets the base threshold; its numbers go in the phase 4 pull request.
- `npm run check` on each phase.

## Phases

Each phase is one issue and one pull request, and each ends usable or checkable.

1. **Server suggestion API.** The `reply_suggestions` migration, `conversation.suggestReply` and `.mark`, the prompt builder, example selection, the call with Fast, null rows, the `reply-suggest` usage kind, `settings.replySuggest` with the CLI flag, protocol samples and old-peer tests. Check: server unit tests, and a `maru` round trip on a test server with a fake model. Report real token counts against the estimate.
2. **Composer ghost text and keys.** The `suggestion` prop, the mirror rendering, `fit`, the key table, IME handling, `shown` / `used` / `dismissed` marks, the Settings switch, the update notice, the design file update in `docs/design/components-chat-messages.md`, and UI audit states. Check: component tests and `npm run ui:audit`.
3. **Style summary.** The `reply.style` row, the rebuild rules, the `reply-style` usage kind, the Settings style block, and `conversation.suggestReply.reset`. Check: server tests and the UI audit.
4. **Learning from outcomes.** Outcome derivation, per-kind thresholds, the cost backoff, text pruning, and `npm run eval:reply-suggest` with the synthetic set. Check: server tests and the eval numbers in the pull request.
5. **Per-conversation switch.** `conversation.settings { replySuggest }` and the two menu items. Check: protocol and desktop tests.

## Open questions

- Should a suggestion also appear after a Worker report or a routine's message, which are not answers to the person? This spec says no, because condition 3 needs a turn the person started.
- The kind list is a first guess. Phase 4's eval may merge or split kinds.
- A model's own confidence is only roughly calibrated. If the eval shows it adds nothing over the per-kind rate, phase 4 can drop it and keep only the learned rate.
