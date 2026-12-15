import type { DatabaseSync } from "node:sqlite";
import { cleanupPolicy, parse, type CleanupPolicy, type CleanupPolicyPatch } from "@chaeyn/maru-protocol";
import { CLEANUP_DEFAULTS } from "../daily/memory.js";
import { text } from "../db/rows.js";

const CLEANUP_KEY = "cleanup.policy";

export function defaultCleanupPolicy(): CleanupPolicy {
  return { ...CLEANUP_DEFAULTS };
}

export function cleanupPolicySetting(db: DatabaseSync): CleanupPolicy {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(CLEANUP_KEY);
  if (row === undefined) return defaultCleanupPolicy();
  try {
    const parsed = parse(cleanupPolicy, JSON.parse(text(row, "value")) as unknown);
    return parsed.ok ? parsed.value : defaultCleanupPolicy();
  } catch {
    return defaultCleanupPolicy();
  }
}

export function writeCleanupPolicy(db: DatabaseSync, patch: CleanupPolicyPatch): boolean {
  const current = cleanupPolicySetting(db);
  const parsed = parse(cleanupPolicy, { ...current, ...patch });
  if (!parsed.ok) return false;
  if (JSON.stringify(parsed.value) === JSON.stringify(current)) return false;
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(CLEANUP_KEY, JSON.stringify(parsed.value));
  return true;
}
