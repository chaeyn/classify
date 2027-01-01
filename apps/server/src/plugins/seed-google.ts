import type { DatabaseSync } from "node:sqlite";
import { googleMcpEnabled } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { installPlugin, readPluginRecord } from "./install.js";

const SEEDED = "google.plugins.seeded";
const PLUGINS = ["google-docs", "google-sheets", "google-slides"] as const;

export function seedGooglePlugins(
  db: DatabaseSync,
  dataDir: string,
  now: string,
  log?: (message: string) => void,
): void {
  if (!googleMcpEnabled() || flagSet(db)) return;
  for (const id of PLUGINS) {
    if (readPluginRecord(db, id) !== null || removed(db, id)) continue;
    try {
      installPlugin(db, dataDir, { key: `google-mcp-seed-${id}`, catalog: id }, now, "local");
    } catch (error) {
      if (error instanceof MethodError && (error.code === "conflict" || error.code === "not_found")) {
        log?.(`${id}: ${error.message}`);
        continue;
      }
      throw error;
    }
  }
  writeFlag(db);
}

function removed(db: DatabaseSync, id: string): boolean {
  const row = db
    .prepare("SELECT 1 AS found FROM audit WHERE action = 'plugin.remove' AND target = ? LIMIT 1")
    .get(id);
  return row !== undefined;
}

function flagSet(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SEEDED);
  return row !== undefined;
}

function writeFlag(db: DatabaseSync): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    SEEDED,
    "true",
  );
}
