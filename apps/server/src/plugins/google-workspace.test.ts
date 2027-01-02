import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { GOOGLE_MCP_CONNECTORS } from "@chaeyn/classify-protocol";
import { googleScopes } from "@chaeyn/classify-sign-in";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listConnectors } from "../connectors/connectors.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { loadCatalog, shippedCatalogRoot } from "./catalog.js";
import { installPlugin, readPluginRecord } from "./install.js";
import { readPlugin } from "./read.js";
import { seedGooglePlugins } from "./seed-google.js";

const NOW = "2026-01-02T03:04:05.000Z";
const ACTOR = "local";

const PRODUCTS = [
  {
    plugin: "gmail",
    connector: "gmail-mcp",
    product: "gmail",
    url: "https://gmailmcp.googleapis.com/mcp/v1self",
    scopes: [
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
      "https://www.googleapis.com/auth/gmail.modify",
    ],
  },
  {
    plugin: "google-calendar",
    connector: "calendar-mcp",
    product: "calendar",
    url: "https://calendarmcp.googleapis.com/mcp/v1self",
    scopes: [
      "openid",
      "email",
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
      "https://www.googleapis.com/auth/calendar.events.freebusy",
      "https://www.googleapis.com/auth/calendar.events.readonly",
      "https://www.googleapis.com/auth/calendar.events",
    ],
  },
  {
    plugin: "google-drive",
    connector: "drive-mcp",
    product: "drive",
    url: "https://drivemcp.googleapis.com/mcp/v1",
    scopes: [
      "openid",
      "email",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.file",
    ],
  },
  {
    plugin: "google-docs",
    connector: "docs-mcp",
    product: "docs",
    url: "https://docsmcp.googleapis.com/mcp/v1self",
    scopes: [
      "openid",
      "email",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/documents.readonly",
      "https://www.googleapis.com/auth/documents",
    ],
  },
  {
    plugin: "google-sheets",
    connector: "sheets-mcp",
    product: "sheets",
    url: "https://sheetsmcp.googleapis.com/mcp/v1self",
    scopes: [
      "openid",
      "email",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/spreadsheets.readonly",
      "https://www.googleapis.com/auth/spreadsheets",
    ],
  },
  {
    plugin: "google-slides",
    connector: "slides-mcp",
    product: "slides",
    url: "https://slidesmcp.googleapis.com/mcp/v1self",
    scopes: [
      "openid",
      "email",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/presentations.readonly",
      "https://www.googleapis.com/auth/presentations",
    ],
  },
] as const;

const databases: DatabaseSync[] = [];
const directories: string[] = [];

