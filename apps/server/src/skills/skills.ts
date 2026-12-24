import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { errorCode } from "../daemon/errors.js";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";
import { skillShown } from "./obsidian.js";

const SKILL_NAME = /^[a-z0-9-]+$/;
const FRONT_BYTES = 8192;
const DESCRIPTION_MAX = 1000;
const LEGACY_SKILLS: Readonly<Record<string, string>> = {
  maru: "classify",
  "maru-jobs": "jobs",
  "maru-brief": "brief",
  "maru-mail-send": "mail-send",
};

interface SkillInfo {
  readonly name: string;
  readonly description: string;
}

export function listSkills(dataDir: string): SkillInfo[] {
  const root = skillsRoot(dataDir);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return [];
    throw error;
  }
  const skills: SkillInfo[] = [];
  for (const name of names) {
    if (!SKILL_NAME.test(name) || !skillShown(name)) continue;
    let info;
    try {
      info = statSync(join(root, name));
    } catch {
      continue;
    }
    if (!info.isDirectory()) continue;
    const current = LEGACY_SKILLS[name];
    if (current !== undefined && skillDirectoryExists(root, current)) continue;
    skills.push({ name, description: skillDescription(join(root, name, "SKILL.md")) });
  }
  skills.sort((left, right) => left.name.localeCompare(right.name));
  return skills;
}

function readSkillFile(dataDir: string, name: string): string | null {
  if (!SKILL_NAME.test(name)) return null;
  try {
    return readFileSync(join(skillsRoot(dataDir), name, "SKILL.md"), "utf8");
  } catch {
    return null;
  }
}

export function readSkill(dataDir: string, name: string): string | null {
  const current = LEGACY_SKILLS[name];
  if (current === undefined) return readSkillFile(dataDir, name);
  return readSkillFile(dataDir, current) ?? readSkillFile(dataDir, name);
}

export function skillFolder(dataDir: string, name: string): string {
  const root = skillsRoot(dataDir);
  const current = join(root, name);
  if (existsSync(current)) return current;
  const legacy = Object.entries(LEGACY_SKILLS).find(([, value]) => value === name)?.[0];
  if (legacy !== undefined && existsSync(join(root, legacy))) return join(root, legacy);
  return current;
}

function skillDirectoryExists(root: string, name: string): boolean {
  try {
    return statSync(join(root, name)).isDirectory();
  } catch {
    return false;
  }
}

export function ensureShippedSkills(dataDir: string): void {
  const shipped = shippedSkillsRoot();
  if (shipped === null) return;
  const root = skillsRoot(dataDir);
  mkdirSync(root, { recursive: true, mode: DIRECTORY_MODE });
  chmodSync(root, DIRECTORY_MODE);
  removeStaleLinks(root, shipped);
  let names: string[];
  try {
    names = readdirSync(shipped);
  } catch {
    return;
  }
  for (const name of names) {
    if (!SKILL_NAME.test(name)) continue;
    const source = join(shipped, name);
    let info;
    try {
      info = lstatSync(source);
    } catch {
      continue;
    }
    if (!info.isDirectory()) continue;
    const dest = join(root, name);
    try {
      lstatSync(dest);
      continue;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    symlinkSync(source, dest);
  }
}

function removeStaleLinks(root: string, shipped: string): void {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    const link = join(root, name);
    try {
      if (!lstatSync(link).isSymbolicLink()) continue;
      const target = resolve(root, readlinkSync(link));
      if (!target.startsWith(shipped + sep) || existsSync(target)) continue;
      unlinkSync(link);
    } catch {
      continue;
    }
  }
}

