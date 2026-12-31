import { randomBytes } from "node:crypto";
import { lstatSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { isPlainObject, type Connector } from "@chaeyn/classify-protocol";
import { MAIL_ATTACHMENT_LIMIT, safeFileName, sizeText, writeAttachmentFile } from "./mail-attachments.js";
import { isWorkspaceConnector } from "./workspace-data.js";

export const RESULT_PREVIEW_CHARS = 500;

const REST_NOTE = "The rest of the result is in this file.";
const NO_FOLDER = "Classify could not save the file: this call has no bot folder.";
const ATTACHMENT_ROOT = "attachments";
const DOWNLOAD_TOOL = "download_file_content";
const RESULTS_FOLDER = "results";
const FOLDER_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64_TEXT = /^[A-Za-z0-9+/_-]+={0,2}$/;
const BASE64_KEYS: ReadonlySet<string> = new Set([
  "base64Content",
  "base64Data",
  "base64Encoded",
  "contentBase64",
  "fileBase64",
  "fileContent",
  "fileData",
  "base64_content",
  "base64_data",
  "file_content",
  "file_data",
  "base64",
  "data",
  "content",
]);
const MIME_PATTERN = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "application/rtf": "rtf",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/zip": "zip",
  "application/epub+zip": "epub",
  "application/json": "json",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/markdown": "md",
  "text/html": "html",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

export interface WorkspaceDestination {
  readonly connector: string;
  readonly label: string;
  readonly folder: string | undefined;
}

interface Base64Payload {
  readonly data: string;
}

export function savedDownloadResult(
  connector: Connector,
  tool: string,
  args: Record<string, unknown>,
  result: unknown,
  destination: WorkspaceDestination,
): unknown {
  if (!isWorkspaceConnector(connector) || tool !== DOWNLOAD_TOOL || !isPlainObject(result)) return result;
  if (Array.isArray(result["content"])) {
    const content: unknown[] = [];
    let changed = false;
    for (const block of result["content"]) {
      if (!isPlainObject(block) || block["type"] !== "text" || typeof block["text"] !== "string") {
        content.push(block);
        continue;
      }
      const payload = jsonObject(block["text"]);
      const found = payload === null ? null : base64Payload(payload);
      if (payload === null || found === null) {
        content.push(block);
        continue;
      }
      changed = true;
      content.push({ ...block, text: JSON.stringify(compactDownload(payload, found, args, destination)) });
    }
    if (changed) {
      const next: Record<string, unknown> = { ...result, content };
      delete next["structuredContent"];
      return next;
    }
  }
  const structured = result["structuredContent"];
  if (isPlainObject(structured)) {
    const found = base64Payload(structured);
    if (found !== null) {
      const next: Record<string, unknown> = {
        ...result,
        structuredContent: compactDownload(structured, found, args, destination),
      };
      delete next["content"];
      return next;
    }
    return result;
  }
  const found = base64Payload(result);
  if (found !== null) return compactDownload(result, found, args, destination);
  return result;
}

export function spillWorkspaceResult(
  result: unknown,
  tool: string,
  destination: WorkspaceDestination,
): Record<string, unknown> {
  const text = unwrappedResultText(result);
  const bytes = Buffer.from(text, "utf8");
  const characters = text.length;
  const preview = text.slice(0, RESULT_PREVIEW_CHARS);
  if (bytes.length > MAIL_ATTACHMENT_LIMIT) {
    return {
      error: `The result is ${sizeText(bytes.length)} and the limit is ${sizeText(MAIL_ATTACHMENT_LIMIT)}.`,
      size: bytes.length,
      characters,
      preview,
    };
  }
  if (destination.folder === undefined) {
    return {
      error: "Classify could not save the result: this call has no bot folder.",
      size: bytes.length,
      characters,
      preview,
    };
  }
  const extension = isJson(text) ? "json" : "txt";
  const name = `${resultFileTool(tool)}-${randomBytes(4).toString("hex")}.${extension}`;
  const outcome = writeAttachmentFile(
    destination.folder,
    [
      ATTACHMENT_ROOT,
      folderSegment(destination.connector, "connector"),
      folderSegment(destination.label, "connection"),
      RESULTS_FOLDER,
    ],
    name,
    bytes,
  );
  if (!outcome.ok) return { error: outcome.error, size: bytes.length, characters, preview };
  return {
    file: outcome.file,
    path: outcome.path,
    size: outcome.size,
    characters,
    preview,
    note: REST_NOTE,
  };
}

export function forgetWorkspaceConnectionFiles(dataDir: string, connector: string, label: string): void {
  removeWorkspaceFiles(dataDir, [connector, label]);
}

export function forgetWorkspaceConnectorFiles(dataDir: string, connector: string): void {
  removeWorkspaceFiles(dataDir, [connector]);
}

function compactDownload(
  payload: Record<string, unknown>,
  found: Base64Payload,
  args: Record<string, unknown>,
  destination: WorkspaceDestination,
): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!BASE64_KEYS.has(key) && key !== "encoding") rest[key] = value;
  }
  const source = isPlainObject(payload["file"]) ? payload["file"] : payload;
  const mime = downloadMime(args, source);
  const name = downloadName(source, mime);
  const fileId = downloadSegment(
    args["fileId"],
    downloadSegment(
      source["fileId"],
      downloadSegment(source["file_id"], downloadSegment(source["id"], "file")),
    ),
  );
  rest["name"] = name;
  rest["mimeType"] = mime;
  const bytes = decodeBase64(payload, found.data);
  rest["size"] = bytes.length;
  if (bytes.length > MAIL_ATTACHMENT_LIMIT) {
    return {
      ...rest,
      error: `The file is ${sizeText(bytes.length)} and the limit is ${sizeText(MAIL_ATTACHMENT_LIMIT)}.`,
    };
  }
  if (destination.folder === undefined) return { ...rest, error: NO_FOLDER };
  const outcome = writeAttachmentFile(
    destination.folder,
    [
      ATTACHMENT_ROOT,
      folderSegment(destination.connector, "connector"),
      folderSegment(destination.label, "connection"),
      fileId,
    ],
    name,
    bytes,
  );
  if (!outcome.ok) return { ...rest, error: outcome.error };
  return { ...rest, size: outcome.size, file: outcome.file, path: outcome.path };
}

