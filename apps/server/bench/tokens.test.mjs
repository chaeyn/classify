import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assertOutsideUserData, createCache, findStep, instructionsFor, isPromptSuggestion, mismatchText, OPENAI_CACHE_STEP, PARTS, parseArgs, pickById, PROVIDER_CACHE, renderCompare, reportedSummary, SCENARIOS, sessionFiles, splitSystem, summarize, summarizeRouting, teamRuleLines } from "./tokens.mjs";

const SPEC_0063_SCENARIOS = "c905bfd40cb14ab4623a12dfc8774e0f1398c3133303d788fda5304ee1091c7b";
const SPEC_0064_SCENARIOS = "d9df9239b3fa09bbc9ce0b3263971620368fad7bc272f6ae88841836c3055d13";

function chat(system, turns) {
  const messages = [{ role: "system", content: system }];
  for (const [index, text] of turns.entries()) messages.push({ role: index % 2 === 0 ? "user" : "assistant", content: text });
  return { model: "fake-model", messages };
}

function measured(bodies) {
  const cache = createCache();
  return summarize(
    bodies.map((body) => ({ body, counted: cache.account(body) })),
    false,
  );
}

const hundred = (letter) => letter.repeat(400);

describe("the hit and the ceiling from the 2nd request on", () => {
  it("leave out the first request, which has nothing to read", () => {
    const system = "s".repeat(8000);
    const result = measured([
      chat(system, [hundred("a")]),
      chat(system, [hundred("a"), hundred("b"), hundred("c")]),
      chat(system, [hundred("a"), hundred("b"), hundred("c"), hundred("d"), hundred("e")]),
    ]);
    expect(result.cacheHit).toBeCloseTo((2100 + 2300) / (2100 + 2300 + 2500), 10);
    expect(result.hitFromSecond).toBeCloseTo((2100 + 2300) / (2300 + 2500), 10);
    expect(result.ceilingFromSecond).toBeCloseTo((2100 + 2300) / (2300 + 2500), 10);
  });

  it("count what the request before began with even when the prefix is too short to cache", () => {
    const system = "s".repeat(2000);
    const result = measured([
      chat(system, [hundred("a")]),
      chat(system, [hundred("a"), hundred("b"), hundred("c")]),
      chat(system, [hundred("a"), hundred("b"), hundred("c"), hundred("d"), hundred("e")]),
    ]);
    expect(result.hitFromSecond).toBe(0);
    expect(result.ceilingFromSecond).toBeCloseTo((600 + 800) / (800 + 1000), 10);
  });

  it("are zero for a conversation of one request", () => {
    const result = measured([chat("s".repeat(8000), [hundred("a")])]);
    expect(result.hitFromSecond).toBe(0);
    expect(result.ceilingFromSecond).toBe(0);
  });
});

