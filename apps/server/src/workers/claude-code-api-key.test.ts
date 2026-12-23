import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { claudeHomePath } from "../accounts/claude-homes.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";

const API_KEY = "sk-ant-api03-GATEWAY-CANARY-0123456789abcdef";
const BASE_URL = "https://gateway.example.com";
const MODEL = "amazon/ergo-1.0-ultrafast";

const CAPTURE_ENV = [
  "#!/bin/sh",
  'case " $* " in *" --version "*) printf \'2.1.0 (Claude Code)\\n\'; exit 0 ;; esac',
  'case " $* " in',
  '  *" plugin install "*)',
  '    mkdir -p "$CLAUDE_CONFIG_DIR/plugins"',
  '    echo \'{"version":2,"plugins":{"\'"$3"\'":[{}]}}\' > "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json"',
  '    echo "$*" >> "$HOME/claude-plugin-calls.log"',
  "    exit 0 ;;",
  '  *" --setting-sources user -p /usage "*)',
  '    mkdir -p "$CLAUDE_CONFIG_DIR/plugins"',
  '    echo \'{}\' > "$CLAUDE_CONFIG_DIR/plugins/known_marketplaces.json"',
  '    echo "$*" >> "$HOME/claude-plugin-calls.log"',
  "    exit 0 ;;",
  "esac",
  'case " $* " in *" -- "*) ;; *) exit 0 ;; esac',
  "{",
  'printf \'ANTHROPIC_BASE_URL=%s\\n\' "${ANTHROPIC_BASE_URL-<unset>}"',
  'printf \'ANTHROPIC_AUTH_TOKEN=%s\\n\' "${ANTHROPIC_AUTH_TOKEN-<unset>}"',
  'printf \'ANTHROPIC_API_KEY=%s\\n\' "${ANTHROPIC_API_KEY-<unset>}"',
  'printf \'ANTHROPIC_DEFAULT_HAIKU_MODEL=%s\\n\' "${ANTHROPIC_DEFAULT_HAIKU_MODEL-<unset>}"',
  'printf \'ANTHROPIC_DEFAULT_SONNET_MODEL=%s\\n\' "${ANTHROPIC_DEFAULT_SONNET_MODEL-<unset>}"',
  'printf \'ANTHROPIC_DEFAULT_OPUS_MODEL=%s\\n\' "${ANTHROPIC_DEFAULT_OPUS_MODEL-<unset>}"',
  'printf \'ANTHROPIC_SMALL_FAST_MODEL=%s\\n\' "${ANTHROPIC_SMALL_FAST_MODEL-<unset>}"',
  'printf \'CLAUDE_CONFIG_DIR=%s\\n\' "${CLAUDE_CONFIG_DIR-<unset>}"',
  '} > "$HOME/claude-gateway-env.txt"',
  "while IFS= read -r line; do :; done",
  "",
].join("\n");

afterEach(async () => {
  await closeTmuxWorlds();
});

function writeFakeClaude(world: TmuxWorld): void {
  const bin = (world.runEnv["PATH"] ?? "").split(":")[0] ?? "";
  writeFileSync(join(bin, "claude"), CAPTURE_ENV, { mode: 0o755 });
  for (const env of [world.runEnv, world.services.runEnv]) {
    env["ANTHROPIC_API_KEY"] = "inherited-key";
    env["ANTHROPIC_AUTH_TOKEN"] = "inherited-token";
    env["ANTHROPIC_BASE_URL"] = "https://inherited.example.com";
  }
}

async function unlock(world: TmuxWorld): Promise<void> {
  const unlocked = await run(["unlock"], {
    env: { MARU_HOME: world.dataDir },
    home: world.home,
    stdinText: "test-passphrase-gateway",
    platform: "linux",
  });
  expect(unlocked.exitCode).toBe(0);
}

async function addApiKey(world: TmuxWorld, id: string, bearer: boolean): Promise<void> {
  await unlock(world);
  await callMethod(world.daemon.socketPath, "account.add", {
    kind: "api-key",
    id,
    label: "OpenGateway",
    provider: "anthropic",
    apiKey: API_KEY,
    baseUrl: BASE_URL,
  });
  if (bearer) world.services.db.prepare("UPDATE accounts SET auth = 'bearer' WHERE id = ?").run(id);
}

async function startGatewayWorker(world: TmuxWorld, account: string): Promise<Worker> {
  return callMethod(world.daemon.socketPath, "worker.start", {
    id: "wrk-gateway",
    title: "Gateway worker",
    kind: "local-agent",
    prompt: "Use the gateway",
    bot: "bot-1",
    engine: "claude-code",
    folder: world.work,
    account,
    model: MODEL,
  });
}

function capturedEnv(world: TmuxWorld): Record<string, string> {
  const file = join(world.home, "claude-gateway-env.txt");
  if (!existsSync(file)) return {};
  const entries = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line): [string, string] => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    });
  return Object.fromEntries(entries);
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) return filesUnder(path);
    return info.isFile() ? [path] : [];
  });
}

