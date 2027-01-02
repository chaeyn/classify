import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DSH_VERSION, dshProfileDir } from "../engines/dsh.js";
import { yaml } from "../lazy/yaml.js";

export const PSTACK_DSH_REPOSITORY = "yet-tang/pstack-dsh";
export const PSTACK_DSH_COMMIT = "fdcd4221bed9c1c2fa28d180baf39a88952e9e9c";
export const PSTACK_DSH_PACKAGE = "pstack-dsh";
export const PSTACK_DSH_PACKAGE_VERSION = "0.15.51-dsh.3";
export const PSTACK_DSH_VERSION = "0.15.51";
export const PSTACK_DSH_LICENSE = "MIT";
export const PSTACK_DSH_ENGINE_CONSTRAINT = "^0.4.0-rc.2";
export const PSTACK_DSH_SKILLS = 64;
export const PSTACK_DSH_FILES = 646;
export const PSTACK_DSH_AGENT_PROMPTS = ["comment-sicko.md", "poteto-agent.md"] as const;
export const PSTACK_DSH_MODEL_SKILLS = ["control-cli", "control-ui", "create-skill", "deslop", "setup-pstack"] as const;
export const PSTACK_DSH_ENTRY = "/poteto-mode";
export const PSTACK_DSH_ORIGINAL_TREE_SHA256 = "97bee574763c03bd6ddb699f3c6cc662b1e4cad7bf3f37b6b423a64af045d1a8";
export const PSTACK_DSH_TREE_SHA256 = "aeefd99aba06dde930118fdecd1a7b19670376bd940363001d7f12ea8792c12a";
export const PSTACK_DSH_EXCEPTIONS: Readonly<Record<string, string>> = {
  "scripts/dsh-sessions.mjs": "e45b93a8ca186e7f9afc64b9e2bbb3e4a974fddacc5708315095434c6cfcbf12",
  "skills/poteto-mode/scripts/worktree-audit.sh": "1402f697bcb1389c5cb82bd42c3c0bc50e17377309c242d889c700f1d81e191a",
};
export const PSTACK_DSH_EXECUTABLES = [
  "scripts/dsh-sessions.mjs",
  "skills/poteto-mode/scripts/watch-pr/watch-pr",
  "skills/poteto-mode/scripts/worktree-audit.sh",
  "skills/show-me-your-work/scripts/log.sh",
  "skills/statechart/scripts/statechart",
  "skills/statechart/scripts/test/java.ts",
] as const;
export const PSTACK_DSH_ENGAGEMENT_PROVEN = true;

const AGENT_PROMPTS_DIR = "docs/harness/agent-prompts";
const SKILLS_DIR = "skills";
const REQUIRED_TOP = ["package.json", "index.js", "catalog.json", "cordis.patch.yml", "LICENSE", "LICENSE-cursor-team-kit", "NOTICE.md", "README.md", "docs", "skills", "scripts", "locale", "icon.png"];
const LIFECYCLE_KEYS = ["preinstall", "install", "postinstall", "prepare", "prepack", "postpack", "prepublish", "prepublishOnly", "publish", "postpublish"];

export type PstackDshVerification =
  | { readonly ok: true; readonly digest: string; readonly files: readonly string[]; readonly dirs: readonly string[] }
  | { readonly ok: false; readonly reason: string };

export type PstackDshAvailability =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: string };

type Version = { readonly major: number; readonly minor: number; readonly patch: number; readonly pre: readonly (number | string)[] };

function parseVersion(value: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (match === null) return null;
  const pre = match[4] === undefined ? [] : match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre };
}

