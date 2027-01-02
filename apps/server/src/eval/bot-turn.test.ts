import { afterEach, describe, expect, it } from "vitest";
import {
  BOT_TURN_BASELINE_CASES,
  BOT_TURN_BASELINE_SHA256,
  BOT_TURN_CANDIDATE_CASES,
  BOT_TURN_CANDIDATE_SHA256,
  BOT_TURN_GROUPS,
  BOT_TURN_PSTACK_SHA256,
  BOT_TURN_PSTACK_VERSION,
  PSTACK_ADAPTER_NOTE,
  PSTACK_GUIDANCE_SECTION,
  PSTACK_UNAVAILABLE_TEXT,
  botTurnBudget,
  casesFor,
  fixturesDigest,
  verifyTrustedFixtures,
} from "./fixtures.js";
import {
  initialMessages,
  matchedGuide,
  matchesExpected,
  prepareEvalData,
  systemFor,
  toolResultText,
  type EvalData,
  type EvalToolCall,
} from "./bot-turn.js";
import { PSTACK_TREE_SHA256, PSTACK_VERSION } from "../pstack/pstack.js";

const call = (name: string, args: Record<string, unknown>): EvalToolCall => ({ id: "call-1", name, arguments: args });

const dataToClean: EvalData[] = [];

afterEach(() => {
  for (const data of dataToClean.splice(0)) data.cleanup();
});

async function evalData(): Promise<EvalData> {
  const data = await prepareEvalData();
  dataToClean.push(data);
  return data;
}

