# Codex wire live token use, January 2027

Part of issue #2086. This report measures the Codex wire (the OpenAI Responses API) live against OpenGateway for the `chat`, `tools`, and `memory` scenarios of the #2086 cost spec, through two clients: Maru Server using an OpenAI API-key account and the Codex CLI 0.178.0. Each scenario ran 5 times per client, with median and spread, recording per-request input, cached input, output, first token, cost-equivalent, `prompt_cache_key`, and prefix stability.

## Model availability

The gateway's `GET https://apis.opengateway.ai/v1/models` returned two models on 2026-12-16: `deepseek/deepseek-v4.1-flash-eco` and `amazon/ergo-1.0-ultrafast`. Neither is an OpenAI model. Minimal `POST /v1/responses` probes confirmed no OpenAI model is accepted on this key:

- `gpt-5-4`, `gpt-5.4`, `openai/gpt-5-4`, and `gpt-5-4-mini` returned HTTP 404 with `model_not_found` (`The model \`<name>\` does not exist or you do not have access to it.`).
- `openai/gpt-5.4` returned HTTP 401 with `model_access_denied` (`The requested model does not exist or you do not have access to it.`).

`deepseek/deepseek-v4.1-flash-eco` is listed, but it rejects the tools that Maru sends. A Maru Responses request mixes tools marked `strict: true` and `strict: false` (one flag per tool), and the gateway streams `event:error` with `{"type":"error","error":{"type":"invalid_request_error","message":"Cannot use strict tool with non-strict tool in the same request"}}`. The same request with `amazon/ergo-1.0-ultrafast` succeeds. All measurements below therefore use **`amazon/ergo-1.0-ultrafast`** for both clients.

## Method

