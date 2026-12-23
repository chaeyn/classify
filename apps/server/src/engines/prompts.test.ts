import { describe, expect, it } from "vitest";
import { PERMISSION_MODES } from "@chaeyn/classify-protocol";
import { acceptKeys, ENGINES, launchArgs, modelArgs, screenMatch, screenPrompt, type EnginePrompt } from "./worker.js";

const CLAUDE_TRUST = ` Accessing workspace:
 /srv/work/demo
 Quick safety check: Is this a project you created or one you trust? (Like your
 own code, a well-known open source project, or work from your team). If not,
 take a moment to review what's in this folder first.
 ❯ No, exit
   Yes, I trust this folder
 Enter to confirm · Esc to cancel`;

const CLAUDE_BYPASS = ` WARNING: Claude Code running in Bypass Permissions mode
 In Bypass Permissions mode, Claude Code will not ask for your approval before
 running potentially dangerous commands.
 ❯ 1. No, exit
   2. Yes, I accept
 Enter to confirm · Esc to cancel`;

const CLAUDE_THEME = ` Let's get started.
 Choose the text style that looks best with your terminal
 To change this later, run /theme
 ❯ ✔ Auto (match terminal)
     Dark mode
     Light mode`;

const CLAUDE_LOGIN = ` Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.
 Select login method:
 ❯ 1. Claude account with subscription · Individual, Team, or Enterprise
   2. Anthropic Console account · API usage billing`;

const CLAUDE_NOTICE = ` Security notes:
 1. Claude can make mistakes
 Press Enter to continue…`;

const CLAUDE_WORKING = `⏺ Reading the test files
✻ Churned for 6s
❯
  ⏵⏵ accept edits on (shift+tab to cycle)`;

const CODEX_MODEL = `• Hook failed
■ The 'model-x' model is not supported when using Codex with a ChatGPT
account.
› Ask Codex to do anything
  model-x default · /srv/work/demo`;

describe("the model a Worker is started with", () => {
  it("goes to Claude Code and Codex as their own flag", () => {
    expect(modelArgs(ENGINES.claude, "model-a")).toEqual(["--model", "model-a"]);
    expect(modelArgs(ENGINES.codex, "model-a")).toEqual(["--model", "model-a"]);
  });

  it("adds nothing with no model, or for an engine that takes none", () => {
    expect(modelArgs(ENGINES.codex, undefined)).toEqual([]);
    expect(modelArgs(ENGINES.codex, null)).toEqual([]);
    expect(modelArgs(ENGINES.grok, "model-a")).toEqual([]);
  });
});

describe("a screen that waits on a person", () => {
  it("names Claude Code's trust question", () => {
    expect(screenPrompt(ENGINES.claude, CLAUDE_TRUST)).toBe(
      "Claude Code asks whether to trust this folder. Open the terminal and answer it.",
    );
  });

  it("names Claude Code's Bypass Permissions warning", () => {
    expect(screenPrompt(ENGINES.claude, CLAUDE_BYPASS)).toBe(
      "Claude Code asks to confirm Bypass Permissions mode. Open the terminal and answer it.",
    );
  });

  it("names a permission question", () => {
    expect(screenPrompt(ENGINES.claude, "Bash command\n  rm notes.txt\n Do you want to proceed?\n ❯ 1. Yes")).toBe(
      "Claude Code asks for permission. Open the terminal and answer it.",
    );
    expect(screenPrompt(ENGINES.codex, "Would you like to run the following command?\n  $ rm notes.txt")).toBe(
      "Codex asks for permission. Open the terminal and answer it.",
    );
  });

  it("names a Codex model the account may not use", () => {
    expect(screenPrompt(ENGINES.codex, CODEX_MODEL)).toContain("Codex cannot use its default model with this account.");
  });

  it("says nothing while the CLI works, and for an engine with no screen", () => {
    expect(screenPrompt(ENGINES.claude, CLAUDE_WORKING)).toBeNull();
    expect(screenPrompt(ENGINES.codex, "• Ran npm test\n› Ask Codex to do anything")).toBeNull();
    expect(screenPrompt(ENGINES.grok, CLAUDE_TRUST)).toBeNull();
  });
});

describe("a question Maru answers itself", () => {
  const promptOf = (engine: "claude" | "codex", screen: string): EnginePrompt => {
    const prompt = screenMatch(ENGINES[engine], screen);
    if (prompt === null) throw new Error("no prompt");
    return prompt;
  };

  it("moves Claude Code's cursor to trusting the folder and confirms", () => {
    expect(acceptKeys(promptOf("claude", CLAUDE_TRUST), CLAUDE_TRUST)).toEqual(["Down", "Enter"]);
  });

  it("confirms at once when the cursor is already on yes, and moves up when yes is above", () => {
    const yesFirst = CLAUDE_TRUST.replace(" ❯ No, exit\n   Yes, I trust this folder", " ❯ Yes, I trust this folder\n   No, exit");
    expect(acceptKeys(promptOf("claude", yesFirst), yesFirst)).toEqual(["Enter"]);
    const below = CLAUDE_TRUST.replace(" ❯ No, exit\n   Yes, I trust this folder", "   Yes, I trust this folder\n ❯ No, exit");
    expect(acceptKeys(promptOf("claude", below), below)).toEqual(["Up", "Enter"]);
  });

  it("accepts Claude Code's Bypass Permissions warning", () => {
    expect(acceptKeys(promptOf("claude", CLAUDE_BYPASS), CLAUDE_BYPASS)).toEqual(["Down", "Enter"]);
  });

  it("keeps the checked theme on Claude Code's first-run theme picker", () => {
    expect(acceptKeys(promptOf("claude", CLAUDE_THEME), CLAUDE_THEME)).toEqual(["Enter"]);
  });

  it("presses Enter on a Claude Code notice that waits for it", () => {
    expect(acceptKeys(promptOf("claude", CLAUDE_NOTICE), CLAUDE_NOTICE)).toEqual(["Enter"]);
  });

  it("leaves Claude Code's login screen to a person", () => {
    expect(screenPrompt(ENGINES.claude, CLAUDE_LOGIN)).toMatch(/not signed in/);
    expect(acceptKeys(promptOf("claude", CLAUDE_LOGIN), CLAUDE_LOGIN)).toBeNull();
  });

  it("starts Claude Code in bypass mode only for full, so no other mode meets the warning", () => {
    for (const mode of PERMISSION_MODES) {
      const bypass = launchArgs(ENGINES.claude, mode)?.includes("--dangerously-skip-permissions") === true;
      expect(bypass).toBe(mode === "full");
    }
  });

  it("answers Codex's trust question", () => {
    const screen = "> You are in /srv/work/demo\n  Do you trust the contents of this directory?\n› 1. Yes, continue\n  2. No, quit";
    expect(acceptKeys(promptOf("codex", screen), screen)).toEqual(["Enter"]);
  });

  it("leaves a permission question, and a screen with no cursor, to a person", () => {
    const ask = "Bash command\n  rm notes.txt\n Do you want to proceed?\n ❯ 1. Yes";
    expect(acceptKeys(promptOf("claude", ask), ask)).toBeNull();
    const bare = CLAUDE_TRUST.replace("❯", " ");
    expect(acceptKeys(promptOf("claude", bare), bare)).toBeNull();
  });
});
