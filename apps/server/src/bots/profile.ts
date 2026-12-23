import { lstat, mkdir, readFile, stat, writeFile, chmod } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Params } from "@chaeyn/classify-protocol";
import { errorCode } from "../daemon/errors.js";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";
import { contained } from "../permissions/paths.js";
import { MethodError } from "../protocol/errors.js";

const PROTOCOL_READ_CAP = 1_000_000;
const KEY_LIMIT = 256;
const FILENAME = "profile.md";
const OUTSIDE = "that path is outside the data directory";
const writeKeys = new Map<string, Map<string, true>>();

export async function readProfile(dataDir: string): Promise<{ readonly text: string; readonly modifiedAt: string | null }> {
  const located = await locate(dataDir);
  if (located === null) return { text: "", modifiedAt: null };
  return readText(located.absolute);
}

export async function writeProfile(
  dataDir: string,
  params: Params<"profile.write">,
): Promise<{ readonly text: string; readonly modifiedAt: string }> {
  const root = resolve(dataDir);
  if (seen(root, params.key)) {
    const current = await readProfile(root);
    if (current.modifiedAt === null) throw new MethodError("not_found", "no profile");
    return { text: current.text, modifiedAt: current.modifiedAt };
  }
  if (params.text.includes("\0")) throw new MethodError("invalid_params", "not a text file");
  await mkdir(root, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(root, DIRECTORY_MODE);
  const absolute = join(root, FILENAME);
  if (!contained(absolute, [root])) throw new MethodError("forbidden", OUTSIDE);
  const existing = await readExisting(absolute, root);
  if (existing !== null && existing.toString("utf8") === params.text) {
    const info = await stat(absolute);
    remember(root, params.key);
    return { text: params.text, modifiedAt: info.mtime.toISOString() };
  }
  if (params.baseModifiedAt !== undefined) {
    if (existing === null) throw new MethodError("conflict", "the file changed");
    const info = await stat(absolute);
    if (info.mtime.toISOString() !== params.baseModifiedAt) throw new MethodError("conflict", "the file changed");
  }
  await writeFile(absolute, params.text, { encoding: "utf8", mode: FILE_MODE });
  await chmod(absolute, FILE_MODE);
  const info = await stat(absolute);
  remember(root, params.key);
  return { text: params.text, modifiedAt: info.mtime.toISOString() };
}

async function locate(dataDir: string): Promise<{ readonly absolute: string } | null> {
  const root = resolve(dataDir);
  const absolute = join(root, FILENAME);
  try {
    await lstat(absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  if (!contained(absolute, [root])) throw new MethodError("forbidden", OUTSIDE);
  return { absolute };
}

async function readText(absolute: string): Promise<{ readonly text: string; readonly modifiedAt: string }> {
  const info = await stat(absolute);
  if (info.isDirectory()) throw new MethodError("invalid_params", "not a file");
  if (info.size > PROTOCOL_READ_CAP) throw new MethodError("invalid_params", "file is too large");
  const buffer = await readFile(absolute);
  if (buffer.includes(0)) throw new MethodError("invalid_params", "not a text file");
  return { text: buffer.toString("utf8"), modifiedAt: info.mtime.toISOString() };
}

async function readExisting(absolute: string, root: string): Promise<Buffer | null> {
  try {
    await lstat(absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  if (!contained(absolute, [root])) throw new MethodError("forbidden", OUTSIDE);
  const info = await stat(absolute);
  if (info.isDirectory()) throw new MethodError("invalid_params", "not a file");
  const buffer = await readFile(absolute);
  if (buffer.includes(0)) throw new MethodError("invalid_params", "not a text file");
  return buffer;
}

function seen(root: string, key: string): boolean {
  return writeKeys.get(root)?.has(key) === true;
}

function remember(root: string, key: string): void {
  const keys = writeKeys.get(root) ?? new Map<string, true>();
  if (!writeKeys.has(root)) writeKeys.set(root, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, true);
}
