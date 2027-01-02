# 0137. Scoped bot-turn evaluations from a stored provider account

- Status: accepted (with the implementation PR)
- Date: 2027-01-02
- Issue: [#2812](https://github.com/chaeyn/classify/issues/2812)
- Related: [ADR 0069](../adr/0069-scoped-bot-turn-eval.md), spec [0019](0019-model-accounts.md) (model accounts), spec [0048](0048-joint-update.md) (feature lists), issue [#2811](https://github.com/chaeyn/classify/issues/2811)

## Goal

Support the approved quality comparison for #2811 without asking for another API key. An operator asks the trusted server to run the fixed bot-turn evaluation on a stored provider account, approves the exact job by hand, and starts it with only the job identifier and the stored account reference. Credentials never leave the server, and no caller, bot, Worker, or evaluation client can build arbitrary provider requests.

## Scope

| In | Out |
| --- | --- |
| Four server protocol methods for requesting, deciding, starting, and reading a bounded bot-turn evaluation job | Desktop, mobile, or web screens |
| A durable job record with an explicit person approval bound to the principal, account, provider, model, purpose, fixtures, revisions, expiry, and budget | Reusing or changing the #2811 branch, its guidance module, or its eval runner |
| Fixed provider OpenGateway, fixed model `deepseek/deepseek-v4.1-flash-ultrafast`, fixed destination `https://apis.opengateway.ai/v1`, and one chat-completions bearer request shape for either accepted stored account shape | Any caller-supplied endpoint, base URL, header, proxy, redirect, model, temperature, prompt, tool list, or fixture |
| Trusted immutable copies of the 55 baseline and 59 candidate synthetic cases, their scoring, and the candidate prompt section | Loading or executing code from commit `4b0847cb6` at runtime |
| Persisted trial and provider-step budgets that include retries and the model-list probe | Live provider calls, deployment, server restart, or changes to live configuration in this change |

## Trust boundary

The server is the only component that resolves a provider credential. It uses the existing account row and sealed secret store through `providerAccountFor`, then the existing chat-completions provider adapter. One normalization converts either accepted stored account shape into the fixed evaluation account: chat-completions wire, bearer authorization, and the destination `https://apis.opengateway.ai/v1`. The key is placed only in that adapter's outbound request headers. No method returns, logs, stores in a result, or injects into an environment any part of the credential.

Only the authenticated person acts on evaluation jobs. The existing person boundary allows the local server CLI and paired `client` devices, and refuses bots, turn tokens, Worker tokens, joined computers, and SSH devices. The job binds the principal that requested it: `local` or `device:<id>`. Only that principal may start the job. A different person principal must approve it, so the requester cannot approve its own request. Only the bound principal or the approving person may read it.

The approval is stored server-side before any provider call. The requester cannot supply an approved flag, a budget, a model, a destination, a fixture, an expiry, or a purpose. The server derives every bound field from trusted constants and the stored account row. Missing, expired, replayed, or mismatched authority fails closed before any provider request.

## Approval flow

1. `eval.botTurn.request { account, key }` runs for a person. The server checks that `account` names an existing `api-key` account in one of two accepted OpenGateway stored shapes: provider `openai-compatible` with base URL `https://apis.opengateway.ai/v1`, or provider `anthropic` with base URL `https://apis.opengateway.ai` (an anthropic base URL may also end in `/v1`; trailing slashes normalize away). Only the exact `https://apis.opengateway.ai` origin and the fixed `/v1` path are accepted. Other origins, ports, paths, user info, queries, fragments, look-alike hosts, providers, and account kinds are rejected. Both accepted shapes normalize to the same fixed destination. It creates a pending job bound to the requester principal, account id, provider `OpenGateway`, the fixed model and destination, purpose `bot-turn-eval`, the baseline and candidate case-set revisions and SHA-256 digests, the trusted scoring revision, the pinned pstack version and tree digest, an expiry 30 minutes after creation, and the derived budget. The idempotency key returns the same job only for the same principal and account.
2. `eval.botTurn.decide { id, decision, key }` runs for a person whose principal differs from the job principal. `approve` moves a pending, unexpired job to `approved` and records the approver and time. `deny` moves it to `denied`. A repeated decision for the same decision returns the decided job. A different decision, an expired job, or a self-approval is refused. An expired pending job moves to `expired` and is refused.
3. `eval.botTurn.run { id, account }` runs only for the bound principal. The account reference must equal the bound account. The server rechecks the trusted constants and fixture digests, then moves the job atomically from `approved` to `running`. Only one request can win that transition. Every other start attempt, including a replay after completion or after restart, is refused without provider calls.
4. `eval.botTurn.get { id }` returns the sanitized job state, binding, progress, and completed result to the bound principal or the approver.

The request, approval binding, and run steps share one account normalization. A stored account change after approval that no longer matches an accepted shape fails closed when the job starts and again when the runner resolves the account. Before any provider request, the runner revalidates the stored account row and the bound destination, model, revisions, digests, and budget against the current trusted constants. Any mismatch fails the job without a provider request.

## Provider request boundary

Only the trusted runner constructs a request. It uses the fixed synthetic conversation, system prompt, tool catalog, and chat-completions wire through the existing provider adapter. For either accepted stored account shape the runner normalizes the loaded account to the chat-completions wire with bearer authorization at the fixed destination, so the stored provider's own wire and credential header never shape an evaluation request. The wrapped fetch rejects any URL other than `https://apis.opengateway.ai/v1/chat/completions` or `https://apis.opengateway.ai/v1/models`, rejects credentials, query, or fragment in the URL, and sets `redirect: "error"`. No caller-supplied fetch, proxy, or header reaches the call.

Every outbound provider request goes through one durable gate before the network call. The gate covers trial requests, retry attempts, and the single preflight `GET /models` probe. A refused gate stops the job without sending the request. Provider messages, bodies, headers, and streamed text are never stored in the job, trial rows, audit log, server logs, or protocol results. Failures reduce to fixed failure kinds.

## Fixtures, conditions, and scoring

The trusted server embeds immutable copies of the two synthetic case sets:

| Condition | Cases | Source revision | Content |
| --- | ---: | --- | --- |
| baseline | 55 | `feeea6feb4d7d7c43594960da90faf4391b87bf1` | Main bot-turn eval cases, tool results, prompt composition, and scoring |
| candidate | 59 | `4b0847cb6a3a831d8689a40e837526bc715e10f1` | The same 55 cases plus 4 pstack-guidance cases, the candidate guidance section, guide-read results, and guide scoring |

Both conditions use the same synthetic bot folder, team rules, tool catalog, model, max tokens, three trials per case, and at most seven provider requests per trial. The candidate prompt inserts the pinned `# Pstack guides` section after `# Skills` and before `# Routing`. Guide reads resolve only allowlisted names from the verified bundled pstack tree and prepend the pinned adapter note. The baseline reads return `No such skill`. The fixture data, expectations, and pstack tree digest are pinned by SHA-256 constants, and the scoring revision is a pinned identifier. A mismatch fails closed before provider calls. No code from the candidate revision is imported or executed.

## Budgets and stopping

The approved budget is derived, not supplied. It is 342 trials (114 cases times 3) and 2395 provider steps: 342 trials times 7 steps plus 1 probe step. The job row also binds 7 steps per trial and 1 probe.

- Starting a trial increments the durable trial count and inserts one unique trial row in one transaction while the job is `running` and below the trial limit.
- Before every provider request, one transaction increments the durable step count and, for a trial request, the trial row step count while both are below their limits. Replayed trial identities and requests beyond a limit fail the gate.
- The probe reserves the durable probe slot, and every probe request, including the first and any paginated model-list request, consumes a step from the same budget.
- A retry consumes another step and, inside a trial, another step of that trial's seven.
- Two authorization or quota failures stop the job with a fixed stop reason and no further provider requests. A step or trial gate refusal stops the job without sending the refused request.
- Running jobs are marked `interrupted` when the server starts again. Their counters and trial rows remain durable, and an interrupted job is never resumed or replayed.

## Result and sanitization

A completed job returns only sanitized scores, guide identifiers, usage, and verified cost when the provider reports it:

- Per condition: case count, revision, digest, correct trials, total trials, per-group scores, per-case scores, and guide identifiers.
- Per case score: case id, group, correct trials, trial count, and matched guide identifiers from the trusted allowlist. For example, a candidate guide case that reads `skill:pstack/why` reports `why`.
- Usage: input, output, cache-read, and cache-write tokens reported by provider usage events, summed per condition and job.
- Cost: the sum of finite non-negative provider-reported cost values, or `null` when the provider reports none.

No prompt, message text, tool arguments, provider body, provider message, endpoint response, or credential appears in the result. Denied, expired, stopped, failed, and interrupted jobs keep a null result. Stopped, failed, and interrupted jobs also keep a fixed stop reason.

Evaluation calls do not write `model_usage` rows or add a new usage kind. The desktop Usage screen maps every kind to a localized label, and a new kind would widen a closed protocol list outside this change. Sanitized usage stays in `eval_trials` and the job result. The server metering guard lists `eval/runner.ts` beside the turn loop and `meteredStream`.

## Data

Migration 113 adds two tables. `eval_jobs` stores the binding fields, state, timestamps, stop reason, counters, sanitized result JSON, and the unique request key. `eval_trials` stores one row per started trial with its condition, case id, trial number, step count, outcome, usage, cost, guide identifiers, and fixed failure kind. Both tables are dropped with the database and are not exposed through other methods.

States are `pending`, `approved`, `denied`, `expired`, `running`, `completed`, `stopped`, `failed`, and `interrupted`. Terminal states are never restarted. Audit rows record request, decision, start, stop, complete, and fail actions with fixed action names and no provider content.

## Protocol additions

New methods are `eval.botTurn.request`, `eval.botTurn.decide`, `eval.botTurn.run`, and `eval.botTurn.get`. The server advertises them through `app.version.features` as part of the handler list and adds the explicit `bot-turn-eval` feature. Old peers that lack the methods are handled by the existing feature-list rule and `UpdateNeeded` behavior; no `minServer` floor changes.

## Test plan

- Offline daemon tests use an injected fake provider fetch and synthetic canaries, with no live provider calls.
- Accounts: the whole request, approve, and run flow completes with a fake provider for an account in the stored `anthropic` shape as well as the `openai-compatible` shape. Both send chat-completions requests with bearer authorization to the fixed URL. Other origins, ports, paths, user info, queries, fragments, look-alike hosts, providers, and account kinds are rejected, and a stored account change after approval fails closed.
- Authorization: bots, Worker tokens, joined devices, and SSH devices are refused. A missing approval, expired approval, wrong principal, wrong account, wrong provider, wrong destination, wrong model, wrong fixture revision or digest, changed budget, self-approval, changed decision, and replayed start all fail closed with zero provider requests where stated.
- Budgets: a provider that never finishes a trial stops at seven steps per trial; an exhausted total budget stops before the next request; a probe and retries count against the same durable counters; concurrent starts produce one runner; restart marks a running job interrupted and preserves counters; a completed job cannot run again.
- Recurring errors: two authorization or quota failures stop the job and no further request is sent.
- Leakage: for both accepted stored account shapes, a fake provider echoes the canary in error bodies, error headers, and streamed events. The canary must not appear in protocol results, job rows, trial rows, audit rows, server logs, or database files.
- Fixtures: counts, digests, guide expectations, candidate prompt section order, and guide results are pinned and checked.

## CLI

The `classify` command has matching subcommands over the same person boundary and methods: `classify eval request <account>`, `classify eval approve <id>`, `classify eval deny <id>`, `classify eval run <id> <account>`, and `classify eval show <id>`. The run command sends only the job id and the stored account reference. Request and decision commands create fresh idempotency keys.

## Limits

This change adds no UI and does not change normal chat or Worker routing. It performs no live provider call, deployment, restart, or change to #2811. Real scores for the #2811 comparison remain open until an operator unlocks a server with a stored OpenGateway account, requests and approves a job from two person principals, and runs it.
