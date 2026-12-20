# 0108. Multiple Antigravity accounts, each with its own agy CLI folder, in fallback chains

- Status: accepted
- Issue: #2271
- Related: ADR [0020](../adr/0020-claude-account-folders.md) (extra Claude account folders), ADR [0023](../adr/0023-claude-account-per-worker.md), spec [0066](0066-claude-account-first-run.md), spec [0103](0103-provider-model-lists.md), spec [0107](0107-antigravity-prompt-budget.md), #851, #1521

## Goal

Add, sign in, list, use, and chain several Antigravity accounts like Claude accounts. Each account has its own agy CLI state and token; quota exhaustion on one marks it limited and the bot chain continues on the next.

## Problem

Maru supports several accounts of one engine for Claude (`claude`, `claude-2`, `claude-3`): each has its own `CLAUDE_CONFIG_DIR` folder, appears separately in Models, and can sit in a bot's fallback chain. Antigravity (`agy`) does not: `CHAT_ENGINES.antigravity.ownId` is fixed (`engine:antigravity`), so `addSubscription` rejects any other id (`apps/server/src/accounts/accounts.ts`), and every Antigravity process reads and writes the single server default `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`.

A person with two Gemini (Antigravity) accounts cannot keep both signed in or fall back from one to the other when the first reaches its quota.

## agy facts verified on the home server (agy 1.6.1, 2026-12-20)

- `agy acp --help` has `--gemini-dir` (default `.gemini`), `--app-data-dir` (default `antigravity-cli`), `--no-server`, and `--login`.
- Today's paths: `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`, logs and state under `$HOME/.gemini`.
- A trace with `--gemini-dir /tmp/agyg` moved agy's state under `/tmp/agyg` and left `$HOME/.gemini` untouched; `$HOME` stayed the user's home (only `~/go/src` touched). So `--gemini-dir` isolates agy state without changing `HOME`, and agy's own shell tools keep the person's environment. With default `--app-data-dir`, the expected token path is `<gemini-dir>/antigravity-cli/antigravity-oauth-token` (confirm with a real sign-in in the implementation). Do not pass an absolute `--app-data-dir`: it was joined under `--gemini-dir` (`/tmp/agyg/tmp/agya`).
- `agy login`, `logout`, `usage` do not expose `--gemini-dir` in 1.6.1; `agy acp --login` does. Maru already signs in Antigravity with `agy acp --login` (`ACP_ENGINES.antigravity.signIn.pasteCodeArgs`), so the account flag can be added to that command.
- `agy server status` was inactive in tests; verify two `agy acp` processes with different `--gemini-dir` do not share one local CLI server or auth state. If they do, start account processes with `--no-server` (or find the per-dir server setting).

## Design

### Account folder

