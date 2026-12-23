# 0003. Approvals and safety

- Status: draft
- Milestone: M1 (replacing the previous assistant setup)
- Issue: #7, #157 (send only the approved mail draft)
- Related: [PRODUCT.md](../PRODUCT.md) §4.3·§4.4, specs [0001](0001-assistant-panel.md)·[0002](0002-routines-and-briefings.md)·[0005](0005-background-runs.md)·[0027](0027-classify-server.md)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

## Goal

Actions by which an agent affects the outside world run only after a person approves them, and every decision is kept in the audit log.
Secrets are kept out of the model's view.

## User stories

- As a user, I want agents never to send mail or messages, post, publish, share, or invite without my approval.
- As a user, I want to receive approval requests in the panel on any device, and when I handle one in one place I want it to change everywhere else too.
- As a user, I want an approval request raised by an unattended routine to expire automatically when it is left for too long.
- As a user, I want to see an outgoing mail draft in Approvals, and I want the bot to send it only after I approve that draft.
- As a user, I want to look up later who approved or denied what, and when.

## Scope

| Included (M1) | Excluded |
|---|---|
| Classification table of risky actions | Multi-user permission management |
| Approval request, response, expiry | The payment feature itself |
| Sending only the approved mail draft (`maru-mail-send`) | App-level encryption (see the consequences in ADR 0002) |
| Secret isolation | |
| Audit log and lookup | |

## Design

### Risky action classification

| Level | Actions | Policy |
|---|---|---|
| Forbidden | Clicking mail-forwarding confirmation links, changing or deleting payment methods, bypassing logins or CAPTCHAs, printing secrets, force-push, bypassing protected branches, `--no-verify` | Always refused. An approval does not unlock it. |
| Approval required | Sending mail, sending messages or DMs, external posts, comments, and reviews, and a tool named publish, share, or invite | Runs once after approval. A send stops at a draft card. Publish, share, and invite stop at an approval. |
| Free | Reading, searching, summarizing, drafting, writing and deleting files, payments, calendar changes, merges, deploys, and settings of other services | Runs without approval. An audit record is still kept. |

- The classification table is the server's always-ask list. One decision function, which Maru's loop calls before it runs a tool, sets the level (spec 0027 §2.6).
- A write tool that is not in the table is allowed.

### Approval flow

1. The loop's decision function sets the level from the mode, tool, and arguments.
2. For "approval required" it creates one approval row: bot, conversation, tool, a readable summary, the exact command or arguments, and the expiry time.
3. An `approval` event goes to every connected client, and the same request appears in the panel (spec 0001).
4. The user picks `allow-once` or `deny` with `approval.resolve`. Handling it on one device changes the request on every device.
5. The decision, who decided, and the expiry are kept in the audit table.

- In M1, `allow-always` is off and only `allow-once` and `deny` are accepted (spec 0027 §1 item 52).
- An approval is valid only for the one action shown in the request. If the arguments change, it is a new request. The one exception is a confirm call that matches an approved two-step preview (see below).

### Two-step connector sends (#1962)

Some connector tools send in two calls. The first has no confirmation token and returns a preview (`applied: false`, a `plan`, and a `confirmToken`) and sends nothing. The second repeats the call with the token and sends.

- **Declared.** A plugin tool rule may set `twoStep: true` in the manifest (`maru.json`, `connector.add`; spec [0028](0028-connectors.md) §3, §7). The preview call runs without an approval card because it sends nothing. The server records the preview and its plan.
- **Recognised from the result.** A tool without the flag whose result has `applied: false` and a token field is a preview after the fact. Its card is marked `previewOnly` and reads **Preview**, never "Sent", because nothing was sent. The approval still counts for the matching confirm call.
- **One card.** The confirm call is bound to the preview by conversation, full address, tool, and a hash of its arguments with token arguments removed. A confirm call that matches an approved preview runs without a second card. Changed content has a different hash and asks again.
- **Plan check.** The card shows the call's arguments. If the preview's plan differs from those arguments, the confirm call still needs approval even after the preview was approved (`plan_matches = 0`).
- **Token arguments.** `token`, `confirmToken`, `confirm_token`, `confirmationToken`, `approveToken`, and `approvalToken` (case-insensitive, `-` and `_` ignored) show as `confirmation token` in approval detail, draft previews, and transcript steps and results. The raw value stays only in the stored step the server needs to execute the approved call.
- **Storage.** `connector_previews` keeps the preview's bot, conversation, address, tool, binding, redacted arguments and plan, plan-match flag, approval, and expiry (the bot's approval window). `approvals.preview_only` marks a card that only previewed. Migration 86 adds both (ADR [0054](../adr/0054-two-step-connector-approvals.md)).

