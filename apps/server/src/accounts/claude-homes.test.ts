import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approveClaudeApiKey, claudeHomePath, createClaudeHome, prepareClaudeHome, setClaudeHomesRoot } from "./claude-homes.js";

let dir = "";
let defaults = "";
let home = "";

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "classify-claude-homes-"));
  defaults = join(dir, "default-claude");
  mkdirSync(defaults);
  setClaudeHomesRoot(join(dir, "data"));
  await createClaudeHome("acct-1");
  home = claudeHomePath("acct-1") ?? "";
});

afterEach(() => {
  setClaudeHomesRoot(null);
  rmSync(dir, { recursive: true, force: true });
});

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(join(home, name), "utf8"));
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value));
}

describe("prepareClaudeHome", () => {
  it("seeds a new account folder from the default settings", async () => {
    writeJson(join(defaults, "settings.json"), {
      theme: "dark",
      hooks: { Stop: [] },
      extraKnownMarketplaces: { "test-plugins": { source: { source: "github", repo: "example/plugins" } } },
      enabledPlugins: { "kit@test-plugins": true },
    });
    await prepareClaudeHome("acct-1", defaults);
    expect(readJson(".claude.json")).toEqual({ hasCompletedOnboarding: true });
    expect(readJson("settings.json")).toEqual({
      theme: "dark",
      skipDangerousModePermissionPrompt: true,
      extraKnownMarketplaces: { "test-plugins": { source: { source: "github", repo: "example/plugins" } } },
      enabledPlugins: { "kit@test-plugins": true },
    });
    expect(statSync(join(home, "settings.json")).mode & 0o777).toBe(0o600);
  });

  it("pre-approves only the last twenty characters of an API key", async () => {
    writeJson(join(home, ".claude.json"), { hasCompletedOnboarding: true, customApiKeyResponses: { approved: ["earlier"], rejected: [] } });
    await approveClaudeApiKey("acct-1", "sk-ant-api03-synthetic-0123456789abcdef");
    expect(readJson(".claude.json")).toEqual({
      hasCompletedOnboarding: true,
      customApiKeyResponses: { approved: ["earlier", "tic-0123456789abcdef"], rejected: [] },
    });
    expect(readFileSync(join(home, ".claude.json"), "utf8")).not.toContain("sk-ant-api03-synthetic-0123456789abcdef");
    await approveClaudeApiKey("acct-1", "sk-ant-api03-synthetic-0123456789abcdef");
    expect(readJson(".claude.json")).toMatchObject({ customApiKeyResponses: { approved: ["earlier", "tic-0123456789abcdef"] } });
  });

  it("uses the auto theme when there are no default settings", async () => {
    await prepareClaudeHome("acct-1", defaults);
    expect(readJson("settings.json")).toEqual({ theme: "auto", skipDangerousModePermissionPrompt: true });
  });

  it("keeps every key the account already set", async () => {
    writeJson(join(defaults, "settings.json"), { theme: "dark", enabledPlugins: { "kit@test-plugins": true, "other@test-plugins": true } });
    writeJson(join(home, ".claude.json"), { hasCompletedOnboarding: false, userID: "synthetic" });
    writeJson(join(home, "settings.json"), {
      theme: "light",
      skipDangerousModePermissionPrompt: false,
      enabledPlugins: { "kit@test-plugins": false },
    });
    await prepareClaudeHome("acct-1", defaults);
    expect(readJson(".claude.json")).toEqual({ hasCompletedOnboarding: true, userID: "synthetic" });
    expect(readJson("settings.json")).toEqual({
      theme: "light",
      skipDangerousModePermissionPrompt: false,
      enabledPlugins: { "kit@test-plugins": false, "other@test-plugins": true },
    });
  });

  it("leaves a file alone when it is not a JSON object", async () => {
    writeFileSync(join(home, "settings.json"), "{ not json");
    writeFileSync(join(home, ".claude.json"), "[]");
    await prepareClaudeHome("acct-1", defaults);
    expect(readFileSync(join(home, "settings.json"), "utf8")).toBe("{ not json");
    expect(readFileSync(join(home, ".claude.json"), "utf8")).toBe("[]");
  });

  it("does not rewrite a folder that is already prepared", async () => {
    await prepareClaudeHome("acct-1", defaults);
    const compact = JSON.stringify(readJson("settings.json"));
    writeFileSync(join(home, "settings.json"), compact);
    await prepareClaudeHome("acct-1", defaults);
    expect(readFileSync(join(home, "settings.json"), "utf8")).toBe(compact);
  });

  it("does nothing for an account with no folder", async () => {
    await prepareClaudeHome("acct-2", defaults);
    expect(() => statSync(claudeHomePath("acct-2") ?? "")).toThrow();
  });

  it("removes skill sync leftovers of processes that ended and keeps a running one", async () => {
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    const skill = join(home, "skills", "synced", "skill-a_skill-b");
    const stale = join(skill, ".staging", String(ended), ".replaced-docx", "scripts");
    const other = join(home, "skills", "synced", "skill-c", ".staging", String(ended), ".replaced-xlsx");
    const live = join(home, "skills", "synced", "skill-d", ".staging", String(process.pid), ".replaced-pdf");
    for (const folder of [stale, other, live]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(stale, "file.py"), "x\n");
    writeFileSync(join(skill, "SKILL.md"), "skill\n");
    await prepareClaudeHome("acct-1", defaults);
    expect(existsSync(join(skill, ".staging"))).toBe(false);
    expect(existsSync(join(home, "skills", "synced", "skill-c", ".staging"))).toBe(false);
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("skill\n");
    expect(existsSync(live)).toBe(true);
  });
});