beforeEach(() => {
  vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("Google Workspace MCP catalog", () => {
  it("lists all six official connectors with OAuth, no key fields, and matching skills", () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const catalog = loadCatalog(root);
    expect([...GOOGLE_MCP_CONNECTORS].sort()).toEqual(PRODUCTS.map((item) => item.connector).sort());
    for (const item of PRODUCTS) {
      expect(googleScopes(item.product), item.product).toEqual([...item.scopes]);
      const entry = catalog.find((candidate) => candidate.id === item.plugin);
      if (entry === undefined) throw new Error(`missing catalog entry ${item.plugin}`);
      const manifest = readPlugin(entry.dir);
      const connector = manifest.connectors.find((candidate) => candidate.id === item.connector);
      if (connector === undefined || connector.transport !== "http") throw new Error(`missing connector ${item.connector}`);
      expect(connector.url, item.plugin).toBe(item.url);
      expect(connector.auth, item.plugin).toBe("oauth");
      expect(connector.keyFields, item.plugin).toEqual([]);
      expect(connector.toolRules.length, item.plugin).toBeGreaterThan(0);
      const skill = readFileSync(join(entry.dir, "skills", item.plugin, "SKILL.md"), "utf8");
      expect(skill, item.plugin).toContain(item.url);
      expect(skill, item.plugin).toContain("one click through Classify's Google client");
      expect(skill, item.plugin).toContain("Use my own Google client");
      expect(skill, item.plugin).toContain("file");
      expect(skill, item.plugin).toContain("path");
      expect(skill, item.plugin).not.toContain("cannot show yet");
      expect(skill, item.plugin).not.toContain("switch is off");
      expect(skill, item.plugin).toContain("`needs_client`");
      expect(skill, item.plugin).toContain("deployment issue");
      expect(skill, item.plugin).toContain("Do not ask the person for Google OAuth client credentials");
      expect(skill, item.plugin).toContain("Never ask the person for a client ID or client secret");
      expect(skill, item.plugin).toContain("do not retry it through another connector or endpoint");
      expect(skill, item.plugin).not.toContain("use the gateway");
      if (item.product === "gmail" || item.product === "calendar" || item.product === "drive") {
        expect(skill, item.plugin).toContain(`including the gateway \`${item.product}\` connector`);
      }
    }
    const drive = readFileSync(join(root, "google-drive", "skills", "google-drive", "SKILL.md"), "utf8");
    expect(drive).not.toContain("/mcp/v1self");
  });

  it("installs all six plugins as OAuth connectors with no connections", () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    expect(loadCatalog(root).map((entry) => entry.id)).toEqual(expect.arrayContaining(PRODUCTS.map((item) => item.plugin)));
    const db = open();
    const data = tempDir();
    for (const item of PRODUCTS) {
      installPlugin(db, data, { key: `k-${item.plugin}`, catalog: item.plugin }, NOW, ACTOR);
      expect(readPluginRecord(db, item.plugin)?.source, item.plugin).toBe("catalog");
      expect(existsSync(join(data, "skills", item.plugin, "SKILL.md")), item.plugin).toBe(true);
    }
    const connectors = listConnectors(db).connectors;
    for (const item of PRODUCTS) {
      const connector = connectors.find((candidate) => candidate.id === item.connector);
      if (connector === undefined) throw new Error(`missing connector ${item.connector}`);
      expect(connector.auth, item.plugin).toBe("oauth");
      expect(connector.keyFields, item.plugin).toEqual([]);
      expect(connector.enabled, item.plugin).toBe(true);
      expect(connector.target, item.plugin).toEqual({ transport: "http", url: item.url });
      expect(connector.toolRules.length, item.plugin).toBeGreaterThan(0);
      expect(connector.plugin, item.plugin).toBe(item.plugin);
    }
    expect(count(db, "connections")).toBe(0);
  });
});

