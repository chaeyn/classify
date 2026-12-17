# 0009. Composer controls: permission, model, and reasoning effort

- Status: accepted (with first implementation)
- Milestone: P (public alpha) / desktop
- Issue: #75
- Related: PRODUCT.md §4 (security and approvals), spec 0001 (assistant panel), spec 0003 (approvals), spec 0008 (connection settings), spec 0027 (Maru Server)

Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

Updated 2026-12-14 for issue #1887: the model picker shows each model once and the server builds the account chain. See spec [0086](0086-model-only-picks.md).

## Goal

Let a user see and change, per chat, which model answers, how hard it thinks, and what it may do on the server host and in the bot folder. Let them pick what a bot that sets no mode of its own starts with.

## Problem

The composer had no permission setting, no model picker, and no effort picker. A user had to edit configuration or type slash commands to change any of them, and could not see the current values at all.

## User stories

- In the composer's bottom row I see this chat's permission on the left and its model and effort on the right, and I change each one from a menu.
- When I pick Full access, Maru warns me and asks first.
- When this device or the server cannot change a control, the control says exactly why.
- In Settings → General I choose the default permission mode and effort that bots which set none use.

## Scope

| In | Out |
| --- | --- |
| Per-chat model, thinking level, and permission mode through `conversation.settings` | Changing a bot's configured defaults from the composer (`bot.update`) |
| The model override sets the head of the bot's fallback chain for that conversation | Reordering the rest of the fallback chain from the composer (spec 0026) |
| Account defaults for permission mode and effort, held on the server | Per-device differences in those defaults |
| Disabled controls with the reason when a method is unavailable | Scopes, dropped entirely (spec 0027 §1 item 4) |
| Confirmation before Full access | Controls in the Worker composer in the rail |

## Design

### Conversation fields

All three live on the conversation row and persist on the server.

| Control | Read from | Write with |
| --- | --- | --- |
| Model | `conversation` row `model`; choices from `model.list`, grouped by account | `conversation.settings { model }`, `null` clears |
| Reasoning effort | row `effort`; each model's `efforts` in `model.list` | `conversation.settings { effort }`, `null` clears |
| Permission | row `permission`; bot `permission` from `bot.list`; the account default from `settings.get` | `conversation.settings { permission }`, `null` clears |

A conversation is overridden when its `model` or its `effort` is set. The effort menu lists the levels `model.list` reports for the selected model, and falls back to off, low, medium, high, and max when it reports none.

### Composer override

