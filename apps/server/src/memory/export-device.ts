import { chmod, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DeviceParams, DeviceResult } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { EXTERNAL_EXPORT_MARKER, sha256Hex } from "./external.js";
import type { ExternalWorld } from "./external-scan.js";
import {
  compareExportText,
  MEMORY_EXPORT_MARKER_KIND,
  MEMORY_EXPORT_MARKER_VERSION,
  MEMORY_EXPORT_MAX_BYTES,
  MEMORY_EXPORT_MAX_RECORDS,
  MEMORY_EXPORT_SCOPE_DIRS,
  memoryExportManifestHash,
  memoryExportMarkerText,
  normalizeExportRelPath,
} from "./export-render.js";

export const MEMORY_EXPORT_PUT_CHUNK_BYTES = 256 * 1024;

const STAGING_PREFIX = ".classify-export-tmp.";
const EXPORT_DIR_MODE = 0o555;
const EXPORT_FILE_MODE = 0o444;
const EXPORT_WRITE_MODE = 0o755;
const EXPORT_TEMP_MODE = 0o644;

interface ParsedMarker {
  readonly version: number | null;
  readonly manifestHash: string | null;
}

interface PreparedRoot {
  readonly realRoot: string;
  readonly exists: boolean;
  readonly marker: ParsedMarker | null;
}

