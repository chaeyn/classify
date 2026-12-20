import { safeMessage } from "../classify.js";
import { resetFromEpochSeconds } from "../usage.js";
import { Cancelled, type Failure, type FailureAction, type FailureClass } from "../types.js";
import { AgentError, McpStartError, isStepLimitStop, isStepLimitText, stepLimitMessage } from "./error.js";
import { apiStatusOf } from "./api-status.js";
import { RpcError, field } from "./jsonrpc.js";
import { claudeLimitFromRateLimit, claudeLimitMessage, isClaudeLimitText, type ClaudeLimit } from "./usage.js";
import { acpEngineEntry } from "../../engines/acp-engines.js";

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

export const AUTH_REQUIRED = -32000;

const PLAN_LIMIT = /usage limit|quota exceeded|out of credits|exhausted your quota/i;
const THIRD_PARTY_QUOTA = /third-party quota reached/i;
const RESET_IN = /resets in\s+(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?/i;

const STOPS = ["end", "tool_use", "max_tokens", "refusal", "context_window", "content_filter", "error"] as const;
type Stop = (typeof STOPS)[number];

export function classifyAgent(error: unknown): FailureClass {
  if (error instanceof Cancelled || (error instanceof Error && error.name === "AbortError")) {
    return failure("cancelled", "cancelled", null);
  }
  if (error instanceof McpStartError) {
    return { failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: error.message, skip: "none" };
  }
  const stop = readStop(error);
  if (stop === "end" || stop === "tool_use" || stop === "max_tokens") {
    throw new Error(`classify does not apply to a ${stop} stop`);
  }
  if (stop === "refusal" || stop === "content_filter") {
    return failure("refusal", textOf(error) || "the provider refused the request", null);
  }
  if (stop === "context_window") {
    return failure("context_too_long", textOf(error) || "the context is too long", null);
  }
  const message = textOf(error);
  if (isStepLimitAgentError(error, message)) {
    const label = acpEngineEntry(engineOf(error))?.label ?? "Antigravity";
    return {
      failure: "invalid_request",
      action: "skip",
      retryAfterSeconds: null,
      message: stepLimitMessage(label),
      skip: "none",
    };
  }
  const byStatus = apiStatusFailure(error, message);
  if (byStatus !== null) return byStatus;
  if (isAgentAuthError(error)) {
    return {
      failure: "auth",
      action: "skip",
      retryAfterSeconds: null,
      message: shown(message) || `sign in to ${acpEngineEntry(engineOf(error))?.label ?? "Claude Code"}`,
      skip: "until-fixed",
    };
  }
  if (/prompt is too long|context window|context length/i.test(message)) {
    return failure("context_too_long", message, null);
  }
  const now = new Date();
  const thirdParty = thirdPartyQuotaFailure(message, now);
  if (thirdParty !== null) return thirdParty;
  const rateLimit = field(dataOf(error), "rateLimit");
  const rejected = claudeLimitFromRateLimit(rateLimit, now);
  if (rejected !== null) return claudeLimitFailure(rejected, now);
  if (isClaudeLimitText(message) || PLAN_LIMIT.test(message)) {
    if (engineOf(error) !== "claude") return { failure: "quota", action: "skip", retryAfterSeconds: null, message: shown(message), skip: "ten-minutes" };
    return claudeLimitFailure({ resetsAt: rateLimitReset(rateLimit, now) }, now);
  }
  if (/rate limit/i.test(message)) return failure("rate_limit", message, null);
  if (/overloaded|unavailable/i.test(message)) return failure("overload", message, null);
  if (/model not found|unknown model/i.test(message)) return failure("model_not_found", message, null);
  const code = codeOf(error);
  if (code === -32602 || code === -32600 || /invalid params|invalid request/i.test(message)) {
    return failure("invalid_request", message, null);
  }
  return failure("network", message || "the agent request failed", null);
}

function thirdPartyQuotaFailure(message: string, now: Date): FailureClass | null {
  if (!THIRD_PARTY_QUOTA.test(message)) return null;
  const match = RESET_IN.exec(message);
  const wait = match === null ? null : durationMs(match[1], match[2], match[3], match[4]);
  const until = wait === null ? null : new Date(now.getTime() + wait).toISOString();
  return {
    failure: "quota",
    action: "skip",
    retryAfterSeconds: null,
    message: shown(message),
    skip: "ten-minutes",
    ...(until === null ? {} : { until }),
  };
}

function durationMs(days: string | undefined, hours: string | undefined, minutes: string | undefined, seconds: string | undefined): number | null {
  if (days === undefined && hours === undefined && minutes === undefined && seconds === undefined) return null;
  const ms = (Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0)) * 1000;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function isStepLimitAgentError(error: unknown, message: string): boolean {
  if (!(error instanceof AgentError)) return false;
  if (error.stopReason !== null && isStepLimitStop(error.stopReason)) return true;
  return error.engine !== null && acpEngineEntry(error.engine)?.continueOnStepLimit === true && isStepLimitText(message);
}

function apiStatusFailure(error: unknown, message: string): FailureClass | null {
  const status = apiStatusOf(error);
  if (status === null) return null;
  if (status === 401 || status === 403) {
    return { failure: "auth", action: "skip", retryAfterSeconds: null, message: shown(message) || "the API key was rejected", skip: "until-fixed" };
  }
  if (status === 429) return failure("rate_limit", message, null);
  if (status === 529 || status === 503 || status === 502 || status === 500) return failure("overload", message, null);
  if (status === 404) return failure("model_not_found", message, null);
  if (status === 413 || /prompt is too long|context/i.test(message)) return failure("context_too_long", message, null);
  if (status === 400 || status === 422) return failure("invalid_request", message, null);
  return null;
}

export function isAgentAuthError(error: unknown): boolean {
  return codeOf(error) === AUTH_REQUIRED || /authentication required|sign in|not authenticated/i.test(textOf(error));
}

export function claudeLimitFailure(limit: ClaudeLimit, now: Date): FailureClass {
  const base: FailureClass = { failure: "quota", action: "skip", retryAfterSeconds: null, message: claudeLimitMessage(limit), skip: "ten-minutes" };
  return limit.resetsAt === null || Date.parse(limit.resetsAt) <= now.getTime() ? base : { ...base, until: limit.resetsAt };
}

function rateLimitReset(info: unknown, now: Date): string | null {
  const reset = field(info, "resetsAt");
  return typeof reset === "number" ? resetFromEpochSeconds(reset, now) : null;
}

function dataOf(error: unknown): unknown {
  if (error instanceof AgentError || error instanceof RpcError) return error.data;
  return undefined;
}

function engineOf(error: unknown): string {
  return error instanceof AgentError ? (error.engine ?? "claude") : "claude";
}

function codeOf(error: unknown): number | null {
  if (error instanceof AgentError || error instanceof RpcError) return error.code;
  return null;
}

function readStop(error: unknown): Stop | undefined {
  if (!isRecord(error)) return undefined;
  const stop = error["stop"];
  if (typeof stop !== "string") return undefined;
  return isStop(stop) ? stop : undefined;
}

function isStop(value: string): value is Stop {
  return STOPS.some((item) => item === value);
}

function textOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (!isRecord(error)) return "";
  const message = error["message"];
  return typeof message === "string" ? message : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shown(message: string): string {
  return safeMessage(message).replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]");
}

function failure(kind: Failure, message: string, retryAfterSeconds: number | null): FailureClass {
  return {
    failure: kind,
    action: ACTION[kind],
    retryAfterSeconds,
    message: shown(message) || ACTION[kind],
  };
}
