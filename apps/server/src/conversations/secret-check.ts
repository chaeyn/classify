import type { SecretCheck } from "@chaeyn/classify-protocol";
import { Cancelled, defaultBaseUrl, providerFor, wireForProvider, type FetchLike } from "../providers/index.js";
import { MethodError } from "../protocol/errors.js";
import { checkProvider } from "../websearch/check.js";

const SEARCH_CHECKS = { "exa-key": "exa", "brave-key": "brave", "tavily-key": "tavily" } as const;

const CHECK_PROVIDERS: Readonly<Record<Exclude<SecretCheck, keyof typeof SEARCH_CHECKS>, string>> = {
  "anthropic-key": "anthropic",
  "openai-key": "openai",
  "google-key": "google",
  "xai-key": "xai",
  "openrouter-key": "openrouter",
};

const MESSAGE_MAX = 300;

export async function runSecretCheck(kind: SecretCheck, value: string, fetchImpl: FetchLike): Promise<void> {
  if (kind === "exa-key" || kind === "brave-key" || kind === "tavily-key") {
    await checkProvider(SEARCH_CHECKS[kind], { kind: "key", apiKey: value }, fetchImpl);
    return;
  }
  const providerName = CHECK_PROVIDERS[kind];
  const wire = wireForProvider(providerName);
  const baseUrl = defaultBaseUrl(providerName);
  if (wire === undefined || baseUrl === undefined) throw new MethodError("unavailable", `no check for ${kind}`);
  const provider = providerFor(wire);
  try {
    await provider.models({ id: `check-${kind}`, provider: providerName as never, wire, baseUrl, apiKey: value }, { fetch: fetchImpl });
  } catch (error) {
    if (error instanceof Cancelled) throw new MethodError("unavailable", "the check was cancelled");
    const failure = provider.classify(error);
    const message = failure.message.split(value).join("••••").replace(/\s+/g, " ").trim().slice(0, MESSAGE_MAX);
    throw new MethodError("invalid_params", `${kind} check failed: ${message.length > 0 ? message : "the key was refused"}. Nothing was saved.`);
  }
}
