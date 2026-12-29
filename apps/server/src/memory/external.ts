import { createHash, randomBytes } from "node:crypto";

export const EXTERNAL_EXPORT_MARKER = ".classify-export.json";
export const EXTERNAL_MAX_FILE_BYTES = 1_048_576;
export const EXTERNAL_MAX_FILES = 2_000;
export const EXTERNAL_MAX_SOURCE_BYTES = 10 * 1024 * 1024;
export const EXTERNAL_MAX_CHUNKS_PER_FILE = 200;
export const EXTERNAL_CHUNK_MAX_CHARS = 1_800;
export const EXTERNAL_READ_CHUNK_BYTES = 256 * 1024;

export const EXTERNAL_DEFAULT_INCLUDES: readonly string[] = [
  "USER.md",
  "MEMORY.md",
  "user/",
  "work/",
  "entities/",
  "playbooks/",
  "reference/",
  "concepts/",
];

export interface ExternalChunk {
  readonly heading: string;
  readonly ordinal: number;
  readonly content: string;
}

export function defaultExternalIncludes(kind: string): string[] {
  return kind === "aside" ? [...EXTERNAL_DEFAULT_INCLUDES] : [];
}

export function normalizeExternalPattern(raw: string, allowTrailingSlash: boolean): string | null {
  if (raw.length === 0 || raw.includes("\0") || raw.includes("\\")) return null;
  if (raw.startsWith("/") || raw === "~" || raw.startsWith("~/")) return null;
  let value = raw;
  while (value.startsWith("./")) value = value.slice(2);
  const directory = value.endsWith("/");
  if (directory && !allowTrailingSlash) return null;
  const body = directory ? value.slice(0, -1) : value;
  if (body.length === 0) return null;
  const segments = body.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) return null;
  const joined = segments.join("/");
  return directory ? `${joined}/` : joined;
}

export function normalizeExternalRelPath(raw: string): string | null {
  return normalizeExternalPattern(raw, false);
}

export function normalizeExternalPathList(values: readonly string[]): string[] | null {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = normalizeExternalPattern(value, true);
    if (normalized === null) return null;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function isHiddenExternalPath(relPath: string): boolean {
  return relPath.split("/").some((segment) => segment.startsWith("."));
}

export function isEpisodicExternalPath(relPath: string): boolean {
  return relPath.split("/").some((segment) => segment.toLowerCase() === "episodic");
}

export function isHardExcludedExternalPath(relPath: string): boolean {
  return isHiddenExternalPath(relPath) || isEpisodicExternalPath(relPath);
}

function matchesExternalPattern(relPath: string, pattern: string): boolean {
  const normalized = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  return relPath === normalized || relPath.startsWith(`${normalized}/`);
}

export function matchesExternalInclude(relPath: string, includes: readonly string[]): boolean {
  return includes.some((pattern) => matchesExternalPattern(relPath, pattern));
}

export function matchesExternalExclude(relPath: string, excludes: readonly string[]): boolean {
  return excludes.some((pattern) => matchesExternalPattern(relPath, pattern));
}

export function isExternalMarkdown(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

export function newExternalSourceId(): string {
  return `src_${randomBytes(8).toString("hex")}`;
}

export function externalDocumentId(sourceId: string, relPath: string, ordinal: number, contentHash: string): string {
  return `xmd_${sha256Hex(`external\0${sourceId}\0${relPath}\0${String(ordinal)}\0${contentHash}`).slice(0, 16)}`;
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function splitMarkdownChunks(markdown: string): ExternalChunk[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const headings: { readonly level: number; readonly text: string }[] = [];
  const chunks: ExternalChunk[] = [];
  let paragraph: string[] = [];
  let fence: string | null = null;

  const headingPath = (): string => headings.map((entry) => entry.text).join(" > ").slice(0, 2_000);

  const flush = (): void => {
    const body = paragraph.join("\n").trim();
    paragraph = [];
    if (body.length === 0) return;
    for (const piece of splitLongChunk(body, EXTERNAL_CHUNK_MAX_CHARS)) {
      chunks.push({ heading: headingPath(), ordinal: chunks.length, content: piece });
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMarker = /^(```+|~~~+)/.exec(trimmed)?.[1];
    if (fenceMarker !== undefined) {
      if (fence === null) fence = fenceMarker.slice(0, 3);
      else if (trimmed.startsWith(fence)) fence = null;
      paragraph.push(line);
      continue;
    }
    if (fence === null) {
      const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (heading !== null) {
        flush();
        const level = heading[1]?.length ?? 1;
        const text = (heading[2] ?? "").trim();
        while (headings.length > 0 && (headings.at(-1)?.level ?? 0) >= level) headings.pop();
        if (text.length > 0) headings.push({ level, text });
        continue;
      }
      if (trimmed.length === 0) {
        flush();
        continue;
      }
    }
    paragraph.push(line);
  }
  flush();
  return chunks;
}

function splitLongChunk(value: string, max: number): string[] {
  if (value.length <= max) return [value];
  const out: string[] = [];
  let rest = value;
  while (rest.length > max) {
    let cut = max;
    const newline = rest.lastIndexOf("\n", max);
    if (newline >= Math.floor(max / 2)) cut = newline;
    let piece = rest.slice(0, cut).trim();
    if (piece.length === 0) {
      piece = rest.slice(0, max);
      cut = max;
    }
    out.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) out.push(rest);
  return out;
}

function deviceRootSegments(value: string): string[] {
  const segments: string[] = [];
  for (const segment of value.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments;
}

function normalizeDeviceRoot(raw: string, home?: string): string {
  const value = raw.trim();
  const homeNorm =
    home !== undefined && home.startsWith("/") ? `/${deviceRootSegments(home).join("/")}` : null;
  if (value === "~" || value === "~/") return homeNorm ?? "~";
  if (value.startsWith("~/")) {
    const tail = deviceRootSegments(value.slice(2)).join("/");
    if (homeNorm !== null) return tail.length === 0 ? homeNorm : `${homeNorm}/${tail}`;
    return tail.length === 0 ? "~" : `~/${tail}`;
  }
  if (value.startsWith("/")) return `/${deviceRootSegments(value).join("/")}`;
  const tail = deviceRootSegments(value).join("/");
  if (homeNorm !== null) return tail.length === 0 ? homeNorm : `${homeNorm}/${tail}`;
  return tail.length === 0 ? "~" : `~/${tail}`;
}

export function deviceRootsOverlap(left: string, right: string, home?: string): boolean {
  const a = normalizeDeviceRoot(left, home);
  const b = normalizeDeviceRoot(right, home);
  if (a === b) return true;
  const prefix = (value: string): string => (value === "~" ? "~/" : value.endsWith("/") ? value : `${value}/`);
  return b.startsWith(prefix(a)) || a.startsWith(prefix(b));
}

export function externalExcerpt(content: string, maxChars = 300): string {
  const flat = content.replace(/\s+/g, " ").trim();
  if (flat.length <= maxChars) return flat;
  const cut = flat.slice(0, maxChars - 3).trimEnd();
  return `${cut}...`;
}