function base64Payload(value: unknown): Base64Payload | null {
  if (!isPlainObject(value)) return null;
  const encoding = value["encoding"];
  if (typeof encoding === "string" && encoding !== "base64" && encoding !== "base64url") return null;
  for (const key of BASE64_KEYS) {
    const raw = value[key];
    if (typeof raw !== "string") continue;
    const data = raw.replace(/\s+/g, "");
    if (data.length === 0 || !BASE64_TEXT.test(data)) continue;
    return { data };
  }

  return null;
}

function decodeBase64(payload: Record<string, unknown>, data: string): Buffer {
  const url = payload["encoding"] === "base64url" || (!/[+/]/.test(data) && /[-_]/.test(data));
  return Buffer.from(data, url ? "base64url" : "base64");
}

function downloadMime(args: Record<string, unknown>, payload: Record<string, unknown>): string {
  return (
    mimeOf(args["exportMimeType"]) ??
    mimeOf(payload["mimeType"]) ??
    mimeOf(payload["exportMimeType"]) ??
    mimeOf(payload["contentMimeType"]) ??
    mimeOf(payload["type"]) ??
    "application/octet-stream"
  );
}

function downloadName(payload: Record<string, unknown>, mime: string): string {
  const raw = typeof payload["name"] === "string" && payload["name"].trim().length > 0 ? payload["name"] : "download";
  const safe = safeFileName(raw);
  const dot = safe.lastIndexOf(".");
  const existing = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : "";
  const stem = existing.length > 0 ? safe.slice(0, dot) : safe;
  const extension = extensionForMime(mime);
  if (extension !== null) return safeFileName(`${stem}.${extension}`);
  if (existing.length > 0) return safe;
  return safeFileName(`${safe}.bin`);
}

function extensionForMime(mime: string): string | null {
  return MIME_EXTENSIONS[mime] ?? null;
}

function mimeOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const head = value.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_PATTERN.test(head) ? head : null;
}

function downloadSegment(value: unknown, fallback: string): string {
  return typeof value === "string" && FOLDER_SEGMENT.test(value) ? value : fallback;
}

function folderSegment(value: string, fallback: string): string {
  return FOLDER_SEGMENT.test(value) ? value : fallback;
}

function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function unwrappedResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (isPlainObject(result) && Array.isArray(result["content"])) {
    const blocks = result["content"].filter(
      (block): block is { readonly type: "text"; readonly text: string } =>
        isPlainObject(block) && block["type"] === "text" && typeof block["text"] === "string",
    );
    if (blocks.length > 0) return blocks.map((block) => block.text).join("\n");
  }
  if (isPlainObject(result) && isPlainObject(result["structuredContent"])) {
    return JSON.stringify(result["structuredContent"]);
  }
  if (result === undefined) return "";
  return JSON.stringify(result);
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function resultFileTool(tool: string): string {
  const clean = tool
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^[-_]+|[-_]+$/g, "");
  return clean.length === 0 ? "result" : clean.slice(0, 64);
}

function removeWorkspaceFiles(dataDir: string, segments: readonly string[]): void {
  if (!segments.every((segment) => FOLDER_SEGMENT.test(segment))) return;
  for (const bot of entries(join(dataDir, "bots"))) {
    const botFolder = join(dataDir, "bots", bot);
    if (!isRealDirectory(botFolder)) continue;
    const attachments = join(botFolder, ATTACHMENT_ROOT);
    if (!isRealDirectory(attachments)) continue;
    let target = attachments;
    let blocked = false;
    for (const segment of segments) {
      target = join(target, segment);
      const info = lstatOrNull(target);
      if (info === null || info.isSymbolicLink() || !info.isDirectory()) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    rmSync(target, { recursive: true, force: true });
    removeEmptyUp(dirname(target), botFolder);
  }
}

function removeEmptyUp(directory: string, stopAt: string): void {
  let current = directory;
  while (current !== stopAt) {
    try {
      rmdirSync(current);
    } catch {
      return;
    }
    current = dirname(current);
  }
}

function entries(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function isRealDirectory(path: string): boolean {
  const info = lstatOrNull(path);
  return info !== null && info.isDirectory();
}
