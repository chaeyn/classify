import type { DatabaseSync } from "node:sqlite";
import {
  MEMORY_KEEP_DAYS_MAX,
  memorySyncSettings,
  parse,
  type MemorySettings,
  type MemorySyncSettings,
  type MemorySyncSettingsPatch,
} from "@chaeyn/classify-protocol";
import { text } from "../db/rows.js";

const MEMORY_SYNC_KEY = "memory.sync";
const MEMORY_AUTO_GENERATE_KEY = "memory.autoGenerate";
const MEMORY_KEEP_DAYS_KEY = "memory.keepDays";
const MEMORY_LAST_REBUILT_KEY = "memory.lastRebuiltAt";

const MEMORY_SYNC_DEFAULTS: MemorySyncSettings = {
  asideSync: false,
  dailyConsolidation: false,
};

export function memorySyncSetting(db: DatabaseSync): MemorySyncSettings {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(MEMORY_SYNC_KEY);
  if (row === undefined) return { ...MEMORY_SYNC_DEFAULTS };
  try {
    const parsed = parse(memorySyncSettings, JSON.parse(text(row, "value")) as unknown);
    return parsed.ok ? parsed.value : { ...MEMORY_SYNC_DEFAULTS };
  } catch {
    return { ...MEMORY_SYNC_DEFAULTS };
  }
}

export function asideSyncEnabled(db: DatabaseSync): boolean {
  return memorySyncSetting(db).asideSync;
}

export const ASIDE_SYNC_OFF_MESSAGE =
  "Aside memory sync is off. Enable it with classify settings set --memory-aside-sync on.";

export function dailyConsolidationEnabled(db: DatabaseSync): boolean {
  return memorySyncSetting(db).dailyConsolidation;
}

export function writeMemorySyncSetting(db: DatabaseSync, patch: MemorySyncSettingsPatch): boolean {
  const current = memorySyncSetting(db);
  const parsed = parse(memorySyncSettings, { ...current, ...patch });
  if (!parsed.ok) return false;
  if (JSON.stringify(parsed.value) === JSON.stringify(current)) return false;
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(MEMORY_SYNC_KEY, JSON.stringify(parsed.value));
  return true;
}

export function memoryAutoGenerate(db: DatabaseSync): boolean {
  const value = readSettingJson(db, MEMORY_AUTO_GENERATE_KEY);
  return typeof value === "boolean" ? value : true;
}

export function memoryKeepDays(db: DatabaseSync): number | null {
  const value = readSettingJson(db, MEMORY_KEEP_DAYS_KEY);
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  if (value < 1 || value > MEMORY_KEEP_DAYS_MAX) return null;
  return value;
}

export function memoryManagementSettings(db: DatabaseSync): MemorySettings {
  return { autoGenerate: memoryAutoGenerate(db), keepDays: memoryKeepDays(db) };
}

export function writeMemoryManagementSettings(
  db: DatabaseSync,
  patch: { readonly autoGenerate?: boolean; readonly keepDays?: number | null },
): boolean {
  let changed = false;
  if (patch.autoGenerate !== undefined && patch.autoGenerate !== memoryAutoGenerate(db)) {
    writeSettingJson(db, MEMORY_AUTO_GENERATE_KEY, patch.autoGenerate);
    changed = true;
  }
  if (patch.keepDays !== undefined) {
    const next = patch.keepDays;
    const valid = next === null || (Number.isSafeInteger(next) && next >= 1 && next <= MEMORY_KEEP_DAYS_MAX);
    if (!valid) return false;
    if (next !== memoryKeepDays(db)) {
      writeSettingJson(db, MEMORY_KEEP_DAYS_KEY, next);
      changed = true;
    }
  }
  return changed;
}

export function memoryLastRebuiltAt(db: DatabaseSync): string | null {
  const value = readSettingJson(db, MEMORY_LAST_REBUILT_KEY);
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function writeMemoryLastRebuiltAt(db: DatabaseSync, rebuiltAt: string): void {
  writeSettingJson(db, MEMORY_LAST_REBUILT_KEY, rebuiltAt);
}

function readSettingJson(db: DatabaseSync, key: string): unknown {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (row === undefined) return undefined;
  try {
    return JSON.parse(text(row, "value")) as unknown;
  } catch {
    return undefined;
  }
}

function writeSettingJson(db: DatabaseSync, key: string, value: boolean | number | string | null): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(key, JSON.stringify(value));
}