function expectNoKey(world: TmuxWorld, started: { readonly tmux: string | null }): void {
  const row = world.services.db.prepare("SELECT * FROM workers WHERE id = 'wrk-gateway'").get();
  expect(JSON.stringify(row)).not.toContain(API_KEY);
  expect(world.logs.join("\n")).not.toContain(API_KEY);
  const ps = execFileSync("ps", ["-eo", "args="], { encoding: "utf8" });
  expect(ps).not.toContain(API_KEY);
  if (started.tmux !== null) {
    const [session = "", window = ""] = started.tmux.split(":");
    const socket = session.startsWith("maru-w-") ? ["-L", session] : [];
    const pane = execFileSync("tmux", ["-u", ...socket, "capture-pane", "-p", "-t", `=${session}:=${window}`], {
      env: world.runEnv,
      encoding: "utf8",
    });
    expect(pane).not.toContain(API_KEY);
  }
  for (const file of filesUnder(world.dataDir)) {
    expect(readFileSync(file).includes(API_KEY), file).toBe(false);
  }
}

describe("a Claude Code Worker on an Anthropic API-key account", () => {
  it("runs the CLI with a bearer gateway's base URL, token, and model env, and no subscription token", async () => {
    const world = await bootTmuxWorld();
    writeFakeClaude(world);
    await addApiKey(world, "gateway", true);
    const started = await startGatewayWorker(world, "gateway");
    expect(started).toMatchObject({ status: "running", account: "gateway", model: MODEL });

    const env = await until(() => capturedEnv(world), (seen) => seen["ANTHROPIC_AUTH_TOKEN"] !== undefined, "the CLI env");
    expect(env["ANTHROPIC_BASE_URL"]).toBe(BASE_URL);
    expect(env["ANTHROPIC_AUTH_TOKEN"]).toBe(API_KEY);
    expect(env["ANTHROPIC_API_KEY"]).toBe("<unset>");
    expect(env["ANTHROPIC_DEFAULT_HAIKU_MODEL"]).toBe(MODEL);
    expect(env["ANTHROPIC_DEFAULT_SONNET_MODEL"]).toBe(MODEL);
    expect(env["ANTHROPIC_DEFAULT_OPUS_MODEL"]).toBe(MODEL);
    expect(env["ANTHROPIC_SMALL_FAST_MODEL"]).toBe(MODEL);
    const config = claudeHomePath("gateway");
    expect(config).not.toBeNull();
    expect(env["CLAUDE_CONFIG_DIR"]).toBe(config);
    expect(existsSync(join(config ?? "", ".credentials.json"))).toBe(false);

    rmSync(join(world.home, "claude-gateway-env.txt"));
    expectNoKey(world, started);
  }, 60_000);

  it("uses ANTHROPIC_API_KEY for an x-api-key account and pre-approves only the key's suffix", async () => {
    const world = await bootTmuxWorld();
    writeFakeClaude(world);
    mkdirSync(join(world.home, ".claude"), { recursive: true });
    writeFileSync(
      join(world.home, ".claude", "settings.json"),
      JSON.stringify({
        theme: "dark",
        extraKnownMarketplaces: { "test-plugins": { source: { source: "github", repo: "example/plugins" } } },
        enabledPlugins: { "pstack@test-plugins": true },
      }),
    );
    await addApiKey(world, "gateway-key", false);
    const started = await startGatewayWorker(world, "gateway-key");
    expect(started).toMatchObject({ status: "running", account: "gateway-key" });

    const env = await until(() => capturedEnv(world), (seen) => seen["ANTHROPIC_API_KEY"] !== undefined, "the CLI env");
    expect(env["ANTHROPIC_BASE_URL"]).toBe(BASE_URL);
    expect(env["ANTHROPIC_API_KEY"]).toBe(API_KEY);
    expect(env["ANTHROPIC_AUTH_TOKEN"]).toBe("<unset>");
    const config = claudeHomePath("gateway-key") ?? "";
    expect(env["CLAUDE_CONFIG_DIR"]).toBe(config);
    const state = readFileSync(join(config, ".claude.json"), "utf8");
    expect(JSON.parse(state)).toMatchObject({
      hasCompletedOnboarding: true,
      customApiKeyResponses: { approved: [API_KEY.slice(-20)] },
    });
    expect(state).not.toContain(API_KEY);
    expect(JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))).toMatchObject({
      theme: "dark",
      enabledPlugins: { "pstack@test-plugins": true },
    });
    const installed = join(config, "plugins", "installed_plugins.json");
    expect(JSON.parse(readFileSync(installed, "utf8"))).toMatchObject({
      plugins: { "pstack@test-plugins": [{}] },
    });
    expect(readFileSync(join(world.home, "claude-plugin-calls.log"), "utf8")).toContain("plugin install pstack@test-plugins");

    rmSync(join(world.home, "claude-gateway-env.txt"));
    expectNoKey(world, started);
  }, 60_000);
});