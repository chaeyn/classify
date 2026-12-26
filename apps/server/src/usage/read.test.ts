import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ANTIGRAVITY_GEMINI_DIR_ENV } from "../accounts/antigravity-homes.js";
import { parseClaudeControl, parseCodexRateLimits } from "./parse.js";
import { grokAuthKey, readAgent, readFailure, systemUsageDeps } from "./read.js";

const HOME = "/home/test";
const NOW = new Date("2026-03-10T09:00:00.000Z");

describe("grokAuthKey", () => {
  const client = "https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828";

  it("reads the default sign-in key and skips other deployments", () => {
    const auth = join(HOME, ".grok", "auth.json");
    const files = new Map<string, string>([[auth, JSON.stringify({ [client]: { auth_mode: "oidc", key: "fixture-key" } })]]);
    const read = (path: string) => files.get(path) ?? null;
    expect(grokAuthKey({}, read, HOME)).toBe("fixture-key");
    expect(grokAuthKey({ XAI_API_KEY: "fixture" }, read, HOME)).toBeNull();
    expect(grokAuthKey({ GROK_CLI_CHAT_PROXY_BASE_URL: "http://127.0.0.1:9" }, read, HOME)).toBeNull();
    files.set(join(HOME, ".grok", "config.toml"), "[auth]\nmode = 'custom'\n");
    expect(grokAuthKey({}, read, HOME)).toBeNull();
  });

  it("ignores an API-key entry and a file with no key", () => {
    const auth = join(HOME, ".grok", "auth.json");
    const read = (path: string) => (path === auth ? JSON.stringify({ [client]: { auth_mode: "api_key", key: "fixture-key" } }) : null);
    expect(grokAuthKey({}, read, HOME)).toBeNull();
  });
});

describe("readFailure", () => {
  it("drops a bearer token and a file path from the phrase", () => {
    const phrase = readFailure("grok", new Error("Authorization bearer fixture-token-value at /tmp/secret/grok"));
    expect(phrase.startsWith("Couldn't read Grok usage:")).toBe(true);
    expect(phrase).not.toContain("fixture-token");
    expect(phrase).not.toMatch(/[/\\]/);
  });
});

