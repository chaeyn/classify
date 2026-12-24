import { streamHeaders, WIRE_PATH } from "../../src/providers/http.ts";
import type { ToolCall, Wire } from "./wires.ts";

export type ProviderId = "anthropic" | "openai" | "google" | "xai" | "openrouter" | "openai-compatible";

export type Provider = {
  readonly id: ProviderId;
  readonly wire: Wire;
  readonly baseUrl: string;
  readonly keyEnv: string;
  readonly defaultModel: string;
  readonly docs: string;
};

export const PROVIDERS: readonly Provider[] = [
  {
    id: "anthropic",
    wire: "messages",
    baseUrl: "https://api.anthropic.com/v1",
    keyEnv: "ANTHROPIC_API_KEY",
    defaultModel: "claude-haiku-4-5",
    docs: "https://docs.anthropic.com/en/docs/build-with-claude/streaming",
  },
  {
    id: "openai",
    wire: "responses",
    baseUrl: "https://api.openai.com/v1",
    keyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-5-mini",
    docs: "https://platform.openai.com/docs/api-reference/responses-streaming",
  },
  {
    id: "google",
    wire: "chat-completions",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyEnv: "GEMINI_API_KEY",
    defaultModel: "gemini-2.5-flash",
    docs: "https://ai.google.dev/gemini-api/docs/openai",
  },
  {
    id: "xai",
    wire: "chat-completions",
    baseUrl: "https://api.x.ai/v1",
    keyEnv: "XAI_API_KEY",
    defaultModel: "grok-3-mini",
    docs: "https://docs.x.ai/docs/guides/function-calling",
  },
  {
    id: "openrouter",
    wire: "chat-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    keyEnv: "OPENROUTER_API_KEY",
    defaultModel: "openai/gpt-4o-mini",
    docs: "https://openrouter.ai/docs/api-reference/streaming",
  },
  {
    id: "openai-compatible",
    wire: "chat-completions",
    baseUrl: process.env["CLASSIFY_WIRE_OPENAI_COMPATIBLE_BASE_URL"] ?? "",
    keyEnv: "CLASSIFY_WIRE_OPENAI_COMPATIBLE_API_KEY",
    defaultModel: process.env["CLASSIFY_WIRE_OPENAI_COMPATIBLE_MODEL"] ?? "",
    docs: "https://platform.openai.com/docs/api-reference/chat-streaming",
  },
];

export const TOOL = {
  name: "get_weather",
  description: "Current weather for a city.",
  parameters: {
    type: "object",
    properties: { city: { type: "string", description: "City name" } },
    required: ["city"],
    additionalProperties: false,
  },
} as const;

export const SYSTEM = "You are a test assistant. Use the get_weather tool when asked about weather. Answer in one short sentence.";
export const PROMPT = "Say 'checking' and then call get_weather for Testville.";
export const TOOL_RESULT = '{"city":"Testville","sky":"clear","celsius":21}';

export type FollowUp = { readonly text: string; readonly call: ToolCall; readonly output?: readonly unknown[] };

export function requestBody(wire: Wire, model: string, followUp?: FollowUp): Record<string, unknown> {
  switch (wire) {
    case "messages":
      return {
        model,
        max_tokens: 512,
        stream: true,
        system: SYSTEM,
        tools: [{ name: TOOL.name, description: TOOL.description, input_schema: TOOL.parameters }],
        messages: [
          { role: "user", content: PROMPT },
          ...(followUp
            ? [
                {
                  role: "assistant",
                  content: [
                    ...(followUp.text ? [{ type: "text", text: followUp.text }] : []),
                    {
                      type: "tool_use",
                      id: followUp.call.id,
                      name: followUp.call.name,
                      input: JSON.parse(followUp.call.arguments) as unknown,
                    },
                  ],
                },
                { role: "user", content: [{ type: "tool_result", tool_use_id: followUp.call.id, content: TOOL_RESULT }] },
              ]
            : []),
        ],
      };
    case "responses":
      return {
        model,
        stream: true,
        store: false,
        include: ["reasoning.encrypted_content"],
        instructions: SYSTEM,
        tools: [{ type: "function", strict: true, ...TOOL }],
        input: [
          { role: "user", content: PROMPT },
          ...(followUp
            ? [...(followUp.output ?? []), { type: "function_call_output", call_id: followUp.call.id, output: TOOL_RESULT }]
            : []),
        ],
      };
    case "chat-completions":
      return {
        model,
        stream: true,
        stream_options: { include_usage: true },
        tools: [{ type: "function", function: TOOL }],
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: PROMPT },
          ...(followUp
            ? [
                {
                  role: "assistant",
                  content: followUp.text || null,
                  tool_calls: [
                    {
                      ...followUp.call.extra,
                      id: followUp.call.id,
                      type: "function",
                      function: { name: followUp.call.name, arguments: followUp.call.arguments },
                    },
                  ],
                },
                { role: "tool", tool_call_id: followUp.call.id, content: TOOL_RESULT },
              ]
            : []),
        ],
      };
  }
}

export function requestHeaders(wire: Wire, key: string): Record<string, string> {
  return streamHeaders(wire, { apiKey: key });
}

export const PATH: Record<Wire, string> = WIRE_PATH;
