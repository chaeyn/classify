import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DSH_PROFILE, DSH_VERSION, dshProfileDir } from "../engines/dsh.js";
import {
  dshConstraintAllows,
  dshProfileHasPstack,
  ensurePstackDsh,
  installDshProfileBundle,
  provisionedPstackDshPath,
  PSTACK_DSH_AGENT_PROMPTS,
  PSTACK_DSH_COMMIT,
  PSTACK_DSH_ENGINE_CONSTRAINT,
  PSTACK_DSH_EXCEPTIONS,
  PSTACK_DSH_EXECUTABLES,
  PSTACK_DSH_FILES,
  PSTACK_DSH_LICENSE,
  PSTACK_DSH_MODEL_SKILLS,
  PSTACK_DSH_ORIGINAL_TREE_SHA256,
  PSTACK_DSH_PACKAGE,
  PSTACK_DSH_PACKAGE_VERSION,
  PSTACK_DSH_REPOSITORY,
  PSTACK_DSH_SKILLS,
  PSTACK_DSH_TREE_SHA256,
  PSTACK_DSH_VERSION,
  removeDshProfileBundle,
  shippedPstackDshRoot,
  verifyPstackDshTree,
  writePstackDshDisablePatch,
} from "./dsh.js";
import { shippedPstackRoot } from "./pstack.js";

const temp: string[] = [];

afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temp.push(dir);
  return dir;
}

function vendorRoot(): string {
  const root = shippedPstackDshRoot();
  if (root === null) throw new Error("the pstack-dsh vendor tree is missing");
  return root;
}

function copyVendor(): string {
  const dir = tempDir("pstack-dsh-copy-");
  cpSync(vendorRoot(), join(dir, "tree"), { recursive: true });
  return join(dir, "tree");
}

function seededHome(): string {
  const home = tempDir("pstack-dsh-home-");
  const profile = dshProfileDir(home);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(profile, "package.json"),
    JSON.stringify(
      {
        name: "dsh-profile-classify-acp",
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app"] } },
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600 },
  );
  writeFileSync(join(profile, "cordis.patch.yml"), "[]\n", { mode: 0o600 });
  writeFileSync(join(profile, "pnpm-workspace.yaml"), "packages:\n  - .\n", { mode: 0o600 });
  return home;
}

function statMode(path: string): number {
  return statSync(path).mode & 0o777;
}

