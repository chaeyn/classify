import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { readPluginRecord } from "./install.js";
import { readPlugin } from "./read.js";

export const LEGACY_PLUGIN_RENAMES = [
  { from: "maru-brief", to: "brief" },
  { from: "maru-mail-send", to: "mail-send" },
] as const;

export function migrateLegacyPlugins(db: DatabaseSync, dataDir: string): void {
  for (const rename of LEGACY_PLUGIN_RENAMES) migrateOne(db, dataDir, rename.from, rename.to);
}

function migrateOne(db: DatabaseSync, dataDir: string, from: string, to: string): void {
  const fromPlugDir = join(dataDir, "plugins", from);
  const toPlugDir = join(dataDir, "plugins", to);
  const fromSkillDir = join(dataDir, "skills", from);
  const toSkillDir = join(dataDir, "skills", to);
  const nestedFrom = join(toPlugDir, "skills", from);
  const nestedTo = join(toPlugDir, "skills", to);
  if (
    readPluginRecord(db, from) === null &&
    lstatOrNull(fromPlugDir) === null &&
    lstatOrNull(fromSkillDir) === null &&
    lstatOrNull(nestedFrom) === null
  ) {
    return;
  }
  moveDirectory(fromPlugDir, toPlugDir);
  moveDirectory(nestedFrom, nestedTo);
  moveDirectory(fromSkillDir, toSkillDir);
  rewritePluginName(toPlugDir, from, to);
  rewriteSkillText(nestedTo, from, to);
  rewriteSkillText(toSkillDir, from, to);
  const hash = installedHash(toPlugDir);
  withTransaction(db, () => {
    const legacy = readPluginRecord(db, from);
    if (legacy !== null && readPluginRecord(db, to) === null) {
      const skills = legacy.skills.map((name) => (name === from ? to : name));
      db.prepare(
        `INSERT INTO plugins (id, version, title, source, manifest_hash, installed_at, skills)
         SELECT ?, version, title, source, ?, installed_at, ? FROM plugins WHERE id = ?`,
      ).run(to, hash ?? legacy.hash, JSON.stringify(skills), from);
    }
    db.prepare("UPDATE connectors SET plugin_id = ?, cwd = replace(cwd, ?, ?) WHERE plugin_id = ?").run(
      to,
      `plugins/${from}`,
      `plugins/${to}`,
      from,
    );
    if (legacy !== null) db.prepare("DELETE FROM plugins WHERE id = ?").run(from);
  });
}

function moveDirectory(fromDir: string, toDir: string): void {
  const source = lstatOrNull(fromDir);
  if (source == null || source.isSymbolicLink() || !source.isDirectory()) return;
  const target = lstatOrNull(toDir);
  if (target == null) {
    renameSync(fromDir, toDir);
    return;
  }
  if (target.isDirectory() && !target.isSymbolicLink()) rmSync(fromDir, { recursive: true, force: true });
}

function rewritePluginName(dir: string, from: string, to: string): void {
  const file = join(dir, "plugin.json");
  if (lstatOrNull(file)?.isFile() !== true) return;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  if (record.name !== from) return;
  writeFileSync(file, `${JSON.stringify({ ...record, name: to }, null, 2)}\n`);
}

function rewriteSkillText(dir: string, from: string, to: string): void {
  const file = join(dir, "SKILL.md");
  if (lstatOrNull(file)?.isFile() !== true) return;
  const text = readFileSync(file, "utf8");
  const next = text.replaceAll(from, to);
  if (next !== text) writeFileSync(file, next);
}

function installedHash(dir: string): string | null {
  try {
    return readPlugin(dir).hash;
  } catch {
    return null;
  }
}

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}
