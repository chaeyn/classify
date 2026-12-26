import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { UsageAgentName, UsageLimit } from "@chaeyn/classify-protocol";
import { ANTIGRAVITY_GEMINI_DIR_ENV, antigravityTokenIn } from "../accounts/antigravity-homes.js";
import { ensureScratchDir } from "../daemon/paths.js";
import { resolveEngine, withBinDir } from "../engines/resolve.js";
import {
  grokFailure,
  parseAntigravityQuota,
  parseAntigravitySummary,
  parseClaudeControl,
  parseClaudeUsage,
  parseCodexRateLimits,
  parseGrokBilling,
  parseGrokUsage,
} from "./parse.js";

export const READ_TIMEOUT_MS = 45_000;
const OUTPUT_LIMIT = 1_000_000;

export type AgentReading = {
  readonly plan: string | null;
  readonly limits: readonly UsageLimit[];
  readonly unknown: string | null;
  readonly spawned?: true;
};

export type UsageDeps = {
  readonly now: () => Date;
  readonly locate: (bin: string, installDirs: readonly string[]) => Promise<string | null>;
  readonly exec: (path: string, args: readonly string[]) => Promise<string>;
  readonly codexRateLimits: (path: string) => Promise<unknown>;
  readonly claudeControl: (path: string) => Promise<unknown>;
  readonly grokBilling: () => Promise<unknown>;
  readonly antigravityQuota: (path: string) => Promise<unknown>;
  readonly antigravityManaged?: boolean;
};

type Source = {
  readonly bin: string;
  readonly installDirs: readonly string[];
  readonly read?: (path: string, deps: UsageDeps) => Promise<AgentReading>;
};

const SOURCES: Readonly<Record<UsageAgentName, Source>> = {
  claude: {
    bin: "claude",
    installDirs: ["~/.claude/local"],
    read: readClaude,
  },
  codex: {
    bin: "codex",
    installDirs: [],
    read: async (path, deps) => {
      const usage = parseCodexRateLimits(await deps.codexRateLimits(path), deps.now());
      return figures(usage.plan, usage.limits);
    },
  },
  grok: { bin: "grok", installDirs: ["~/.grok/bin"], read: readGrok },
  antigravity: { bin: "agy", installDirs: [], read: readAntigravity },
};

const AGENT_LABEL: Readonly<Record<UsageAgentName, string>> = {
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
  antigravity: "Antigravity",
};

const UNKNOWN_MAX = 200;

export function readFailure(agent: UsageAgentName, error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const known = agent === "grok" ? grokFailure(message) : null;
  const detail = known ?? commandDetail(message);
  return clip(`Couldn't read ${AGENT_LABEL[agent]} usage: ${detail}`);
}

function commandDetail(message: string): string {
  const line = message
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0 && !part.startsWith("Command failed:"));
  const cleaned = scrub(line ?? "the command failed")
    .replace(/(?:^|\s)(?:[A-Za-z]:)?[/\\][^\s]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : "the command failed";
}

function scrub(text: string): string {
  return text.replace(/bearer\s+\S+/gi, "bearer").replace(/\b(?:sk|rk|ghp|xai|ya29)-[A-Za-z0-9_-]{8,}\b/gi, "");
}

function clip(text: string): string {
  return text.length <= UNKNOWN_MAX ? text : `${text.slice(0, UNKNOWN_MAX - 1)}…`;
}

export async function readClaudeIdentity(deps: UsageDeps): Promise<string | null> {
  const path = await deps.locate(SOURCES.claude.bin, SOURCES.claude.installDirs);
  if (path === null) return null;
  try {
    const parsed: unknown = JSON.parse(await deps.exec(path, ["auth", "status"]));
    const email = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["email"] : null;
    return typeof email === "string" && email.trim().length >= 3 ? email.trim() : null;
  } catch {
    return null;
  }
}

export async function readAgent(agent: UsageAgentName, deps: UsageDeps): Promise<AgentReading> {
  const source = SOURCES[agent];
  const path = await deps.locate(source.bin, source.installDirs);
  if (path === null) return { plan: null, limits: [], unknown: "Not installed" };
  if (source.read === undefined) return { plan: null, limits: [], unknown: "No usage command" };
  try {
    return await source.read(path, deps);
  } catch (error) {
    return { plan: null, limits: [], unknown: readFailure(agent, error) };
  }
}

