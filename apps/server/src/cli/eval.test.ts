import { describe, expect, it } from "vitest";
import type { EvalJob } from "@chaeyn/classify-protocol";
import { formatEvalJob, parseEvalArgs } from "./eval.js";
import { UsageError } from "../daemon/errors.js";

const AT = "2027-01-02T03:04:05.000Z";

const JOB: EvalJob = {
  id: "eval-1",
  state: "completed",
  createdAt: AT,
  expiresAt: AT,
  decidedBy: "device:dev-1",
  decidedAt: AT,
  startedAt: AT,
  finishedAt: AT,
  stopReason: null,
  purpose: "bot-turn-eval",
  principal: "local",
  account: "acct-gateway",
  provider: "OpenGateway",
  model: "deepseek/deepseek-v4.1-flash-ultrafast",
  destination: "https://apis.opengateway.ai/v1",
  baselineRevision: "baseline",
  baselineSha256: "a".repeat(64),
  candidateRevision: "candidate",
  candidateSha256: "b".repeat(64),
  scoringRevision: "bot-turn-score-v2",
  pstackVersion: "0.15.51",
  pstackSha256: "c".repeat(64),
  budget: { trials: 342, steps: 2395, stepsPerTrial: 7, probes: 1 },
  progress: { trialsUsed: 342, stepsUsed: 2215, probesUsed: 1, authQuotaFailures: 0 },
  result: {
    provider: "OpenGateway",
    model: "deepseek/deepseek-v4.1-flash-ultrafast",
    purpose: "bot-turn-eval",
    conditions: [
      {
        condition: "baseline",
        revision: "baseline",
        fixturesSha256: "a".repeat(64),
        cases: 55,
        correct: 50,
        trials: 165,
        groups: [],
        caseScores: [],
        guideIdentifiers: [],
        usage: { input: 100, output: 10, cacheRead: null, cacheWrite: null, costUsd: null },
      },
      {
        condition: "candidate",
        revision: "candidate",
        fixturesSha256: "b".repeat(64),
        cases: 59,
        correct: 55,
        trials: 177,
        groups: [],
        caseScores: [],
        guideIdentifiers: ["why"],
        usage: { input: 200, output: 20, cacheRead: null, cacheWrite: null, costUsd: 0.25 },
      },
    ],
    guideIdentifiers: ["why"],
    usage: { input: 300, output: 30, cacheRead: null, cacheWrite: null, costUsd: 0.25 },
  },
};

describe("classify eval", () => {
  it("parses the person subcommands", () => {
    expect(parseEvalArgs(["request", "acct-gateway"])).toEqual({ action: "request", account: "acct-gateway" });
    expect(parseEvalArgs(["approve", "eval-1"])).toEqual({ action: "approve", id: "eval-1" });
    expect(parseEvalArgs(["deny", "eval-1"])).toEqual({ action: "deny", id: "eval-1" });
    expect(parseEvalArgs(["run", "eval-1", "acct-gateway"])).toEqual({ action: "run", id: "eval-1", account: "acct-gateway" });
    expect(parseEvalArgs(["show", "eval-1"])).toEqual({ action: "show", id: "eval-1" });
    expect(() => parseEvalArgs([])).toThrow(UsageError);
    expect(() => parseEvalArgs(["run", "eval-1"])).toThrow(UsageError);
    expect(() => parseEvalArgs(["show", "eval-1", "extra"])).toThrow(UsageError);
    expect(() => parseEvalArgs(["show", "--flag"])).toThrow(UsageError);
  });

  it("prints only sanitized job state, scores, guides, usage, and cost", () => {
    const text = formatEvalJob(JOB);
    expect(text).toContain("eval eval-1  completed  bot-turn-eval");
    expect(text).toContain("baseline 55 cases  50/165 correct  input 100  output 10  cost none  guides none");
    expect(text).toContain("candidate 59 cases  55/177 correct  input 200  output 20  cost 0.250000  guides why");
    expect(text).toContain("total input 300  output 30  cost 0.250000  guides why");
    expect(formatEvalJob({ ...JOB, state: "pending", result: null, decidedBy: null, decidedAt: null, startedAt: null, finishedAt: null })).toContain(
      "eval eval-1  pending  bot-turn-eval",
    );
  });
});
