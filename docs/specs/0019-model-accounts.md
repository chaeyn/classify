# 0019. Model accounts (subscriptions and API keys)

- Status: accepted (with first implementation)
- Milestone: M2 / desktop
- Issue: #194
- Related: PRODUCT.md §4 (secrets), spec 0008 (connection settings), spec 0009 (composer model picker), spec 0027 (Maru Server)

Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

Updated 2026-12-14 for issue #1834: an `anthropic` account with its own base URL can reach an Anthropic-format gateway that takes bearer auth and prefixed model IDs. See "Anthropic-format gateways" below and [ADR 0047](../adr/0047-anthropic-gateway-bearer-auth.md).

Updated 2026-12-14 for issue #1841: gateway models take the bundled manifest's display name and tier when the ID without the creator prefix matches. Other gateway models take the gateway list's `name` or `display_name`, or a tidy name built from the creator brand and the ID's dotted versions. Turns keep the gateway's full ID.

Updated 2026-11-24: the Settings screen for these accounts is the Models page in spec [0044](0044-models-page.md). This spec still defines `account.add`, sign-in, and removal. The desktop derives a display name from the provider, so a person does not type a label.

Updated 2026-12-17 for issue #2172: each account's model list comes from its provider, and subscription engine accounts also offer the provider's manifest `currentModels` because their reported list can lag. API-key and gateway accounts offer only their reported list. The bundled manifest supplies names, order, status and effort defaults. A provider model the manifest does not know is still offered with a readable name and `isNew`. Lists are cached per account and served offline when a refresh fails.

Updated 2026-12-14 for issue #1887: a picker can store a model without an account. The server builds the account chain at turn time, and the advanced editor still pins an account. See spec [0086](0086-model-only-picks.md).

Updated 2026-12-21 for issue #2321: Anthropic-format gateway model lists prefer `Authorization: Bearer`, falling back to `x-api-key` on a 401 and recording the header that worked. This keeps a gateway that returns a wider catalog to `x-api-key` from listing models the key cannot use. The default Anthropic API still uses `x-api-key` only.

## Goal

Let a user register several model accounts on Maru Server from Maru Settings — a ChatGPT subscription signed in through the browser, a Claude subscription signed in with Claude Code's own login, and API keys (including OpenAI-compatible base URLs) — then see status, test connectivity, remove or rotate credentials, and use those accounts from the existing per-chat model picker.

## Problem

Maru only works with the accounts the server holds. Users want several subscriptions and API keys, with clear status and without secrets lingering in the desktop app.

## User stories

- In Settings → Account → Model accounts I see every configured account, its health, and which bots use it.
- I add an account by picking a provider, then signing in to a subscription or pasting an API key (and a base URL for a compatible endpoint). I can test before I keep it.
- Secrets go to the server's sealed store through `account.add`. After submit they never sit in Maru logs, localStorage, or renderer state. The UI masks them.
- The composer model picker reads `model.list`; registered accounts make those models available. I can remove or rotate an account.

## Scope

| In | Out |
| --- | --- |
| Settings → Account → Model accounts list from `account.list` (+ bot usage from `bot.list`) | Personal per-person accounts |
| Add an API key via `account.add { kind: "api-key", provider, apiKey, baseUrl? }` | Editing a provider catalog as a schema form |
| ChatGPT subscription: the sign-in runs on a computer with a browser and the credential moves to the server with `account.add` | Maru borrowing a vendor's OAuth client or calling a private backend |
| Claude subscription: Claude Code's own login, opened in a terminal pane; the server reads the sign-in state | The server holding a Claude subscription token |
| Test via `account.test`; remove via `account.remove`; refresh a list via `model.refresh` | Storing provider secrets in renderer state |
| Availability from what the server advertises | Forking or patching another project |

## Design

### Server methods

| Action | Method |
| --- | --- |
| List accounts and their health | `account.list` |
| List models (existing picker) | `model.list` |
| List bots (usage) | `bot.list` |
| Paste API key | `account.add { kind: "api-key", id, label, provider, apiKey, baseUrl? }` |
| Save a subscription credential | `account.add { kind: "chatgpt", id, label, clientId, accessToken, refreshToken, expiresAt, scopes, idToken }`, or `{ kind: "subscription", id, label, engine }` for Claude Code |
| Test | `account.test { id }` → `ok` or `failed` with an error |
| Remove | `account.remove { id, key }` |
| Rename | `account.rename { id, key, label }`: changes the name the account shows, trimmed and not empty; returns the account and sends an `account` upsert. `maru account rename <id> <label>` calls it. |
| Refresh a model list | `model.refresh { key, account? }` |

