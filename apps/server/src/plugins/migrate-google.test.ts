import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { text, type Row } from "../db/rows.js";
import { readPluginRecord } from "./install.js";
import { migrateGoogleSplit } from "./migrate-google.js";

const NOW = "2026-01-02T03:04:05.000Z";
const HASH = "a".repeat(64);
const GMAIL_RULES = JSON.stringify([{ name: "gmail_search_messages", effect: "read", hidden: true }]);

const databases: DatabaseSync[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("google catalog split", () => {
  it("turns one google install into three apps and keeps connections", async () => {
    const db = open();
    const data = tempDir();
    writeFileSync(join(data, "plugins", "google", "plugin.json"), "{}\n");
    writeFileSync(join(data, "skills", "google-workspace", "SKILL.md"), "old\n");
    insertGoogle(db, "catalog");
    insertConnector(db, {
      id: "gmail",
      title: "Gmail",
      transport: "http",
      url: "https://old.example.com/mcp/gmail",
      command: null,
      args: null,
      auth: "oauth",
      keyFields: "[]",
      guidelines: "keep-gmail",
      toolRules: GMAIL_RULES,
      enabled: 1,
    });
    insertConnector(db, {
      id: "calendar",
      title: "Calendar",
      transport: "stdio",
      url: null,
      command: "/bin/true",
      args: "[]",
      auth: "key",
      keyFields: JSON.stringify([{ id: "token", label: "Token", where: "env", name: "API_TOKEN", secret: true }]),
      guidelines: "keep-calendar",
      toolRules: "[]",
      enabled: 0,
    });
    insertConnector(db, {
      id: "drive",
      title: "Drive",
      transport: "http",
      url: "https://old.example.com/mcp/drive",
      command: null,
      args: null,
      auth: "oauth",
      keyFields: "[]",
      guidelines: "keep-drive",
      toolRules: "[]",
      enabled: 1,
    });
    insertConnection(db, "gmail-primary", "gmail", "https://accounts.google.com");
    insertConnection(db, "calendar-primary", "calendar", "https://auth.example.com");
    db.prepare("UPDATE connections SET settings = ? WHERE id = 'gmail-primary'").run(
      JSON.stringify([{ field: "keep", value: "yes" }]),
    );
    db.prepare("UPDATE connections SET settings = ? WHERE id = 'calendar-primary'").run(
      JSON.stringify([{ field: "token", value: "synthetic" }]),
    );

    await migrateGoogleSplit(db, data, NOW);

    expect(readPluginRecord(db, "google")).toBeNull();
    expect(readPluginRecord(db, "gmail")?.source).toBe("catalog");
    expect(readPluginRecord(db, "google-calendar")?.source).toBe("catalog");
    expect(readPluginRecord(db, "google-drive")?.source).toBe("catalog");
    expect(connector(db, "gmail")).toMatchObject({
      plugin_id: "gmail",
      transport: "http",
      url: "https://gateway.invalid/mcp/gmail",
      auth: "oauth",
      key_fields: "[]",
      guidelines: "keep-gmail",
      tool_rules: GMAIL_RULES,
      enabled: 1,
      trust_read_only: 1,
    });
    expect(connector(db, "calendar")).toMatchObject({
      plugin_id: "google-calendar",
      transport: "http",
      url: "https://gateway.invalid/mcp/calendar",
      command: null,
      auth: "oauth",
      key_fields: "[]",
      guidelines: "keep-calendar",
      enabled: 0,
    });
    expect(connector(db, "drive").url).toBe("https://gateway.invalid/mcp/drive");
    expect(connection(db, "gmail-primary")).toEqual({
      state: "connected",
      issuer: "https://accounts.google.com",
      settings: JSON.stringify([{ field: "keep", value: "yes" }]),
    });
    expect(connection(db, "calendar-primary")).toEqual({ state: "needs_auth", issuer: null, settings: "[]" });
    expect(existsSync(join(data, "plugins", "gmail", "plugin.json"))).toBe(true);
    expect(existsSync(join(data, "skills", "gmail", "SKILL.md"))).toBe(true);
    expect(existsSync(join(data, "plugins", "google"))).toBe(false);
    expect(existsSync(join(data, "skills", "google-workspace"))).toBe(false);
    expect(auditCount(db)).toBe(1);

    await migrateGoogleSplit(db, data, NOW);
    expect(auditCount(db)).toBe(1);
    expect(count(db, "plugins")).toBe(3);
  });

  it("does not put back a connector the user already removed", async () => {
    const db = open();
    const data = tempDir();
    insertGoogle(db, "catalog");
    insertConnector(db, {
      id: "gmail",
      title: "Gmail",
      transport: "http",
      url: "https://old.example.com/mcp/gmail",
      command: null,
      args: null,
      auth: "oauth",
      keyFields: "[]",
      guidelines: "keep-gmail",
      toolRules: "[]",
      enabled: 1,
    });
    insertConnector(db, {
      id: "drive",
      title: "Drive",
      transport: "http",
      url: "https://old.example.com/mcp/drive",
      command: null,
      args: null,
      auth: "oauth",
      keyFields: "[]",
      guidelines: "keep-drive",
      toolRules: "[]",
      enabled: 1,
    });
    await migrateGoogleSplit(db, data, NOW);
    expect(readPluginRecord(db, "google-calendar")).toBeNull();
    expect(existsSync(join(data, "plugins", "google-calendar"))).toBe(false);
    expect(readPluginRecord(db, "gmail")).not.toBeNull();
    expect(readPluginRecord(db, "google-drive")).not.toBeNull();
    expect(
      db.prepare("SELECT 1 AS found FROM audit WHERE action = 'plugin.remove' AND target = 'google-calendar'").get(),
    ).toBeDefined();
  });

  it("leaves the Docs, Sheets, and Slides plugins alone", async () => {
    const db = open();
    const data = tempDir();
    insertGoogle(db, "catalog");
    insertConnector(db, {
      id: "gmail",
      title: "Gmail",
      transport: "http",
      url: "https://old.example.com/mcp/gmail",
      command: null,
      args: null,
      auth: "oauth",
      keyFields: "[]",
      guidelines: "keep-gmail",
      toolRules: "[]",
      enabled: 1,
    });
    const extras = [
      ["google-docs", "docs-mcp", "https://docsmcp.googleapis.com/mcp/v1self"],
      ["google-sheets", "sheets-mcp", "https://sheetsmcp.googleapis.com/mcp/v1self"],
      ["google-slides", "slides-mcp", "https://slidesmcp.googleapis.com/mcp/v1self"],
    ] as const;
    for (const [plugin, connectorId, url] of extras) {
      insertExtraPlugin(db, plugin, connectorId, url);
      mkdirSync(join(data, "plugins", plugin), { recursive: true });
      writeFileSync(join(data, "plugins", plugin, "plugin.json"), "{}\n");
    }
    await migrateGoogleSplit(db, data, NOW);
    expect(readPluginRecord(db, "google")).toBeNull();
    expect(readPluginRecord(db, "gmail")?.source).toBe("catalog");
    expect(count(db, "plugins")).toBe(4);
    for (const [plugin, connectorId, url] of extras) {
      expect(readPluginRecord(db, plugin)).toMatchObject({ id: plugin, version: "1.0.0", source: "catalog" });
      expect(connector(db, connectorId)).toMatchObject({ plugin_id: plugin, url, auth: "oauth" });
      expect(existsSync(join(data, "plugins", plugin, "plugin.json"))).toBe(true);
    }
  });

  it("leaves a folder plugin named google alone", async () => {
    const db = open();
    const data = tempDir();
    insertGoogle(db, "folder");
    insertConnector(db, {
      id: "gmail",
      title: "Gmail",
      transport: "http",
      url: "https://old.example.com/mcp/gmail",
      command: null,
      args: null,
      auth: "oauth",
      keyFields: "[]",
      guidelines: "keep-gmail",
      toolRules: "[]",
      enabled: 1,
    });
    await migrateGoogleSplit(db, data, NOW);
    expect(readPluginRecord(db, "google")?.source).toBe("folder");
    expect(readPluginRecord(db, "gmail")).toBeNull();
    expect(connector(db, "gmail").url).toBe("https://old.example.com/mcp/gmail");
    expect(auditCount(db)).toBe(0);
  });

  it("does nothing when google is not installed", async () => {
    const db = open();
    await migrateGoogleSplit(db, tempDir(), NOW);
    expect(count(db, "plugins")).toBe(0);
    expect(auditCount(db)).toBe(0);
  });

  it("drops a key secret only when the store is unlocked", async () => {
    const unlocked = open();
    const unlockedData = tempDir();
    insertGoogle(unlocked, "catalog");
    insertKeyGmail(unlocked);
    insertConnection(unlocked, "gmail-primary", "gmail", "https://auth.example.com");
    unlocked.prepare("UPDATE connections SET state = 'disabled', settings = ? WHERE id = 'gmail-primary'").run(
      JSON.stringify([{ field: "token", value: "synthetic" }]),
    );
    const openStore = fakeSecrets(false);
    await openStore.put("connection/gmail-primary", "key-blob");
    await migrateGoogleSplit(unlocked, unlockedData, NOW, "local", openStore);
    expect(connection(unlocked, "gmail-primary")).toEqual({ state: "disabled", issuer: null, settings: "[]" });
    expect(await openStore.get("connection/gmail-primary")).toBeNull();

    const locked = open();
    const lockedData = tempDir();
    insertGoogle(locked, "catalog");
    insertKeyGmail(locked);
    insertConnection(locked, "gmail-primary", "gmail", null);
    const closedStore = fakeSecrets(true);
    await closedStore.put("connection/gmail-primary", "key-blob");
    await migrateGoogleSplit(locked, lockedData, NOW, "local", closedStore);
    expect(connection(locked, "gmail-primary").state).toBe("needs_auth");
    expect(await closedStore.get("connection/gmail-primary")).toBe("key-blob");
  });
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-google-split-"));
  directories.push(dir);
  mkdirSync(join(dir, "plugins", "google"), { recursive: true });
  mkdirSync(join(dir, "skills", "google-workspace"), { recursive: true });
  return dir;
}

function insertGoogle(db: DatabaseSync, source: "catalog" | "folder"): void {
  db.prepare(
    `INSERT INTO plugins (id, version, title, source, manifest_hash, installed_at, skills)
     VALUES ('google', '1.0.0', 'Google', ?, ?, ?, '["google-workspace"]')`,
  ).run(source, HASH, NOW);
}

function insertExtraPlugin(db: DatabaseSync, id: string, connectorId: string, url: string): void {
  db.prepare(
    `INSERT INTO plugins (id, version, title, source, manifest_hash, installed_at, skills)
     VALUES (?, '1.0.0', ?, 'catalog', ?, ?, ?)`,
  ).run(id, id, HASH, NOW, JSON.stringify([id]));
  db.prepare(
    `INSERT INTO connectors (
      id, title, plugin_id, transport, url, command, args, cwd, auth,
      key_fields, guidelines, tool_rules, trust_read_only, default_connection_id, enabled
    ) VALUES (?, ?, ?, 'http', ?, NULL, NULL, NULL, 'oauth', '[]', '', '[]', 1, NULL, 1)`,
  ).run(connectorId, id, id, url);
}

function insertConnector(
  db: DatabaseSync,
  row: {
    readonly id: string;
    readonly title: string;
    readonly transport: "http" | "stdio";
    readonly url: string | null;
    readonly command: string | null;
    readonly args: string | null;
    readonly auth: string;
    readonly keyFields: string;
    readonly guidelines: string;
    readonly toolRules: string;
    readonly enabled: number;
  },
): void {
  db.prepare(
    `INSERT INTO connectors (
      id, title, plugin_id, transport, url, command, args, cwd, auth,
      key_fields, guidelines, tool_rules, trust_read_only, default_connection_id, enabled
    ) VALUES (?, ?, 'google', ?, ?, ?, ?, NULL, ?, ?, ?, ?, 1, NULL, ?)`,
  ).run(
    row.id,
    row.title,
    row.transport,
    row.url,
    row.command,
    row.args,
    row.auth,
    row.keyFields,
    row.guidelines,
    row.toolRules,
    row.enabled,
  );
}

function insertConnection(db: DatabaseSync, id: string, connectorId: string, issuer: string | null): void {
  db.prepare(
    `INSERT INTO connections (
      id, connector_id, label, state, detail, issuer, client_id, granted_scopes,
      settings, notes, tools, tools_fetched_at, last_error, created_at
    ) VALUES (?, ?, 'primary', 'connected', NULL, ?, NULL, '[]', '[]', '', '[]', NULL, NULL, ?)`,
  ).run(id, connectorId, issuer, NOW);
}

function connector(db: DatabaseSync, id: string): Row {
  const row = db.prepare("SELECT * FROM connectors WHERE id = ?").get(id);
  if (row === undefined) throw new Error(`missing connector ${id}`);
  return row;
}

function connection(
  db: DatabaseSync,
  id: string,
): { readonly state: string; readonly issuer: string | null; readonly settings: string } {
  const row = db.prepare("SELECT state, issuer, settings FROM connections WHERE id = ?").get(id);
  if (row === undefined) throw new Error(`missing connection ${id}`);
  return {
    state: text(row, "state"),
    issuer: row.issuer === null ? null : text(row, "issuer"),
    settings: text(row, "settings"),
  };
}

function insertKeyGmail(db: DatabaseSync): void {
  insertConnector(db, {
    id: "gmail",
    title: "Gmail",
    transport: "stdio",
    url: null,
    command: "/bin/true",
    args: "[]",
    auth: "key",
    keyFields: JSON.stringify([{ id: "token", label: "Token", where: "env", name: "API_TOKEN", secret: true }]),
    guidelines: "keep-gmail",
    toolRules: "[]",
    enabled: 1,
  });
}

function fakeSecrets(locked: boolean): {
  locked(): boolean;
  put(id: string, value: string): Promise<void>;
  get(id: string): Promise<string | null>;
  delete(id: string): Promise<void>;
} {
  const values = new Map<string, string>();
  return {
    locked: () => locked,
    put(id, value) {
      values.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(values.get(id) ?? null),
    delete(id) {
      values.delete(id);
      return Promise.resolve();
    },
  };
}

function count(db: DatabaseSync, table: "plugins"): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get();
  const value = row?.n;
  if (typeof value !== "number") throw new Error("count failed");
  return value;
}

function auditCount(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM audit WHERE action = 'plugin.update' AND target = 'google'")
    .get();
  const value = row?.n;
  if (typeof value !== "number") throw new Error("count failed");
  return value;
}
