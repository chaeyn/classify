import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ENGINE_INSTALL,
  installEngine,
  installFailure,
  type InstallRun,
} from "./install.js";
import { notInstalledDetail } from "./resolve.js";
import { WORKER_ENGINES } from "./worker.js";

const roots: string[] = [];

afterEach(async () => {
  for (const dir of roots.splice(0))
    await rm(dir, { recursive: true, force: true });
});

async function device(): Promise<{
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
}> {
  const home = await mkdtemp(join(tmpdir(), "classify-install-"));
  roots.push(home);
  return { home, env: { HOME: home, PATH: join(home, "empty") } };
}

async function place(home: string, name: string): Promise<void> {
  const dir = join(home, ".local", "bin");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), "#!/bin/sh\nexit 0\n");
  await chmod(join(dir, name), 0o755);
}

describe("the engine install catalog", () => {
  it("has a vendor page for every engine and a command for the ones with an installer", () => {
    expect(Object.keys(ENGINE_INSTALL).sort()).toEqual(
      [...WORKER_ENGINES].sort(),
    );
    for (const plan of Object.values(ENGINE_INSTALL))
      expect(plan.url).toMatch(/^https:\/\//);
    expect(ENGINE_INSTALL.claude.command).toBe(
      "curl -fsSL https://claude.ai/install.sh | bash",
    );
    expect(ENGINE_INSTALL.codex.command).toBe("npm install -g @openai/codex");
    expect(ENGINE_INSTALL.dsh.command).toBe("npm install -g @deepseek-ai/dsh@0.4.0-rc.2");
    expect(ENGINE_INSTALL.dsh.url).toBe("https://github.com/deepseek-ai/deepseek-harness");
  });
});

describe("installing an engine CLI", () => {
  it("runs the catalog command, then finds the engine", async () => {
    const { home, env } = await device();
    const ran: string[] = [];
    const run: InstallRun = async (command) => {
      ran.push(command);
      await place(home, "claude");
      return { code: 0, output: "" };
    };
    expect(await installEngine("claude", env, run)).toEqual({ outcome: "ok" });
    expect(ran).toEqual([ENGINE_INSTALL.claude.command]);
  });

  it("does not run the installer when the engine is already there", async () => {
    const { home, env } = await device();
    await place(home, "codex");
    const run: InstallRun = () => Promise.reject(new Error("must not run"));
    expect(await installEngine("codex", env, run)).toEqual({ outcome: "ok" });
  });

  it("says why it failed and links the vendor page", async () => {
    const { env } = await device();
    const run: InstallRun = () =>
      Promise.resolve({ code: 127, output: "sh: 1: npm: not found\n" });
    expect(await installEngine("codex", env, run)).toEqual({
      outcome: "failed",
      error:
        "Node.js and npm are needed to install Codex. Install Node.js first.",
      url: ENGINE_INSTALL.codex.url,
    });
  });

  it("fails when the installer succeeds but the engine is still missing", async () => {
    const { env } = await device();
    const run: InstallRun = () => Promise.resolve({ code: 0, output: "" });
    const outcome = await installEngine("claude", env, run);
    expect(outcome).toMatchObject({
      outcome: "failed",
      error: "Claude Code was installed but Classify could not find it.",
    });
  });

  it("sends an engine without an installer to the vendor page", async () => {
    const { env } = await device();
    const run: InstallRun = () => Promise.reject(new Error("must not run"));
    expect(await installEngine("grok", env, run)).toMatchObject({
      outcome: "failed",
      url: ENGINE_INSTALL.grok.url,
    });
  });

  it("keeps the home folder out of a failure sentence", () => {
    const text = installFailure(
      "Claude Code",
      "bash: /home/test-user/.local/x: boom\n",
      1,
      "/home/test-user",
    );
    expect(text).toBe(
      "The installer for Claude Code failed: bash: ~/.local/x: boom",
    );
    expect(installFailure("Codex", "", null)).toBe(
      "The installer for Codex did not finish in time.",
    );
    expect(installFailure("Codex", "EACCES: permission denied", 1)).toBe(
      "The installer for Codex has no permission to write there.",
    );
    expect(installFailure("Codex", "curl: (6) Could not resolve host", 6)).toBe(
      "The installer for Codex could not reach the network.",
    );
  });
});

describe("the not-installed message", () => {
  it("is one line, with the checked paths after it and the home folder as ~", () => {
    const text = notInstalledDetail(
      { label: "Claude Code" },
      ["/home/test-user/.local/bin/claude", "/usr/bin/claude"],
      "/home/test-user",
    );
    expect(text).toBe(
      "Claude Code isn't installed on this device.\nChecked: ~/.local/bin/claude, /usr/bin/claude",
    );
  });
});