- The first Antigravity account while no other Antigravity account uses the shared login keeps the server default `$HOME/.gemini` (today's `engine:antigravity`).
- Every other Antigravity account gets `$MARU_HOME/antigravity-accounts/<id>/` (mode 0700) and runs with `--gemini-dir <folder>`. Token: `<folder>/antigravity-cli/antigravity-oauth-token`; settings, conversations, logs stay there too.
- New module like `accounts/claude-homes.ts`: `hasAntigravityHome(id)`, `createAntigravityHome(id)`, `removeAntigravityHome(id)`, `antigravityAccountArgs(id)` (`["--gemini-dir", folder]` or `[]` for the shared-login account), token path helper.
- `ownId` for antigravity becomes null so ids are free like Claude; existing `engine:antigravity` rows stay the shared-login account. Keep CLI compatibility: `maru account add --engine antigravity [--label]` without an id still works when no Antigravity account exists (uses `engine:antigravity`); with an existing account an id is required like Claude (`maru account add antigravity-2 --engine antigravity`). Desktop already picks `nextAccountId`.

### Every process uses the account's args

- `ChatEngine` gets a per-account args hook (e.g. `accountArgs(accountId)`); `agentCommand` (`providers/agent/index.ts`) builds `engine.command()` plus those args. This must cover model listing, sign-in checks, and chat sessions/pool entries, not only chat.
- Sign-in command for a managed account: `agy acp --login --gemini-dir <folder>`.
- ACP Workers stay out of scope: agy Workers keep the device default login (separate issue if needed).

### Status, token probe, identity per account

- `accounts/antigravity-auth.ts` reads the account's token path (managed folder or default). A managed account's probe must never fall back to reading the default `$HOME` token. Local probe and `subscriptionCheck` use the account path/args; remote `agents/ssh.ts` probe stays device-level.
- Identity: token `id_token_email` is read into `accounts.identity` for Antigravity accounts, shown in Models next to the label so two accounts are distinguishable (like Claude).
- `agents/detect.ts`: auto-create `engine:antigravity` only when there are no Antigravity accounts and the default CLI login exists (today's behavior). Do not mark all accounts signed in from the default token; refresh each account from its own token.

### Sign-in targeted at an account

- Protocol: add optional `account` (account id) to `account.signIn`, `account.signIn.code`, `account.signIn.cancel`. `id` keeps its device role for primary validation.
- Server: resolve target account = explicit `account`; if absent (old client) use the newest signed-out Antigravity account if one exists, else `engine:antigravity` (shared login). Validate it is a subscription account of that engine on the primary. Pending sign-in key, progress event `account`, code submit, cancel all use the account id. Completion marks that account row `signed-in` and stores identity; it must not update only the fixed `engine:antigravity`.
- CLI: `maru account signin <device> --engine antigravity --account <account-id>` (default shared account); help updated.
- Desktop main `accounts.ts`: stop collapsing every engine sign-in to `state.primaryId` as the account id; carry `input.accountId` through pending keys, progress events, `submitCode`, `cancel`, notices, while still checking the primary device.

### Remove and sign out per account

- Removing a managed account: cancel its pending sign-in, close its live agent processes, delete its row/models/usage, delete its `$MARU_HOME/antigravity-accounts/<id>` folder (it holds the token). Do not run `agy logout` with the default environment for a managed account (it could clear the shared/default login). Never disconnect other Antigravity accounts or devices.
- Removing the shared-login account keeps today's behavior (does not delete the person's `~/.gemini` login). `engine-sign-out.ts` must remove the chosen account id, not fixed `engine:antigravity`.

### Usage per account

- Show one usage seat per Antigravity account on the primary (like Claude in `usage/collect.ts` `withAccountSeats`), with label/email and quota windows. Local quota read uses the account token path; managed accounts cannot use the default `HOME` token. The `agy -p /quota` fallback stays for the shared login only (root `agy` has no `--gemini-dir`).
- Antigravity quota errors: agy returns e.g. `Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 15h15m58s`. This is not in `classify.ts` `PLAN_LIMIT` today. Detect it, parse the reset duration into `skipUntil`, mark that account `usage-limit-reached` via `flagSkippedAccount`, so the bot's chain moves to the next account and later turns skip the limited one until reset. The next account answers in the same turn/chain.

### UI

- Models → Providers: adding Antigravity when an account exists creates a new account (unique id, folder, its own sign-in). Each Antigravity account shows label, email identity, status, usage ring/meter, Sign in / Cancel / Remove. Fallback chain and composer account picker list both accounts separately (existing chain UI uses account id).
- Usage view lists both accounts with their own windows.
- Add a spec 0048 feature key for multiple Antigravity accounts; new client sends `account` only when the server advertises it. Old server = today's behavior/update notice; old client = no `account` field, server uses the compatibility rule above (so its "add account then sign in" flow still lands on the just-added row).

### Security

Tokens stay in agy's own per-account store, never in the DB, sealed secrets, logs, argv in transcripts, or model context. Folder 0700; token file 0600 (fix mode if agy leaves it wider). No token value in events/errors.

## Open checks

Verify during implementation; stop and report if one fails.

1. Real `agy acp --login --gemini-dir <folder>` writes the token to the expected path; two real Google accounts keep distinct tokens and report distinct emails/quotas.
2. **macOS Keychain**: on Linux agy falls back from keyring to the token file; on macOS a global Keychain entry may ignore `--gemini-dir` and make accounts overwrite each other. Test on the macOS primary; if it collides, find an agy flag/setting or report before shipping.
3. Shared local CLI server isolation between two `--gemini-dir` processes; use `--no-server` if needed.
4. Minimum agy version that has `--gemini-dir`; for older agy refuse to add extra accounts with a clear update message (shared login still works).
5. Models list refreshes immediately for the new account after sign-in; two accounts are selectable in a bot chain without a restart.

## Test plan

- Unit: folder creation/mode, args per account (shared vs managed), token path/probe per account, identity email, add/remove, legacy `engine:antigravity`, CLI parsing, compat target resolution.
- Fake agy script test: two accounts in separate `--gemini-dir` dirs; sign in each, status/identity separate, model list per account, chat runs with the right dir; removing one leaves the other.
- Fallback: quota message with `Resets in 15h15m58s` marks only that account limited with parsed skipUntil; chain answers on second account in the same request; next turn skips the limited account until reset.
- Usage: two seats with different emails/quotas from two token files; legacy seat unchanged.
- Desktop: add second Antigravity account, sign in per account, cancel/code/remove, chain picks both, usage rings; `npm run ui:audit` if new states.
- Old peers: old client without `account`; new client against old server (feature-off path).
- Manual on primary (Linux and macOS): two accounts end to end, restart keeps both, usage differs.

## Scope

| In | Out |
| --- | --- |
| Several Antigravity subscription accounts with separate agy folders | Antigravity Workers using per-account logins |
| Per-account args for models, sign-in check, chat, and usage | Changing Claude account folders |
| Per-account token identity, removal, usage seats, quota reset fallback | Antigravity sign-in through `agy login` or `agy usage` |

## Implementation split

1. **PR 1: spec and server core**: `docs/specs/0108-antigravity-accounts.md`; `antigravity-homes`; per-account args in `ChatEngine`/`agentCommand` (models, sign-in check, chat, pool); relax `ownId`/`addSubscription`; per-account token probe and identity and detect behavior; per-account usage and quota-error classification/reset skip; tests.
2. **PR 2: sign-in targeting, protocol, desktop and CLI**: optional `account` in sign-in methods with compat target; CLI `--account`/id rules; desktop main forwarding account id (pending/events/code/cancel/notice/remove); Models Providers multi-account sign-in/list/remove and `engine-sign-out.ts`; spec 0048 feature key; tests and UI audit.
3. **Verification**: real agy 1.6.1 on home server with two Google accounts and the open checks (Mac Keychain, shared server, min version), then report results on the issue.

## Done when

- Two or more Antigravity accounts can be added and signed in independent of each other; each shows its own status, email, models, and usage in Settings → Models and Usage.
- A bot chain `[Antigravity account A, Antigravity account B]` falls back from A to B when A is signed out or quota-limited; A is marked `usage-limit-reached` until its reset time and skipped on later turns.
- Each managed account's agy processes run with `--gemini-dir` to its own folder; shared-login account behaves as today on `$HOME/.gemini`.
- Removing one account clears only its folder and sessions; the others keep working; no token appears in DB, logs, argv or transcript.
- Old client/server combinations keep working per the compatibility rules; tests and open checks pass or are reported.
