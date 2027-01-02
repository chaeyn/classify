# 0029. Subscription engines over ACP

- Status: draft (research and decision for review; vendor pages read on 2026-11-22; Antigravity, Cursor, and Grok Build terms read again on 2026-12-04 for issue #1382; Cursor folded into Grok Build the same day; Qwen Code, OpenCode, and Pi measured on 2026-12-07 for issue #1538; Qwen Code taken out of Settings → Models on 2026-12-11 for issue #1725)
- Milestone: Maru Server, after task 5.7s (spec 0027 plan)
- Issue: #2817 (DeepSeek Harness Worker); none (docs PR); #1538 (Qwen Code, OpenCode, and Pi Workers); #1725 (Qwen Code is a Worker engine only)
- Related: spec [0027](0027-classify-server.md) (§2.2 accounts, §8 owner decisions and their vendor sources) and its [plan](0027-classify-server-plan.md) (0.7, 1.9b, 1.10s, 5.5s, 5.7s, 5.9d), `apps/server/src/engines/acp.ts`, `apps/server/src/engines/worker.ts`, `apps/server/src/accounts/claude-login.ts`

## Goal

Task 5.7s added one Worker engine for any agent CLI that speaks the Agent Client Protocol (ACP). Its config is `AcpEngineConfig`: `name`, `label`, `command`, optional `env`, `versionArgs`, and `modes`. The server also has `account.signIn`, which runs a vendor's sign-in on the server and lets a remote user finish it (Claude today, Codex device auth in progress).

This spec answers one question for each other paid subscription and its CLI: can Maru drive it as a Worker engine with only an `AcpEngineConfig` entry and a sign-in recipe? It then picks which engines to add first.

Claude Code and Codex are out of this spec. Spec 0027 §8 covers them.

### What "possible" means

An engine is **possible** when all three hold:

1. **ACP without Maru writing an adapter.** The vendor's own CLI speaks ACP, natively or through a flag or subcommand that the vendor documents.
2. **A remote sign-in.** A user can sign in on a headless server over ssh: a device code, a pasted code, or a token or key that the vendor issues for this use and that the CLI reads from the environment. A sign-in that needs a browser on the same machine (a localhost callback) does not count.
3. **Terms that do not forbid it.** Maru starts the vendor's unmodified CLI as a subprocess and talks ACP to it. Maru does not read, extract, or reuse the CLI's OAuth tokens. The vendor's terms must not forbid this, and the subscription (not only pay-per-use API billing) must work through the sign-in in point 2.

An engine is **possible with a caveat** when the three hold but one of these applies: the terms allow only interactive, personal use (Maru leaves such an engine out; it has no interactive-only mode); a load-bearing step is documented only in source code or in an unofficial reply; or the subscription is reachable only through a key whose billing the vendor does not describe.

An engine is **impossible** when one of the three fails on a first-party page. It is **unknown** when a first-party page that decides it could not be read.

### Two kinds of third-party use

Vendor terms often forbid "third-party software" with the subscription. Read each clause for which of these it targets:

- **The vendor's own CLI run by another program.** The CLI holds its own credentials and makes its own requests. This is what Maru does.
- **A third-party client that uses the subscription's OAuth tokens.** Another program takes the CLI's tokens and calls the vendor's backend directly. Maru does not do this.

## Claude routing by account kind

Issue: #1434, [ADR 0030](../adr/0030-claude-agent-sdk-for-api-key-accounts.md). Claude is out of the engine comparison below, but how Maru runs it depends on how the account signs in:

| Account | Bot chat model (main) | Worker |
|---|---|---|
| Claude subscription (Pro/Max/Team login) | Agent SDK through `claude-agent-acp`, as before | Claude Code CLI in tmux, as before |
| Anthropic API key | Claude Agent SDK, called by Maru Server | Claude Agent SDK, engine `claude-sdk`; an explicit `--engine claude-code` runs the Claude Code CLI in tmux on that account |

The [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview.md) says: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods". Only the API-key path calls the SDK directly. The subscription main path stays on `claude-agent-acp`, and the subscription Worker stays on the unmodified Claude Code CLI, which the [legal page](https://code.claude.com/docs/en/legal-and-compliance.md) allows for an end user signing in with their own subscription. The subscription main path stays as it is until Anthropic's terms change.

`engines/claude-route.ts` is the only place that maps an account to an engine. `providerAccountFor(..., { turn: true })` uses it for a bot's turn, and `routeClaudeWorker` uses it for `worker.start`. The route rule is unchanged by issue #1843: an API-key account still becomes `claude-sdk` unless the caller names `claude-code`. Only the terminal launch's account check changes: `claudeLaunchAccountFor` accepts a Claude subscription or an `anthropic` API-key account, while `claudeAccountFor`, which `worker.switch` uses, stays subscription-only ([ADR 0048](../adr/0048-claude-code-workers-on-gateway-accounts.md)).

### API-key bot turn

A turn whose chain entry is an Anthropic API-key account runs on the `agent` wire with an `sdk` account. `providers/agent/sdk.ts` runs one `query()` per `stream` call with the conversation as the prompt, the built-in tools off (`tools: []`, `allowedTools: ["mcp__maru"]`, no setting sources, no saved session), and Maru's tools as the stdio MCP server `maru` over the same socket bridge the ACP path uses. Text, the narration handed to a tool call, usage, and the step limit behave as on the ACP path. A `result` that is an API error carries its HTTP status: 401 and 403 skip the entry as an auth failure, 429 retries, 529 and 5xx retry as overload, 404 is a missing model, 413 compacts. The key is lent through the SDK `env`. Account tests, model lists, key checks, compaction, and the soul summaries keep the HTTP `messages` wire, so one account still serves both.

### `claude-sdk` Worker

| Part | Behavior |
|---|---|
| Start | `worker.start` with engine `claude` (or `claude-sdk`) and an Anthropic API-key account becomes engine `claude-sdk`. The account is the `account` param, else the first account of the bot's chain. `engine: "claude-code"` is always the terminal Worker. |
| Process | One `query()` with streaming input, the `claude_code` system prompt preset, `cwd` set to the Worker's folder, no setting sources, and a session id Maru chose. No tmux and no screen parsing. |
| Capabilities | `steer`, `stop`, `rerun`. Never `terminal`. The event stream is the Worker's transcript (user, assistant, and tool steps) in the existing Worker detail view. |
| Status | A `success` result ends the turn: `done`. A result with `is_error` (an API error) or an `error_*` subtype ends it `failed` with the SDK's error text, with the HTTP status when there is one. A crash of the Claude Code process fails it with the process's message. A tool result with `is_error` marks that step `failed` and does not fail the Worker. An interrupt that Maru asked for is `cancelled`. |
| Approvals | `canUseTool` asks through the approval card of the Worker's bot conversation. The bot's permission maps to the SDK mode: `read-only` is `plan`, `guarded` is `default`, `workspace` is `acceptEdits`, `full` is `bypassPermissions` (a bot is `full` today, so the SDK does not call `canUseTool` for its own tools). An approval waits 10 minutes, then the call is denied. |
| Steer | A new user message in the same streaming session. |
| Stop | `interrupt()`, then `close()`. |
| Resume | The run id of the Worker's transcript rows is `sdk-<session id>`. A rerun of a Worker that failed or went stale resumes that session (`resume`) with "Continue the task where you left off."; a rerun after `done` or `cancelled` starts a new session. |
| Devices | Primary only. On an ssh or joined device the Worker runs Claude Code in tmux and its `placement` says why. The key is not sent there: the fallback clears the account and Claude Code uses that device's own sign-in. |
| Model | The `model` param goes to the SDK per run. |
| Usage | Tokens and the change in cumulative `total_cost_usd` of each `result` are added to the account's spend on the server, and a `sdk-worker-usage` log line names the Worker, model, tokens, and cost. The key is never in either. |
| Key | Only in the SDK child's environment. `CLAUDE_CONFIG_DIR` is a folder of Maru's per account. Everything stored is scrubbed of the exact key first. |

### `claude-code` Worker on an API-key account

Issue: #1843, [ADR 0048](../adr/0048-claude-code-workers-on-gateway-accounts.md). `maru worker start --engine claude-code --account <anthropic api-key account> --model <id>` launches the CLI in tmux, with the terminal capabilities and transcript following of a subscription Worker.

| Part | Behavior |
|---|---|
| Start | `claudeLaunchAccountFor` accepts a Claude subscription or an `anthropic` API-key account for a launched `claude-code` Worker on the primary. `engine: "claude"` (or `claude-sdk`) with the same account still routes to `claude-sdk`. |
| Credential | A bearer account gets `ANTHROPIC_AUTH_TOKEN`; any other `anthropic` account gets `ANTHROPIC_API_KEY`. The other credential variable, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_BASE_URL`, and the Bedrock/Vertex switches are unset in the child, including values inherited from the server environment. An account with a base URL gets `ANTHROPIC_BASE_URL` without a trailing `/v1`; an account on the Anthropic API gets no base URL variable. |
| Model | The resolved Worker model goes to `--model`. `ANTHROPIC_DEFAULT_SONNET_MODEL` and `ANTHROPIC_DEFAULT_OPUS_MODEL` are that model. `ANTHROPIC_DEFAULT_HAIKU_MODEL` and `ANTHROPIC_SMALL_FAST_MODEL` are the Fast task model when that tier names the same account, otherwise the same model, so a background request never uses an unprefixed `claude-haiku-*` ID at a gateway. With no Worker model, none of these variables is set. |
| Config | `CLAUDE_CONFIG_DIR` is `$MARU_HOME/claude-accounts/<account id>/`, created like a subscription account folder. `prepareClaudeHome` seeds `theme`, `skipDangerousModePermissionPrompt`, `extraKnownMarketplaces`, and `enabledPlugins` from the default Claude config. Claude Code does not install a declared plugin by itself in a non-interactive Worker, so before the CLI starts Maru materializes the declared marketplaces through Claude Code's plugin sync and runs `claude plugin install` for each enabled plugin missing from the folder, which gives the first Worker the same marketplace plugins as a subscription account folder. pstack is loaded separately: a bundled, digest-verified pstack 0.15.51 tree is provisioned under `$MARU_HOME/agents/pstack/0.15.51/`, passed with `--plugin-dir` for Claude Code CLI or `plugins: [{ type: "local", path }]` for the Claude Agent SDK, and never written into the account or person Claude settings. The session copy deduplicates an enabled pstack plugin without editing settings. A fresh coding Worker prompt starts with `/pstack:poteto-mode` before team rules unless it has an explicit skill entry; `--without-pstack`, steer follow-ups, and generated resume prompts do not add it. The Worker result shows `pstack` (`active`, `loaded`, `missing`, `unsupported`, or `disabled`); SDK Workers report `loaded`, and joined, ssh, and other engines report `unsupported`. `.claude.json` gets `hasCompletedOnboarding` and a `customApiKeyResponses.approved` entry holding only the key's last twenty characters, which is Claude Code's own pre-approval record; the full key is never written there. There is no `.credentials.json`. |
| Key | The terminal launch writes environment values to a per-run `env.sh` (mode 0600 in the 0700 run folder), and `run.sh` sources and deletes it before it starts the CLI. No value is on the tmux command line, in `run.sh`, `meta.txt`, a log, the Worker row, or an error. This env file is how every terminal Worker now receives `--env` values too (spec 0027 §2.9). |
| Devices | Primary only, like the account folders. |

### `dsh` Worker (DeepSeek Harness)

Issue: #2817. DeepSeek models keep using a Classify OpenGateway API key account while running on the native DeepSeek Harness. The pinned engine is `@deepseek-ai/dsh` 0.4.0-rc.2 with Node.js `^24.22.3 || >=26.13.1`; it runs ACP v1 over stdio as `dsh --profile classify-acp`.

| Part | Behavior |
|---|---|
| Start | Engine `dsh` requires `--account` naming an API-key account (any `HTTP_PROVIDERS` value, with a base URL for `openai-compatible`). No `authMethod` and no sign-in are configured. Without `--model`, the first account model is the default; the Worker `model` stays the resolved Classify model string. |
| Home | `DSH_HOME` is `<dataDir>/agents/dsh/0.4.0-rc.2/home` (mode 0700), created single-flight and atomically. The `classify-acp` profile is seeded once from `--from-default-profile acp` with network-facing rows off (`tool-web`, `session-telemetry-otel`, `session-log-deepseek`, and the DeepSeek package-inventory row); Classify never reads or writes `~/.dsh`. |
| Route | Each launch writes a mode 0600 patch in the Worker run folder and passes `--patch`. It inserts a `@deepseek-ai/dsh-llm-pi-ai/provider` row with `provider` `classify-<account id>`, the account's `baseURL` with trailing slashes removed and, for `anthropic-messages`, a trailing `/v1` removed because DSH appends `/v1/messages`, `apiKeyEnv: CLASSIFY_DSH_API_KEY` (reference only), the DSH protocol for the Classify wire (`messages` → `anthropic-messages`, `responses` → `openai-responses`, `chat-completions` → `openai-completions`), and the account's models with reasoning levels (plus `compat.thinkingFormat: deepseek` for DeepSeek models on `openai-completions`). It also sets the `acp` row's `provider` and `model` defaults. DSH authenticates `anthropic-messages` with `x-api-key`; the DSH provider config has no credential-reference header field, so gateway accounts that Classify reaches with bearer authorization cannot match that header through DSH config without putting the key in the patch. The OpenGateway account measured on the responses wire in [the Codex cost note](../perf/2027-01-cost-codex.md) uses `openai-responses`; a live two-protocol probe is blocked on the owner supplying the gateway key safely. DSH sends an `anthropic-messages` key only as `x-api-key`, so an OpenGateway account that uses bearer authorization ([ADR 0047](../adr/0047-anthropic-gateway-bearer-auth.md)) runs over `openai-completions` at its `/v1` address. Other Anthropic-format gateways that use bearer authorization are refused with a message that asks for an OpenAI-compatible account. |
| Key | Loaded through the existing secret store and passed only as `CLASSIFY_DSH_API_KEY` in the DSH process environment. It is absent from the patch, profile, `$DSH_HOME/.credentials.yaml`, command line, logs, Worker rows, transcript, approvals, database, and conversation. DSH's subprocess scrub removes inherited names matching `*KEY*`, `*PASSWORD*`, `*SECRET*`, or `*TOKEN*`; that is a name heuristic, and same-user `/proc` reads remain outside it. |
| Models | ACP reads grouped `model` select options, decodes the opaque `JSON.stringify([provider, model])` values, and matches the requested model under the Worker's account provider (falling back to any group when it appears under several). When an effort is set and `reasoning_effort` is advertised, Classify sets it with a separate `session/set_config_option`; an effort that is not offered is mapped through the existing effort ladder, or the start fails listing the offered levels. Flat model options and folded model-id efforts of other ACP engines are unchanged. |
| Permissions | Workers always run with full access (#750): Classify launches DSH with `DSH_PERMISSION_MODE=danger-full-access` regardless of the bot's stored permission mode, and `acpPermissionChoice` answers DSH's `session/request_permission` prompts allow. DSH runs with approvals never. |
| Capabilities | Live Worker capabilities are `steer`, `stop`, `rerun`; after the end they are `rerun`. Transcript rows, `acp-…` run ids, Worker tokens, status handling through `acp-end`, and rerun starting a fresh session match the existing ACP bridge. The DSH `sessionId` is stored server-side only for usage. |
| Usage | After the Worker ends, Classify reads the stored DSH session JSONL (plain or zstd) under `$DSH_HOME/sessions`, sums `TokenUsage` from `assistant/message` and `assistant/attempt` once per event, maps `input = inputTokens + cacheReadTokens + cacheWriteTokens`, `cacheRead`, `cacheWrite`, and `output`, records the event model and Worker account with the account's wire, and deduplicates events across reruns and restarts with `dsh_usage_seen`. A missing or unreadable log reports no usage instead of ACP context occupancy. |
| Devices | Primary only. On joined and ssh devices the Worker reports that DeepSeek Harness runs only on the main device for now and is never moved to another engine. |
| Install and feature | `ENGINE_INSTALL.dsh` runs `npm install -g @deepseek-ai/dsh@0.4.0-rc.2` (DSH repository URL), reusing the existing Node/npm, network, and permission install-failure wording. Launch checks `dsh --version` equals the pin and the Node range. The server advertises the additive `dsh-worker` feature key. |

The server prepares the pinned adapter in the background when an Anthropic key or Claude subscription is added and at startup for existing accounts. Unrelated providers do not start an installation. A first request reuses an in-flight install or the prepared copy.

The SDK package is not a dependency of this repository. Its license is proprietary, so Maru Server loads the copy that comes with the pinned adapter install (ADR 0030).

## 1. Summary table

All sources were read on 2026-11-22, except the three rows marked 2026-12-07, which were measured against the installed CLIs for issue #1538 (§2, "Worker engines measured on 2026-12-07"). "Unconf." marks a point that no first-party page confirmed.

| Subscription · CLI and version | ACP | Remote sign-in | Subscription usable | Terms | Verdict | Sources |
| --- | --- | --- | --- | --- | --- | --- |
| GitHub Copilot · `copilot` 1.0.114 | native, `copilot --acp` (public preview) | device code; `COPILOT_GITHUB_TOKEN` | yes, all plans incl. Free | silent; docs invite third-party ACP use | possible | [acp](https://docs.github.com/en/copilot/reference/acp-server), [auth](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli), [plans](https://docs.github.com/en/copilot/get-started/plans), [terms](https://github.com/customer-terms/github-generative-ai-services-terms) |
| Kiro · `kiro-cli` 3.5.0 | native, `kiro-cli acp` | device flow; `KIRO_API_KEY` | yes; key draws plan credits | no ban; docs invite any ACP editor | possible | [acp](https://kiro.dev/docs/cli/acp/), [auth](https://kiro.dev/docs/getting-started/authentication/), [cli](https://kiro.dev/docs/reference/cli-commands/), [license](https://kiro.dev/license/) |
| Augment · `auggie` 1.2.2 | native, `auggie --acp` | `auggie login --headless` (flow unconf.); `AUGMENT_SESSION_AUTH` | yes | allows interoperation | possible | [acp](https://docs.augmentcode.com/cli/acp), [auth](https://docs.augmentcode.com/cli/setup-auggie/authentication), [terms](https://www.augmentcode.com/legal/professional-terms-of-service) |
| Cursor (now Grok Build) · `cursor-agent` 2026.11.17-f532c45 | native, `cursor-agent acp` | printed URL, no code (`cursor-agent login`); `CURSOR_API_KEY` | yes for login; key billing unconf. | silent | possible with caveat | [acp](https://cursor.com/docs/cli/acp), [auth](https://cursor.com/docs/cli/reference/authentication), [pricing](https://cursor.com/docs/account/pricing), [terms](https://cursor.com/terms-of-service) |
| Google AI Pro/Ultra · Antigravity CLI `agy` 1.5.23 | native, `agy acp` | pasted code over ssh (`agy acp --login`) | yes (`agy acp` reports tier "Google AI Pro") | allows the unmodified harness over ACP, as a subagent, and headless | possible | [acp](https://antigravity.google/docs/cli/acp.md), [install](https://antigravity.google/docs/install.md), [terms](https://antigravity.google/terms) |
| Google AI Pro/Ultra · `gemini` 0.70.0 | native, `gemini --acp` | `NO_BROWSER=true` pasted code | no, stopped 2026-06-18 | bans reuse of its OAuth | impossible | [acp](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md), [tos](https://geminicli.com/docs/resources/tos-privacy/), [blog](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/) |
| Kimi Code · `kimi` (version unconf.) | native, `kimi acp` | device code via `/login` | yes, Plus and above | personal interactive use only | possible with caveat | [acp](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp), [start](https://moonshotai.github.io/kimi-code/en/guides/getting-started), [plan](https://www.kimi.com/code/docs/en/kimi-code/membership.html), [rules](https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html) |
| Qwen Coding Plan · `qwen` 0.28.3 | native, `qwen --acp` | plan API key via settings `envKey` | yes, flat monthly plan | interactive use in tools only | possible with caveat | [zed](https://github.com/QwenLM/qwen-code/blob/main/docs/users/integration-zed.md), [auth](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md), [plan](https://help.aliyun.com/en/model-studio/coding-plan) |
| Qwen Plus/Pro · `qwen` 0.28.3 | native, `qwen --acp` | device code (source only) | yes per docs | not readable | unknown | [auth](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md), [tos](https://github.com/QwenLM/qwen-code/blob/main/docs/users/support/tos-privacy.md) |
| Mistral · `vibe` 3.1.4 | native, `vibe-acp` | `MISTRAL_API_KEY`; account sign-in opens a browser | plan via key unclear | silent on harnesses | possible with caveat | [install](https://docs.mistral.ai/vibe/code/cli/install-setup), [ides](https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides), [terms](https://legal.mistral.ai/terms/row-consumer-terms), [pypi](https://pypi.org/project/mistral-vibe/) |
| OpenCode Go · `opencode` 2.3.2 | native, `opencode acp` | pasted API key | yes | built for "other coding agents" too | possible with caveat | [acp](https://opencode.ai/docs/cli/acp/), [go](https://opencode.ai/docs/go/) |
| Grok plan (Grok Build, formerly Cursor) · `grok` 1.0.92 | native, `grok agent stdio` | `grok login --device-auth`; `XAI_API_KEY` | yes, one usage pool | xAI: not readable (HTTP 403); Cursor: silent | possible with caveat | [cli](https://docs.x.ai/build/cli/reference), [overview](https://docs.x.ai/build/overview), [news](https://x.ai/news/grok-build-cli) |
| Qwen Code (2026-12-07) · `qwen` 0.29.5 | native, `qwen --acp` | none Maru can run; `/auth` inside `qwen`, or keys in the environment | Qwen OAuth for Plus/Pro, or the user's provider key | Qwen OAuth: not readable; Coding Plan key: interactive use only | Worker engine | [auth](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md), [tos](https://github.com/QwenLM/qwen-code/blob/main/docs/users/support/tos-privacy.md) |
| OpenCode (2026-12-07) · `opencode` 1.19.6 | native, `opencode acp` | none Maru can run; `opencode auth login` | OpenCode Zen free models with no account; Go or provider keys after sign-in | free models only inside OpenCode, which Maru runs unmodified | Worker engine | [acp](https://opencode.ai/docs/cli/acp/), [zen](https://opencode.ai/docs/zen/) |
| Pi (2026-12-07) · `pi` 1.8.0 with `pi-acp` 0.0.35 | community adapter `pi-acp` | none Maru can run; `/login` inside `pi`, or provider keys | the provider Pi signs in to | the provider's terms | Worker engine | [pi](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent), [pi-acp](https://github.com/svkozak/pi-acp), [ACP agents](https://agentclientprotocol.com/get-started/agents) |
| Amp · `amp` (version unconf.) | third-party adapters only | `AMP_API_KEY` | unconf. | silent | unknown | [sdk](https://ampcode.com/manual/sdk), [terms](https://ampcode.com/terms), [amp-acp](https://zed.dev/acp/agent/amp-acp) |
| Goose · `goose` 1.60.2 | native, `goose acp` | per provider | no subscription of its own | depends on provider | out of scope | [acp](https://goose-docs.ai/docs/gdk/acp/zed), [providers](https://goose-docs.ai/docs/guides/acp-providers) |

## 2. Per engine

### GitHub Copilot CLI

- **ACP.** [ACP server reference](https://docs.github.com/en/copilot/reference/acp-server): "Use the `--acp` option of the `copilot` command to start the CLI's ACP server." "If no transport mode is specified, the server defaults to stdio mode." "ACP support in GitHub Copilot CLI is in public preview and subject to change." [About Copilot CLI](https://docs.github.com/en/copilot/concepts/agents/about-copilot-cli) says ACP lets you use Copilot CLI "as an agent in any third-party tools, IDEs, or automation systems that support this protocol."
- **Sign-in.** [Authenticate Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli): `copilot login --device-code` forces the device flow, and environments "(including SSH, GitHub Codespaces, dev containers, and CI) default to the device code flow." Tokens: "Use the `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, or `GITHUB_TOKEN` environment variable (in order of precedence)." A fine-grained token needs the "Copilot Requests" permission and must be user-owned; classic tokens are not supported. On Linux without `libsecret`, the CLI offers to store the token in plain text in `~/.copilot/config.json`.
- **Subscription.** [Plans](https://docs.github.com/en/copilot/get-started/plans): "All plans include Copilot CLI and the Copilot app."
- **Terms.** The [GitHub Generative AI Services Terms](https://github.com/customer-terms/github-generative-ai-services-terms) (March 2026) say nothing about harnesses or token reuse. Pre-release features fall under separate pre-release terms, which this spec did not read (unconfirmed). The vendor's own docs invite third-party ACP clients.
- **Version.** 1.0.114 (2026-11-18), per [releases](https://github.com/github/copilot-cli/releases).

### Kiro CLI

- **ACP.** [Kiro CLI ACP](https://kiro.dev/docs/cli/acp/): "Run Kiro as an ACP agent:" `kiro-cli acp`. "`kiro-cli acp` needs a signed-in Kiro account." "Any editor supporting ACP can integrate Kiro by spawning `kiro-cli acp` and communicating via JSON-RPC over stdio." In V3, the CLI answers token requests from its own login by default; `--auth-method=client` would make the client answer `_kiro/auth/getAccessToken` ([V3 migration](https://kiro.dev/docs/cli/v3/acp-migration/)). Maru keeps the default.
- **Sign-in.** [CLI commands](https://kiro.dev/docs/reference/cli-commands/): `--use-device-flow` "Force device flow (for remote/SSH environments)"; remote sessions and, since 3.2.1, Linux hosts with no graphical session use it automatically. [Authentication](https://kiro.dev/docs/getting-started/authentication/): "Builder ID, IAM Identity Center, Google, and GitHub support device flow authentication in remote environments." "External identity provider (IdP) login is not currently supported with device flow authentication." `KIRO_API_KEY` "is only available for Kiro Pro, Pro+, Pro Max, and Power subscribers", and "Credits consumed using the API key are decremented from your subscription credits."
- **Terms.** The [license page](https://kiro.dev/license/) puts the CLI under the AWS Customer Agreement. No clause about harnesses was found. The [ACP overview](https://kiro.dev/docs/acp/) says "Compatible third-party editors can also connect to Kiro through ACP."
- **Version.** 3.5.0 (2026-11-17), per the [CLI changelog](https://kiro.dev/changelog/cli/).

### Augment Auggie

- **ACP.** [Auggie ACP](https://docs.augmentcode.com/cli/acp): "To use Auggie in ACP mode, you need to pass the `--acp` flag when starting Auggie."
- **Sign-in.** [Authentication](https://docs.augmentcode.com/cli/setup-auggie/authentication): "Use `--headless` on machines without a browser." The page does not say whether this is a device code or a pasted code (unconfirmed). Token route: "You can set the `AUGMENT_SESSION_AUTH` environment variable to the session JSON before running Auggie." `auggie token print` prints that JSON on a signed-in machine.
- **Subscription.** The [pricing page](https://www.augmentcode.com/pricing) lists CLI access on its plans; the session JSON is the user's account, so plan credits apply.
- **Terms.** [Professional Terms of Service](https://www.augmentcode.com/legal/professional-terms-of-service) v1.9, §1.9: the customer may "have the Solution interoperate, integrate, or otherwise work in conjunction with third-party software". Credentials "cannot be shared or used by more than one individual Authorized User". Whether these terms or separate consumer terms apply to individual plans is unconfirmed.
- **Version.** 1.2.2 (2026-11-17), per the [changelog](https://www.augmentcode.com/changelog).

### Cursor CLI (folded into Grok Build on 2026-12-04)

The notes below are the research on `cursor-agent` before the merge. Maru no longer has a `cursor` engine; see Grok Build below.

- **ACP.** [Cursor CLI ACP](https://cursor.com/docs/cli/acp): start with `agent acp`; the advertised auth method is `cursor_login`; `--api-key` (or `CURSOR_API_KEY`) and `--auth-token` (or `CURSOR_AUTH_TOKEN`). "Team-level MCP servers configured through the Cursor dashboard are not supported in ACP mode." Version 2026.11.17-f532c45 answers ACP `initialize` on `cursor-agent acp` with protocol version 1 and the auth method `cursor_login` ("Authenticate using existing Cursor login credentials. Run 'agent login' first if not logged in."). Signed out, it answers `session/new` with error -32000 "Authentication required" and the data message "Authentication required. Please run 'agent login' first, then call authenticate() with methodId 'cursor_login'.", so a client calls `authenticate` with `cursor_login` before `session/new`. Whether a signed-in CLI accepts `session/new` without it was not observed. The docs and the help name the program `agent` and say it is the same as `cursor-agent`, but the Grok Build installer also installs a binary named `agent`, so Maru runs `cursor-agent` only.
- **Sign-in.** [Authentication](https://cursor.com/docs/cli/reference/authentication): "The login command opens your default browser". "Set `NO_OPEN_BROWSER=1` to print the login URL without opening a browser." No device code is documented. `CURSOR_API_KEY` comes from Dashboard → API Keys. With `NO_OPEN_BROWSER=1`, `cursor-agent login` prints "Starting login process...", "Authenticating with Cursor...", "Waiting for browser authentication...", then "Open a browser and navigate to this link: " and one link on `cursor.com` (`loginDeepControl` with `challenge`, `uuid`, `mode=login`, and `redirectTarget=cli`), with no code, and waits. The link does not point at the machine that runs the CLI. `cursor-agent status --format json` prints `{"status":"unauthenticated","isAuthenticated":false,"hasAccessToken":false,"hasRefreshToken":false,"message":"Not logged in"}` and exits 0 when signed out; the signed-in output was not observed.
- **Subscription.** [Pricing](https://cursor.com/docs/account/pricing): "The pool is shared across everything on your subscription: Agent in the editor, CLI, Cloud Agents". Whether `CURSOR_API_KEY` use bills the plan is unconfirmed.
- **Terms.** [Terms of Service](https://cursor.com/terms-of-service) (updated 2026-09-03) are silent on running the CLI from another program and on token reuse. The nearest clauses forbid scraping and reverse engineering.
- **Caveat.** The remote sign-in path is not confirmed end to end.
- **Grok Build.** On 2026-11-30 the Cursor app was renamed Grok Build. The [terms page](https://cursor.com/terms-of-service) now carries the banner "Cursor is now Grok Build", and [pricing](https://grok.com/pricing) (redirected from `cursor.com/pricing`) says "One subscription. Access to everything. Grok Chat, Grok Build, Grok Bot and your X benefits on one plan." Plus and above list a "Shared" "AI usage pool"; "Third-party models in Grok Build are billed separately". Maru treats Cursor and Grok Build as one subscription with one usage pool: one engine, `grok`, labelled Grok Build, with one chat account row (`engine:grok`) and one usage reading. The separate `cursor` engine is removed (owner decision, 2026-12-04, issue #1382).

### Google AI Pro/Ultra: Gemini CLI and Antigravity CLI

- **Gemini CLI no longer serves the subscription.** [Google Developers Blog](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/) (2026-05-19): on June 18, 2026, Gemini CLI and the IDE extensions "will stop serving requests for Google AI Pro and Ultra." Paid API keys and Code Assist Standard and Enterprise licenses keep working. The [terms page](https://geminicli.com/docs/resources/tos-privacy/) repeats this. `gemini --acp` ([ACP mode](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md)) and `NO_BROWSER=true` sign-in still exist, but only for API keys and Code Assist licenses. The same page says: "Directly accessing the services powering Gemini CLI (for example, the Gemini Code Assist service) using third-party software, tools, or services (for example, using OpenClaw with Gemini CLI OAuth) is a violation of applicable terms and policies."
- **Antigravity CLI ACP.** [ACP](https://antigravity.google/docs/cli/acp.md): "The `agy acp` command starts an Agent Client Protocol (ACP) server." "Sign in once with an interactive `agy` session, or run `agy acp --login`." The page names Zed, JetBrains IDEs, Android Studio, and Xcode as clients. Version 1.5.14 (`agy --version` prints `1.5.14`) answers ACP `initialize` on `agy acp` with protocol version 1, the agent name "Antigravity ACP Server", the auth methods `oauth-personal`, `oauth-business`, `gemini-api-key`, and `agent-platform`, and `auth.logout`. The installer puts `agy` in `~/.local/bin`.
- **Antigravity CLI sign-in.** [Install](https://antigravity.google/docs/install.md): over ssh, `agy` prints an authorization URL, the browser shows a code, and the user pastes it: "Because it cannot launch a local web browser, the CLI initiates a manual URL loop." A Gemini API key needs `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`; the variable alone "has no effect". The CLI section speaks of "a personal Google Account" and does not name AI Pro or Ultra (unconfirmed for the CLI). In 1.5.14 the only sign-in command is `agy acp --login` ("Log in with Google interactively, then exit"); there is no `agy login` and no device-code flag. In a terminal with no browser it prints "Open this link in a browser to log in with Google:", a link on `accounts.google.com`, then "Then paste the authorization code, or the full URL of the page you land on, and press Enter:", and waits. With standard input closed it exits 1 with "login cancelled: no authorization code was entered". The link does not point at the machine that runs the CLI, so the sign-in can finish from any device. No command reports the sign-in state.
- **Antigravity terms, read 2026-12-04.** The [Antigravity terms](https://antigravity.google/terms) (no date on the page) changed since 2026-11-22. Section 6 now bans "using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software, tools, or services outside the official Antigravity runtime", "modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend", and "sharing, pooling, or reselling individual entitlements across multiple users". It then allows "running the unmodified Antigravity harness through its supported interfaces", naming "wrapping it with a third-party user interface (e.g., via agent client protocol)", "calling it as a tool or subagent from another harness", and "using the Antigravity CLI in headless mode". It also allows MCP servers as a "supported customization and extension mechanism". The page has no clause on unattended or background use. [Headless mode](https://antigravity.google/docs/cli/headless.md) documents `agy -p` with cached credentials and `--continue` / `--conversation` to resume.
- **What Maru does under these terms.** Maru runs the unmodified `agy acp`, lets it run its own agent loop, and gives it Maru's tools as an MCP server. Maru never reads the CLI's OAuth tokens and never sends model requests on its behalf, so Maru is not a raw model proxy. This holds for chats, routines, `maru later`, and bot-to-bot turns alike, so Antigravity is a chat model as well as a Worker (issue #1382). The earlier forum reply of 2026-11-04 is no longer needed as evidence.
- **Version.** 1.5.23 answers `authenticate` with `oauth-personal` with the tier "Google AI Pro", then streams a reply and a `usage_update` before the `session/prompt` result.

### Kimi Code CLI

- **Repository.** `MoonshotAI/kimi-cli` is archived and points to `MoonshotAI/kimi-code`.
- **ACP.** [kimi acp](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp): `kimi acp` "immediately waits for the ACP client to send an `initialize` request on stdin." `initialize` returns `authMethods` with a `type:'terminal'` entry; `authenticate` accepts the method id `login`.
- **Sign-in.** [Getting started](https://moonshotai.github.io/kimi-code/en/guides/getting-started): `/login` offers "Kimi Code (OAuth): device-code flow; open the link on any device, sign in, and enter the code to authorize", or a Kimi Platform API key. A standalone `kimi login` command is unconfirmed.
- **Subscription.** [Membership](https://www.kimi.com/code/docs/en/kimi-code/membership.html): "Plus and above can use Kimi Code" and "Requests from the CLI, VS Code, Desktop, and third-party tools all count toward that quota."
- **Terms.** [Community guidelines](https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html): "Kimi Code subscriptions are for personal interactive use only." "Don't use Kimi Code for non-interactive automation". It also says "You won't be mistakenly flagged as long as you don't deliberately spoof or alter your client identity."
- **Caveat.** Personal interactive use only, so Maru leaves Kimi Code out.

### Qwen Code

- **ACP.** The [Zed integration doc](https://github.com/QwenLM/qwen-code/blob/main/docs/users/integration-zed.md) uses `"command": "qwen", "args": ["--acp"]`.
- **Sign-in, Plus/Pro.** [Auth](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md): Qwen OAuth uses a browser sign-in, and "For non-interactive environments where you cannot complete the browser sign-in flow, such as CI or unattended containers, use an API-key-based authentication method instead." The source (`packages/core/src/qwen/subscription-oauth-client.ts`) uses an OAuth device code grant, which would work over ssh; no doc says so (unconfirmed). The legacy free allowance ended on 2026-04-15 ([tos-privacy](https://github.com/QwenLM/qwen-code/blob/main/docs/users/support/tos-privacy.md)).
- **Sign-in, Coding Plan.** The plan key (`BAILIAN_CODING_PLAN_API_KEY`) takes effect through a `settings.json` `envKey`, not by itself.
- **Terms.** Plus/Pro: the [Qwen Terms of Service](https://qwen.ai/termsservice) render with JavaScript and could not be read (unknown). Coding Plan, [Alibaba Cloud help](https://help.aliyun.com/en/model-studio/coding-plan): "This plan is for interactive use in programming tools such as Claude Code, Qoder and OpenClaw." "Do not use the plan's API key for automated scripts, application backends, or other non-interactive scenarios." "The plan is for your use only and must not be shared."
- **Version.** 0.28.3 (2026-11-21), per the GitHub releases.

### Mistral Vibe

- **ACP.** [Install and setup](https://docs.mistral.ai/vibe/code/cli/install-setup): the installer "Makes the `vibe` and `vibe-acp` commands available". [Other IDEs](https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides): "point the client at the vibe-acp command it installs."
- **Sign-in.** "You can also set `MISTRAL_API_KEY` in your shell environment". Account sign-in launches a browser; no device code is documented (unconfirmed over ssh).
- **Subscription.** "A Mistral plan or an API key you manage yourself." The key "works in Free mode, with a paid plan, or with pay-as-you-go enabled". Whether a key draws on the plan is unclear.
- **Terms.** [Consumer terms (rest of world)](https://legal.mistral.ai/terms/row-consumer-terms), effective 2026-10-12: "Your account is intended for your individual use only". §3(g) forbids integrating the products into offerings for third parties. Silent on a personal harness.
- **Version.** 3.1.4 (2026-11-20), per [PyPI](https://pypi.org/project/mistral-vibe/).

### OpenCode Go

- **ACP.** [opencode acp](https://opencode.ai/docs/cli/acp/): native subcommand. With terminal auth the client adds `--login`, and "OpenCode runs the `opencode auth login` flow and exits."
- **Sign-in.** [OpenCode Go](https://opencode.ai/docs/go/): "Run `/connect` in the TUI, select **OpenCode Go**, and paste your API key." A non-TUI way to store the key (`opencode auth login` or an environment variable) is unconfirmed.
- **Terms.** Go is "designed for OpenCode and other coding agents that produce similar types of requests." Traffic is "monitored for abuse".
- **Scope note.** OpenCode can also use ChatGPT and Copilot plans as providers. Those routes are OpenCode using another vendor's OAuth tokens, so the other vendor's terms decide them; they are out of scope here.
- **Version.** v2.3.2 is the newest release (2026-11-18); GitHub marks v1.19.6 as "Latest".

### xAI Grok Build

- **ACP.** [CLI reference](https://docs.x.ai/build/cli/reference): `grok agent stdio` "Run as an ACP agent over stdin/stdout". Version 1.0.89 (`grok --version` prints `grok 1.0.89 (<hash>) [stable]`) answers ACP `initialize` on `grok agent stdio` with protocol version 1 and the auth methods `cached_token` (the default, the token stored by `grok login`) and `grok.com`. The installer puts the binary in `~/.grok/bin`, links it from `~/.local/bin/grok`, and also installs the same program as `agent`, the name Cursor uses.
- **Sign-in.** Same page: "`--device-auth` uses device-code authentication for headless or remote environments." [Overview](https://docs.x.ai/build/overview): `export XAI_API_KEY="xai-..."` for CI and scripts. The overview asks for "A SpaceXSI account to sign in with, or an API key." In 1.0.89, `grok login --device-auth` (alias `--device-code`) prints a link of the form `https://accounts.x.ai/oauth2/device?user_code=<code>`, prints the code again on its own line, and waits for the sign-in to finish in any browser. `grok login --oauth` forces a browser login on the same machine and does not work remotely. `grok logout` signs out. The CLI uses `XAI_API_KEY` only when no session token is stored. No command reports the sign-in state.
- **Subscription.** The [launch post](https://x.ai/news/grok-build-cli) (2026-05-25) says "early beta for all SuperGrok and X Premium Plus subscribers". Since 2026-11-30 Grok Build is part of the Grok plan with one shared usage pool (see Cursor CLI above). Version 1.0.92 reports the signed-in tier in its `_x.ai/settings/update` notification.
- **Terms.** [xAI terms](https://x.ai/legal/terms-of-service) still return HTTP 403 (read again 2026-12-04). The Cursor terms (updated 2026-09-03) that cover Grok Build are silent on a program driving the CLI and on automation. Maru follows the same rule as for Antigravity: the unmodified CLI runs its own agent loop, Maru tools go over MCP, and Maru never takes the token out of the CLI.
- **One engine since 2026-12-04.** On the stable channel, `grok agent stdio` (1.0.92) and `cursor-agent acp` (2026.11.17-f532c45) are different programs. Their `initialize` replies differ: Grok advertises `cached_token` and `grok.com` and `_x.ai` extensions, Cursor advertises `cursor_login`. Their model lists differ too. The `agent` binary the Grok installer adds is the `grok` binary, not `cursor-agent`. The [new Grok Build CLI](https://docs.grok.com/build/whats-new) (version 2.x) merges both: legacy Grok users run `grok update --channel unified`, legacy Cursor users run `cursor-agent update --channel grok`, and both end up on the `grok` CLI. So Maru runs `grok agent stdio`, the command that stays after the merge, and keeps no `cursor-agent` command. `cursor` stays only as a lookup alias: an older app or device that sends the engine `cursor` (sign-in, agent reports, `agent.connect`, `worker.start`, `usage.read`) gets `grok`. On upgrade, migration 53 moves Worker rows, the device Worker outbox, agent rows, and the `engine.cursor.auth*` settings to `grok`. A Cursor API key sealed as `engine:cursor` is not moved, because Grok Build reads `XAI_API_KEY`, not `CURSOR_API_KEY`; the user adds an xAI key or signs in to Grok Build again. The `cursor` run engine (tmux runs of `cursor-agent` read from its own transcript folder) and the `cursor-cloud` Worker adapter (the Cloud Agents API on `api.cursor.com`) keep their names, because they name that program's file format and that API, not the account. The 2.x ACP command was not tested.
- **Chat model (measured 2026-12-04, `grok` 1.0.100).** A bot's chat account runs `grok agent stdio` on the `agent` wire, like Antigravity, with Maru's tools as the MCP server `maru`. Grok finds them through its own `search_tool` and calls them through `use_tool`, which asks `session/request_permission` with the title `maru__<tool>`; Maru allows that title and refuses any other request. Its turn usage comes in the `session/prompt` reply under `_meta.usage`, where `inputTokens` already counts cached reads. Signed out, `session/new` answers -32000 "Authentication required". Grok also runs its own shell and file tools without asking (asked to, it ran `touch made.txt` in the session folder and read `/etc/hostname`), and neither the top-level `--tools ""`, `--disallowed-tools`, and `--permission-mode` flags nor a `[permission]` table in the session folder's `.grok/config.toml` reach `agent stdio`. It also loads the user's global agent instructions and skills. Antigravity asks before its own commands and edits (`run_command`), and Maru allows them only in Full Access: a Guarded bot's request goes through Maru's approval, and Read-only or Workspace refuses it with a visible reason (issue #1927). Its `read_file` does not ask, and it can read a file outside the session folder; its `toolPermission: "strict"` and `permissions.deny` (`read_file(*)`) passed through `agy --settings` did not change that over ACP. Its `read_file` and Grok's own shell and file tools do not go through Maru's permission check; the maintainer accepted this risk on 2026-12-04. Both engines run as a bot's main chat model with no extra sandbox.

### Amp

- **ACP.** The Amp manual does not mention ACP. Adapters: `amp-acp` ([Zed registry](https://zed.dev/acp/agent/amp-acp), community repository, not marked official) and `acp-amp` (Superagentic AI). Using either means Maru depends on a third-party adapter.
- **Sign-in.** [SDK manual](https://ampcode.com/manual/sdk): "export AMP_API_KEY=sgamp_your_access_token_here". How `amp login` works over ssh is unconfirmed.
- **Terms.** [Terms](https://ampcode.com/terms): "You may not directly resell resource quotas from Your Subscription". Silent on harnesses.

### Worker engines measured on 2026-12-07 (issue #1538)

Qwen Code, OpenCode, and Pi run as Workers on the ACP Worker path, with no new launcher. Each was installed under `~/.local` and driven over ACP by a small probe that sent `initialize`, `session/new`, `session/prompt`, and `session/cancel`. No Qwen or Pi account was at hand, so those two CLIs ran against a local OpenAI-compatible stub: the CLI, its ACP layer, and its tools are real, and the model is not. OpenCode ran on its free models with no account.

| | Qwen Code | OpenCode | Pi |
| --- | --- | --- | --- |
| Package and version | npm `@qwen-code/qwen-code` 0.29.5 | npm `opencode-ai` 1.19.6 (the installer puts it in `~/.opencode/bin`) | npm `@earendil-works/pi-coding-agent` 1.8.0 and npm `pi-acp` 0.0.35 |
| Engine, command | `qwen`, `qwen --acp` | `opencode`, `opencode acp` | `pi`, `pi-acp` |
| Version probe | `qwen --version` prints `0.29.5` | `opencode --version` prints `1.19.6` | `pi --version` prints `1.8.0`; `pi-acp` has no version flag and starts its server instead |
| `initialize` auth methods | `openai` ("Requires setting the `OPENAI_API_KEY` environment variable") | `opencode-login` ("Run `opencode auth login` in the terminal") | `pi_terminal_login` (terminal, `pi-acp --terminal-login`) |
| Signed out | `session/new` answers -32000 "Authentication required: Use /auth to sign in or configure a model first." | never: with no credential (`opencode auth list` shows 0) `session/new` succeeds on the Zen free models | `session/new` answers -32000 "Authentication required: Configure an API key or log in with an OAuth provider." |
| Models on `session/new` | `models.availableModels` (with a key: `$runtime\|openai\|<model>(openai)`) | only `configOptions`, the entry with category `model` (current `opencode/big-pickle` and 11 more free models) | `models.availableModels` and a `model` config option (`<provider>/<model>`) |
| Choosing a model | `session/set_model` | `session/set_config_option` with `configId: "model"` (it also accepts `session/set_model`) | `session/set_config_option` with `configId: "model"`; `session/set_model` answers -32601 "Method not found" |
| Permission requests | a shell call asks `session/request_permission` with `proceed_once` (`allow_once`) first; Maru's choice allows it | none; its default agent ran `touch made.txt` without asking | none; Pi ran `touch made.txt` without asking |
| End of turn | `session/prompt` answers `stopReason: "end_turn"` after the tool step closes; usage comes as `_meta.usage` on message chunks, not in the reply | a `usage_update`, then `end_turn` with `usage` (input, output, thought, and cached-read tokens) in the reply | `end_turn` with no usage; `usage_update` carries only `used` and `size` |
| Cancel | `stopReason: "cancelled"` within 3 s of `session/cancel`; the next prompt ends `end_turn` | `cancelled` within 1 to 5 s; the next prompt ended `end_turn` in 3 of 4 runs and took over 60 s once (free model) | `cancelled` within 2 s; the next prompt ends `end_turn` |
| Other | asks the client `craft/drainMidTurnQueue`; Maru answers "method not found" and the turn goes on | | the first message chunk is Pi's banner `pi v1.8.0` and `---`; MCP servers in `session/new` are not passed to Pi (pi-acp README) |

- **Qwen Code sign-in.** `qwen auth` is gone in 0.29.5 (its help reads "Configure authentication (removed)"). [Auth](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md): the first-run `/auth` menu offers Qwen OAuth (a Plus or Pro subscription), QwenCloud, Alibaba Model Studio, third-party providers, and a custom provider; "OAuth cannot be configured with env vars alone", and for unattended machines "use an API-key-based authentication method instead." Measured: with `OPENAI_API_KEY`, `OPENAI_BASE_URL`, and `OPENAI_MODEL` in the environment and no `authenticate`, `session/new` succeeds and the CLI records `security.auth.selectedType: "openai"` in its own settings. So Maru sends no `authenticate`, and the keys reach a Worker through `--env` lent settings (#1525).
- **Qwen Code terms.** The [terms page](https://github.com/QwenLM/qwen-code/blob/main/docs/users/support/tos-privacy.md) puts Qwen OAuth under the Qwen Terms of Service, which still render only with JavaScript (unknown), and key use under the chosen provider's terms. The Coding Plan key is for "interactive use in programming tools" only (§2, Qwen Code above), so the advice never suggests it. Maru runs the unmodified CLI and never reads its tokens.
- **OpenCode sign-in.** [ACP](https://opencode.ai/docs/cli/acp/): "OpenCode uses the provider credentials it already has. Sign in from a terminal before you start the ACP client", with `opencode auth login`, which is an interactive provider picker. Maru cannot run it headless.
- **OpenCode terms.** [Zen](https://opencode.ai/docs/zen/): "Free-tier chat models require OpenCode; use paid models or Go from other clients." Maru starts OpenCode itself, so a free model is used inside OpenCode. Go is "designed for OpenCode and other coding agents" (§2, OpenCode Go). Provider routes that reuse another vendor's OAuth stay out of scope.
- **Pi and its adapter.** Pi has no ACP mode (`--mode` is `text`, `json`, or `rpc`). [`pi-acp`](https://github.com/svkozak/pi-acp) is the adapter listed on the [ACP agents page](https://agentclientprotocol.com/get-started/agents); it starts `pi --mode rpc --no-themes` from `PATH` and needs Pi 0.81.0 or later. With the deprecated npm package `@mariozechner/pi-coding-agent` 0.73.1, `session/new` did not answer in 60 s; with `@earendil-works/pi-coding-agent` 1.8.0 it answered in under 1 s. Both packages are MIT.
- **Pi adapter decision.** Maru resolves `pi-acp` from the device's `PATH` and install folders only, never through `npx`: `npx` would fetch an unpinned package from the network at every Worker start. The install command pins the tested adapter, `npm install -g @earendil-works/pi-coding-agent pi-acp@0.0.35`. Detection runs `pi --version`, because `pi-acp` has no version flag, so a device with Pi and no adapter lists Pi as installed and its Worker fails at start with the resolver message, which names `pi-acp`.
- **Pi sign-in and terms.** [Pi](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent): "run `/login` inside Pi to connect a subscription or API key", or keys in the environment. The provider Pi signs in to sets the terms; Maru does not vouch for a subscription reached through Pi.

**Qwen Code is a Worker engine only (#1725).** Settings → Models has no Qwen Code row and Connect does not offer it: its sign-in is a terminal app Maru Server cannot run, so a row could only show a command to copy. The desktop builds a row only for an engine in its subscription list, so a Qwen Code CLI on a device and an `engine:qwen` account left by an older build both stay out of the list; nothing is migrated or deleted. Maru never creates an `engine:qwen` account and Qwen Code is never a chat model. `maru worker start --engine qwen` runs as before, on local and ssh devices, with the install error for a missing CLI, the CLI's own sign-in text for a signed-out one, and keys lent with `--env`. The paragraph below still describes the server side for Qwen Code; its Settings → Models parts apply to OpenCode and Pi only.

**What Maru does for these three.** Each is one entry in the ACP engine table with its label, command, version probe, install folders, and a sign-in that names the CLI's own command: `qwen` then `/auth`, `opencode auth login`, and `pi` then `/login`. None has a device code, pasted code, or token Maru can seal, so `account.signIn` for them answers `unavailable` with "`<label>` has no sign-in that Maru Server can run; run `<command>` on `<device>`". On the main device it first looks for the CLI, and a missing CLI answers with the same not-installed error as every other engine, so Settings → Models offers Install (spec [0056](0056-install-missing-engine-cli.md)) instead of a sign-in step. Settings → Models shows the on-device step in the app's own words with the command and Copy command, never the server's text, and the row keeps its status instead of "Signing in…". A Worker that meets "Authentication required" fails with "`<label>` is not signed in on the device `<device>`; run `<command>` there". OpenCode and Pi have no status command, so `agent.list` reports their sign-in as unknown. Qwen Code's is read by starting `qwen --acp` and sending `initialize` and `session/new` in an empty folder, as for Antigravity: a session means signed in (measured with 0.29.9: `session/new` answers in about 1 s with a key and -32000 "Authentication required" without one). Any other answer reads as unknown, not signed out, because a key lent to a Worker with `--env` (#1525) never reaches this check, and `signedIn: false` would refuse those Workers. Over ssh the check is not run, so the state stays unknown. Qwen Code 0.29.9 still has no sign-in Maru Server can run: `qwen auth` prints "Configure authentication (removed)", Qwen OAuth needs `/auth` in its own terminal app, and `initialize` lists only the `openai` method ("Requires setting the `OPENAI_API_KEY` environment variable"). Maru answers permission requests the way it does for every ACP engine, and OpenCode and Pi do not ask. A Worker takes a model (`--model`): Qwen Code's is chosen from `models.availableModels` with `session/set_model`, and OpenCode's and Pi's from the `configOptions` entry with category `model` with `session/set_config_option` (the engine flag `modelOption`). Antigravity keeps `session/set_model`, because its model config option lists ids without the effort suffix that Maru picks by.

### Goose

Goose speaks ACP natively (`goose acp`) but has no subscription of its own. Its [ACP providers](https://goose-docs.ai/docs/guides/acp-providers) wrap other CLIs (Claude, Codex, Copilot, Cursor, Amp) or take API keys. Adding Goose would only put a second harness between Maru and those vendors.

### Not researched

The ACP [agents list](https://agentclientprotocol.com/overview/agents) and [Zed external agents](https://zed.dev/docs/ai/external-agents) name more agents: Factory Droid, Junie, Cline, Qoder CLI, Poolside (`pool acp`), Blackbox AI, OpenHands, Pi (adapter `pi-acp`), and others. This spec did not check their sign-in or terms.

## 3. Split

**Possible**

- GitHub Copilot: native ACP, device code or token, all plans include the CLI, docs invite third-party ACP clients.
- Kiro: native ACP, device flow or a key that draws plan credits, docs invite any ACP editor.
- Augment Auggie: native ACP, session JSON in the environment, terms allow interoperation.
- Antigravity CLI (Google AI Pro/Ultra): native ACP, pasted code, and terms (read 2026-12-04) that allow the unmodified harness over ACP, as a subagent, and headless.

**Possible with a caveat**

- Grok Build (one Grok plan, formerly Cursor): the xAI terms are not readable, and the engine's own tools are not gated (accepted 2026-12-04).
- Kimi Code: personal interactive use only.
- Qwen Coding Plan: interactive use in tools only; key set through `settings.json`.
- Mistral Vibe: only the API key route is remote; plan billing through it is unclear.
- OpenCode Go: key pasted in the TUI; a non-interactive way to store it is unconfirmed.

**Impossible**

- Gemini CLI with Google AI Pro/Ultra: Google stopped serving these plans in Gemini CLI on 2026-06-18.

**Unknown**

- Qwen Plus/Pro (Qwen OAuth): terms not readable; device flow only in source.
- Amp: no first-party ACP; plan use through `AMP_API_KEY` unconfirmed.

**Out of scope:** Goose (no subscription of its own).

## 4. Recommendation

### Order

1. **GitHub Copilot.** Clearest on all three points and the vendor documents ACP for third-party tools.
2. **Kiro.** Same, with a key that draws plan credits for the token route.
3. **Augment Auggie.** Token route is documented; the `--headless` flow needs one manual test.
4. **Grok Build (formerly Cursor).** One engine, `grok`; the Cursor engine is folded into it. Worker and chat model (issue #1382), including background turns.
5. **Antigravity CLI.** Worker and chat model (issue #1382), including background turns.
6. **Qwen Code, OpenCode, and Pi (issues #1538, #1725).** Worker engines whose sign-in stays in the CLI (§2, "Worker engines measured on 2026-12-07"). Qwen Code has no Settings → Models row; OpenCode and Pi do. Chat model support can follow, as #1382 did for Grok Build.
7. **Mistral Vibe.** Key-based. Add when a user asks.

### What each engine needs in Maru

**ACP engine config.** One `AcpEngineConfig` per engine. Proposed entries (`modes` to be filled per CLI after a manual test; unconfirmed):

| `name` | `label` | `command` |
| --- | --- | --- |
| `copilot` | GitHub Copilot | `["copilot", "--acp"]` |
| `kiro` | Kiro | `["kiro-cli", "acp"]` |
| `auggie` | Auggie | `["auggie", "--acp"]` |
| `grok` | Grok Build | `["grok", "agent", "stdio"]` |
| `kimi` | Kimi Code | `["kimi", "acp"]` |
| `antigravity` | Antigravity CLI | `["agy", "acp"]` |
| `qwen` | Qwen Code | `["qwen", "--acp"]` |
| `vibe` | Mistral Vibe | `["vibe-acp"]` |
| `opencode` | OpenCode | `["opencode", "acp"]` |
| `pi` | Pi | `["pi-acp"]` |
| `dsh` | DeepSeek Harness | `["dsh", "--profile", "classify-acp"]` |

`acpEngine()` sets `signInArgs: null` today, so `maru agent ls` reports the sign-in state as unknown for every ACP engine. Add an optional sign-in status command to `AcpEngineConfig`, or read the state from the ACP `initialize` result: Kiro, Kimi, and Antigravity advertise an auth method or answer `authRequired` when signed out.

**Sign-in engine.** `account.signIn` today runs `claude` on the server, scrapes the authorize URL, and takes a pasted code back (`claude-login.ts`). Generalize it into three recipes:

| Recipe | What the server runs | What the user does | Engines |
| --- | --- | --- | --- |
| Device code | the login command; scrape URL and user code | opens the URL on any device, enters the code; the server waits for the command to exit 0 | Copilot (`copilot login --device-code`), Kiro (`kiro-cli login --license free --use-device-flow`), Grok (`grok login --device-auth`) |
| Pasted code | the login command; scrape URL | opens the URL, pastes the code back through `account.signIn.code` | Antigravity (`agy acp --login`), Auggie (`auggie auth login --headless --json`, where the code is a JSON reply), Claude (existing) |
| Token in env | nothing; the server seals the value and passes it in the engine `env` | creates the token in the vendor console and enters it | Copilot (`COPILOT_GITHUB_TOKEN`), Kiro (`KIRO_API_KEY`), Auggie (`AUGMENT_SESSION_AUTH`), Grok Build (`XAI_API_KEY`), Mistral (`MISTRAL_API_KEY`) |

Kimi's `/login` lives inside its TUI, and Auggie's `--headless` flow was not described when this was written ([spec 0030](0030-headless-signin-and-memory.md) later measured it as a pasted JSON reply). For a login that lives inside a TUI, use ACP terminal auth: the agent advertises a terminal auth method, and Maru opens it in a terminal pane on that device (plan task 5.9d already opens a terminal pane for sign-in). Prefer the vendor's own CLI sign-in in every case. Maru never reads the CLI's credential files.

**`maru` command.** The sign-in belongs to a CLI on a device, not to a model account. Proposed: `maru agent signin <engine> [--device <id>]` runs the recipe and prints the URL and code; `maru agent signin <engine> --token` reads a token from stdin for the env recipe; `maru agent signout <engine>` runs the vendor's logout or drops the sealed token. `maru agent ls` shows the state.

**No interactive-only rule.** An earlier draft planned an `interactiveOnly` engine flag for Kimi Code, the Qwen Coding Plan, and Antigravity. It is dropped. Antigravity's terms of 2026-12-04 allow a program to drive the unmodified CLI, so it runs from chats, routines, `maru later`, and bot-to-bot turns. Grok Build's terms do not forbid it either, so it runs from the same places. Kimi Code and the Qwen Coding Plan forbid non-interactive automation, so Maru leaves them out rather than gating them.

### Leave out

- **Gemini CLI as a subscription engine.** Google no longer serves AI Pro/Ultra there. Gemini CLI with an API key is an API account, not a subscription.
- **Qwen Plus/Pro** until its terms can be read.
- **Kimi Code and the Qwen Coding Plan**, whose terms allow only interactive use. The `qwen` Worker engine runs Qwen Code with Qwen OAuth or a provider key; Maru never sets up a Coding Plan key.
- **Amp** until Amp ships ACP itself; a community adapter adds a dependency Maru does not control.
- **Goose**, and **OpenCode with another vendor's plan**: harnesses that add a layer over vendors Maru can reach directly, or that reuse another vendor's OAuth.

## 5. Uncertainty

Unconfirmed from a first-party source:

- Copilot pre-release terms for ACP (not read).
- Auggie `--headless` flow type; which Augment terms apply to individual plans.
- Kimi: CLI version; a standalone login command.
- Qwen: Qwen terms; a real Qwen OAuth or Model Studio turn (measured only against a local stub).
- Mistral: account sign-in over ssh; plan billing through the key.
- OpenCode: a non-TUI way to store the Go key; a turn on a signed-in provider (measured only on the free models).
- Pi: a turn on a real provider (measured only against a local stub); an adapter release newer than 0.0.35.
- Grok: xAI terms; the ACP command of the 2.x unified CLI.
- Amp: ACP, sign-in flow, plan use, version.
- Every proposed `command` and `modes` entry until run against the installed CLI.

## Out of scope

- Claude Code and Codex (spec 0027 §8).
- API-key accounts for the `responses` or other model adapters (spec 0027 §2.2).
- Writing an ACP adapter for any CLI.
- The agents listed under "Not researched".

## Open questions for the owner

1. Settled 2026-12-04: Google's terms now allow the unmodified Antigravity harness over ACP, so it runs as a chat model and a Worker.
2. Settled 2026-12-04: no interactive-only rule; Kimi Code and the Qwen Coding Plan stay out.
3. Should the env-token recipe exist at all, or should Maru support only the vendor's own sign-in command?
4. Settled 2026-12-04: the Cursor engine is folded into Grok Build (`grok`); `cursor` is only a lookup alias.
5. Ask xAI and Qwen for their terms in writing, or revisit when the pages load?
6. Research the remaining ACP agents (Factory Droid, Junie, Cline, Qoder, Poolside) now or on request?