An API key is sealed in `secrets.enc` (AES-256-GCM) under the account id, and the server decrypts it in memory for one request (spec 0027 §2.2). A ChatGPT credential is sealed the same way and the server refreshes the plan token itself; there is no refresh method to call. A Claude subscription uses Claude Code's own credential store on the primary, so the server never holds that token. The first Claude subscription uses Claude Code's shared login on the primary; each further Claude subscription signs in to its own Claude Code folder, `$MARU_HOME/claude-accounts/<id>/`, which the server passes as `CLAUDE_CONFIG_DIR`; removing the account signs that folder out and keeps its history ([ADR 0020](../adr/0020-claude-account-folders.md)). `maru account ls / add / rm / test / signin` calls the same methods.

### Anthropic-format gateways

An `anthropic` API-key account with a `baseUrl` other than the Anthropic API talks to an Anthropic-format gateway, such as OpenGateway.

- The base URL works with or without a trailing `/v1`. HTTP calls go to `<root>/v1/models` and `<root>/v1/messages`. The Claude Agent SDK gets `<root>` as `ANTHROPIC_BASE_URL`.
- The model list (`account.test` or a refresh) tries `Authorization: Bearer` first. When that gets 401, the server tries once with `x-api-key`. Whichever header works is stored in `accounts.auth` (`bearer` or none) and used for that account's turns and Workers, so a gateway that rejects bearer keeps working and a gateway that returns a wider catalog to `x-api-key` lists only the models bearer can use. The default Anthropic base URL always uses `x-api-key` and never retries as bearer.
- A bearer account's bot turns and Workers get `ANTHROPIC_AUTH_TOKEN` and no `ANTHROPIC_API_KEY`. Other `anthropic` accounts get `ANTHROPIC_API_KEY` and no `ANTHROPIC_AUTH_TOKEN`.
- A Claude Code Worker can run on this account when `worker.start` names `engine: "claude-code"` (`maru worker start --engine claude-code --account <id> --model <id>`), on the primary only. The CLI gets `ANTHROPIC_BASE_URL` (the base URL without a trailing `/v1`), the credential variable above, and `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, and `ANTHROPIC_SMALL_FAST_MODEL` set to the chosen model, except that the two small-model variables use the Fast task model when that tier names the same account. Without `--engine claude-code`, the account still routes to `claude-sdk`. The Worker has its own `CLAUDE_CONFIG_DIR` under `$MARU_HOME/claude-accounts/<id>/`, with `extraKnownMarketplaces` and `enabledPlugins` seeded from the default Claude config. Claude Code does not install a declared plugin by itself in a non-interactive Worker, so before the CLI starts Maru materializes the declared marketplaces through Claude Code's plugin sync and runs `claude plugin install` for each enabled plugin missing from the folder; the first Worker therefore has the same plugins as a subscription account folder. pstack is no longer one of them: Classify loads the bundled verified pstack 0.15.51 tree for the session only (spec 0029), and the session copy wins when the account also enables pstack. Its `.claude.json` pre-approves only the key's last twenty characters, which is Claude Code's `customApiKeyResponses` record, so the CLI does not ask "use this API key?". No `.credentials.json` or subscription token is in that folder. The key is never on the tmux command line: terminal environment values go through a per-run `env.sh` (mode 0600 in the 0700 run folder) that `run.sh` sources and deletes before it starts the CLI ([ADR 0048](../adr/0048-claude-code-workers-on-gateway-accounts.md)).
- The model list keeps a gateway entry only when its `endpoints` include `messages`, and drops entries with `status: "retired"`. IDs stay as the gateway reports them, such as `anthropic/claude-opus-5-5`, and turns send those IDs.
- A gateway model whose ID without the creator prefix matches the bundled manifest takes the manifest's display name and tier, such as `anthropic/claude-opus-5-5` shown as "Claude Opus 5.5" under the gateway account. The turn still sends the gateway's full ID. Other gateway models take the gateway list's `name` or `display_name` when present, otherwise a tidy name with the creator as a known brand ("DeepSeek", "Moonshot AI", "Z.ai", "Amazon") and versions joined with dots ("V4.1 Flash Eco", "GLM 5.2"). An Anthropic creator with a Claude model uses the Claude group naming without the creator prefix, so `anthropic/claude-fable-5-1` reads "Claude Fable 5.1", and it sorts with the Claude family.
- An account that failed before this change needs no new key. Press **Test** on the Models page or run `maru account test <id>`, then retry its model list.
- The model list comes from the provider: subscription adapters report the models their CLI offers (`claude`, `antigravity`, `grok`), the ChatGPT plan reports its `/models` list, and API-key and gateway accounts use `/models`. The manifest (`catalog/models.json`) supplies names, `currentModels` order, status and effort defaults and never drops a provider model. A provider model the manifest does not know keeps a readable name with version dots and is marked `isNew`. A model the manifest knows under another catalog keeps its name and is not new. A subscription engine account (Claude Code, Antigravity, Grok Build and the Codex plan) with a reported list also offers the provider's manifest `currentModels` that its list omits, such as `claude-opus-5-5` and `claude-sonnet-5-5` on a Claude subscription; API-key and gateway accounts offer only their reported list.
- Storage is per account in the `models` table. A successful refresh replaces the rows; a failed refresh keeps them and reports `failed`, so `model.list` serves the cached list offline. Refresh runs on account add, on sign-in, on the 24-hour maintenance timer and daily job, and on `model.refresh` (`maru model refresh`, or the picker Retry).

### Data flow

1. The server owns the sealed store and every provider call.
2. The renderer calls typed IPC (`model-accounts:*`). Main calls the server methods and returns redacted DTOs only (no secret values).
3. Add API key: renderer sends the key once over IPC → main → `account.add` → optional `account.test`. The key string is dropped after the request; logs redact known secret patterns.
4. ChatGPT sign-in runs on the computer with the browser, then `account.add` carries the credential to the primary (spec 0027 §2.2). The client keeps no copy.
5. Claude sign-in runs Claude Code's login flow on the main device (`account.signIn` / `account.signIn.code`) and records the account's signed-in status and email identity (`accounts.identity`, optional `identity` on the protocol account) from `claude auth status`.
6. Completing sign-in (or Sign in again) refreshes that account's model list right away. Any model list that failed with `signed out` or `needs sign-in` is due again as soon as the account becomes signed in, without waiting for the 24-hour refresh window or a manual Retry.
7. The composer model picker reads `model.list`. Healthy accounts make models available; a missing key surfaces as the list's `reason` or `error` (spec 0009). The picker shows each model once, grouped by provider/engine; the account is not chosen there (spec 0086).
8. A fresh or changed model list also fills task models (spec 0043). A tier the person set by hand is left in place while its chosen model remains available. Every model shown in `model.list` is either reported by that account or, for a subscription engine account, a manifest current model for its provider; turns send a reported ID when one exists and otherwise the manifest id.

### Model-only picks

A pick stores `{ model }` when the person does not pin an account. At turn time the server expands it to every signed-in account that serves the model, ordered by remaining usage, and skips an account at its limit until reset. Gateway accounts serving the same manifest model join after subscriptions. An explicit `{ account, model }` entry stays pinned and is never expanded. The desktop sends model-only picks only when the server advertises the `model-only-chain` feature.

### UI

Settings → **Account** → Model accounts (DESIGN.md; renamed in spec 0018 phase 4). Account rows show provider, account id (masked label), health tone, bots that select that provider's models, Test, Remove, and Sign in again when the account kind allows it. Add account is a stacked form: provider, method (API key, ChatGPT subscription, or Claude subscription), optional base URL, write-only key field, Test, Save.

The account default picker on the Models page uses `model.list` for connected accounts before the first bot exists.

### IPC

| Channel | Direction | Payload |
| --- | --- | --- |
| `model-accounts:list` | renderer → main | none → the accounts or an error |
| `model-accounts:set-api-key` | renderer → main | `{ id, label, provider, apiKey, baseUrl? }` → the account (no key echoed) |
| `model-accounts:test` | renderer → main | `{ id }` → `ok` or `failed` with an error |
| `model-accounts:remove` | renderer → main | `{ id }` → result |
| `model-accounts:sign-in` | renderer → main | the kind and its fields → the account |

## Security and approvals

- Secrets never return from main to renderer after submit.
- Every paired device is the owner, so there is no scope to check. A change that a bot makes needs an approval (spec 0027 §2.6).
- Main validates account ids and provider ids before calling the server.
- Maru never logs raw API keys; main log redaction already strips known secret patterns.

## Server gaps

Documented for the PR and tracked here:

1. **Personal accounts.** Per-person saved accounts need a person identity. A paired device is the owner (spec 0027 §1 item 4), so personal Profile → Saved accounts is out of this milestone.
2. **Provider catalog editor.** Adding an arbitrary new provider entry with every field needs a schema editor. This ship supports the typed provider list with an optional `baseUrl` (spec 0027 §2.2).
3. **Browser-bound sign-in callbacks.** A provider flow that binds a localhost callback must run on the computer with the browser. Maru runs the whole sign-in there and moves the credential to the server with `account.add` (spec 0027 §2.2).

## Test plan

- Unit: validators for `account.add` and `account.test`; the service against a fake server (list, add key, test, remove, a refused add with no key source); Settings section UI with a fake API (list, add key without retaining the value, remove).
- No live provider required for CI.

## Open questions

- Whether later milestones should add a person identity so personal model accounts work on a shared server.
- Whether a schema-driven provider editor should live in Maru or stay on the server.
