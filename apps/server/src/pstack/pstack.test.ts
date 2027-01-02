import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyPstackEntry,
  ensurePstack,
  hasExplicitSkillEntry,
  provisionedPstackPath,
  PSTACK_AGENTS,
  PSTACK_COMMIT,
  PSTACK_ENTRY,
  PSTACK_REPOSITORY,
  PSTACK_SKILLS,
  PSTACK_SUBDIRECTORY,
  PSTACK_TREE_SHA256,
  PSTACK_VERSION,
  shippedPstackRoot,
  verifyPstackTree,
} from "./pstack.js";

const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function manifestText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ name: "pstack", version: PSTACK_VERSION, license: "MIT", ...overrides });
}

function makeFixture(): string {
  const root = tempDir("pstack-fixture-");
  writeFileSync(join(root, "plugin.json"), manifestText());
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), manifestText());
  writeFileSync(
    join(root, "LICENSE"),
    "MIT License\n\nCopyright (c) 2026 Test Person\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n",
  );
  mkdirSync(join(root, "agents"), { recursive: true });
  for (const agent of PSTACK_AGENTS) writeFileSync(join(root, "agents", agent), "# Agent\n");
  mkdirSync(join(root, "skills"), { recursive: true });
  for (let index = 0; index < PSTACK_SKILLS; index += 1) {
    const dir = join(root, "skills", `skill-${String(index + 1).padStart(2, "0")}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `# Skill ${String(index + 1)}\n`);
  }
  return root;
}

