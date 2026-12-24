import { describe, expect, it } from "vitest";
import { CASES, TEAMS, type RouteCase } from "./cases.test-util.js";
import { runCase } from "./run.test-util.js";

const PATTERN_CASES = CASES.filter((item) => item.routing !== undefined);
const PHRASE_RULES: ReadonlyMap<string, string> = new Map([
  ["build, release, beta, stable", "Can you cut a beta build from main for this week's release?"],
  ["screen, display, bug, layout", "The settings screen has a layout bug on narrow windows"],
]);

function phraseCase(item: RouteCase): RouteCase {
  const routing = item.routing ?? [];
  return {
    ...item,
    routing: routing.map((rule) => ({ about: PHRASE_RULES.get(rule.about) ?? rule.about, bot: rule.bot })),
  };
}

async function answerers(item: RouteCase): Promise<string[]> {
  const result = await runCase(item, "", () => "");
  return result.roles
    .filter((entry) => entry.role === "answer")
    .map((entry) => entry.bot)
    .sort();
}

function matches(item: RouteCase, answers: readonly string[]): boolean {
  const expected = [...item.answer].sort();
  return answers.length === expected.length && answers.every((bot, index) => bot === expected[index]);
}

describe("team route pattern cases", () => {
  it("routes varied same-topic posts by patterns and rejects broad hits", async () => {
    expect(PATTERN_CASES.length).toBeGreaterThanOrEqual(6);
    for (const item of PATTERN_CASES) {
      for (const rule of item.routing ?? []) {
        const ids: readonly string[] = TEAMS[item.team].members.map((member) => member.id);
        expect(ids, item.id).toContain(rule.bot);
      }
    }
    let patternOk = 0;
    let phraseOk = 0;
    for (const item of PATTERN_CASES) {
      const patternAnswers = await answerers(item);
      const phraseAnswers = await answerers(phraseCase(item));
      if (matches(item, patternAnswers)) patternOk += 1;
      if (matches(item, phraseAnswers)) phraseOk += 1;
      expect(patternAnswers, item.id).toEqual([...item.answer].sort());
    }
    const line = `pattern cases: ${String(patternOk)}/${String(PATTERN_CASES.length)} with keyword patterns, ${String(phraseOk)}/${String(PATTERN_CASES.length)} with legacy full-post phrases`;
    process.stdout.write(`\n${line}\n`);
    expect(phraseOk).toBeLessThan(patternOk);
  }, 30_000);
});