- **Machine.** AMD Ryzen 9 9900X (12 cores, 24 threads), Linux x86_64 7.0.0-48-generic, Node v24.24.0, Codex CLI 0.178.0. Maru Server was built from this worktree (`origin/main` at `0c4a030a`, which includes PR #2096) with `npm run build -w @chaeyn/classify-server`.
- **Gateway.** OpenGateway at `https://apis.opengateway.ai/v1`, wire `responses`. Model pricing came from `GET /v1/models` at measurement time: prompt `7e-8` USD per token, input cache read `2.1e-9` USD per token, completion `2.1e-7` USD per token (93% schedule discount; list prices are 14.29 times these). All runs finished before the pricing change at `2026-12-17T00:00:00Z`.
- **Recording proxy.** Both clients sent requests to a local recording proxy that forwarded them unchanged to the gateway, so every request body, response usage, and first-token time was recorded per request. The payloads were not modified. `prompt_cache_key` and prefix hashes below come from those recorded request bodies.
- **Codex CLI.** `CODEX_HOME` was `$HOME/.maru/runs/tmp-codexlive/codex`, with this `config.toml` (no key on disk; `OPENGATEWAY_API_KEY` was exported from the run shell only):

  ```toml
  model = "amazon/ergo-1.0-ultrafast"
  model_provider = "opengateway"

  [model_providers.opengateway]
  name = "OpenGateway"
  base_url = "https://apis.opengateway.ai/v1"
  env_key = "OPENGATEWAY_API_KEY"
  wire_api = "responses"
  ```

  Each run used a fresh working folder seeded with the scenario files. Turn 0 ran `codex exec --json --skip-git-repo-check -s workspace-write --color never -c model_providers.opengateway.base_url=<proxy>/v1 -c approval_policy="never" -c sandbox_mode="workspace-write" -C <run-dir> -m amazon/ergo-1.0-ultrafast <text>`; later turns ran `codex exec resume --json --skip-git-repo-check -c model_providers.opengateway.base_url=<proxy>/v1 -c approval_policy="never" -c sandbox_mode="workspace-write" -m amazon/ergo-1.0-ultrafast <thread-id> <text>`. Codex CLI warned once per turn that model metadata for `amazon/ergo-1.0-ultrafast` was not found and used fallback metadata; the turns completed normally.
- **Maru Server.** A temporary server ran from this worktree with its own `HOME`, `MARU_HOME`, `CREDENTIALS_DIRECTORY`, `TMUX_TMPDIR`, and `TMPDIR` under `$HOME/.maru/runs/tmp-codexlive`; the live service and the default tmux server were not touched. The model account was added with the key read from the environment as `account.add { kind: "api-key", provider: "openai", baseUrl: "<proxy>/v1" }`. This is the Responses-wire account (the model catalog maps provider `openai` to `codex`); it is what serves bot turns. The Codex Worker-engine sign-in path behind `maru account signin --engine codex --api-key` (`account.signIn.key` with `engine: "codex"`) was also exercised on a separate isolated temporary server and returned `outcome: "ok"`.
- **Scenarios.** The same three scenarios as the #2086 cost spec: `chat` (8 short turns, no tool requests), `tools` (6 turns, including a reaction and a memory edit), and `memory` (5 turns with 150 memory facts). Seed files, facts, instructions, SOUL, profile, report, plan, and the 24 synthetic bench skills match the spec's `tokens.mjs`/`cost-live.mjs`. Maru Server seeds them as a bot folder and skills; Codex CLI receives instructions, SOUL, facts, and profile in `AGENTS.md` and runs with its own tools. Each run uses a new bot/conversation (Maru) or thread (Codex), with no shared state between runs.
- **Metrics.** A request is a `POST /v1/responses` that returned HTTP 200 and a completed response. `input` is `usage.input_tokens`, `cached input` is `usage.input_tokens_details.cached_tokens`, `uncached input` is `input - cached input`, and `output` is `usage.output_tokens` (which includes `output_tokens_details.reasoning_tokens`, shown separately). Cache hit is `cached input / input`. **First token** is milliseconds from the proxy receiving a request to the first visible output event (text delta or function-call item/arguments) in the stream. Per-run first token is the median over the requests in that run; the per-request table is over all requests in the 5 runs. **Cost-equivalent** is computed from the provider's reported token usage and the gateway prices above: `uncached × prompt + cached × input_cache_read + output × completion`; **input-token equivalent** is cost divided by the prompt price, the same normalization as the spec's `equivalent()`. The gateway returned `usage.cost` on only some responses; where present it matched this formula (mismatches are reported below), and all figures use the formula so both clients are comparable.
- **Cache key and prefix.** For each successful request the harness hashed the full wire prefix (`model`, `instructions`, `tools`), the `instructions` text, the `tools` list, and every input item. `prompt_cache_key` is recorded when the client sends it. A prefix-stable transition means the previous request's input item hash list is an exact prefix of the next request's list. All figures are medians of 5 runs with the range over the 5 runs in brackets, unless the heading says per request.

### Exact commands

```sh
RUN_DIR="$HOME/.maru/runs/tmp-codexlive"
export WORKTREE=<this worktree>
mkdir -p "$HOME/.maru/runs/tmux-codexlive"

env -u TMUX -u TMUX_PANE -u CREDENTIALS_DIRECTORY -u MARU_HOME \
  TMUX_TMPDIR="$HOME/.maru/runs/tmux-codexlive" TMPDIR="$RUN_DIR" \
  node "$RUN_DIR/scripts/maru-live.mjs" --tag live --scenario chat,tools,memory \
  --runs 5 --json "$RUN_DIR/results/maru-live.json"

env -u TMUX -u TMUX_PANE -u CREDENTIALS_DIRECTORY -u MARU_HOME \
  TMUX_TMPDIR="$HOME/.maru/runs/tmux-codexlive" TMPDIR="$RUN_DIR" \
  CODEX_HOME="$RUN_DIR/codex" OPENGATEWAY_API_KEY="$ANTHROPIC_API_KEY" \
  node "$RUN_DIR/scripts/codex-live.mjs" --tag live --scenario chat,tools,memory \
  --runs 5 --json "$RUN_DIR/results/codex-live.json"

node "$RUN_DIR/scripts/analyze.mjs" > "$RUN_DIR/results/tables.md"
```

## Results

Every request succeeded (`0` failed for both clients) and every request used `amazon/ergo-1.0-ultrafast`. Per-run rows are medians of 5 runs with `[min to max]` in brackets. Per-request rows are medians over all successful main requests of the 5 runs, with `[min to max]` across those requests; "Requests" there is the total count across the 5 runs.

### Maru Server (OpenAI API-key account, Responses wire)

Per run:

| Scenario | Requests | Input | Cached input | Uncached input | Output | Reasoning | Cache hit | Cost (USD) | Input-token equivalent | First token (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chat` | 19 [14 to 22] | 145,727 [130,576 to 278,064] | 141,056 [124,800 to 270,848] | 5,776 [4,671 to 7,216] | 6,664 [5,774 to 10,509] | 5,946 [4,928 to 9,030] | 96.8% [95.6% to 97.4%] | 0.002066 [0.001836 to 0.003281] | 29,512 [26,225 to 46,868] | 1,298.0 [845.0 to 1,980.0] |
| `tools` | 19 [19 to 28] | 199,918 [167,990 to 478,876] | 190,912 [157,632 to 461,696] | 10,085 [8,662 to 17,180] | 6,418 [4,143 to 10,475] | 5,454 [3,395 to 9,330] | 95.5% [93.8% to 96.4%] | 0.002379 [0.001926 to 0.004372] | 33,987 [27,516 to 62,456] | 1,247.5 [775.0 to 1,404.0] |
| `memory` | 5 [5 to 12] | 26,019 [25,375 to 73,916] | 25,728 [21,376 to 71,872] | 580 [291 to 4,185] | 2,091 [1,440 to 2,130] | 1,868 [1,170 to 1,985] | 98.6% [83.6% to 98.9%] | 0.000524 [0.000435 to 0.000783] | 7,492 [6,208 to 11,180] | 3,257.0 [811.0 to 3,498.0] |

Per request:

| Scenario | Requests | Input | Cached input | Uncached input | Output | Cache hit | Cost (USD) | Input-token equivalent | First token (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chat` | 89 | 10,661 [2,433 to 19,196] | 10,560 [2,432 to 19,136] | 65 [1 to 2,413] | 300 [28 to 2,524] | 96.7% | 0.000118 [0.000017 to 0.000573] | 1,685 [241 to 8,185] | 1,320.0 [225.0 to 14,305.0] |
| `tools` | 105 | 11,989 [2,434 to 29,161] | 11,712 [128 to 29,120] | 70 [2 to 2,306] | 141 [27 to 2,100] | 95.6% | 0.000117 [0.000016 to 0.000564] | 1,670 [225 to 8,050] | 1,123.0 [182.0 to 10,952.0] |
| `memory` | 36 | 5,414 [3,962 to 7,586] | 5,280 [128 to 7,552] | 57 [13 to 3,834] | 203 [29 to 999] | 96.2% | 0.000062 [0.000021 to 0.000349] | 883 [294 to 4,984] | 1,453.5 [248.0 to 9,144.0] |

Cache key and prefix, over the 230 main turn requests:

| Scenario | Runs with key on all main requests | Runs with one key | Distinct keys per run | Instruction hashes per run | Tool hashes per run | Stable prefix hashes per run | Prefix-stable transitions |
| --- | ---: | ---: | --- | --- | --- | --- | ---: |
| `chat` | 5/5 | 5/5 | 1 each | 1 each | 1 each | 1 each | 84/84 |
| `tools` | 5/5 | 5/5 | 1 each | 1 each | 1 each | 1 each | 100/100 |
| `memory` | 5/5 | 5/5 | 1 each | 1 each | 1 each | 1 each | 31/31 |

Maru also made 7 tool-less background requests in 7 of the 15 runs: 6 `skill-loop` reflection/judge calls and 1 `vault-tidy` call, per `model_usage.kind`. They carry no tools and no `prompt_cache_key` (`0/7` had one), and their instructions differ from the turn prompt. Together they added 27,636 input (12,032 cached) and 5,330 output, at 0.002237 USD. They are excluded from the main rows above.

### Codex CLI 0.178.0

Per run:

| Scenario | Requests | Input | Cached input | Uncached input | Output | Reasoning | Cache hit | Cost (USD) | Input-token equivalent | First token (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chat` | 15 [14 to 17] | 340,178 [248,045 to 375,555] | 322,880 [235,904 to 359,040] | 16,515 [12,141 to 21,169] | 6,666 [5,500 to 8,299] | 4,673 [4,204 to 6,446] | 94.9% [94.4% to 95.6%] | 0.003597 [0.002500 to 0.003653] | 51,392 [35,718 to 52,183] | 2,476.0 [2,163.0 to 3,297.0] |
| `tools` | 12 [11 to 15] | 227,360 [193,440 to 266,669] | 210,624 [182,016 to 253,184] | 16,285 [11,424 to 19,021] | 5,157 [4,035 to 7,066] | 3,844 [2,657 to 5,638] | 92.6% [92.6% to 94.9%] | 0.002666 [0.002470 to 0.002748] | 38,082 [35,292 to 39,261] | 2,518.0 [1,935.0 to 3,216.0] |
| `memory` | 8 [8 to 10] | 153,041 [146,233 to 202,807] | 137,536 [131,392 to 186,304] | 14,841 [13,396 to 16,503] | 2,970 [2,013 to 3,461] | 2,146 [1,426 to 2,998] | 90.4% [89.9% to 91.9%] | 0.001978 [0.001697 to 0.002170] | 28,260 [24,242 to 31,002] | 1,395.0 [1,153.0 to 2,246.0] |

Per request:

| Scenario | Requests | Input | Cached input | Uncached input | Output | Cache hit | Cost (USD) | Input-token equivalent | First token (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chat` | 75 | 21,671 [9,307 to 31,320] | 21,440 [4,032 to 31,296] | 117 [20 to 5,275] | 365 [81 to 1,747] | 95.0% | 0.000161 [0.000066 to 0.000687] | 2,300 [941 to 9,811] | 2,476.0 [850.0 to 15,632.0] |
| `tools` | 63 | 18,865 [9,308 to 26,645] | 18,368 [4,032 to 26,624] | 126 [21 to 5,276] | 330 [39 to 1,571] | 93.4% | 0.000182 [0.000065 to 0.000485] | 2,602 [923 to 6,922] | 2,244.0 [518.0 to 9,856.0] |
| `memory` | 43 | 19,943 [14,558 to 23,095] | 18,624 [4,032 to 23,040] | 74 [16 to 10,526] | 259 [52 to 1,193] | 90.8% | 0.000114 [0.000054 to 0.000861] | 1,621 [772 to 12,300] | 1,394.0 [433.0 to 7,771.0] |

Cache key and prefix, over the 181 requests:

| Scenario | Runs with key on all requests | Runs with one key | Distinct keys per run | Instruction hashes per run | Tool hashes per run | Stable prefix hashes per run | Prefix-stable transitions |
| --- | ---: | ---: | --- | --- | --- | --- | ---: |
| `chat` | 5/5 | 5/5 | 1 each | 1 each | 1 each | 1 each | 70/70 |
| `tools` | 5/5 | 5/5 | 1 each | 1 each | 1 each | 1 each | 58/58 |
| `memory` | 5/5 | 5/5 | 1 each | 1 each | 1 each | 1 each | 38/38 |

Codex CLI sends no top-level `instructions` field; the single "instruction hash" on every request is `null`, and its instructions are developer messages inside `input`. Those items are covered by the prefix-stable transitions and the single stable-prefix and tool hashes.

### Cache keys, prefix stability, and usage totals

- Both clients sent `prompt_cache_key` on every main request. Maru used one 32-hex key per bot/conversation, constant across all requests of a run and unique across runs (5 distinct keys per scenario). Codex CLI sent one UUID per thread, also constant within a run and unique across runs.
- Both kept the prefix stable across turns. Every consecutive pair of main requests in a run extended the previous input item list exactly: Maru `215/215`, Codex `166/166`. The model/instructions/tools prefix hash, instruction hash (Maru), tool hash, and stable-prefix hash were each a single value per run.
- Maru sent `prompt_cache_key` on main turn requests but not on its 7 tool-less background calls (6 `skill-loop`, 1 `vault-tidy`). That is the one cache-key gap observed in this run; those calls have different instructions, so they would need their own key if they are to hit a cache.
- `usage.cost` came back from the gateway on 221 of 230 Maru main requests and 0 of 181 Codex requests. Where it was present, it matched the pricing formula with 0 mismatches; all cost figures use the formula.
- **Tokens used by the measured runs:** Maru main rows 2,363,748 input (2,271,232 cached) and 82,277 output, plus background 27,636 input (12,032 cached) and 5,330 output; Codex 3,606,533 input (3,372,736 cached) and 74,665 output. Total: **5,997,917 input, 5,656,000 cached input, 162,272 output**, discounted cost-equivalent **0.069889 USD** (list rates are 14.29 times higher). The two one-run chat smoke checks excluded from the tables added 595,525 input (549,440 cached) and 16,771 output; the whole measurement session used 6,593,442 input, 6,205,440 cached input, and 179,043 output.

## Notes and limits

- **No OpenAI model was available on the gateway.** The measured model is `amazon/ergo-1.0-ultrafast`, the only listed model that accepts Maru's mixed `strict` tool request. These numbers describe this gateway model on the Responses wire, not OpenAI's own models. The `deepseek/deepseek-v4.1-flash-eco` rejection (`Cannot use strict tool with non-strict tool in the same request`) is a provider-compatibility gap for Maru's Responses request builder; this docs PR reports it but does not change code.
- **Prompt shapes differ between clients.** Maru sends a top-level `instructions` prompt with Maru skills and 5 tools, while Codex CLI sends developer messages in `input` and its own toolset, and the two clients made different numbers of requests per turn because the model chose different tool use. Absolute token totals therefore compare each client's real wire use, not identical prompts; the cache-key and prefix rows are the wire-level comparison.
- **First token is the first visible output event.** Reasoning deltas stream earlier on Maru requests than the visible text or tool call; the tables use the first visible output event for both clients so the column is comparable.
- **Codex CLI warning.** Codex CLI printed `Model metadata for \`amazon/ergo-1.0-ultrafast\` not found. Defaulting to fallback metadata` once per turn. All turns exited 0 and returned completed responses.

## OpenGateway protocol check for DSH (2027-01-02, #2817)

One short streaming request per protocol, `deepseek/deepseek-v4.1-flash-eco`, bearer authorization:

| Protocol | Path | Result | Input tokens | Output tokens |
| --- | --- | --- | ---: | ---: |
| Responses | `/v1/responses` | 200, expected text | 38 | 20 |
| Chat Completions | `/v1/chat/completions` | 200, expected text | 38 | 22 |

One DSH 0.4.0-rc.2 Worker then read a file, edited it, and ran one shell command over Chat Completions. It finished in 4 model calls. Classify recorded 20,967 input tokens (15,104 of them cached) and 193 output tokens. The check did not capture the gateway's own usage for those 4 calls, so the two were not compared. Anthropic Messages was not called, because DSH cannot send bearer authorization on it. These are single runs and support no speed or cost claim.
