import { BOT_TURN_DESTINATION } from "./fixtures.js";

const TRUSTED_ORIGIN = new URL(BOT_TURN_DESTINATION).origin;

const ACCEPTED_BASE_URLS: Readonly<Record<"openai-compatible" | "anthropic", readonly string[]>> = {
  "openai-compatible": [BOT_TURN_DESTINATION],
  anthropic: [TRUSTED_ORIGIN, BOT_TURN_DESTINATION],
};

export interface EvalAccountShape {
  readonly provider: "openai-compatible";
  readonly wire: "chat-completions";
  readonly baseUrl: string;
  readonly bearer: true;
}

export function normalizeEvalAccount(provider: string, baseUrl: string | null): EvalAccountShape | null {
  if (baseUrl === null) return null;
  if (provider !== "openai-compatible" && provider !== "anthropic") return null;
  const normalized = baseUrl.replace(/\/+$/u, "");
  if (!ACCEPTED_BASE_URLS[provider].includes(normalized)) return null;
  return { provider: "openai-compatible", wire: "chat-completions", baseUrl: BOT_TURN_DESTINATION, bearer: true };
}