interface ManifestFile {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

export async function putMemoryExportFile(
  world: ExternalWorld,
  params: DeviceParams<"memory.export.put">,
): Promise<DeviceResult<"memory.export.put">> {
  const relPath = normalizeExportRelPath(params.path);
  if (relPath === null) throw new MethodError("invalid_params", "the export file path is not valid");
  if (params.end === "abort") {
    const root = await prepareExportRoot(world, params.root, false);
    if (!root.exists) return { bytes: 0 };
    const tempPath = exportStagingPath(root.realRoot, relPath);
    await mutateExportRoot(root.realRoot, async () => {
      await removeEntry(tempPath);
    });
    return { bytes: 0 };
  }
  const piece = Buffer.from(params.data, "base64");
  if (piece.length > MEMORY_EXPORT_PUT_CHUNK_BYTES) {
    throw new MethodError("invalid_params", "an export piece is larger than 256 KiB");
  }
  if (params.offset > MEMORY_EXPORT_MAX_BYTES || params.offset + piece.length > MEMORY_EXPORT_MAX_BYTES) {
    throw new MethodError("invalid_params", "the export file is larger than 10 MiB");
  }
  const root = await prepareExportRoot(world, params.root, true);
  const tempPath = exportStagingPath(root.realRoot, relPath);
  try {
    await widenRoot(root.realRoot);
    const existing = await lstatOrNull(tempPath);
    if (existing !== null) {
      if (existing.isSymbolicLink()) throw new MethodError("forbidden", "a symlink cannot be staged in an export folder");
      if (!existing.isFile()) throw new MethodError("conflict", "the export staging path is not a file");
    }
    if (params.offset === 0) {
      const handle = await open(tempPath, "w", EXPORT_TEMP_MODE);
      try {
        if (piece.length > 0) await handle.write(piece);
        if (params.end === "last") await handle.sync();
      } finally {
        await handle.close();
      }
    } else {
      if (existing === null) throw new MethodError("conflict", "the staged export file is missing");
      if (Number(existing.size) !== params.offset) throw new MethodError("conflict", "the staged export file lost a piece");
      const handle = await open(tempPath, "a", EXPORT_TEMP_MODE);
      try {
        if (piece.length > 0) await handle.write(piece);
        if (params.end === "last") await handle.sync();
      } finally {
        await handle.close();
      }
    }
    return { bytes: params.offset + piece.length };
  } catch (error) {
    await removeEntry(tempPath);
    if (error instanceof MethodError) throw error;
    throw new MethodError("forbidden", "the export folder cannot be written on this device");
  } finally {
    await chmodQuiet(root.realRoot, EXPORT_DIR_MODE);
  }
}

export async function finishMemoryExport(
  world: ExternalWorld,
  params: DeviceParams<"memory.export.finish">,
): Promise<DeviceResult<"memory.export.finish">> {
  if (params.files.length > MEMORY_EXPORT_MAX_RECORDS) {
    throw new MethodError("invalid_params", "the export manifest has too many files");
  }
  const seen = new Set<string>();
  const files: ManifestFile[] = [];
  let totalBytes = 0;
  for (const entry of params.files) {
    const path = normalizeExportRelPath(entry.path);
    if (path === null) throw new MethodError("invalid_params", "the export manifest has an invalid file path");
    if (seen.has(path)) throw new MethodError("invalid_params", "the export manifest lists a file twice");
    seen.add(path);
    totalBytes += entry.size;
    if (totalBytes > MEMORY_EXPORT_MAX_BYTES) {
      throw new MethodError("invalid_params", "the export manifest is larger than 10 MiB");
    }
    files.push({ path, sha256: entry.sha256, size: entry.size });
  }
  files.sort((left, right) => compareExportText(left.path, right.path));
  if (memoryExportManifestHash(files) !== params.manifestHash) {
    throw new MethodError("invalid_params", "the export manifest hash does not match its files");
  }
  const root = await prepareExportRoot(world, params.root, true);
  const rootPath = root.realRoot;
  const markerPath = join(rootPath, EXTERNAL_EXPORT_MARKER);
  const manifestPaths = new Set(files.map((file) => file.path));
  let written = 0;
  let removed = 0;
  try {
    await widenRoot(rootPath);
    const scopeDirs = new Map<string, string>();
    const top = await readdir(rootPath);
    for (const name of top) {
      if (name.startsWith(STAGING_PREFIX)) continue;
      if (name === EXTERNAL_EXPORT_MARKER) continue;
      if (!(MEMORY_EXPORT_SCOPE_DIRS as readonly string[]).includes(name)) continue;
      const dirPath = join(rootPath, name);
      const stat = await lstatOrNull(dirPath);
      if (stat === null) continue;
      if (stat.isSymbolicLink()) throw new MethodError("forbidden", "a symlink cannot be used inside an export folder");
      if (!stat.isDirectory()) throw new MethodError("conflict", "the export folder contains an invalid scope path");
      scopeDirs.set(name, dirPath);
      await chmod(dirPath, EXPORT_WRITE_MODE);
    }

    const stale: { readonly scope: string; readonly target: string }[] = [];
    for (const [scope, dirPath] of scopeDirs) {
      const children = await readdir(dirPath);
      for (const child of children) {
        const childPath = join(dirPath, child);
        const stat = await lstatOrNull(childPath);
        if (stat === null) continue;
        if (stat.isSymbolicLink()) throw new MethodError("forbidden", "a symlink cannot be used inside an export folder");
        if (!stat.isFile()) continue;
        if (!child.endsWith(".md")) continue;
        const rel = `${scope}/${child}`;
        if (!manifestPaths.has(rel)) stale.push({ scope, target: childPath });
      }
    }
    stale.sort((left, right) => compareExportText(left.target, right.target));

    const changes: { readonly file: ManifestFile; readonly temp: string; readonly target: string }[] = [];
    const keep: string[] = [];
    for (const file of files) {
      const segments = file.path.split("/");
      const scope = segments[0] ?? "";
      const name = segments[1] ?? "";
      const target = join(rootPath, scope, name);
      const stat = await lstatOrNull(target);
      if (stat !== null) {
        if (stat.isSymbolicLink()) throw new MethodError("forbidden", "a symlink cannot be used inside an export folder");
        if (!stat.isFile()) throw new MethodError("conflict", "an export file path is not a regular file");
        if (Number(stat.size) === file.size) {
          const bytes = await readFile(target);
          if (sha256Hex(bytes) === file.sha256) {
            keep.push(target);
            continue;
          }
        }
      }
      const temp = exportStagingPath(rootPath, file.path);
      const staged = await lstatOrNull(temp);
      if (staged === null) throw new MethodError("conflict", "a changed export file was not staged");
      if (staged.isSymbolicLink()) throw new MethodError("forbidden", "a symlink cannot be staged in an export folder");
      if (!staged.isFile()) throw new MethodError("conflict", "the export staging path is not a file");
      if (Number(staged.size) !== file.size) {
        throw new MethodError("conflict", "the staged export file does not match the manifest");
      }
      const bytes = await readFile(temp);
      if (bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) {
        throw new MethodError("conflict", "the staged export file does not match the manifest");
      }
      changes.push({ file, temp, target });
    }

    for (const change of changes) {
      const scope = change.file.path.split("/")[0] ?? "";
      const dirPath = scopeDirs.get(scope) ?? join(rootPath, scope);
      if (!scopeDirs.has(scope)) {
        const stat = await lstatOrNull(dirPath);
        if (stat === null) {
          await mkdir(dirPath, { mode: EXPORT_WRITE_MODE });
          await chmod(dirPath, EXPORT_WRITE_MODE);
        } else if (stat.isSymbolicLink()) {
          throw new MethodError("forbidden", "a symlink cannot be used inside an export folder");
        } else if (!stat.isDirectory()) {
          throw new MethodError("conflict", "the export folder contains an invalid scope path");
        } else {
          await chmod(dirPath, EXPORT_WRITE_MODE);
        }
        scopeDirs.set(scope, dirPath);
      }
      await rename(change.temp, change.target);
      await chmod(change.target, EXPORT_FILE_MODE);
      written += 1;
    }
    for (const old of stale) {
      await unlink(old.target);
      removed += 1;
    }
    for (const [scope, dirPath] of [...scopeDirs]) {
      const entries = await readdir(dirPath);
      if (entries.length === 0) {
        await rmdir(dirPath);
        scopeDirs.delete(scope);
      }
    }

    const markerTemp = join(rootPath, `${STAGING_PREFIX}marker`);
    const reuse =
      root.marker !== null &&
      root.marker.version === MEMORY_EXPORT_MARKER_VERSION &&
      root.marker.manifestHash === params.manifestHash;
    if (!reuse) {
      await removeEntry(markerTemp);
      const handle = await open(markerTemp, "w", EXPORT_TEMP_MODE);
      try {
        await handle.write(
          memoryExportMarkerText({
            exportedAt: params.exportedAt,
            recordCount: params.recordCount,
            manifestHash: params.manifestHash,
          }),
        );
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(markerTemp, markerPath);
      await chmod(markerPath, EXPORT_FILE_MODE);
    }

    return { written, unchanged: keep.length, removed };
  } catch (error) {
    if (error instanceof MethodError) throw error;
    throw new MethodError("forbidden", "the export folder cannot be written on this device");
  } finally {
    await chmodQuiet(rootPath, EXPORT_WRITE_MODE);
    await cleanStaging(rootPath);
    for (const file of files) {
      const scope = file.path.split("/")[0] ?? "";
      const name = file.path.split("/")[1] ?? "";
      await chmodFileQuiet(join(rootPath, scope, name), EXPORT_FILE_MODE);
    }
    await chmodFileQuiet(markerPath, EXPORT_FILE_MODE);
    for (const scope of MEMORY_EXPORT_SCOPE_DIRS) {
      const dirPath = join(rootPath, scope);
      const stat = await lstatOrNull(dirPath);
      if (stat !== null && stat.isDirectory() && !stat.isSymbolicLink()) await chmodQuiet(dirPath, EXPORT_DIR_MODE);
    }
    await chmodQuiet(rootPath, EXPORT_DIR_MODE);
  }
}

function exportStagingPath(rootPath: string, relPath: string): string {
  return join(rootPath, `${STAGING_PREFIX}${sha256Hex(relPath).slice(0, 16)}.part`);
}

async function widenRoot(rootPath: string): Promise<void> {
  try {
    await chmod(rootPath, EXPORT_WRITE_MODE);
  } catch {
    throw new MethodError("forbidden", "the export folder cannot be written on this device");
  }
}

async function mutateExportRoot(rootPath: string, action: () => Promise<void>): Promise<void> {
  try {
    await widenRoot(rootPath);
    await action();
  } catch (error) {
    if (error instanceof MethodError) throw error;
    throw new MethodError("forbidden", "the export folder cannot be written on this device");
  } finally {
    await chmodQuiet(rootPath, EXPORT_DIR_MODE);
  }
}

async function cleanStaging(rootPath: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(rootPath);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(STAGING_PREFIX)) await removeEntry(join(rootPath, name));
  }
}

