# 0060. Editing a draft approval re-plans two-step sends

- Status: accepted
- Date: 2026-12-18
- Issue: #2237
- Related: spec [0003](../specs/0003-approvals-and-safety.md), spec [0028](../specs/0028-connectors.md) §7, ADR [0054](0054-two-step-connector-approvals.md)

## Context

A draft card for a connector write previews the exact call the server will make. The person can fix text in the card, so the server must validate that only body-like text arguments changed, keep the pending approval bound to the edited call, and for two-step sends get a new confirmation token because the old token is invalid once arguments change. The card and the bot's turn must see the final text, and tokens must never return to the app or appear in logs.

## Decision

- `approval.edit` takes `{ id, arguments, key }` and is allowed only for a person on a pending draft approval.
- Only body-like string arguments (`contents`, `content`, `text`, `body`, `message`, `subject`, `title`, `description`, `comment`, `caption`, `note`, `prompt`, and the draft mapping's body and subject) may change. Ids, recipients, token arguments, unknown arguments, non-text values, answered approvals, and expired approvals are refused.
- An unchanged edit returns the current card data and runs no plan step.
- For a two-step confirm call, the server runs the plan step again without the token, stores the new token only in the pending call and the stored step, and returns the redacted arguments, the observed plan target, the refreshed preview, and `recipientChanged`. When the re-plan changes a non-edited field, including `observed`, `recipientChanged` is true so the card refreshes without sending.
- For a single-step write, the pending arguments and binding change without a connector call.
- Approving afterwards executes the edited call, records `edited` and `observed` on the approval, writes a `tool.edit` audit row without the text, and gives the bot the final arguments and a result note with the sent text.
- Edits are idempotent by `(approval id, key)`. The result is stored token-free.
- Migration 97 adds `approvals.edited`, `approvals.observed`, and `approval_edits`. The new method is listed in `app.version.features` as `approval.edit`.

## Consequences

- The raw confirmation token stays server-side; responses, approval rows, events, and logs carry only `confirmation token`.
- Older apps keep the read-only card and ignore the additive approval fields. Newer apps hide the editor when the server's feature list lacks `approval.edit`.
- A second edit after a recipient change compares against the latest plan, and the person can approve the refreshed card.
