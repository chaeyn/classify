# 0034. Account usage

- Status: accepted (with first implementation; no value was checked against a live account)
- Milestone: Maru Server, model accounts
- Issue: none yet
- Related: spec [0029](0029-subscription-engines.md) (Maru does not read, extract, or reuse a CLI's OAuth tokens), spec [0027](0027-classify-server.md) (§2.2 accounts, the wires, the vendor sign-in rule; §8), spec [0019](0019-model-accounts.md), spec [0026](0026-model-fallback-and-failed-turns.md), spec [0032](0032-get-started-and-bot-templates.md) (the reference app that reads usage with the CLI's token), spec [0044](0044-models-page.md), DESIGN.md (Models page)

Updated 2026-12-07: when the Usage monitor's background read completes for a Claude subscription account, it also updates that account's in-memory usage snapshot and persists its email identity (`accounts.identity`), and the Models row's Usage menu falls back to the Usage feed for agent-storage rows (such as Antigravity and Grok Build), so every Models row's Usage shows the same numbers as Settings → Usage (#1520).

Updated 2026-11-30: the Usage tab of spec 0027 §2.14 now reads in the background every minute and pushes `usage` events. It drops agents that are not connected, reads Antigravity over HTTP, and feeds a usage ring beside the composer's model picker. The account card and its ring below are unchanged.

Updated 2026-11-24: the usage ring no longer sits in the sidebar. It is the small ring on a Models provider row. Window text is behind that row's Usage action. Both still read the usage already on `account.list`. The page does not call `usage.list` or a vendor usage URL, and it keeps the last fraction in memory so a refresh that drops the field does not flash an empty ring.

## Goal

Show how much of a subscription's allowance is used and when it resets, next to the account, without touching any vendor CLI's credentials.

A reference app shows plan usage per account. It reads the agent CLI's OAuth token from the Keychain or the CLI's credentials file and calls the vendor's private usage endpoint with the CLI's User-Agent. Maru does not do that.

### The rule

Maru shows a usage figure only when one of these holds:

1. **The vendor already handed it to Maru.** It arrived on a response to a request Maru makes anyway to run a turn, with Maru's own credential.
2. **The vendor's own unmodified CLI reported it** to the program that drives it, through an interface the vendor or the adapter publishes.

Maru never does any of these, whatever the user asks:

- Read a CLI's credential file or Keychain item.
- Call an endpoint that exists only for the vendor's own client. Two named examples: `api.anthropic.com/api/oauth/usage` and `chatgpt.com/backend-api/wham/usage`.
- Send a User-Agent or any other header that claims to be a vendor's CLI.
- Make a request whose only purpose is to read usage. No timer, no poll, no "refresh usage" button. A figure changes only as a side effect of a real turn.

If the only way to get a figure for an account kind breaks the rule, that kind shows no usage.

The Usage tab (spec [0027](0027-classify-server.md) §2.14) is a separate read. The rule above governs this account card, not that tab. The tab reads each agent in the background every minute and after a turn ends, has an explicit refresh, and feeds the composer's usage ring. For Antigravity it sends `antigravity/cli/<version>` as the User-Agent, because the quota endpoint refuses any other. It is not this account card. The card still has no refresh button and still changes only as a side effect of a turn. The card does not read a credential file. The Usage tab asks Claude and Codex through their own CLIs. For Grok Build and Antigravity it uses the session those CLIs store and the endpoint those CLIs call, and it does not print, log, or keep that session. Neither path calls `api.anthropic.com/api/oauth/usage` or `chatgpt.com/backend-api/wham/usage`. Running an engine (spec [0029](0029-subscription-engines.md)) still does not read a CLI credential.

## User stories

- I open Settings → Account and see "5-hour limit · 42% used · resets Today 2:00 PM" under my ChatGPT or Claude account.
- The ring around the account in the sidebar fills as the fullest window fills.
- `maru account ls` on the server prints `used 42% · resets 14:00` after the status.
- An account that reports nothing looks exactly as it did before: a full ring in its status colour and no usage line.
- After a restart, or before the first turn, the usage is unknown and nothing is shown. I am not shown a stale number.

## Scope / non-goals

| In | Out |
| --- | --- |
| An optional `usage` on the protocol account: windows with a percent and a reset time | A usage history, charts, cost in money, token counts |
| ChatGPT plan windows from response headers on the `responses` wire | Any call to a usage endpoint; any use of a CLI's token |
| Claude subscription windows from the rate-limit updates Claude Code sends during a turn | Asking Claude Code for usage on this card (`/usage`, the SDK's `get_usage`). The Usage view in spec 0027 tries `get_usage`, then `claude -p /usage`, on open and refresh |
| An in-memory snapshot per account, an `account` event on a visible change | Storing usage in the database; a migration |
| `maru account ls`, the account card, the sidebar ring | Usage for API-key accounts and for Worker engines |
| Hiding a window once its reset time passes | Predicting when a limit will be reached |

## Sources

Every row was read on 2026-11-23. "Built" means Maru captures it. Nothing here was run against a live account or a vendor API.

| Source | What it gives | Built | Why |
| --- | --- | --- | --- |
| ChatGPT plan: response headers of `POST https://api.openai.com/v1/responses` with the plan token (Maru's own request) | Up to two windows. `x-codex-primary-used-percent` and `x-codex-secondary-used-percent` (a percent, may exceed 100), `…-window-minutes` (window length), `…-reset-at` (Unix seconds) | Yes, when the headers are present | Rule 1. They are headers on a response to Maru's own turn. Whether the public endpoint sends them for a token-sharing request is **not documented and was not observed**; when they are absent the account shows no usage |
| ChatGPT plan: the `codex.rate_limits` stream event | The same windows, plus plan type and credits | No | The Codex CLI reads it on its WebSocket transport only. Maru uses HTTP with server-sent events, and Codex's own SSE reader does not look for it |
| ChatGPT plan: further `x-<limit>-primary-used-percent` families, `x-codex-credits-*`, `x-codex-promo-message` | Per-model limits, a credit balance, a promotion text | No | Not an allowance window a ring can show. A credit balance is money and out of scope |
| ChatGPT plan: `subscription_sharing_usage_limit_exceeded` (429 or `response.failed`) | That a limit was hit. No percent, no reset time | Already built (status `usage-limit-reached`, `skipUntil` ten minutes on) | OpenAI: "Do not assume the entire plan is empty or infer a reset time from this code alone; an app-specific limit can also apply." So this code never becomes a percent. The card now says when Maru tries again |
| ChatGPT plan: `chatgpt.com/backend-api/wham/usage` and other `backend-api` routes | The full usage page data | No | Breaks the rule. OpenAI's token-sharing page says not to point this flow at `backend-api` endpoints |
| Claude subscription: `rate_limit_event` of the Claude Agent SDK, forwarded by the ACP adapter as `_meta["_claude/rateLimit"]` on a `usage_update`, and as `data.rateLimit` on the error of a turn the limit refused | One window per event: `status` (`allowed`, `allowed_warning`, `rejected`), `rateLimitType` (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, and two extra-usage types), `utilization`, `resetsAt` | Yes | Rule 2. Claude Code builds it from the rate-limit headers of its own model requests and reports it to the driving program. Maru makes no request for it |
| Claude subscription: the SDK's `get_usage` control request, and `/usage` sent as a prompt | All plan windows at once, as percent and ISO reset time. `five_hour` and `seven_day` are 0–100 with an ISO `resets_at`. `model_scoped` is a weekly limit such as Fable | No on this card. The Usage view tries `get_usage` first and falls back to `claude -p /usage` (spec 0027 §2.14) | The account card does not ask. The SDK marks `get_usage` experimental. The Usage view sends the control request itself, without the SDK package, and still does not call the vendor usage endpoint |
| Claude subscription: `api.anthropic.com/api/oauth/usage` with Claude Code's token | The same data | No | Breaks the rule |
| Claude Code status line input (`rate_limits.five_hour.used_percentage`, `resets_at`) | Documented 5-hour and 7-day figures | No | It needs a status line script in the user's Claude Code settings, and Maru runs the model session with `settingSources: []`. It would also change the user's own CLI configuration |
| API key, Anthropic: `anthropic-ratelimit-requests-*`, `-tokens-*`, `-input-tokens-*`, `-output-tokens-*`, `retry-after` | Requests and tokens left in the current rate-limit period, and when it refills | No, nothing shown | Per-minute request and token limits that refill continuously, not a plan allowance. A ring would be full or empty within seconds and would mean something else than the subscription ring. Monthly spend is not in any header |
| API key, OpenAI: `x-ratelimit-limit-*`, `x-ratelimit-remaining-*`, `x-ratelimit-reset-*` | The same kind of request and token limits | No, nothing shown | Same reason. A 429 already reaches the user through the failed-turn row (spec 0026) |
| API key, other providers (`chat-completions` wire) | Varies by provider | No | Not researched; same reasoning expected |
| Worker engine, Codex CLI: `account/rateLimits/read` and `account/rateLimits/updated` of `codex app-server` | Codex's own windows: `usedPercent`, `resetsAt` (Unix seconds), `windowDurationMins`, `planType`. A missing duration is 5 hours and a week on a paid plan, and a month and a week on Free or Go | No for Workers and for this card. The Usage view reads `account/rateLimits/read` on demand (spec 0027 §2.14) | A Worker still runs the CLI in tmux and does not start app-server. The Usage view does, only when that view is opened or refreshed |
| Worker engine, GitHub Copilot over ACP | Nothing structured. The ACP page mentions `/usage` as an informational command that returns text | No | No documented field to read |
| Worker engines over ACP in general | ACP's `usage_update` carries the context size (`used`, `size`) and an optional `cost`. No plan allowance, quota, or reset time | No | The protocol has no field for it; anything more is one vendor's `_meta` |
| Grok CLI: `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits` with the key in the CLI's `auth.json` | `config.creditUsagePercent` and `config.currentPeriod` (`type`, `start`, `end`). A missing percent with a complete weekly or monthly period is 0 | Usage view only (spec 0027 §2.14). Not this card | The account card does not ask. The Usage tab makes the CLI's own call and does not log the key. A custom deployment is left to `grok usage` |
| Antigravity CLI: `POST v1internal:retrieveUserQuotaSummary` on the Cloud Code host the CLI calls, with the access token in the CLI's `antigravity-oauth-token` | Per model group, a five-hour and a weekly bucket with `remainingFraction` and `resetTime`: the same figures `agy -p /quota` prints | Usage view only (spec 0027 §2.14). Not this card | The account card does not ask. The Usage tab makes the CLI's own call, falls back to `agy -p /quota` at most every 5 minutes, and does not log or keep the token |
| Other Worker engines (Kiro, Auggie) | Not researched for this card | No on this card | Out of scope for the account card |

### What was read

| What | Where | Version or commit |
| --- | --- | --- |
| Codex header and event parsing | `github.com/openai/codex`, `codex-rs/codex-api/src/rate_limits.rs` | commit `5037919` (the newest commit to that file; repository head `4484882`) |
| Where Codex reads them | same repository, `codex-rs/codex-api/src/sse/responses.rs` (headers of the streaming response) and `codex-rs/codex-api/src/endpoint/responses_websocket.rs` (the event) | commits `5135773` and `bb5b9c6` |
| Units of a Codex window | same repository, `codex-rs/protocol/src/protocol.rs`, `RateLimitWindow`: "Percentage of the allowance consumed during the window. Can exceed 100.", "Rolling window duration, in minutes.", "Unix timestamp (seconds since epoch) when the window resets." | commit `0bfb846` |
| Codex's own usage request | same repository, `codex-rs/app-server-protocol` (`account/rateLimits/read`) | search of the default branch |
| OpenAI token sharing | `developers.openai.com/siwc/token-sharing-open-source` and its pages `models-and-inference`, `errors-and-recovery`, `preview-limitations`, `codex-app-server` | pages as served |
| Claude ACP adapter | npm `@agentclientprotocol/claude-agent-acp` 0.108.1 (the version Maru pins), `dist/v1/acp-agent.js`, `dist/v2/reports.js`, `dist/result-end.js`, `dist/usage-markdown.js`; unpacked and read, not run | 0.108.1 |
| Adapter fixture that shows the units | `github.com/agentclientprotocol/claude-agent-acp`, `src/tests/acp-scenarios/scenarios.ts`: `{ status: "allowed_warning", resetsAt: 1700000000, utilization: 0.9 }` | commit `4af4581` |
| Claude Agent SDK | npm `@anthropic-ai/claude-agent-sdk` 0.3.326 (the adapter's dependency), `sdk.d.ts`: `SDKRateLimitEvent`, `SDKRateLimitInfo`, `SDKControlGetUsageRequest`; and `code.claude.com/docs/en/agent-sdk/typescript` (`SDKRateLimitEvent`) | 0.3.326 |
| Claude Code status line | `code.claude.com/docs/en/statusline` | page as served |
| Anthropic API headers | `platform.claude.com/docs/en/api/rate-limits` | page as served |
| OpenAI API headers | `developers.openai.com/api/docs/guides/rate-limits` | page as served |
| ACP usage update | `agentclientprotocol.com/protocol/prompt-turn` | page as served |
| Copilot over ACP | `docs.github.com/en/copilot/reference/acp-server` | page as served |

The Codex files were read for header names, field names, and units only. No code was copied (`docs/PROVENANCE.md`).

## Design

### Protocol

The account object gets one optional field:

```ts
usage?: {
  windows: { id: string; label: string; usedPercent: number; resetsAt: string | null }[]  // 1 to 8
  updatedAt: string
} | null
```

- `id` is a slug that is stable for one window of one vendor: `primary`, `secondary` for a ChatGPT plan; `five-hour`, `seven-day`, `seven-day-opus`, `seven-day-sonnet` for a Claude subscription.
- `label` is the text to show ("5-hour limit", "Weekly limit").
- `usedPercent` is 0 to 100. A vendor figure outside that range is clamped.
- `resetsAt` is an ISO 8601 time, or null when the vendor gave none.
- `updatedAt` is the time of the newest report in the snapshot.
- Absent or null means unknown. Maru Server leaves the field out when it knows nothing.

Compatibility: the field is optional, so a client reads accounts from a server that never sends it. The other direction has a limit that is not new: protocol objects are closed, so a client built before this spec refuses an account that carries `usage`, as it would any field it does not know. The app, the `maru` command, and the server ship from one repository and are updated together.

### Server

**Capture, ChatGPT plan.** The `responses` adapter reads the response headers of the turn request when the account is a plan account, on a successful response and on a refused one. Metered background calls (`meteredStream`) record the same headers, and a failed response keeps its provider error code, so an in-stream sharing quota limit is skipped instead of retried as a network error. It never reads them for an API-key account. A header that is absent or not a number leaves that window out. A window that reports 0 percent with no length and no reset is a placeholder and is left out. The label comes from the window length: 300 minutes is "5-hour limit", 10080 is "Weekly limit", 1440 is "Daily limit", other lengths are written as hours, days, weeks, or minutes, and a window with no length is "Primary limit" or "Secondary limit". The request itself is unchanged: no header is added and no other URL is called.

**Capture, Claude subscription.** The agent pool reads `_meta["_claude/rateLimit"]` on each `usage_update` of the running session, and `data.rateLimit` on the JSON-RPC error of `session/prompt`. Metered background calls record these rate-limit windows too. `utilization` is a fraction of the window (0.9 is 90%); `resetsAt` is in Unix seconds. An event is used only when it names one of the four plan windows. `rejected` is 100%. An event that gives no figure while requests are still allowed is ignored, and so are the two extra-usage types.

**Reset times.** A reset that already passed, or one more than sixty days away, is dropped and the window is kept with no reset time. The sixty-day bound also catches a value in the wrong unit.

**Snapshot.** `apps/server/src/accounts/usage.ts` holds the newest windows per account in memory. There is no table and no migration; a restart forgets every snapshot.

- A report merges by window id. A window the report leaves out stays, because Claude Code reports one window at a time.
- A window is forgotten when its reset time passes. A window with no reset time is forgotten 24 hours after it was last reported.
- `account.remove`, which is also sign-out for a ChatGPT account, clears the snapshot.

**Events.** The server writes the existing `account` event only when a person would see a difference: a window came or went, its percent rounded to a whole number changed, its reset time moved to another minute, or its label changed. A report that changes nothing visible updates the snapshot and `updatedAt` and sends nothing. No event is sent when a window expires; clients hide an expired window by their own clock.

**Reading.** `account.list` and the `account` event carry the snapshot. `maru account ls` prints the fullest window after the status: `used 42% · resets 14:00`, or `resets Jan 5 08:05` when the reset is not today, in the time zone of the computer that runs the command.

**What does not change.** The fallback chain, `skipUntil`, and the `usage-limit-reached` status work as before. A Claude turn the limit refused marks the account `usage-limit-reached` until the reported reset time (ten minutes when Claude Code reports none); see spec 0027, Account status.

**Release on a plan reading.** The Usage view's background read (spec 0027 §2.14) asks each Claude subscription for all its plan windows about once a minute: an account with its own folder, and the account without one through the primary's own Claude Code. When a reading that started after the account was last marked shows both the 5-hour and the weekly "All models" windows under 100%, a `usage-limit-reached` mark is wrong or out of date, so Maru signs the account back in at once instead of waiting for the reset time. It also drops the account's usage-limit entry skips when no window in the reading is full, and forgets the windows it kept from rate-limit events. A reading without both windows, with a full plan window, or that started before the mark changes nothing.

### Desktop

- `groupSubscriptions` maps the snapshot into the existing `usage` slot of each device entry: the fullest live window, as a fraction. `aggregateUsage` already takes the fullest device for the ring.
- Each device row in the account card lists its windows under the state as plain text: the label, then "42% used · resets Today 2:00 PM" in the computer's time zone (`formatStamp`, the helper the chat timeline and routines use). There is no meter and no new colour. A window whose reset time has passed is not listed, by the app's own clock.
- A device whose account is skipped until a later time (`skipUntil`) adds "· Tries again Today 6:00 PM" after its state. This is the time Maru tries the account again, not the vendor's reset time. It is what the app can say for a ChatGPT account that hit `usage-limit-reached` and carries no windows.
- The sidebar ring is unchanged in shape. Its tooltip summary read "Signed in · 42% used" already and now adds the reset of the fullest window.
- Fake mode (`?fakeSubscriptions`) gives one ChatGPT account two windows.

## Security and approvals

- No new credential is read, stored, or sent. The capture reads headers and messages that already pass through code that handles the turn.
- The snapshot holds percents, labels, and times. It holds no token, no account id of the vendor, no email, and no plan name.
- No new network request. The test for the `responses` wire checks that a plan turn makes exactly one request, to the documented URL, with no `user-agent` or `originator` header added by Maru.
- A hostile or broken vendor value cannot leave the 0 to 100 range, cannot add more than eight windows, and cannot put free text in a label: labels are built by Maru from a number or from a fixed list.

## Test plan

- Protocol: an account with usage, with null, and without it; refused shapes (no window, nine windows, percent out of range, bad reset time, a missing `updatedAt`); samples carry one account with usage.
- Server, header parsing (table): both windows, none, one, malformed and non-finite percents, percents out of range, a reset in the past, a reset in the wrong unit, a placeholder window, header names in another case.
- Server, Claude rate-limit info (table): each window type, `rejected` with and without a figure, missing type, extra-usage types, an unknown type, malformed figures, resets in the past and in milliseconds, values that are not objects.
- Server, `responses` wire: a plan response reports its windows, a refused plan request reports them too, a response without headers reports nothing, an API-key response is not read.
- Server, snapshot: the change rule (table), merge and order, expiry by reset time and by age, the cap, one database apart from another.
- Server, end to end with a fake provider: `account.list` carries the snapshot after a turn, one `account` event per visible change, none for a repeat, sign-out clears it. With the fake agent: a `usage_update` and a refused turn both reach `account.list`.
- Server, `maru account ls`: the fullest window, another day, no reset, unknown usage, expired windows.
- Desktop: mapping and grouping (fullest window drives the ring, expired windows dropped, an explicit entry value wins), the account card (windows, reset text, "Tries again"), the tooltip.

## What stays unknown

- Whether `api.openai.com/v1/responses` sends the `x-codex-*` headers for a token-sharing request. Codex reads them from its own backend. If they never arrive, a ChatGPT account shows the limit state only.
- Whether those headers, when present, count an app-specific limit. OpenAI says one can apply.
- The units of `utilization` and `resetsAt` in `SDKRateLimitInfo`. The SDK types and its documentation page give no unit. The adapter's own test fixture uses `0.9` and `1700000000`, which is what Maru assumes.
- How often Claude Code sends a `rate_limit_event`. The SDK says "when rate limit info changes", so an account may show one window, or none, for a long time.
- Which window a `rejected` event with no `rateLimitType` refers to. Maru ignores it.
- Real header values of a ChatGPT account. None was run against a live account.
- One live Claude subscription turn was run (2026-11-23, a signed-in Claude Code, one short turn on a small model with most of the plan unused). `maru account ls` showed no usage afterwards: either no `rate_limit_event` came, or it carried no `utilization`. A Claude account is therefore expected to show a figure only when Claude Code reports one, which may be only near a limit.

## Open questions

1. Should a Claude chain entry be skipped until the reported `resetsAt` instead of ten minutes? Spec 0027 already says an entry is skipped "until the provider's reset time" when one is given.
2. Should the snapshot survive a restart? It would need a table, and a stored figure can be wrong by the time it is shown.
3. Should the extra-usage state of a Claude plan (`overageStatus`, `isUsingOverage`) be shown as words next to the windows?
4. Should a Worker engine's `/usage` text be offered as a button that opens the Worker's terminal, where the CLI itself prints it?
5. The Usage view now sends `get_usage` on open and refresh, and falls back to `claude -p /usage` when that request fails. The account card still does not ask. The SDK marks the request experimental, so the text parser stays.