The composer shows one control, for example `Opus 5.5 · Medium`. Its menu sets a model or an effort for this conversation only (`conversation.settings`). The single **Default** row at the top of the model menu shows **Recommended model** and clears both overrides so the chat returns to the bot's model and effort. A new chat does not ask: it uses Settings → Models. The account default is the Default task tier's model (the manifest's default chat model when that model is on an account) and the account effort. Each bot stores its own model chain and effort, and a turn uses those unless the conversation overrides them.

Maru Server has one permission field, `permissionMode`; the retired Gateway session fields `execSecurity` and `execAsk` do not exist.

The full chat composer shows a microphone button for voice input ([spec 0068](0068-voice.md#desktop-composer)). A click starts recording and a second click stops it; holding it for 500 ms or longer makes the release stop it. Maru Server transcribes the audio and the text goes into the draft at the caret without being sent. Esc while recording cancels it before Esc stops a running turn.

### Permission labels

| Mode | Label | What it allows |
| --- | --- | --- |
| none | Default (bot's mode) | Follows the bot's setting, or the account default from `settings` when the bot sets none. |
| `read-only` | Read only | Reads in the workspace. No file changes, no commands. |
| `guarded` | Ask first | Reads and writes in the bot folder. A human approves commands outside the allowlist. |
| `workspace` | Auto review | Reads and writes in the bot folder. A reviewer model approves commands and asks a human when unsure. |
| `full` | Full access | Any file, any command, no approvals. |

### Availability

Every paired device is the owner and there are no scopes, so a control is never disabled for a missing scope (spec 0027 §1 item 4). A control is off in two cases:

- The primary is unreachable: "Connect to the server to change this."
- The model list has not loaded: only the model picker is off, with the `error` or `reason` that `model.list` returns.

Full access needs the confirmation field (`confirm: "full-access"`) on `conversation.settings` and `settings.update`; the method refuses without it (spec 0027 §2.6).

### Data flow

- The composer reads the three values from the `conversation` row that `bot.list` and `conversation.read` return, the bot's own mode from `bot.list`, and the choices from `model.list`.
- `conversation.settings { conversation, model?, effort?, permission?, key }` writes the change, stores the `conversation` event, and returns the conversation. On failure the menu shows the old value again and the composer shows the error.
- A model choice sets the head of that conversation's fallback chain; the rest of the chain still stands behind it (spec 0027 §2.2, spec 0026). A centered notice appears immediately before the next new message in that conversation. It shows the original and final model when several manual changes occur before sending, using the known models' names and provider marks. Reasoning-only changes and resets are reflected in the composer control.
- Settings → General reads `settings.get` and writes `settings.update { permission, effort, key }`. These are account defaults, so they hold on every device and for the `maru` CLI; a conversation that sets its own value ignores them.

### When the model list does not load

`model.list` returns a tagged result: `fresh`, `refreshing`, `stale` with a `reason`, or `failed` with an `error`, each with the account's models, `builtIn`, and `fetchedAt`. Maru never shows a bare empty list in place of a failure. Now:

- The composer shows the `error` or `reason` (for example a rejected credential or a timeout) instead of a silent empty list. A list with no `models` array is an error too.
- The model menu in the composer and in Settings → Models opens even when the list failed, and shows the error or notice under its choices with **Retry**. Retry calls `model.refresh { key }`, so the server rebuilds its catalog instead of answering from cache.
- Opening the composer's model menu reads `model.list` again in the background, and the composer also refreshes its model list when model accounts change or a `conversation.settings` patch fails, so an added account appears and a removed account disappears without switching chats. The picker lists only accounts present in `account.list` (keyed by account id) and ignores any model list whose account row does not exist.
- Settings → Account → Model accounts reloads when the connection changes and shows a failed read with **Retry** instead of staying on "Loading…".

### Highest effort label

When a model offers `max`, the composer displays it as **Ultra** in the effort menu and selected pill. The label uses a subtle gradient based on the active bot’s accent, with lighter, more saturated stops in light theme and plain text in forced colors or higher contrast. It uses the same weight as other effort labels. Selecting it sends the existing `max` value.

### Model names

The composer model menu shows each model once, by its readable name, grouped by provider/engine for subscriptions and by account display name for API-key accounts. The account is not picked here; the server builds the account chain at turn time (spec 0086). A provider mark appears beside subscription headings, and a neutral mark beside API-key account headings. The model id is a tooltip on that name. Current models are listed first, newest of each family first. Legacy models sit under a collapsed **More models** row, and a selected legacy model stays visible while the row is collapsed. A model released within the last 7 days, or a provider-reported model the manifest does not know, shows a New badge. Task-model menus and Settings → Models use the same names and the same fold (spec 0043, spec 0044).

## Security and approvals

- Full access requires a confirmation that says the bot can change any file and run any command without asking, that a command waiting for approval runs, and that switching back does not undo its work. The confirmation is a protocol field, so the `maru` CLI asks the same way.
- The server enforces the mode; there are no scopes to mirror.
- The server validates every `conversation.settings` call. It accepts only the three fields and the four permission modes.

## Test plan

- Unit: the `conversation.settings` validator (including a missing full-access confirmation), the service against a fake server (read, patch, a rejected full-access patch, a failed `model.list` and its error text, a Retry that calls `model.refresh`), the `model.list` parser (`fresh`, `stale`, `failed`), and the composer and Settings components.
- Live: on a test bot, set model, effort, and `guarded`, read them back from `bot.list` and `conversation.read`, confirm `full` is refused without the confirmation field, then clear all three.
