import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "../daemon/errors.js";
import { ENGINES } from "../engines/worker.js";
import { claudeHomePath } from "./claude-homes.js";
import { lastOutputLine, requireEngineCommand } from "./sign-in.js";

const INSTALL_TIMEOUT_MS = 120_000;
const SYNC_TIMEOUT_MS = 120_000;

type Log = (level: "info" | "error", event: string, fields: Readonly<Record<string, string>>) => void;
type JsonObject = Record<string, unknown>;

interface RunResult {
  readonly ok: boolean;
  readonly problem: string;
}

const tails = new Map<string, Promise<void>>();

export async function installEnabledClaudePlugins(
  accountId: string,
  env: NodeJS.ProcessEnv,
  log?: Log,
): Promise<void> {
  const previous = tails.get(accountId) ?? Promise.resolve();
  const next = previous.then(() => installSafely(accountId, env, log));
  tails.set(accountId, next);
  try {
    await next;
  } finally {
    if (tails.get(accountId) === next) tails.delete(accountId);
  }
}

async function installSafely(accountId: string, env: NodeJS.ProcessEnv, log?: Log): Promise<void> {
  try {
    await installMissing(accountId, env, log);
  } catch (error) {
    log?.("error", "claude-plugin-install", {
      account: accountId,
      problem: error instanceof Error ? error.message : String(error),
    });
  }
}

async function installMissing(accountId: string, env: NodeJS.ProcessEnv, log?: Log): Promise<void> {
  const home = claudeHomePath(accountId);
  if (home === null || !existsSync(home)) return;
  const settings = await readObject(join(home, "settings.json"));
  if (settings === "invalid") return;
  const enabled = enabledPlugins(settings["enabledPlugins"]);
  if (enabled.length === 0) return;
  const installed = await installedPlugins(home);
  const missing = enabled.filter((id) => !installed.has(id));
  if (missing.length === 0) return;
  const command = await requireEngineCommand(ENGINES.claude, env).catch((error: unknown) => {
    log?.("error", "claude-plugin-install", {
      account: accountId,
      problem: error instanceof Error ? error.message : String(error),
    });
    return null;
  });
  if (command === null) return;
  const pluginEnv = { ...command.env, CLAUDE_CONFIG_DIR: home };
  const declared = isObject(settings["extraKnownMarketplaces"]) ? settings["extraKnownMarketplaces"] : {};
  const known = await knownMarketplaces(home);
  const needSync = missing.some((id) => {
    const marketplace = marketplaceOf(id);
    return marketplace !== null && !Object.hasOwn(known, marketplace) && Object.hasOwn(declared, marketplace);
  });
  if (needSync) {
    const synced = await run(
      command.path,
      ["--setting-sources", "user", "-p", "/usage"],
      { ...pluginEnv, CLAUDE_CODE_SYNC_PLUGIN_INSTALL: "1" },
      SYNC_TIMEOUT_MS,
    );
    if (!synced.ok) log?.("error", "claude-plugin-sync", { account: accountId, problem: synced.problem });
  }
  const afterSync = needSync ? await installedPlugins(home) : installed;
  for (const id of missing) {
    if (afterSync.has(id)) continue;
    const result = await run(command.path, ["plugin", "install", id], pluginEnv, INSTALL_TIMEOUT_MS);
    if (result.ok) log?.("info", "claude-plugin-install", { account: accountId, plugin: id });
    else log?.("error", "claude-plugin-install", { account: accountId, plugin: id, problem: result.problem });
  }
}

function enabledPlugins(value: unknown): string[] {
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([id, on]) => (on === true ? [id] : []));
}

function marketplaceOf(id: string): string | null {
  const at = id.lastIndexOf("@");
  return at <= 0 || at === id.length - 1 ? null : id.slice(at + 1);
}

async function installedPlugins(home: string): Promise<ReadonlySet<string>> {
  const read = await readObject(join(home, "plugins", "installed_plugins.json"));
  if (read === "invalid" || !isObject(read["plugins"])) return new Set();
  return new Set(
    Object.entries(read["plugins"]).flatMap(([id, entries]) => (Array.isArray(entries) && entries.length > 0 ? [id] : [])),
  );
}

async function knownMarketplaces(home: string): Promise<JsonObject> {
  const read = await readObject(join(home, "plugins", "known_marketplaces.json"));
  return read === "invalid" ? {} : read;
}

async function readObject(file: string): Promise<JsonObject | "invalid"> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return errorCode(error) === "ENOENT" ? {} : "invalid";
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) ? parsed : "invalid";
  } catch {
    return "invalid";
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function run(bin: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let settled = false;
    const finish = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish({ ok: false, problem: `timed out after ${String(timeoutMs)}ms` });
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", (error) => {
      finish({ ok: false, problem: error.message });
    });
    child.on("close", (code) => {
      if (code === 0) finish({ ok: true, problem: "" });
      else finish({ ok: false, problem: lastOutputLine(output) || `exit ${String(code)}` });
    });
  });
}