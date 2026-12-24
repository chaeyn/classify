import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { readPluginRecord } from "./install.js";
import { migrateLegacyPlugins } from "./migrate-renames.js";
import { readPlugin } from "./read.js";

const NOW = "2026-01-02T03:04:05.000Z";

const databases: DatabaseSync[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("legacy plugin rename", () => {
  it("moves an installed maru-brief plugin, its skill, and its connector to brief", () => {
    const db = open();
    const data = tempDir();
    writeInstalledPlugin(data, "maru-brief");
    insertPlugin(db, "maru-brief", "folder", ["maru-brief"]);
    insertConnector(db, "brief-tool", "maru-brief", "plugins/maru-brief");

    migrateLegacyPlugins(db, data);

    expect(readPluginRecord(db, "maru-brief")).toBeNull();
    const brief = readPluginRecord(db, "brief");
    expect(brief).toMatchObject({ id: "brief", source: "folder", skills: ["brief"] });
    expect(brief?.hash).toBe(readPlugin(join(data, "plugins", "brief")).hash);
    expect(existsSync(join(data, "plugins", "maru-brief"))).toBe(false);
    expect(existsSync(join(data, "skills", "maru-brief"))).toBe(false);
    expect(existsSync(join(data, "plugins", "brief", "skills", "maru-brief"))).toBe(false);
    expect(JSON.parse(readFileSync(join(data, "plugins", "brief", "plugin.json"), "utf8"))).toMatchObject({ name: "brief" });
    expect(readFileSync(join(data, "plugins", "brief", "skills", "brief", "SKILL.md"), "utf8")).toContain("name: brief");
    expect(readFileSync(join(data, "skills", "brief", "SKILL.md"), "utf8")).not.toContain("maru-brief");
    const connector = db.prepare("SELECT plugin_id, cwd FROM connectors WHERE id = 'brief-tool'").get();
    expect(connector).toEqual({ plugin_id: "brief", cwd: "plugins/brief" });

    migrateLegacyPlugins(db, data);
    expect(readPluginRecord(db, "brief")?.skills).toEqual(["brief"]);
    expect(count(db, "plugins")).toBe(1);
    expect(count(db, "connectors")).toBe(1);
  });

  it("merges a duplicate maru-mail-send install into an existing mail-send install without duplicates", () => {
    const db = open();
    const data = tempDir();
    writeInstalledPlugin(data, "maru-mail-send");
    writeInstalledPlugin(data, "mail-send");
    insertPlugin(db, "maru-mail-send", "folder", ["maru-mail-send"]);
    insertPlugin(db, "mail-send", "folder", ["mail-send"]);
    insertConnector(db, "send-tool", "maru-mail-send", "plugins/maru-mail-send/sub");

    migrateLegacyPlugins(db, data);

    expect(count(db, "plugins")).toBe(1);
    expect(count(db, "connectors")).toBe(1);
    expect(readPluginRecord(db, "maru-mail-send")).toBeNull();
    expect(readPluginRecord(db, "mail-send")?.skills).toEqual(["mail-send"]);
    expect(db.prepare("SELECT plugin_id, cwd FROM connectors WHERE id = 'send-tool'").get()).toEqual({
      plugin_id: "mail-send",
      cwd: "plugins/mail-send/sub",
    });
    expect(existsSync(join(data, "plugins", "maru-mail-send"))).toBe(false);
    expect(existsSync(join(data, "skills", "maru-mail-send"))).toBe(false);
    expect(existsSync(join(data, "plugins", "mail-send", "skills", "mail-send", "SKILL.md"))).toBe(true);
    expect(existsSync(join(data, "skills", "mail-send", "SKILL.md"))).toBe(true);
  });

  it("does nothing when only new plugin names exist", () => {
    const db = open();
    const data = tempDir();
    writeInstalledPlugin(data, "brief");
    insertPlugin(db, "brief", "folder", ["brief"]);
    migrateLegacyPlugins(db, data);
    expect(readPluginRecord(db, "brief")?.skills).toEqual(["brief"]);
    expect(existsSync(join(data, "plugins", "brief", "plugin.json"))).toBe(true);
  });
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-plugin-rename-"));
  directories.push(dir);
  return dir;
}

function writeInstalledPlugin(data: string, id: string): void {
  const dir = join(data, "plugins", id);
  mkdirSync(join(dir, "skills", id), { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    `${JSON.stringify({ name: id, version: "1.1.0", description: "Plugin." }, null, 2)}\n`,
  );
  writeFileSync(join(dir, "skills", id, "SKILL.md"), `---\nname: ${id}\ndescription: Use ${id}.\n---\n# ${id}\n`);
  mkdirSync(join(data, "skills", id), { recursive: true });
  writeFileSync(join(data, "skills", id, "SKILL.md"), `---\nname: ${id}\ndescription: Use ${id}.\n---\n# ${id}\n`);
}

function insertPlugin(db: DatabaseSync, id: string, source: "catalog" | "folder", skills: readonly string[]): void {
  db.prepare(
    `INSERT INTO plugins (id, version, title, source, manifest_hash, installed_at, skills)
     VALUES (?, '1.1.0', 'Plugin', ?, ?, ?, ?)`,
  ).run(id, source, "b".repeat(64), NOW, JSON.stringify(skills));
}

function insertConnector(db: DatabaseSync, id: string, pluginId: string, cwd: string): void {
  db.prepare(
    `INSERT INTO connectors (id, title, plugin_id, transport, url, command, args, cwd, auth, key_fields, guidelines, tool_rules, enabled)
     VALUES (?, 'Tool', ?, 'stdio', NULL, '/bin/true', '[]', ?, 'none', '[]', '', '[]', 1)`,
  ).run(id, pluginId, cwd);
}

function count(db: DatabaseSync, table: "plugins" | "connectors"): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get();
  if (row === undefined || typeof row.n !== "number") throw new Error("count failed");
  return row.n;
}
