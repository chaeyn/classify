import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { errorCode } from "../daemon/errors.js";

export function botFolder(dataDir: string, botId: string): string {
  return join(resolve(dataDir), "bots", botId);
}

export function botMemoryFolder(dataDir: string, botId: string): string {
  return join(botFolder(dataDir, botId), "memory");
}

export function teamFolder(dataDir: string, teamId: string): string {
  return join(resolve(dataDir), "teams", teamId);
}

export function teamMemoryFolder(dataDir: string, teamId: string): string {
  return join(teamFolder(dataDir, teamId), "memory");
}

export function contained(candidate: string, roots: readonly string[]): boolean {
  const physical = physicalPath(resolve(candidate));
  for (const root of roots) {
    const realRoot = existingRoot(root);
    if (realRoot === null) continue;
    if (isInside(realRoot, physical)) return true;
  }
  return false;
}

function existingRoot(root: string): string | null {
  try {
    return realpathSync(root);
  } catch {
    return null;
  }
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function physicalPath(absolute: string, depth = 0): string {
  if (depth > 32) return absolute;
  const suffix: string[] = [];
  let current = absolute;
  for (;;) {
    const kind = pathKind(current);
    if (kind === "symlink") {
      try {
        const link = readlinkSync(current);
        const target = resolve(dirname(current), link);
        const next = suffix.length === 0 ? target : join(target, ...suffix);
        return physicalPath(next, depth + 1);
      } catch {
        return joinPath(current, suffix);
      }
    }
    if (kind === "exists") {
      try {
        return joinPath(realpathSync(current), suffix);
      } catch {
        return joinPath(current, suffix);
      }
    }
    if (kind === "error") return joinPath(current, suffix);
    const parent = dirname(current);
    if (parent === current) return absolute;
    suffix.unshift(basename(current));
    current = parent;
  }
}

function pathKind(path: string): "missing" | "symlink" | "exists" | "error" {
  try {
    return lstatSync(path).isSymbolicLink() ? "symlink" : "exists";
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "missing" : "error";
  }
}

function joinPath(root: string, suffix: readonly string[]): string {
  return suffix.length === 0 ? root : join(root, ...suffix);
}