describe("pstack-dsh pin", () => {
  it("holds the approved source, version, license, counts, registrations and digests fixed", () => {
    expect(PSTACK_DSH_REPOSITORY).toBe("yet-tang/pstack-dsh");
    expect(PSTACK_DSH_COMMIT).toBe("fdcd4221bed9c1c2fa28d180baf39a88952e9e9c");
    expect(PSTACK_DSH_PACKAGE).toBe("pstack-dsh");
    expect(PSTACK_DSH_PACKAGE_VERSION).toBe("0.15.51-dsh.3");
    expect(PSTACK_DSH_VERSION).toBe("0.15.51");
    expect(PSTACK_DSH_LICENSE).toBe("MIT");
    expect(PSTACK_DSH_ENGINE_CONSTRAINT).toBe("^0.4.0-rc.2");
    expect(PSTACK_DSH_SKILLS).toBe(64);
    expect(PSTACK_DSH_FILES).toBe(646);
    expect(PSTACK_DSH_AGENT_PROMPTS).toEqual(["comment-sicko.md", "poteto-agent.md"]);
    expect(PSTACK_DSH_MODEL_SKILLS).toEqual(["control-cli", "control-ui", "create-skill", "deslop", "setup-pstack"]);
    expect(PSTACK_DSH_ORIGINAL_TREE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(PSTACK_DSH_TREE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(PSTACK_DSH_ORIGINAL_TREE_SHA256).not.toBe(PSTACK_DSH_TREE_SHA256);
    expect(PSTACK_DSH_EXCEPTIONS).toEqual({
      "scripts/dsh-sessions.mjs": "e45b93a8ca186e7f9afc64b9e2bbb3e4a974fddacc5708315095434c6cfcbf12",
      "skills/poteto-mode/scripts/worktree-audit.sh": "1402f697bcb1389c5cb82bd42c3c0bc50e17377309c242d889c700f1d81e191a",
    });
    expect(PSTACK_DSH_EXECUTABLES).toHaveLength(6);
    expect(dshConstraintAllows("^0.4.0-rc.2", DSH_VERSION)).toBe(true);
    expect(dshConstraintAllows(">=0.2.2-rc.5 <0.2.3-0", DSH_VERSION)).toBe(false);
    expect(dshConstraintAllows("^0.5.0", DSH_VERSION)).toBe(false);
  });

  it("verifies the tracked vendor tree against the shipped digest and structure", async () => {
    const root = vendorRoot();
    const verified = await verifyPstackDshTree(root);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.digest).toBe(PSTACK_DSH_TREE_SHA256);
    expect(verified.files).toHaveLength(PSTACK_DSH_FILES);
    expect(verified.files.filter((file) => /^skills\/[^/]+\/SKILL\.md$/.test(file))).toHaveLength(PSTACK_DSH_SKILLS);
    expect(verified.files.filter((file) => /^docs\/harness\/agent-prompts\/[^/]+$/.test(file)).sort()).toEqual([
      "docs/harness/agent-prompts/comment-sicko.md",
      "docs/harness/agent-prompts/poteto-agent.md",
    ]);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, unknown>;
    expect(manifest).toMatchObject({ name: "pstack-dsh", version: "0.15.51-dsh.3", license: "MIT" });
    expect(manifest).not.toHaveProperty("scripts");
    expect(manifest).not.toHaveProperty("hooks");
    expect(readdirSync(join(root, "scripts"))).toEqual(["dsh-sessions.mjs"]);
  });

  it("keeps the shipped tree free of user ~/.dsh paths and home-directory fallbacks", () => {
    const root = vendorRoot();
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text.includes("~/.dsh"), file).toBe(false);
      for (const line of text.split("\n")) {
        if (line.includes("homedir()") && line.includes(".dsh")) {
          throw new Error(`${file} keeps a home-directory fallback to .dsh`);
        }
      }
    }
    const sessions = readFileSync(join(root, "scripts/dsh-sessions.mjs"), "utf8");
    expect(sessions).toContain("DSH_HOME is not set");
    expect(sessions).not.toContain("node:os");
    const index = readFileSync(join(root, "index.js"), "utf8");
    expect(index).not.toContain("node:os");
    expect(index).toContain("DSH_HOME");
  });

  it("does not reference the excluded development scripts", () => {
    const root = vendorRoot();
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text.includes("build-catalog.mjs"), file).toBe(false);
      expect(text.includes("validate.mjs"), file).toBe(false);
      expect(text.includes("scripts/lib/skills.mjs"), file).toBe(false);
    }
    expect(existsSync(join(root, "scripts/build-catalog.mjs"))).toBe(false);
    expect(existsSync(join(root, "scripts/validate.mjs"))).toBe(false);
    expect(existsSync(join(root, "scripts/lib"))).toBe(false);
  });

  it("keeps files identical to official pstack 0.15.51 byte-identical, including watch-pr and statechart", () => {
    const official = shippedPstackRoot();
    if (official === null) throw new Error("the official pstack tree is missing");
    const root = vendorRoot();
    for (const path of [
      "skills/poteto-mode/scripts/watch-pr/watch-pr",
      "skills/show-me-your-work/scripts/log.sh",
      "skills/statechart/scripts/statechart",
      "skills/statechart/scripts/test/java.ts",
    ]) {
      expect(readFileSync(join(root, path)).equals(readFileSync(join(official, path))), path).toBe(true);
    }
    expect(readFileSync(join(root, "docs/harness/agent-prompts/comment-sicko.md")).equals(readFileSync(join(official, "agents/comment-sicko.md")))).toBe(true);
  });
});

describe("verifyPstackDshTree", () => {
  it("rejects a wrong DSH constraint and a missing license", async () => {
    const wrong = copyVendor();
    const packagePath = join(wrong, "package.json");
    const manifest = JSON.parse(readFileSync(packagePath, "utf8")) as { engines: { dsh: string } };
    manifest.engines.dsh = ">=0.2.2-rc.5 <0.2.3-0";
    writeFileSync(packagePath, JSON.stringify(manifest, null, 2) + "\n");
    const constraint = await verifyPstackDshTree(wrong);
    expect(constraint.ok).toBe(false);
    if (!constraint.ok) expect(constraint.reason).toContain("dsh constraint");

    const licensed = copyVendor();
    writeFileSync(join(licensed, "LICENSE"), "All rights reserved.\n");
    const license = await verifyPstackDshTree(licensed);
    expect(license.ok).toBe(false);
    if (!license.ok) expect(license.reason).toContain("MIT");
  });

  it("rejects an extra executable, an unexpected hook and a tampered file", async () => {
    const executable = copyVendor();
    chmodSync(join(executable, "README.md"), 0o755);
    const extra = await verifyPstackDshTree(executable);
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.reason).toContain("unexpected executable");

    const hooked = copyVendor();
    mkdirSync(join(hooked, "hooks"), { recursive: true });
    writeFileSync(join(hooked, "hooks", "run.sh"), "#!/bin/sh\n");
    const hook = await verifyPstackDshTree(hooked);
    expect(hook.ok).toBe(false);
    if (!hook.ok) expect(hook.reason).toContain("hook");

    const tampered = copyVendor();
    const skill = join(tampered, "skills/poteto-mode/SKILL.md");
    writeFileSync(skill, readFileSync(skill, "utf8") + "\none line\n");
    const digest = await verifyPstackDshTree(tampered);
    expect(digest.ok).toBe(false);
    if (!digest.ok) expect(digest.reason).toContain("digest");
  });

  it("binds the two exception scripts to their shipped SHA-256", async () => {
    const changed = copyVendor();
    const script = join(changed, "scripts/dsh-sessions.mjs");
    writeFileSync(script, readFileSync(script, "utf8") + "\n");
    const result = await verifyPstackDshTree(changed);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("pinned SHA-256");

    const worktree = copyVendor();
    const audit = join(worktree, "skills/poteto-mode/scripts/worktree-audit.sh");
    writeFileSync(audit, readFileSync(audit, "utf8") + "\n");
    const auditResult = await verifyPstackDshTree(worktree);
    expect(auditResult.ok).toBe(false);
    if (!auditResult.ok) expect(auditResult.reason).toContain("pinned SHA-256");
  });
});

