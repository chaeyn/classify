import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "../daemon/errors.js";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";

const CLAUDE_HOMES_DIRNAME = "claude-accounts";

let root: string | null = null;

export function setClaudeHomesRoot(dataDir: string | null): void {
  root = dataDir === null ? null : join(dataDir, CLAUDE_HOMES_DIRNAME);
}

export function claudeHomePath(accountId: string): string | null {
  if (root === null) return null;
  return join(root, folderName(accountId));
}

export function hasClaudeHome(accountId: string): boolean {
  const path = claudeHomePath(accountId);
  return path !== null && existsSync(path);
}

export function claudeAccountEnv(accountId: string): Readonly<Record<string, string>> {
  const path = claudeHomePath(accountId);
  if (path === null || !existsSync(path)) return {};
  return { CLAUDE_CONFIG_DIR: path };
}

export async function createClaudeHome(accountId: string): Promise<void> {
  const path = claudeHomePath(accountId);
  if (path === null) throw new Error("Claude account folders are not set up");
  await mkdir(path, { recursive: true, mode: DIRECTORY_MODE });
}

const CLAUDE_SETTINGS_FILENAME = "settings.json";
const CLAUDE_STATE_FILENAME = ".claude.json";

type JsonObject = Record<string, unknown>;

const DEFAULT_THEME = "auto";
const COPIED_MAPS = ["extraKnownMarketplaces", "enabledPlugins"] as const;

export async function prepareClaudeHome(accountId: string, defaultConfigDir: string): Promise<void> {
  const path = claudeHomePath(accountId);
  if (path === null || !existsSync(path)) return;
  const read = await readObject(join(defaultConfigDir, CLAUDE_SETTINGS_FILENAME));
  const defaults = read === "invalid" ? {} : read;
  await mergeInto(join(path, CLAUDE_STATE_FILENAME), (state) => (state["hasCompletedOnboarding"] === true ? state : { ...state, hasCompletedOnboarding: true }));
  await mergeInto(join(path, CLAUDE_SETTINGS_FILENAME), (settings) => seedSettings(settings, defaults));
  await clearSkillStaging(path);
}

export async function approveClaudeApiKey(accountId: string, apiKey: string): Promise<void> {
  const path = claudeHomePath(accountId);
  if (path === null || !existsSync(path)) return;
  const suffix = apiKey.slice(-20);
  await mergeInto(join(path, CLAUDE_STATE_FILENAME), (state) => {
    const current = isObject(state["customApiKeyResponses"]) ? state["customApiKeyResponses"] : {};
    const approved = Array.isArray(current["approved"])
      ? current["approved"].filter((entry): entry is string => typeof entry === "string")
      : [];
    if (approved.includes(suffix)) return state;
    return { ...state, customApiKeyResponses: { ...current, approved: [...approved, suffix] } };
  });
}

async function clearSkillStaging(home: string): Promise<void> {
  const synced = join(home, "skills", "synced");
  for (const skill of await readdir(synced).catch(() => [])) {
    const staging = join(synced, skill, ".staging");
    const runs = await readdir(staging).catch(() => null);
    if (runs === null) continue;
    for (const run of runs) {
      if (!pidAlive(Number(run))) await rm(join(staging, run), { recursive: true, force: true });
    }
    await rmdir(staging).catch(() => undefined);
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function seedSettings(settings: JsonObject, defaults: JsonObject): JsonObject {
  const next: JsonObject = { ...settings };
  if (next["theme"] === undefined) next["theme"] = typeof defaults["theme"] === "string" ? defaults["theme"] : DEFAULT_THEME;
  if (next["skipDangerousModePermissionPrompt"] === undefined) next["skipDangerousModePermissionPrompt"] = true;
  for (const key of COPIED_MAPS) {
    const from = defaults[key];
    const own = next[key] ?? {};
    if (!isObject(from) || !isObject(own)) continue;
    const missing = Object.entries(from).filter(([name]) => !(name in own));
    if (missing.length > 0) next[key] = { ...own, ...Object.fromEntries(missing) };
  }
  return next;
}

async function mergeInto(file: string, fill: (current: JsonObject) => JsonObject): Promise<void> {
  const current = await readObject(file);
  if (current === "invalid") return;
  const next = fill(current);
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  const staged = `${file}.maru-${String(process.pid)}`;
  await writeFile(staged, `${JSON.stringify(next, null, 2)}\n`, { mode: FILE_MODE });
  await rename(staged, file);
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

const CLAUDE_CREDENTIALS_FILENAME = ".credentials.json";

export async function signOutClaudeHome(accountId: string, logOut: (folder: string) => Promise<void>): Promise<void> {
  const path = claudeHomePath(accountId);
  if (path === null || !existsSync(path)) return;
  await logOut(path);
  await rm(join(path, CLAUDE_CREDENTIALS_FILENAME), { force: true });
}

export async function removeClaudeHome(accountId: string): Promise<void> {
  const path = claudeHomePath(accountId);
  if (path === null) return;
  await rm(path, { recursive: true, force: true });
}

function folderName(accountId: string): string {
  if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(accountId)) return accountId;
  return `id-${createHash("sha256").update(accountId).digest("hex").slice(0, 32)}`;
}
