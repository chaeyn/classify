import { describe, expect, it } from "vitest";
import { STEP_PURPOSE_MAX, type WorkStepKind } from "@chaeyn/classify-protocol";
import { deriveStepMeta, stepToolName } from "./step-meta.js";

function kindOf(tool: string, extra: { readonly acpKind?: string; readonly arguments?: unknown; readonly rawInput?: unknown } = {}): WorkStepKind {
  return deriveStepMeta({ tool, ...extra }).kind;
}

describe("deriveStepMeta kind", () => {
  it("maps classify and provider-native tool names", () => {
    const cases: readonly (readonly [string, WorkStepKind])[] = [
      ["shell", "shell"],
      ["Bash", "shell"],
      ["bash", "shell"],
      ["exec", "shell"],
      ["command", "shell"],
      ["process", "shell"],
      ["exec_command", "shell"],
      ["run_terminal_command", "shell"],
      ["mcp__maru__shell", "shell"],
      ["Run mcp_maru_bash?", "shell"],
      ["edit", "edit"],
      ["write", "edit"],
      ["Edit", "edit"],
      ["Write", "edit"],
      ["MultiEdit", "edit"],
      ["NotebookEdit", "edit"],
      ["apply_patch", "edit"],
      ["search_replace", "edit"],
      ["read", "read"],
      ["Read", "read"],
      ["read_file", "read"],
      ["list_dir", "read"],
      ["File DESIGN.md", "read"],
      ["search", "search"],
      ["search_files", "search"],
      ["grep", "search"],
      ["Grep", "search"],
      ["rg", "search"],
      ["glob", "search"],
      ["Glob", "search"],
      ["ToolSearch", "search"],
      ["history", "search"],
      ["web_search", "web"],
      ["web_fetch", "web"],
      ["WebSearch", "web"],
      ["WebFetch", "web"],
      ["browser", "web"],
      ["mac_screenshot", "screen"],
      ["screenshot", "screen"],
      ["iphone_screenshot", "screen"],
      ["browser_screenshot", "screen"],
      ["browser_snapshot", "screen"],
      ["snapshot", "screen"],
      ["connector_search", "connector"],
      ["connector_call", "connector"],
      ["mcp__maru__connector_call", "connector"],
      ["mcp__github__create_issue", "connector"],
      ["mcp.github.create_issue", "connector"],
      ["Run mcp_github_create_issue?", "connector"],
      ["worker", "worker"],
      ["sessions_spawn", "worker"],
      ["Task", "worker"],
      ["Agent", "worker"],
      ["memory_search", "memory"],
      ["memory_get", "memory"],
      ["unknown_tool", "other"],
      ["mcp__maru__mystery", "other"],
    ];
    for (const [tool, kind] of cases) expect(kindOf(tool), tool).toBe(kind);
  });

  it("maps ACP kinds when the tool title is unknown", () => {
    const cases: readonly (readonly [string, WorkStepKind])[] = [
      ["execute", "shell"],
      ["edit", "edit"],
      ["move", "edit"],
      ["delete", "edit"],
      ["read", "read"],
      ["search", "search"],
      ["fetch", "web"],
      ["other", "other"],
    ];
    for (const [acpKind, kind] of cases) expect(kindOf("Some tool title", { acpKind }), acpKind).toBe(kind);
    expect(kindOf("Read", { acpKind: "edit" })).toBe("read");
  });

  it("maps skill tools and read calls of skill paths", () => {
    expect(kindOf("Skill", { arguments: { skill: "ui-audit" } })).toBe("skill");
    expect(kindOf("skill")).toBe("skill");
    expect(kindOf("Read", { arguments: JSON.stringify({ file_path: "skill:" }) })).toBe("skill");
    expect(kindOf("mcp__maru__read", { arguments: { path: "skill:ui-audit" } })).toBe("skill");
    expect(kindOf("list_dir", { arguments: { path: "skill:ui-audit" } })).toBe("skill");
    expect(kindOf("Read", { arguments: { path: "skill:notes" } })).toBe("skill");
    expect(kindOf("Read", { arguments: { path: "notes/skills.md" } })).toBe("read");
  });

  it("strips ACP running titles and the maru MCP prefix", () => {
    expect(stepToolName("Run mcp__maru__shell")).toBe("shell");
    expect(stepToolName("Running Read")).toBe("Read");
    expect(stepToolName("Run mcp_maru_read?")).toBe("read");
    expect(stepToolName("MCP Tool read")).toBe("read");
    expect(stepToolName("mcp_github_create_issue")).toBe("mcp_github_create_issue");
  });
});

