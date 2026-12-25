import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readMemoryText, writeMemoryText } from "../bots/files.js";
import { withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { botMemoryFolder } from "../permissions/paths.js";
import { containsSecret } from "../tools/redact.js";
import { itemKey, parseItems, type MemoryItem } from "./items.js";
import {
  getMemoryRecord,
  insertMemoryRecord,
  listMemoryRecords,
  MEMORY_SUMMARY_CAP,
  type MemoryRecord,
} from "./records.js";

const AS_OF_TAIL = /\s*\(as of (\d{4}-\d{2}-\d{2})\)\s*$/i;
const LEADING_DATE = /^\[(\d{4}-\d{2}-\d{2})\]\s*/;
const SUPERSEDED_TAIL = /\s*\(superseded(?:\s+(\d{4}-\d{2}-\d{2}))?(?::\s*[^)]*)?\)\s*$/i;
const STRUCK = /^~~([\s\S]+)~~$/;

export interface LegacyImportResult {
  readonly botId: string;
  readonly importedActive: number;
  readonly importedSuperseded: number;
  readonly skipped: number;
}

export interface LegacyImportSummary {
  readonly bots: readonly LegacyImportResult[];
  readonly importedActive: number;
  readonly importedSuperseded: number;
  readonly skipped: number;
}

export interface MirrorBotMemoryResult {
  readonly botId: string;
  readonly activeCount: number;
  readonly supersededCount: number;
  readonly factsWritten: boolean;
  readonly supersededWritten: boolean;
}

