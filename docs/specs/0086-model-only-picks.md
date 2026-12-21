# 0086. Model-only picks build the account chain

- Status: accepted (with the implementation PR)
- Milestone: P (public alpha) / server and desktop
- Issue: #1887
- Related: spec [0019](0019-model-accounts.md), spec [0043](0043-task-models.md), spec [0044](0044-models-page.md), spec [0026](0026-model-fallback-and-failed-turns.md), spec [0009](0009-composer-controls.md), spec [0103](0103-provider-model-lists.md), [ADR 0051](../adr/0051-model-only-account-chains.md)

## Goal

A person picks a model once. Maru Server builds the account chain for that model at turn time, so several accounts of one provider are a fallback chain instead of duplicate picker rows.

## Problem

With three Claude subscriptions the bot model and task model pickers listed `Claude Opus 5.5 · Claude` once per account, plus a `Default · Claude` row and every legacy model. The rows looked identical, and the person had to build a fallback chain of account and model pairs by hand.

## User stories

- I pick `Claude Opus 5.5` once, no matter how many Claude accounts serve it.
- At turn time Maru uses the account with the most usage left and skips an account at its limit until it resets.
- A gateway account that serves the same manifest model joins the chain after the subscriptions.
- An existing bot with an explicit `account/model` chain keeps that chain. The advanced editor can still pin an account.
- Older models sit under **More models**. The newest model of each family shows first.
- Three accounts named `Claude` are distinguishable in Settings → Models.

## Scope

| In | Out |
| --- | --- |
| Model-only `chainEntry` (`account` optional) | Removing account ids from stored explicit chains |
| Server-side account chain expansion at turn time | Changing provider calls or credentials |
| Deduplicated model pickers grouped by provider/engine or account display name | A new model catalog format |
| Advanced account pinning in Model fallbacks and task model options | Per-person account permissions |
| Feature advertisement for older servers | A new protocol method |

## Design

### Data

`chainEntry` is `{ model, account? }`. A missing `account` is a model-only pick. `concreteChainEntry` is `{ account, model }` and is what the turn loop executes.

- An explicit entry with an account is a pin. The turn loop keeps it exactly as stored.
- A model-only entry expands to every account that serves that model.
- Old stored chains already have an account and keep working unchanged.
- The desktop encodes a model-only picker ref as `@auto/<model>`. It never sends that prefix to the server: `parseModelRef` turns it into `{ model }`.

### Chain expansion

`resolveTurn` expands each model-only entry, in order, before the turn loop walks the chain. Explicit entries are copied as they are.

