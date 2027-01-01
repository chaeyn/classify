import { chatProvider } from "./chat.js";
import { messagesProvider } from "./messages.js";
import { responsesProvider } from "./responses.js";
import type { HttpAccount, Provider, Wire } from "./types.js";

export {   classifyResponses, safeMessage } from "./classify.js";
;
;
;
;
;
;
;
;
export { messagesProvider } from "./messages.js";
export { responsesProvider } from "./responses.js";
export { BotEndedTurn, Cancelled, ProviderError, endedByBot, isHttpAccount } from "./types.js";

export type {
  AgentAccount,
  AgentToolCall,
  AgentToolResult,
  ChatEngineName,
  ContentBlock,
  Failure,
  FailureAction,
  FailureClass,
  FetchLike,
  HttpAccount,
  ModelCatalog,
  ModelContent,
  ModelEvent,
  ModelRequest,
  ModelTool,
  OwnToolRequest,
  Provider,
  ProviderAccount,

  Stop,
  ToolCall,
  
} from "./types.js";

export const DEFAULT_BASE_URL = {
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta/openai",
  xai: "https://api.x.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
} as const;

const HTTP_WIRE = {
  anthropic: "messages",
  openai: "responses",
  google: "chat-completions",
  xai: "chat-completions",
  openrouter: "chat-completions",
  "openai-compatible": "chat-completions",
} as const satisfies Record<HttpAccount["provider"], Wire>;

export function wireForProvider(provider: string): Wire | undefined {
  return isHttpProvider(provider) ? HTTP_WIRE[provider] : undefined;
}

export function apiKeyProvider(provider: string): HttpAccount["provider"] | undefined {
  return isHttpProvider(provider) ? provider : undefined;
}

export function defaultBaseUrl(provider: string): string | undefined {
  if (provider === "anthropic" || provider === "openai" || provider === "google" || provider === "xai" || provider === "openrouter") {
    return DEFAULT_BASE_URL[provider];
  }
  return undefined;
}

export function providerFor(wire: Wire): Provider {
  if (wire === "messages") return messagesProvider;
  if (wire === "responses") return responsesProvider;
  return chatProvider;
}

function isHttpProvider(provider: string): provider is HttpAccount["provider"] {
  return Object.hasOwn(HTTP_WIRE, provider);
}