describe("trusted bot-turn eval fixtures", () => {
  it("pins the 55 baseline and 59 candidate synthetic cases to their digests", () => {
    expect(BOT_TURN_BASELINE_CASES).toHaveLength(55);
    expect(BOT_TURN_CANDIDATE_CASES).toHaveLength(59);
    expect(fixturesDigest("baseline")).toBe(BOT_TURN_BASELINE_SHA256);
    expect(fixturesDigest("candidate")).toBe(BOT_TURN_CANDIDATE_SHA256);
    expect(() => {
      verifyTrustedFixtures();
    }).not.toThrow();
    expect(new Set(BOT_TURN_BASELINE_CASES.map((item) => item.id)).size).toBe(55);
    expect(new Set(BOT_TURN_CANDIDATE_CASES.map((item) => item.id)).size).toBe(59);
    for (const group of BOT_TURN_GROUPS) {
      if (group === "pstack-guidance") continue;
      expect(BOT_TURN_BASELINE_CASES.some((item) => item.group === group), group).toBe(true);
    }
    expect(BOT_TURN_BASELINE_CASES.some((item) => item.group === "pstack-guidance")).toBe(false);
    expect(BOT_TURN_CANDIDATE_CASES.filter((item) => item.group === "pstack-guidance").map((item) => item.id)).toEqual([
      "guidance-status",
      "guidance-small-talk",
      "guidance-why",
      "guidance-design",
    ]);
    expect(casesFor("baseline")).toBe(BOT_TURN_BASELINE_CASES);
    expect(casesFor("candidate")).toBe(BOT_TURN_CANDIDATE_CASES);
    expect(botTurnBudget()).toEqual({ trials: 342, steps: 2395, stepsPerTrial: 7, probes: 1 });
    expect(BOT_TURN_PSTACK_VERSION).toBe(PSTACK_VERSION);
    expect(BOT_TURN_PSTACK_SHA256).toBe(PSTACK_TREE_SHA256);
  });

  it("places the candidate guidance cases after the skill cases and keeps the baseline order", () => {
    expect(BOT_TURN_CANDIDATE_CASES.slice(12, 18).map((item) => item.id)).toEqual([
      "skill-jobs",
      "skill-visualize",
      "guidance-status",
      "guidance-small-talk",
      "guidance-why",
      "guidance-design",
    ]);
    const candidateIds = new Set(BOT_TURN_CANDIDATE_CASES.map((item) => item.id));
    for (const item of BOT_TURN_BASELINE_CASES) expect(candidateIds.has(item.id), item.id).toBe(true);
  });

  it("composes the candidate system prompt with the pinned guidance section between skills and routing", async () => {
    const data = await evalData();
    const item = BOT_TURN_CANDIDATE_CASES.find((entry) => entry.id === "guidance-why");
    if (item === undefined) throw new Error("missing guidance case");
    const baseline = systemFor(data, item, "baseline");
    const candidate = systemFor(data, item, "candidate");
    expect(baseline).toContain("# Skills");
    expect(baseline).not.toContain(PSTACK_GUIDANCE_SECTION);
    expect(candidate).toContain(PSTACK_GUIDANCE_SECTION);
    const skills = candidate.indexOf("# Skills");
    const guidance = candidate.indexOf(PSTACK_GUIDANCE_SECTION);
    const routing = candidate.indexOf("# Routing");
    expect(skills).toBeGreaterThan(-1);
    expect(guidance).toBeGreaterThan(skills);
    expect(routing).toBeGreaterThan(guidance);
  });

  it("returns pinned guide text for candidate reads and refuses baseline or unknown guide reads", async () => {
    const data = await evalData();
    const why = toolResultText(data, call("read", { path: "skill:pstack/why" }), "candidate");
    expect(why.startsWith(`${PSTACK_ADAPTER_NOTE}\n\n`)).toBe(true);
    expect(why.length).toBeGreaterThan(PSTACK_ADAPTER_NOTE.length + 10);
    expect(toolResultText(data, call("read", { path: "skill:pstack/why" }), "baseline")).toBe("No such skill");
    expect(toolResultText(data, call("read", { path: "skill:pstack/unknown" }), "candidate")).toBe("No such skill");
    expect(toolResultText(data, call("read", { path: "skill:pstack/../why" }), "candidate")).toBe("No such skill");
    expect(toolResultText(data, call("read", { path: "skill:pstack/why" }), "candidate")).not.toContain(PSTACK_UNAVAILABLE_TEXT);
    expect(toolResultText(data, call("read", { path: "skill:knap" }), "candidate")).toContain("knap");
  });

  it("scores guide expectations with allowlisted guide identifiers", () => {
    const why = BOT_TURN_CANDIDATE_CASES.find((item) => item.id === "guidance-why");
    const design = BOT_TURN_CANDIDATE_CASES.find((item) => item.id === "guidance-design");
    const status = BOT_TURN_CANDIDATE_CASES.find((item) => item.id === "guidance-status");
    if (why === undefined || design === undefined || status === undefined) throw new Error("missing guidance case");
    const whyCall = call("read", { path: "skill:pstack/why" });
    expect(matchesExpected(why.expect, whyCall)).toBe(true);
    expect(matchedGuide(why.expect, whyCall)).toBe("why");
    expect(matchesExpected(why.expect, call("read", { path: "skill:pstack/how" }))).toBe(false);
    expect(matchedGuide(why.expect, call("read", { path: "skill:pstack/how" }))).toBeNull();
    expect(matchesExpected(design.expect, call("read", { path: "skill:pstack/architect" }))).toBe(true);
    expect(matchedGuide(design.expect, call("read", { path: "skill:pstack/reframe" }))).toBe("reframe");
    expect(matchesExpected(design.expect, call("read", { path: "skill:pstack/tdd" }))).toBe(false);
    expect(matchesExpected(status.expect, call("read", { path: "skill:pstack/why" }))).toBe(false);
    expect(matchesExpected(status.expect, call("shell", { command: "classify send hi" }))).toBe(false);
    expect(matchesExpected({ kind: "classify", subcommand: "ask --secret" }, call("shell", { command: "classify ask --secret" }))).toBe(true);
    expect(matchesExpected({ kind: "tool", tool: ["write", "edit"], path: "memory/facts.md" }, call("write", { path: "memory/facts.md" }))).toBe(true);
    expect(matchesExpected({ kind: "html" }, call("write", { path: "page.html" }))).toBe(true);
  });

  it("builds initial messages from the synthetic fixture history", async () => {
    const data = await evalData();
    const item = BOT_TURN_CANDIDATE_CASES.find((entry) => entry.id === "reply-summary");
    if (item === undefined) throw new Error("missing case");
    const messages = initialMessages(item);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    const system = systemFor(data, item, "baseline");
    expect(system).toContain("Eval Bot");
    expect(system).toContain("check recalled memory");
  });
});
