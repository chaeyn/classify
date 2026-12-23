# 0026. Model fallbacks and failed turns

- Status: accepted (with first implementation)
- Milestone: P (public alpha) / desktop
- Issue: #333
- Related: spec 0009 (composer controls), spec 0019 (model accounts), PRODUCT.md §4 (approvals), OpenClaw agent model config (`model.primary`, `model.fallbacks`)

> Note: this spec describes the earlier OpenClaw Gateway integration. Maru Server replaced it ([ADR 0013](../adr/0013-replace-openclaw-with-classify-server.md)); see [spec 0027](0027-classify-server.md) for the current design.

## Goal

When a bot's model fails or disconnects, the user sees what failed and can retry, and can give each bot an ordered chain of fallback models so the Gateway tries the next one instead of giving up.

## Problem

A bot with a single model went silent when that model failed. The Gateway reported the failure, but Maru dropped it in three places:

- A chat `final` with `stopReason: "error"` and no text counted as a finished turn with no reply.
- A run that ended in `error` without tool steps was filtered out as empty work, so its error never showed.
- On reload, the empty assistant entry the Gateway saves for a failed model call (`stopReason: "error"`, `errorMessage`) was filtered out of history.

Maru also had no way to see or set a bot's fallback models, so one failing provider stopped the bot.

## User stories

- When the open chat's model fails, Maru shows a red toast beneath the conversation title. The chat keeps a collapsed failure row with the details and Retry on the newest turn.
- In Settings → Account → Model fallbacks I see each bot's primary model and its fallbacks, in order, and a warning for a bot with none.
- I edit a bot's chain (primary, add, reorder, remove fallbacks), and nothing changes on the Gateway until I press Save.

## Scope

| In | Out |
| --- | --- |
| Error row for failed live runs and saved failed entries, with Retry on the newest turn | Retrying older turns (resending would cut the messages after them) |
| Naming the failing model from the `final` message, lifecycle `model`, `fallback`, and `fallback_step` frames, or the saved entry | Per-attempt history of every model the chain tried |
| Per-bot chain read from `agents.list` (`model.primary`, `model.fallbacks`) | The global `agents.defaults.model` chain for bots that have their own entry |
| Saving one bot's chain through `config.get` + `config.patch` (`operator.admin`) when the user presses Save | Changing any Gateway config without an explicit Save |

## Design

### Failed turns

- A live failed turn in the open chat raises one dismissible red titlebar toast. Saved failures remain in a compact row that expands to the provider error or model attempts. Reading history does not raise a toast.
- `state.ts` ends a run as `error` when its `final` has `stopReason: "error"` (on the event or its message) and no visible text, with the message's `errorMessage`. `Run.failedModel` is the message's `provider/model`, else the last model the lifecycle frames named.
- Lifecycle `fallback` sets the run's model to the active model, and `fallback_step` to the next model (`next_fallback`) or the last one tried (`chain_exhausted`), so a failure names the model that failed last.
- `parse.ts` keeps an empty assistant entry with `stopReason: "error"` as a message with `failure: { error, model }`.
- `buildTimeline` emits a `run-error` item for each failed run (placed where its work would sit), unless that turn already has a saved failure entry, and for each saved failure entry. The item replaces the turn's "No reply" note. `retry` is true only in the newest turn opened by the user's own prompt.
- Retry calls `store.retryLastTurn()`: it rewinds to the newest prompt (`sessions.rewind` through the existing `replaceId` send) and sends it again with its attachments.

### Fallback chain

| Action | Gateway call | Scope |
| --- | --- | --- |
| Read chains | `agents.list` → `agents[].model.{primary, fallbacks}` | `operator.read` |
| Model choices | `models.list({ agentId })` (spec 0009, with its error and Retry) | `operator.read` |
| Save | `config.get`, then `config.patch { raw, baseHash, note }` | `operator.admin` |

`agents.update` takes only a primary model string, so fallbacks go through `config.patch`:

- The bot's entry in the authored `agents.list` gets `model: { ...existing object fields, primary, fallbacks }`. The patch carries the whole list with only that entry changed, so it means the same whether the Gateway merges list entries by id or replaces the array.
- A Gateway with no `agents.list` runs one implicit default bot. Saving that bot writes `agents.defaults.model`.
- A bot with no entry while a list exists is refused with a message, and so is a list that holds a secret `config.get` masked (`__OPENCLAW_REDACTED__`), so Maru never writes a mask back over a real value.
- `baseHash` makes the Gateway reject the save when its config changed since the read. The error shows in the editor.
- The main process validates every save: a known bot, a `provider/model` primary, at most 8 distinct fallbacks that differ from the primary.

### UI

Settings → Account → Model fallbacks: one row per bot with "Primary → fallback → …" (or "<primary> only. If it fails, this bot cannot answer."), and Edit. The editor has a Primary menu, the ordered fallbacks with Move up, Move down, and Remove, an Add fallback menu that lists only usable models not already in the chain, and Cancel / Save. Without `operator.admin` or `config.patch`, Edit is off and the reason shows above the list.

## Security and approvals

- Maru writes Gateway config only when the user presses Save, through the typed `config.patch` call. Loading Settings never writes.
- The Gateway enforces `operator.admin`; Maru mirrors the rule so the reason shows first.

## Test plan

- Unit: `readFailure` and the saved failed entry, `failedFinal` in `state.ts`, lifecycle fallback frames, `buildTimeline` failed-turn items (live, saved, deduplicated, Retry only on the newest turn), the error row and its Retry, `lastPrompt`.
- Unit: `parseModelChains`, `modelChainPatch` (list entry, object form, implicit default, missing entry, masked secret), `saveModelChain` (base hash, no admin, rejected patch), input validation, and the Settings editor (summary, add, reorder, save only on Save, read-only, Retry).
- Live (needs a real Gateway, not run here): save a chain on a test bot, read it back from `agents.list`, then point its primary at an unavailable model and confirm the run falls back or shows the error row.
