import { lstat, open, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DeviceParams, DeviceResult } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { containsSecret } from "../tools/redact.js";
import {
  EXTERNAL_EXPORT_MARKER,
  EXTERNAL_MAX_CHUNKS_PER_FILE,
  EXTERNAL_MAX_FILES,
  EXTERNAL_MAX_FILE_BYTES,
  EXTERNAL_MAX_SOURCE_BYTES,
  EXTERNAL_READ_CHUNK_BYTES,
  isEpisodicExternalPath,
  isExternalMarkdown,
  isHardExcludedExternalPath,
  isHiddenExternalPath,
  matchesExternalExclude,
  normalizeExternalPathList,
  normalizeExternalRelPath,
  sha256Hex,
  splitMarkdownChunks,
} from "./external.js";

export interface ExternalWorld {
  readonly env: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  readonly asideInfoPaths?: readonly string[];
}

interface ResolvedRoot {
  readonly realRoot: string;
  readonly singleFile?: {
    readonly name: string;
    readonly absolute: string;
    readonly size: number;
    readonly mtime: string;
  };
}

interface FileSkipCounts {
  hidden: number;
  episodic: number;
  symlink: number;
  oversize: number;
  limit: number;
  secret: number;
}

type ScanFile = DeviceResult<"memory.source.scan">["files"][number];

