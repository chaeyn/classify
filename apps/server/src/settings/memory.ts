import type { DatabaseSync } from "node:sqlite";
import { memorySyncSettings, parse, type MemorySyncSettings, type MemorySyncSettingsPatch } from "@chaeyn/classify-protocol";
import { text } from "../db/rows.js";

const MEMORY_SYNC_KEY = "memory.sync";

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
