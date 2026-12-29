import { describe, expect, it } from "vitest";
import { decorateModel } from "./catalog.js";

function imagesOf(id: string): boolean {
  return decorateModel({ id, label: null, efforts: [], contextWindow: null }).images;
}

describe("decorateModel", () => {
  it("treats unknown model families as text-only", () => {
    for (const id of [
      "deepseek/deepseek-v4.1-flash-santa",
      "muse-glimmer-1.5",
      "o3-mini",
      "o1",
    ]) {
      expect(imagesOf(id), id).toBe(false);
    }
  });

  it("keeps image input for Gemini, Claude, and OpenAI vision models", () => {
    for (const id of [
      "gemini-4-neon",
      "gemini-pro-orchestrator",
      "claude-opus-5-5",
      "gpt-5",
      "gpt-6.2-sol",
      "deepseek/deepseek-v4.1-flash-eco",
    ]) {
      expect(imagesOf(id), id).toBe(true);
    }
  });

  it("honors a provider-supplied image flag for an unknown model", () => {
    expect(imagesOf("custom-model")).toBe(false);
    expect(
      decorateModel({
        id: "custom-model",
        label: null,
        efforts: [],
        contextWindow: null,
        images: true,
      }).images,
    ).toBe(true);
  });

  it("attaches valid catalog metadata and omits missing or malformed facts", () => {
    const catalog = {
      pricing: { input: 3, output: 15 },
      tools: true,
      family: "claude",
      description: "A catalog model.",
      releasedAt: "2026-12-01T00:00:00.000Z",
      contextWindow: 500_000,
      images: false,
    };
    expect(
      decorateModel({
        id: "custom-model",
        label: null,
        efforts: [],
        contextWindow: null,
        catalog,
      }),
    ).toEqual({
      id: "custom-model",
      label: null,
      efforts: [],
      contextWindow: 500_000,
      images: false,
      pricing: { input: 3, output: 15 },
      tools: true,
      family: "claude",
      description: "A catalog model.",
      releasedAt: "2026-12-01T00:00:00.000Z",
    });
    const malformed = decorateModel({
      id: "custom-model",
      label: null,
      efforts: [],
      contextWindow: null,
      catalog: {
        pricing: { input: -1, output: 15 },
        tools: "yes" as never,
        family: "",
        description: "x".repeat(501),
        releasedAt: "yesterday",
        contextWindow: 0,
      },
    });
    expect(malformed).toEqual({
      id: "custom-model",
      label: null,
      efforts: [],
      contextWindow: null,
      images: false,
    });
    expect(
      decorateModel({
        id: "custom-model",
        label: null,
        efforts: [],
        contextWindow: 64_000,
        catalog,
      }).contextWindow,
    ).toBe(64_000);
  });

  it("carries facts for the known DeepSeek model and nothing for an unknown one", () => {
    expect(
      decorateModel({
        id: "deepseek/deepseek-v4.1-flash-eco",
        label: null,
        efforts: [],
        contextWindow: null,
      }),
    ).toMatchObject({
      images: true,
      family: "deepseek",
      tools: true,
      pricing: { input: 0.28, output: 0.42 },
    });
    const unknown = decorateModel({
      id: "deepseek/deepseek-v4.1-flash-santa",
      label: null,
      efforts: [],
      contextWindow: null,
    });
    for (const key of ["pricing", "tools", "family", "description", "releasedAt"]) {
      expect(unknown, key).not.toHaveProperty(key);
    }
  });

  it("leaves model efforts and context window in place for Gemini", () => {
    expect(
      decorateModel({
        id: "gemini-4-neon",
        label: null,
        efforts: ["high"],
        contextWindow: 64_000,
      }),
    ).toEqual({
      id: "gemini-4-neon",
      label: null,
      efforts: ["high"],
      contextWindow: 64_000,
      images: true,
    });
    expect(decorateModel({ id: "gemini-4-neon", label: null, efforts: [], contextWindow: null })).toEqual({
      id: "gemini-4-neon",
      label: null,
      efforts: [],
      contextWindow: null,
      images: true,
    });
  });
});
