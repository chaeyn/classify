import type { ModelInfo } from "@chaeyn/classify-protocol";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { safeMessage } from "./classify.js";
import { errorSignal } from "./reduce.js";
import { liveReduce, type ModelEvent, type Wire } from "./reduce.js";
import { readSse } from "./sse.js";
import { buildRequest, WIRE_PATH, type BuiltRequest } from "./request.js";
import {
  Cancelled,
  ProviderError,
  isHttpAccount,
  type FetchLike,
  type HttpAccount,
  type Provider,
  type ProviderAccount,
  type ProviderCallOptions,
} from "./types.js";

export { WIRE_PATH };

const ANTHROPIC_VERSION = "2026-10-21";

const MODEL_CAP = 2000;

type Credential = Pick<HttpAccount, "apiKey" | "bearer">;

function credentialHeaders(wire: Wire, credential: Credential): Record<string, string> {
  if (wire !== "messages") return { authorization: `Bearer ${credential.apiKey}` };
  const key = credential.bearer === true ? { authorization: `Bearer ${credential.apiKey}` } : { "x-api-key": credential.apiKey };
  return { ...key, "anthropic-version": ANTHROPIC_VERSION };
}

export function streamHeaders(wire: Wire, credential: Credential): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "text/event-stream",
    ...credentialHeaders(wire, credential),
  };
}

export function redactSecret(text: string, secret: string): string {
  if (secret.length === 0 || !text.includes(secret)) return text;
  return text.split(secret).join("[redacted]");
}

export async function* streamWire(
  wire: Wire,
  request: Parameters<Provider["stream"]>[0],
  account: ProviderAccount,
  fetchImpl: FetchLike = fetch,
): AsyncGenerator<ModelEvent> {
  yield* streamBuilt(wire, request, httpAccount(wire, account), buildRequest(wire, request), fetchImpl);
}

export async function* streamBuilt(
  wire: Wire,
  request: Parameters<Provider["stream"]>[0],
  account: HttpAccount,
  built: BuiltRequest,
  fetchImpl: FetchLike = fetch,
  onResponse?: (headers: Headers) => void,
): AsyncGenerator<ModelEvent> {
  let response: Response;
  try {
    const headers = streamHeaders(wire, account);
    const key = request.cacheKey;
    if (wire === "responses" && account.plan === true && request.historyLength !== undefined && key !== undefined && /^[a-f0-9]{32}$/.test(key)) {
      headers["session-id"] = key;
    }
    response = await fetchImpl(joinUrl(account.baseUrl, built.path), {
      method: "POST",
      headers,
      body: JSON.stringify(built.body),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
  } catch (error) {
    if (isCancelled(error, request.signal)) throw new Cancelled();
    throw networkError(wire, error, account.apiKey);
  }
  onResponse?.(response.headers);
  if (!response.ok) throw await httpError(wire, response, account.apiKey);
  if (response.body === null) {
    throw new ProviderError(wire, "the provider returned an empty body", response.status, {}, null);
  }
  const live = liveReduce(wire);
  try {
    for await (const frame of readSse(response.body)) {
      const data = redactSecret(frame.data, account.apiKey);
      yield* live.push(data === frame.data ? frame : { event: frame.event, data });
    }
    yield* live.end();
  } catch (error) {
    if (error instanceof ProviderError || error instanceof Cancelled) throw error;
    if (isCancelled(error, request.signal)) throw new Cancelled();
    throw networkError(wire, error, account.apiKey);
  }
}

export async function listModels(account: HttpAccount, fetchImpl: FetchLike = fetch): Promise<ModelInfo[]> {
  const models: ModelInfo[] = [];
  let after: string | null = null;
  for (let page = 0; page < 20 && models.length < MODEL_CAP; page += 1) {
    const url = new URL(joinUrl(account.baseUrl, "/models"));
    if (account.wire === "messages") {
      url.searchParams.set("limit", "100");
      if (after !== null) url.searchParams.set("after_id", after);
    }
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: { accept: "application/json", ...credentialHeaders(account.wire, account) },
      });
    } catch (error) {
      if (error instanceof Cancelled) throw error;
      throw networkError(account.wire, error, account.apiKey);
    }
    if (!response.ok) throw await httpError(account.wire, response, account.apiKey);
    let body: unknown;
    try {
      body = JSON.parse(redactSecret(await response.text(), account.apiKey)) as unknown;
    } catch (error) {
      throw networkError(account.wire, error, account.apiKey);
    }
    const parsed = readModelPage(account.wire, body);
    for (const model of parsed.models) {
      if (models.length >= MODEL_CAP) break;
      models.push(model);
    }
    if (account.wire !== "messages" || parsed.next === null || parsed.next === after) break;
    after = parsed.next;
  }
  return models;
}

