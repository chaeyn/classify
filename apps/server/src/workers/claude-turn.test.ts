import { describe, expect, it } from "vitest";
import { claudeWatch, readClaudeError, readClaudeScreen, type ClaudeDecision, type ClaudeWatch } from "./claude-turn.js";

function decide(overrides: Partial<ClaudeWatch>): ClaudeDecision {
  return claudeWatch({
    status: "running",
    run: "running",
    resultEnded: false,
    transcriptEnded: false,
    screen: "unknown",
    followUp: false,
    resumed: false,
    error: null,
    quiet: false,
    ...overrides,
  });
}

describe("readClaudeScreen", () => {
  it("treats a spinner as working even when the input box is empty", () => {
    const screen = "│ ❯                                      │\n✻ Thinking…\nesc to interrupt";
    expect(readClaudeScreen(screen)).toBe("working");
  });

  it("treats an empty input box as idle", () => {
    expect(readClaudeScreen("╭────────────────╮\n│ ❯              │\n╰────────────────╯\n")).toBe("idle");
    expect(readClaudeScreen("> \n")).toBe("idle");
  });

  it("treats an idle prompt with a completed elapsed status and footer as idle", () => {
    const screen = [
      "● All done.",
      "",
      "✻ Brewed for 11s",
      "──────────",
      "❯ ",
      "──────────",
      "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
    ].join("\n");
    expect(readClaudeScreen(screen)).toBe("idle");
    expect(readClaudeScreen("● Done.\n\n✻ Worked for 10h 3m\n\n❯ \n")).toBe("idle");
  });

  it("treats an active spinner with elapsed tokens as working even with the footer", () => {
    const screen = [
      "● Running the tests",
      "✻ Wrangling… (3s · ↓ 120 tokens)",
      "──────────",
      "❯ ",
      "──────────",
      "  ⏵⏵ auto mode on · esc to interrupt",
    ].join("\n");
    expect(readClaudeScreen(screen)).toBe("working");
    expect(readClaudeScreen("✢ Unraveling… (2m 15s · thinking)\n❯ \n")).toBe("working");
  });

  it("does not treat a trust question or a ready line as idle", () => {
    expect(readClaudeScreen("❯ No, exit\n  Yes, I trust this folder\n")).toBe("unknown");
    expect(readClaudeScreen("ready\n")).toBe("unknown");
    expect(readClaudeScreen("API Error: The response stopped arriving\n")).toBe("unknown");
  });
});

describe("claudeWatch", () => {
  it("keeps a spinning worker running after an end_turn and with no result files", () => {
    expect(decide({ screen: "working", transcriptEnded: true, quiet: true })).toMatchObject({
      run: "running",
      turnEnded: false,
      reopen: false,
      signal: null,
      stalled: false,
    });
  });

  it("treats a spinner as proof the window is alive when the run looked interrupted", () => {
    expect(decide({ status: "running", run: "interrupted", screen: "working" })).toMatchObject({
      run: "running",
      turnEnded: false,
      reopen: false,
    });
    expect(decide({ status: "done", run: "interrupted", screen: "working", transcriptEnded: true })).toMatchObject({
      run: "running",
      turnEnded: false,
      reopen: true,
      signal: null,
    });
  });

  it("ends an idle prompt only together with end_turn", () => {
    expect(decide({ screen: "idle", transcriptEnded: true })).toEqual({
      run: "running",
      turnEnded: true,
      reopen: false,
      signal: "transcript",
      detail: "end_turn",
      resumed: false,
      stalled: false,
    });
    expect(decide({ screen: "idle" })).toMatchObject({ turnEnded: false, signal: null });
  });

  it("ends on result files even while a spinner is up", () => {
    expect(decide({ screen: "working", resultEnded: true, transcriptEnded: true })).toMatchObject({
      run: "running",
      turnEnded: true,
      reopen: false,
      signal: "run-fact",
      detail: "result",
    });
  });

  it("does not end on end_turn when the screen is not the idle prompt", () => {
    expect(decide({ screen: "unknown", transcriptEnded: true })).toMatchObject({ turnEnded: false, signal: null, run: "running" });
  });

  it("keeps a confirmed dead window as a run-fact end", () => {
    expect(decide({ run: "interrupted", screen: "unknown" })).toMatchObject({
      run: "interrupted",
      turnEnded: false,
      signal: "run-fact",
      detail: "interrupted",
    });
    expect(decide({ run: "gone", screen: "unknown" })).toMatchObject({ run: "gone", signal: "run-fact", detail: "gone" });
  });

  it("does not let a stale end_turn finish a follow-up that has not left it", () => {
    expect(decide({ screen: "idle", transcriptEnded: true, followUp: true, resumed: false })).toMatchObject({
      turnEnded: false,
      signal: null,
      resumed: false,
    });
    expect(decide({ screen: "idle", transcriptEnded: true, followUp: true, resumed: true })).toMatchObject({
      turnEnded: true,
      signal: "transcript",
      resumed: true,
    });
  });

  it("remembers that a follow-up left its old end once the screen works or the transcript moves", () => {
    expect(decide({ followUp: true, screen: "working", transcriptEnded: true }).resumed).toBe(true);
    expect(decide({ followUp: true, transcriptEnded: false, screen: "idle" }).resumed).toBe(true);
    expect(decide({ followUp: false, screen: "working", transcriptEnded: true }).resumed).toBe(false);
  });

  it("lets a real process exit finish even while the screen still spins", () => {
    expect(decide({ run: "succeeded", screen: "working", transcriptEnded: true })).toMatchObject({
      run: "succeeded",
      turnEnded: false,
      reopen: false,
      signal: "run-fact",
      detail: "succeeded",
    });
  });
});

