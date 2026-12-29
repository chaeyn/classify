import type { DatabaseSync } from "node:sqlite";
import { json, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { redactStoredText } from "../tools/redact.js";
import { sha256Hex } from "./external.js";
import type { MemoryKind, MemoryScopeKind } from "./records.js";

export const MEMORY_EXPORT_MAX_RECORDS = 5_000;
export const MEMORY_EXPORT_MAX_BYTES = 10 * 1024 * 1024;
export const MEMORY_EXPORT_MARKER_KIND = "classify-memory-export";
export const MEMORY_EXPORT_MARKER_VERSION = 1;
export const MEMORY_EXPORT_SCOPE_DIRS = ["global", "bot", "team", "project"] as const;
export const MEMORY_EXPORT_NOTICE = "Read-only export. The source of truth is Classify.";

const SAFE_SCOPE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PROJECT_SCOPE_REF = /^(repo|prj):([0-9a-f]{32})$/;

export interface RenderedMemoryExportFile {
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
  readonly size: number;
}

export interface RenderedMemoryExport {
  readonly files: readonly RenderedMemoryExportFile[];
  readonly recordCount: number;
  readonly manifestHash: string;
}

export interface MemoryExportMarker {
  readonly exportedAt: string;
  readonly recordCount: number;
  readonly manifestHash: string;
}

interface ExportRecord {
  readonly id: string;
  readonly scopeKind: MemoryScopeKind;
  readonly scopeRef: string;
  readonly kind: MemoryKind;
  readonly subject: string | null;
  readonly summary: string;
  readonly detail: string | null;
  readonly tags: readonly string[];
  readonly updatedAt: string;
}

interface ExportGroup {
  readonly scopeKind: MemoryScopeKind;
  readonly scopeRef: string;
  readonly records: ExportRecord[];
}

export function compareExportText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function safeExportScopeRef(ref: string): string {
  const project = PROJECT_SCOPE_REF.exec(ref);
  if (project !== null) return `${project[1] ?? ""}-${project[2] ?? ""}`;
  if (SAFE_SCOPE_SEGMENT.test(ref)) return ref;
  return sha256Hex(ref);
}

export function exportScopePath(scopeKind: MemoryScopeKind, scopeRef: string): string {
  return `${scopeKind}/${safeExportScopeRef(scopeRef)}.md`;
}

export function normalizeExportRelPath(raw: string): string | null {
  if (raw.length === 0 || raw.length > 1024 || raw.includes("\\") || raw.includes("\0")) return null;
  if (raw.startsWith("/")) return null;
  const segments = raw.split("/");
  if (segments.length !== 2) return null;
  const [scope, file] = segments;
  if (scope === undefined || file === undefined) return null;
  if (!(MEMORY_EXPORT_SCOPE_DIRS as readonly string[]).includes(scope)) return null;
  if (!file.endsWith(".md")) return null;
  const base = file.slice(0, -3);
  if (!SAFE_SCOPE_SEGMENT.test(base)) return null;
  if (scope === "global" && base !== "default") return null;
  return `${scope}/${file}`;
}

export function memoryExportManifestHash(
  files: readonly { readonly path: string; readonly sha256: string }[],
): string {
  const sorted = [...files]
    .sort((left, right) => compareExportText(left.path, right.path))
    .map((file) => [file.path, file.sha256] as const);
  return sha256Hex(JSON.stringify(sorted));
}

export function memoryExportMarkerText(marker: MemoryExportMarker): string {
  return `${JSON.stringify(
    {
      kind: MEMORY_EXPORT_MARKER_KIND,
      version: MEMORY_EXPORT_MARKER_VERSION,
      exportedAt: marker.exportedAt,
      recordCount: marker.recordCount,
      manifestHash: marker.manifestHash,
    },
    null,
    2,
  )}\n`;
}

export function renderMemoryExport(db: DatabaseSync, nowIso: string): RenderedMemoryExport {
  const records = loadActiveRecords(db, nowIso);
  if (records.length > MEMORY_EXPORT_MAX_RECORDS) {
    throw new MethodError(
      "conflict",
      `Memory export has more than ${String(MEMORY_EXPORT_MAX_RECORDS)} active records; retire or remove some before exporting.`,
    );
  }
  const groups = new Map<string, ExportGroup>();
  for (const record of records) {
    const path = exportScopePath(record.scopeKind, record.scopeRef);
    let group = groups.get(path);
    if (group === undefined) {
      group = { scopeKind: record.scopeKind, scopeRef: record.scopeRef, records: [] };
      groups.set(path, group);
    }
    group.records.push(record);
  }
  const files: RenderedMemoryExportFile[] = [];
  let totalBytes = 0;
  for (const path of [...groups.keys()].sort(compareExportText)) {
    const group = groups.get(path);
    if (group === undefined) continue;
    const sorted = [...group.records].sort(
      (left, right) => compareExportText(right.updatedAt, left.updatedAt) || compareExportText(left.id, right.id),
    );
    const content = redactStoredText(renderExportFile(group.scopeKind, group.scopeRef, sorted));
    const size = Buffer.byteLength(content, "utf8");
    totalBytes += size;
    if (totalBytes > MEMORY_EXPORT_MAX_BYTES) {
      throw new MethodError(
        "conflict",
        `Memory export is larger than ${String(MEMORY_EXPORT_MAX_BYTES)} bytes; retire or remove some records before exporting.`,
      );
    }
    files.push({ path, content, sha256: sha256Hex(content), size });
  }
  return {
    files,
    recordCount: records.length,
    manifestHash: memoryExportManifestHash(files),
  };
}

function loadActiveRecords(db: DatabaseSync, nowIso: string): ExportRecord[] {
  return db
    .prepare(
      `SELECT id, scope_kind, scope_ref, kind, subject, summary, detail, tags_json, updated_at
       FROM memory_records
       WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY updated_at DESC, id ASC`,
    )
    .all(nowIso)
    .map(rowToExportRecord);
}

function rowToExportRecord(row: Row): ExportRecord {
  return {
    id: text(row, "id"),
    scopeKind: text(row, "scope_kind") as MemoryScopeKind,
    scopeRef: text(row, "scope_ref"),
    kind: text(row, "kind") as MemoryKind,
    subject: textOrNull(row, "subject"),
    summary: text(row, "summary"),
    detail: textOrNull(row, "detail"),
    tags: stringArray(json(row, "tags_json")),
    updatedAt: text(row, "updated_at"),
  };
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function renderExportFile(scopeKind: MemoryScopeKind, scopeRef: string, records: readonly ExportRecord[]): string {
  const lines = [`# Classify memory: ${scopeKind}/${oneLine(scopeRef)}`, "", MEMORY_EXPORT_NOTICE, ""];
  for (const record of records) {
    const meta: string[] = [record.kind];
    if (record.subject !== null) meta.push(`subject: ${record.subject}`);
    if (record.tags.length > 0) meta.push(`tags: ${record.tags.join(", ")}`);
    meta.push(record.updatedAt.slice(0, 10));
    lines.push(`- [${record.id}] (${meta.join(", ")}) ${oneLine(record.summary)}`);
    if (record.detail !== null) {
      for (const detailLine of record.detail.replace(/\r\n?/g, "\n").split("\n")) {
        lines.push(detailLine.length === 0 ? "  >" : `  > ${detailLine}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