export function providerCall(wire: Wire, options: ProviderCallOptions | undefined): FetchLike {
  return options?.fetch ?? fetch;
}

function httpAccount(wire: Wire, account: ProviderAccount): HttpAccount {
  if (!isHttpAccount(account)) {
    throw new ProviderError(wire, "the agent wire has its own adapter", undefined, {}, null);
  }
  return account;
}

function readModelPage(wire: Wire, body: unknown): { models: ModelInfo[]; next: string | null } {
  if (!isPlainObject(body) || !Array.isArray(body.data)) {
    throw new ProviderError(wire, "the provider returned an unexpected model list", 200, {}, null);
  }
  const models: ModelInfo[] = [];
  for (const item of body.data) {
    if (!isPlainObject(item) || typeof item.id !== "string") continue;
    if (wire === "messages" && item.status === "retired") continue;
    if (wire === "messages" && Array.isArray(item.endpoints) && !item.endpoints.includes("messages")) continue;
    const id = item.id;
    if (id.length < 1 || id.length > 200) continue;
    const label = modelLabel(item.display_name, item.name);
    models.push({ id, label, efforts: [], contextWindow: null, images: false });
  }
  const next = body.has_more === true && typeof body.last_id === "string" && body.last_id.length > 0 ? body.last_id : null;
  return { models, next };
}

function modelLabel(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.length >= 1 && value.length <= 200)
      return value;
  }
  return null;
}

async function httpError(wire: Wire, response: Response, secret: string): Promise<ProviderError> {
  const text = await response.text().catch(() => "");
  const sliced = text.length > 64_000 ? text.slice(0, 64_000) : text;
  let body: unknown;
  try {
    body = JSON.parse(sliced) as unknown;
  } catch {
    body = null;
  }
  const redacted = redactValue(body, secret);
  const signal = errorSignal(response.status, {}, redacted);
  const message = safeMessage(redactSecret(signal.message ?? "", secret)) || `the provider rejected the request (${String(response.status)})`;
  return new ProviderError(wire, message, response.status, responseHeaders(response.headers, secret), redacted);
}

function networkError(wire: Wire, error: unknown, secret: string): ProviderError {
  const raw = error instanceof Error ? error.message : "the provider request failed";
  const message = error instanceof SyntaxError ? "the provider sent a malformed event" : safeMessage(redactSecret(raw, secret));
  return new ProviderError(wire, message || "the provider request failed", undefined, {}, null);
}

function responseHeaders(headers: Headers, secret: string): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    if (key === "authorization" || key === "x-api-key" || key === "cookie" || key === "set-cookie") return;
    out[key] = redactSecret(value, secret);
  });
  return out;
}

function redactValue(value: unknown, secret: string): unknown {
  if (typeof value === "string") return redactSecret(value, secret);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secret));
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = redactValue(item, secret);
  return out;
}

function isCancelled(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted === true) return true;
  return error instanceof Error && error.name === "AbortError";
}

export function joinUrl(base: string, path: string): string {
  const trimmed = base.endsWith("/") ? base.slice(0, -1) : base;
  return `${trimmed}${path}`;
}
