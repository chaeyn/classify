# 0129. Duskbot-style per-bot and per-team model management UI

- Status: proposed (approved by chaeyn for implementation)
- Date: 2026-12-29
- Issues:
  - [#2636](https://github.com/chaeyn/classify/issues/2636) desktop shared model picker
  - [#2637](https://github.com/chaeyn/classify/issues/2637) desktop bot panel
  - [#2638](https://github.com/chaeyn/classify/issues/2638) desktop team panel
  - [#2639](https://github.com/chaeyn/classify/issues/2639) desktop Settings > Models
  - [#2640](https://github.com/chaeyn/classify/issues/2640) server, protocol: model metadata (phase 2)
  - [#2641](https://github.com/chaeyn/classify/issues/2641) server, protocol: atomic bulk apply (phase 2)
- Related: spec [0043](0043-task-models.md) (task tiers), spec [0091](0091-settings-trim.md) (settings keep only decisions), spec [0086](0086-model-only-picks.md) (model-only picks), spec [0026](0026-model-fallback-and-failed-turns.md) (fallback chains), spec [0009](0009-composer-controls.md), spec [0032](0032-new-bot.md) (new bot dialog), spec [0122](0122-antigravity-accounts.md) (per-account fallback chains), design [components-bots-dialogs](../design/components-bots-dialogs.md), design [components-settings-terminals](../design/components-settings-terminals.md), design [components-chat-team](../design/components-chat-team.md)

## Problem

Model choices are spread across different, incomplete controls. The composer model menu picks one model and effort for a conversation, but it has no search, no "follow the bot's model" row, and no way to change the bot or every bot from there. The bot panel has no model section at all: the fallback chain editor and the tier-versus-chain choice that the server and desktop main already support (`bot.update` with `chain`/`tier`/`effort`, `controls.chains` and `saveModelChain`) have no UI after Settings was trimmed by spec 0091. The team rail lists member model pickers in the Members tab, but it does not say whether a model is set by the team or follows the bot, and it cannot apply a model to every member or clear seat overrides together. Settings > Models only shows provider and account cards; there is no way to search connected models, and the new-bot default is not visible in the app.

Duskbot's model management UI is the reference: a shared `ModelPicker`/`SimpleModelMenu` popover, a bot-panel `ModelSelectRow` with `BackupAis` and `ThreadModelsLine`, a room-panel `Model per bot` page, scope pills (`This bot` / `All bots`), and Settings > Models (`ModelDirectory`, new-bot defaults).

## Goal

Bring duskbot's model-management layout and interactions to Classify while keeping Classify's own semantics:

- accounts, model-only picks and pinned account entries;
- a bot's direct fallback chain or named task tier (`default`, `fast`, `standard`, `deep`, `visual`);
- conversation and team-seat overrides;
- task tiers in `settings.tasks` as the shared source for new chats, side work, workers, and default models.

A person can search and pick a model everywhere from the same menu, see and edit a bot's primary model, effort, source, and fallbacks in the bot panel, see and edit each team member's effective model in the team panel, and search models and set the new-bot default in Settings > Models. Existing server APIs are enough for phase 1. Model metadata and atomic bulk apply are follow-up Core work.

## Scope

In:

- Desktop shared model picker used by the bot panel, team panel, chain editor, and Settings.
- Bot panel and team panel model pickers with search, provider/account groups, old-model fold, effort, follow-bot action where an override exists, scope pills, one Check again action, and Settings > Models link.
- Bot panel model card: model and effort row, usage/limit status, model source (task tier or direct chain), ordered fallback chain editor, pinned-account option, and the conversation/team-seat override notice with a change-together action.
- Team panel **Model per member** page: effective model and effort per member, source badge, usage/limit status, per-member picker, Follow bot model action, and Apply to all members.
- Settings > Models: existing provider/account cards kept, compact connected-model directory search card, and New bot default card backed by the Default task tier.
- Phase 1 uses existing desktop main/server methods. Bulk operations are sequential calls with user-visible progress/errors; an atomic server method and extra catalog metadata are separate Core issues (phase 2).
- Update spec 0043 (Default tier as new-bot default and the bot model source model) and spec 0091 (Models section additions).

Out:

- Duskbot's engine and organization model, Team Cloud / Company model switching, models.dev runtime dependency, or importing all duskbot provider catalog features.
- Restoring the large five-tier Task models editor removed by spec 0091. Only the Default tier gets a compact row in Models; other tiers stay CLI-settable.
- Changing chat/provider engines, account login, or the wire shape of `bot.chain`, `bot.tier`, `conversation.model`, or `team.seats`.
- Mobile app UI parity (Classify App can follow later; the server and protocol stay compatible).
- Editing tier chains or effort from the bot panel; a bot panel only selects a tier or edits its own direct chain.

## Relationship to duskbot

| Duskbot | Classify mapping |
| --- | --- |
| `ModelPicker` / `SimpleModelMenu` | New shared `ModelPicker` using the same popover/search/current/follow-bot/group/older/effort/scope structure |
| `ModelSelectRow` | Model row in the bot panel and in each team member row; also the New bot default row |
| `BackupAis` | Ordered fallback chain editor for a bot's direct chain. Classify allows up to 9 entries including the primary (8 fallbacks) |
| `ThreadModelsLine` | Conversation and team-seat overrides line in the bot panel: "N conversations and team seats use a different model" with **Use the bot's model too** |
| Room panel `Model per bot` page | Team panel **Model per member** page. Unlike duskbot, each member has a team seat override, so the page shows the seat override versus following the member bot |
| Scope pills `This bot` / `All bots` | Scope pills per surface: bot panel **This bot** / **All bots**; team member **This member** / **All members** |
| `ModelDirectory` in Settings | Compact connected-model directory card in Settings > Models; provider sections and the Connect panel are kept |
| `BotDefaultsRows` | **New bot default** card in Settings > Models, editing the Default task tier primary and effort |
| Model badges (context, price, tools, vision, reasoning) | Picker rows show the model name, provider mark, and Legacy state; metadata facts stay in Settings > Models directory with the Core metadata issue #2640 |
| All-bots bulk change and thread override switch | Sequential phase 1 updates with a summary; atomic `model.apply` is Core issue #2641 |

## Design

### Shared model picker

A new shared desktop picker replaces the separate composer DropdownMenu and the member `ModelControls` implementation.

- **Search.** A search input at the top filters loaded models by name, model id, provider/account label, and account identity. It has a clear button, normalizes case and separators, shows no match state, and never calls the server. Search state resets each time the menu opens.
- **List height and rows.** The model list is a tall scroll area inside the picker: it takes the available menu height (up to 640 px, never taller than the window allows) with a minimum of about 320 px, so several models (about 6–8 rows) show at once while search, current/follow rows, effort, scope, status, and footer stay fixed. Each row is one line with the provider mark, model name, and Legacy badge when present; metadata chips, the description line, and the metadata-driven New badge are not shown in picker rows. Metadata facts remain in Settings > Models directory.
- **Current row.** The effective model appears first with provider mark, name, effort (on the row or in the effort band), and a Check mark while selected. When a conversation/seat override is active, a **Follow bot model** row appears above the list and clears the override. In the bot panel, selecting the bot's current model is a no-op.
- **Groups.** Models keep the grouping and order computed in `apps/desktop/src/main/server/controls.ts` (provider/engine or account display name, deduplicated model-only rows when the server advertises `model-only-chain`, account-qualified rows when an older server or the advanced pinned editor asks for them). Provider marks use the existing `ProviderMark` icons.
- **Older models.** Keep `model-fold.ts` behavior: current models first, legacy models under **More models** per group, the selected legacy model visible even when collapsed.
- **Badges and unavailable rows.** Show only the **Legacy** badge on picker rows. Unavailable models stay disabled; for each group, the distinct unavailable reasons (account sign-in, sign-out, missing account, and similar) show once in one compact muted line under the group heading, and temporary model-load errors and notices are deduplicated in `controls.ts`. Rows do not repeat the reason. A sign-in/unavailable state does not render a large always-visible error block; real model-load errors show one compact status line. Never invent missing pricing or tool facts on the desktop.
- **Effort.** Show the model's effort levels and a Default option under an Effort band (as today). When a conversation override clears its effort, the menu shows the bot/default effort as the effective value. Changing effort writes the same target as changing the model in that scope.
- **Scope band.** Bottom band with sliding pills, matching duskbot's scope switch. The surface supplies the pair and labels:
  - Bot panel: **This bot** / **All bots**.
  - Team member: **This member** / **All members**. Both write seat/team conversation overrides (`conversation.settings`).
  - Chain editor and Settings default row: no scope pills.
  - The Follow bot model row is always available where an override can exist; choosing it clears `model` and `effort` to null.
- **Footer actions.** One **Check again** action calls `model.refresh` then revalidates the controls view; show the current loading notice while it runs and disable the action while checking or saving. When a status error supplies a retry callback and the surface has no check-again callback, the same action uses that retry. There is no separate Retry item on the status row. The error/stale notice stays as one compact status row. A **Settings > Models** link opens the Models section when account setup is needed. In the menu, a busy target shows a toast that the change applies from the next turn.
- **Saving state.** While a request is in flight, the trigger and menu disable repeated saves; failures roll back the optimistic value and show the existing inline error.

### Composer

Personal 1:1 chats have no model picker in the composer: the 1:1 composer shows no model chip, model menu, or model usage ring. The bot panel's **Model** tab is the surface for changing a bot's model. Team chat composers also have no model picker; each member's model is set in the team panel **Models** tab. The composer keeps its send, attachment, mention, and voice controls, and no conversation model menu opens from the composer. A failed turn offers Retry only; there is no Change model action in the composer.

The conversation override logic still exists in the server data model (`conversation.settings`), and the shared picker keeps the conversation-override path in use for any surface that supplies it, but the desktop composer no longer mounts it.

### Bot panel

Add a **Model** section in the bot panel. `BotInfoRail` can gain a **Model** tab (activity, model, library, soul) or put the model card at the top of Activity; either layout keeps the same card in both `BotInfoRail` and the dialog `BotInfo` surface. The card contains:

1. **Model row.** Current effective model and effort, provider mark, and account usage/limit status (reuse the usage ring/meter data). Opens the shared picker with **This bot** / **All bots** scope. It displays the effective model even when the bot follows a task tier, and a short source line "Task tier: Standard" or "Direct chain". Picker rows use the simplified shared layout (name, provider mark, Legacy state) and show the single Check again action; load errors and notices use compact deduped status text.
2. **Model source.** A full-width segmented row with **Task tier** and **Direct chain** choices. Each segment stays on one line and never wraps or overflows at narrow rail widths; the sliding indicator spans the full control width. The verbose source explanation and read-only tier helper paragraph are removed. Task tier has a select for Default, Fast, Standard, Deep, and Visual. Direct chain opens the chain editor. Switching sources clears the other value (a direct chain clears the tier and a tier clears the direct chain, matching `placeUpdate` in `apps/server/src/bots/bots.ts`).
3. **Task tier view.** When the bot follows a tier, show that tier's current primary and fallbacks read-only (from `settings.tasks`) and a **Use direct chain** button. The bot panel does not edit shared tier chains.
4. **Direct chain editor** (duskbot `BackupAis`). It lists the primary and ordered fallback rows; each fallback row has its position number, provider mark, model name, Move up, Move down, and Remove. **Add fallback** opens the shared picker without scope pills, excluding the primary and already-used entries and stopping at 8 fallbacks (9 chain entries including the primary). Model-only entries are the default so accounts expand at turn time. Each model row has a **Pin account** submenu listing accounts that serve it, which adds an explicit `{ account, model }` entry (spec 0086). Save writes the whole chain with `bot.update`; Cancel discards. Actions can be immediate-save with an undo/status line if the team prefers, but one write model must be tested.
5. **Conversation overrides notice** (duskbot `ThreadModelsLine`). Count this bot's conversations and team seats whose model or effort override differs from the bot's current primary/effort: main conversations of the bot, team conversations led by the bot, and seat conversations of the bot. When the count is above zero show "N conversations and team seats use a different model" and **Use the bot's model too**. The action clears `model` and `effort` on each of those conversations/team conversations/seats (sequentially in phase 1) so they follow the bot. Report busy turns separately ("some turns keep the old model until they finish; changes apply from the next turn"). Hide the line at zero.
6. **All bots scope.** Picking a model under All bots opens a confirmation showing: the number of bots that will change, how many currently follow a task tier and will switch to a direct chain, and whether the new-bot default (Default tier) will also update. Confirm updates every non-archived bot's chain head and effort while keeping each bot's fallback tail (filtering duplicates) and clearing tiers. It also sets the Default task tier primary/effort. The result shows a short summary and any failed bots; busy bots apply from the next turn. Phase 1 loops `bot.update`; if the server advertises the Core bulk feature (#2641), call `model.apply` instead.
7. **Errors and offline.** Show controls loading/error states; disable edits when disconnected. Use existing toasts for transient results and inline errors for fields.

### Team panel

`TeamInfoRail` (and the team dialog surface) gains a **Models** tab or a **Model per member** page reachable from the team panel, replacing the plain picker list in Members.

- **Member rows.** Every saved member in team order (coordinator first) shows avatar, name, role, and one compact model row: the shared picker trigger is the only display of the effective model and effort (with provider mark), beside a source badge and the provider/account usage ring. The effective model name is not repeated in a separate summary line. The source badge reads **Set by team** when the team conversation (leader) or seat conversation (member) has a model or effort override, otherwise **Follows bot**. Unavailable seat keys keep the existing "Member models need a newer Classify Server" note.
- **Per-member picker.** Opens the shared picker with **This member** / **All members** scope and a **Follow bot model** action. This member writes that member's team conversation/seat override via `conversation.settings`; Follow bot model clears model/effort on that conversation.
- **Apply to all members.** A top action opens a picker (no per-row current row) that sets one model and effort for every member's team conversation/seat, or clears all overrides with **Follow each bot's model**. Confirm and show a summary: applied count, cleared count, and any failed members with a Retry for failures. Busy turns keep the old model until the turn ends.
- Leader uses the team conversation session key, members use seat session keys (`teamMemberModelKey`). Settings are written through the existing `controls.patch`/`conversation.settings` path. Phase 1 loops calls; phase 2 can call the bulk method (#2641).

### Settings > Models

Keep the nine settings sections from spec 0091. Settings > Models keeps the existing provider/account cards and Connect panel, and adds two compact cards above or below them without restoring the large task-tier editor.

1. **Model directory** (duskbot `ModelDirectory` equivalent, connected-scope in phase 1):
   - A search input filters models of connected accounts from `model.list` by name, id, provider, account label/identity, and available facts; clear button, result count, and no-match message.
   - With an empty query, show provider/account sections with model counts and connection status. Clicking a provider row or **Connect** opens the existing Connect panel.
   - With a query, show grouped matching model rows with provider mark, model id/name, and the directory metadata chips and description (context, image input, effort/reasoning, price, tools, family, New/Legacy once #2640 lands). Rows are informational, not pickers. The directory keeps these metadata facts even though picker rows no longer show them.
   - Show a line naming where models run (Classify Server), and keep the existing loading/error/Connect states.
   - Phase 1 has no unconnected model catalog and no models.dev dependency. Unconnected providers appear only through the existing Connect panel.
2. **New bot default** (duskbot `BotDefaultsRows`):
   - A Model row using the shared picker (no scope pills) and an Effort row.
   - Saves the Default task tier primary and effort through the existing task-models IPC / `settings.update` task path. Shows automatic/manual state and **Reset to automatic** behavior from spec 0043. It is the model new chats and bots without a direct chain or tier fall back to.
   - `NewBotDialog`'s suggested model prefers the Default tier primary when usable, then the newest bot's model, then the only usable model; Create still writes the chosen model to the new bot (so a blank bot created via CLI still falls back to Default).

### Tier semantics and server behavior

The server stays the source of truth.

- A bot has either a concrete `chain` or a named `tier`, never both, plus an optional `effort`. Sending `chain` with entries clears `tier`; sending `tier` without a chain clears `chain` (`placeUpdate`).
- Turn resolution stays unchanged: conversation override (if any) prepends to the base chain; routine tier, bot concrete chain, bot tier, Default tier, then image/Visual handling (spec 0043).
- A model-only entry expands to accounts with room at turn time; a pinned account entry stays pinned (spec 0086).
- `All bots` and `Use the bot's model too` only change stored settings; a running turn keeps its already-resolved model and the next turn uses the new one. The UI does not need to cancel or restart a turn.
- Phase 1 bulk operations are sequential client calls with partial-failure reporting. Phase 2 `model.apply` (#2641) makes each bulk action one validated transaction and returns updated rows and counts.

### Core follow-ups (phase 2)

- **Metadata (#2640).** Extend the bundled model manifest and `model.list` / `ModelOption` with optional pricing, tools, family, description, contextWindow, images, and release date fields, with a feature key. This feeds duskbot-style badges in the picker and directory without a models.dev runtime dependency.
- **Atomic bulk apply (#2641).** Add an owner-only, idempotent `model.apply` with `bots` and `overrides` scopes. The desktop calls it when advertised and falls back to sequential calls otherwise.

## Compatibility

- No protocol change in phase 1. Desktop continues to call existing `model.list`, `model.refresh`, `bot.update`, `conversation.settings`, `settings.update`/task-models, and roster APIs.
- Older servers without `model-only-chain` keep account-specific picker rows and explicit `{ account, model }` entries (spec 0086).
- Older servers without the metadata or bulk feature keys show no extra badges and use sequential updates.
- Mobile keeps its current model controls; server changes are additive and preserve `voice`/`model` semantics.

## Test plan

- Shared picker renderer tests: search matching/clear, grouping/order, provider marks, older-model fold, one unavailable reason per provider group, no metadata chips/descriptions/New badge in rows, tall list CSS, effort options, Follow bot model, scope routing in bot/team contexts, one Check again action (with retry fallback), Settings link, saving/error rollback, busy toast.
- Composer tests: 1:1 composer renders no model picker or model chip; team composer unchanged; failed turns offer Retry only. Existing shared `ChatControls` picker tests and `Composer` tests continue to pass.
- Bot panel tests: model row effective model from tier and chain, source switch clears the other value, source segmented control never wraps and fills the rail width, tier view read-only, no verbose source/tier helper copy, fallback add/move/remove/exclude/limit/pin account, override count and clear action, All bots confirmation numbers and summary, partial failure display. Desktop main tests for saving tier vs chain, one-write semantics, and deduped list errors/notices.
- Team panel tests: member rows with leader/seat keys, a single model trigger per member, source badges and compact rows, per-member scope and Follow bot model clear, Apply to all members set/clear and partial failures, unavailable seats, loading/error.
- Settings tests: connected directory search/clear/sections/connect handoff/badges, New bot default model/effort/reset, NewBotDialog suggestion order, old-server/offline states. Update `ModelsProviders.test.tsx` and SettingsModal tests.
- Design docs updated in the implementation PRs: `docs/design/components-bots-dialogs.md`, `docs/design/components-settings-terminals.md`, `docs/design/components-chat-team.md`, and the bot info rail design. UI changes run `npm run ui:audit` and include before/after screenshots with fake data in a non-public gist.
- Spec 0043 and spec 0091 updated for the Default tier/new-bot-default row and the Models section additions. No server tests in phase 1 UI issues; #2640 and #2641 carry their own server/protocol tests.

## Open questions

- Whether the bot panel model card should be a dedicated **Model** tab or sit at the top of the Activity tab. Both keep the duskbot card content; pick based on rail space after implementation.
- Whether fallback edits save immediately per action or on an explicit Save. Duskbot edits its backup list immediately; Classify's earlier chain editor used Save. The implementation should choose one and keep tests consistent.
- Whether the earlier deleted task-tier editor for Fast/Standard/Deep/Visual should remain CLI-only or return later as a compact Settings screen. This spec keeps only the Default tier row.
- Whether an unconnected provider/model directory should be added later. It is not in phase 1.
