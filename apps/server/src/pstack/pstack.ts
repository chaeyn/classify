import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WORKER_PSTACK_ENGINES } from "@chaeyn/classify-protocol";

export const PSTACK_REPOSITORY = "cursor/plugins";
export const PSTACK_VERSION = "0.15.51";
export const PSTACK_COMMIT = "c6a1d764ee9eb0308ee099e17c04e566c76128b9";
export const PSTACK_SUBDIRECTORY = "harness/pstack/claude-code";
const PSTACK_LICENSE = "MIT";
export const PSTACK_SKILLS = 60;
export const PSTACK_AGENTS = ["comment-sicko.md", "poteto-agent.md"] as const;
export const PSTACK_TREE_SHA256 = "be3d1b482ec8d191531aec585b7133ebd7c4c51374f372a48c22ba5f4b4ecdb9";
export const PSTACK_ENTRY = "/pstack:poteto-mode";
export const PSTACK_ENGINE_LIST: readonly string[] = WORKER_PSTACK_ENGINES;
export const PSTACK_PRIMARY_ONLY = true;

const SKILLS_DIR = "skills";
const AGENTS_DIR = "agents";

export type PstackVerification =
  | { readonly ok: true; readonly digest: string; readonly files: readonly string[]; readonly dirs: readonly string[] }
  | { readonly ok: false; readonly reason: string };

export type PstackAvailability = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string };

export interface PstackEntryResult {
  readonly prompt: string;
  readonly entry: "default" | "explicit";
}

