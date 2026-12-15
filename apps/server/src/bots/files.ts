import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { BotFile } from "@chaeyn/maru-protocol";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";
import { errorCode } from "../daemon/errors.js";
import { MethodError } from "../protocol/errors.js";
import { botFolder, contained } from "../permissions/paths.js";
import { listSkills } from "../skills/skills.js";
import type { TurnSources } from "../loop/context.js";
import { soulPromptText } from "./soul.js";
import { personLine } from "../settings/person.js";

const OUTSIDE = "that path is outside the bot folder";
const LIST_CAP = 10_000;
const PROTOCOL_READ_CAP = 1_000_000;
const PROMPT_READ_CAP = 256_000;

const LAYOUT_DIRS = ["memory/episodic", "memory/sites", "work", "artifacts", "shared"] as const;

interface Located {
  readonly root: string;
  readonly roots: readonly string[];
  readonly relative: string;
  readonly absolute: string;
}

export function locateBotPath(dataDir: string, botId: string, input: string): Located {
  if (input.includes("\0") || input.includes("\\") || isAbsolute(input)) {
    throw new MethodError("forbidden", OUTSIDE);
  }
  const parts = input.split("/");
  if (parts.some((part) => part === "..")) throw new MethodError("forbidden", OUTSIDE);
  const root = botFolder(dataDir, botId);
  const relativePath = parts.filter((part) => part.length > 0 && part !== ".").join("/");
  const absolute = relativePath.length === 0 ? root : join(root, relativePath);
  const roots = allowedRoots(root);
  if (existsSync(root) && !contained(absolute, roots)) throw new MethodError("forbidden", OUTSIDE);
  return { root, roots, relative: relativePath, absolute };
}

export async function listBotFiles(dataDir: string, botId: string, dir: string | undefined): Promise<BotFile[]> {
  const located = locateBotPath(dataDir, botId, dir ?? ".");
  await requireDirectory(located);
  const files: BotFile[] = [];
  await walk(located.absolute, located.root, located.roots, files, new Set<string>());
  files.sort((left, right) => left.path.localeCompare(right.path));
  return files;
}

