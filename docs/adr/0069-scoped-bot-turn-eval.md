# 0069. Run scoped bot-turn evaluations from stored accounts with explicit person approvals

- Status: accepted
- Date: 2027-01-02
- Issue: #2812
- Related: spec [0137](../specs/0137-scoped-bot-turn-eval.md), spec [0019](../specs/0019-model-accounts.md), spec [0048](../specs/0048-joint-update.md), [ADR 0013](0013-replace-openclaw-with-classify-server.md)

## Context

The #2811 quality comparison needs model calls on the OpenGateway account without a second API key. The existing bot-turn eval script reads a key from an environment variable and builds the candidate system prompt by importing branch code. Letting a bot, Worker, or evaluation client supply a key, endpoint, or request would bypass the account and approval boundaries. Letting the trusted server load and execute code from the candidate revision would run untrusted code beside credentials.

The server already owns stored accounts, sealed API keys, provider adapters that redact echoed keys, person-only settings methods, audit writes, and SQLite transactions. It does not have a person-level approval record outside bot conversations.

## Decision

1. **A dedicated durable job and approval record.** Migration 113 adds `eval_jobs` and `eval_trials`. A job stores its own binding: purpose, requester principal, stored account reference, provider, model, trusted destination, fixture revisions and digests, scoring revision, pstack version and tree digest, expiry, and derived budget. The existing bot approval table stays bot and conversation bound.
2. **The person boundary is the authentication and permission check.** Only `local` and a paired `client` device may request, decide, start, or read a job. Bots, turn tokens, Worker tokens, joined devices, and SSH devices are refused. The requester principal is bound to the job and is the only principal that may start it. A different person principal must approve it, which prevents self-approval without inventing a second person model.
3. **The server derives the authority and normalizes the account in one place.** The client sends an account reference and a job id. The server accepts only two stored `api-key` shapes for the exact `https://apis.opengateway.ai` origin: `openai-compatible` at `https://apis.opengateway.ai/v1` and `anthropic` at `https://apis.opengateway.ai` (with or without `/v1`). Both normalize to the fixed OpenGateway provider, destination, and model. Other origins, ports, paths, user info, queries, fragments, look-alike hosts, providers, and account kinds are rejected. The request, approval binding, and run steps share this normalization, so a stored account change after approval fails closed. The server embeds immutable copies of the 55 baseline and 59 candidate fixtures and their scoring, and derives the expiry and budget. No request field can raise the budget, change the model or destination, or choose a fixture.
4. **The runner uses existing account and provider paths, then normalizes to the fixed evaluation wire.** The credential is resolved with `providerAccountFor` only inside the runner. The runner applies the same account normalization and passes only a chat-completions account with bearer authorization at the fixed destination to the existing chat provider adapter. Normal chat and Workers keep their own provider wire, credential header, and gateway auth fallback unchanged. One wrapped fetch permits only the fixed provider paths, refuses redirects, and charges every request, retry, and probe to a persisted step gate. Provider text and errors are reduced to fixed failure kinds before they can reach storage, logs, or results. Evaluation calls do not add `model_usage` rows or a new usage kind; sanitized usage is stored in `eval_trials` and the job result. The metering guard lists `eval/runner.ts` explicitly.
5. **Limits are atomic and survive restarts.** Trial starts, provider steps, and the probe update job and trial rows in the same SQLite transaction with conditional limits. A start moves the job from `approved` to `running` atomically, so concurrent or replayed starts cannot create a second runner. Server startup marks any `running` job `interrupted`; counters remain and the job is never resumed.
6. **Candidate behavior is data and scoring, not branch code.** The trusted server carries the candidate guidance section text, guide allowlist, adapter note, expectation matcher, and prompt insertion as its own constants and functions. The fixtures and scoring are pinned by SHA-256 digests. The candidate commit is read-only provenance, never imported or executed.

## Alternatives

- **Reuse the existing approvals table.** It requires a bot and conversation and feeds bot approval cards. An evaluation approval has no bot or conversation and binds many more fields. A dedicated table avoids fake bot rows and keeps bot cards unchanged.
- **Let the client send the key or base URL.** That exposes credentials to clients and reopens arbitrary endpoint and request construction. The stored account reference closes both.
- **Change normal chat or Workers to the chat-completions wire.** Workers and normal chat use the Anthropic messages wire and bearer or `x-api-key` fallback for gateway accounts. Changing those paths to satisfy the evaluation would risk existing turns and Workers. The runner normalizes only the evaluation account instead.
- **Send the stored provider's own wire in the evaluation.** An accepted `anthropic` account would send messages requests instead of the fixed chat-completions request, breaking comparability and the fixed request boundary. Normalizing both accepted shapes to one chat-completions bearer account keeps results comparable and the credential at the fixed destination.
- **Run the existing eval script with an injected key.** The script lives in the same repo, but the candidate prompt path imports branch code, and the script has no durable budget, no approval binding, and no restart behavior. Running it in the trusted context would cross the boundary the issue names.
- **Same-principal approval.** A single operator device could request and approve its own job. The existing server treats every paired device as the owner, so the only enforceable separation is distinct authenticated principals. Requiring a second person principal makes self-approval impossible.
- **In-memory budgets.** They are lost on restart and cannot stop concurrent requests. Durable counters in the same transaction as the request gate hold across concurrency and restart.
- **A caller-supplied budget.** A client could raise limits or shrink the comparison. The budget is derived from the fixed fixture sizes and limits instead.
- **A new `model_usage` kind for evaluations.** Usage kinds are protocol-visible, and the desktop Usage screen maps each kind to a localized label. Widening that list is a separate protocol and UI change. Evaluation jobs keep their sanitized usage in their own rows and result.

## Consequences

- The trusted server runs the comparison without exporting credentials and without live provider calls in tests or this change.
- Both OpenGateway stored account shapes work for the evaluation and send the same chat-completions bearer request to the fixed destination. Normal chat and Workers are unchanged.
- A person approves the exact account, model, destination, fixtures, revisions, expiry, and budget. A stored account change after approval fails closed, and changing any trusted constant invalidates old approvals instead of silently rerunning different work.
- The #2812 change adds four protocol methods, the `bot-turn-eval` feature advertisement, migration 113, and `classify eval` CLI commands. No UI is added. No live score exists until an operator runs a job on a server with a stored OpenGateway account.
- The evaluation result carries only sanitized scores, guide identifiers, usage, and provider-reported cost when available. Real cost stays `null` when the provider reports none.
