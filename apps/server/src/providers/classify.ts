import { isPlainObject } from "@chaeyn/classify-protocol";
import { errorSignal, type ErrorSignal, type Stop } from "./reduce.js";
import { Cancelled, ProviderError, type Failure, type FailureAction, type FailureClass } from "./types.js";

const ACTION: Record<Failure, FailureAction> = {
  rate_limit: "retry",
  overload: "retry",
  network: "retry",
  auth: "skip",
  quota: "skip",
  model_not_found: "skip",
  context_too_long: "compact",
  refusal: "stop",
  invalid_request: "stop",
  cancelled: "stop",
};

const STOPS: readonly Stop[] = ["end", "tool_use", "max_tokens", "refusal", "context_window", "content_filter", "error"];

function isStop(value: string): value is Stop {
  return (STOPS as readonly string[]).includes(value);
}

export function classifyMessages(error: unknown): FailureClass {
  const early = classifyStop(error);
  if (early !== undefined) return early;
  const signal = readSignal(error);
  if (signal === undefined) return network(error);
  return classifyMessagesSignal(signal);
}

const SHARING = {
  subscription_sharing_usage_limit_exceeded: { failure: "quota", action: "skip", skip: "ten-minutes" },
  subscription_sharing_workplace_individual_usage_limit_exceeded: { failure: "quota", action: "skip", skip: "ten-minutes" },
  subscription_sharing_user_not_eligible: { failure: "quota", action: "skip", skip: "until-fixed" },
  subscription_sharing_invalid_user: { failure: "auth", action: "skip", skip: "until-fixed" },
  chatpass_v2_scope_not_authorized: { failure: "auth", action: "skip", skip: "until-fixed" },
  chatpass_v2_invalid_authorization_context: { failure: "auth", action: "skip", skip: "until-fixed" },
  subscription_sharing_unsupported_capability: { failure: "invalid_request", action: "skip", skip: "none" },
  subscription_sharing_route_not_supported: { failure: "invalid_request", action: "skip", skip: "none" },
  subscription_sharing_usage_unavailable: { failure: "overload", action: "retry" },
  subscription_sharing_user_unavailable: { failure: "overload", action: "retry" },
} as const;

type SharingCode = keyof typeof SHARING;

const SHARING_PARAM: ReadonlySet<SharingCode> = new Set([
  "subscription_sharing_unsupported_capability",
  "subscription_sharing_route_not_supported",
]);

function isSharingCode(value: string): value is SharingCode {
  return Object.hasOwn(SHARING, value);
}

export function classifyResponses(error: unknown): FailureClass {
  const early = classifyStop(error);
  if (early !== undefined) return early;
  const sharing = classifySharing(error);
  if (sharing !== undefined) return sharing;
  const signal = readSignal(error);
  if (signal === undefined) return network(error);
  return classifyResponsesSignal(signal);
}

export function classifyChatCompletions(error: unknown): FailureClass {
  const early = classifyStop(error);
  if (early !== undefined) return early;
  const signal = readSignal(error);
  if (signal === undefined) return network(error);
  if (hasApiKeyInvalid(error)) return result("auth", signal.message || "the API key was rejected", retryOf(signal));
  return classifyChatSignal(signal);
}

function classifyChatSignal(signal: ErrorSignal): FailureClass {
  const message = signal.message ?? "";
  const retryAfter = retryOf(signal);
  if (signal.type === "content_policy_violation") return result("refusal", message || "the provider refused the request", null);
  if (
    signal.code === "context_length_exceeded" ||
    signal.type === "context_length_exceeded" ||
    /context (window|length)|maximum context|input token count exceeds|prompt is too long|too many tokens/i.test(message)
  ) {
    return result("context_too_long", message || "the context is too long", null);
  }
  if (signal.status === 402 || signal.type === "payment_required" || signal.type === "insufficient_quota" || isQuotaCode(signal.code)) {
    return result("quota", message || "the account is out of quota", retryAfter);
  }
  if (signal.status === 404 || signal.type === "not_found" || signal.code === "model_not_found") {
    return result("model_not_found", message || "the model was not found", retryAfter);
  }
  if (
    signal.status === 401 ||
    signal.status === 403 ||
    signal.type === "authentication" ||
    /api key not valid|invalid api key|incorrect api key|api key was reported as leaked/i.test(message)
  ) {
    return result("auth", message || "the API key was rejected", retryAfter);
  }
  if (signal.type === "provider_overloaded" || signal.type === "UNAVAILABLE" || signal.status === 529 || signal.status >= 500) {
    return result("overload", message || "the provider is overloaded", retryAfter);
  }
  if (signal.status === 429 || signal.type === "rate_limit_exceeded" || signal.type === "RESOURCE_EXHAUSTED" || signal.code === "RESOURCE_EXHAUSTED") {
    return result("rate_limit", message || "the provider rate limit was reached", retryAfter);
  }
  if (signal.status === 400 || signal.type === "INVALID_ARGUMENT" || signal.type === "invalid_request_error") {
    return result("invalid_request", message || "the provider rejected the request", retryAfter);
  }
  return result("network", message || "the provider request failed", retryAfter);
}

