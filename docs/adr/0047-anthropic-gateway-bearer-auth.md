# 0047. Anthropic-format gateways switch to bearer auth on their own

- Status: accepted
- Date: 2026-12-14
- Issue: #1834
- Related: spec [0019](../specs/0019-model-accounts.md) (model accounts), spec [0044](../specs/0044-models-page.md) (Models page), [ADR 0030](0030-claude-agent-sdk-for-api-key-accounts.md) (Claude Agent SDK for API-key accounts)

## Context

An `anthropic` API-key account can point at a gateway with `--base-url`. Maru sent the key as `x-api-key`, the header the Anthropic API takes. Some Anthropic-format gateways, OpenGateway among them, take the key only as `Authorization: Bearer`. Their Claude Code guides set `ANTHROPIC_AUTH_TOKEN`, not `ANTHROPIC_API_KEY`. Such a gateway refuses `x-api-key` with 401, so the model list failed with "Invalid or missing API key".

These gateways also name models with a creator prefix, such as `anthropic/claude-opus-5-5`. Their `GET /v1/models` lists every model they route, with an `endpoints` array that says which APIs serve it.

## Decision

1. **Detect, then record.** When a model-list call (`account.test` or a model-list refresh) for an `anthropic` account with a non-default base URL gets 401 with `x-api-key`, Maru tries once more with `Authorization: Bearer`. If that works, Maru stores `bearer` in the new `accounts.auth` column and uses bearer auth for that account from then on. When the retry fails too, the first error stands.
2. **No setting and no protocol change.** The account form, `account.add`, and `maru account add` stay as they are. The owner fixes an account that fails today with **Test** or a model-list retry. No new key paste is needed.
3. **One credential in the Claude engine's environment.** The Claude Agent SDK route, for bot turns and Workers, gets `ANTHROPIC_AUTH_TOKEN` for a bearer account and `ANTHROPIC_API_KEY` otherwise. Maru removes the other variable, including one inherited from the server's environment. This amends point 4 of ADR 0030, which passed only `ANTHROPIC_API_KEY`.
4. **The gateway's model list, filtered.** A list entry that carries `endpoints` stays only if the list includes the wire's endpoint, such as `messages`. Entries with `status: "retired"` drop out. IDs stay as the gateway reports them, so turns send the prefixed ID.
5. **One base URL form.** An `anthropic` base URL works with or without a trailing `/v1`. HTTP calls go to `<root>/v1/...`, and the SDK gets the root, as before.

## Consequences

- The real Anthropic API is unchanged. Maru never retries a refused key on the default base URL.
- The `auth` column holds only the word `bearer`. Key material stays in the sealed store.
- A gateway that refuses both headers still fails, with the first error.
- Prefixed IDs do not match the bundled model manifest, so a gateway model gets a name made from its gateway ID and no manifest tier.
- A turn that reaches the gateway before any model-list call fails once with 401. The next **Test** or model-list retry records bearer auth.

## Amendment: prefer bearer for gateway model lists (#2321, 2026-12-21)

A gateway can answer `x-api-key` with 200 and a wider catalog than the key can use, so a 401-only switch still listed models that failed turns with 401.

- For an `anthropic` account with a non-default base URL, a model-list call (`account.test` or a refresh) now sends `Authorization: Bearer` first.
- On a 401 it tries once with `x-api-key`. If that works, it clears `accounts.auth` so turns and Workers use `x-api-key`. If both fail, the first error stands.
- Whichever header succeeded is stored, so turns and Workers use the same credential as the model list. The default Anthropic base URL still never uses bearer.