const EAI = "API Error: Can't reach the API server (EAI_AGAIN)";

describe("readClaudeError", () => {
  it("reads the API Error line Claude Code leaves above an idle prompt", () => {
    expect(readClaudeError(`⏺ ${EAI}\n\n╭────────────╮\n│ ❯          │\n╰────────────╯\n`)).toBe(EAI);
    expect(readClaudeError("  ⎿  API Error: 529 Overloaded\n")).toBe("API Error: 529 Overloaded");
    expect(readClaudeError("API Error: 429 rate limited\nAPI Error: ECONNRESET\n")).toBe("API Error: ECONNRESET");
  });

  it("ignores the words in prose and an error the person already answered", () => {
    expect(readClaudeError("The EAI_AGAIN code means a DNS failure\n")).toBeNull();
    expect(readClaudeError("● I saw an API Error earlier\n")).toBeNull();
    expect(readClaudeError(`⏺ ${EAI}\n│ ❯ continue │\n✻ Thinking…\n`)).toBeNull();
  });
});

describe("claudeWatch on an API error and a quiet pane", () => {
  it("fails a worker whose turn stopped on an API error at an idle prompt", () => {
    expect(decide({ screen: "idle", error: EAI })).toMatchObject({ run: "failed", turnEnded: false, signal: "run-fact", detail: EAI });
    expect(decide({ screen: "unknown", error: EAI })).toMatchObject({ run: "failed", detail: EAI });
  });

  it("keeps a worker running while Claude Code retries behind a spinner", () => {
    expect(decide({ screen: "working", error: EAI })).toMatchObject({ run: "running", signal: null });
  });

  it("lets a finished turn win over an old error in the scrollback", () => {
    expect(decide({ screen: "idle", transcriptEnded: true, error: EAI })).toMatchObject({ run: "running", turnEnded: true });
  });

  it("waits for a follow-up to leave its old state before it trusts an error", () => {
    expect(decide({ screen: "idle", error: EAI, followUp: true, resumed: false })).toMatchObject({ run: "running" });
  });

  it("never reports a dead engine as running because the screen is readable", () => {
    expect(decide({ run: "gone", screen: "idle" })).toMatchObject({ run: "gone", signal: "run-fact", detail: "gone" });
    expect(decide({ run: "interrupted", screen: "idle", error: EAI })).toMatchObject({ run: "interrupted", detail: "interrupted" });
  });

  it("stalls a quiet worker on an idle or ambiguous pane", () => {
    expect(decide({ screen: "idle", quiet: true })).toMatchObject({ run: "running", stalled: true });
    expect(decide({ screen: "unknown", quiet: true })).toMatchObject({ stalled: true });
    expect(decide({ screen: "working", quiet: true })).toMatchObject({ stalled: false });
    expect(decide({ screen: "idle", quiet: false })).toMatchObject({ stalled: false });
  });

  it("surfaces an ambiguous finished turn as stale instead of spinning or marking success", () => {
    expect(decide({ screen: "unknown", transcriptEnded: true, quiet: true })).toMatchObject({
      run: "running",
      turnEnded: false,
      signal: null,
      detail: null,
      stalled: true,
    });
    expect(decide({ screen: "unknown", transcriptEnded: true })).toMatchObject({
      run: "running",
      turnEnded: false,
      stalled: false,
    });
  });
});