For one model, `autoAccountsFor` finds accounts whose stored model list resolves to that model id (including source ids such as a gateway's `anthropic/claude-opus-5-5`). It keeps accounts whose status is `ok`, `signed-in`, `unknown`, or `usage-limit-reached`, then orders them by:

1. **Account group.** Subscriptions and agent accounts first, then Anthropic-format gateway accounts (an `anthropic` API key whose base URL is not the Anthropic API), then other API-key accounts. Gateway accounts therefore join after subscriptions without a setting.
2. **Remaining usage.** `claudeUsageLeft` (100 minus the highest used percent of the account's non-model windows) descending. An account with no usage read ranks after one with a reading. An account at a limit ranks last in its group.
3. **Account id**, for a stable order.

An account at its limit stays in the chain. The existing `entrySkipReason` check skips it until `skip_until` (or the usage window reset) and records a skipped attempt, exactly as it does for an explicit chain. If every account is at its limit, the turn reports the skips instead of silently choosing a different model.

`modelForExecution` maps the manifest model id to the id that account reported, so a gateway turn sends the gateway's full id.

### Task models

Automatic task tiers store model-only primaries and fallbacks. A tier's primary model expands across all accounts that serve it, and its fallback models expand the same way. A hand-set or old explicit tier stays explicit. `requireChoice` accepts a model-only pick when any account's list contains it, and rejects one that no account serves.

`backgroundTarget`, `resolveWorkerModel`, and the skill/vault helpers resolve a model-only tier to the roomiest account before they need an account id.

### Model offerings

Each account's models come from its provider. Subscription adapters report the model choices their CLI offers (Claude Code, Antigravity/agy, Grok Build); Anthropic, OpenAI-compatible, Responses and ChatGPT-plan accounts read their `/models` list. An account with no reported models stays empty.

The manifest (`catalog/models.json`) supplies names, `currentModels` order, status, and effort defaults. It is a naming and status source, never a hard filter: a model the provider reported but the manifest does not know is still offered. A subscription engine account (Claude Code, Antigravity, Grok Build and the Codex plan) with a reported list also offers the provider's manifest `currentModels` that its list omits, because a CLI-reported list can lag the catalog (a live Claude subscription list lacks `claude-opus-5-5` and `claude-sonnet-5-5` even though they work). API-key and gateway accounts offer only their reported list. That unknown model keeps a readable name with version dots preserved (for example `Gemini 4.10 Neon` or `Acme V4.1 Pro`) and is marked `isNew`. A known model is marked new only while its `releasedAt` is within 7 days. A model the manifest knows globally under another provider's catalog, such as Antigravity reporting `claude-opus-5-5`, keeps its manifest name and is not marked new.

`model.list` keeps a gateway model's source id for turns and shows the manifest name when the id without its creator prefix matches. Other gateway ids keep version dots and use the same name as the provider group: `anthropic/claude-fable-5-1` reads `Claude Fable 5.1` and sorts with the Claude family as legacy.

Model lists are cached per account in the server database. A successful refresh replaces the cached list; a failed refresh keeps the cached list and reports `failed`, so the picker works offline from the cache. Refresh runs when an account is added or signed in, on the 24-hour maintenance timer and daily job, and through `model.refresh` (the picker Retry and `maru model refresh`).

### Pickers

`controls.controls` (composer, chat model settings, New bot) returns one option per model id:

- Subscription and ChatGPT accounts group by provider/engine (`Claude`, `ChatGPT`, `Antigravity`, …). API-key accounts group by their account display name (for example `OpenGateway`), with a neutral mark instead of the wire vendor's mark.
- When several accounts report the same model id, the model stays in the group of an account whose provider owns that model family (`claude-opus-5-5` reported by Antigravity and Claude stays under `Claude`). An official Anthropic API-key account (provider `anthropic`, no base URL) owns the Claude family; an Anthropic-format gateway account and Antigravity do not. A signed-in Claude subscription still wins over an official API-key account because subscriptions come first. When no reporting account owns the family, the first account's group wins.
- The bot's primary chain entry and the chat's current model always appear in the picker, even when no account list reports them; the row is built from the chain entry and the account group, with the manifest default effort levels for the default chat model.
- `name` is the manifest name without an account suffix.
- `unavailable` is null when at least one account can serve the model. The reason shown is from the first account only when every account is unavailable.
- Efforts are the union across accounts.
- The `Default` row keeps its `Recommended model` detail.

A stored explicit entry still shows its model in these pickers. Choosing that model again makes the pick model-only; changing only the effort keeps the explicit entry. The pin itself is managed in the advanced editor.

`advanced: true` on the controls target returns the old account-specific options. The Model fallbacks editor uses it to pin accounts. The task model options menu has **Pin to account** for the selected model.

Legacy models stay under **More models**. Known families sort alphabetically, and versions within a family sort newest first, so `claude-opus-4-6` precedes `claude-opus-4-5`.

### Team member models

The team settings rail uses the same model-only pickers for each saved member. The leader's picker reads and writes the team conversation through `conversation.settings`; each member's picker reads and writes that member's seat conversation, never its 1:1 main chat. A protocol `teamSeat` carries optional `model` and `effort` so the desktop can show the stored values. When a member has no seat, such as on an older server without seat keys, the rail says the model is set on Maru Server instead of offering a control.

### Older servers

`app.version.features` includes `model-only-chain`. When a server does not list it, the desktop uses account-specific picker options (`advanced` behavior) and sends explicit `{ account, model }` entries, which the older server accepts.

### Settings → Models

Subscription rows keep their provider name. An API-key row is titled by its account display name and uses the neutral mark; when several accounts share a provider, the kind line adds the email or plan and falls back to the account id. Three Claude subscription accounts labelled `Claude` with no identity therefore read `Subscription · claude`, `Subscription · claude-2`, and `Subscription · claude-3`.

## Security and approvals

Selections store account ids and model ids only. No secret, token, or usage credential enters a picker or a chain. Account expansion reads the same stored model lists and usage snapshots as the existing usage-limit skip. No new approval is needed.

## Test plan

- `controls.test.ts`: three Claude accounts serving one model produce one picker row; a server without `model-only-chain` keeps account-specific rows. Member model picks patch the team conversation or the member seat, not a member main.
- `TeamInfoRail.test.tsx` and `shellRail.test.tsx`: the team chip opens the rail, the leader's picker patches the team session key, a member's picker patches its seat session key, and the team composer has no model control.
- `task-models.test.ts` (desktop): three Claude accounts produce one task choice; a server without the feature keeps account choices.
- `tasks.test.ts`: a model-only pick expands to accounts with room first, then an account with no usage read, then the account at its limit; an explicit pinned chain is unchanged.
- `fallback.test.ts`: a turn on a model-only pick skips the account at its limit and answers on the next account.
- `manifest.test.ts`: legacy models group by family with the newest version first; an API-key account is not offered a manifest current model the provider did not report; a subscription account is offered the manifest current models its reported list omits; an unknown provider model keeps dotted versions and is marked new; a gateway account keeps only its own models; gateway Claude ids keep version dots and the Claude group name.
- `provider-models.test.ts`: fake providers on the Anthropic, OpenAI-compatible, Responses, ChatGPT-plan and ACP Antigravity wires each report a model only they list; API-key accounts do not gain manifest-only models; subscription Claude and Antigravity accounts also offer the provider's manifest current models; the list is served from the cache when refresh fails and after an offline restart.
- `controls.test.ts`: an API-key gateway account groups under its display name with a neutral mark in the composer and New bot.
- `provider-rows.test.ts`: API-key rows use the account display name and neutral mark in Settings → Models.
- Existing protocol tests cover the optional `account` field and old explicit entries.

## Open questions

- Whether a setting should let a person put gateway accounts before subscriptions. The current decision is fixed: subscriptions, gateway, other API keys.
- Whether the advanced task menu should pin fallback accounts as well as the primary. Today the bot fallback editor pins full chains; task fallbacks stay automatic.
