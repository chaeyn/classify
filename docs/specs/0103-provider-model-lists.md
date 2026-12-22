# 0103. Provider-sourced model lists

- Status: accepted (with the implementation PR)
- Milestone: P (public alpha) / server
- Issue: #2172
- Related: spec [0019](0019-model-accounts.md) (model accounts), spec [0044](0044-models-page.md) (Models page), spec [0086](0086-model-only-picks.md) (model-only picks), spec [0009](0009-composer-controls.md) (composer controls), spec [0043](0043-task-models.md) (task models)

## Goal

Every picker offers the latest models each connected provider reports, with readable names and a New mark for models the bundled catalog has not learned yet. Subscription engine accounts also offer the manifest's current models of their provider because their CLI-reported list can lag the catalog. API-key gateway accounts offer only their own list. The catalog names and orders the models and never hides a provider model.

## Problem

Issue #2155 made `model.list` offer every slug in the manifest's `currentModels` for an account whose provider matched the catalog, even when the provider did not report it. That fixed missing Claude models but made every provider wait for a hand-edited `catalog/models.json` (updated 2026-11-25): Antigravity still showed Gemini 3 Pro/Flash next to the provider's Gemini 4 models, Codex showed GPT-5.4, and a provider-listed model the manifest did not know was not marked new.

Offering only the provider-reported list then regressed #2150 for Claude subscription accounts: their live model rows report `claude-fable-5-2`, `claude-opus-5` and `claude-opus-4-8` but not `claude-opus-5-5` or `claude-sonnet-5-5`, which still serve turns on those accounts. The rule is therefore: subscription engine accounts (Claude Code, Codex, Antigravity, Grok Build) offer the reported list plus the provider's manifest `currentModels`; API-key and gateway accounts offer only their own list; a provider-reported model the manifest does not know stays offered and marked new.

## Scope

| In | Out |
| --- | --- |
| Provider-reported lists, plus the manifest `currentModels` for subscription engine accounts | Changing provider API calls or credentials |
| Manifest names, order, status and effort defaults | A new catalog format or remote service |
| Unknown provider models get a readable dotted name and `isNew` | Per-provider model filters or policy lists |
| Per-account cache served offline after a failed refresh | A new cache table or protocol method |
| Updated `catalog/models.json` for the current providers | Picking models for accounts that report none |
| Updated specs 0009, 0019, 0044, 0086 | Changing how a gateway turn sends its source id |

## Design

### Sources

`resolveAccountModels` receives the models stored for one account. The provider is the source:

| Account | Provider call |
| --- | --- |
| Claude subscription (`claude`) | ACP adapter `session/new` model choices |
| Antigravity (`antigravity`) and Grok Build (`grok`) | ACP adapter model choices |
| ChatGPT plan (`openai`, plan) | Plan `/models`, built-in ids only when that endpoint fails |
| API-key Anthropic or gateway (`anthropic`) | Paginated `GET /models`, keeping entries whose endpoints include `messages` and skipping `retired` |
| OpenAI Responses API key (`openai`) | `GET /models` |
| Chat-completions API key (`google`, `xai`, `openrouter`, `openai-compatible`) | `GET /models` |

`catalog/models.json` is a naming, ordering and status source. `resolveAccountModels` starts from the reported models. When the account is a subscription engine account (`kind` `agent` for Claude Code, Antigravity and Grok Build, or `kind` `chatgpt` for Codex) and has at least one reported model, it also adds each slug in `manifest.currentModels[catalog]` for that provider that the reported list omits. A manifest current model added this way is a known catalog entry, so it takes the manifest name and status and is marked new only when its `releasedAt` is within 7 days. An API-key or gateway account adds nothing from the manifest. A subscription account with no reported models stays empty.

### Names and status

Known ids match the manifest by slug or alias (and by id without the creator prefix for gateways) and take its display name and status. An unknown id takes `displayName`: version dots are preserved (`acme-v4.1-pro` reads `Acme V4.1 Pro`, `gemini-9.1-neon` reads `Gemini 9.1 Neon`). An unknown id whose inferred status is current is marked `isNew`. A model the manifest knows anywhere, including under another provider's catalog such as Antigravity reporting `claude-opus-5-5`, keeps its manifest name and is not marked new. A known model is marked new only when its `releasedAt` is within 7 days. A provider-reported model the manifest does not know stays offered and is marked new.

Current models sort by `currentModels` order, then provider-reported current models, then legacy models newest first within a family.

### Cache and refresh

The `models` table stores one row per account with the reported id, label, efforts, context window and `fetched_at`. A successful refresh replaces the rows and marks the list fresh; a failed refresh keeps the cached rows and records the error. `model.list` resolves the stored rows, so the picker works offline from the cache. Refresh runs on account add, on sign-in, on the 24-hour maintenance timer and the daily job, and on `model.refresh` (`maru model refresh` and the picker Retry). An official Anthropic API-key account (`kind` `api-key`, provider `anthropic`, no custom base URL) also treats its list as stale and due for refresh when `catalog/models.json` has a newer `updatedAt` than the stored `fetched_at`, so a new Anthropic release appears without waiting for the 24-hour refresh; gateways and other API-key accounts keep the 24-hour window. No schema change is needed.

### Catalog update

`catalog/models.json` is updated in the same PR: Claude keeps Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 and learns the older concrete ids the Claude adapter reports; Codex moves to GPT-6.2 Sol and GPT-6.1 Sol; Antigravity moves to Gemini 4 Neon/Hydrogen/Carbon and the Gemini Pro Orchestrator ids; the previously current entries become legacy. Every picker path (1:1 composer, team settings member picker, New bot, task models) reads the same `model.list`, so the list matches everywhere.

## Security and approvals

No new secret, protocol field, approval or permission. Model lists stay per-account cached data; no key enters a list. No migration.

## Test plan

- `manifest.test.ts`: an API-key account is not offered a manifest current model the provider did not report; a subscription account is offered the manifest current models its reported list omits; an unknown provider model keeps dotted versions and is marked new; a known provider alias resolves as before.
- `provider-models.test.ts`: fake providers for the Anthropic `/models`, OpenAI-compatible `/models`, OpenAI Responses `/models` and ACP Antigravity wires each report a model only the provider lists; that model appears with its readable name and `isNew`; API-key accounts do not gain manifest-only models; an official Anthropic API-key account refreshes early when the catalog is newer than its stored list; subscription Claude and Antigravity accounts also offer the provider's manifest current models; a failed refresh and an offline restart keep serving the cached list.
- `chatgpt.server.test.ts`: the plan's `/models` list is offered alongside the manifest current Codex models, with a readable name and `isNew` for an unknown slug.
- Targeted vitest, typecheck, lint and `npm run check`.