describe("Google MCP plugin seed", () => {
  it("installs all six plugins once without creating accounts", () => {
    const db = open();
    const data = tempDir();
    seedGooglePlugins(db, data, NOW);
    for (const item of PRODUCTS) {
      expect(readPluginRecord(db, item.plugin)?.source, item.plugin).toBe("catalog");
      expect(existsSync(join(data, "skills", item.plugin, "SKILL.md")), item.plugin).toBe(true);
    }
    const connectors = listConnectors(db).connectors.map((connector) => connector.id);
    expect(connectors).toEqual([
      "calendar",
      "calendar-mcp",
      "docs-mcp",
      "drive",
      "drive-mcp",
      "gmail",
      "gmail-mcp",
      "sheets-mcp",
      "slides-mcp",
    ]);
    expect(count(db, "connections")).toBe(0);
    expect(auditCount(db, "plugin.install")).toBe(6);
    seedGooglePlugins(db, data, NOW);
    expect(auditCount(db, "plugin.install")).toBe(6);
    expect(count(db, "connections")).toBe(0);
  });

  it("waits while the Google MCP switch is off and installs once it is on", () => {
    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "0");
    const db = open();
    const data = tempDir();
    seedGooglePlugins(db, data, NOW);
    for (const item of PRODUCTS) expect(readPluginRecord(db, item.plugin), item.plugin).toBeNull();
    expect(count(db, "connectors")).toBe(0);
    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
    seedGooglePlugins(db, data, NOW);
    for (const item of PRODUCTS) expect(readPluginRecord(db, item.plugin), item.plugin).not.toBeNull();
    expect(count(db, "connectors")).toBe(9);
  });

  it("does not put back a plugin the person removed", () => {
    const db = open();
    const data = tempDir();
    for (const id of ["google-drive", "google-sheets"]) {
      db.prepare("INSERT INTO audit (time, actor, action, target) VALUES (?, ?, 'plugin.remove', ?)").run(
        NOW,
        ACTOR,
        id,
      );
    }
    seedGooglePlugins(db, data, NOW);
    expect(readPluginRecord(db, "gmail")).not.toBeNull();
    expect(readPluginRecord(db, "google-calendar")).not.toBeNull();
    expect(readPluginRecord(db, "google-docs")).not.toBeNull();
    expect(readPluginRecord(db, "google-drive")).toBeNull();
    expect(readPluginRecord(db, "google-sheets")).toBeNull();
    expect(readPluginRecord(db, "google-slides")).not.toBeNull();
    expect(listConnectors(db).connectors.map((connector) => connector.id)).toEqual([
      "calendar",
      "calendar-mcp",
      "docs-mcp",
      "gmail",
      "gmail-mcp",
      "slides-mcp",
    ]);
  });

  it("keeps an installed disabled plugin and its legacy account", () => {
    const db = open();
    const data = tempDir();
    installPlugin(db, data, { key: "legacy-gmail", catalog: "gmail" }, NOW, ACTOR);
    db.prepare("UPDATE connectors SET enabled = 0 WHERE id = 'gmail'").run();
    db.prepare(
      `INSERT INTO connections (
        id, connector_id, label, state, detail, issuer, client_id, granted_scopes, settings, notes,
        tools, tools_fetched_at, last_error, created_at, account
      ) VALUES ('gmail-legacy', 'gmail', 'legacy', 'connected', NULL, 'https://google.maru.chaeyn.com',
                'client-1', '[]', '[]', 'keep', '[]', NULL, NULL, ?, 'legacy@example.com')`,
    ).run(NOW);
    seedGooglePlugins(db, data, NOW);
    for (const item of PRODUCTS) expect(readPluginRecord(db, item.plugin), item.plugin).not.toBeNull();
    expect(listed(db, "gmail").enabled).toBe(false);
    expect(listed(db, "gmail").connections).toHaveLength(1);
    expect(listed(db, "gmail").connections[0]).toMatchObject({
      id: "gmail-legacy",
      label: "legacy",
      state: "connected",
      notes: "keep",
    });
    expect(count(db, "connections")).toBe(1);
    expect(auditCount(db, "plugin.install")).toBe(6);
  });

  it("skips a plugin whose name is taken and installs the rest", () => {
    const db = open();
    const data = tempDir();
    mkdirSync(join(data, "skills", "google-slides"), { recursive: true });
    writeFileSync(join(data, "skills", "google-slides", "SKILL.md"), "---\ndescription: Kept.\n---\n");
    const logs: string[] = [];
    seedGooglePlugins(db, data, NOW, (message) => logs.push(message));
    for (const item of PRODUCTS) {
      const record = readPluginRecord(db, item.plugin);
      if (item.plugin === "google-slides") expect(record, item.plugin).toBeNull();
      else expect(record, item.plugin).not.toBeNull();
    }
    expect(logs).toEqual(["google-slides: skill google-slides is already installed"]);
    rmSync(join(data, "skills", "google-slides"), { recursive: true, force: true });
    seedGooglePlugins(db, data, NOW, (message) => logs.push(message));
    expect(readPluginRecord(db, "google-slides")).not.toBeNull();
    expect(auditCount(db, "plugin.install")).toBe(6);
    expect(logs).toEqual(["google-slides: skill google-slides is already installed"]);
  });

  it("logs a transient failure without throwing and retries on the next start", () => {
    const db = open();
    const data = tempDir();
    writeFileSync(join(data, "plugins"), "blocked\n");
    const logs: string[] = [];
    expect(() => {
      seedGooglePlugins(db, data, NOW, (message) => logs.push(message));
    }).not.toThrow();
    for (const item of PRODUCTS) expect(readPluginRecord(db, item.plugin), item.plugin).toBeNull();
    expect(count(db, "connectors")).toBe(0);
    expect(logs).toHaveLength(6);
    rmSync(join(data, "plugins"), { force: true });
    const retry: string[] = [];
    seedGooglePlugins(db, data, NOW, (message) => retry.push(message));
    for (const item of PRODUCTS) expect(readPluginRecord(db, item.plugin), item.plugin).not.toBeNull();
    expect(count(db, "connectors")).toBe(9);
    expect(retry).toEqual([]);
  });
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-google-mcp-"));
  directories.push(dir);
  return dir;
}

function count(db: DatabaseSync, table: "connections" | "connectors"): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get();
  const value = row?.n;
  if (typeof value !== "number") throw new Error("count failed");
  return value;
}

function auditCount(db: DatabaseSync, action: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM audit WHERE action = ?").get(action);
  const value = row?.n;
  if (typeof value !== "number") throw new Error("count failed");
  return value;
}

function listed(db: DatabaseSync, id: string) {
  const connector = listConnectors(db).connectors.find((item) => item.id === id);
  if (connector === undefined) throw new Error(`missing connector ${id}`);
  return connector;
}
