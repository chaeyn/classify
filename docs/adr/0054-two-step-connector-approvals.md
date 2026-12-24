# 0054. Two-step connector approvals pair a preview with one card

- Status: accepted
- Date: 2026-12-15
- Issue: #1962
- Related: spec [0003](../specs/0003-approvals-and-safety.md), spec [0028](../specs/0028-connectors.md) §7, ADR [0013](0013-replace-openclaw-with-classify-server.md)

## Context

Some connector tools send in two calls. The first returns a preview and a `confirmToken` and sends nothing; the second repeats the call with the token and sends. Approval was bound to the exact arguments of each call, so the two calls produced two cards. Both cards said "Sent" after approval, although the first call only previewed, and the second card showed the raw token. Flow's `flow/primary` `flow_send_chat_message` exposed this on 2026-12-15.

The rule must be generic. A connector can declare the pattern, or the server can recognise the result shape. The server must still ask when the content changes between the preview and the confirm call, and it must never show the token.

## Decision

- A tool rule may set `twoStep: true` in `classify.json`. A call with no token argument for such a tool runs without a card because it sends nothing. The server records the preview.
- A result with `applied: false` and a token field is a preview even without the flag. When its card is approved, the approval is marked `preview_only` and the card reads **Preview**, never "Sent".
- `connector_previews` stores one row per preview: bot, conversation, address, tool, a binding hash of the arguments with token arguments removed, the redacted arguments and plan, whether the plan matches those arguments, the approval, and the expiry (the bot's approval window). A confirm call finds the newest unexpired row with the same conversation, address, tool, and binding. It runs without a card only when the row is approved and its plan matched.
- Token arguments are `token`, `confirmToken`, `confirm_token`, `confirmationToken`, `approveToken`, and `approvalToken`, ignoring case and `-`/`_`. Cards and transcript messages show `confirmation token`. The raw value stays in the stored step so the server can execute the approved call.
- `approvals.preview_only` is an additive column. Migration 86 adds it and the `connector_previews` table.

## Consequences

- One preview and one confirm call share one approval when their content matches. A changed argument or a plan that differs from the card asks again, so the user never approves content they did not see.
- A declared two-step preview call is allowed without a card even in a mode that asks for sends. The tool's declaration is reviewed with the plugin catalog, and a result that is not a preview still follows the normal decision.
- `connector_previews` holds redacted arguments and plans, not token values. Rows expire with the bot's approval window and are deleted on the next insert after expiry.
- Older clients ignore `previewOnly` and keep the previous label. The field is optional in the protocol.