async function removeEntry(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

async function chmodQuiet(path: string, mode: number): Promise<void> {
  try {
    await chmod(path, mode);
  } catch {
    return;
  }
}

async function chmodFileQuiet(path: string, mode: number): Promise<void> {
  const stat = await lstatOrNull(path);
  if (stat === null || stat.isSymbolicLink() || !stat.isFile()) return;
  await chmodQuiet(path, mode);
}

async function prepareExportRoot(world: ExternalWorld, raw: string, create: boolean): Promise<PreparedRoot> {
  const { homeAbs, homeReal, expanded } = await expandDevicePath(world, raw);
  const found = await lstatOrNull(expanded);
  if (found === null) {
    await assertNearestAncestor(homeAbs, homeReal, expanded);
    if (!create) return { realRoot: expanded, exists: false, marker: null };
    try {
      await mkdir(expanded, { recursive: true, mode: EXPORT_WRITE_MODE });
    } catch {
      throw new MethodError("forbidden", "the export folder cannot be created on this device");
    }
    const created = await lstatOrNull(expanded);
    if (created === null || created.isSymbolicLink() || !created.isDirectory()) {
      throw new MethodError("forbidden", "the export folder cannot be created on this device");
    }
    const realRoot = await realpathOrRefuse(expanded, homeReal);
    return { realRoot, exists: true, marker: null };
  }
  if (found.isSymbolicLink()) throw new MethodError("forbidden", "the export folder cannot be a symlink");
  if (!found.isDirectory()) throw new MethodError("invalid_params", "the export folder is not a directory");
  await assertNoSymlinkChain(homeAbs, expanded);
  const realRoot = await realpathOrRefuse(expanded, homeReal);
  const marker = await inspectExportRoot(realRoot);
  return { realRoot, exists: true, marker };
}

async function expandDevicePath(
  world: ExternalWorld,
  raw: string,
): Promise<{ readonly homeAbs: string; readonly homeReal: string; readonly expanded: string }> {
  if (raw.length === 0 || raw.includes("\0")) {
    throw new MethodError("invalid_params", "the export folder path is invalid");
  }
  const configured = world.home ?? world.env["HOME"];
  const homeAbs = resolve(configured !== undefined && configured !== "" ? configured : homedir());
  const expanded =
    raw === "~"
      ? homeAbs
      : raw.startsWith("~/")
        ? resolve(homeAbs, raw.slice(2))
        : isAbsolute(raw)
          ? resolve(raw)
          : resolve(homeAbs, raw);
  const insideHome = relative(homeAbs, expanded);
  if (insideHome === "" || insideHome.split(sep)[0] === ".." || isAbsolute(insideHome)) {
    throw new MethodError("forbidden", "the export folder is outside the home folder on this device");
  }
  const homeReal = await realpath(homeAbs).catch(() => null);
  if (homeReal === null) throw new MethodError("forbidden", "the home folder is missing on this device");
  return { homeAbs, homeReal, expanded };
}

async function realpathOrRefuse(expanded: string, homeReal: string): Promise<string> {
  const real = await realpath(expanded).catch(() => null);
  if (real === null || !inside(homeReal, real)) {
    throw new MethodError("forbidden", "the export folder is outside the home folder on this device");
  }
  return real;
}

async function assertNoSymlinkChain(homeAbs: string, expanded: string): Promise<void> {
  const rel = relative(homeAbs, expanded);
  const segments = rel.split(sep).filter((segment) => segment.length > 0);
  let current = homeAbs;
  for (const segment of segments) {
    current = join(current, segment);
    const found = await lstatOrNull(current);
    if (found === null) return;
    if (found.isSymbolicLink()) {
      throw new MethodError("forbidden", "a symlink cannot be used inside an export folder");
    }
    if (!found.isDirectory()) {
      throw new MethodError("conflict", "the export folder path crosses a file on this device");
    }
  }
}

async function assertNearestAncestor(homeAbs: string, homeReal: string, expanded: string): Promise<void> {
  let current = expanded;
  for (let depth = 0; depth < 256; depth += 1) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
    if (current === homeAbs) return;
    const found = await lstatOrNull(current);
    if (found === null) continue;
    if (found.isSymbolicLink()) {
      throw new MethodError("forbidden", "a symlink cannot be used inside an export folder");
    }
    if (!found.isDirectory()) {
      throw new MethodError("conflict", "the export folder path crosses a file on this device");
    }
    const real = await realpath(current).catch(() => null);
    if (real === null || !(real === homeReal || inside(homeReal, real))) {
      throw new MethodError("forbidden", "the export folder is outside the home folder on this device");
    }
    return;
  }
  throw new MethodError("forbidden", "the export folder is outside the home folder on this device");
}

async function inspectExportRoot(realRoot: string): Promise<ParsedMarker | null> {
  const entries = await readdir(realRoot);
  const meaningful = entries.filter((name) => !name.startsWith(STAGING_PREFIX));
  const markerPath = join(realRoot, EXTERNAL_EXPORT_MARKER);
  const markerStat = await lstatOrNull(markerPath);
  let marker: ParsedMarker | null = null;
  if (markerStat !== null) {
    if (markerStat.isSymbolicLink()) throw new MethodError("forbidden", "a symlink cannot be an export marker");
    if (markerStat.isFile()) marker = await readExportMarker(markerPath);
  }
  if (meaningful.length > 0 && marker === null) {
    throw new MethodError("conflict", "the export folder is not empty and has no valid Classify export marker");
  }
  return marker;
}

async function readExportMarker(path: string): Promise<ParsedMarker | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record["kind"] !== MEMORY_EXPORT_MARKER_KIND) return null;
  const version = record["version"];
  const manifestHash = record["manifestHash"];
  return {
    version: typeof version === "number" && Number.isSafeInteger(version) ? version : null,
    manifestHash: typeof manifestHash === "string" ? manifestHash : null,
  };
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