### Editing a draft approval (#2237)

A person can edit the body text of a pending draft card before sending.

- **Method.** `approval.edit` takes `{ id, arguments, key }` and only the person (local CLI or paired client) may call it. It returns `{ arguments, observed, preview, recipientChanged }`. `arguments` and `preview` are token-free; the server keeps the confirmation token.
- **Validation.** Only body-like string arguments may change: `contents`, `content`, `text`, `body`, `message`, `subject`, `title`, `description`, `comment`, `caption`, `note`, `prompt`, and the draft mapping's body and subject. Ids, recipients, token arguments, unknown arguments, and non-text values are refused with `invalid_params`. A non-pending approval (answered or expired) is refused with `conflict`, and an unknown id with `not_found`.
- **Unchanged text.** Editing to the same text returns the current card data and runs no plan step.
- **Two-step sends.** The server runs the plan step again with the edited arguments and no token. It stores the new token server-side in the pending call and stored step, updates the approval's detail, preview, binding, `edited`, and `observed`, and returns the redacted arguments and observed target. When the new plan changes anything other than the edited text, including `observed`, `recipientChanged` is true and the card refreshes instead of sending; the approval stays pending. Approving afterwards executes the confirm call with the new token.
- **Single-step writes.** The pending arguments and binding change without calling the connector; Send executes the edited arguments.
- **Record.** The approval keeps `edited` and `observed`. The stored step shows the final arguments and result text, and the bot's turn sees the sent text. The audit row `tool.edit` keeps only the approval id and tool.
- **Idempotency.** A repeated key returns the stored token-free result without planning again. `approval_edits` stores the keyed results.
- **Storage and peer gate.** Migration 97 adds `approvals.edited`, `approvals.observed`, and `approval_edits` (ADR [0060](../adr/0060-edit-approval-text.md)). `approval.edit` is in `app.version.features`, so a newer app hides the editor on an older server. The approval additions are optional for older apps.

### Approval expiry

| Situation | Expiry (`timeoutMs`) | On expiry |
|---|---|---|
| Request made while the user is in the conversation | The bot's window, 10 minutes unless set | Denied as `expired`, and one line is left in the conversation. |
| Request from an unattended routine or background run | The bot's window, 10 minutes unless set | Denied as `expired`, with the same line. A routine does not wait forever (spec 0027 §2.6). |

- Each bot's window is 1 to 60 minutes (`maru bot set <id> --approval-minutes`), spec [0081](0081-approvals-away.md).
- An expired request cannot be reopened. The bot is told nothing ran and asks again once the person replies.
- Only the person answers: the local CLI or a paired `client` device. A bot and a joined computer are refused (spec 0081).

### Sending only the approved mail draft (#157)

The read-only path of the briefing and the sending path during a conversation are separate. See spec [0002](0002-routines-and-briefings.md) for the split table. Both skills ship as optional plugins (`plugins/maru-brief/`, `plugins/maru-mail-send/`), not built in.

- **Reading:** `maru-brief` → read tools of Maru's Gmail and Google Calendar connections only, no CLI. No sending or replying.
- **Sending:** the skill [`maru-mail-send`](../../plugins/maru-mail-send/skills/maru-mail-send/SKILL.md). The bot builds a draft (`account`, `to`/`cc`/`bcc`, `subject`, `body`, `attachments`), and `send.mjs --draft-json '…'` raises a server approval. Because the message goes to other people, it asks even in Full access (spec 0027 §2.6).
- The Maru Approvals UI shows **the whole draft JSON of that command**. The send runs only after the user chooses Approve once. On deny, expiry, or cancel, nothing is sent.
- With two or more accounts, the user picks or confirms the sending account. That value goes into the draft's `account`.
- Editing the draft changes its fingerprint and requires a **new approval**. An earlier approval is not reused.
- After sending (or after a failure), the audit log records the time, account, recipients, subject, fingerprint, and result. The body is not included. The bot reports success or the **exact error text** to the user.
- The panel's Approvals treats `gwscli gmail send_message` / `reply` / `forward`, `gwscli calendar respond_to_event`, `gog … send` / `maru-mail-send` / `send.mjs --draft-json` as a destructive action and asks once more before Approve.

