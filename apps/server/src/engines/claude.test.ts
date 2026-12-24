import { describe, expect, it } from "vitest";
import { runDoctor } from "../cli/doctor.js";
import { claudeDoctorDetail, readClaudeSignIn } from "./index.js";
import { CLAUDE_ADAPTER_PACKAGE, CLAUDE_ADAPTER_VERSION, CLAUDE_ENGINE, claudeSessionFields } from "./claude.js";

describe("claude engine", () => {
  it("opens a session with Maru's tools only and none of the user's own Claude Code set-up", () => {
    const { options } = claudeSessionFields()._meta.claudeCode;
    expect(options.tools).toEqual([]);
    expect(options.allowedTools).toEqual(["mcp__maru"]);
    expect(options.settingSources).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.persistSession).toBe(false);
    expect(CLAUDE_ENGINE.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
  });

  it("asks Claude Code for no guess of the person's next message after a turn", () => {
    expect(claudeSessionFields()._meta.claudeCode.options.promptSuggestions).toBe(false);
  });

  it("persists a conversation session so a closed one can be loaded, and leaves a one-off unpersisted", () => {
    expect(claudeSessionFields("1h", true)._meta.claudeCode.options.persistSession).toBe(true);
    expect(claudeSessionFields("1h", false)._meta.claudeCode.options.persistSession).toBe(false);
  });

  it("drops the email from a sign-in payload", () => {
    const read = readClaudeSignIn({
      state: "authenticated",
      accounts: [
        {
          email: "person@example.com",
          label: "Person",
          _meta: { claudeCode: { kind: "account", plan: "pro" } },
        },
      ],
    });
    expect(read).toEqual({ signedIn: true, kind: "authenticated account pro" });
    expect(JSON.stringify(read)).not.toContain("person@example.com");
    expect(JSON.stringify(read)).not.toContain("Person");
  });

  it("treats a missing or signed-out status as signed out", () => {
    expect(readClaudeSignIn({ state: "unauthenticated" })).toEqual({ signedIn: false, kind: "unauthenticated" });
    expect(readClaudeSignIn({})).toEqual({ signedIn: false, kind: "missing" });
  });

  it("describes the pinned adapter with tools off", () => {
    const detail = claudeDoctorDetail({ installed: false, version: null });
    expect(detail).toContain(`${CLAUDE_ADAPTER_PACKAGE}@${CLAUDE_ADAPTER_VERSION}`);
    expect(detail).toContain("tools off");
    expect(detail).toContain("not installed");
  });

  it("adds an ok claude-code line to doctor", async () => {
    const checks = await runDoctor("/tmp/classify-doctor-missing");
    const claude = checks.find((check) => check.name === "claude-code");
    expect(claude?.ok).toBe(true);
    expect(claude?.detail).toContain(`${CLAUDE_ADAPTER_PACKAGE}@${CLAUDE_ADAPTER_VERSION}`);
    expect(claude?.detail).toContain("tools off");
  });
});
