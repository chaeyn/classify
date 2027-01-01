import type { DatabaseSync } from "node:sqlite";
import { googleMcpEnabled } from "@chaeyn/classify-protocol";
import { installPlugin, readPluginRecord } from "./install.js";

const PLUGINS = [
  "gmail",
  "google-calendar",
  "google-drive",
  "google-docs",
  "google-sheets",
  "google-slides",
] as const;

export function seedGooglePlugins(
  db: DatabaseSync,
  dataDir: string,
  now: string,
  log?: (message: string) => void,
): void {
  if (!googleMcpEnabled()) return;
  for (const id of PLUGINS) {
    if (readPluginRecord(db, id) !== null || removed(db, id)) continue;
    try {
      installPlugin(db, dataDir, { key: `google-mcp-seed-${id}`, catalog: id }, now, "local");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "plugin install failed";
      log?.(`${id}: ${detail}`);
    }
  }
}

function removed(db: DatabaseSync, id: string): boolean {
  const row = db
    .prepare("SELECT 1 AS found FROM audit WHERE action = 'plugin.remove' AND target = ? LIMIT 1")
    .get(id);
  return row !== undefined;
}
