import { createHash, randomUUID, type Hash } from "node:crypto";
import { chmod, mkdir, open, rename, rm, stat, statfs, type FileHandle } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ATTACHMENT_MAX_BYTES, STEP_IMAGES_MAX, nfc, type Attachment, type StepImage, type WorkStepKind } from "@chaeyn/classify-protocol";
import { int, text, textOrNull } from "../db/rows.js";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";
import { MethodError } from "../protocol/errors.js";
import { IMAGE_LIMIT_BYTES, base64Bytes } from "../tools/image-file.js";

const SHA256_ID = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

interface MediaRow {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly conversationId: string | null;
}

export interface StoredMedia extends MediaRow {
  readonly created: boolean;
}

export interface MediaTemp {
  readonly path: string;
  readonly handle: FileHandle;
  readonly hash: Hash;
  size: number;
}

export type FreeBytes = (dir: string) => Promise<number>;

export class MediaLimitError extends Error {
  constructor(limit: number) {
    super(overLimitText(limit));
    this.name = "MediaLimitError";
  }
}

export function overLimitText(limit: number): string {
  return `the file is over the ${sizeText(limit)} limit`;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

export function sizeText(bytes: number): string {
  if (bytes >= GB) return `${String(Math.round((bytes / GB) * 10) / 10)} GB`;
  if (bytes >= MB) return `${String(Math.round((bytes / MB) * 10) / 10)} MB`;
  return `${String(bytes)} bytes`;
}

export function isMediaId(id: string): boolean {
  return SHA256_ID.test(id);
}

export function mediaPath(dataDir: string, id: string): string {
  return join(resolve(dataDir), "media", id.slice(0, 2), id);
}

export function mediaLabel(value: string, field: string): string {
  const trimmed = nfc(value.trim());
  if (trimmed.length < 1 || trimmed.length > 200 || hasControl(trimmed)) {
    throw new MethodError("invalid_params", `${field} must be 1 to 200 characters`);
  }
  return trimmed;
}

export function mediaTypeOf(header: string | undefined): string {
  const type = header?.split(";")[0]?.trim() ?? "";
  return mediaLabel(type, "type");
}

export function readMedia(db: DatabaseSync, id: string): MediaRow | null {
  const row = db.prepare("SELECT id, name, type, size, conversation_id FROM media WHERE id = ?").get(id);
  if (row === undefined) return null;
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    type: text(row, "type"),
    size: int(row, "size"),
    conversationId: textOrNull(row, "conversation_id"),
  };
}

export function bindAttachments(
  db: DatabaseSync,
  conversationId: string,
  attachments: readonly Attachment[],
): Attachment[] {
  const bound: Attachment[] = [];
  for (const attachment of attachments) {
    const row = readMedia(db, attachment.media);
    if (row === null) throw new MethodError("not_found", `no media ${attachment.media}`);
    if (row.name !== attachment.name || row.type !== attachment.type || row.size !== attachment.size) {
      throw new MethodError("invalid_params", "attachment does not match the stored media");
    }
    if (row.conversationId === null) {
      db.prepare("UPDATE media SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL").run(
        conversationId,
        row.id,
      );
    }
    bound.push({ media: row.id, name: row.name, type: row.type, size: row.size });
  }
  return bound;
}

export async function storeStepImages(input: {
  readonly db: DatabaseSync;
  readonly dataDir: string | undefined;
  readonly conversationId: string;
  readonly kind: WorkStepKind;
  readonly content?:
    | readonly { readonly type: string; readonly text?: string; readonly mimeType?: string; readonly data?: string }[]
    | undefined;
  readonly now: string;
}): Promise<StepImage[]> {
  if (input.dataDir === undefined || input.content === undefined) return [];
  const chosen: { readonly mimeType: string; readonly bytes: Buffer }[] = [];
  for (const block of input.content) {
    if (chosen.length >= STEP_IMAGES_MAX) break;
    if (block.type !== "image") continue;
    const mimeType = typeof block.mimeType === "string" ? block.mimeType.trim() : "";
    const data = block.data;
    if (mimeType.length === 0 || !mimeType.toLowerCase().startsWith("image/")) continue;
    if (typeof data !== "string" || data.length === 0 || data.length % 4 !== 0) continue;
    if (base64Bytes(data) > IMAGE_LIMIT_BYTES) continue;
    if (!isImageBase64(data)) continue;
    const bytes = Buffer.from(data, "base64");
    if (bytes.length === 0 || bytes.length > IMAGE_LIMIT_BYTES) continue;
    chosen.push({ mimeType, bytes });
  }
  const images: StepImage[] = [];
  const prefix = input.kind === "screen" ? "screenshot" : "image";
  for (const image of chosen) {
    const name = `${prefix}-${String(images.length + 1)}.${imageExtension(image.mimeType)}`;
    try {
      const stored = await storeStream({
        db: input.db,
        dataDir: input.dataDir,
        body: bytesBody(image.bytes),
        name,
        type: image.mimeType,
        now: input.now,
        limit: IMAGE_LIMIT_BYTES,
      });
      if (stored.conversationId === null) {
        input.db.prepare("UPDATE media SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL").run(
          input.conversationId,
          stored.id,
        );
      }
      images.push({ media: stored.id, name: stored.name, type: stored.type, size: stored.size });
    } catch {
      continue;
    }
  }
  return images;
}

