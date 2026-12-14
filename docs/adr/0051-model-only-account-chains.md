# 0051. A model pick stores the model, and the server builds the account chain

- Status: accepted
- Date: 2026-12-14
- Issue: #1887
- Related: [ADR 0023](0023-claude-account-per-worker.md) (automatic Worker account pick), spec [0019](../specs/0019-model-accounts.md), spec [0043](../specs/0043-task-models.md), spec [0044](../specs/0044-models-page.md), spec [0086](../specs/0086-model-only-picks.md)

## Context

`chainEntry` required an account id. Every picker therefore showed one row per account, and a person with three Claude subscriptions saw the same model three times. Picking a model also silently picked whichever account the row came from. The account fallback chain had to be assembled by hand in the advanced editor.

Worker launch already had the opposite behavior for Claude Code: with no account named, the server picks the signed-in account with the most usage left and skips accounts at a limit (ADR 0023 decisions 6 and 7). Chat model selection needed the same behavior, but across every provider and every account that serves the chosen model.

## Decision

1. **A pick can be model-only.** `chainEntry` is `{ model, account? }`. A missing account means "this model on the best account". A present account is an explicit pin. `concreteChainEntry` names the account the turn loop executes.
2. **The server expands model-only entries at turn time.** `resolveTurn` builds the chain from every usable account that serves the model. It orders subscriptions first, then Anthropic-format gateway accounts, then other API-key accounts, and orders each group by remaining usage. An account at its limit stays in the chain and is skipped by the existing `entrySkipReason` check until its reset.
3. **Explicit chains are unchanged.** A stored entry with an account is copied as it is. A bot with an explicit chain never gains automatic accounts.
4. **Automatic task tiers are model-only.** A fresh or re-picked tier stores `{ model }` for its primary and fallbacks, so the same expansion applies. Old tiers with account ids keep working.
5. **Pickers show a model once.** The desktop groups by provider/engine and drops the account from the row. The advanced Model fallbacks editor and the task menu's **Pin to account** keep explicit account selection.
6. **Old servers keep account-specific pickers.** `app.version.features` carries `model-only-chain`. When it is absent, the desktop uses the old account-specific options and sends explicit entries.

## Consequences

- Three Claude subscriptions produce one `Claude Opus 5.5` row. A turn starts on the account with the most room, and a limit moves it to the next account without a hand-built chain.
- A gateway account that serves a manifest model is a fallback after subscriptions. There is no setting for this order yet.
- A model-only pick is not a promise that a specific account runs it. A person who needs that uses the advanced editor, which stores an explicit chain.
- A server older than this change rejects a model-only entry, so the desktop gates the new picker on the advertised feature.
- No migration is needed. Existing JSON chains already satisfy the new optional-account schema.
