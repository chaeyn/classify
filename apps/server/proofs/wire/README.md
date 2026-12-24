# Wire-format proof (spec 0027 plan, task 0.6)

This proof checks that one streamed turn with a tool call can be read on each of
the three HTTP wire formats Classify Server uses: `messages`, `responses`, and
`chat-completions`. It also collects the error shapes that a provider's
`classify` needs. The findings are recorded in spec 0027 §2.2. Phase 1 (task 1.1) builds the real adapters
in `src/providers/` and may reuse this code.

| File | What it holds |
| --- | --- |
| `sse.ts` | Re-exports the incremental `text/event-stream` parser in `src/providers/sse.ts` |
| `wires.ts` | Re-exports the reducer and `errorSignal` in `src/providers/reduce.ts` |
| `providers.ts` | The providers, the request body for each wire (first request and the follow-up that carries the tool result), and the headers |
| `run.ts` | The opt-in script that runs against real providers |
| `fixtures/<wire>/*.sse` | Synthetic streams written from each provider's documented examples |
| `fixtures/errors.json` | Synthetic error responses with their failure case, the source page, and how sure we are of the shape (`documented`, `community`, or `assumed`) |

Task 1.1 moved the parser and the reducer into `src/providers/` so the adapters and this proof share one implementation. `sse.ts` and `wires.ts` re-export them. The reducer emits `text`, `tool_call`, and `usage` as frames arrive, and one `done` from `end()` when the turn stopped. The proof runner imports the `.ts` sources directly.

## Run against real providers

The script does nothing unless `CLASSIFY_WIRE_PROOF=1` is set. For each provider
whose key variable is set, it runs four checks:

1. A streamed turn that ends in a `get_weather` call.
2. The follow-up request with the tool result, which must end in text.
3. A rejected key.
4. An unknown model.

It prints pass or fail for each check, with the time to the first event and the
error signal for the two failure checks. It never prints the key.

```sh
CLASSIFY_WIRE_PROOF=1 ANTHROPIC_API_KEY=… OPENAI_API_KEY=… \
  npm run proof:wire -w @chaeyn/classify-server -- --save /tmp/classify-wire
```

| Provider | Key variable | Wire |
| --- | --- | --- |
| `anthropic` | `ANTHROPIC_API_KEY` | `messages` |
| `openai` | `OPENAI_API_KEY` | `responses` |
| `google` | `GEMINI_API_KEY` | `chat-completions` |
| `xai` | `XAI_API_KEY` | `chat-completions` |
| `openrouter` | `OPENROUTER_API_KEY` | `chat-completions` |
| `openai-compatible` | `CLASSIFY_WIRE_OPENAI_COMPATIBLE_API_KEY`, `CLASSIFY_WIRE_OPENAI_COMPATIBLE_BASE_URL`, `CLASSIFY_WIRE_OPENAI_COMPATIBLE_MODEL` | `chat-completions` |

Each provider has a default model. Override it with `CLASSIFY_WIRE_MODEL_<PROVIDER>`,
for example `CLASSIFY_WIRE_MODEL_ANTHROPIC`. `--save <dir>` writes the raw streams and
error bodies to that directory. Those files contain real ids. Keep the directory
outside the repository, and turn what you learn from them into synthetic
fixtures here.

## Fixtures

Every id in a fixture contains `synthetic`, and the tests fail on anything that
looks like a key or a real provider id. A fixture whose shape the provider does
not document says so: in `errors.json` through `evidence`, and for streams in
the findings in spec 0027 §2.2.