function statMode(path: string): number {
  return statSync(path).mode & 0o777;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("pstack pin", () => {
  it("holds the approved source, version, commit, counts and digest fixed", () => {
    expect(PSTACK_REPOSITORY).toBe("cursor/plugins");
    expect(PSTACK_VERSION).toBe("0.15.51");
    expect(PSTACK_COMMIT).toBe("c6a1d764ee9eb0308ee099e17c04e566c76128b9");
    expect(PSTACK_SUBDIRECTORY).toBe("harness/pstack/claude-code");
    expect(PSTACK_SKILLS).toBe(60);
    expect(PSTACK_AGENTS).toEqual(["comment-sicko.md", "poteto-agent.md"]);
    expect(PSTACK_TREE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(PSTACK_ENTRY).toBe("/pstack:poteto-mode");
  });

  it("verifies the tracked vendor tree against the pinned digest", async () => {
    const root = shippedPstackRoot();
    expect(root).not.toBeNull();
    if (root === null) return;
    expect(existsSync(join(root, "LICENSE"))).toBe(true);
    const verified = await verifyPstackTree(root);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.digest).toBe(PSTACK_TREE_SHA256);
    expect(verified.files.filter((file) => /^skills\/[^/]+\/SKILL\.md$/.test(file))).toHaveLength(PSTACK_SKILLS);
    expect(verified.files.filter((file) => /^agents\/[^/]+$/.test(file)).sort()).toEqual([
      "agents/comment-sicko.md",
      "agents/poteto-agent.md",
    ]);
    const manifest = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8")) as Record<string, unknown>;
    expect(manifest).toMatchObject({ name: "pstack", version: "0.15.51", license: "MIT" });
    expect(manifest).not.toHaveProperty("hooks");
    expect(manifest).not.toHaveProperty("mcpServers");
  });
});

describe("verifyPstackTree", () => {
  it("rejects a tree whose digest does not match the pin", async () => {
    const verified = await verifyPstackTree(makeFixture());
    expect(verified).toMatchObject({ ok: false });
    if (!verified.ok) expect(verified.reason).toContain("digest");
  });

  it("rejects a wrong manifest version, name, license field or license text", async () => {
    for (const [overrides, expected] of [
      [{ version: "0.15.50" }, "version must be 0.15.51"],
      [{ name: "other" }, "name must be pstack"],
      [{ license: "Apache-2.0" }, "license must be MIT"],
    ] as const) {
      const root = makeFixture();
      writeFileSync(join(root, "plugin.json"), manifestText(overrides));
      const result = await verifyPstackTree(root);
      expect(result.ok, expected).toBe(false);
      if (!result.ok) expect(result.reason).toContain(expected);
    }
    const root = makeFixture();
    writeFileSync(join(root, "LICENSE"), "All rights reserved.\n");
    const result = await verifyPstackTree(root);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("MIT");
  });

  it("rejects a missing skill, agent, manifest or license", async () => {
    const missingSkill = makeFixture();
    rmSync(join(missingSkill, "skills", "skill-01"), { recursive: true });
    const skillResult = await verifyPstackTree(missingSkill);
    expect(skillResult.ok).toBe(false);
    if (!skillResult.ok) expect(skillResult.reason).toContain("59 skills");

    const missingAgent = makeFixture();
    rmSync(join(missingAgent, "agents", "comment-sicko.md"));
    const agentResult = await verifyPstackTree(missingAgent);
    expect(agentResult.ok).toBe(false);
    if (!agentResult.ok) expect(agentResult.reason).toContain("comment-sicko.md");

    const missingLicense = makeFixture();
    rmSync(join(missingLicense, "LICENSE"));
    const licenseResult = await verifyPstackTree(missingLicense);
    expect(licenseResult.ok).toBe(false);
    if (!licenseResult.ok) expect(licenseResult.reason).toContain("LICENSE");

    const missingManifest = makeFixture();
    rmSync(join(missingManifest, ".claude-plugin", "plugin.json"));
    const manifestResult = await verifyPstackTree(missingManifest);
    expect(manifestResult.ok).toBe(false);
    if (!manifestResult.ok) expect(manifestResult.reason).toContain(".claude-plugin/plugin.json");
  });

  it("rejects hooks, MCP entries, symbolic links and executable files", async () => {
    const hookManifest = makeFixture();
    writeFileSync(join(hookManifest, "plugin.json"), manifestText({ hooks: {} }));
    const hookResult = await verifyPstackTree(hookManifest);
    expect(hookResult.ok).toBe(false);
    if (!hookResult.ok) expect(hookResult.reason).toContain("hooks");

    const mcpFile = makeFixture();
    writeFileSync(join(mcpFile, ".mcp.json"), "{}");
    const mcpResult = await verifyPstackTree(mcpFile);
    expect(mcpResult.ok).toBe(false);
    if (!mcpResult.ok) expect(mcpResult.reason).toContain("hook or MCP");

    const linkTree = makeFixture();
    symlinkSync(join(linkTree, "LICENSE"), join(linkTree, "linked"));
    const linkResult = await verifyPstackTree(linkTree);
    expect(linkResult.ok).toBe(false);
    if (!linkResult.ok) expect(linkResult.reason).toContain("symbolic link");

    const executable = makeFixture();
    chmodSync(join(executable, "skills", "skill-01", "SKILL.md"), 0o755);
    const executableResult = await verifyPstackTree(executable);
    expect(executableResult.ok).toBe(false);
    if (!executableResult.ok) expect(executableResult.reason).toContain("executable");
  });
});

describe("provisioning pstack", () => {
  it("copies the verified tree atomically with private modes and no user config writes", async () => {
    const vendor = shippedPstackRoot();
    if (vendor === null) throw new Error("the vendor tree is missing");
    const dataDir = tempDir("pstack-data-");
    const home = tempDir("pstack-home-");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error("network is off");
    };
    try {
      const availability = await ensurePstack(dataDir, vendor);
      expect(availability).toEqual({ ok: true, path: provisionedPstackPath(dataDir) });
      if (!availability.ok) return;
      expect(statMode(availability.path)).toBe(0o700);
      expect(statMode(join(availability.path, "plugin.json"))).toBe(0o600);
      expect(statMode(join(availability.path, "skills", "poteto-mode", "SKILL.md"))).toBe(0o600);
      expect(statMode(join(dataDir, "agents", "pstack"))).toBe(0o700);
      expect((await verifyPstackTree(availability.path)).ok).toBe(true);
      expect(readdirSync(home)).toEqual([]);
      expect(existsSync(join(home, ".claude"))).toBe(false);
      expect(readdirSync(join(dataDir, "agents", "pstack")).filter((name) => name.startsWith(".staging-"))).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("shares one provisioning operation across concurrent requests", async () => {
    const vendor = shippedPstackRoot();
    if (vendor === null) throw new Error("the vendor tree is missing");
    const dataDir = tempDir("pstack-shared-");
    const first = ensurePstack(dataDir, vendor);
    const second = ensurePstack(dataDir, vendor);
    expect(first).toBe(second);
    expect(await Promise.all([first, second])).toEqual([
      { ok: true, path: provisionedPstackPath(dataDir) },
      { ok: true, path: provisionedPstackPath(dataDir) },
    ]);
  });

  it("returns missing with a reason for an invalid bundle or a partial provisioned tree", async () => {
    const invalidBundle = await ensurePstack(tempDir("pstack-bad-data-"), makeFixture());
    expect(invalidBundle.ok).toBe(false);
    if (!invalidBundle.ok) {
      expect(invalidBundle.reason).toContain("bundled pstack 0.15.51 tree is not valid");
      expect(invalidBundle.reason).toContain("digest");
    }

    const dataDir = tempDir("pstack-partial-");
    const partial = provisionedPstackPath(dataDir);
    mkdirSync(partial, { recursive: true });
    writeFileSync(join(partial, "plugin.json"), manifestText());
    const vendor = shippedPstackRoot();
    if (vendor === null) throw new Error("the vendor tree is missing");
    const result = await ensurePstack(dataDir, vendor);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("provisioned pstack 0.15.51 tree is not valid");
    expect(readdirSync(partial).sort()).toEqual(["plugin.json"]);
  });

  it("rejects a tampered provisioned tree and never falls back to it", async () => {
    const vendor = shippedPstackRoot();
    if (vendor === null) throw new Error("the vendor tree is missing");
    const dataDir = tempDir("pstack-tamper-");
    const provisioned = await ensurePstack(dataDir, vendor);
    expect(provisioned.ok).toBe(true);
    if (!provisioned.ok) return;
    writeFileSync(join(provisioned.path, "skills", "poteto-mode", "SKILL.md"), "tampered\n");
    const next = await ensurePstack(dataDir, vendor);
    expect(next.ok).toBe(false);
    if (!next.ok) expect(next.reason).toContain("provisioned pstack 0.15.51 tree is not valid");
    expect(readFileSync(join(provisioned.path, "skills", "poteto-mode", "SKILL.md"), "utf8")).toBe("tampered\n");
  });
});

describe("pstack prompt entry", () => {
  it("prepends poteto-mode as the first line when there is no explicit skill entry", () => {
    expect(applyPstackEntry("Fix the build", false)).toEqual({
      prompt: "/pstack:poteto-mode\nFix the build",
      entry: "default",
    });
    expect(applyPstackEntry("Fix the build", false).prompt).toBe(`${PSTACK_ENTRY}\nFix the build`);
  });

  it("preserves explicit slash commands and explicit first-line skill instructions", () => {
    for (const prompt of [
      "/pstack:architect build the loader",
      "/other:command do the work",
      "/compact",
      "Use the code-review skill for this change",
      "Follow the `poteto-mode` skill",
      "Load pstack:poteto-mode skill",
      "Skill: reviewer\nextra",
      "Follow the instructions in skills/x/SKILL.md",
      "Use pstack:poteto-mode to implement it",
    ]) {
      expect(hasExplicitSkillEntry(prompt), prompt).toBe(true);
      expect(applyPstackEntry(prompt, false), prompt).toEqual({ prompt, entry: "explicit" });
    }
  });

  it("keeps ordinary prompts and paths as default entries or caller text", () => {
    for (const prompt of [
      "Fix the build",
      "Use the test runner to check the change",
      "/usr/bin/env node build.js",
      "Please fix the skill loader bug",
    ]) {
      expect(hasExplicitSkillEntry(prompt), prompt).toBe(false);
    }
    const explicit = "/pstack:architect build the loader";
    expect(applyPstackEntry(explicit, true)).toEqual({ prompt: explicit, entry: "explicit" });
    const caller = "Fix the build";
    const applied = applyPstackEntry(caller, false);
    expect(applied.prompt.endsWith(caller)).toBe(true);
    expect(applied.prompt.slice(PSTACK_ENTRY.length + 1)).toBe(caller);
  });
});