export function shippedPstackRoot(from: string = import.meta.url): string | null {
  let dir = dirname(fileURLToPath(from));
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(dir, "vendor", "pstack", PSTACK_VERSION);
    if (existsSync(join(candidate, "plugin.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function provisionedPstackPath(dataDir: string): string {
  return join(dataDir, "agents", "pstack", PSTACK_VERSION);
}

function fail(reason: string): { readonly ok: false; readonly reason: string } {
  return { ok: false, reason };
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function readTree(root: string): Promise<{ readonly ok: true; readonly files: readonly string[]; readonly dirs: readonly string[] } | { readonly ok: false; readonly reason: string }> {
  const files: string[] = [];
  const dirs: string[] = [];
  const visit = async (rel: string): Promise<{ readonly ok: false; readonly reason: string } | null> => {
    const abs = rel === "" ? root : join(root, rel);
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      return fail(`pstack tree cannot be read at ${rel === "" ? "." : rel}`);
    }
    entries.sort((left, right) => comparePaths(left.name, right.name));
    for (const entry of entries) {
      const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const stats = await lstat(join(abs, entry.name));
      if (stats.isSymbolicLink()) return fail(`pstack tree contains a symbolic link at ${child}`);
      if (stats.isDirectory()) {
        dirs.push(child);
        const problem = await visit(child);
        if (problem !== null) return problem;
        continue;
      }
      if (!stats.isFile()) return fail(`pstack tree contains an unexpected entry at ${child}`);
      if ((stats.mode & 0o111) !== 0) return fail(`pstack tree contains an executable file at ${child}`);
      files.push(child);
    }
    return null;
  };
  const problem = await visit("");
  if (problem !== null) return problem;
  dirs.sort(comparePaths);
  files.sort(comparePaths);
  return { ok: true, files, dirs };
}

async function readJsonObject(path: string, label: string): Promise<Record<string, unknown> | string> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return `${label} is missing`;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return `${label} is not valid JSON`;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return `${label} is not a JSON object`;
  return parsed as Record<string, unknown>;
}

function manifestProblem(manifest: Record<string, unknown>, where: string): string | null {
  if (manifest["name"] !== "pstack") return `${where} name must be pstack`;
  if (manifest["version"] !== PSTACK_VERSION) return `${where} version must be ${PSTACK_VERSION}`;
  if (manifest["license"] !== PSTACK_LICENSE) return `${where} license must be ${PSTACK_LICENSE}`;
  for (const key of ["hooks", "mcpServers", "mcp_servers"]) {
    if (Object.hasOwn(manifest, key)) return `${where} declares ${key}`;
  }
  return null;
}

async function digestTree(root: string, files: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const file of files) {
    const content = await readFile(join(root, file));
    const fileHash = createHash("sha256").update(content).digest("hex");
    hash.update(`${file}\u0000${fileHash}\n`);
  }
  return hash.digest("hex");
}

export async function verifyPstackTree(root: string, expectedDigest: string = PSTACK_TREE_SHA256): Promise<PstackVerification> {
  let stats;
  try {
    stats = await lstat(root);
  } catch {
    return fail("pstack tree is missing");
  }
  if (stats.isSymbolicLink()) return fail("pstack tree is a symbolic link");
  if (!stats.isDirectory()) return fail("pstack tree is not a directory");
  const listed = await readTree(root);
  if (!listed.ok) return listed;
  const { files, dirs } = listed;
  const top = new Set([...files, ...dirs]);
  if (!top.has("plugin.json")) return fail("plugin.json is missing");
  if (!top.has(".claude-plugin/plugin.json")) return fail(".claude-plugin/plugin.json is missing");
  if (!top.has("LICENSE")) return fail("LICENSE is missing");
  if (!top.has(AGENTS_DIR)) return fail("agents directory is missing");
  if (!top.has(SKILLS_DIR)) return fail("skills directory is missing");
  for (const path of files) {
    if (path === ".mcp.json" || path.endsWith("/.mcp.json") || path.startsWith("hooks/") || path === "hooks.json") {
      return fail(`pstack tree contains a hook or MCP entry at ${path}`);
    }
  }
  for (const path of dirs) {
    if (path === "hooks" || path.startsWith("hooks/")) return fail(`pstack tree contains a hook directory at ${path}`);
  }
  for (const manifestPath of ["plugin.json", ".claude-plugin/plugin.json"]) {
    const manifest = await readJsonObject(join(root, manifestPath), manifestPath);
    if (typeof manifest === "string") return fail(manifest);
    const problem = manifestProblem(manifest, manifestPath);
    if (problem !== null) return fail(problem);
  }
  let license: string;
  try {
    license = await readFile(join(root, "LICENSE"), "utf8");
  } catch {
    return fail("LICENSE cannot be read");
  }
  if (!license.includes("MIT License") || !license.includes("Permission is hereby granted") || !/Copyright/i.test(license)) {
    return fail("LICENSE is not the MIT license text");
  }
  const skillDirs = dirs.filter((dir) => dir.startsWith(`${SKILLS_DIR}/`) && !dir.slice(SKILLS_DIR.length + 1).includes("/"));
  if (skillDirs.length !== PSTACK_SKILLS) {
    return fail(`pstack has ${String(skillDirs.length)} skills, expected ${String(PSTACK_SKILLS)}`);
  }
  for (const dir of skillDirs) {
    if (!files.includes(`${dir}/SKILL.md`)) return fail(`${dir} has no SKILL.md`);
  }
  const agentFiles = files.filter((file) => file.startsWith(`${AGENTS_DIR}/`) && !file.slice(AGENTS_DIR.length + 1).includes("/"));
  for (const expected of PSTACK_AGENTS) {
    if (!agentFiles.includes(`${AGENTS_DIR}/${expected}`)) return fail(`pstack is missing agent ${expected}`);
  }
  if (agentFiles.length !== PSTACK_AGENTS.length) {
    return fail(`pstack has ${String(agentFiles.length)} agents, expected ${String(PSTACK_AGENTS.length)}`);
  }
  const digest = await digestTree(root, files);
  if (digest !== expectedDigest) return fail("pstack tree digest does not match the pinned tree");
  return { ok: true, digest, files, dirs };
}

const inFlight = new Map<string, Promise<PstackAvailability>>();

export function ensurePstack(dataDir: string, bundleRoot: string | null = shippedPstackRoot()): Promise<PstackAvailability> {
  const key = `${dataDir}\u0000${bundleRoot ?? ""}\u0000${PSTACK_VERSION}`;
  const running = inFlight.get(key);
  if (running !== undefined) return running;
  const task = provisionPstack(dataDir, bundleRoot).finally(() => {
    if (inFlight.get(key) === task) inFlight.delete(key);
  });
  inFlight.set(key, task);
  return task;
}

async function provisionPstack(dataDir: string, bundleRoot: string | null): Promise<PstackAvailability> {
  if (bundleRoot === null) return fail(`The bundled pstack ${PSTACK_VERSION} tree is missing from Classify Server.`);
  const bundled = await verifyPstackTree(bundleRoot);
  if (!bundled.ok) return fail(`The bundled pstack ${PSTACK_VERSION} tree is not valid: ${bundled.reason}`);
  const target = provisionedPstackPath(dataDir);
  const existing = await lstat(target).catch(() => null);
  if (existing !== null) {
    const checked = await verifyPstackTree(target);
    if (!checked.ok) return fail(`The provisioned pstack ${PSTACK_VERSION} tree is not valid: ${checked.reason}`);
    return { ok: true, path: target };
  }
  const parent = dirname(target);
  let staging: string | null = null;
  try {
    await mkdir(parent, { recursive: true, mode: 0o700 });
    await chmod(parent, 0o700);
    const temp = await mkdtemp(join(parent, ".staging-"));
    staging = temp;
    await chmod(temp, 0o700);
    for (const dir of bundled.dirs) {
      const path = join(temp, dir);
      await mkdir(path, { recursive: true, mode: 0o700 });
      await chmod(path, 0o700);
    }
    for (const file of bundled.files) {
      const path = join(temp, file);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await copyFile(join(bundleRoot, file), path);
      await chmod(path, 0o600);
    }
    const staged = await verifyPstackTree(temp);
    if (!staged.ok) {
      await rm(temp, { recursive: true, force: true });
      staging = null;
      return fail(`The provisioned pstack ${PSTACK_VERSION} tree could not be verified: ${staged.reason}`);
    }
    try {
      await rename(temp, target);
      staging = null;
    } catch (error) {
      const raced = await lstat(target).catch(() => null);
      if (raced === null) {
        await rm(temp, { recursive: true, force: true });
        staging = null;
        return fail(`The provisioned pstack ${PSTACK_VERSION} tree could not be placed: ${error instanceof Error ? error.message : "rename failed"}`);
      }
      await rm(temp, { recursive: true, force: true });
      staging = null;
      const racedCheck = await verifyPstackTree(target);
      if (!racedCheck.ok) return fail(`The provisioned pstack ${PSTACK_VERSION} tree is not valid: ${racedCheck.reason}`);
      return { ok: true, path: target };
    }
    const checked = await verifyPstackTree(target);
    if (!checked.ok) return fail(`The provisioned pstack ${PSTACK_VERSION} tree is not valid: ${checked.reason}`);
    return { ok: true, path: target };
  } catch (error) {
    if (staging !== null) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    return fail(`The pstack ${PSTACK_VERSION} tree could not be provisioned: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

const SLASH_COMMAND = /^\/[A-Za-z0-9][A-Za-z0-9._:-]*(?:\s|$)/;
const IMPERATIVE_SKILL = /^(?:please\s+)?(?:use|follow|load|apply|read|run|invoke|start|execute)\b[^\n]{0,160}\bskill\b/i;
const SKILL_PREFIX = /^(?:please\s+)?(?:use|follow|load|apply|run|invoke)\s+(?:the\s+)?[`'"]?[A-Za-z0-9][A-Za-z0-9._:-]*(?::[A-Za-z0-9._:-]+)?[`'"]?\s+skill\b/i;
const SKILL_LABEL = /^skill\s*[:=]/i;
const SKILL_FILE = /^(?:please\s+)?(?:use|follow|load|apply|read|run|invoke|start|execute)\b[^\n]{0,160}\bSKILL\.md\b/;
const PSTACK_MENTION = /^(?:please\s+)?(?:use|follow|load|apply|read|run|invoke|start|execute)\b[^\n]{0,160}\bpstack:[a-z0-9][a-z0-9._-]*/i;

function explicitEntryLine(line: string): boolean {
  if (SLASH_COMMAND.test(line)) return true;
  if (IMPERATIVE_SKILL.test(line)) return true;
  if (SKILL_PREFIX.test(line)) return true;
  if (SKILL_LABEL.test(line)) return true;
  if (PSTACK_MENTION.test(line)) return true;
  return SKILL_FILE.test(line);
}

export function hasExplicitSkillEntry(prompt: string): boolean {
  for (const line of prompt.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    return explicitEntryLine(trimmed);
  }
  return false;
}

export function applyPstackEntry(prompt: string, explicit: boolean, entryLine: string = PSTACK_ENTRY): PstackEntryResult {
  if (explicit || hasExplicitSkillEntry(prompt)) return { prompt, entry: "explicit" };
  return { prompt: `${entryLine}\n${prompt}`, entry: "default" };
}
