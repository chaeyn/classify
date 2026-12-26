# 0122. Multiple Antigravity accounts, each with its own agy folder, in fallback chains

- Status: accepted (with the implementation PRs)
- Date: 2026-12-26
- Issues: [#2570](https://github.com/chaeyn/classify/issues/2570) (server, protocol, CLI), [#2571](https://github.com/chaeyn/classify/issues/2571) (desktop)
- Related: ADR [0020](../adr/0020-claude-account-folders.md) (extra Claude account folders), ADR [0023](../adr/0023-claude-account-per-worker.md), spec [0027](0027-classify-server.md) (Classify Server), spec [0026](0026-model-fallback-and-failed-turns.md) (fallback and failed turns), spec [0066](0066-claude-account-first-run.md), spec [0103](0103-provider-model-lists.md), spec [0107](0107-antigravity-prompt-budget.md), #851, #1521, #2271 (earlier attempt: #2273, #2274, #2275; reverted in #2291)

## Problem

Classify supports several accounts of one engine for Claude (`claude`, `claude-2`, ...): each extra account has its own config folder (`CLAUDE_CONFIG_DIR`), appears separately in Models, can sit in a bot's fallback chain, and the chain moves on when one hits its limit.

Antigravity does not. `CHAT_ENGINES.antigravity.ownId` is fixed to `engine:antigravity` (`apps/server/src/providers/agent/engines.ts`), so `addSubscription` rejects any other id (`apps/server/src/accounts/accounts.ts`), and every `agy` process reads and writes the single server default `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`. A person with two Gemini (Antigravity) accounts cannot keep both signed in, or let a bot chain use the second account when the first reaches its quota.

The first attempt (#2271) was reverted in #2291. The 403 that prompted the revert came from the account side, not from this design. This spec rebuilds the same per-account isolation on current `main` and keeps the later fixes (#2290 Google sign-in links and verification, #2326 quota notice fallback).

## Goal

Add, sign in, list, use, and chain several Antigravity accounts like Claude accounts. Each account has its own agy CLI state and token; quota exhaustion on one marks it limited and the bot chain continues on the next.

## agy facts

Verified on the home server on 2026-12-20 with agy 1.6.1; the flags were reconfirmed on 2026-12-26 with agy 1.6.4.

- `agy acp --help` has `--gemini-dir` (default `.gemini`), `--app-data-dir` (default `antigravity-cli`), `--no-server`, and `--login`.
- Today's paths: `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`, logs and state under `$HOME/.gemini`.
- A trace with `--gemini-dir /tmp/agyg` moved agy's state under `/tmp/agyg` and left `$HOME/.gemini` untouched; `$HOME` stayed the user's home, so agy's own shell tools keep the person's environment. With the default `--app-data-dir`, the expected token path is `<gemini-dir>/antigravity-cli/antigravity-oauth-token` (confirm with a real sign-in in the implementation). Do not pass an absolute `--app-data-dir`: it was joined under `--gemini-dir`.
- `agy login`, `logout`, and `usage` do not expose `--gemini-dir`; `agy acp --login` does. Classify signs in with `agy acp --login` (`ACP_ENGINES.antigravity.signIn.pasteCodeArgs`), so the account flag is appended to that command.

## Design

### Account folder

- The first Antigravity account while no other Antigravity account uses the shared login keeps the server default `$HOME/.gemini` (today's `engine:antigravity`).
- Every other Antigravity account uses `$MARU_HOME/antigravity-accounts/<id>/` (0700; unsafe ids are hashed to `id-<sha256…>`) as its `--gemini-dir`.
- New module `apps/server/src/accounts/antigravity-homes.ts` mirroring `accounts/claude-homes.ts`: `hasAntigravityHome(id)`, `createAntigravityHome(id)`, `removeAntigravityHome(id)`, `antigravityAccountArgs(id)` (`["--gemini-dir", folder]` or `[]` for the shared-login account), `antigravityTokenIn(dir)`, `antigravityTokenPath(id, home)`. Register the root in `daemon/serve.ts` like `setClaudeHomesRoot`.
- `CHAT_ENGINES.antigravity.ownId` becomes null so ids are free like Claude; existing `engine:antigravity` rows stay the shared-login account. Keep CLI compatibility: `classify account add --engine antigravity [--label]` without an id keeps working while no Antigravity account exists (uses `engine:antigravity`); with an existing account an id is required (`classify account add antigravity-2 --engine antigravity`). Desktop already picks `nextAccountId`.

### Every process uses the account's args

- `ChatEngine` gets a per-account args hook, `accountArgs(accountId)`; `agentCommand` in `apps/server/src/providers/agent/index.ts` appends them to the engine command. This must cover chat sessions and the pool, model listing, and sign-in checks, not only chat.
- Sign-in command for a managed account: `agy acp --login --gemini-dir <folder>`.
- ACP Workers stay out of scope: agy Workers keep the device default login.

### Status, token probe, and identity per account

- `apps/server/src/accounts/antigravity-auth.ts` reads the account's token path (managed folder or default). A managed account's probe must never fall back to the default `$HOME` token. Local probe and `subscriptionCheck` use the account path and args; the remote `agents/ssh.ts` probe stays device-level.
- Identity: the token's `id_token_email` is recorded in `accounts.identity` and read by the auth probe, so two accounts are distinguishable in Models and Usage next to the label.
- `agents/detect.ts`: auto-create `engine:antigravity` only when there are no Antigravity accounts and the default CLI login exists; refresh each account from its own login/token instead of marking all accounts from the default token (`syncAntigravitySignIns` alongside `syncDefaultClaudeSignIn`).
- `noteEngineSignedIn` keeps the shared id fallback for Antigravity when an explicit account id is absent, and does not create `engine:antigravity` once other Antigravity accounts exist.

### Sign-in targeted at an account

- Protocol: optional `account` (account id) on `account.signIn`, `account.signIn.code`, and `account.signIn.cancel`; `id` keeps its device role for primary validation. Feature key `antigravity-accounts` in `packages/protocol/src/features.ts`, advertised in the hello/features list (`apps/server/src/protocol/dispatch.ts`).
- Server: resolve the target account as explicit `account`, validated as an Antigravity subscription account on the primary. Without `account` (old client), use the newest signed-out Antigravity account if one exists, else `engine:antigravity` (shared login). Pending sign-in key, progress event `account`, code submit, cancel, and completion all use the account id. Completion marks that account row `signed-in` and stores identity; it must not update only the fixed `engine:antigravity`.
- CLI: `classify account signin <device> --engine antigravity --account <account-id>` (default shared account); help updated.
- Desktop main (`apps/desktop/src/main/server/accounts.ts`): carry `input.accountId` through pending keys, progress events, `submitCode`, `cancel`, notices, and timeouts while still checking the primary device. Old servers keep the current path.
- New clients send `account` only when the server advertises `antigravity-accounts`; an old server shows the update notice for a second account.

### Remove and sign out per account

- Removing a managed account: cancel its pending sign-in, close its live agent processes, delete its row/models/usage, and delete its `$MARU_HOME/antigravity-accounts/<id>` folder (it holds the token). Do not run `agy logout` with the default environment for a managed account (it could clear the shared login). Never disconnect other Antigravity accounts or devices.
- Removing the shared-login account keeps today's behavior (does not delete `~/.gemini`).
- `engine-sign-out.ts` removes the chosen account id, not the fixed `engine:antigravity`.

### Usage per account

- Show one usage seat per Antigravity account on the primary, like Claude's `withAccountSeats` in `apps/server/src/usage/collect.ts`, with label/email and quota windows. Local quota read uses the account token path; a managed account cannot read the default `HOME` token. The `agy -p /quota` fallback stays for the shared login only. The remote device seat stays device-level.

### Quota fallback per account

- Keep #2326: `providers/agent/pool.ts` treats a short quota notice reply as a quota failure, and `providers/agent/classify.ts` parses `Resets in …` into the failure's `until`.
- Make sure both notices are caught when agy returns them as a reply: `Individual quota reached … Resets in 59m37s` and `Third-party quota reached … Resets in 15h15m58s`. Extend `isQuotaNotice`/`QUOTA_NOTICE` to the third-party wording.
- The failure marks only that chain entry's account `usage-limit-reached` with `skip_until` from the reset duration (loop fallback `persistSkip` already works per chain entry), so the next Antigravity account answers in the same request and later turns skip the limited account until reset, after which it is used again.

### Desktop

Details are in issue #2571. In short: Models → Providers shows each Antigravity account with label, email, status, usage, and Sign in / Cancel / Rename / Remove per account; adding Antigravity when one exists creates a unique id and opens its sign-in; duplicate labels in chains and the composer picker are qualified with identity or id; Settings → Usage lists both seats; fakes, fixtures, ui-audit state, design docs, and en/ko strings are updated.

## Scope

In: account folders and per-account args, token probe and identity, detection, targeted sign-in, per-account remove and sign-out, per-account usage seats, quota fallback to the next account, protocol/CLI/desktop changes, tests.

Out:

- ACP Workers (device default login stays).
- Changing `HOME` for agy shell tools.
- Chain order, takeover, model listing behavior beyond per-account args.
- Mobile app UI (not included in this issue pair).
- Connecting or managing Antigravity accounts on a joined device.

## Compatibility

- New client + old server: no `antigravity-accounts` in the server features, so the client keeps single-account behavior and shows an update notice when adding a second account.
- Old client + new server: no `account` field on sign-in; the server targets the newest signed-out Antigravity account, else `engine:antigravity`. Adding with `--engine antigravity` without an id resolves to the shared account while it is free.
- Existing `engine:antigravity` rows continue to work as the shared-login account.

## Security

Tokens stay in agy's own per-account store, never in the DB, sealed secrets, logs, argv in transcripts, or model context. Folders are 0700; the token file is 0600 (fix mode if agy leaves it wider). No token value in events or errors. Removing a managed account touches only its own folder.

## Open checks

Verify during implementation; stop and report if one fails.

1. Real `agy acp --login --gemini-dir <folder>` writes the token to the expected path; two real Google accounts keep distinct tokens and report distinct emails and quotas.
2. macOS Keychain: on Linux agy falls back from keyring to the token file; on macOS a global Keychain entry may ignore `--gemini-dir` and make accounts overwrite each other. Test on the Mac primary; if it collides, find an agy switch or report before shipping.
3. Shared local CLI server isolation between two `--gemini-dir` processes; use `--no-server` if they share state.
4. Minimum agy version that has `--gemini-dir`; older agy refuses to add extra accounts with a clear update message (shared login still works).
5. Models list refreshes after the new account signs in; two accounts are selectable in a bot chain without a restart.

## Test plan

- Unit: folder creation and modes, args per account (shared vs managed), token path and probe per account, identity email, add/remove, legacy `engine:antigravity`, CLI parsing, compatibility target resolution.
- Fake agy script test: two accounts in separate `--gemini-dir` dirs; sign in each, status/identity separate, model list per account, chat runs with the right dir; removing one leaves the other.
- Fallback: quota notices with `Resets in 15h15m58s` and `Resets in 59m37s` mark only that account limited with parsed `skip_until`; the chain answers on the second account in the same request; the next turn skips the limited account until reset.
- Usage: two seats with different emails/quotas from two token files; shared seat unchanged.
- Protocol: schema tests for `account`, the feature key, and old-client requests without `account`.
- Desktop: add a second Antigravity account, sign in per account, cancel/code/remove, chain picks both, usage ring, old-server update notice, `npm run ui:audit`.
- Manual on the primary (Linux and macOS): two accounts end to end; restart keeps both; usage differs.

## Rollout

1. Server PR(s) for #2570: folders, per-account args, probes, detection, usage, quota notice, protocol `account` and feature key, CLI. Can be one PR or split core (`#2273` shape) and sign-in/CLI (`#2274` shape).
2. Desktop PR for #2571 after the server PRs are on `main`.
3. After both land, verify on the primary with two real Antigravity accounts and report the open checks.
