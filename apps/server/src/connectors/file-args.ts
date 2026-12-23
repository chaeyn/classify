import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { isMediaId, mediaPath, readMedia, sizeText } from "../media/store.js";
import { contained } from "../permissions/paths.js";

export const CONNECTOR_FILE_LIMIT = 20 * 1024 * 1024;
const FILE_REF_KEY = "$file";

const MAX_DEPTH = 8;

export interface FileContext {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly folder: string;
  readonly conversationId: string | undefined;
}

type FileArguments =
  | { readonly ok: true; readonly arguments: Record<string, unknown> }
  | { readonly ok: false; readonly message: string };

export function reference(value: unknown): string | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  const path = value[FILE_REF_KEY];
  return keys.length === 1 && typeof path === "string" ? path : null;
}

export function hasFileRefs(value: unknown, depth = 0): boolean {
  if (reference(value) !== null) return true;
  if (depth >= MAX_DEPTH) return false;
  if (Array.isArray(value)) return value.some((item) => hasFileRefs(item, depth + 1));
  if (isPlainObject(value)) return Object.values(value).some((item) => hasFileRefs(item, depth + 1));
  return false;
}

export function withoutFileRefs(value: unknown, depth = 0): unknown {
  if (reference(value) !== null) return "";
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => withoutFileRefs(item, depth + 1));
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutFileRefs(item, depth + 1)]));
  }
  return value;
}

export async function resolveFileArguments(args: Record<string, unknown>, context: FileContext): Promise<FileArguments> {
  const budget = { left: CONNECTOR_FILE_LIMIT };
  try {
    const resolved = await walk(args, context, budget, 0);
    return { ok: true, arguments: resolved as Record<string, unknown> };
  } catch (error) {
    if (error instanceof FileRefError) return { ok: false, message: error.message };
    return { ok: false, message: "The file could not be read." };
  }
}

class FileRefError extends Error {}

async function walk(value: unknown, context: FileContext, budget: { left: number }, depth: number): Promise<unknown> {
  const ref = reference(value);
  if (ref !== null) return encoded(ref, context, budget);
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await walk(item, context, budget, depth + 1));
    return items;
  }
  if (isPlainObject(value)) {
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) next[key] = await walk(item, context, budget, depth + 1);
    return next;
  }
  return value;
}

interface LocatedFile {
  readonly path: string;
  readonly size: number;
}

export async function locateFile(ref: string, context: FileContext): Promise<LocatedFile> {
  const path = sourcePath(ref, context);
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    throw new FileRefError("The file is missing.");
  }
  if (!isMediaId(ref) && !contained(real, [context.folder])) {
    throw new FileRefError("The file is outside your folder, so it was not sent.");
  }
  const info = await stat(real);
  if (!info.isFile()) throw new FileRefError("The path is not a file.");
  return { path: real, size: info.size };
}

export function fileRefMessage(error: unknown): string {
  return error instanceof FileRefError ? error.message : "The file could not be read.";
}

async function encoded(ref: string, context: FileContext, budget: { left: number }): Promise<string> {
  const located = await locateFile(ref, context);
  if (located.size > budget.left) {
    throw new FileRefError(
      `The file is ${sizeText(located.size)} and a connector call takes at most ${sizeText(CONNECTOR_FILE_LIMIT)} of files. Use a smaller file, or say that the connector cannot take it.`,
    );
  }
  budget.left -= located.size;
  return (await readFile(located.path)).toString("base64");
}

function sourcePath(ref: string, context: FileContext): string {
  if (isMediaId(ref)) {
    const row = readMedia(context.db, ref);
    if (row === null || row.conversationId !== context.conversationId) throw new FileRefError("No file in this conversation has that media id.");
    return mediaPath(context.dataDir, ref);
  }
  if (ref.length === 0 || ref.includes("\0")) throw new FileRefError("The file path is not valid.");
  return isAbsolute(ref) ? ref : resolve(context.folder, ref);
}