describe("systemUsageDeps", () => {
  it("speaks Codex app-server and Claude get_usage to a stand-in CLI", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-cli-"));
    const env = { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}` };
    const deps = systemUsageDeps(env, () => NOW);
    const codex = script(dir, "codex-stand-in", codexBody);
    const claude = script(dir, "claude-stand-in", claudeBody);
    const limits = await deps.codexRateLimits(codex);
    expect(parseCodexRateLimits(limits, NOW).limits[0]).toMatchObject({ usedPercent: 3, window: 300 });
    const control = await deps.claudeControl(claude);
    expect(parseClaudeControl(control)).toMatchObject({ answered: true, plan: "Pro", limits: [{ usedPercent: 4 }] });
  });

  it("runs commands with a scratch cwd and TMPDIR under the data directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "usage-scratch-"));
    try {
      const dataDir = join(root, "data");
      const probe = script(root, "probe-stand-in", 'process.stdout.write(process.cwd() + "\\n" + (process.env.TMPDIR ?? ""));');
      const env = { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}` };
      const deps = systemUsageDeps(env, () => NOW, dataDir);
      const output = await deps.exec(probe, []);
      const expected = join(dataDir, "tmp", "usage");
      expect(output.split("\n")).toEqual([expected, expected]);
      expect(statSync(expected).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Antigravity validation required", () => {
  function writeToken(geminiDir: string, token: string): void {
    mkdirSync(join(geminiDir, "antigravity-cli"), { recursive: true });
    writeFileSync(
      join(geminiDir, "antigravity-cli", "antigravity-oauth-token"),
      JSON.stringify({ token: { access_token: token, refresh_token: "synthetic-refresh", expiry: "2099-01-01T00:00:00.000Z" } }),
    );
  }

  function validationRequired(): Promise<Response> {
    return Promise.resolve(
      new Response(JSON.stringify({ error: { status: "VALIDATION_REQUIRED" } }), { status: 403 }),
    );
  }

  it("reports verification required for the shared account without spawning agy -p /quota", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-agy-"));
    const home = join(dir, "home");
    const binDir = join(dir, "bin");
    const marker = join(dir, "called");
    mkdirSync(binDir, { recursive: true });
    writeToken(join(home, ".gemini"), "fixture-token");
    writeFileSync(
      join(binDir, "agy"),
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo 1.6.1; exit 0; fi
printf '%s\n' "$*" >> '${marker}'
exit 1
`,
      { mode: 0o755 },
    );
    vi.stubGlobal("fetch", validationRequired);
    try {
      const env = {
        HOME: home,
        PATH: `${binDir}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
      };
      const deps = systemUsageDeps(env, () => NOW);
      const reading = await readAgent("antigravity", deps);
      expect(reading).toEqual({
        plan: null,
        limits: [],
        unknown: "Verify your Google account to view Antigravity usage.",
      });
      expect(existsSync(marker)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("throws a specific error for HTTP 403 VALIDATION_REQUIRED", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-agy-"));
    const home = join(dir, "home");
    writeToken(join(home, ".gemini"), "fixture-token");
    vi.stubGlobal("fetch", validationRequired);
    try {
      const agy = script(dir, "agy-stand-in", 'if (process.argv[2] === "--version") console.log("1.6.1");');
      const env = { HOME: home, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}` };
      const deps = systemUsageDeps(env, () => NOW);
      await expect(deps.antigravityQuota(agy)).rejects.toThrow("validation required");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Antigravity account usage tokens", () => {
  function writeToken(geminiDir: string, token: string): void {
    mkdirSync(join(geminiDir, "antigravity-cli"), { recursive: true });
    writeFileSync(
      join(geminiDir, "antigravity-cli", "antigravity-oauth-token"),
      JSON.stringify({ token: { access_token: token, refresh_token: "synthetic-refresh", expiry: "2099-01-01T00:00:00.000Z" } }),
    );
  }

  it("reads a managed account token from its gemini dir instead of the default HOME token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-agy-"));
    const home = join(dir, "home");
    const managed = join(dir, "managed");
    writeToken(join(home, ".gemini"), "default-token");
    writeToken(managed, "managed-token");
    let authorization: string | null = null;
    vi.stubGlobal("fetch", (_url: unknown, init: RequestInit) => {
      authorization = new Headers(init.headers).get("authorization");
      return Promise.resolve(new Response(JSON.stringify({ groups: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    });
    try {
      const agy = script(dir, "agy-stand-in", 'if (process.argv[2] === "--version") console.log("1.6.1");');
      const env = {
        HOME: home,
        [ANTIGRAVITY_GEMINI_DIR_ENV]: managed,
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
      };
      const deps = systemUsageDeps(env, () => NOW);
      expect(deps.antigravityManaged).toBe(true);
      expect(systemUsageDeps({ HOME: home }, () => NOW).antigravityManaged).toBe(false);
      await deps.antigravityQuota(agy);
      expect(authorization).toBe("Bearer managed-token");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports a managed account without its own token as signed out without using HOME or agy -p /quota", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-agy-"));
    const home = join(dir, "home");
    const managed = join(dir, "managed");
    const binDir = join(dir, "bin");
    const marker = join(dir, "called");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(managed, { recursive: true });
    writeToken(join(home, ".gemini"), "default-token");
    writeFileSync(
      join(binDir, "agy"),
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.6.1; exit 0; fi\nprintf '%s\\n' "$*" >> '${marker}'\nexit 1\n`,
      { mode: 0o755 },
    );
    const env = {
      HOME: home,
      [ANTIGRAVITY_GEMINI_DIR_ENV]: managed,
      PATH: `${binDir}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
    };
    const deps = systemUsageDeps(env, () => NOW);
    const reading = await readAgent("antigravity", deps);
    expect(reading).toMatchObject({ plan: null, limits: [], unknown: "Not signed in" });
    expect(existsSync(marker)).toBe(false);
  });
});

function script(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return path;
}

const codexBody = `
const { createInterface } = require("node:readline");
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method !== "account/rateLimits/read") return;
  const result = { rateLimits: { planType: "plus", primary: { usedPercent: 3, windowDurationMins: 300, resetsAt: 1800000000 } } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
});
`;

const claudeBody = `
const { createInterface } = require("node:readline");
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type !== "control_request" || !msg.request || msg.request.subtype !== "get_usage") return;
  const response = { rate_limits_available: true, subscription_type: "pro", rate_limits: { five_hour: { utilization: 4, resets_at: null } } };
  const envelope = { type: "control_response", response: { subtype: "success", request_id: msg.request_id, response } };
  process.stdout.write(JSON.stringify(envelope) + "\\n");
});
`;
