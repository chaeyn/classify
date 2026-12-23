import type { WebSearchProviderName } from "@chaeyn/classify-protocol";
import type { FetchLike } from "../providers/types.js";
import { MethodError } from "../protocol/errors.js";
import { callProvider } from "./call.js";
import type { SearchCredential } from "./providers.js";

const MESSAGE_MAX = 300;

export async function checkProvider(provider: WebSearchProviderName, credential: SearchCredential, fetchImpl: FetchLike): Promise<void> {
  const reply = await callProvider(provider, { query: "weather", count: 1, recency: null, site: null }, credential, fetchImpl);
  if (reply.ok) return;
  if (reply.failure === "cancelled") throw new MethodError("unavailable", "the check was cancelled");
  const secret = credential.kind === "key" ? credential.apiKey : credential.token;
  const message = (secret === null ? reply.message : reply.message.split(secret).join("••••")).slice(0, MESSAGE_MAX);
  throw new MethodError("invalid_params", `${provider} check failed: ${message}. Nothing was saved.`);
}
