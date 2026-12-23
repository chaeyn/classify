import type { WebSearchProviderName } from "@chaeyn/classify-protocol";
import type { FetchLike } from "../providers/types.js";
import { PROVIDERS, type FailureKind, type SearchAnswer, type SearchCredential, type SearchQuery } from "./providers.js";

const SEARCH_TIMEOUT_MS = 20_000;

type ProviderReply =
  | { readonly ok: true; readonly answer: SearchAnswer }
  | { readonly ok: false; readonly failure: FailureKind | "unreachable" | "cancelled"; readonly message: string };

const FAILURE_TEXT: Readonly<Record<FailureKind, string>> = {
  quota: "out of quota or rate-limited",
  key: "the key was refused",
  format: "the JSON format is off; add json to search.formats in its settings.yml",
  failed: "the search failed",
};

export async function callProvider(
  provider: WebSearchProviderName,
  query: SearchQuery,
  credential: SearchCredential,
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<ProviderReply> {
  const spec = PROVIDERS[provider];
  const request = spec.request(query, credential);
  const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(request.url, { ...request.init, signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]) });
  } catch {
    if (signal?.aborted === true) return { ok: false, failure: "cancelled", message: "cancelled" };
    return { ok: false, failure: "unreachable", message: timeout.aborted ? "no answer in time" : "could not be reached" };
  }
  const body = await response.text().catch(() => "");
  if (!response.ok) {
    const failure = spec.failure(response.status, body);
    return { ok: false, failure, message: `${FAILURE_TEXT[failure]} (HTTP ${String(response.status)})` };
  }
  try {
    return { ok: true, answer: spec.parse(JSON.parse(body) as unknown) };
  } catch {
    return { ok: false, failure: "failed", message: "the answer was not JSON" };
  }
}
