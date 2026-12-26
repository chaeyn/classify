import { describe, expect, it, vi } from "vitest";
import { Cancelled } from "../types.js";
import { classifyAgent, isQuotaNotice } from "./classify.js";
import { AgentError, stepLimitExceededError } from "./error.js";

describe("classify agent", () => {
  it("stops on cancel and does not retry", () => {
    expect(classifyAgent(new Cancelled()).failure).toBe("cancelled");
    expect(classifyAgent(new Cancelled()).action).toBe("stop");
  });

  it("skips an account until sign-in and strips an email", () => {
    const failure = classifyAgent(new AgentError("Authentication required for person@example.com", -32000, null));
    expect(failure.failure).toBe("auth");
    expect(failure.action).toBe("skip");
    expect(failure.skip).toBe("until-fixed");
    expect(failure.message).not.toContain("person@example.com");
    expect(failure.message).toContain("[redacted]");
  });

  it("sorts quota, rate limit, overload, and an unknown model", () => {
    expect(classifyAgent(new Error("usage limit reached")).failure).toBe("quota");
    expect(classifyAgent(new Error("rate limit")).action).toBe("retry");
    expect(classifyAgent(new Error("overloaded")).failure).toBe("overload");
    expect(classifyAgent(new Error("model not found")).action).toBe("skip");
  });

  it("reads the plan limit and its reset from Claude Code's turn failure", () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const resetsAt = new Date(reset * 1000).toISOString();
    const failure = classifyAgent(
      new AgentError("You've hit your limit · resets 3pm", -32603, null, {
        errorKind: "rate_limit",
        rateLimit: { status: "rejected", rateLimitType: "five_hour", resetsAt: reset },
      }),
    );
    expect(failure).toEqual({
      failure: "quota",
      action: "skip",
      retryAfterSeconds: null,
      message: `Claude usage limit reached, resets at ${resetsAt}`,
      skip: "ten-minutes",
      until: resetsAt,
    });
  });

  it("reads the plan limit from the CLI's words when no reset is known", () => {
    for (const words of [
      "You've hit your limit · resets 3pm",
      "You've reached your weekly limit",
      "Claude AI usage limit reached|1700000000",
      "Internal error: You've hit your weekly limit · resets Dec 10, 1am (UTC)",
    ]) {
      expect(classifyAgent(new AgentError(words, -32603, null))).toEqual({
        failure: "quota",
        action: "skip",
        retryAfterSeconds: null,
        message: "Claude usage limit reached",
        skip: "ten-minutes",
      });
    }
  });

  it("classifies the Antigravity quota notice and skips until its reset", () => {
    const now = Date.now();
    const failure = classifyAgent(
      new AgentError(
        "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 59m37s.",
        null,
        null,
        undefined,
        "antigravity",
      ),
    );
    expect(failure.failure).toBe("quota");
    expect(failure.action).toBe("skip");
    expect(failure.skip).toBe("ten-minutes");
    expect(failure.message).toContain("Individual quota reached");
    const delay = Date.parse(failure.until ?? "") - now;
    expect(delay).toBeGreaterThanOrEqual(59 * 60_000 + 37_000 - 1_000);
    expect(delay).toBeLessThanOrEqual(59 * 60_000 + 37_000 + 1_000);
  });

  it("classifies an Antigravity quota notice without a reset for ten minutes", () => {
    for (const words of [
      "Individual quota reached.",
      "⚠ Individual quota reached.\nPlease upgrade your subscription to increase your limits.",
      "Please upgrade your subscription to increase your limits.",
    ]) {
      expect(classifyAgent(new AgentError(words, null, null, undefined, "antigravity"))).toEqual({
        failure: "quota",
        action: "skip",
        retryAfterSeconds: null,
        message: words.replace(/\s+/g, " ").trim(),
        skip: "ten-minutes",
      });
    }
  });

  it("marks an Antigravity third-party quota error limited until its parsed reset", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-10T09:00:00.000Z"));
    try {
      const message =
        "Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 15h15m58s";
      const until = new Date(Date.parse("2026-03-10T09:00:00.000Z") + (15 * 3600 + 15 * 60 + 58) * 1000).toISOString();
      const failure = classifyAgent(new AgentError(message, -32603, null, undefined, "antigravity"));
      expect(failure).toMatchObject({
        failure: "quota",
        action: "skip",
        skip: "ten-minutes",
        until,
      });
      expect(failure.message).toContain("Third-party quota reached");
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a third-party quota error without a reset duration as a quota skip", () => {
    const failure = classifyAgent(new AgentError("Third-party quota reached.", -32603, null, undefined, "antigravity"));
    expect(failure).toMatchObject({ failure: "quota", action: "skip", skip: "ten-minutes" });
    expect(failure.until).toBeUndefined();
  });

  it("catches both Antigravity quota notices when they arrive as a reply", () => {
    expect(isQuotaNotice("⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 59m37s.")).toBe(true);
    expect(isQuotaNotice("Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 15h15m58s")).toBe(true);
    expect(isQuotaNotice("Third-party quota reached.")).toBe(true);
    expect(isQuotaNotice("a normal answer")).toBe(false);
  });

  it("does not call a rejected window on overage a plan limit", () => {
    const failure = classifyAgent(
      new AgentError("rate limit", -32603, null, {
        errorKind: "rate_limit",
        rateLimit: { status: "rejected", overageStatus: "allowed", rateLimitType: "five_hour" },
      }),
    );
    expect(failure.failure).toBe("rate_limit");
    expect(failure.action).toBe("retry");
  });

  it("stops a refusal and compacts a long prompt", () => {
    expect(classifyAgent({ stop: "refusal", message: "no" }).action).toBe("stop");
    expect(classifyAgent(new Error("prompt is too long")).action).toBe("compact");
  });

  it("stops at the step limit and does not retry", () => {
    const failure = classifyAgent(new AgentError("invalid request: the step limit was reached", null, null));
    expect(failure.failure).toBe("invalid_request");
    expect(failure.action).toBe("stop");
  });

  it("skips Antigravity for the turn with a readable error after a step-limit stop", () => {
    const expected = {
      failure: "invalid_request",
      action: "skip",
      retryAfterSeconds: null,
      message: "Antigravity stopped after too many steps in one turn",
      skip: "none",
    };
    expect(classifyAgent(stepLimitExceededError({ name: "antigravity", label: "Antigravity" }))).toEqual(expected);
    expect(classifyAgent(new AgentError("invalid request: the step limit was reached", -32602, null, undefined, "antigravity"))).toEqual(expected);
  });

  it("retries a transport failure and refuses a normal stop", () => {
    expect(classifyAgent(new Error("socket hang up")).failure).toBe("network");
    expect(() => classifyAgent({ stop: "end" })).toThrow(/classify does not apply/);
  });
});
