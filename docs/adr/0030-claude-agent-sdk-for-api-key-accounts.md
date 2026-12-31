# 0030. Anthropic API-key accounts run Claude through the Claude Agent SDK

- Status: accepted
- Date: 2026-12-05
- Issue: #1434
- Related: spec [0027](../specs/0027-classify-server.md) (the `agent` wire, Accounts), spec [0029](../specs/0029-subscription-engines.md) ([Claude routing by account kind](../specs/0029-subscription-engines.md#claude-routing-by-account-kind)), [ADR 0025](0025-claude-adapter-in-the-data-folder.md)

## Context

How Maru runs Claude depends on how the account signs in. The [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview.md) says: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods". The [legal page](https://code.claude.com/docs/en/legal-and-compliance.md) lets an end user sign in to the unmodified Claude Code CLI with their own subscription.

Before this decision a Claude Worker was always Claude Code in tmux, and an Anthropic API-key bot ran Maru's own HTTP loop. A terminal Worker is read from a screen, which is the class of bug in #1396, and API credit could not pay for a Claude Code seat.

## Decision

1. **The account kind picks the engine, in one place.** `engines/claude-route.ts` maps an account to a main route and a Worker route. A Claude subscription keeps `claude-agent-acp` for the bot's turn and Claude Code in tmux for Workers. An Anthropic API-key account runs both through `@anthropic-ai/claude-agent-sdk`. Every other API provider keeps the HTTP loop.
2. **A Worker on the SDK has its own engine name, `claude-sdk`.** `worker.start` with `engine: "claude"` is rewritten to `claude-sdk` when the Worker's account (the `account` param, else the first account of its bot's chain) is an Anthropic API key. `engine: "claude-code"` always means the terminal Worker, which is how a Worker that needs the interactive terminal is forced onto the CLI.
3. **The SDK is not bundled and not a dependency of this repository.** Its `LICENSE.md` reads "All rights reserved. Use is subject to the Legal Agreements" at code.claude.com, and its npm `license` is `SEE LICENSE IN README.md`. That is not on the allowlist in `scripts/third-party-notices.mjs`, so `notices:check` would refuse it, and nothing here grants a right to redistribute it. Maru Server loads the copy that `npm install` puts next to the pinned adapter ([ADR 0025](0025-claude-adapter-in-the-data-folder.md)): `@anthropic-ai/claude-agent-sdk` is a dependency of `@agentclientprotocol/claude-agent-acp`, and `loadSdk` imports it from `<data dir>/engines/claude-agent-acp-<version>/node_modules`, installing the adapter first when it is missing. The SDK version is whatever the pinned adapter pins.
4. **The key goes only through the child's environment.** The SDK child gets `ANTHROPIC_API_KEY` in the `env` option for that run. Maru's own process env, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, and the cloud-provider switches are not passed on. The key is never in an argument list, a settings file, a transcript row, a log line, or an approval. Every row and error is scrubbed of the exact key before it is stored, on top of the secret-pattern redaction.
5. **Each API-key account has its own Claude folder.** `CLAUDE_CONFIG_DIR` is `<data dir>/engines/claude-sdk-home/<account id>`, so an API-key run never touches a subscription sign-in under `~/.claude`, and a resume finds its session there.
6. **Only the primary runs the SDK Worker for now.** On an ssh or joined device the Worker falls back to Claude Code in tmux and the Worker's `placement` says so. The fallback does not carry the key, because the terminal launch puts environment values on the `tmux` command line, which the key rule forbids. Claude Code on that device uses the device's own sign-in.

## Consequences

- An API-key Worker has no terminal, so it is offered `steer`, `stop`, and `rerun` and never `terminal`. Its event stream is the Worker's transcript, read through the existing Worker detail view.
- The daemon begins preparing the pinned adapter when a Claude account is added and at startup for existing Claude accounts. A turn or Worker that starts during installation shares the pending install, subject to the 5-minute limit in ADR 0025. A failed preparation is retried on demand.
- Spend (tokens and cost from the SDK `result`) is recorded per account on the server. Showing it needs a protocol field, which is closed to unknown fields, so it waits for a spec that adds it with an old-peer path. Spec [0076](../specs/0076-model-call-usage.md) stores it in `model_usage` and shows it in Settings → Usage.
- If Anthropic's terms change for the subscription path, only `claudeMainRoute` and `claudeWorkerRoute` need to move.