interface ParsedLegacyEntry {
  readonly summary: string;
  readonly key: string;
  readonly superseded: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function importLegacyBotMemory(
  db: DatabaseSync,
  dataDir: string,
  botId: string,
  options: { readonly now?: string } = {},
): LegacyImportResult {
  const now = options.now ?? new Date().toISOString();
  const folder = botMemoryFolder(dataDir, botId);
  const factsSource = readMemoryText(folder, "facts.md");
  const supersededSource = readMemoryText(folder, "superseded.md");

  const factsItems = parseItems(factsSource);
  const supersededItems = parseItems(supersededSource);

  const ordered: ParsedLegacyEntry[] = [];
  for (const item of factsItems) {
    if (item.superseded) continue;
    const parsed = parseLegacyEntry(item, false, now);
    if (parsed !== null) ordered.push(parsed);
  }
  for (const item of factsItems) {
    if (!item.superseded) continue;
    const parsed = parseLegacyEntry(item, true, now);
    if (parsed !== null) ordered.push(parsed);
  }
  for (const item of supersededItems) {
    const parsed = parseLegacyEntry(item, true, now);
    if (parsed !== null) ordered.push(parsed);
  }

  if (ordered.length === 0) {
    return { botId, importedActive: 0, importedSuperseded: 0, skipped: 0 };
  }

  return withTransaction(db, () => {
    const existing = listMemoryRecords(db, { scopeKind: "bot", scopeRef: botId });
    const seenKeys = new Set<string>();
    for (const record of existing) {
      const key = itemKey(record.summary);
      if (key.length > 0) seenKeys.add(key);
    }

    let importedActive = 0;
    let importedSuperseded = 0;
    let skipped = 0;

    for (const entry of ordered) {
      if (seenKeys.has(entry.key)) {
        skipped += 1;
        continue;
      }
      seenKeys.add(entry.key);
      insertMemoryRecord(db, {
        scopeKind: "bot",
        scopeRef: botId,
        botId,
        kind: "fact",
        summary: entry.summary,
        status: entry.superseded ? "superseded" : "active",
        retention: "durable",
        admission: "imported",
        retireReason: entry.superseded ? "superseded" : null,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
      if (entry.superseded) {
        importedSuperseded += 1;
      } else {
        importedActive += 1;
      }
    }

    return { botId, importedActive, importedSuperseded, skipped };
  });
}

export function importAllLegacyBotMemories(
  db: DatabaseSync,
  dataDir: string,
  options: { readonly now?: string } = {},
): LegacyImportSummary {
  const rows = db.prepare("SELECT id FROM bots WHERE archived_at IS NULL ORDER BY id ASC").all();
  const bots: LegacyImportResult[] = [];
  let importedActive = 0;
  let importedSuperseded = 0;
  let skipped = 0;

  for (const row of rows) {
    const result = importLegacyBotMemory(db, dataDir, text(row, "id"), options);
    bots.push(result);
    importedActive += result.importedActive;
    importedSuperseded += result.importedSuperseded;
    skipped += result.skipped;
  }

  return { bots, importedActive, importedSuperseded, skipped };
}

export function formatMirroredFacts(records: readonly MemoryRecord[]): string {
  if (records.length === 0) return "";
  const lines = records.map((record) => {
    const day = (record.updatedAt || record.createdAt).slice(0, 10);
    const clean = record.summary.replace(/\s+/g, " ").trim();
    return day.length > 0 ? `- ${clean} (as of ${day})` : `- ${clean}`;
  });
  return `${lines.join("\n")}\n`;
}

export function formatMirroredSuperseded(
  records: readonly MemoryRecord[],
  resolveSummary: (id: string) => string | null,
): string {
  if (records.length === 0) return "";
  const lines = records.map((record) => {
    const createdDay = record.createdAt.slice(0, 10);
    const updatedDay = (record.updatedAt || record.createdAt).slice(0, 10);
    const clean = record.summary.replace(/\s+/g, " ").trim();
    const asOf = createdDay.length > 0 ? ` (as of ${createdDay})` : "";
    const successor = record.supersededBy === null ? null : resolveSummary(record.supersededBy);
    const reason =
      successor !== null && successor.trim().length > 0
        ? `: ${successor.replace(/\s+/g, " ").trim()}`
        : "";
    const marker = updatedDay.length > 0 ? ` (superseded ${updatedDay}${reason})` : ` (superseded${reason})`;
    return `- ${clean}${asOf}${marker}`;
  });
  return `${lines.join("\n")}\n`;
}

export function mirrorBotMemoryFiles(
  db: DatabaseSync,
  dataDir: string,
  botId: string,
): MirrorBotMemoryResult {
  const folder = botMemoryFolder(dataDir, botId);
  const active = listMemoryRecords(db, { scopeKind: "bot", scopeRef: botId, status: "active" });
  const superseded = listMemoryRecords(db, { scopeKind: "bot", scopeRef: botId, status: "superseded" });

  const factsText = formatMirroredFacts(active);
  const factsWritten = writeMemoryText(folder, "facts.md", factsText);

  const supersededPath = join(folder, "superseded.md");
  let supersededWritten = false;
  if (superseded.length > 0 || existsSync(supersededPath)) {
    const supersededText = formatMirroredSuperseded(
      superseded,
      (id) => getMemoryRecord(db, id)?.summary ?? null,
    );
    supersededWritten = writeMemoryText(folder, "superseded.md", supersededText);
  }

  return {
    botId,
    activeCount: active.length,
    supersededCount: superseded.length,
    factsWritten,
    supersededWritten,
  };
}

function parseLegacyEntry(item: MemoryItem, forcedSuperseded: boolean, now: string): ParsedLegacyEntry | null {
  let body = item.text.trim();
  let superseded = forcedSuperseded || item.superseded;
  let supersededDate: string | null = null;
  let asOfDate = item.date;

  const struckMatch = STRUCK.exec(body);
  if (struckMatch !== null && struckMatch[1] !== undefined) {
    body = struckMatch[1].trim();
    superseded = true;
  }

  const supersededMatch = SUPERSEDED_TAIL.exec(body);
  if (supersededMatch !== null) {
    superseded = true;
    supersededDate = supersededMatch[1] ?? null;
    body = body.slice(0, supersededMatch.index).trim();
  }

  const asOfMatch = AS_OF_TAIL.exec(body);
  if (asOfMatch !== null) {
    asOfDate = asOfDate ?? asOfMatch[1] ?? null;
    body = body.slice(0, asOfMatch.index).trim();
  } else {
    const leadingMatch = LEADING_DATE.exec(body);
    if (leadingMatch !== null) {
      asOfDate = asOfDate ?? leadingMatch[1] ?? null;
      body = body.slice(leadingMatch[0].length).trim();
    }
  }

  const summary = body.replace(/\s+/g, " ").trim().slice(0, MEMORY_SUMMARY_CAP);
  const key = itemKey(summary);
  if (key.length === 0 || containsSecret(summary)) return null;

  const createdAt = asOfDate !== null ? `${asOfDate}T00:00:00.000Z` : now;
  const updatedAt = superseded && supersededDate !== null ? `${supersededDate}T00:00:00.000Z` : createdAt;

  return { summary, key, superseded, createdAt, updatedAt };
}