describe("deriveStepMeta purpose", () => {
  it("takes the first usable argument purpose", () => {
    expect(deriveStepMeta({ tool: "shell", arguments: { command: "ls", description: "List the workspace files" } }).purpose).toBe(
      "List the workspace files",
    );
    expect(
      deriveStepMeta({
        tool: "shell",
        arguments: JSON.stringify({ description: "First", purpose: "Second", toolSummary: "Third" }),
      }).purpose,
    ).toBe("First");
    expect(deriveStepMeta({ tool: "shell", arguments: { purpose: "Second", toolSummary: "Third" } }).purpose).toBe("Second");
    expect(deriveStepMeta({ tool: "shell", arguments: { toolSummary: "Third" } }).purpose).toBe("Third");
  });

  it("prefers ACP rawInput toolSummary and description", () => {
    expect(
      deriveStepMeta({ tool: "Run shell", rawInput: { description: "From description", toolSummary: "From summary" } }).purpose,
    ).toBe("From summary");
    expect(deriveStepMeta({ tool: "Run shell", rawInput: { description: "From description" } }).purpose).toBe("From description");
    expect(deriveStepMeta({ tool: "Run shell", rawInput: { toolSummary: "From summary" } }).purpose).toBe("From summary");
  });

  it("uses an explicit purpose when provided and skips unusable candidates", () => {
    expect(deriveStepMeta({ tool: "read", arguments: { description: "https://example.com/only" }, purpose: "Open the notes" }).purpose).toBe(
      "Open the notes",
    );
    expect(
      deriveStepMeta({ tool: "read", arguments: { description: "{}", purpose: "Read the config", toolSummary: "Third" } }).purpose,
    ).toBe("Read the config");
  });

  it("collapses whitespace to one line and clips to the protocol limit", () => {
    expect(deriveStepMeta({ tool: "shell", arguments: { description: "  Run\n  the\t\t tests  " } }).purpose).toBe("Run the tests");
    const long = deriveStepMeta({ tool: "shell", arguments: { description: "x".repeat(200) } }).purpose;
    expect(long).toBe("x".repeat(STEP_PURPOSE_MAX));
  });

  it("redacts and rejects secrets", () => {
    expect(deriveStepMeta({ tool: "shell", arguments: { description: "Use token=abcd1234" } }).purpose).toBeUndefined();
    expect(deriveStepMeta({ tool: "shell", arguments: { description: "Authorization: Bearer abc.def" } }).purpose).toBeUndefined();
    expect(deriveStepMeta({ tool: "shell", arguments: { description: "Check the token settings" } }).purpose).toBe(
      "Check the token settings",
    );
  });

  it("rejects raw JSON, bare URLs, paths, and empty values", () => {
    const rejected: readonly unknown[] = [
      '{"command":"ls"}',
      '["ls"]',
      "https://example.com/path",
      "http://example.com",
      "/home/test/notes.md",
      "./notes.md",
      "src/app.ts",
      "notes.md",
      "   ",
      "",
      1,
    ];
    for (const description of rejected) {
      expect(deriveStepMeta({ tool: "shell", arguments: { description } }).purpose, String(description)).toBeUndefined();
    }
    expect(deriveStepMeta({ tool: "shell", arguments: { description: "Read notes.md" } }).purpose).toBe("Read notes.md");
  });

  it("never derives a purpose from output or summary fields", () => {
    expect(deriveStepMeta({ tool: "shell", arguments: { command: "ls", summary: "ran ls", result: "files" } }).purpose).toBeUndefined();
  });
});
