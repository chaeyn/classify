import type { ModelInfo } from "@chaeyn/classify-protocol";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { classifyResponses } from "./classify.js";
import { joinUrl, listModels, providerCall, redactSecret, streamBuilt, streamWire } from "./http.js";
import { buildResponsesRequest, type BuiltRequest } from "./request.js";
import { planUsageFromHeaders } from "./usage.js";
import { ProviderError, isHttpAccount, type FetchLike, type HttpAccount, type ModelCatalog, type ModelRequest, type Provider, type ProviderAccount } from "./types.js";

const PLAN_OMIT = new Set([
  "background",
  "conversation",
  "max_output_tokens",
  "max_tool_calls",
  "metadata",
  "moderation",
  "multi_agent",
  "prompt",
  "prompt_cache_retention",
  "safety_identifier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
  "previous_response_id",
]);

const PLAN_BUILTIN: readonly ModelInfo[] = [
  { id: "gpt-6.2-sol", label: null, efforts: [], contextWindow: null, images: false },
  { id: "gpt-6.1-sol", label: null, efforts: [], contextWindow: null, images: false },
];

export function buildPlanRequest(request: ModelRequest): BuiltRequest {
  const built = buildResponsesRequest(request, "plan");
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(built.body)) {
    if (!PLAN_OMIT.has(key)) body[key] = value;
  }
  return { path: built.path, body };
}

async function listPlanModels(account: HttpAccount, fetchImpl: FetchLike = fetch): Promise<ModelCatalog> {
  try {
    const response = await fetchImpl(joinUrl(account.baseUrl, "/models"), {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${account.apiKey}` },
    });
    if (!response.ok) return { models: PLAN_BUILTIN, builtIn: true };
    const text = redactSecret(await response.text(), account.apiKey);
    const body = JSON.parse(text) as unknown;
    if (!isPlainObject(body)) return { models: PLAN_BUILTIN, builtIn: true };
    const models = Array.isArray(body.models) ? planEntries(body.models, account.apiKey) : Array.isArray(body.data) ? dataEntries(body.data) : [];
    if (models.length === 0) return { models: PLAN_BUILTIN, builtIn: true };
    return { models, builtIn: false };
  } catch {
    return { models: PLAN_BUILTIN, builtIn: true };
  }
}

function planEntries(items: readonly unknown[], token: string): ModelInfo[] {
  const models: ModelInfo[] = [];
  for (const item of items) {
    if (!isPlainObject(item) || item.visibility !== "list") continue;
    const slug = item.slug;
    if (typeof slug !== "string" || slug.length < 1 || slug.length > 200) continue;
    const display = item.display_name;
    const shown = typeof display === "string" ? redactSecret(display, token) : "";
    const label = shown.length >= 1 && shown.length <= 200 ? shown : null;
    models.push({ id: slug, label, efforts: planEfforts(item.supported_reasoning_levels), contextWindow: null, images: false });
  }
  return models;
}

function planEfforts(levels: unknown): string[] {
  if (!Array.isArray(levels)) return [];
  const efforts: string[] = [];
  for (const level of levels) {
    const effort = isPlainObject(level) ? level.effort : null;
    if (typeof effort === "string" && effort.length > 0 && !efforts.includes(effort)) efforts.push(effort);
  }
  return efforts;
}

function dataEntries(items: readonly unknown[]): ModelInfo[] {
  const models: ModelInfo[] = [];
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    const id = item.id;
    if (typeof id !== "string" || id.length < 1 || id.length > 200) continue;
    models.push({ id, label: null, efforts: [], contextWindow: null, images: false });
  }
  return models;
}

export const responsesProvider: Provider = {
  wire: "responses",
  models: async (account, options) => {
    const http = requireHttp(account);
    const fetchImpl = providerCall("responses", options);
    if (http.plan === true) return listPlanModels(http, fetchImpl);
    return { models: await listModels(http, fetchImpl), builtIn: false };
  },
  stream: (request, account, options) => {
    const http = requireHttp(account);
    const fetchImpl = providerCall("responses", options);
    if (http.plan === true) {
      return streamBuilt("responses", request, http, buildPlanRequest(request), fetchImpl, (headers) => {
        const windows = planUsageFromHeaders(headers, new Date());
        if (windows.length > 0) options?.onUsage?.(windows);
      });
    }
    return streamWire("responses", request, http, fetchImpl);
  },
  classify: classifyResponses,
};

function requireHttp(account: ProviderAccount): HttpAccount {
  if (!isHttpAccount(account)) {
    throw new ProviderError("responses", "the agent wire has its own adapter", undefined, {}, null);
  }
  return account;
}