describe("provisioning pstack-dsh", () => {
  it("copies the verified tree atomically with private modes and executable owner bits", async () => {
    const dataDir = tempDir("pstack-dsh-data-");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error("network is off");
    };
    try {
      const availability = await ensurePstackDsh(dataDir, vendorRoot());
      expect(availability).toEqual({ ok: true, path: provisionedPstackDshPath(dataDir) });
      if (!availability.ok) return;
      expect(statMode(availability.path)).toBe(0o700);
      expect(statMode(join(dataDir, "agents", "pstack-dsh"))).toBe(0o700);
      expect(statMode(join(availability.path, "package.json"))).toBe(0o600);
      expect(statMode(join(availability.path, "skills/poteto-mode/SKILL.md"))).toBe(0o600);
      for (const path of PSTACK_DSH_EXECUTABLES) {
        expect(statMode(join(availability.path, path)), path).toBe(0o700);
      }
      expect((await verifyPstackDshTree(availability.path)).ok).toBe(true);
      expect(readdirSync(join(dataDir, "agents", "pstack-dsh")).filter((name) => name.startsWith(".staging-"))).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("shares one provisioning operation across concurrent requests", async () => {
    const dataDir = tempDir("pstack-dsh-shared-");
    const first = ensurePstackDsh(dataDir, vendorRoot());
    const second = ensurePstackDsh(dataDir, vendorRoot());
    expect(first).toBe(second);
    expect(await Promise.all([first, second])).toEqual([
      { ok: true, path: provisionedPstackDshPath(dataDir) },
      { ok: true, path: provisionedPstackDshPath(dataDir) },
    ]);
  });

  it("returns missing for an invalid bundle, a partial provisioned tree and a tampered provisioned tree", async () => {
    const invalidBundle = await ensurePstackDsh(tempDir("pstack-dsh-bad-"), null);
    expect(invalidBundle.ok).toBe(false);
    if (!invalidBundle.ok) expect(invalidBundle.reason).toContain("bundled pstack-dsh");

    const dataDir = tempDir("pstack-dsh-partial-");
    const partial = provisionedPstackDshPath(dataDir);
    mkdirSync(partial, { recursive: true });
    writeFileSync(join(partial, "package.json"), "{}");
    const partialResult = await ensurePstackDsh(dataDir, vendorRoot());
    expect(partialResult.ok).toBe(false);
    if (!partialResult.ok) expect(partialResult.reason).toContain("provisioned pstack-dsh");
    expect(readdirSync(partial)).toEqual(["package.json"]);

    const tamperedData = tempDir("pstack-dsh-tamper-");
    const provisioned = await ensurePstackDsh(tamperedData, vendorRoot());
    expect(provisioned.ok).toBe(true);
    if (!provisioned.ok) return;
    writeFileSync(join(provisioned.path, "skills/poteto-mode/SKILL.md"), "tampered\n");
    const tampered = await ensurePstackDsh(tamperedData, vendorRoot());
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) expect(tampered.reason).toContain("provisioned pstack-dsh");
    expect(readFileSync(join(provisioned.path, "skills/poteto-mode/SKILL.md"), "utf8")).toBe("tampered\n");
  });
});

describe("pstack-dsh profile install", () => {
  it("installs the local bundle into the Classify-owned DSH profile offline and never writes ~/.dsh", async () => {
    const home = seededHome();
    const userHome = tempDir("pstack-dsh-user-");
    const pluginPath = join(tempDir("pstack-dsh-plugin-"), "tree");
    cpSync(vendorRoot(), pluginPath, { recursive: true });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error("network is off");
    };
    try {
      const installed = await installDshProfileBundle(home, pluginPath);
      expect(installed).toEqual({ ok: true, profileDir: dshProfileDir(home) });
      const profile = dshProfileDir(home);
      const manifest = JSON.parse(readFileSync(join(profile, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
        dsh: { profile: { bundles: string[] } };
      };
      expect(manifest.dependencies["pstack-dsh"]).toBe(`file:${pluginPath}`);
      expect(manifest.dsh.profile.bundles).toEqual(["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app", "pstack-dsh"]);
      expect(statMode(join(profile, "package.json"))).toBe(0o600);
      expect(statMode(join(profile, "node_modules"))).toBe(0o700);
      expect(readlinkSync(join(profile, "node_modules", "pstack-dsh"))).toBe(pluginPath);
      expect(dshProfileHasPstack(home)).toBe(true);
      expect(existsSync(join(userHome, ".dsh"))).toBe(false);
      expect(DSH_PROFILE).toBe("classify-acp");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("is idempotent on rerun and replaces a stale bundle link", async () => {
    const home = seededHome();
    const pluginPath = join(tempDir("pstack-dsh-plugin-"), "tree");
    cpSync(vendorRoot(), pluginPath, { recursive: true });
    const profile = dshProfileDir(home);
    mkdirSync(join(profile, "node_modules"), { recursive: true, mode: 0o700 });
    const stale = tempDir("pstack-dsh-stale-");
    writeFileSync(join(stale, "old"), "old\n");
    const { symlinkSync } = await import("node:fs");
    symlinkSync(stale, join(profile, "node_modules", "pstack-dsh"), "dir");
    expect(await installDshProfileBundle(home, pluginPath)).toMatchObject({ ok: true });
    const first = readFileSync(join(profile, "package.json"), "utf8");
    expect(readlinkSync(join(profile, "node_modules", "pstack-dsh"))).toBe(pluginPath);
    expect(await installDshProfileBundle(home, pluginPath)).toMatchObject({ ok: true });
    expect(readFileSync(join(profile, "package.json"), "utf8")).toBe(first);
    expect(readlinkSync(join(profile, "node_modules", "pstack-dsh"))).toBe(pluginPath);
  });

  it("fails clearly when the profile is not initialized and removes the bundle on demand", async () => {
    const uninitialized = tempDir("pstack-dsh-empty-");
    const pluginPath = join(tempDir("pstack-dsh-plugin-"), "tree");
    cpSync(vendorRoot(), pluginPath, { recursive: true });
    const missing = await installDshProfileBundle(uninitialized, pluginPath);
    expect(missing).toEqual({ ok: false, reason: "the Classify DSH profile is not initialized" });

    const home = seededHome();
    expect(await installDshProfileBundle(home, pluginPath)).toMatchObject({ ok: true });
    await removeDshProfileBundle(home);
    expect(dshProfileHasPstack(home)).toBe(false);
    expect(existsSync(join(dshProfileDir(home), "node_modules", "pstack-dsh"))).toBe(false);
    const manifest = JSON.parse(readFileSync(join(dshProfileDir(home), "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      dsh: { profile: { bundles: string[] } };
    };
    expect(manifest.dependencies).toEqual({});
    expect(manifest.dsh.profile.bundles).toEqual(["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app"]);
  });

  it("keeps the profile patch and bundle state across restarts and version-scoped homes", async () => {
    const homeA = seededHome();
    const homeB = seededHome();
    const pluginPath = join(tempDir("pstack-dsh-plugin-"), "tree");
    cpSync(vendorRoot(), pluginPath, { recursive: true });
    const patchPath = join(dshProfileDir(homeA), "cordis.patch.yml");
    writeFileSync(patchPath, "custom-patch\n");
    expect(await installDshProfileBundle(homeA, pluginPath)).toMatchObject({ ok: true });
    expect(await installDshProfileBundle(homeA, pluginPath)).toMatchObject({ ok: true });
    expect(readFileSync(patchPath, "utf8")).toBe("custom-patch\n");
    expect(dshProfileHasPstack(homeA)).toBe(true);
    expect(await installDshProfileBundle(homeB, pluginPath)).toMatchObject({ ok: true });
    expect(dshProfileHasPstack(homeB)).toBe(true);
    await removeDshProfileBundle(homeA);
    expect(dshProfileHasPstack(homeA)).toBe(false);
    expect(dshProfileHasPstack(homeB)).toBe(true);
    expect(DSH_VERSION).toBe("0.4.0-rc.2");
  });

  it("writes a mode 0600 disable patch for --without-pstack", async () => {
    const runDir = join(tempDir("pstack-dsh-run-"), "run");
    const path = await writePstackDshDisablePatch(runDir);
    expect(statMode(path)).toBe(0o600);
    expect(readFileSync(path, "utf8")).toContain("id: pstack");
    expect(readFileSync(path, "utf8")).toContain("disabled: true");
  });
});
