import { describe, expect, it } from "vitest";
import { estimateTokens } from "../loop/tokens.js";
import { renderTeamRulesForWorker } from "./team-prompt.js";

describe("team rules for Workers", () => {
  it("returns nothing when the team has no active rules", () => {
    expect(renderTeamRulesForWorker("")).toBeNull();
    expect(renderTeamRulesForWorker("- Old rule (as of 2026-01-01) (superseded 2026-01-02: removed)\n")).toBeNull();
  });

  it("puts active rules in a fixed block under the 600-token cap", () => {
    const rules = Array.from({ length: 12 }, (_, index) => {
      const day = String(index + 1).padStart(2, "0");
      return `- ${"R".repeat(200)} rule ${String(index + 1)} (as of 2026-01-${day})`;
    }).join("\n");
    const block = renderTeamRulesForWorker(`${rules}\n`);
    if (block === null) throw new Error("expected team rules block");
    expect(block).toContain("# Team rules");
    expect(block).toContain("rule 12 (as of 2026-01-12)");
    expect(block).not.toContain("rule 1 (as of 2026-01-01)");
    const kept = block.split("\n").filter((line) => line.startsWith("- "));
    expect(estimateTokens(kept.join("\n"))).toBeLessThanOrEqual(600);
  });
});