function figures(plan: string | null, limits: readonly UsageLimit[]): AgentReading {
  return { plan, limits, unknown: limits.length === 0 ? "No usage reported" : null };
}

async function readClaude(path: string, deps: UsageDeps): Promise<AgentReading> {
  const control = await deps.claudeControl(path).catch(() => null);
  if (control !== null) {
    const parsed = parseClaudeControl(control);
    if (parsed.answered) return figures(parsed.plan, parsed.limits);
  }
  return figures(null, parseClaudeUsage(await deps.exec(path, ["-p", "/usage"]), deps.now()));
}

async function readAntigravity(path: string, deps: UsageDeps): Promise<AgentReading> {
  let failure: unknown = null;
  const limits = await deps
    .antigravityQuota(path)
    .then(parseAntigravitySummary)
    .catch((error: unknown) => {
      failure = error;
      return [];
    });
  if (limits.length > 0) return figures(null, limits);
  if (failure instanceof Error && failure.message === "validation required") {
    return { plan: null, limits: [], unknown: "Verify your Google account to view Antigravity usage." };
  }
  if (deps.antigravityManaged === true) {
    if (failure === null) return figures(null, []);
    const message = failure instanceof Error ? failure.message : "";
    return { plan: null, limits: [], unknown: /not signed in/i.test(message) ? "Not signed in" : readFailure("antigravity", failure) };
  }
  return { ...figures(null, parseAntigravityQuota(await deps.exec(path, ["-p", "/quota"]))), spawned: true };
}

const GROK_PRIVACY = "Switch your xAI account to Privacy Mode to show Grok usage limits.";

async function readGrok(path: string, deps: UsageDeps): Promise<AgentReading> {
  try {
    const parsed = parseGrokBilling(await deps.grokBilling());
    if (parsed.limits.length > 0) return figures(parsed.plan, parsed.limits);
  } catch (error) {
    if (error instanceof Error && error.message === "privacy mode") return { plan: null, limits: [], unknown: GROK_PRIVACY };
  }
  try {
    const parsed = parseGrokUsage(await deps.exec(path, ["usage", "--json"]));
    if (parsed.limits.length > 0) return figures(parsed.plan, parsed.limits);
    return { plan: parsed.plan, limits: [], unknown: parsed.unknown };
  } catch (error) {
    return { plan: null, limits: [], unknown: readFailure("grok", error) };
  }
}

type UsageScratch = {
  readonly cwd: string;
  readonly env: (base: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
};

async function usageScratch(dataDir: string | undefined): Promise<UsageScratch> {
  if (dataDir === undefined) return { cwd: tmpdir(), env: (base) => base };
  const cwd = await ensureScratchDir(dataDir, "usage");
  return { cwd, env: (base) => ({ ...base, TMPDIR: cwd }) };
}

export function systemUsageDeps(env: NodeJS.ProcessEnv, now: () => Date, dataDir?: string): UsageDeps {
  const versions = new Map<string, string>();
  return {
    now,
    locate: async (bin, installDirs) => {
      const found = await resolveEngine({ label: bin, bin, installDirs }, env);
      return found.found ? found.path : null;
    },
    exec: async (path, args) => {
      const scratch = await usageScratch(dataDir);
      return run(path, args, scratch.env(withBinDir(env, path)), scratch.cwd);
    },
    codexRateLimits: async (path) => {
      const scratch = await usageScratch(dataDir);
      return codexRateLimits(path, scratch.env(withBinDir(env, path)), scratch.cwd);
    },
    claudeControl: async (path) => {
      const scratch = await usageScratch(dataDir);
      return claudeControl(path, scratch.env(withBinDir(env, path)), scratch.cwd);
    },
    grokBilling: () => grokBilling(env),
    antigravityQuota: (path) => antigravityQuota(path, env, now, versions, dataDir),
    antigravityManaged: antigravityGeminiDir(env) !== null,
  };
}

function antigravityGeminiDir(env: NodeJS.ProcessEnv): string | null {
  const dir = env[ANTIGRAVITY_GEMINI_DIR_ENV]?.trim();
  return dir !== undefined && dir.length > 0 ? dir : null;
}

function run(path: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      path,
      [...args],
      { cwd, env, timeout: READ_TIMEOUT_MS, maxBuffer: OUTPUT_LIMIT, windowsHide: true },
      (error, stdout) => {
        if (error === null) resolve(stdout);
        else reject(error instanceof Error ? error : new Error("command failed"));
      },
    );
  });
}