export function shippedSkillsRoot(from: string = import.meta.url): string | null {
  let dir = dirname(fileURLToPath(from));
  for (let depth = 0; depth < 8; depth += 1) {
    const marker = join(dir, "skills", "classify", "SKILL.md");
    if (existsSync(marker)) return join(dir, "skills");
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function skillsRoot(dataDir: string): string {
  return join(dataDir, "skills");
}

export function skillDescription(file: string): string {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(FRONT_BYTES);
    const count = readSync(fd, buffer, 0, FRONT_BYTES, 0);
    return descriptionFrom(buffer.subarray(0, count).toString("utf8"));
  } catch {
    return "";
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export function descriptionFrom(raw: string): string {
  if (!raw.startsWith("---")) return "";
  const newline = raw.indexOf("\n");
  if (newline < 0) return "";
  const close = raw.indexOf("\n---", newline);
  if (close < 0) return "";
  const block = raw.slice(newline + 1, close);
  for (const line of block.split("\n")) {
    const trimmed = line.replace(/\r$/, "");
    if (!trimmed.startsWith("description:")) continue;
    let value = trimmed.slice("description:".length).trim();
    if (value === "" || value === ">" || value === "|" || value === ">-" || value === "|-") return "";
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    return value.replace(/\s+/g, " ").slice(0, DESCRIPTION_MAX);
  }
  return "";
}

export type SkillFileState =
  | { readonly kind: "none" }
  | { readonly kind: "link" }
  | { readonly kind: "other" }
  | { readonly kind: "file"; readonly content: string; readonly hash: string };

export interface OwnedVersion {
  readonly version: number;
  readonly hash: string;
}

interface SkillExtraFile {
  readonly path: string;
  readonly bytes: Buffer;
}

type SkillChange =
  | { readonly kind: "create"; readonly name: string; readonly content: string; readonly files?: readonly SkillExtraFile[] }
  | { readonly kind: "update"; readonly name: string; readonly content: string; readonly baseHash: string }
  | { readonly kind: "retire"; readonly name: string; readonly baseHash: string };

type SkillWriteRefusal = "name" | "link" | "not-owned" | "changed" | "exists" | "missing";

type SkillWriteResult =
  | { readonly ok: true; readonly hash: string; readonly version: number }
  | { readonly ok: false; readonly reason: SkillWriteRefusal };

export function skillHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function skillFileState(dataDir: string, name: string): SkillFileState {
  if (!SKILL_NAME.test(name)) return { kind: "other" };
  const folder = join(skillsRoot(dataDir), name);
  let info;
  try {
    info = lstatSync(folder);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { kind: "none" };
    throw error;
  }
  if (info.isSymbolicLink()) return { kind: "link" };
  if (!info.isDirectory()) return { kind: "other" };
  const file = join(folder, "SKILL.md");
  let fileInfo;
  try {
    fileInfo = lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { kind: "other" };
    throw error;
  }
  if (fileInfo.isSymbolicLink()) return { kind: "link" };
  if (!fileInfo.isFile()) return { kind: "other" };
  const content = readFileSync(file, "utf8");
  return { kind: "file", content, hash: skillHash(content) };
}

export function isLoopMade(state: SkillFileState, owned: OwnedVersion | null): boolean {
  return owned !== null && state.kind === "file" && state.hash === owned.hash;
}

export function applySkillChange(
  dataDir: string,
  change: SkillChange,
  owned: OwnedVersion | null,
  version: number,
): SkillWriteResult {
  if (!SKILL_NAME.test(change.name) || change.name.length > 32) return { ok: false, reason: "name" };
  if (lstatOrNull(skillsRoot(dataDir))?.isSymbolicLink() === true) return { ok: false, reason: "link" };
  const state = skillFileState(dataDir, change.name);
  if (state.kind === "link") return { ok: false, reason: "link" };
  const folder = join(skillsRoot(dataDir), change.name);
  const versions = join(dataDir, "skill-versions", change.name);
  if (change.kind === "create") {
    const extras = change.files ?? [];
    const targets: { readonly absolute: string; readonly bytes: Buffer }[] = [];
    for (const file of extras) {
      const absolute = skillExtraPath(folder, file.path);
      if (absolute === null) return { ok: false, reason: "name" };
      targets.push({ absolute, bytes: file.bytes });
    }
    if (state.kind !== "none") return { ok: false, reason: "exists" };
    mkdirSync(versions, { recursive: true, mode: DIRECTORY_MODE });
    writeFileSync(join(versions, `${String(version)}.md`), change.content, { mode: FILE_MODE });
    mkdirSync(folder, { recursive: true, mode: DIRECTORY_MODE });
    writeAtomic(join(folder, "SKILL.md"), change.content);
    for (const target of targets) {
      mkdirSync(dirname(target.absolute), { recursive: true, mode: DIRECTORY_MODE });
      writeAtomic(target.absolute, target.bytes);
      chmodSync(target.absolute, FILE_MODE);
    }
    return { ok: true, hash: skillHash(change.content), version };
  }
  if (state.kind === "none") return { ok: false, reason: "missing" };
  if (!isLoopMade(state, owned) || state.kind !== "file") return { ok: false, reason: "not-owned" };
  if (state.hash !== change.baseHash) return { ok: false, reason: "changed" };
  mkdirSync(versions, { recursive: true, mode: DIRECTORY_MODE });
  if (change.kind === "retire") {
    renameSync(folder, join(versions, `retired-${String(version)}`));
    return { ok: true, hash: state.hash, version };
  }
  writeFileSync(join(versions, `${String(version)}.md`), change.content, { mode: FILE_MODE });
  writeAtomic(join(folder, "SKILL.md"), change.content);
  return { ok: true, hash: skillHash(change.content), version };
}

function writeAtomic(file: string, content: string | Buffer): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, content, { mode: FILE_MODE });
  renameSync(temporary, file);
}

function skillExtraPath(folder: string, relativePath: string): string | null {
  if (relativePath.length === 0 || relativePath === "SKILL.md" || relativePath.includes("\\") || relativePath.includes("\0")) {
    return null;
  }
  if (relativePath.startsWith("/")) return null;
  const parts = relativePath.split("/");
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) return null;
  const absolute = join(folder, ...parts);
  const rel = relative(folder, absolute);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return absolute;
}

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}