function bytesBody(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  let done = false;
  return {
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      return {
        next(): Promise<IteratorResult<Uint8Array>> {
          if (done) return Promise.resolve({ done: true, value: undefined });
          done = true;
          return Promise.resolve({ done: false, value: bytes });
        },
      };
    },
  };
}

function isImageBase64(data: string): boolean {
  return BASE64.test(data);
}

function imageExtension(type: string): string {
  const known = IMAGE_EXTENSIONS[type.toLowerCase()];
  if (known !== undefined) return known;
  const subtype = type.toLowerCase().split("/")[1]?.split("+")[0]?.replace(/[^a-z0-9]/g, "") ?? "";
  return subtype.length > 0 && subtype.length <= 10 ? subtype : "bin";
}

export async function storeStream(input: {
  db: DatabaseSync;
  dataDir: string;
  body: AsyncIterable<Uint8Array | string>;
  name: string;
  type: string;
  now: string;
  limit?: number;
}): Promise<StoredMedia> {
  const name = mediaLabel(input.name, "name");
  const type = mediaLabel(input.type, "type");
  const temp = await openMediaTemp(input.dataDir);
  try {
    await writeMediaTemp(temp, input.body, input.limit ?? ATTACHMENT_MAX_BYTES);
    return await finishMediaTemp({ db: input.db, dataDir: input.dataDir, temp, name, type, now: input.now });
  } catch (error) {
    await discardMediaTemp(temp);
    throw error;
  }
}

export async function mediaTempDir(dataDir: string): Promise<string> {
  const root = join(resolve(dataDir), "media");
  const dir = join(root, "tmp");
  await mkdir(dir, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(root, DIRECTORY_MODE);
  await chmod(dir, DIRECTORY_MODE);
  return dir;
}

export async function clearMediaTemp(dataDir: string): Promise<void> {
  await rm(join(resolve(dataDir), "media", "tmp"), { recursive: true, force: true });
}

export async function mediaFreeBytes(dir: string): Promise<number> {
  const info = await statfs(dir);
  return info.bavail * info.bsize;
}

export async function openMediaTemp(dataDir: string): Promise<MediaTemp> {
  const path = join(await mediaTempDir(dataDir), randomUUID());
  const temp: MediaTemp = { path, handle: await open(path, "wx", FILE_MODE), hash: createHash("sha256"), size: 0 };
  try {
    await chmod(path, FILE_MODE);
  } catch (error) {
    await discardMediaTemp(temp);
    throw error;
  }
  return temp;
}

export async function writeMediaTemp(
  temp: MediaTemp,
  body: AsyncIterable<Uint8Array | string>,
  limit: number,
): Promise<void> {
  for await (const chunk of body) {
    const buffer = asBuffer(chunk);
    if (temp.size + buffer.length > limit) throw new MediaLimitError(limit);
    temp.size += buffer.length;
    temp.hash.update(buffer);
    await temp.handle.write(buffer);
  }
}

export async function finishMediaTemp(input: {
  db: DatabaseSync;
  dataDir: string;
  temp: MediaTemp;
  name: string;
  type: string;
  now: string;
}): Promise<StoredMedia> {
  await input.temp.handle.close();
  const id = input.temp.hash.digest("hex");
  const existing = readMedia(input.db, id);
  if (existing !== null) {
    await rm(input.temp.path, { force: true });
    return { ...existing, created: false };
  }
  return place(input.db, input.dataDir, input.temp.path, id, input.name, input.type, input.temp.size, input.now);
}

export async function discardMediaTemp(temp: MediaTemp): Promise<void> {
  await closeQuietly(temp.handle);
  await removeQuietly(temp.path);
}

async function place(
  db: DatabaseSync,
  dataDir: string,
  temp: string,
  id: string,
  name: string,
  type: string,
  size: number,
  now: string,
): Promise<StoredMedia> {
  const dest = mediaPath(dataDir, id);
  await mkdir(dirname(dest), { recursive: true, mode: DIRECTORY_MODE });
  await chmod(dirname(dest), DIRECTORY_MODE);
  if (await fileExists(dest)) {
    await rm(temp, { force: true });
  } else {
    try {
      await rename(temp, dest);
    } catch (error) {
      if (!(await fileExists(dest))) throw error;
      await rm(temp, { force: true });
    }
    await chmod(dest, FILE_MODE);
  }
  try {
    db.prepare("INSERT INTO media (id, name, type, size, conversation_id, created_at) VALUES (?, ?, ?, ?, NULL, ?)").run(
      id,
      name,
      type,
      size,
      now,
    );
    return { id, name, type, size, conversationId: null, created: true };
  } catch (error) {
    if (!isUnique(error)) throw error;
    const row = readMedia(db, id);
    if (row === null) throw error;
    return { ...row, created: false };
  }
}

function asBuffer(chunk: Uint8Array | string): Buffer {
  if (typeof chunk === "string") return Buffer.from(chunk);
  return Buffer.from(chunk.subarray(0));
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

async function closeQuietly(handle: FileHandle): Promise<void> {
  try {
    await handle.close();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
  }
}

async function removeQuietly(path: string): Promise<void> {
  try {
    await rm(path, { force: true });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return false;
  }
}

function isUnique(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE constraint failed");
}