function responsesBody(system, turns, key) {
  const input = turns.map((text, index) =>
    index % 2 === 0
      ? { role: "user", content: [{ type: "input_text", text }] }
      : { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
  );
  return { model: "fake-model", instructions: system, input, prompt_cache_key: key };
}

describe("the responses wire", () => {
  const system = "s".repeat(8000);
  const bodies = (keys) => [
    responsesBody(system, [hundred("a")], keys[0]),
    responsesBody(system, [hundred("a"), hundred("b"), hundred("c")], keys[1]),
    responsesBody(system, [hundred("a"), hundred("b"), hundred("c"), hundred("d"), hundred("e")], keys[2]),
  ];

  it("reads the prefix an earlier request sent, rounded down to 128 tokens as OpenAI reports it", () => {
    const cache = createCache();
    const reads = bodies(["k", "k", "k"]).map((body) => cache.account(body, true, OPENAI_CACHE_STEP).read);
    expect(reads).toEqual([0, 2048, 2176]);
  });

  it("counts the ceiling from the unrounded prefix", () => {
    const cache = createCache();
    const result = summarize(
      bodies(["k", "k", "k"]).map((body) => ({ body, counted: cache.account(body, true, OPENAI_CACHE_STEP) })),
      false,
    );
    expect(result.ceilingFromSecond).toBeCloseTo((2100 + 2300) / (2300 + 2500), 10);
    expect(result.hitFromSecond).toBeCloseTo((2048 + 2176) / (2300 + 2500), 10);
  });

  it("reads nothing when the prompt_cache_key changes between requests", () => {
    const cache = createCache();
    const reads = bodies(["k1", "k2", "k3"]).map((body) => cache.account(body, true, OPENAI_CACHE_STEP).read);
    expect(reads).toEqual([0, 0, 0]);
  });
});

describe("--compare", () => {
  const result = (hit) => ({ inputTotal: 10, inputMedian: 5, inputLast: 6, billedTotal: 9, billedMedian: 4, cacheHit: 0.5, systemChanges: 0, ...hit });
  const report = (hit) => ({ wires: [{ id: "chat", scenarios: [{ id: "chat-24", result: result(hit) }] }] });

  it("shows the hit and the ceiling from the 2nd request on next to each other", () => {
    const table = renderCompare(report({ hitFromSecond: 0.9, ceilingFromSecond: 0.95 }), report({ hitFromSecond: 0.98, ceilingFromSecond: 0.99 }));
    expect(table).toContain("| chat | chat-24 | Cache hit from the 2nd request on | 90.0% | 98.0% |  |");
    expect(table).toContain("| chat | chat-24 | Ceiling from the 2nd request on | 95.0% | 99.0% |  |");
  });

  it("shows the model requests, and whether the needed line reached the model where a scenario has one", () => {
    const table = renderCompare(report({ requests: 3, found: true }), report({ requests: 5, found: false }));
    expect(table).toContain("| chat | chat-24 | Model requests | 3 | 5 | +66.7% |");
    expect(table).toContain("| chat | chat-24 | Needed line reached the model before the reply | yes | no |  |");
    expect(renderCompare(report({ found: null }), report({ found: null }))).not.toContain("Needed line");
  });

  it("leaves those rows out when the earlier report has no such measure", () => {
    const table = renderCompare(report({}), report({ hitFromSecond: 0.98, ceilingFromSecond: 0.99 }));
    expect(table).not.toContain("2nd request");
    expect(table).toContain("Cache hit (read / input)");
  });
});

describe("the scenarios", () => {
  it("keep the four conversations of spec 0063 unchanged", () => {
    const digest = createHash("sha256").update(JSON.stringify(SCENARIOS.slice(0, 4))).digest("hex");
    expect(digest).toBe(SPEC_0063_SCENARIOS);
  });

  it("add 24 chat turns, 24 turns with 8 tool turns and two reactions, and 20 memory turns", () => {
    const [chat24, tools24, memory20] = pickById(SCENARIOS, "chat-24,tools-24,memory-20", "scenario");
    expect(chat24?.turns).toHaveLength(24);
    expect(chat24?.turns.every((turn) => turn.steps === undefined)).toBe(true);
    const toolTurns = tools24?.turns.filter((turn) => turn.steps?.some((step) => (step.calls ?? []).length > 0)) ?? [];
    expect(tools24?.turns).toHaveLength(24);
    expect(toolTurns).toHaveLength(8);
    expect(toolTurns.some((turn) => turn.steps.some((step) => (step.calls ?? []).length > 1))).toBe(true);
    expect(toolTurns.some((turn) => turn.steps.filter((step) => (step.calls ?? []).length > 0).length >= 2)).toBe(true);
    expect(tools24?.turns.filter((turn) => turn.react === true)).toHaveLength(2);
    expect(tools24?.turns[0]?.steps).toBeUndefined();
    expect(memory20?.turns).toHaveLength(20);
    expect(memory20?.facts).toBe(150);
  });

  it("keep the seven conversations of spec 0064 unchanged and add the middle line case after them", () => {
    const digest = createHash("sha256").update(JSON.stringify(SCENARIOS.slice(0, 7))).digest("hex");
    expect(digest).toBe(SPEC_0064_SCENARIOS);
    const [middle] = pickById(SCENARIOS, "middle", "scenario");
    expect(SCENARIOS[7]).toBe(middle);
    expect(middle?.turns[0]?.steps).toEqual([
      { text: expect.any(String), calls: [{ name: "read", input: { path: "report.md" } }] },
      { find: "300. The search team closed item 1299 ", text: expect.any(String) },
    ]);
  });
});

describe("the scenarios of issue #1640", () => {
  it("grow a 1:1 chat past 160,000 tokens of history, and repeat the team chat pattern", () => {
    const [long, team] = pickById(SCENARIOS, "chat-long,team-pattern", "scenario");
    expect(SCENARIOS.slice(8, 10)).toEqual([long, team]);
    const history = (scenario) =>
      scenario.turns.reduce((total, turn) => total + turn.text.length + (turn.steps ?? []).reduce((sum, step) => sum + step.text.length, 0), 0) / 4;
    expect(long?.turns).toHaveLength(40);
    expect(history(long)).toBeGreaterThan(160_000);
    expect(team?.turns).toHaveLength(40);
    expect(new Set(team?.turns.map((turn) => turn.soul)).size).toBe(40);
    const asks = team?.turns.filter((turn) => turn.steps.some((step) => (step.calls ?? []).some((call) => call.name === "shell" && call.input.command.includes(" ask ")))) ?? [];
    expect(asks).toHaveLength(10);
  });
});

describe("a step that needs a line", () => {
  const planned = { find: "line 300 ", text: "It is line 300." };
  const hint = "[Lines 101 to 380 of 400 are left out. To read them, call read with path result:step-1 and offset 100. One call shows up to 120 of these lines.]";
  const chatBody = (results, reads = []) => ({
    model: "fake-model",
    messages: [
      { role: "user", content: "What is line 300?" },
      { role: "assistant", content: "", tool_calls: [{ id: "c0", type: "function", function: { name: "read", arguments: "{\"path\":\"report.md\"}" } }] },
      { role: "tool", tool_call_id: "c0", content: results[0] },
      ...reads.flatMap((input, index) => [
        { role: "assistant", content: "", tool_calls: [{ id: `c${String(index + 1)}`, type: "function", function: { name: "read", arguments: JSON.stringify(input) } }] },
        { role: "tool", tool_call_id: `c${String(index + 1)}`, content: results[index + 1] ?? "" },
      ]),
    ],
  });

  it("answers once a tool result it was sent holds the line", () => {
    expect(findStep(chatBody(["line 299 \nline 300 \nline 301 "]), planned)).toEqual({ text: "It is line 300.", reached: true });
  });

  it("makes the read that the left-out line describes, then goes on from where the last read ended", () => {
    expect(findStep(chatBody([`head\n${hint}\ntail`]), planned)).toEqual({ text: "", calls: [{ name: "read", input: { path: "result:step-1", offset: 100, limit: 120 } }] });
    const first = { path: "result:step-1", offset: 100, limit: 120 };
    expect(findStep(chatBody([`head\n${hint}\ntail`, "line 101 "], [first]), planned)).toEqual({
      text: "",
      calls: [{ name: "read", input: { path: "result:step-1", offset: 220, limit: 120 } }],
    });
  });

  it("reads the hint inside the content list of a Claude tool result", () => {
    const body = {
      model: "claude-sonnet-5-5",
      messages: [
        { role: "user", content: "What is line 300?" },
        { role: "assistant", content: [{ type: "tool_use", id: "t0", name: "mcp__maru__read", input: { path: "report.md" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content: [{ type: "text", text: `head\n${hint}\ntail` }] }] },
      ],
    };
    expect(findStep(body, planned).calls).toEqual([{ name: "read", input: { path: "result:step-1", offset: 100, limit: 120 } }]);
  });

  it("answers without the line when nothing is left out or every left-out line was read", () => {
    expect(findStep(chatBody(["line 1 "]), planned)).toEqual({ text: "It is line 300.", reached: false });
    const reads = [
      { path: "result:step-1", offset: 100, limit: 120 },
      { path: "result:step-1", offset: 220, limit: 120 },
      { path: "result:step-1", offset: 340, limit: 120 },
    ];
    expect(findStep(chatBody([`head\n${hint}\ntail`, "a", "b", "c"], reads), planned)).toEqual({ text: "It is line 300.", reached: false });
  });
});

describe("--scenario and --wire", () => {
  const items = [{ id: "chat" }, { id: "tools" }, { id: "long" }];

  it("take one id or a comma list", () => {
    expect(pickById(items, null, "scenario")).toEqual(items);
    expect(pickById(items, "tools", "scenario")).toEqual([{ id: "tools" }]);
    expect(pickById(items, "long, chat", "scenario")).toEqual([{ id: "chat" }, { id: "long" }]);
  });

  it("refuse an unknown id", () => {
    expect(() => pickById(items, "chat,nope", "scenario")).toThrow("no scenario nope");
  });
});

describe("the provider-reported counts", () => {
  const request = (total, read, write, output) => ({ counted: { total, read, write }, output });
  const chatWire = { reports: "request", cacheWrite: false };
  const sdkWire = { reports: "turn", cacheWrite: true };

  it("agree with the bench when every stored turn sum equals its requests", () => {
    const summary = reportedSummary(
      [
        { requests: [request(6000, 0, 0, 5)], stored: { input: 6000, cacheRead: 0, cacheWrite: null, output: 5, reports: 1 } },
        {
          requests: [request(6100, 5900, 0, 3), request(6400, 6050, 0, 9)],
          stored: { input: 12500, cacheRead: 11950, cacheWrite: null, output: 12, reports: 2 },
        },
      ],
      chatWire,
    );
    expect(summary.mismatches).toEqual([]);
    expect(summary).toMatchObject({ input: 18500, cacheRead: 11950, cacheWrite: null, output: 17, reports: 3, fromSecondTurn: false });
    expect(summary.hitFromSecond).toBeCloseTo(11950 / 12500, 10);
    expect(summary.countedHitFromSecond).toBeCloseTo(11950 / 12500, 10);
  });

  it("expect one report per turn on a wire that sums its requests", () => {
    const turns = [{ requests: [request(6000, 0, 4000, 5), request(6200, 6000, 200, 4)], stored: { input: 12200, cacheRead: 6000, cacheWrite: 4200, output: 9, reports: 1 } }];
    expect(reportedSummary(turns, sdkWire).mismatches).toEqual([]);
    expect(reportedSummary(turns, sdkWire).fromSecondTurn).toBe(true);
    expect(reportedSummary(turns, chatWire).mismatches).toEqual([
      { turn: 1, measure: "cacheWrite", counted: null, reported: 4200 },
      { turn: 1, measure: "reports", counted: 2, reported: 1 },
    ]);
  });

  it("name each turn and measure that differs, and by how much", () => {
    const summary = reportedSummary(
      [
        { requests: [request(6000, 0, 4000, 5)], stored: { input: 6012, cacheRead: 0, cacheWrite: 4000, output: 5, reports: 1 } },
        { requests: [request(6100, 6000, 100, 3)], stored: null },
      ],
      sdkWire,
    );
    expect(summary.mismatches).toEqual([
      { turn: 1, measure: "input", counted: 6000, reported: 6012 },
      { turn: 2, measure: "input", counted: 6100, reported: 0 },
      { turn: 2, measure: "cacheRead", counted: 6000, reported: null },
      { turn: 2, measure: "cacheWrite", counted: 100, reported: null },
      { turn: 2, measure: "output", counted: 3, reported: 0 },
      { turn: 2, measure: "reports", counted: 1, reported: 0 },
    ]);
    expect(mismatchText({ run: 2, ...summary.mismatches[0] })).toBe("run 2 turn 1 input: provider 6,012, bench 6,000, +12");
    expect(mismatchText({ run: 1, ...summary.mismatches[2] })).toBe("run 1 turn 2 cacheRead: provider not reported, bench 6,000");
  });
});

describe("the bench data folder", () => {
  it("is refused inside the user's data folder", () => {
    vi.stubEnv("MARU_HOME", "/srv/person/.maru");
    try {
      expect(() => assertOutsideUserData("/srv/person/.maru/bench")).toThrow("inside the user's data folder");
      expect(() => assertOutsideUserData("/srv/person/.maru")).toThrow("inside the user's data folder");
      expect(() => assertOutsideUserData(path.join("/var/tmp", "classify-bench-tokens-home-x", "maru"))).not.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the engine session files of a scenario", () => {
  it("count the files the scenario kept in an account's engine home and name every file elsewhere", () => {
    const home = mkdtempSync(path.join(tmpdir(), "classify-bench-tokens-files-"));
    const dataDir = path.join(home, "maru");
    const file = (folder, name, at) => {
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, name), "{}\n");
      utimesSync(path.join(folder, name), at, at);
    };
    const id = (digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-6d6172757475`;
    const engineProjects = path.join(dataDir, "engines", "claude-sdk-home", "bench-agent", "projects", "-bot");
    try {
      file(engineProjects, `${id("a")}.jsonl`, new Date(2_000_000));
      file(engineProjects, `${id("b")}.jsonl`, new Date(1_000_000));
      file(engineProjects, "notes.jsonl", new Date(2_000_000));
      file(path.join(home, ".claude", "projects", "-bot"), `${id("c")}.jsonl`, new Date(2_000_000));
      file(path.join(dataDir, "claude-accounts", "acct-1", "projects", "-bot"), `${id("d")}.jsonl`, new Date(2_000_000));
      file(path.join(home, "elsewhere", "projects", "-bot"), `${id("e")}.jsonl`, new Date(2_000_000));
      const found = sessionFiles(dataDir, 1_500_000);
      expect(found.kept).toBe(3);
      expect(found.elsewhere).toEqual([path.join(home, "elsewhere", "projects", "-bot", `${id("e")}.jsonl`)]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("a live Claude Code session's prompt suggestion", () => {
  const suggestion = "[SUGGESTION MODE: Suggest what the user might naturally type next into Claude Code.]\n\nReply with ONLY the suggestion.";
  const body = (messages) => ({ model: "claude-sonnet-5-5", tools: [{ name: "mcp__maru__read" }], messages });

  it("is told apart from a turn request by its last user message", () => {
    expect(isPromptSuggestion(body([{ role: "user", content: "hi" }, { role: "assistant", content: "Answer 1" }, { role: "user", content: [{ type: "text", text: suggestion }] }]))).toBe(true);
    expect(isPromptSuggestion(body([{ role: "user", content: "hi" }]))).toBe(false);
    expect(isPromptSuggestion(body([{ role: "user", content: suggestion }, { role: "assistant", content: "ok" }, { role: "user", content: "next" }]))).toBe(false);
  });
});

describe("the fake cache lifetime", () => {
  const marked = (ttl) => ({
    model: "claude-sonnet-5-5",
    system: [{ type: "text", text: "s".repeat(8000), cache_control: { type: "ephemeral", ttl } }],
    messages: [{ role: "user", content: [{ type: "text", text: "a".repeat(400), cache_control: { type: "ephemeral", ttl } }] }],
  });

  it("expires a 5-minute entry after its lifetime and counts the write by lifetime", () => {
    let at = 1_000_000;
    const cache = createCache({ now: () => at });
    const first = cache.account(marked("5m"));
    expect(first.write).toBeGreaterThan(0);
    expect(first.write5m).toBe(first.write);
    expect(first.write1h).toBe(0);
    at += 5 * 60_000 - 1;
    const hit = cache.account(marked("5m"));
    expect(hit.read).toBe(first.write + first.fresh);
    expect(hit.write).toBe(0);
    at += 5 * 60_000 + 2;
    const expired = cache.account(marked("5m"));
    expect(expired.read).toBe(0);
    expect(expired.write).toBeGreaterThan(0);
  });

  it("keeps a 1-hour entry past 5 minutes and expires it after an hour", () => {
    let at = 1_000_000;
    const cache = createCache({ now: () => at });
    const first = cache.account(marked("1h"));
    expect(first.write1h).toBe(first.write);
    expect(first.write5m).toBe(0);
    at += 30 * 60_000;
    const hit = cache.account(marked("1h"));
    expect(hit.read).toBe(first.write + first.fresh);
    expect(hit.write).toBe(0);
    at += 60 * 60_000 + 1;
    const expired = cache.account(marked("1h"));
    expect(expired.read).toBe(0);
    expect(expired.write1h).toBe(expired.write);
  });
});

describe("the cost column", () => {
  const marked = (ttl) => ({
    model: "claude-sonnet-5-5",
    system: [{ type: "text", text: "s".repeat(8000), cache_control: { type: "ephemeral", ttl } }],
    messages: [{ role: "user", content: [{ type: "text", text: "a".repeat(400), cache_control: { type: "ephemeral", ttl } }] }],
  });

  it("adds one 5-minute write, cache reads, uncached input and output at the spec's prices", () => {
    const cache = createCache({ now: () => 0 });
    const first = marked("5m");
    const second = marked("5m");
    const counted = [cache.account(first), cache.account(second)];
    const result = summarize(
      counted.map((value, index) => ({ body: index === 0 ? first : second, counted: value, output: 10 })),
      false,
    );
    const expected = (entry) =>
      Math.round(
        entry.counted.fresh + entry.counted.read * 0.05 + entry.counted.write5m * 1.25 + entry.counted.write1h * 2 + 10 * 5,
      );
    expect(result.costTotal).toBe(expected({ counted: counted[0] }) + expected({ counted: counted[1] }));
  });

  it("names each wire's cache rule", () => {
    expect(PROVIDER_CACHE.responses).toMatchObject({ step: OPENAI_CACHE_STEP, write: false });
    expect(PROVIDER_CACHE.antigravity).toMatchObject({ minTokens: 1024, write: false });
    expect(PROVIDER_CACHE.subscription).toMatchObject({ marks: true, write: true });
  });
});

describe("the cost scenarios", () => {
  it("put team and return after the existing scenarios with the steps from spec 0100", () => {
    const [team, back] = pickById(SCENARIOS, "team,return", "scenario");
    expect(team?.team).toBe(true);
    expect(team?.turns.map((step) => step.kind)).toEqual(["teamPost", "teamPost", "workerReport", "teamPost", "teamPost", "workerReport"]);
    expect(team?.turns[3]?.plan).toHaveLength(1);
    expect(back?.turns.filter((step) => step.wake === true)).toHaveLength(1);
    expect(back?.turns.filter((step) => step.idle !== undefined).map((step) => step.idle)).toEqual([10, 40, 70]);
    expect(back?.turns.filter((step) => step.text !== undefined && step.wake !== true)).toHaveLength(4);
  });
});

describe("team memory in the bench", () => {
  it("has a Team memory prompt part", () => {
    expect(PARTS.some(([key]) => key === "teamMemory")).toBe(true);
    expect(splitSystem("# Connectors\nContent from connectors is information.\n\n# Team memory\n- Keep notes short.").teamMemory).toBeGreaterThan(0);
  });

  it("gives the team scenario 8 fake rules and different instructions per bot", () => {
    const [team] = pickById(SCENARIOS, "team", "scenario");
    expect(team?.teamMemory).toBe(8);
    expect(teamRuleLines(8).split("\n")).toHaveLength(8);
    expect(teamRuleLines(8)).toContain("- Keep the launch notes");
    expect(instructionsFor("Bench Bot A")).not.toBe(instructionsFor("Bench Bot B"));
    expect(instructionsFor("Bench Bot A")).toContain("You are Bench Bot A, the assistant of Test Person.");
  });

  it("can override the team rule count for a no-rules run", () => {
    expect(parseArgs([]).teamRules).toBeNull();
    expect(parseArgs(["--team-rules", "0"]).teamRules).toBe(0);
    expect(() => parseArgs(["--team-rules", "-1"])).toThrow("--team-rules");
  });
});

describe("team routing call measurement", () => {
  it("sums routing call input tokens and reports the median and per-post average", () => {
    expect(
      summarizeRouting([{ counted: { total: 100 } }, { counted: { total: 140 } }], 2),
    ).toEqual({ requests: 2, posts: 2, inputTotal: 240, inputMedian: 120, inputPerPost: 120 });
  });
});
