# 0118. Safe `classify send` input and same-turn duplicate suppression

- Status: accepted (with the implementation PR)
- Date: 2026-12-24
- Issue: [#2492](https://github.com/chaeyn/classify/issues/2492)

## Problem

Bots often run `classify send "..."` with double quotes around Markdown that contains inline-code backticks. The shell executes the backtick contents, prints an error, strips the spans, and still posts the mangled text. The bot reads the error as a failed send and posts the corrected text again in the same turn, leaving two visible rows in every client: the mangled Markdown and the complete plain message.

## Goal

Bots can pass message text without shell expansion, and a same-turn repeat of a visible bot send collapses to one visible row while old clients keep working.

## Scope

In:

- `classify send --stdin` reads the whole message text from stdin.
- Safe quoting guidance in `CLASSIFY_COMMANDS_TEXT` and `skills/classify/SKILL.md`.
- Server replacement of an earlier same-turn visible bot send that is a near-duplicate of a newer one, in one transaction with events and unread recount.

Out:

- New protocol methods, fields, events, or migrations. `replaced_by` already exists for edits and queued messages.
- Changing how progress notes, quiet posts, ask cards, run cards, or secret cards are stored.
- Client rendering changes. Clients already re-read on a `message` event and hide rows with `replaced_by` set.

## Design

### `classify send --stdin`

`--stdin` reads UTF-8 from stdin until EOF (including a TTY) and strips one trailing newline or CRLF, keeping interior newlines. It combines with `--progress`, `--quiet`, and `--file`, and is refused with positional text words. Empty stdin is a usage error for a normal message or file post, and is an empty text for `--progress` and `--quiet`.

`--file` still sends the file without text when no `--stdin` is given. The usage line lists `--stdin` and the error message for missing text names it.

### Commands text

The `classify send` line says to put `<text>` in single quotes because backticks, `$VAR`, and `$(...)` expand inside double quotes, and to use `classify send --stdin <<'EOF'` ... `EOF` for text with backticks, single quotes, or `$`. The full commands text stays at or under 600 estimated tokens with the `# Classify` heading; untested wording in other lines is shortened rather than raising the budget.

### Near-duplicate sends

`apps/server/src/approvals/duplicateSend.ts` normalizes text with NFKC, lowercase, non-letter/digit/whitespace characters replaced by spaces, and whitespace collapsed, keeping letters and digits including Hangul.

Two non-empty normalized texts are near-duplicates when:

- they are equal;
- one is a substring of the other and the shorter is at least 70% of the longer; or
- the shorter is at least 20 characters, has at least 3 tokens, is ordered-subsequence of the longer with at least 40% of its token count, or their character-trigram Dice similarity is at least 0.75.

The first two rules catch punctuation and Markdown-only differences and a truncated tail. The subsequence rule catches backtick spans removed from a message, where the intervening code words are missing but the remaining tokens stay in order. Trigram similarity catches small word changes such as singular/plural edits. Short distinct texts and texts that normalize to empty never match.

Inside `postConversation`'s transaction, after inserting a visible bot send (`post` is `message` or `file`), the server looks for earlier visible sends by the same bot in the same conversation and `turn_id` with `replaced_by IS NULL`. Visible rows are `kind = 'file'` and `kind = 'progress'` with `json_extract(data, '$.send') = 1`; progress notes with `data = {}` are excluded. Each near-duplicate earlier row gets `replaced_by = new message id`, a `message` event for the earlier row id, and the conversation's unread count is recounted. The new row stays visible. Team answer turns post into their seat conversation through the same path, so the rule applies there too.

## Test plan

- `apps/server/src/cli/send.test.ts`: parse `--stdin`, reject text with it, send stdin text through a fake daemon, strip one trailing newline, empty stdin error and quiet behavior.
- `apps/server/src/loop/context.test.ts`: commands text stays within 600 estimated tokens and keeps asserted wording.
- `apps/server/src/approvals/duplicateSend.test.ts`: normalization and predicate true and false pairs.
- `apps/server/src/approvals/approvals.test.ts`: same-turn mangled then complete visible send through `conversation.post` and the CLI; earlier row replaced, events appended, unread recounted, later distinct send and progress note untouched, other turns unaffected.

## Passive delivery (#2777)

The server buffers bot, Worker and scheduled check-in drafts until it knows
whether the turn may publish. A Worker wake, periodic check-in or return trip
of a team exchange has already received its input. Its free-form final text
stays in the turn record. An explicit send, input card or failure can reach
the user. The first response to a delegated question still goes to its sender.
A scheduled reminder, routine output, greeting or team report keeps its own
delivery contract. A background turn that ends without sending leaves no
chat row, notice or unread increment.