export async function scanExternalSource(
  world: ExternalWorld,
  params: DeviceParams<"memory.source.scan">,
): Promise<DeviceResult<"memory.source.scan">> {
  const includes = normalizeExternalPathList(params.include);
  const excludes = normalizeExternalPathList(params.exclude);
  if (includes === null || excludes === null) {
    throw new MethodError("invalid_params", "external source paths must be relative inside the source folder");
  }
  const known = new Map<string, ScanFile>();
  for (const entry of params.known) {
    const path = normalizeExternalRelPath(entry.path);
    if (path === null) throw new MethodError("invalid_params", "the known file path is invalid");
    known.set(path, { path, sha256: entry.sha256, size: entry.size, mtime: entry.mtime });
  }
  let resolved: ResolvedRoot;
  try {
    resolved = await resolveExternalRoot(world, params.root);
  } catch (error) {
    if (error instanceof MethodError && error.code === "not_found" && isExternalMarkdown(params.root) && known.size > 0) {
      return {
        files: [],
        removed: [...known.keys()].sort(),
        skipped: { hidden: 0, episodic: 0, symlink: 0, oversize: 0, limit: 0, secret: 0 },
        truncated: false,
      };
    }
    throw error;
  }
  const { realRoot } = resolved;
  const skipped: FileSkipCounts = { hidden: 0, episodic: 0, symlink: 0, oversize: 0, limit: 0, secret: 0 };
  const files: ScanFile[] = [];
  const accepted = new Set<string>();
  const visitedDirs = new Set<string>();
  const visitedFiles = new Set<string>();
  let fileCount = 0;
  let totalBytes = 0;

  const processFile = async (rel: string, absolute: string, size: number, mtime: string): Promise<void> => {
    if (visitedFiles.has(rel)) return;
    visitedFiles.add(rel);
    if (!isExternalMarkdown(rel)) return;
    if (isHardExcludedExternalPath(rel) || matchesExternalExclude(rel, excludes)) return;
    const previous = known.get(rel);
    let digest: string;
    let length: number;
    if (previous !== undefined && previous.size === size && previous.mtime === mtime) {
      digest = previous.sha256;
      length = previous.size;
    } else {
      if (size > EXTERNAL_MAX_FILE_BYTES) {
        skipped.oversize += 1;
        return;
      }
      let bytes: Buffer;
      try {
        bytes = await readFile(absolute);
      } catch {
        return;
      }
      if (bytes.length > EXTERNAL_MAX_FILE_BYTES) {
        skipped.oversize += 1;
        return;
      }
      const content = bytes.toString("utf8");
      if (containsSecret(content)) {
        skipped.secret += 1;
        return;
      }
      if (splitMarkdownChunks(content).length > EXTERNAL_MAX_CHUNKS_PER_FILE) {
        skipped.limit += 1;
        return;
      }
      digest = sha256Hex(bytes);
      length = bytes.length;
    }
    if (fileCount >= EXTERNAL_MAX_FILES || totalBytes + length > EXTERNAL_MAX_SOURCE_BYTES) {
      skipped.limit += 1;
      return;
    }
    files.push({ path: rel, sha256: digest, size: length, mtime });
    accepted.add(rel);
    fileCount += 1;
    totalBytes += length;
  };

  const visitFile = async (rel: string): Promise<void> => {
    const absolute = join(realRoot, ...rel.split("/"));
    if (!inside(realRoot, absolute)) return;
    const found = await lstatOrNull(absolute);
    if (found === null) return;
    if (found.isSymbolicLink()) {
      skipped.symlink += 1;
      return;
    }
    if (!found.isFile()) return;
    await processFile(rel, absolute, Number(found.size), found.mtime.toISOString());
  };

  const visitDir = async (rel: string): Promise<void> => {
    if (visitedDirs.has(rel)) return;
    visitedDirs.add(rel);
    const absolute = rel.length === 0 ? realRoot : join(realRoot, ...rel.split("/"));
    if (rel.length > 0 && !inside(realRoot, absolute)) return;
    const real = await realpath(absolute).catch(() => null);
    if (real === null || (real !== realRoot && !inside(realRoot, real))) return;
    const found = await lstatOrNull(absolute);
    if (found === null) return;
    if (found.isSymbolicLink()) {
      skipped.symlink += 1;
      return;
    }
    if (!found.isDirectory()) {
      if (found.isFile()) await visitFile(rel);
      return;
    }
    if (await pathExists(join(absolute, EXTERNAL_EXPORT_MARKER))) return;
    let names: string[];
    try {
      names = (await readdir(absolute)).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const child = rel.length === 0 ? name : `${rel}/${name}`;
      if (isHiddenExternalPath(child)) {
        skipped.hidden += 1;
        continue;
      }
      if (isEpisodicExternalPath(child)) {
        skipped.episodic += 1;
        continue;
      }
      if (matchesExternalExclude(child, excludes)) continue;
      const childAbsolute = join(absolute, name);
      const childStat = await lstatOrNull(childAbsolute);
      if (childStat === null) continue;
      if (childStat.isSymbolicLink()) {
        skipped.symlink += 1;
        continue;
      }
      if (childStat.isDirectory()) {
        if (await pathExists(join(childAbsolute, EXTERNAL_EXPORT_MARKER))) continue;
        await visitDir(child);
        continue;
      }
      if (childStat.isFile()) {
        if (!isExternalMarkdown(child)) continue;
        if (isHardExcludedExternalPath(child) || matchesExternalExclude(child, excludes)) continue;
        await processFile(child, childAbsolute, Number(childStat.size), childStat.mtime.toISOString());
      }
    }
  };

  if (resolved.singleFile !== undefined) {
    const file = resolved.singleFile;
    await processFile(file.name, file.absolute, file.size, file.mtime);
  } else if (includes.length === 0) {
    await visitDir("");
  } else {
    for (const pattern of [...includes].sort()) {
      const rel = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
      if (isHiddenExternalPath(rel)) {
        skipped.hidden += 1;
        continue;
      }
      if (isEpisodicExternalPath(rel)) {
        skipped.episodic += 1;
        continue;
      }
      if (matchesExternalExclude(rel, excludes)) continue;
      const absolute = join(realRoot, ...rel.split("/"));
      if (!inside(realRoot, absolute)) continue;
      const found = await lstatOrNull(absolute);
      if (found === null) continue;
      if (found.isSymbolicLink()) {
        skipped.symlink += 1;
        continue;
      }
      if (found.isDirectory()) {
        await visitDir(rel);
        continue;
      }
      if (found.isFile()) await visitFile(rel);
    }
  }

  files.sort((left, right) => left.path.localeCompare(right.path));
  const removed = [...known.keys()].filter((path) => !accepted.has(path)).sort();
  return {
    files,
    removed,
    skipped,
    truncated: skipped.limit > 0 || skipped.oversize > 0,
  };
}