function hasApiKeyInvalid(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => hasApiKeyInvalid(item, depth + 1));
  if (!isPlainObject(value)) return false;
  if (value["reason"] === "API_KEY_INVALID") return true;
  return Object.values(value).some((item) => hasApiKeyInvalid(item, depth + 1));
}

function classifyStop(error: unknown): FailureClass | undefined {
  if (error instanceof Cancelled || (error instanceof Error && error.name === "AbortError")) {
    return result("cancelled", "cancelled", null);
  }
  const stop = readStop(error);
  if (stop === undefined || stop === "error") return undefined;
  if (stop === "refusal" || stop === "content_filter") {
    return result("refusal", messageOf(error) || "the provider refused the request", null);
  }
  if (stop === "context_window") {
    return result("context_too_long", messageOf(error) || "the context is too long", null);
  }
  throw new Error(`classify does not apply to a ${stop} stop`);
}

function classifyMessagesSignal(signal: ErrorSignal): FailureClass {
  const message = signal.message ?? "";
  const retryAfter = retryOf(signal);
  if (isQuotaCode(signal.code) || signal.type === "billing_error" || signal.status === 402) {
    return result("quota", message || "the account is out of quota", retryAfter);
  }
  if (signal.status === 400 && /usage limits|spend limit|credit balance/i.test(message)) {
    return result("quota", message, retryAfter);
  }
  if (message.trim().toLowerCase().startsWith("prompt is too long")) {
    return result("context_too_long", message, null);
  }
  if (signal.type === "authentication_error" || signal.code === "invalid_api_key" || signal.status === 401) {
    return result("auth", message || "the API key was rejected", retryAfter);
  }
  if (signal.type === "not_found_error" || signal.code === "model_not_found" || signal.status === 404) {
    return result("model_not_found", message || "the model was not found", retryAfter);
  }
  if (signal.type === "overloaded_error" || signal.status === 529 || signal.status === 503 || signal.status >= 500) {
    return result("overload", message || "the provider is overloaded", retryAfter);
  }
  if (signal.type === "rate_limit_error" || signal.status === 429) {
    return result("rate_limit", message || "the provider rate limit was reached", retryAfter);
  }
  if (signal.status === 403) return result("auth", message || "the API key was rejected", retryAfter);
  if (signal.status === 400 || signal.type === "invalid_request_error") {
    return result("invalid_request", message || "the provider rejected the request", retryAfter);
  }
  return result("network", message || "the provider request failed", retryAfter);
}

function classifyResponsesSignal(signal: ErrorSignal): FailureClass {
  const message = signal.message ?? "";
  const retryAfter = retryOf(signal);
  if (signal.type === "insufficient_quota" || isQuotaCode(signal.code) || signal.status === 402) {
    return result("quota", message || "the account is out of quota", retryAfter);
  }
  if (signal.code === "context_length_exceeded" || /context window|context length|maximum context|prompt is too long/i.test(message)) {
    return result("context_too_long", message, null);
  }
  if (signal.code === "model_not_found" || signal.status === 404 || signal.type === "not_found_error") {
    return result("model_not_found", message || "the model was not found", retryAfter);
  }
  if (signal.code === "invalid_api_key" || signal.type === "authentication_error" || signal.status === 401) {
    return result("auth", message || "the API key was rejected", retryAfter);
  }
  if (
    signal.type === "service_unavailable_error" ||
    signal.type === "overloaded_error" ||
    signal.type === "server_error" ||
    signal.code === "server_is_overloaded" ||
    signal.status === 503 ||
    signal.status >= 500
  ) {
    return result("overload", message || "the provider is overloaded", retryAfter);
  }
  if (signal.type === "rate_limit_error" || signal.code === "slow_down" || signal.status === 429) {
    return result("rate_limit", message || "the provider rate limit was reached", retryAfter);
  }
  if (signal.status === 403) return result("auth", message || "the API key was rejected", retryAfter);
  if (signal.status === 400 || signal.type === "invalid_request_error") {
    return result("invalid_request", message || "the provider rejected the request", retryAfter);
  }
  return result("network", message || "the provider request failed", retryAfter);
}