export async function readBotFile(
  dataDir: string,
  botId: string,
  path: string,
): Promise<{ readonly path: string; readonly text: string; readonly modifiedAt: string }> {
  const located = locateBotPath(dataDir, botId, path);
  if (located.relative.length === 0) throw new MethodError("invalid_params", "path must name a file");
  let info;
  try {
    info = await stat(located.absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new MethodError("not_found", "no such file");
    throw error;
  }
  if (info.isDirectory()) throw new MethodError("invalid_params", "not a file");
  if (info.size > PROTOCOL_READ_CAP) throw new MethodError("invalid_params", "file is too large");
  const buffer = await readFile(located.absolute);
  if (buffer.includes(0)) throw new MethodError("invalid_params", "not a text file");
  return { path: located.relative, text: buffer.toString("utf8"), modifiedAt: info.mtime.toISOString() };
}

export async function writeBotFile(
  dataDir: string,
  botId: string,
  path: string,
  text: string,
  baseModifiedAt: string | undefined,
): Promise<BotFile> {
  const located = locateBotPath(dataDir, botId, path);
  if (located.relative.length === 0) throw new MethodError("invalid_params", "path must name a file");
  await ensureTree(located.root, located.root);
  if (!contained(located.absolute, located.roots)) throw new MethodError("forbidden", OUTSIDE);
  const parent = dirname(located.absolute);
  if (!contained(parent, located.roots)) throw new MethodError("forbidden", OUTSIDE);
  await ensureTree(parent, located.root);

  const existing = await readExisting(located.absolute, located.roots);
  if (existing !== null && !existing.includes(0) && existing.toString("utf8") === text) {
    return fileInfo(located);
  }
  if (baseModifiedAt !== undefined) {
    if (existing === null) throw new MethodError("conflict", "the file changed");
    const info = await stat(located.absolute);
    if (info.mtime.toISOString() !== baseModifiedAt) throw new MethodError("conflict", "the file changed");
  }
  await writeFile(located.absolute, text, { encoding: "utf8", mode: FILE_MODE });
  await chmod(located.absolute, FILE_MODE);
  return fileInfo(located);
}

export async function deleteBotFile(dataDir: string, botId: string, path: string): Promise<void> {
  const located = locateBotPath(dataDir, botId, path);
  if (located.relative.length === 0) throw new MethodError("invalid_params", "path must name a file");
  let info;
  try {
    info = await lstat(located.absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new MethodError("not_found", "no such file");
    throw error;
  }
  if (info.isSymbolicLink()) {
    if (!contained(located.absolute, located.roots)) throw new MethodError("forbidden", OUTSIDE);
    await unlink(located.absolute);
    return;
  }
  if (info.isDirectory()) throw new MethodError("invalid_params", "not a file");
  await unlink(located.absolute);
}

export async function provisionBotFolder(dataDir: string, botId: string, name: string, text?: string): Promise<void> {
  const root = botFolder(dataDir, botId);
  await ensureTree(root, root);
  const instructions = join(root, "instructions.md");
  if (!existsSync(instructions)) {
    const safeName = name.replace(/\r?\n/g, " ");
    const body = text === undefined || text.trim() === "" ? `# ${safeName}\n` : text.endsWith("\n") ? text : `${text}\n`;
    await writeFile(instructions, body, { encoding: "utf8", mode: FILE_MODE });
    await chmod(instructions, FILE_MODE);
  }
  const facts = join(root, "memory", "facts.md");
  await ensureTree(dirname(facts), root);
  if (!existsSync(facts)) {
    await writeFile(facts, "", { encoding: "utf8", mode: FILE_MODE });
    await chmod(facts, FILE_MODE);
  }
  for (const dir of LAYOUT_DIRS) await ensureTree(join(root, dir), root);
}

export async function removeBotFolder(dataDir: string, botId: string): Promise<void> {
  const root = botFolder(dataDir, botId);
  let info;
  try {
    info = await lstat(root);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink()) {
    await unlink(root);
    return;
  }
  await rm(root, { recursive: true, force: true });
}

export function readTurnSources(dataDir: string, botId: string, person: string | null = null): TurnSources {
  const root = botFolder(dataDir, botId);
  const instructions = readCapped(join(root, "instructions.md"), root);
  const profile = readCapped(join(dataDir, "profile.md"), dataDir);
  const facts = readCapped(join(root, "memory", "facts.md"), memoryRoot(root));
  return {
    instructions: instructions.text,
    soul: soulPromptText(dataDir, botId),
    profile: [personLine(person), profile.text].filter((part) => part.length > 0).join("\n\n"),
    facts: facts.text,
    brief: "",
    decisions: "",
    skills: listSkills(dataDir),
    unread: {
      instructions: instructions.truncated,
      profile: profile.truncated,
      facts: facts.truncated,
    },
  };
}

export function readBotInstructions(dataDir: string, botId: string): string {
  const root = botFolder(dataDir, botId);
  return readCapped(join(root, "instructions.md"), root).text;
}

type MemoryFileName = "facts.md" | "superseded.md";

export function readMemoryText(dataDir: string, botId: string, name: MemoryFileName): string {
  const root = botFolder(dataDir, botId);
  return readCapped(join(root, "memory", name), memoryRoot(root)).text;
}

export function writeMemoryText(dataDir: string, botId: string, name: MemoryFileName, text: string): boolean {
  const root = botFolder(dataDir, botId);
  if (!existsSync(root)) return false;
  const folder = join(root, "memory");
  const file = join(folder, name);
  try {
    mkdirSync(folder, { recursive: true, mode: DIRECTORY_MODE });
    if (!contained(file, [memoryRoot(root)])) return false;
    const staged = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(staged, text, { encoding: "utf8", mode: FILE_MODE });
    chmodSync(staged, FILE_MODE);
    renameSync(staged, file);
    return true;
  } catch {
    return false;
  }
}

async function requireDirectory(located: Located): Promise<void> {
  let info;
  try {
    info = await stat(located.absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new MethodError("not_found", "no such directory");
    throw error;
  }
  if (!info.isDirectory()) throw new MethodError("invalid_params", "not a directory");
}

async function walk(dir: string, root: string, roots: readonly string[], files: BotFile[], visited: Set<string>): Promise<void> {
  const real = realpathSync(dir);
  if (visited.has(real)) return;
  visited.add(real);
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const absolute = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(absolute, root, roots, files, visited);
      continue;
    }
    if (entry.isSymbolicLink()) {
      if (!contained(absolute, roots)) continue;
      let info;
      try {
        info = await stat(absolute);
      } catch {
        continue;
      }
      if (info.isDirectory()) {
        await walk(absolute, root, roots, files, visited);
        continue;
      }
      if (!info.isFile()) continue;
      pushFile(files, root, absolute, info.size, info.mtime);
      continue;
    }
    if (!entry.isFile()) continue;
    let info;
    try {
      info = await stat(absolute);
    } catch {
      continue;
    }
    pushFile(files, root, absolute, info.size, info.mtime);
  }
}

function pushFile(files: BotFile[], root: string, absolute: string, size: number, mtime: Date): void {
  if (files.length === LIST_CAP) throw new MethodError("invalid_params", "too many files");
  files.push({ path: relative(root, absolute).split(sep).join("/"), size, modifiedAt: mtime.toISOString() });
}

async function readExisting(absolute: string, roots: readonly string[]): Promise<Buffer | null> {
  let info;
  try {
    info = await lstat(absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  if (info.isDirectory()) throw new MethodError("invalid_params", "not a file");
  if (!contained(absolute, roots)) throw new MethodError("forbidden", OUTSIDE);
  return readFile(absolute);
}

async function fileInfo(located: Located): Promise<BotFile> {
  const info = await stat(located.absolute);
  return { path: located.relative, size: info.size, modifiedAt: info.mtime.toISOString() };
}

async function ensureTree(dir: string, root: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIRECTORY_MODE });
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  let current = dir;
  for (;;) {
    if (current !== root && !current.startsWith(prefix)) return;
    await chmod(current, DIRECTORY_MODE);
    if (current === root) return;
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function memoryRoot(root: string): string {
  return allowedRoots(root).at(-1) ?? root;
}

function allowedRoots(root: string): readonly string[] {
  const memory = join(root, "memory");
  try {
    return lstatSync(memory).isSymbolicLink() ? [root, realpathSync(memory)] : [root];
  } catch {
    return [root];
  }
}

function readCapped(file: string, root: string): { readonly text: string; readonly truncated: boolean } {
  if (!existsSync(root) || !contained(file, [root])) return { text: "", truncated: false };
  let info;
  try {
    info = statSync(file);
  } catch {
    return { text: "", truncated: false };
  }
  if (!info.isFile()) return { text: "", truncated: false };
  const truncated = info.size > PROMPT_READ_CAP;
  const length = Math.min(info.size, PROMPT_READ_CAP);
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const count = readSync(fd, buffer, 0, length, 0);
    const slice = buffer.subarray(0, count);
    if (slice.includes(0)) return { text: "", truncated: false };
    return { text: slice.toString("utf8"), truncated };
  } finally {
    closeSync(fd);
  }
}