export async function readExternalSourceChunk(
  world: ExternalWorld,
  params: DeviceParams<"memory.source.read">,
): Promise<DeviceResult<"memory.source.read">> {
  const rel = normalizeExternalRelPath(params.path);
  if (rel === null) throw new MethodError("invalid_params", "the file path must be relative inside the source folder");
  if (isHardExcludedExternalPath(rel)) throw new MethodError("forbidden", "that path is not part of an external source");
  const { realRoot, singleFile } = await resolveExternalRoot(world, params.root);
  if (singleFile !== undefined && rel !== singleFile.name) {
    throw new MethodError("not_found", "the file is missing in the external source");
  }
  const absolute = singleFile !== undefined ? singleFile.absolute : join(realRoot, ...rel.split("/"));
  if (!inside(realRoot, absolute)) throw new MethodError("forbidden", "the file is outside the source folder");
  const found = await lstatOrNull(absolute);
  if (found === null) throw new MethodError("not_found", "the file is missing in the external source");
  if (found.isSymbolicLink()) throw new MethodError("forbidden", "a symlink cannot be read as an external source");
  if (!found.isFile()) throw new MethodError("invalid_params", "the path is not a regular file");
  const real = await realpath(absolute).catch(() => null);
  if (real === null || !inside(realRoot, real)) throw new MethodError("forbidden", "the file is outside the source folder");
  let ancestor = rel.split("/").slice(0, -1).join("/");
  while (ancestor.length > 0) {
    const ancestorPath = join(realRoot, ...ancestor.split("/"));
    const ancestorStat = await lstatOrNull(ancestorPath);
    if (ancestorStat?.isSymbolicLink() === true) {
      throw new MethodError("forbidden", "a symlink cannot be read as an external source");
    }
    if (await pathExists(join(ancestorPath, EXTERNAL_EXPORT_MARKER))) {
      throw new MethodError("forbidden", "that file belongs to a Classify export folder");
    }
    const parent = ancestor.lastIndexOf("/");
    ancestor = parent === -1 ? "" : ancestor.slice(0, parent);
  }
  const size = Number(found.size);
  if (size > EXTERNAL_MAX_FILE_BYTES) throw new MethodError("invalid_params", "the file is larger than 1 MiB");
  if (params.offset > size) throw new MethodError("conflict", "the file changed during the read");
  const wanted = Math.min(EXTERNAL_READ_CHUNK_BYTES, size - params.offset);
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(real, "r");
  } catch {
    throw new MethodError("forbidden", "the file cannot be read on this device");
  }
  try {
    const buffer = Buffer.alloc(wanted);
    const { bytesRead } = await handle.read(buffer, 0, wanted, params.offset);
    return {
      data: buffer.subarray(0, bytesRead).toString("base64"),
      size,
      nextOffset: params.offset + bytesRead,
    };
  } finally {
    await handle.close();
  }
}

async function resolveExternalRoot(world: ExternalWorld, root: string): Promise<ResolvedRoot> {
  if (root.length === 0 || root.includes("\0")) throw new MethodError("invalid_params", "the source folder path is invalid");
  const configured = world.home ?? world.env["HOME"];
  const homeAbs = resolve(configured !== undefined && configured !== "" ? configured : homedir());
  const expanded =
    root === "~"
      ? homeAbs
      : root.startsWith("~/")
        ? resolve(homeAbs, root.slice(2))
        : isAbsolute(root)
          ? resolve(root)
          : resolve(homeAbs, root);
  const insideHome = relative(homeAbs, expanded);
  if (insideHome === "" || insideHome.split(sep)[0] === ".." || isAbsolute(insideHome)) {
    throw new MethodError("forbidden", "the source folder is outside the home folder on this device");
  }
  const homeReal = await realpath(homeAbs).catch(() => null);
  if (homeReal === null) throw new MethodError("forbidden", "the home folder is missing on this device");
  const found = await lstatOrNull(expanded);
  if (found === null) throw new MethodError("not_found", "the source folder is missing on this device");
  if (found.isSymbolicLink()) throw new MethodError("forbidden", "the source folder cannot be a symlink");
  if (found.isFile()) {
    if (!isExternalMarkdown(expanded)) {
      throw new MethodError("invalid_params", "the source file must be a Markdown file");
    }
    const size = Number(found.size);
    if (size > EXTERNAL_MAX_FILE_BYTES) throw new MethodError("invalid_params", "the file is larger than 1 MiB");
    const real = await realpath(expanded).catch(() => null);
    if (real === null || !inside(homeReal, real)) {
      throw new MethodError("forbidden", "the source folder is outside the home folder on this device");
    }
    let ancestor = dirname(real);
    for (;;) {
      if (await pathExists(join(ancestor, EXTERNAL_EXPORT_MARKER))) {
        throw new MethodError("conflict", "the folder is a Classify export folder and cannot be read as an external source");
      }
      if (ancestor === homeReal) break;
      const parent = dirname(ancestor);
      if (parent === ancestor || (parent !== homeReal && !inside(homeReal, parent))) break;
      ancestor = parent;
    }
    return {
      realRoot: dirname(real),
      singleFile: {
        name: basename(expanded),
        absolute: real,
        size,
        mtime: found.mtime.toISOString(),
      },
    };
  }
  if (!found.isDirectory()) throw new MethodError("invalid_params", "the source folder is not a directory");
  const realRoot = await realpath(expanded).catch(() => null);
  if (realRoot === null || !inside(homeReal, realRoot)) {
    throw new MethodError("forbidden", "the source folder is outside the home folder on this device");
  }
  if (await pathExists(join(realRoot, EXTERNAL_EXPORT_MARKER))) {
    throw new MethodError("conflict", "the folder is a Classify export folder and cannot be read as an external source");
  }
  return { realRoot };
}

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel.split(sep)[0] !== ".." && !isAbsolute(rel);
}

async function lstatOrNull(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path);
  } catch {
    return null;
  }
}

async function pathExists(path: string): Promise<boolean> {
  return (await lstatOrNull(path)) !== null;
}
