import { describe, expect, it } from "vitest";

import { CASES } from "../src/loop/bot-turn-eval/cases.js";
import { EVAL_CASES, LIVE_SCENARIOS, MIXED, MODELS, PRICES, claudeLoginCopy, dollars, emptyUsage, equivalent, inputOf, kindOf, parseArgs, readUsage, requestSummary, runTotals, spread, sseFrames, summary } from "./cost-live.mjs";
import { SCENARIOS } from "./tokens.mjs";

const sse = (frames) => frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("");
const start = {
  type: "message_start",
  message: { usage: { input_tokens: 3, cache_read_input_tokens: 100, cache_creation_input_tokens: 50, cache_creation: { ephemeral_1h_input_tokens: 40, ephemeral_5m_input_tokens: 10 }, output_tokens: 1 } },
};
const opus = MODELS[0];

describe("live cost bench", () => {
  it("reads both cache lifetimes and the final output count from a stream", () => {
    const usage = readUsage(sseFrames(sse([start, { type: "message_delta", usage: { output_tokens: 20 } }])));
    expect(usage).toEqual({ uncached: 3, read: 100, write5m: 10, write1h: 40, output: 20 });
    expect(inputOf(usage)).toBe(153);
  });

  it("prices every measured model, and Opus 5.5 at its list price", () => {
    expect(MODELS.filter((entry) => PRICES[entry.model] === undefined)).toEqual([]);
    const usage = { uncached: 1_000_000, read: 1_000_000, write5m: 1_000_000, write1h: 1_000_000, output: 1_000_000 };
    expect(dollars("claude-opus-5-5", usage)).toBeCloseTo(4 + 0.2 + 5 + 8 + 20);
    expect(equivalent("claude-opus-5-5", usage)).toBeCloseTo((37.2 / 4) * 1_000_000);
    expect(dollars("unknown", usage)).toBeNull();
  });

  it("tells a turn request from a helper request", () => {
    expect(kindOf({ tools: [{ name: "mcp__maru__read" }], messages: [] })).toBe("turn");
    expect(kindOf({ tools: [], messages: [] })).toBe("turn");
    expect(kindOf({ tools: [], messages: [], output_config: { format: { type: "json_schema" } } })).toBe("helper");
  });

  it("adds helper requests apart from the turn and counts failed turns", () => {
    const request = (kind) => ({ status: 200, kind, model: opus.model, usage: { ...emptyUsage(), uncached: 1000 } });
    const run = {
      turns: [
        { state: "done", steps: 2, stored: null, firstToken: 10, requests: [request("turn"), request("helper"), { status: 529, kind: "turn" }] },
        { state: "error", steps: 0, stored: null, firstToken: null, requests: [] },
      ],
      late: [],
    };
    expect(runTotals(opus, run)).toMatchObject({ requests: 1, input: 1000, dollars: 0.004, extraRequests: 1, extraDollars: 0.004, failed: 1, steps: 2, firstToken: 10 });
    expect(summary(opus, [run, run]).input).toEqual({ median: 1000, min: 1000, max: 1000 });
  });

  it("spreads the turn requests of every run and leaves helpers out", () => {
    const request = (kind, uncached, firstToken) => ({ status: 200, kind, model: opus.model, firstToken, usage: { ...emptyUsage(), uncached, write1h: 10 } });
    const run = { turns: [{ requests: [request("turn", 10, 100), request("helper", 9000, 1)] }, { requests: [request("turn", 30, 300)] }], late: [request("turn", 20, 200)] };
    const found = requestSummary(opus, [run]);
    expect(found).toMatchObject({ count: 3, input: { median: 30, min: 20, max: 40 }, write1h: { median: 10 }, firstToken: { median: 200, min: 100, max: 300 } });
    expect(found.equivalent.median).toBe(40);
    expect(requestSummary(opus, [])).toEqual({ count: 0 });
  });

  it("copies a Claude login without the refresh token", () => {
    const copy = claudeLoginCopy(JSON.stringify({ claudeAiOauth: { accessToken: "a", refreshToken: "r", refreshTokenExpiresAt: 2, expiresAt: 1, subscriptionType: "max" }, other: { secret: "s" } }));
    expect(copy).toEqual({ claudeAiOauth: { accessToken: "a", expiresAt: 1, subscriptionType: "max" } });
    expect(() => claudeLoginCopy("{}")).toThrow("no signed-in subscription");
  });

  it("turns the proxy off and the restarts on only when asked", () => {
    const base = ["--model", "opus", "--json", "out.json"];
    expect(parseArgs(base)).toMatchObject({ direct: false, restart: false, runs: 5, scenario: "chat,tools,memory" });
    expect(parseArgs([...base, "--proxy", "off", "--restart", "on"])).toMatchObject({ direct: true, restart: true });
    expect(() => parseArgs([...base, "--restart", "maybe"])).toThrow("--restart <on,off>");
  });

  it("uses the stored turn usage when the engine shows no requests", () => {
    const run = { turns: [{ state: "done", steps: 0, stored: { ...emptyUsage(), uncached: 10, read: 5 }, firstToken: 1, requests: [] }], late: [] };
    expect(runTotals(MODELS[2], run)).toMatchObject({ requests: null, input: 15 });
  });

  it("keeps the fixed scenarios and eval cases", () => {
    expect(LIVE_SCENARIOS.every((id) => SCENARIOS.some((scenario) => scenario.id === id))).toBe(true);
    expect(EVAL_CASES.filter((id) => !CASES.some((item) => item.id === id))).toEqual([]);
    expect(MIXED.turns.filter((turn) => turn.worker !== undefined)).toHaveLength(2);
    expect(spread([3, null, 1, 2])).toEqual({ median: 2, min: 1, max: 3 });
  });
});
