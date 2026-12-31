import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { googleMcpEnabled, isPlainObject, type Connector } from "@chaeyn/classify-protocol";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";
import { isWorkspaceConnector, WORKSPACE_DATA_DAYS } from "./workspace-data.js";

export const MAIL_ATTACHMENT_LIMIT = 20 * 1024 * 1024;
const MAIL_ATTACHMENT_FOLDER = "attachments";

const NAME_BYTES = 150;
const DAY_MS = 24 * 60 * 60 * 1000;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RESERVED = new Set(["<", ">", ":", '"', "|", "?", "*", "\\", "/"]);

export type SavedFile =
  | { readonly ok: true; readonly file: string; readonly path: string; readonly size: number }
  | { readonly ok: false; readonly error: string };

export type AttachmentSaver = (messageId: string | undefined, name: string, bytes: Uint8Array) => SavedFile;

const LINK_ERROR = "A link is in the way of the file, so it was not saved.";
const SAVE_ERROR = "The file could not be saved in your folder.";

export function safeFileName(name: string): string {
  const last = name.normalize("NFC").split(/[\\/]/).pop() ?? "";
  let clean = Array.from(last, (char) => (char.charCodeAt(0) < 32 || char === "\u007f" || RESERVED.has(char) ? "_" : char))
    .join("")
    .replace(/\s+/g, " ").replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (clean.length === 0) clean = "attachment";
  if (Buffer.byteLength(clean) <= NAME_BYTES) return clean;
  const dot = clean.lastIndexOf(".");
  const extension = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : "";
  const stem = Array.from(extension.length > 0 ? clean.slice(0, dot) : clean);
  while (stem.length > 1 && Buffer.byteLength(stem.join("") + extension) > NAME_BYTES) stem.pop();
  return stem.join("") + extension;
}

export function folderSaver(folder: string): AttachmentSaver {
  return (messageId, name, bytes) => {
    if (bytes.length > MAIL_ATTACHMENT_LIMIT) {
      return { ok: false, error: `The attachment is ${sizeText(bytes.length)} and the limit is ${sizeText(MAIL_ATTACHMENT_LIMIT)}.` };
    }
    const message = messageId !== undefined && MESSAGE_ID.test(messageId) ? messageId : "message";
    return writeAttachmentFile(folder, [MAIL_ATTACHMENT_FOLDER, "gmail", message], name, bytes);
  };
}

export function writeAttachmentFile(
  folder: string,
  segments: readonly string[],
  name: string,
  bytes: Uint8Array,
): SavedFile {
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("\0")
    ) {
      return { ok: false, error: SAVE_ERROR };
    }
  }
  const base = lstatOrNull(folder);
  if (base !== null && !base.isDirectory()) return { ok: false, error: base.isSymbolicLink() ? LINK_ERROR : SAVE_ERROR };
  let directory = folder;
  try {
    if (base === null) mkdirSync(folder, { recursive: true, mode: DIRECTORY_MODE });
    for (const segment of segments) {
      directory = join(directory, segment);
      const info = lstatOrNull(directory);
      if (info === null) {
        mkdirSync(directory, { mode: DIRECTORY_MODE });
        continue;
      }
      if (info.isSymbolicLink()) return { ok: false, error: LINK_ERROR };
      if (!info.isDirectory()) return { ok: false, error: SAVE_ERROR };
    }
  } catch {
    return { ok: false, error: SAVE_ERROR };
  }
  const path = join(directory, safeFileName(name));
  const existing = lstatOrNull(path);
  if (existing !== null && existing.isSymbolicLink()) return { ok: false, error: LINK_ERROR };
  if (existing !== null && !existing.isFile()) return { ok: false, error: SAVE_ERROR };
  const temp = join(directory, `.${randomBytes(6).toString("hex")}.tmp`);
  let handle: number;
  try {
    handle = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, FILE_MODE);
  } catch {
    return { ok: false, error: SAVE_ERROR };
  }
  let failed = false;
  try {
    let written = 0;
    while (written < bytes.length) {
      written += writeSync(handle, bytes, written, bytes.length - written);
    }
  } catch {
    failed = true;
  }
  try {
    closeSync(handle);
  } catch {
    failed = true;
  }
  if (failed) {
    unlinkQuietly(temp);
    return { ok: false, error: SAVE_ERROR };
  }
  if (isLink(path)) {
    unlinkQuietly(temp);
    return { ok: false, error: LINK_ERROR };
  }
  try {
    renameSync(temp, path);
  } catch {
    unlinkQuietly(temp);
    return { ok: false, error: SAVE_ERROR };
  }
  return { ok: true, file: relative(folder, path).split(sep).join("/"), path, size: bytes.length };
}

