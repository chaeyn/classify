import { describe, expect, it } from "vitest";
import { chatProvider } from "./chat.js";
import { DEFAULT_BASE_URL, messagesProvider, responsesProvider } from "./index.js";
import type { HttpAccount, ProviderAccount } from "./types.js";

const enabled = process.env.CLASSIFY_PROVIDER_CONTRACT === "1";

function account(provider: "anthropic" | "openai", apiKey: string): ProviderAccount {
  return {
    id: "contract",
    provider,
    wire: provider === "anthropic" ? "messages" : "responses",
    baseUrl: DEFAULT_BASE_URL[provider],
    apiKey,
  };
}

describe.skipIf(!enabled)("provider contract", () => {
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;

  it("has a key for at least one provider", () => {
    const keys = [
      anthropicKey,
      openaiKey,
      process.env.GEMINI_API_KEY,
      process.env.XAI_API_KEY,
      process.env.OPENROUTER_API_KEY,
      process.env.CLASSIFY_WIRE_OPENAI_COMPATIBLE_API_KEY,
    ];
    expect(keys.some((key) => key !== undefined)).toBe(true);
  });

  it.skipIf(anthropicKey === undefined)("anthropic lists models and streams a short reply", async () => {
    const key = anthropicKey ?? "";
    const loaded = account("anthropic", key);
    const models = (await messagesProvider.models(loaded)).models;
    expect(models.length).toBeGreaterThan(0);
    const model = process.env.CLASSIFY_WIRE_MODEL_ANTHROPIC ?? models[0]?.id ?? "claude-haiku-4-5";
    const events = [];
    for await (const event of messagesProvider.stream(
      { model, messages: [{ role: "user", text: "Reply with the single word ok." }], maxTokens: 16, signal: AbortSignal.timeout(20_000) },
      loaded,
    )) {
      events.push(event);
    }
    expect(events.some((event) => event.type === "done")).toBe(true);
    expect(JSON.stringify(events).includes(key)).toBe(false);
    expect(JSON.stringify(models).includes(key)).toBe(false);
  });

  it.skipIf(openaiKey === undefined)("openai lists models and streams a short reply", async () => {
    const key = openaiKey ?? "";
    const loaded = account("openai", key);
    const models = (await responsesProvider.models(loaded)).models;
    expect(models.length).toBeGreaterThan(0);
    const model = process.env.CLASSIFY_WIRE_MODEL_OPENAI ?? "gpt-5-mini";
    const events = [];
    for await (const event of responsesProvider.stream(
      { model, messages: [{ role: "user", text: "Reply with the single word ok." }], maxTokens: 16, signal: AbortSignal.timeout(20_000) },
      loaded,
    )) {
      events.push(event);
    }
    expect(events.some((event) => event.type === "done")).toBe(true);
    expect(JSON.stringify(events).includes(key)).toBe(false);
  });

  const chat = [
    ["google", "GEMINI_API_KEY", "CLASSIFY_WIRE_MODEL_GOOGLE", "gemini-2.5-flash", DEFAULT_BASE_URL.google],
    ["xai", "XAI_API_KEY", "CLASSIFY_WIRE_MODEL_XAI", "grok-3-mini", DEFAULT_BASE_URL.xai],
    ["openrouter", "OPENROUTER_API_KEY", "CLASSIFY_WIRE_MODEL_OPENROUTER", "openai/gpt-4o-mini", DEFAULT_BASE_URL.openrouter],
  ] as const;

  for (const [provider, keyEnv, modelEnv, fallback, baseUrl] of chat) {
    it.skipIf(process.env[keyEnv] === undefined)(`${provider} lists models and streams a short reply`, async () => {
      const key = process.env[keyEnv] ?? "";
      const loaded = chatAccount(provider, key, baseUrl);
      const models = (await chatProvider.models(loaded)).models;
      expect(models.length).toBeGreaterThan(0);
      const model = process.env[modelEnv] ?? fallback;
      const events = [];
      for await (const event of chatProvider.stream(
        { model, messages: [{ role: "user", text: "Reply with the single word ok." }], maxTokens: 16, signal: AbortSignal.timeout(20_000) },
        loaded,
      )) {
        events.push(event);
      }
      expect(events.some((event) => event.type === "done")).toBe(true);
      expect(JSON.stringify(events).includes(key)).toBe(false);
      expect(JSON.stringify(models).includes(key)).toBe(false);
    });
  }

  it.skipIf(process.env.CLASSIFY_WIRE_OPENAI_COMPATIBLE_API_KEY === undefined)("openai-compatible lists models and streams a short reply", async () => {
    const key = process.env.CLASSIFY_WIRE_OPENAI_COMPATIBLE_API_KEY ?? "";
    const baseUrl = process.env.CLASSIFY_WIRE_OPENAI_COMPATIBLE_BASE_URL ?? "";
    const model = process.env.CLASSIFY_WIRE_OPENAI_COMPATIBLE_MODEL ?? "";
    expect(baseUrl.length).toBeGreaterThan(0);
    expect(model.length).toBeGreaterThan(0);
    const loaded = chatAccount("openai-compatible", key, baseUrl);
    const models = (await chatProvider.models(loaded)).models;
    expect(models.length).toBeGreaterThan(0);
    const events = [];
    for await (const event of chatProvider.stream(
      { model, messages: [{ role: "user", text: "Reply with the single word ok." }], maxTokens: 16, signal: AbortSignal.timeout(20_000) },
      loaded,
    )) {
      events.push(event);
    }
    expect(events.some((event) => event.type === "done")).toBe(true);
    expect(JSON.stringify(events).includes(key)).toBe(false);
  });
});

function chatAccount(provider: HttpAccount["provider"], apiKey: string, baseUrl: string): HttpAccount {
  return { id: "contract", provider, wire: "chat-completions", baseUrl, apiKey };
}
