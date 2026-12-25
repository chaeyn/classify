import { afterEach, describe, expect, it } from "vitest";
import { removeTempDirs } from "../../db/temp-database.test-util.js";
import { RECALL_BUDGET_CHARS } from "../selector.js";
import { CASES } from "./cases.js";
import { report, runCase, totals, type CaseResult } from "./run.js";

const MEMORY_GROUPS = new Set(["control", "over-cap", "superseded"]);
const MEMORY_FOLD = new Set(["folded-decision", "folded-korean"]);

afterEach(() => {
  removeTempDirs();
});

describe("memory recall test set", () => {
  it("recalls memory-backed cases in context and finds every answerable case by history", async () => {
    const results: CaseResult[] = [];
    for (const item of CASES) results.push(await runCase(item));
    process.stdout.write(`\n${report(results)}\n`);
    const before = totals(results, "before");
    const after = totals(results, "after");
    const answerable = results.filter((result) => result.answerable);
    const memoryBacked = answerable.filter(
      (result) => MEMORY_GROUPS.has(result.group) || MEMORY_FOLD.has(result.id),
    );
    expect(memoryBacked.filter((result) => result.after.inContext).length).toBe(memoryBacked.length);
    expect(answerable.filter((result) => result.after.found).length).toBe(answerable.length);
    expect(after.stale.startsWith("0/")).toBe(true);
    expect(after.wrongNote.startsWith("0/")).toBe(true);
    expect(after.maxChars).toBeLessThanOrEqual(before.maxChars);
    for (const result of results) {
      if (!result.answerable) {
        expect(result.after.memoryChars, result.id).toBeLessThanOrEqual(result.before.memoryChars);
      }
      expect(result.after.memoryChars - result.before.memoryChars, result.id).toBeLessThanOrEqual(RECALL_BUDGET_CHARS);
    }
    for (const result of answerable) {
      if (result.before.inContext) expect(result.after.inContext, result.id).toBe(true);
      if (result.before.found) expect(result.after.found, result.id).toBe(true);
    }
  });
});