function compareVersions(left: Version, right: Version): number {
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0;
  if (left.pre.length === 0) return 1;
  if (right.pre.length === 0) return -1;
  const count = Math.max(left.pre.length, right.pre.length);
  for (let index = 0; index < count; index += 1) {
    const a = left.pre[index];
    const b = right.pre[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    if (typeof a === "number" && typeof b === "number") return a - b;
    if (typeof a === "number") return -1;
    if (typeof b === "number") return 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

function upperForCaret(base: Version): Version {
  if (base.major > 0) return { major: base.major + 1, minor: 0, patch: 0, pre: [0] };
  if (base.minor > 0) return { major: 0, minor: base.minor + 1, patch: 0, pre: [0] };
  return { major: 0, minor: 0, patch: base.patch + 1, pre: [0] };
}

function comparatorAllows(token: string, version: Version): boolean | null {
  const match = /^(>=|<=|>|<|=|\^)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(token);
  if (match === null) return null;
  const operator = match[1] ?? "=";
  const versionText = match[2];
  if (versionText === undefined) return null;
  const base = parseVersion(versionText);
  if (base === null) return null;
  const order = compareVersions(version, base);
  if (operator === "=") return order === 0;
  if (operator === ">=") return order >= 0;
  if (operator === "<=") return order <= 0;
  if (operator === ">") return order > 0;
  if (operator === "<") return order < 0;
  return order >= 0 && compareVersions(version, upperForCaret(base)) < 0;
}

export function dshConstraintAllows(constraint: string, version: string): boolean {
  const tokens = constraint.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return false;
  const parsed = parseVersion(version);
  if (parsed === null) return false;
  for (const token of tokens) {
    if (comparatorAllows(token, parsed) !== true) return false;
  }
  return true;
}

function fail(reason: string): { readonly ok: false; readonly reason: string } {
  return { ok: false, reason };
}

function objectOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

async function digestTree(root: string, files: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file}\u0000${sha256(await readFile(join(root, file)))}\n`);
  }
  return hash.digest("hex");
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
      return fail(`pstack-dsh tree cannot be read at ${rel === "" ? "." : rel}`);
    }
    entries.sort((left, right) => comparePaths(left.name, right.name));
    for (const entry of entries) {
      const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const stats = await lstat(join(abs, entry.name));
      if (stats.isSymbolicLink()) return fail(`pstack-dsh tree contains a symbolic link at ${child}`);
      if (stats.isDirectory()) {
        dirs.push(child);
        const problem = await visit(child);
        if (problem !== null) return problem;
        continue;
      }
      if (!stats.isFile()) return fail(`pstack-dsh tree contains an unexpected entry at ${child}`);
      const executable = (stats.mode & 0o111) !== 0;
      if (executable && !(PSTACK_DSH_EXECUTABLES as readonly string[]).includes(child)) {
        return fail(`pstack-dsh tree contains an unexpected executable file at ${child}`);
      }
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

function hookPath(path: string): boolean {
  const parts = path.split("/");
  return path === "hooks.json" || path.startsWith("hooks/") || parts.includes("hooks") || path === ".mcp.json" || path.endsWith("/.mcp.json");
}

function registrationProblem(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = yaml().parse(text) as unknown;
  } catch {
    return "cordis.patch.yml is not valid YAML";
  }
  if (!Array.isArray(parsed) || parsed.length !== 1) return "cordis.patch.yml must contain exactly one patch entry";
  const entry = objectOf(parsed[0]);
  if (entry === null) return "cordis.patch.yml entry is not an object";
  const keys = Object.keys(entry);
  if (keys.length !== 1 || keys[0] !== "insert") return "cordis.patch.yml must contain only the pstack bundle insert";
  const inserted = entry["insert"];
  if (!Array.isArray(inserted) || inserted.length !== 1) return "cordis.patch.yml must insert exactly one plugin row";
  const row = objectOf(inserted[0]);
  if (row === null || row["id"] !== "pstack" || row["name"] !== PSTACK_DSH_PACKAGE) {
    return "cordis.patch.yml must register the pstack plugin";
  }
  if (Object.keys(row).some((key) => key !== "id" && key !== "name" && key !== "config")) return "cordis.patch.yml registers an unexpected plugin field";
  const config = objectOf(row["config"]);
  if (config === null || Object.keys(config).length !== 0) {
    return "cordis.patch.yml pstack config must be empty";
  }
  return null;
}

function catalogProblem(catalog: unknown, skillNames: readonly string[]): string | null {
  if (catalog === null || typeof catalog !== "object" || Array.isArray(catalog)) return "catalog.json is not an object";
  const skills = (catalog as Record<string, unknown>)["skills"];
  if (!Array.isArray(skills)) return "catalog.json has no skills list";
  if (skills.length !== PSTACK_DSH_SKILLS) return `catalog.json lists ${String(skills.length)} skills, expected ${String(PSTACK_DSH_SKILLS)}`;
  const names: string[] = [];
  const modelSkills: string[] = [];
  for (const item of skills) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return "catalog.json has an invalid skill entry";
    const entry = item as Record<string, unknown>;
    if (typeof entry["name"] !== "string" || entry["name"].length === 0) return "catalog.json has a skill without a name";
    if (typeof entry["description"] !== "string" || entry["description"].length === 0) return `catalog.json skill ${entry["name"]} has no description`;
    names.push(entry["name"]);
    if (entry["modelInvocable"] === true) modelSkills.push(entry["name"]);
    if (entry["modelInvocable"] !== true && entry["modelInvocable"] !== false) return `catalog.json skill ${entry["name"]} has an invalid modelInvocable flag`;
    if (entry["userInvocable"] !== true) return `catalog.json skill ${entry["name"]} is not user-invocable`;
  }
  const sorted = [...skillNames].sort(comparePaths);
  const catalogSorted = [...names].sort(comparePaths);
  if (sorted.length !== catalogSorted.length || sorted.some((name, index) => name !== catalogSorted[index])) {
    return "catalog.json skills do not match the bundled skill folders";
  }
  const modelSorted = [...modelSkills].sort(comparePaths);
  const expected = [...PSTACK_DSH_MODEL_SKILLS].sort(comparePaths);
  if (modelSorted.length !== expected.length || modelSorted.some((name, index) => name !== expected[index])) {
    return "catalog.json model-invocable skills do not match the pinned list";
  }
  return null;
}

async function licenseProblem(root: string): Promise<string | null> {
  for (const name of ["LICENSE", "LICENSE-cursor-team-kit"]) {
    let text: string;
    try {
      text = await readFile(join(root, name), "utf8");
    } catch {
      return `${name} is missing`;
    }
    if (!text.includes("MIT License") || !text.includes("Permission is hereby granted") || !/Copyright/i.test(text)) {
      return `${name} is not the MIT license text`;
    }
  }
  return null;
}

export async function verifyPstackDshTree(root: string, expectedDigest: string = PSTACK_DSH_TREE_SHA256): Promise<PstackDshVerification> {
  let stats;
  try {
    stats = await lstat(root);
  } catch {
    return fail("pstack-dsh tree is missing");
  }
  if (stats.isSymbolicLink()) return fail("pstack-dsh tree is a symbolic link");
  if (!stats.isDirectory()) return fail("pstack-dsh tree is not a directory");
  const listed = await readTree(root);
  if (!listed.ok) return listed;
  const { files, dirs } = listed;
  const present = new Set([...files, ...dirs]);
  for (const required of REQUIRED_TOP) {
    if (!present.has(required)) return fail(`${required} is missing`);
  }
  for (const path of files) {
    if (hookPath(path)) return fail(`pstack-dsh tree contains a hook or MCP entry at ${path}`);
  }
  for (const dir of dirs) {
    if (hookPath(dir)) return fail(`pstack-dsh tree contains a hook directory at ${dir}`);
  }
  let manifest: Record<string, unknown>;
  try {
    const parsed = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return fail("package.json is not a JSON object");
    manifest = parsed as Record<string, unknown>;
  } catch {
    return fail("package.json is missing or not valid JSON");
  }
  if (manifest["name"] !== PSTACK_DSH_PACKAGE) return fail(`package.json name must be ${PSTACK_DSH_PACKAGE}`);
  if (manifest["version"] !== PSTACK_DSH_PACKAGE_VERSION) return fail(`package.json version must be ${PSTACK_DSH_PACKAGE_VERSION}`);
  if (manifest["license"] !== PSTACK_DSH_LICENSE) return fail(`package.json license must be ${PSTACK_DSH_LICENSE}`);
  for (const key of ["hooks", "mcpServers", "mcp_servers"]) {
    if (Object.hasOwn(manifest, key)) return fail(`package.json declares ${key}`);
  }
  const scripts = manifest["scripts"];
  if (scripts !== undefined) {
    const scriptRecord = objectOf(scripts);
    if (scriptRecord === null) return fail("package.json scripts is not an object");
    for (const key of Object.keys(scriptRecord)) {
      if (LIFECYCLE_KEYS.includes(key)) return fail(`package.json declares a ${key} script`);
    }
  }
  const constraint = objectOf(manifest["engines"])?.["dsh"];
  if (constraint !== PSTACK_DSH_ENGINE_CONSTRAINT) return fail(`package.json dsh constraint must be ${PSTACK_DSH_ENGINE_CONSTRAINT}`);
  if (!dshConstraintAllows(constraint, DSH_VERSION)) return fail(`package.json dsh constraint ${constraint} does not allow pinned DSH ${DSH_VERSION}`);
  const dsh = objectOf(manifest["dsh"]);
  const bundle = dsh === null ? null : objectOf(dsh["bundle"]);
  const patch = bundle === null ? undefined : bundle["patch"];
  if (patch !== "./cordis.patch.yml") return fail("package.json dsh.bundle.patch must be ./cordis.patch.yml");
  const license = await licenseProblem(root);
  if (license !== null) return fail(license);
  let patchText: string;
  try {
    patchText = await readFile(join(root, "cordis.patch.yml"), "utf8");
  } catch {
    return fail("cordis.patch.yml is missing");
  }
  const registration = registrationProblem(patchText);
  if (registration !== null) return fail(registration);
  const skillDirs = dirs.filter((dir) => dir.startsWith(`${SKILLS_DIR}/`) && !dir.slice(SKILLS_DIR.length + 1).includes("/"));
  if (skillDirs.length !== PSTACK_DSH_SKILLS) {
    return fail(`pstack-dsh has ${String(skillDirs.length)} skills, expected ${String(PSTACK_DSH_SKILLS)}`);
  }
  for (const dir of skillDirs) {
    if (!files.includes(`${dir}/SKILL.md`)) return fail(`${dir} has no SKILL.md`);
  }
  const skillNames = skillDirs.map((dir) => dir.slice(SKILLS_DIR.length + 1));
  let catalog: unknown;
  try {
    catalog = JSON.parse(await readFile(join(root, "catalog.json"), "utf8")) as unknown;
  } catch {
    return fail("catalog.json is missing or not valid JSON");
  }
  const catalogIssue = catalogProblem(catalog, skillNames);
  if (catalogIssue !== null) return fail(catalogIssue);
  const promptFiles = files.filter((file) => file.startsWith(`${AGENT_PROMPTS_DIR}/`) && !file.slice(AGENT_PROMPTS_DIR.length + 1).includes("/"));
  if (promptFiles.length !== PSTACK_DSH_AGENT_PROMPTS.length) {
    return fail(`pstack-dsh has ${String(promptFiles.length)} agent prompts, expected ${String(PSTACK_DSH_AGENT_PROMPTS.length)}`);
  }
  for (const expected of PSTACK_DSH_AGENT_PROMPTS) {
    if (!promptFiles.includes(`${AGENT_PROMPTS_DIR}/${expected}`)) return fail(`pstack-dsh is missing agent prompt ${expected}`);
  }
  for (const path of PSTACK_DSH_EXECUTABLES) {
    const info = await lstat(join(root, path)).catch(() => null);
    if (info === null || !info.isFile()) return fail(`pstack-dsh is missing executable ${path}`);
    if ((info.mode & 0o111) === 0) return fail(`pstack-dsh file ${path} must be executable`);
  }
  for (const [path, expected] of Object.entries(PSTACK_DSH_EXCEPTIONS)) {
    let content: Buffer;
    try {
      content = await readFile(join(root, path));
    } catch {
      return fail(`pstack-dsh exception ${path} is missing`);
    }
    if (sha256(content) !== expected) return fail(`pstack-dsh exception ${path} does not match its pinned SHA-256`);
  }
  if (files.length !== PSTACK_DSH_FILES) return fail(`pstack-dsh has ${String(files.length)} files, expected ${String(PSTACK_DSH_FILES)}`);
  const digest = await digestTree(root, files);
  if (digest !== expectedDigest) return fail("pstack-dsh tree digest does not match the pinned tree");
  return { ok: true, digest, files, dirs };
}

export function shippedPstackDshRoot(from: string = import.meta.url): string | null {
  let dir = dirname(fileURLToPath(from));
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(dir, "vendor", "pstack-dsh", PSTACK_DSH_PACKAGE_VERSION);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function provisionedPstackDshPath(dataDir: string): string {
  return join(dataDir, "agents", "pstack-dsh", PSTACK_DSH_PACKAGE_VERSION);
}

const inFlight = new Map<string, Promise<PstackDshAvailability>>();

export function ensurePstackDsh(dataDir: string, bundleRoot: string | null = shippedPstackDshRoot()): Promise<PstackDshAvailability> {
  const key = `${dataDir}\u0000${bundleRoot ?? ""}\u0000${PSTACK_DSH_PACKAGE_VERSION}`;
  const running = inFlight.get(key);
  if (running !== undefined) return running;
  const task = provisionPstackDsh(dataDir, bundleRoot).finally(() => {
    if (inFlight.get(key) === task) inFlight.delete(key);
  });
  inFlight.set(key, task);
  return task;
}

function fileMode(path: string): number {
  return (PSTACK_DSH_EXECUTABLES as readonly string[]).includes(path) ? 0o700 : 0o600;
}

async function provisionPstackDsh(dataDir: string, bundleRoot: string | null): Promise<PstackDshAvailability> {
  if (bundleRoot === null) return fail(`The bundled pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree is missing from Classify Server.`);
  const bundled = await verifyPstackDshTree(bundleRoot);
  if (!bundled.ok) return fail(`The bundled pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree is not valid: ${bundled.reason}`);
  const target = provisionedPstackDshPath(dataDir);
  const existing = await lstat(target).catch(() => null);
  if (existing !== null) {
    const checked = await verifyPstackDshTree(target);
    if (!checked.ok) return fail(`The provisioned pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree is not valid: ${checked.reason}`);
    return { ok: true, path: target };
  }
  const parent = dirname(target);
  let staging: string | null = null;
  try {
    await mkdir(dirname(parent), { recursive: true, mode: 0o700 });
    await chmod(dirname(parent), 0o700);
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
      await chmod(path, fileMode(file));
    }
    const staged = await verifyPstackDshTree(temp);
    if (!staged.ok) {
      await rm(temp, { recursive: true, force: true });
      staging = null;
      return fail(`The provisioned pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree could not be verified: ${staged.reason}`);
    }
    try {
      await rename(temp, target);
      staging = null;
    } catch (error) {
      const raced = await lstat(target).catch(() => null);
      if (raced === null) {
        await rm(temp, { recursive: true, force: true });
        staging = null;
        return fail(`The provisioned pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree could not be placed: ${error instanceof Error ? error.message : "rename failed"}`);
      }
      await rm(temp, { recursive: true, force: true });
      staging = null;
      const racedCheck = await verifyPstackDshTree(target);
      if (!racedCheck.ok) return fail(`The provisioned pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree is not valid: ${racedCheck.reason}`);
      return { ok: true, path: target };
    }
    const checked = await verifyPstackDshTree(target);
    if (!checked.ok) return fail(`The provisioned pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree is not valid: ${checked.reason}`);
    return { ok: true, path: target };
  } catch (error) {
    if (staging !== null) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    return fail(`The pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree could not be provisioned: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

type ProfileManifest = {
  dependencies?: unknown;
  dsh?: unknown;
  [key: string]: unknown;
};

function profileDependencies(manifest: ProfileManifest): Record<string, string> {
  const record = objectOf(manifest.dependencies);
  if (record === null) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

function profileBundles(manifest: ProfileManifest): string[] | null {
  const dsh = objectOf(manifest.dsh);
  if (dsh === null) return null;
  const profile = objectOf(dsh["profile"]);
  if (profile === null) return null;
  const bundles = profile["bundles"];
  if (!Array.isArray(bundles) || !bundles.every((name) => typeof name === "string")) return null;
  return bundles;
}

function profileSections(manifest: ProfileManifest): { readonly dsh: Record<string, unknown>; readonly profile: Record<string, unknown> } {
  const dsh = objectOf(manifest.dsh) ?? {};
  return { dsh, profile: objectOf(dsh["profile"]) ?? {} };
}

function withoutDependency(dependencies: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(dependencies)) {
    if (key !== PSTACK_DSH_PACKAGE) result[key] = value;
  }
  return result;
}

type ProfileResult = { readonly ok: true; readonly profileDir: string } | { readonly ok: false; readonly reason: string };

const profileLocks = new Map<string, Promise<unknown>>();

function withProfileLock<T>(home: string, task: () => Promise<T>): Promise<T> {
  const previous = profileLocks.get(home) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  profileLocks.set(home, settled);
  void settled.then(() => {
    if (profileLocks.get(home) === settled) profileLocks.delete(home);
  });
  return next;
}

function readProfileManifest(profileDir: string): ProfileManifest | string {
  let raw: string;
  try {
    raw = readFileSync(join(profileDir, "package.json"), "utf8");
  } catch {
    return "the Classify DSH profile is not initialized";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return "the Classify DSH profile manifest is not valid JSON";
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return "the Classify DSH profile manifest is not an object";
  const manifest = parsed as ProfileManifest;
  const dsh = objectOf(manifest.dsh);
  if (dsh === null) return "the Classify DSH profile manifest has no dsh section";
  const profile = objectOf(dsh["profile"]);
  if (profile === null) return "the Classify DSH profile manifest has no dsh.profile section";
  if (profileBundles(manifest) === null) return "the Classify DSH profile manifest has no bundles list";
  if (manifest.dependencies !== undefined && objectOf(manifest.dependencies) === null) {
    return "the Classify DSH profile manifest has invalid dependencies";
  }
  return manifest;
}

async function writeProfileManifest(profileDir: string, manifest: ProfileManifest): Promise<void> {
  const path = join(profileDir, "package.json");
  const temporary = join(profileDir, `.package.json.${String(process.pid)}.${String(Date.now())}.tmp`);
  await writeFile(temporary, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, path);
  await chmod(path, 0o600);
}

export async function installDshProfileBundle(home: string, pluginPath: string): Promise<ProfileResult> {
  return withProfileLock(home, () => installDshProfileBundleLocked(home, pluginPath));
}

async function installDshProfileBundleLocked(home: string, pluginPath: string): Promise<ProfileResult> {
  const profileDir = dshProfileDir(home);
  const manifest = readProfileManifest(profileDir);
  if (typeof manifest === "string") return { ok: false, reason: manifest };
  const previousDependencies = profileDependencies(manifest);
  const dependencies = { ...previousDependencies, [PSTACK_DSH_PACKAGE]: `file:${pluginPath}` };
  const previousBundles = profileBundles(manifest) ?? [];
  const bundles = previousBundles.includes(PSTACK_DSH_PACKAGE) ? previousBundles : [...previousBundles, PSTACK_DSH_PACKAGE];
  const changed =
    previousDependencies[PSTACK_DSH_PACKAGE] !== `file:${pluginPath}` ||
    bundles.length !== previousBundles.length ||
    manifest.dependencies === undefined;
  try {
    await mkdir(profileDir, { recursive: true, mode: 0o700 });
    await chmod(profileDir, 0o700);
    if (changed) {
      const sections = profileSections(manifest);
      await writeProfileManifest(profileDir, {
        ...manifest,
        dependencies,
        dsh: { ...sections.dsh, profile: { ...sections.profile, bundles } },
      });
    }
    const modules = join(profileDir, "node_modules");
    await mkdir(modules, { recursive: true, mode: 0o700 });
    await chmod(modules, 0o700);
    const link = join(modules, PSTACK_DSH_PACKAGE);
    const existing = await lstat(link).catch(() => null);
    let linked = false;
    if (existing !== null) {
      if (existing.isSymbolicLink()) {
        const target = await readlink(link).catch(() => "");
        if (resolve(dirname(link), target) === resolve(pluginPath)) linked = true;
        else await unlink(link);
      } else if (existing.isDirectory()) {
        await rm(link, { recursive: true, force: true });
      } else {
        await unlink(link);
      }
    }
    if (!linked) await symlink(pluginPath, link, "dir");
    const verified = await verifyProfileInstall(home, pluginPath);
    if (verified !== null) return { ok: false, reason: verified };
    return { ok: true, profileDir };
  } catch (error) {
    return { ok: false, reason: `the Classify DSH profile install failed: ${error instanceof Error ? error.message : "unknown error"}` };
  }
}

async function verifyProfileInstall(home: string, pluginPath: string): Promise<string | null> {
  const profileDir = dshProfileDir(home);
  const manifest = readProfileManifest(profileDir);
  if (typeof manifest === "string") return manifest;
  if (profileDependencies(manifest)[PSTACK_DSH_PACKAGE] !== `file:${pluginPath}`) return "the Classify DSH profile does not reference the pinned pstack-dsh tree";
  const bundles = profileBundles(manifest) ?? [];
  if (!bundles.includes(PSTACK_DSH_PACKAGE)) return "the Classify DSH profile does not list the pstack-dsh bundle";
  const link = join(profileDir, "node_modules", PSTACK_DSH_PACKAGE);
  try {
    const info = await lstat(link);
    if (!info.isSymbolicLink()) return "the Classify DSH profile bundle link is missing";
    const target = await readlink(link);
    if (resolve(dirname(link), target) !== resolve(pluginPath)) return "the Classify DSH profile bundle link points elsewhere";
  } catch {
    return "the Classify DSH profile bundle link is missing";
  }
  return null;
}

export function dshProfileHasPstack(home: string): boolean {
  try {
    const manifest = readProfileManifest(dshProfileDir(home));
    if (typeof manifest === "string") return false;
    const bundles = profileBundles(manifest) ?? [];
    return bundles.includes(PSTACK_DSH_PACKAGE) || profileDependencies(manifest)[PSTACK_DSH_PACKAGE] !== undefined;
  } catch {
    return false;
  }
}

export async function removeDshProfileBundle(home: string): Promise<void> {
  return withProfileLock(home, async () => {
    const profileDir = dshProfileDir(home);
    const manifest = readProfileManifest(profileDir);
    if (typeof manifest !== "string") {
      const previousDependencies = profileDependencies(manifest);
      const hadDependency = Object.hasOwn(previousDependencies, PSTACK_DSH_PACKAGE);
      const dependencies = withoutDependency(previousDependencies);
      const previousBundles = profileBundles(manifest) ?? [];
      const bundles = previousBundles.filter((name) => name !== PSTACK_DSH_PACKAGE);
      if (hadDependency || bundles.length !== previousBundles.length) {
        const sections = profileSections(manifest);
        await writeProfileManifest(profileDir, {
          ...manifest,
          ...(hadDependency || manifest.dependencies !== undefined ? { dependencies } : {}),
          dsh: { ...sections.dsh, profile: { ...sections.profile, bundles } },
        }).catch(() => undefined);
      }
    }
    const link = join(profileDir, "node_modules", PSTACK_DSH_PACKAGE);
    const existing = await lstat(link).catch(() => null);
    if (existing !== null) {
      if (existing.isDirectory()) await rm(link, { recursive: true, force: true }).catch(() => undefined);
      else await unlink(link).catch(() => undefined);
    }
  });
}

export async function writePstackDshDisablePatch(runDir: string): Promise<string> {
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  await chmod(runDir, 0o700);
  const path = join(runDir, "dsh-pstack-off.patch.yml");
  const temporary = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`;
  const content = yaml().stringify([{ id: "pstack", disabled: true }]);
  await writeFile(temporary, content, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, path);
  await chmod(path, 0o600);
  return path;
}
