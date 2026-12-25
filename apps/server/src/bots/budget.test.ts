import { afterEach, describe, expect, it } from "vitest";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { importLegacyBotMemory } from "../memory/legacy-sync.js";
import { selectMemoryRecall } from "../memory/selector.js";
import { BOT, openWorld, writeFacts } from "../memory/world.test-util.js";
import {
  FACTS_CAP,
  fitBudget,
  noteWithUnread,
  PROFILE_SOFT_CAP,
  PROMPT_FACTS_CHARS,
  TURN_BUDGET_CHARS,
} from "./budget.js";

afterEach(() => {
  removeTempDirs();
});

const FACT_LINE_CHARS = 119;
const TOPICS = ["garden", "printer", "ledger", "poster", "kettle", "ferry"];

function factLine(text: string, day: string): string {
  const suffix = ` (as of ${day})`;
  return `- ${text}${" ".repeat(FACT_LINE_CHARS - 2 - text.length - suffix.length)}${suffix}`;
}

function largeFacts(): string {
  const lines = [
    factLine("The zephyr gate code rotates every 45 days", "2025-12-01"),
    ...Array.from({ length: 99 }, (_, index) =>
      factLine(
        `Routine check ${String(index + 1)} closed the ${TOPICS[index % TOPICS.length] ?? "desk"} task with no follow-up`,
        "2026-11-01",
      ),
    ),
  ];
  return lines.map((line) => `${line}\n`).join("");
}

describe("fitBudget", () => {
  it("drops oldest decisions, then the brief, then trims facts to the prompt cap", () => {
    const fitted = fitBudget({
      instructions: "i".repeat(3000),
      profile: "p".repeat(5000),
      facts: "f".repeat(15000),
      brief: "b".repeat(3000),
      decisions: "aa\nbb\ncc\ndd",
      commands: "c".repeat(2000),
    });
    expect(fitted.decisions).toBe("");
    expect(fitted.brief).toBe("");
    expect(fitted.facts).toBe("f".repeat(5800));
    expect(fitted.profile).toBe("p".repeat(5000));
    expect(fitted.commands).toBe("c".repeat(2000));
    expect(fitted.instructions).toBe("i".repeat(3000));
    expect(fitted.note).toBe(
      "[cut] decisions: dropped 4 oldest lines; brief: removed; facts: kept 5800 of 15000 characters\nfacts.md is over its cap; consolidate it.",
    );
  });

  it("drops one oldest decisions line and keeps the brief when that is enough", () => {
    const fitted = fitBudget({
      instructions: "i".repeat(15_000),
      profile: "",
      facts: "",
      brief: "b".repeat(1000),
      decisions: `${"d".repeat(6000)}\nnewer line`,
      commands: "",
    });
    expect(fitted.decisions).toBe("newer line");
    expect(fitted.brief).toBe("b".repeat(1000));
    expect(fitted.instructions).toBe("i".repeat(15_000));
    expect(fitted.note).toBe("[cut] decisions: dropped 1 oldest line");
  });

  it("warns on a soft cap without cutting while the total fits", () => {
    const fitted = fitBudget({
      instructions: "i",
      profile: "p".repeat(PROFILE_SOFT_CAP + 1),
      facts: "f",
      brief: "",
      decisions: "",
      commands: "c",
    });
    expect(fitted.profile.length).toBe(PROFILE_SOFT_CAP + 1);
    expect(fitted.note).toBe(
      `[budget] profile is ${String(PROFILE_SOFT_CAP + 1)} characters, over the ${String(PROFILE_SOFT_CAP)} character soft cap`,
    );
  });

  it("warns at 80 percent when nothing was cut", () => {
    const fitted = fitBudget({
      instructions: "i".repeat(TURN_BUDGET_CHARS * 0.8),
      profile: "",
      facts: "",
      brief: "",
      decisions: "",
      commands: "",
    });
    expect(fitted.instructions.length).toBe(16_000);
    expect(fitted.note).toBe("[budget] memory is at 80% of the 20000 character budget");
  });

  it("names the profile cap and the percentage when nothing was cut", () => {
    const fitted = fitBudget({
      instructions: "i".repeat(12_999),
      profile: "p".repeat(5000),
      facts: "f",
      brief: "",
      decisions: "",
      commands: "",
    });
    expect(fitted.note).toBe(
      "[budget] profile is 5000 characters, over the 4000 character soft cap; memory is at 90% of the 20000 character budget",
    );
  });

  it("trims facts over the facts cap to the prompt cap and adds the facts line", () => {
    const fitted = fitBudget({
      instructions: "",
      profile: "",
      facts: "f".repeat(FACTS_CAP + 1000),
      brief: "",
      decisions: "",
      commands: "",
    });
    expect(fitted.facts.length).toBe(5800);
    expect(fitted.note).toBe(
      "[cut] facts: kept 5800 of 13000 characters\nfacts.md is over its cap; consolidate it.",
    );
  });

  it("adds no facts line at exactly the cap", () => {
    const fitted = fitBudget({ instructions: "", profile: "", facts: "f".repeat(FACTS_CAP), brief: "", decisions: "", commands: "" });
    expect(fitted.note).toBe("[cut] facts: kept 5800 of 12000 characters");
  });

  it("keeps at most 6,400 characters of a 12,000-character facts file in the prompt, and recall finds the left-out fact", async () => {
    const facts = largeFacts();
    expect(facts.length).toBe(12_000);
    const fitted = fitBudget({ instructions: "", profile: "", facts, brief: "", decisions: "", commands: "" });
    expect(fitted.facts.length).toBeLessThanOrEqual(PROMPT_FACTS_CHARS);
    expect(fitted.facts).toContain("Routine check 99");
    expect(fitted.facts).not.toContain("zephyr gate");
    const world = await openWorld();
    try {
      writeFacts(world, facts);
      importLegacyBotMemory(world.db, world.dataDir, BOT, { now: "2026-12-01T00:00:00.000Z" });
      const recalled = selectMemoryRecall(world.db, {
        query: "What is the zephyr gate code?",
        allowlist: [
          { kind: "global", ref: "default" },
          { kind: "bot", ref: BOT },
        ],
        now: "2026-12-01T00:00:00.000Z",
      });
      expect(fitted.facts).not.toContain("zephyr gate");
      expect(recalled.rendered.text).toContain("The zephyr gate code rotates every 45 days");
    } finally {
      world.db.close();
    }
  });

  it("says the true length is unknown when the read stopped early", () => {
    const note = noteWithUnread("[cut] facts: kept 9400 of 15000 characters", [{ kind: "facts", kept: 10000 }]);
    expect(note).toBe("[cut] facts: kept 9400 of more than 15000 characters");
    expect(noteWithUnread("", [{ kind: "facts", kept: 20 }])).toBe("[cut] facts: kept 20 of more than 20 characters");
  });

  it("counts the team memory section in the turn budget, trims facts first, and never trims it", () => {
    const teamMemory = "t".repeat(3000);
    const base = {
      instructions: "i".repeat(12_000),
      profile: "",
      facts: "f".repeat(15_000),
      brief: "",
      decisions: "",
      commands: "",
    };
    const without = fitBudget(base);
    const withTeam = fitBudget({ ...base, teamMemory });
    expect(without.facts.length).toBe(5800);
    expect(withTeam.teamMemory).toBe(teamMemory);
    expect(withTeam.facts.length).toBeLessThan(without.facts.length);
    expect(withTeam.instructions).toBe(base.instructions);
    expect(withTeam.note).toContain("facts: kept 4400 of 15000 characters");
  });
});