const CODEX_REQUESTS = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "classify", version: "0" } } },
  { jsonrpc: "2.0", method: "initialized" },
  { jsonrpc: "2.0", id: 2, method: "account/rateLimits/read", params: null },
];

function codexRateLimits(path: string, env: NodeJS.ProcessEnv, cwd: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, ["app-server"], { cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const timer = setTimeout(() => {
      finish(new Error("codex app-server timed out"));
    }, READ_TIMEOUT_MS);
    const lines = createInterface({ input: child.stdout });
    let done = false;
    function finish(error: Error | null, result?: unknown): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.kill();
      if (error === null) resolve(result);
      else reject(error);
    }
    lines.on("line", (line) => {
      const reply = parseLine(line);
      if (reply?.["id"] !== 2) return;
      if (reply["error"] !== undefined) finish(new Error("codex refused the rate limit read"));
      else finish(null, reply["result"]);
    });
    child.on("error", (error) => {
      finish(error);
    });
    lines.on("close", () => {
      finish(new Error("codex app-server exited"));
    });
    child.stdin.on("error", (error) => {
      finish(error);
    });
    child.stdin.write(CODEX_REQUESTS.map((request) => JSON.stringify(request)).join("\n") + "\n");
  });
}

function parseLine(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const CLAUDE_ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompts", "none", "--tools", ""] as const;

function claudeControl(path: string, env: NodeJS.ProcessEnv, cwd: string): Promise<unknown> {
  return new Promise((resolve) => {
    const child = spawn(path, [...CLAUDE_ARGS], { cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const timer = setTimeout(() => {
      finish(null);
    }, READ_TIMEOUT_MS);
    const lines = createInterface({ input: child.stdout });
    let done = false;
    function finish(result: unknown): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.kill();
      resolve(result);
    }
    lines.on("line", (line) => {
      const message = parseLine(line);
      if (message?.["type"] !== "control_response") return;
      const response = record(message["response"]);
      if (response === null) return;
      if (response["request_id"] !== undefined && response["request_id"] !== "1") return;
      if (response["subtype"] !== "success") finish(null);
      else finish(response["response"] ?? null);
    });
    child.on("error", () => {
      finish(null);
    });
    lines.on("close", () => {
      finish(null);
    });
    child.stdin.on("error", () => {
      finish(null);
    });
    const request = { type: "control_request", request_id: "1", request: { subtype: "get_usage", skip_behaviors: true } };
    child.stdin.write(`${JSON.stringify(request)}\n`);
  });
}

const HTTP_MS = 15_000;
export const ANTIGRAVITY_QUOTA_URL = "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const TOKEN_MARGIN_MS = 60_000;
const GROK_USAGE_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const GROK_CLIENTS = ["https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828", "https://accounts.x.ai/sign-in"] as const;
const GROK_CUSTOM_ENV = [
  "GROK_OIDC_ISSUER",
  "GROK_OIDC_CLIENT_ID",
  "GROK_OAUTH2_ISSUER",
  "GROK_OAUTH2_CLIENT_ID",
  "GROK_OAUTH2_PRINCIPAL_TYPE",
  "GROK_OAUTH2_PRINCIPAL_ID",
  "GROK_AUTH_PROVIDER_COMMAND",
  "GROK_LOCAL_AUTH",
  "GROK_CLI_CHAT_PROXY_BASE_URL",
  "GROK_MODELS_BASE_URL",
  "GROK_CONFIG",
  "GROK_CONFIG_PATH",
] as const;
const GROK_CUSTOM_CONFIG = /^\s*(?:\[\[?\s*)?["']?(?:auth|grok_com_config|endpoints)["']?\s*[.\]=]/m;

export function grokAuthKey(env: NodeJS.ProcessEnv, read: (path: string) => string | null, home: string): string | null {
  if ((env.XAI_API_KEY ?? "").trim().length > 0) return null;
  if (GROK_CUSTOM_ENV.some((name) => (env[name] ?? "").trim().length > 0)) return null;
  const base = env.GROK_HOME?.trim() || join(home, ".grok");
  for (const name of ["config.toml", "managed_config.toml", "requirements.toml"]) {
    const config = read(join(base, name));
    if (config !== null && GROK_CUSTOM_CONFIG.test(config)) return null;
  }
  for (const name of ["managed_config.toml", "requirements.toml"]) {
    const config = read(join("/etc/grok", name));
    if (config !== null && GROK_CUSTOM_CONFIG.test(config)) return null;
  }
  const raw = env.GROK_AUTH?.trim() || read(join(base, "auth.json"));
  if (raw === null || raw.length === 0) return null;
  const root = record(parseJson(raw));
  if (root === null) return null;
  const credential = GROK_CLIENTS.map((client) => record(root[client])).find((entry) => entry !== null) ?? null;
  if (credential === null || credential["auth_mode"] === "api_key") return null;
  const key = credential["key"];
  return typeof key === "string" && key.trim().length > 0 ? key.trim() : null;
}

function antigravityTokenFile(env: NodeJS.ProcessEnv): string {
  const managed = antigravityGeminiDir(env);
  if (managed !== null) return antigravityTokenIn(managed);
  return join(homeOf(env), ".gemini", "antigravity-cli", "antigravity-oauth-token");
}

function antigravityAccessToken(parsed: unknown, now: Date): string | null {
  const token = record(record(parsed)?.["token"]);
  const access = token?.["access_token"];
  if (typeof access !== "string" || access.trim().length === 0) return null;
  const expiry = typeof token?.["expiry"] === "string" ? Date.parse(token["expiry"]) : Number.NaN;
  if (!Number.isFinite(expiry) || expiry - TOKEN_MARGIN_MS <= now.getTime()) return null;
  return access.trim();
}

function antigravityVersion(output: string): string | null {
  const match = /^\s*v?(\d{1,4}\.\d{1,4}\.\d{1,6})\s*$/m.exec(output);
  return match?.[1] ?? null;
}

function antigravityAgent(version: string): string {
  return `antigravity/cli/${version}`;
}

async function antigravityQuota(path: string, env: NodeJS.ProcessEnv, now: () => Date, versions: Map<string, string>, dataDir: string | undefined): Promise<unknown> {
  const token = antigravityAccessToken(parseJson(readText(antigravityTokenFile(env))), now());
  if (token === null) throw new Error("not signed in");
  const scratch = await usageScratch(dataDir);
  const version = versions.get(path) ?? antigravityVersion(await run(path, ["--version"], scratch.env(withBinDir(env, path)), scratch.cwd));
  if (version === null) throw new Error("the usage request failed");
  versions.set(path, version);
  try {
    return await requestJson(ANTIGRAVITY_QUOTA_URL, {
      method: "POST",
      token,
      body: "{}",
      headers: { "content-type": "application/json", "user-agent": antigravityAgent(version) },
    });
  } catch (error) {
    versions.delete(path);
    throw error;
  }
}

function grokBilling(env: NodeJS.ProcessEnv): Promise<unknown> {
  const token = grokAuthKey(env, readText, homeOf(env));
  if (token === null) return Promise.reject(new Error("not signed in"));
  return requestJson(GROK_USAGE_URL, { method: "GET", token, body: null, headers: { accept: "application/json" } });
}

async function requestJson(
  url: string,
  init: { method: "GET" | "POST"; token: string; body: string | null; headers: Record<string, string> },
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method,
      headers: { ...init.headers, authorization: `Bearer ${init.token}` },
      signal: AbortSignal.timeout(HTTP_MS),
      ...(init.body === null ? {} : { body: init.body }),
    });
  } catch (error) {
    throw new Error("the usage request failed", { cause: error });
  }
  const text = await response.text();
  if (response.status === 403 && text.includes("WKE=privacy-mode:")) throw new Error("privacy mode");
  if (response.status === 403 && text.includes("VALIDATION_REQUIRED")) throw new Error("validation required");
  if (response.status === 429) throw new Error("rate limited");
  if (!response.ok) throw new Error("the usage request failed");
  const parsed = parseJson(text);
  if (parsed === null) throw new Error("the usage request failed");
  return parsed;
}

function homeOf(env: NodeJS.ProcessEnv): string {
  return env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
}

function readText(path: string): string | null {
  try {
    const text = readFileSync(path, "utf8");
    return text.length > 1_000_000 ? null : text;
  } catch {
    return null;
  }
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
