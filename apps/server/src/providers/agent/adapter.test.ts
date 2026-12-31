import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLAUDE_ADAPTER_VERSION } from "../../engines/index.js";
import { ADAPTERS_DIRNAME, claudeAdapterCommand, claudeAdapterDir, npxAdapterCommand, prepareClaudeAdapter, setAdapterInstallCommand, setAdapterRoot } from "./adapter.js";

const dirs: string[] = [];

afterEach(() => {
  setAdapterRoot(null);
  setAdapterInstallCommand(null);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-adapter-"));
  dirs.push(dir);
  return dir;
}

function fakeNpm(body: string): string {
  const path = join(scratch(), "npm");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const GOOD_INSTALL = [
  "count=$(cat \"$CLASSIFY_FAKE_COUNT\" 2>/dev/null || echo 0)",
  "echo $((count + 1)) > \"$CLASSIFY_FAKE_COUNT\"",
  "mkdir -p node_modules/@agentclientprotocol/claude-agent-acp/dist",
  `printf '{"name":"@agentclientprotocol/claude-agent-acp","version":"${CLAUDE_ADAPTER_VERSION}","bin":{"claude-agent-acp":"dist/index.js"}}' > node_modules/@agentclientprotocol/claude-agent-acp/package.json`,
  "echo '' > node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js",
].join("\n");

describe("Claude Code adapter install", () => {
  it("falls back to npx when the daemon has no data folder", async () => {
    expect(await claudeAdapterCommand()).toEqual(npxAdapterCommand());
  });

  it("starts preparation for Claude accounts before chat and shares the install with the first turn", async () => {
    const data = scratch();
    const count = join(data, "count");
    process.env["CLASSIFY_FAKE_COUNT"] = count;
    try {
      setAdapterRoot(data);
      setAdapterInstallCommand({ bin: fakeNpm(GOOD_INSTALL), args: ["install"] });
      prepareClaudeAdapter({ kind: "api-key", provider: "openai-compatible" });
      expect(readdirSync(data)).toEqual([]);
      prepareClaudeAdapter({ kind: "api-key", provider: "anthropic" });
      await expect.poll(() => readdirSync(data)).toContain(ADAPTERS_DIRNAME);
      prepareClaudeAdapter({ kind: "agent", provider: "claude" });
      await claudeAdapterCommand();
      expect(readFileSync(count, "utf8").trim()).toBe("1");
    } finally {
      delete process.env["CLASSIFY_FAKE_COUNT"];
    }
  });

  it("installs the pinned adapter once into the data folder and runs it with node", async () => {
    const data = scratch();
    const count = join(data, "count");
    process.env["CLASSIFY_FAKE_COUNT"] = count;
    try {
      setAdapterRoot(data);
      setAdapterInstallCommand({ bin: fakeNpm(GOOD_INSTALL), args: ["install"] });
      const [first, second] = await Promise.all([claudeAdapterCommand(), claudeAdapterCommand()]);
      const dir = claudeAdapterDir() ?? "";
      const entry = join(dir, "node_modules", "@agentclientprotocol", "claude-agent-acp", "dist", "index.js");
      expect(first).toEqual([process.execPath, entry]);
      expect(second).toEqual(first);
      expect(await claudeAdapterCommand()).toEqual(first);
      expect(readdirSync(join(data, ADAPTERS_DIRNAME))).toEqual([`claude-agent-acp-${CLAUDE_ADAPTER_VERSION}`]);
      expect(readFileSync(count, "utf8").trim()).toBe("1");
    } finally {
      delete process.env["CLASSIFY_FAKE_COUNT"];
    }
  });

  it("leaves no half-installed adapter when npm fails, says why, and tries again on the next call", async () => {
    const data = scratch();
    setAdapterRoot(data);
    const broken = [
      "mkdir -p node_modules/@agentclientprotocol",
      "echo 'npm error code ENOENT' >&2",
      "echo 'npm error enoent Could not read package.json' >&2",
      "echo 'npm error A complete log of this run can be found in: npm-debug.log' >&2",
      "exit 254",
    ].join("\n");
    setAdapterInstallCommand({ bin: fakeNpm(broken), args: ["install"] });
    await expect(claudeAdapterCommand()).rejects.toThrow("could not install the Claude Code adapter: npm error enoent Could not read package.json");
    expect(readdirSync(join(data, ADAPTERS_DIRNAME))).toEqual([]);

    setAdapterInstallCommand({ bin: fakeNpm(GOOD_INSTALL), args: ["install"] });
    expect(await claudeAdapterCommand()).toHaveLength(2);
  });

  it("stops an install that takes too long and removes what it left", async () => {
    const data = scratch();
    setAdapterRoot(data);
    setAdapterInstallCommand({ bin: fakeNpm("mkdir -p node_modules\nexec sleep 30"), args: ["install"] }, 300);
    await expect(claudeAdapterCommand()).rejects.toThrow("could not install the Claude Code adapter: npm did not finish in 300ms");
    expect(readdirSync(join(data, ADAPTERS_DIRNAME))).toEqual([]);
  });

  it("clears an install a killed daemon left behind before it installs again", async () => {
    const data = scratch();
    const leftover = join(data, ADAPTERS_DIRNAME, ".install-old", "node_modules");
    mkdirSync(leftover, { recursive: true });
    setAdapterRoot(data);
    setAdapterInstallCommand({ bin: fakeNpm(GOOD_INSTALL), args: ["install"] });
    await claudeAdapterCommand();
    expect(readdirSync(join(data, ADAPTERS_DIRNAME))).toEqual([`claude-agent-acp-${CLAUDE_ADAPTER_VERSION}`]);
  });
});
