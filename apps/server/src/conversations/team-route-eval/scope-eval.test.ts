import { describe, expect, it } from "vitest";
import { CASES, type RouteCase } from "./cases.test-util.js";
import { grade, runCase } from "./run.test-util.js";

const SCOPE_CASES = CASES.filter((item) => item.tags.includes("scope") || item.tags.includes("choice"));

const expected = (item: RouteCase): string[] => [...item.answer].sort();

describe("team route scope and choice cases", () => {
  it("routes choice, build, release, and UI requests to the specialist in scope", async () => {
    expect(SCOPE_CASES.length).toBeGreaterThanOrEqual(10);
    let ok = 0;
    for (const item of SCOPE_CASES) {
      const result = await runCase(item, "");
      const answers = result.roles
        .filter((entry) => entry.role === "answer")
        .map((entry) => entry.bot)
        .sort();
      if (grade(result).answerOk) ok += 1;
      expect(result.backend, item.id).toBe("rules");
      expect(answers, item.id).toEqual(expected(item));
    }
    const line = `scope cases: ${String(ok)}/${String(SCOPE_CASES.length)}`;
    process.stdout.write(`\n${line}\n`);
    expect(ok).toBe(SCOPE_CASES.length);
  }, 30_000);
});
