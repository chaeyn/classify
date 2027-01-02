import { describe, expect, it } from "vitest";
import { acpEffortLevel, acpSessionModel } from "./acp-model.js";

const OFFERED = [
  "gemini-4-neon-high",
  "gemini-4-neon-low",
  "gemini-pro-orchestrator",
  "claude-opus-5-5-low",
  "claude-opus-5-5-medium",
  "claude-opus-5-5-high",
];

describe("ACP session model ids", () => {
  it("keeps an id the agent offers", () => {
    expect(acpSessionModel(OFFERED, "claude-opus-5-5-low", "high")).toBe("claude-opus-5-5-low");
    expect(acpSessionModel(OFFERED, "gemini-pro-orchestrator", null)).toBe("gemini-pro-orchestrator");
  });

  it("adds the effort to a base id, and the nearest offered level when that effort is missing", () => {
    expect(acpSessionModel(OFFERED, "claude-opus-5-5", "high")).toBe("claude-opus-5-5-high");
    expect(acpSessionModel(OFFERED, "claude-opus-5-5", "medium")).toBe("claude-opus-5-5-medium");
    expect(acpSessionModel(OFFERED, "claude-opus-5-5", "max")).toBe("claude-opus-5-5-high");
    expect(acpSessionModel(OFFERED, "claude-opus-5-5", "min")).toBe("claude-opus-5-5-low");
  });

  it("uses high with no effort or an effort off the ladder", () => {
    expect(acpSessionModel(OFFERED, "claude-opus-5-5", null)).toBe("claude-opus-5-5-high");
    expect(acpSessionModel(OFFERED, "claude-opus-5-5", "turbo")).toBe("claude-opus-5-5-high");
  });

  it("matches only effort suffixes", () => {
    expect(acpSessionModel(OFFERED, "gemini-4", "high")).toBeNull();
    expect(acpSessionModel(OFFERED, "claude-sonnet-5-5", "high")).toBeNull();
  });

  it("picks the thinking level closest to the effort", () => {
    const levels = ["low", "medium", "high", "xhigh"];
    expect(acpEffortLevel(levels, "max")).toBe("xhigh");
    expect(acpEffortLevel(levels, "medium")).toBe("medium");
    expect(acpEffortLevel(levels, null)).toBe("high");
    expect(acpEffortLevel([], "high")).toBeNull();
  });
});

import { acpCurrentModelLabel, acpMatchGroupedModel, acpModelEntries, acpReasoningOption } from "./acp-model.js";

describe("ACP grouped model options", () => {
  const value = (provider: string, model: string): string => JSON.stringify([provider, model]);

  it("flattens grouped provider selects and decodes the JSON pair values", () => {
    const parsed = acpModelEntries([
      {
        group: "other",
        name: "Other",
        options: [{ value: value("other", "model-a"), name: "Model A" }],
      },
      {
        group: "classify-acct-1",
        name: "Classify",
        options: [
          { value: value("classify-acct-1", "model-a"), name: "Model A" },
          { value: value("classify-acct-1", "model-b"), name: "Model B" },
        ],
      },
    ]);
    expect(parsed.grouped).toBe(true);
    expect(parsed.entries).toEqual([
      { value: value("other", "model-a"), provider: "other", model: "model-a", name: "Model A" },
      { value: value("classify-acct-1", "model-a"), provider: "classify-acct-1", model: "model-a", name: "Model A" },
      { value: value("classify-acct-1", "model-b"), provider: "classify-acct-1", model: "model-b", name: "Model B" },
    ]);
    expect(acpMatchGroupedModel(parsed.entries, "model-a", "classify-acct-1")).toEqual(parsed.entries[1]);
    expect(acpMatchGroupedModel(parsed.entries, "model-b", "other")).toEqual(parsed.entries[2]);
    expect(acpMatchGroupedModel(parsed.entries, "missing", "classify-acct-1")).toBeNull();
    expect(acpCurrentModelLabel(parsed.entries, value("classify-acct-1", "model-b"))).toBe("model-b");
  });

  it("keeps flat options flat and reads the separate reasoning option without its provider default", () => {
    const flat = acpModelEntries([{ value: "opencode/big", name: "big" }, { value: "opencode/small", name: "small" }]);
    expect(flat).toEqual({
      grouped: false,
      entries: [
        { value: "opencode/big", provider: null, model: "opencode/big", name: "big" },
        { value: "opencode/small", provider: null, model: "opencode/small", name: "small" },
      ],
    });
    const reasoning = acpReasoningOption([
      { id: "model", category: "model" },
      {
        id: "reasoning_effort",
        category: "thought_level",
        options: [
          { value: "", name: "Provider default" },
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
      },
    ]);
    expect(reasoning).toEqual({ id: "reasoning_effort", levels: ["low", "high"] });
    expect(acpReasoningOption([{ id: "model", category: "model" }])).toBeNull();
  });
});
