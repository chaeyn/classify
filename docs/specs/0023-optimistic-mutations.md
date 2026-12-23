# 0023. Optimistic Gateway mutations

- Status: accepted
- Milestone: M2 Desktop workspace
- Issue: #249
- Related: [0018](0018-bot-first-conversations.md), [0019](0019-model-accounts.md), [0020](0020-memory-and-artifacts.md), [0021](0021-orchestrated-jobs.md)

> Note: this spec describes the earlier OpenClaw Gateway integration. Maru Server replaced it ([ADR 0013](../adr/0013-replace-openclaw-with-classify-server.md)); see [spec 0027](0027-classify-server.md) for the current design.

## Goal

Slow Gateway writes (bot delete, group session CRUD, routine toggles, memory clear, model account remove, worker dismiss/stop) update the desktop UI immediately. The Gateway call runs in the background. On failure Maru rolls back and shows a calm toast that names the action and offers Retry. Confirmation dialogs for destructive actions still appear; they close as soon as the user confirms.

## User stories

- I delete a bot and it leaves the roster at once; the confirm dialog does not sit on a spinner.
- If delete fails, the bot returns and a toast says what failed with Retry.
- I toggle a routine and the switch flips before `cron.update` returns; a denied scope rolls it back.
- I create a bot and see a dimmed placeholder row until the Gateway returns a real id.
- Pin/unpin and Edit agent stay instant (local storage); they do not wait on the Gateway.

## Scope

| In | Out |
|---|---|
| Shared `runOptimisticMutation` helper (apply → commit → rollback + toast) | Workspace pane layout / split chrome |
| Calm in-app toast host with Retry (no new UI dependency) | OS `Notification` for these failures |
| Bot delete/create (placeholder), group create/rename/delete | Gateway protocol changes |
| Routine enable/disable/run now (and schedule via same helper) | Redesigning Worker pane chrome |
| Memory item clear, model account remove (and add list refresh) | Silent Homebrew / auto-sudo |
| Worker dismiss (Jobs list / job cards) | Worker pane chrome / stop control layout (still uses existing busy path) |
| Pending dim (`data-pending`) + reconcile with next `index` push | |

## Design

### Shared helper

`apps/desktop/src/renderer/assistant/optimisticMutation.ts`:

1. `apply()` — patch local state / UI; return a snapshot for rollback.
2. Mark pending id when the row remains visible (dimmed).
3. `commit()` — Gateway / IPC call.
4. On success — clear pending; next `agents.list` / `sessions.changed` / jobs watch overwrites truth (dedupe if server already matches).
5. On failure — `rollback(snapshot)`, clear pending, toast `{ failureLabel, retry }`.

### Toast

Lightweight host under the assistant chrome (`toasts.ts` + `ToastHost.tsx`). Live region, auto-dismiss, Retry button. No new Radix package.

### Store overlays

Assistant store keeps a small `pending` map and optional index overlays (removed agents, placeholder agents, routine enabled flips). On every `index` / `snapshot` push, Maru reapplies still-open overlays so a slow RPC cannot fight a newer list. When the server already reflects the optimistic outcome, the overlay drops (dedupe).

### Create bot

Unknown id up front: insert `pending:<localId>` agent (dimmed), close the dialog, then swap to the real `agentId` (and write appearance) on success. Failure removes the placeholder and toasts. The dialog sends the name only. Model, title, and instructions are omitted, so the placeholder has no title, `agents.create` uses the Gateway default model, and no instructions file is written.

With a Maru Server paired (`index.serverPaired`), the app makes the bot's id itself (a UUID) and the placeholder carries that id, so there is no swap: `bot.create` takes the id, a Retry sends the same id and cannot create a second bot, and the dimmed row stays until the roster lists the id (`reconcileOverlay` drops it then), since the server answers before its `bot` event arrives. Delete of a server bot calls `bot.delete` through the same overlay as a Gateway bot.

### Teams

Create, rename, and delete do every local write inside `apply()` (`groupMutations.ts`), so the toast's Retry redoes the local row and the Gateway call together. A new or renamed team row is dimmed (`data-pending`) until `sessions.create` / `sessions.patch` returns. Create checks `tools.agentToAgent` first; only an explicit `enabled: false` stops it at the notice. An unreadable policy (no `config.get` or `operator.read`) does not block, because the Gateway default is on.

### Local-instant (documented)

- Pin/unpin (`maru.pinned-bots`) and Edit bot appearance are local and already immediate; they stay outside Gateway optimism.
- Worker dismiss is local hide on the Gateway watch side; UI still removes the row immediately and rolls back on error.
- Worker pane **Stop** keeps its existing busy control (this change avoids Worker pane layout edits).

## Security & approvals

Destructive confirms remain. Optimism never skips Gateway scope checks; a missing `operator.admin` surfaces as rollback + toast.

## Test plan

- Unit: helper success, failure rollback, retry callback.
- Store: optimistic delete + index reconcile race (agent still present / already gone).
- UI: DeleteBotDialog closes before RPC settles; routine toggle rollback; create-bot placeholder.
- `npm run check`.
