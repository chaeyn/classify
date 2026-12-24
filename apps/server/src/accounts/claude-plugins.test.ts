import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeHomePath, createClaudeHome, setClaudeHomesRoot } from "./claude-homes.js";
import { installEnabledClaudePlugins } from "./claude-plugins.js";

const INSTALL_SCRIPT = `printf '%s\\n' "$*" >> "$HOME/claude-calls.log"
case " $* " in
  *" --setting-sources user -p /usage "*)
    mkdir -p "$CLAUDE_CONFIG_DIR/plugins"
    printf '{}\\n' > "$CLAUDE_CONFIG_DIR/plugins/known_marketplaces.json"
    exit 0
    ;;
  *" plugin install "*)
    mkdir -p "$CLAUDE_CONFIG_DIR/plugins"
    printf '{"version":2,"plugins":{"%s":[{}]}}\\n' "$3" > "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json"
    exit 0
    ;;
esac
exit 0
`;

let dir = "";
let home = "";
let bin = "";
let calls: { readonly level: string; readonly event: string; readonly fields: Readonly<Record<string, string>> }[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "classify-claude-plugins-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
  setClaudeHomesRoot(join(dir, "data"));
  await createClaudeHome("acct-1");
  home = claudeHomePath("acct-1") ?? "";
  calls = [];
});

afterEach(() => {
  setClaudeHomesRoot(null);
  rmSync(dir, { recursive: true, force: true });
});

function env(path: string = `${bin}${delimiter}${process.env["PATH"] ?? ""}`): NodeJS.ProcessEnv {
  return { ...process.env, HOME: dir, PATH: path, VITEST: "true", CLASSIFY_ENGINE_GUARD: "1" };
}

function log(level: "info" | "error", event: string, fields: Readonly<Record<string, string>>): void {
  calls.push({ level, event, fields: { ...fields } });
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

function writeSettings(enabledPlugins: Record<string, boolean>, extraKnownMarketplaces?: Record<string, unknown>): void {
  writeJson(join(home, "settings.json"), {
    enabledPlugins,
    ...(extraKnownMarketplaces === undefined ? {} : { extraKnownMarketplaces }),
  });
}

function fakeClaude(script: string): void {
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

function installedIds(): string[] {
  const file = join(home, "plugins", "installed_plugins.json");
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { plugins?: Record<string, unknown> };
  return Object.keys(parsed.plugins ?? {});
}

function callsLog(): string {
  const file = join(dir, "claude-calls.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

describe("installEnabledClaudePlugins", () => {
  it("installs an enabled plugin that is missing from a fresh account folder", async () => {
    writeSettings(
      { "pstack@cursor-plugins": true },
      { "cursor-plugins": { source: { source: "github", repo: "cursor/plugins" } } },
    );
    fakeClaude(INSTALL_SCRIPT);

    await installEnabledClaudePlugins("acct-1", env(), log);

    expect(installedIds()).toEqual(["pstack@cursor-plugins"]);
    expect(callsLog()).toContain("--setting-sources user -p /usage");
    expect(callsLog()).toContain("plugin install pstack@cursor-plugins");
    expect(calls).toContainEqual({
      level: "info",
      event: "claude-plugin-install",
      fields: { account: "acct-1", plugin: "pstack@cursor-plugins" },
    });
  });

  it("does nothing when every enabled plugin is already installed", async () => {
    writeSettings({ "pstack@cursor-plugins": true });
    writeJson(join(home, "plugins", "installed_plugins.json"), {
      version: 2,
      plugins: { "pstack@cursor-plugins": [{ scope: "user" }] },
    });
    fakeClaude(INSTALL_SCRIPT);

    await installEnabledClaudePlugins("acct-1", env(), log);

    expect(callsLog()).toBe("");
    expect(calls).toEqual([]);
  });

  it("skips the marketplace sync when the marketplace is already known", async () => {
    writeSettings(
      { "pstack@cursor-plugins": true },
      { "cursor-plugins": { source: { source: "github", repo: "cursor/plugins" } } },
    );
    writeJson(join(home, "plugins", "known_marketplaces.json"), { "cursor-plugins": {} });
    fakeClaude(INSTALL_SCRIPT);

    await installEnabledClaudePlugins("acct-1", env(), log);

    expect(installedIds()).toEqual(["pstack@cursor-plugins"]);
    expect(callsLog()).not.toContain("--setting-sources");
    expect(callsLog()).toContain("plugin install pstack@cursor-plugins");
  });

  it("does not install a plugin that is disabled", async () => {
    writeSettings({ "pstack@cursor-plugins": false });
    fakeClaude(INSTALL_SCRIPT);

    await installEnabledClaudePlugins("acct-1", env(), log);

    expect(callsLog()).toBe("");
    expect(installedIds()).toEqual([]);
  });

  it("logs an error and does not throw when the install command fails", async () => {
    writeSettings(
      { "pstack@cursor-plugins": true },
      { "cursor-plugins": { source: { source: "github", repo: "cursor/plugins" } } },
    );
    fakeClaude(`printf '%s\\n' "$*" >> "$HOME/claude-calls.log"\nexit 1`);

    await expect(installEnabledClaudePlugins("acct-1", env(), log)).resolves.toBeUndefined();

    expect(calls.some((call) => call.level === "error" && call.event === "claude-plugin-sync")).toBe(true);
    expect(calls.some((call) => call.level === "error" && call.event === "claude-plugin-install")).toBe(true);
    expect(installedIds()).toEqual([]);
  });

  it("logs an error and does not throw when Claude Code is not installed", async () => {
    const empty = join(dir, "empty");
    mkdirSync(empty);
    writeSettings(
      { "pstack@cursor-plugins": true },
      { "cursor-plugins": { source: { source: "github", repo: "cursor/plugins" } } },
    );

    await expect(installEnabledClaudePlugins("acct-1", env(empty), log)).resolves.toBeUndefined();

    expect(calls.some((call) => call.level === "error" && call.event === "claude-plugin-install")).toBe(true);
    expect(installedIds()).toEqual([]);
  });
});