function classifySharing(error: unknown): FailureClass | undefined {
  const code = sharingCode(error);
  if (code === undefined) return undefined;
  const row = SHARING[code];
  const signal = readSignal(error);
  const base = signal?.message ?? messageOf(error);
  const param = SHARING_PARAM.has(code) ? sharingParam(error) : undefined;
  const message = param === undefined || param.length === 0 ? base : base.length === 0 ? param : `${base} (${param})`;
  return {
    failure: row.failure,
    action: row.action,
    retryAfterSeconds: null,
    message: safeMessage(message) || row.action,
    ...("skip" in row ? { skip: row.skip } : {}),
  };
}

function sharingCode(value: unknown, depth = 0): SharingCode | undefined {
  if (depth > 5) return undefined;
  if (value instanceof ProviderError) return sharingCode(value.body, depth + 1);
  if (!isPlainObject(value)) return undefined;
  if (typeof value.code === "string" && isSharingCode(value.code)) return value.code;
  if (typeof value.type === "string" && isSharingCode(value.type)) return value.type;
  for (const key of ["error", "response", "body"] as const) {
    if (!(key in value)) continue;
    const found = sharingCode(value[key], depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function sharingParam(value: unknown, depth = 0): string | undefined {
  if (depth > 5) return undefined;
  if (value instanceof ProviderError) return sharingParam(value.body, depth + 1);
  if (!isPlainObject(value)) return undefined;
  if (typeof value.param === "string") return value.param;
  for (const key of ["error", "response", "body"] as const) {
    if (!(key in value)) continue;
    const found = sharingParam(value[key], depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function isQuotaCode(code: string | undefined): boolean {
  if (code === undefined) return false;
  return code === "enforced_spend_limit_reached" || code === "credit_balance_exhausted" || code.endsWith("spend_limit_exceeded");
}

function readSignal(error: unknown): ErrorSignal | undefined {
  if (error instanceof ProviderError) {
    return errorSignal(error.status ?? 0, { ...error.headers }, error.body);
  }
  if (!isPlainObject(error)) return undefined;
  if (typeof error.status === "number") {
    return errorSignal(error.status, headerRecord(error.headers), "body" in error ? error.body : undefined);
  }
  if ("error" in error && error.error !== undefined) {
    return errorSignal(0, {}, { error: error.error });
  }
  if (typeof error.type === "string" || typeof error.code === "string") {
    return errorSignal(0, {}, error);
  }
  return undefined;
}

function readStop(error: unknown): Stop | undefined {
  if (!isPlainObject(error)) return undefined;
  const stop = error.stop;
  if (typeof stop !== "string" || !isStop(stop)) return undefined;
  return stop;
}

function messageOf(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  if (!isPlainObject(error)) return "";
  if (typeof error.message === "string") return error.message;
  if (isPlainObject(error.error) && typeof error.error.message === "string") return error.error.message;
  return "";
}

function headerRecord(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) return {};
  const headers: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") headers[key.toLowerCase()] = item;
  }
  return headers;
}

function retryOf(signal: ErrorSignal): number | null {
  const seconds = signal.retryAfterSeconds;
  return seconds !== undefined && Number.isFinite(seconds) ? seconds : null;
}

function network(error: unknown): FailureClass {
  const message = error instanceof Error ? error.message : "the provider request failed";
  return result("network", message, null);
}

function result(failure: Failure, message: string, retryAfterSeconds: number | null): FailureClass {
  return {
    failure,
    action: ACTION[failure],
    retryAfterSeconds,
    message: safeMessage(message) || ACTION[failure],
  };
}

export function safeMessage(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const redacted = line
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted]")
    .replace(/"refresh_token"\s*:\s*"(?:\\.|[^"\\])*"/g, "\"refresh_token\":\"[redacted]\"");
  if (redacted.length <= 500) return redacted;
  return `${redacted.slice(0, 500)}…`;
}