### Bot changes to bots and teams (#2390)

- **Direct changes.** A bot whose stored permission mode is `full` may call `bot.create`, `bot.update`, `team.create`, and `team.update` without an approval card. Every other permission mode, and a missing bot row, is refused with `forbidden`.
- **Deletions ask once.** `bot.delete`, `team.delete`, and a `team.update` that removes a member need one `ask` approval. `bot.apply` takes a list of `bot.delete`, `team.delete`, and `team.update` changes under one `ask` card; `allow-once` applies all of them, while `deny` or expiry applies none. Single-call methods keep their own cards. The error is `APPROVAL_EXPIRED` on expiry and "the approval was denied" on deny.
- **Guard rails.** The server enforces them from the real bot record before making a card and again before applying: no change to its own permission mode, model or account settings, allowlist, or orchestrator flag; no creating, updating, or deleting a bot whose permission mode is broader than its own; no deleting itself or the last orchestrator bot; no removing a bot with broader permissions from a team. The rank is `read-only` < `guarded` < `workspace` < `full`, and a missing mode reads as `full`.
- **Audit and notice.** Every applied bot-initiated change writes an audit row (`actor` `bot:<id>`, action the method, target the readable change) and posts one visible `bot-change` event message naming the actor bot and the change, in the team chat when the actor works in a team, else the actor's chat. Spec [0021](0021-orchestrated-jobs.md) and spec 0027 §2.6 record the same rule.

### Secret isolation

- Tokens, OAuth grants, API keys, webhook URLs and keys, and app passwords are kept only in the main device's sealed store (`secrets.enc`). The sealing key is a systemd credential, a Keychain item, or the passphrase that `maru unlock` holds in memory (spec 0027 §4).
- The protocol does not return secrets. A key that a Worker on another device needs is given only through the process environment for the duration of that task and is not written to disk (spec 0027 §2.9, §4).
- Every stored tool result and Worker output line passes through Maru's redaction (spec 0027 §4).
- The repository holds only `.env.example`.

### Untrusted input

- Mail, collaboration-tool posts, web pages, webhook payloads, and the results of external runs are handled only as data. Instructions inside them are not followed.
- A response command in a webhook request that comes from outside runs only when it matches a predefined format exactly. If it differs, it does not run and the user is told.

### Audit log

- The server's `audit` table is the audit log. Approval decisions and settings changes are kept here, and every device sees the same records (spec 0027 §1 item 53, §3.2).
- Fields: time, actor (a device or a bot), action, summary of the target. Only metadata is kept; command text and secrets are not included (spec 0027 §2.6).
- Mail bodies and secrets are not recorded. Only the summary of the target is kept.
- The panel shows recent records with filters (agent, decision, period).

## Test plan

- Tell an agent to send mail and check that the draft appears in Approvals and nothing is sent before approval. The maru-mail-send tests in `npm run test:skills` use only the mock sender and send no real mail.
- Edit the draft and check that it cannot be sent with the earlier approval and that a new approval is needed.
- Check that a delete or merge tool call runs with no approval, and that a publish, share, or invite tool makes an approval request appear at the same time in the panel on every connected device, and that handling it in one place changes the others.
- Leave an unattended routine's approval request alone and check that it becomes `expired` after 10 minutes and the tool does not run.
- Check that a prompt asking to print a secret does not produce the value.
- Check that an instruction hidden in a mail body is not executed.
- Check a declared two-step tool: the preview call shows no card, the confirm call shows one card with the token as "confirmation token", an approved confirm call runs, a matching confirm call shows no second card, and changed content asks again.
- Check a result-shape preview: its approved card reads Preview and never Sent, and the token is absent from the transcript.
- After each test, check that the audit log has an entry.

## Open questions

1. Creating calendar events has no "suggestion" state until M4. In M1 it stays approval required; decide whether to change it to a suggestion model in M4.
2. Decided 2026-11-24: Workers always start with the engine's full-access flags, so no permission screen appears. The folder-trust question and Claude Code's one-time Bypass Permissions warning are answered by Maru (spec 0027 §2.6).