export function savedAttachmentResult(connector: Connector, result: unknown, saver: AttachmentSaver | undefined): unknown {
  if (!isWorkspaceConnector(connector)) return result;
  if (!isPlainObject(result) || !Array.isArray(result["content"])) return result;
  const original: unknown[] = result["content"];
  const content = original.map((item: unknown) => {
    if (!isPlainObject(item) || item["type"] !== "text" || typeof item["text"] !== "string") return item;
    const payload = attachmentPayload(item["text"]);
    if (payload === null) return item;
    return { ...item, text: JSON.stringify(saved(payload, saver)) };
  });
  if (content.every((item, index) => item === original[index])) return result;
  const next: Record<string, unknown> = { ...result, content };
  delete next["structuredContent"];
  return next;
}

function attachmentPayload(text: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (parsed["encoding"] !== "base64url" || typeof parsed["data"] !== "string" || typeof parsed["name"] !== "string") return null;
  return parsed;
}

function saved(payload: Record<string, unknown>, saver: AttachmentSaver | undefined): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...payload };
  delete rest["data"];
  delete rest["encoding"];
  if (saver === undefined) return { ...rest, error: "Classify could not save the file: this call has no bot folder." };
  const bytes = Buffer.from(String(payload["data"]), "base64url");
  const messageId = typeof payload["messageId"] === "string" ? payload["messageId"] : undefined;
  const outcome = saver(messageId, String(payload["name"]), bytes);
  if (!outcome.ok) return { ...rest, error: outcome.error };
  return { ...rest, size: outcome.size, file: outcome.file, path: outcome.path };
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function isLink(path: string): boolean {
  const info = lstatOrNull(path);
  return info !== null && info.isSymbolicLink();
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    return;
  }
}

export function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function forgetOldMailAttachments(dataDir: string, now: Date): number {
  if (!googleMcpEnabled()) return 0;
  const cutoff = now.getTime() - (WORKSPACE_DATA_DAYS - 1) * DAY_MS;
  let removed = 0;
  for (const bot of entries(join(dataDir, "bots"))) {
    const botDirectory = join(dataDir, "bots", bot);
    const botInfo = lstatOrNull(botDirectory);
    if (botInfo === null || !botInfo.isDirectory()) continue;
    const root = join(botDirectory, MAIL_ATTACHMENT_FOLDER);
    const rootInfo = lstatOrNull(root);
    if (rootInfo === null || !rootInfo.isDirectory()) continue;
    removed += sweepOldFiles(root, cutoff);
    if (entries(root).length === 0) removeEmpty(root);
  }
  return removed;
}

function sweepOldFiles(directory: string, cutoff: number): number {
  let removed = 0;
  for (const name of entries(directory)) {
    const path = join(directory, name);
    const info = lstatOrNull(path);
    if (info === null) continue;
    if (info.isDirectory()) {
      removed += sweepOldFiles(path, cutoff);
      if (entries(path).length === 0) removeEmpty(path);
      continue;
    }
    if (info.mtimeMs >= cutoff) continue;
    try {
      unlinkSync(path);
      removed += 1;
    } catch {
      continue;
    }
  }
  return removed;
}

function entries(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}

function removeEmpty(directory: string): void {
  try {
    rmdirSync(directory);
  } catch {
    return;
  }
}
