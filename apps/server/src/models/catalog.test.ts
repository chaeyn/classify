import { describe, expect, it } from "vitest";
import { decorateModel } from "./catalog.js";

function imagesOf(id: string): boolean {
  return decorateModel({ id, label: null, efforts: [], contextWindow: null }).images;
}

describe("decorateModel", () => {
  it("treats unknown model families as text-only", () => {
    for (const id of [
      "deepseek/deepseek-v4.1-flash-santa",
      "deepseek/deepseek-v4.1-flash-eco",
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
    ]) {
      expect(imagesOf(id), id).toBe(true);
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
