import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addConnection, listConnectors } from "../connectors/connectors.js";
import { encodeOAuthSeal, oauthResource } from "../connectors/oauth.js";
import { run } from "../cli/run.js";
import type { McpClient } from "../connectors/connectors.js";
import { inspectConnectorCall } from "../tools/connector.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { text } from "../db/rows.js";
import { dataPaths } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { SecretStore } from "../secrets/store.js";
import { shippedCatalogRoot } from "./catalog.js";
import { installPlugin, removePlugin } from "./install.js";
import { updateInstalledCatalogPlugins } from "./update.js";

const NOW = "2026-01-02T03:04:05.000Z";
const ACTOR = "local";
const KEY = "k-plugin-update";
const CANARY = "synthetic-key-do-not-log-0123456789";
const GMAIL = "https://google.maru.chaeyn.com/mcp/gmail";
const GMAIL_MCP = "https://gmailmcp.googleapis.com/mcp/v1self";
const CALENDAR_MCP = "https://calendarmcp.googleapis.com/mcp/v1self";
const DRIVE_MCP = "https://drivemcp.googleapis.com/mcp/v1";

const databases: DatabaseSync[] = [];
const directories: string[] = [];
const daemons: RunningDaemon[] = [];

beforeEach(() => {
  vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const daemon of daemons.splice(0)) await daemon.close();
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
  removeTempDirs();
});

describe("catalog plugin update", () => {
  it("splits an old key Google install into three apps when the daemon starts", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const source = join(home, "old-google");
    writePluginDir(source, oldGoogle());
    const notesSource = join(home, "notes-plugin");
    writePluginDir(notesSource, {
      id: "notes",
      version: "0.9.0",
      title: "Notes",
      connectors: [{ id: "notes", title: "Notes", auth: "none", url: "https://example.com/notes" }],
    });
    const shipped = shippedCatalogRoot();
    if (shipped === null) throw new Error("shipped catalog missing");
    const db = openDatabase(dataPaths(dataDir).databasePath);
    let calendarRules: ReturnType<typeof listed>["toolRules"] = [];
    try {
      migrate(db);
      installPlugin(db, dataDir, { key: KEY, folder: source }, NOW, ACTOR);
      markCatalog(db, "google");
      expect(listed(db, "gmail").auth).toBe("key");
      expect(listed(db, "gmail").target).toMatchObject({ transport: "stdio", command: "node", args: ["server/google.mjs", "gmail"] });
      db.prepare("UPDATE connectors SET trust_read_only = 1, guidelines = ? WHERE plugin_id = 'google'").run("Custom guideline.");
      db.prepare("UPDATE connectors SET enabled = 0 WHERE id = 'gmail'").run();
      const fields = [
        { field: "client-id", value: "synthetic-client" },
        { field: "client-secret", value: "synthetic-secret" },
        { field: "refresh-token", value: "synthetic-refresh" },
      ];
      const secrets = memorySecrets();
      await addConnection(db, secrets, { id: "gmail-home", connector: "gmail", label: "home", fields }, NOW);
      await addConnection(db, secrets, { id: "gmail-off", connector: "gmail", label: "off", fields }, NOW);
      db.prepare("UPDATE connections SET state = 'connected', notes = 'kept note' WHERE id = 'gmail-home'").run();
      db.prepare("UPDATE connections SET state = 'disabled', notes = 'left off' WHERE id = 'gmail-off'").run();
      expect(connection(db, "gmail-home").settings).toEqual([{ field: "client-id", value: "synthetic-client" }]);
      calendarRules = listed(db, "calendar").toolRules;
      expect(calendarRules.map((rule) => rule.name)).toEqual([
        "calendar_create_event",
        "calendar_delete_event",
        "calendar_list_events",
      ]);
      installPlugin(db, dataDir, { key: "k-slack", folder: join(shipped, "slack") }, NOW, ACTOR);
      writeFileSync(join(dataDir, "plugins", "slack", "user-marker.txt"), "kept\n");
      writeFileSync(join(dataDir, "skills", "slack", "SKILL.md"), `${readFileSync(join(dataDir, "skills", "slack", "SKILL.md"), "utf8")}user kept\n`);
      installPlugin(db, dataDir, { key: "k-notion", catalog: "notion" }, NOW, ACTOR);
      await removePlugin(db, memorySecrets(), dataDir, "notion", NOW, ACTOR);
      installPlugin(db, dataDir, { key: "k-notes", folder: notesSource }, NOW, ACTOR);
      writeFileSync(join(dataDir, "plugins", "notes", "user-marker.txt"), "kept\n");
      db.exec("PRAGMA wal_checkpoint(FULL)");
    } finally {
      db.close();
    }

    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    daemons.push(daemon);
    expect(daemon.secrets.locked()).toBe(true);
    const env = { MARU_HOME: dataDir };
    const listedPlugins = await run(["plugin", "ls"], { env, home });
    expect(listedPlugins.exitCode).toBe(0);
    const lines = listedPlugins.stdout.split("\n");
    expect(lines).toContain("gmail  Gmail  Mail.  installed 1.1.6  shipped 1.1.6");
    expect(lines).toContain("google-calendar  Google Calendar  Calendar.  installed 1.1.5  shipped 1.1.5");
    expect(lines).toContain("google-drive  Google Drive  Files.  installed 1.3.2  shipped 1.3.2");
    expect(lines).not.toContain("google  Google  Mail, calendar, and files.  installed 1.1.0  shipped 1.1.0");
    expect(lines).toContain("slack  Slack  Team chat.  installed 1.0.1  shipped 1.0.1");
    expect(lines).toContain("notion  Notion  Notes and docs.  shipped 1.0.1");
    expect(lines).toContain("cloudflare  Cloudflare  Infrastructure.  shipped 1.1.1");
    expect(lines).toContain("notes  Notes  Notes  installed 0.9.0");
    expect(await run(["plugin", "search", "google"], { env, home })).toMatchObject({
      exitCode: 0,
      stdout: [
        "google-calendar  Google Calendar  Calendar.  installed",
        "google-docs  Google Docs  Documents.  installed",
        "google-drive  Google Drive  Files.  installed",
        "google-sheets  Google Sheets  Spreadsheets.  installed",
        "google-slides  Google Slides  Presentations.  installed",
        "",
      ].join("\n"),
    });
    await daemon.close();
    daemons.pop();

    const after = openDatabase(dataPaths(dataDir).databasePath);
    try {
      expectGateway(after);
      expect(listed(after, "gmail").plugin).toBe("gmail");
      expect(listed(after, "calendar").plugin).toBe("google-calendar");
      expect(listed(after, "drive").plugin).toBe("google-drive");
      expect(listed(after, "gmail").enabled).toBe(false);
      expect(listed(after, "calendar").enabled).toBe(true);
      expect(listed(after, "drive").enabled).toBe(true);
      expect(listed(after, "gmail").trustReadOnly).toBe(true);
      expect(listed(after, "gmail").guidelines).toBe("Custom guideline.");
      expect(listed(after, "calendar").guidelines).toBe("Custom guideline.");
      expect(listed(after, "calendar").toolRules).toEqual(calendarRules);
      expect(listed(after, "gmail").defaultConnection).toBe("gmail-home");
      expect(connection(after, "gmail-home")).toMatchObject({ state: "needs_auth", notes: "kept note", settings: [] });
      expect(connection(after, "gmail-off")).toMatchObject({ state: "disabled", notes: "left off", settings: [] });
      expect(pluginRow(after, "gmail")).toEqual({ version: "1.1.6", source: "catalog", installedAt: NOW });
      expect(pluginRow(after, "google-calendar")).toEqual({ version: "1.1.5", source: "catalog", installedAt: NOW });
      expect(pluginRow(after, "google-drive")).toEqual({ version: "1.3.2", source: "catalog", installedAt: NOW });
      for (const [id, connector, url] of [
        ["google-docs", "docs-mcp", "https://docsmcp.googleapis.com/mcp/v1self"],
        ["google-sheets", "sheets-mcp", "https://sheetsmcp.googleapis.com/mcp/v1self"],
        ["google-slides", "slides-mcp", "https://slidesmcp.googleapis.com/mcp/v1self"],
      ] as const) {
        expect(pluginRow(after, id), id).toMatchObject({ version: "1.0.3", source: "catalog" });
        expect(listed(after, connector), id).toMatchObject({ plugin: id, auth: "oauth", connections: [] });
        expect(listed(after, connector).target, id).toEqual({ transport: "http", url });
        expect(existsSync(join(dataDir, "plugins", id, "plugin.json")), id).toBe(true);
        expect(existsSync(join(dataDir, "skills", id, "SKILL.md")), id).toBe(true);
      }
      expect(countSql(after, "SELECT count(*) AS n FROM plugins WHERE id = 'google'")).toBe(0);
      expect(existsSync(join(dataDir, "plugins", "google"))).toBe(false);
      expect(existsSync(join(dataDir, "skills", "google-workspace"))).toBe(false);
      expect(readFileSync(join(dataDir, "plugins", "gmail", "plugin.json"), "utf8")).toContain("\"version\": \"1.1.6\"");
      expect(readFileSync(join(dataDir, "skills", "gmail", "SKILL.md"), "utf8")).toContain("gateway");
      expect(listed(after, "gmail-mcp")).toMatchObject({ plugin: "gmail", connections: [] });
      expect(listed(after, "gmail-mcp").target).toEqual({ transport: "http", url: GMAIL_MCP });
      expect(existsSync(join(dataDir, "plugins", "gmail", "server", "google.mjs"))).toBe(false);
      expect(existsSync(join(dataDir, "plugins", "google-calendar", "plugin.json"))).toBe(true);
      expect(existsSync(join(dataDir, "plugins", "google-drive", "plugin.json"))).toBe(true);
      expect(pluginRow(after, "slack")).toEqual({ version: "1.0.1", source: "folder", installedAt: NOW });
      expect(readFileSync(join(dataDir, "plugins", "slack", "user-marker.txt"), "utf8")).toBe("kept\n");
      expect(readFileSync(join(dataDir, "skills", "slack", "SKILL.md"), "utf8")).toContain("user kept\n");
      expect(pluginRow(after, "notes")).toEqual({ version: "0.9.0", source: "folder", installedAt: NOW });
      expect(readFileSync(join(dataDir, "plugins", "notes", "user-marker.txt"), "utf8")).toBe("kept\n");
      expect(countSql(after, "SELECT count(*) AS n FROM plugins WHERE id = 'notion'")).toBe(0);
      expect(countSql(after, "SELECT count(*) AS n FROM connectors WHERE plugin_id = 'notion'")).toBe(0);
      expect(existsSync(join(dataDir, "plugins", "notion"))).toBe(false);
      expect(countSql(after, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(1);
      expect(countSql(after, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update' AND target = 'google'")).toBe(1);
    } finally {
      after.close();
    }

    const second = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    daemons.push(second);
    await second.close();
    daemons.pop();
    const reread = openDatabase(dataPaths(dataDir).databasePath);
    try {
      expect(countSql(reread, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(1);
      expectGateway(reread);
    } finally {
      reread.close();
    }
  }, 60_000);

  it("does not restore a Google connector removed before the old plugin split", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const source = join(home, "old-google");
    const spec = oldGoogle();
    writePluginDir(source, { ...spec, connectors: spec.connectors.filter((item) => item.id !== "calendar") });
    const db = openDatabase(dataPaths(dataDir).databasePath);
    try {
      migrate(db);
      installPlugin(db, dataDir, { key: KEY, folder: source }, NOW, ACTOR);
      markCatalog(db, "google");
      db.exec("PRAGMA wal_checkpoint(FULL)");
    } finally {
      db.close();
    }
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    daemons.push(daemon);
    await daemon.close();
    daemons.pop();
    const after = openDatabase(dataPaths(dataDir).databasePath);
    try {
      expect(pluginRow(after, "gmail").version).toBe("1.1.6");
      expect(pluginRow(after, "google-drive").version).toBe("1.3.2");
      expect(pluginRow(after, "google-docs").version).toBe("1.0.3");
      expect(pluginRow(after, "google-sheets").version).toBe("1.0.3");
      expect(pluginRow(after, "google-slides").version).toBe("1.0.3");
      expect(countSql(after, "SELECT count(*) AS n FROM plugins WHERE id = 'google-calendar'")).toBe(0);
      expect(countSql(after, "SELECT count(*) AS n FROM connectors WHERE id IN ('calendar', 'calendar-mcp')")).toBe(0);
    } finally {
      after.close();
    }
  }, 60_000);

  it("installs all six Google plugins on a clean profile when the daemon starts", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    daemons.push(daemon);
    await daemon.close();
    daemons.pop();
    const after = openDatabase(dataPaths(dataDir).databasePath);
    try {
      for (const [id, version] of [
        ["gmail", "1.1.6"],
        ["google-calendar", "1.1.5"],
        ["google-drive", "1.3.2"],
        ["google-docs", "1.0.3"],
        ["google-sheets", "1.0.3"],
        ["google-slides", "1.0.3"],
      ] as const) {
        expect(pluginRow(after, id), id).toMatchObject({ version, source: "catalog" });
      }
      expect(listConnectors(after).connectors.map((item) => item.id)).toEqual([
        "calendar",
        "calendar-mcp",
        "desktop",
        "docs-mcp",
        "documents",
        "drive",
        "drive-mcp",
        "gmail",
        "gmail-mcp",
        "sheets-mcp",
        "slides-mcp",
      ]);
      for (const id of [
        "calendar",
        "calendar-mcp",
        "docs-mcp",
        "drive",
        "drive-mcp",
        "gmail",
        "gmail-mcp",
        "sheets-mcp",
        "slides-mcp",
      ]) {
        expect(listed(after, id).connections, id).toEqual([]);
      }
      expect(listed(after, "gmail-mcp")).toMatchObject({ plugin: "gmail", auth: "oauth" });
      expect(listed(after, "drive-mcp")).toMatchObject({ plugin: "google-drive", auth: "oauth" });
      expect(listed(after, "slides-mcp")).toMatchObject({ plugin: "google-slides", auth: "oauth" });
    } finally {
      after.close();
    }
  }, 60_000);

  it("adds missing Google plugins on an upgraded profile and keeps removals, disabled connectors, and legacy accounts", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const source = join(home, "old-gmail");
    writePluginDir(source, {
      id: "gmail",
      version: "1.0.0",
      title: "Gmail",
      connectors: [{ id: "gmail", title: "Gmail", auth: "oauth", url: GMAIL }],
    });
    const db = openDatabase(dataPaths(dataDir).databasePath);
    try {
      migrate(db);
      installPlugin(db, dataDir, { key: KEY, folder: source }, NOW, ACTOR);
      markCatalog(db, "gmail");
      db.prepare("UPDATE connectors SET enabled = 0 WHERE id = 'gmail'").run();
      insertConnection(db, "gmail-home", "gmail", "connected", "https://google.maru.chaeyn.com", "client-1");
      db.prepare("INSERT INTO audit (time, actor, action, target) VALUES (?, ?, 'plugin.remove', ?)").run(
        NOW,
        ACTOR,
        "google-sheets",
      );
      db.exec("PRAGMA wal_checkpoint(FULL)");
    } finally {
      db.close();
    }
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    daemons.push(daemon);
    await daemon.close();
    daemons.pop();
    const after = openDatabase(dataPaths(dataDir).databasePath);
    try {
      for (const [id, version] of [
        ["gmail", "1.1.6"],
        ["google-calendar", "1.1.5"],
        ["google-drive", "1.3.2"],
        ["google-docs", "1.0.3"],
        ["google-slides", "1.0.3"],
      ] as const) {
        expect(pluginRow(after, id), id).toMatchObject({ version, source: "catalog" });
      }
      expect(countSql(after, "SELECT count(*) AS n FROM plugins WHERE id = 'google-sheets'")).toBe(0);
      expect(listConnectors(after).connectors.map((item) => item.id)).toEqual([
        "calendar",
        "calendar-mcp",
        "desktop",
        "docs-mcp",
        "documents",
        "drive",
        "drive-mcp",
        "gmail",
        "gmail-mcp",
        "slides-mcp",
      ]);
      expect(listed(after, "gmail").enabled).toBe(false);
      expect(listed(after, "gmail-mcp")).toMatchObject({ plugin: "gmail", connections: [] });
      for (const id of ["calendar", "calendar-mcp", "docs-mcp", "drive", "drive-mcp", "gmail-mcp", "slides-mcp"]) {
        expect(listed(after, id).connections, id).toEqual([]);
      }
      expect(connection(after, "gmail-home")).toMatchObject({
        state: "connected",
        issuer: "https://google.maru.chaeyn.com",
        notes: "kept note",
      });
    } finally {
      after.close();
    }
  }, 60_000);

  it("replaces a key sign-in with oauth and keeps rules, notes, and a disabled connection", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old");
    writePluginDir(oldDir, box({ version: "1.0.0", auth: "key", command: "node", args: ["bridge.mjs"], fields: keyFields() }));
    installCopied(world.db, world.data, oldDir, "box", "catalog");
    world.db.prepare("UPDATE connectors SET enabled = 0, trust_read_only = 1, guidelines = ?, tool_rules = ? WHERE id = 'mail'").run(
      "keep me",
      JSON.stringify([
        { name: "keep_tool", effect: "write" },
        { name: "list_items", effect: "read" },
      ]),
    );
    await addConnection(world.db, secrets, { id: "box-home", connector: "mail", label: "home", fields: keyValues() }, NOW);
    await addConnection(world.db, secrets, { id: "box-off", connector: "mail", label: "off", fields: keyValues() }, NOW);
    world.db.prepare("UPDATE connections SET state = 'connected', notes = 'kept note' WHERE id = 'box-home'").run();
    world.db.prepare("UPDATE connections SET state = 'disabled', notes = 'left off' WHERE id = 'box-off'").run();
    const rules = listed(world.db, "mail").toolRules;
    writeCatalog(world.catalog, [box({ version: "1.1.0", auth: "oauth", url: "https://example.com/mcp", guidelines: "shipped" })]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    const mail = listed(world.db, "mail");
    expect(mail.target).toEqual({ transport: "http", url: "https://example.com/mcp" });
    expect(mail.auth).toBe("oauth");
    expect(mail.keyFields).toEqual([]);
    expect(mail.enabled).toBe(false);
    expect(mail.trustReadOnly).toBe(true);
    expect(mail.guidelines).toBe("keep me");
    expect(mail.toolRules).toEqual(rules);
    expect(mail.defaultConnection).toBe("box-home");
    expect(connection(world.db, "box-home")).toMatchObject({ state: "needs_auth", notes: "kept note", settings: [] });
    expect(connection(world.db, "box-off")).toMatchObject({ state: "disabled", notes: "left off", settings: [] });
    expect(await secrets.get("connection/box-home")).toBeNull();
    expect(await secrets.get("connection/box-off")).toBeNull();
    expect(pluginRow(world.db, "box")).toEqual({ version: "1.1.0", source: "catalog", installedAt: NOW });
    expect(countSql(world.db, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update' AND target = 'box'")).toBe(1);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(countSql(world.db, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(1);
  });

  it("keeps a key secret that still applies and drops a plain field that does not", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old");
    writePluginDir(oldDir, box({ version: "1.0.0", auth: "key", command: "node", fields: keyFields() }));
    installCopied(world.db, world.data, oldDir, "box", "catalog");
    await addConnection(world.db, secrets, { id: "box-home", connector: "mail", label: "home", fields: keyValues() }, NOW);
    world.db.prepare("UPDATE connections SET state = 'connected', notes = 'kept note' WHERE id = 'box-home'").run();
    const token = keyFields()[0];
    if (token === undefined) throw new Error("missing token field");
    writeCatalog(world.catalog, [box({ version: "1.1.0", auth: "key", command: "node", fields: [token] })]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "mail").keyFields.map((field) => field.id)).toEqual(["token"]);
    expect(connection(world.db, "box-home")).toMatchObject({ state: "connected", notes: "kept note", settings: [] });
    expect(await secrets.get("connection/box-home")).toContain(CANARY);
    expect(JSON.stringify(connection(world.db, "box-home"))).not.toContain("hello");
  });

  it("keeps an oauth seal when the url changes and drops a secret that is not a seal", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old");
    writePluginDir(oldDir, box({ version: "1.0.0", auth: "oauth", url: "https://example.com/old" }));
    installCopied(world.db, world.data, oldDir, "box", "catalog");
    const seal = encodeOAuthSeal({
      issuer: "https://example.com",
      tokenEndpoint: "https://example.com/token",
      clientId: "client-1",
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresAt: "2026-01-02T04:04:05.000Z",
      scopes: ["read"],
      resource: "https://example.com/mcp",
    });
    insertConnection(world.db, "box-home", "mail", "connected", "https://example.com", "client-1");
    insertConnection(world.db, "box-stale", "mail", "connected", "https://example.com", "client-1");
    world.db.prepare(
      "UPDATE connectors SET default_connection_id = 'box-home', enabled = 0, guidelines = ?, tool_rules = ? WHERE id = 'mail'",
    ).run(
      "keep me",
      JSON.stringify([
        { name: "keep_tool", effect: "write" },
        { name: "list_items", effect: "read" },
      ]),
    );
    await secrets.put("connection/box-home", seal);
    await secrets.put("connection/box-stale", JSON.stringify({ v: 1, fields: { token: CANARY } }));
    const rules = listed(world.db, "mail").toolRules;
    writeCatalog(world.catalog, [box({ version: "1.1.0", auth: "oauth", url: "https://example.com/new", guidelines: "shipped" })]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "mail").target).toEqual({ transport: "http", url: "https://example.com/new" });
    expect(listed(world.db, "mail").guidelines).toBe("keep me");
    expect(listed(world.db, "mail").toolRules).toEqual(rules);
    expect(listed(world.db, "mail").enabled).toBe(false);
    expect(listed(world.db, "mail").defaultConnection).toBe("box-home");
    expect(await secrets.get("connection/box-home")).toBe(seal);
    expect(connection(world.db, "box-home")).toMatchObject({
      state: "connected",
      issuer: "https://example.com",
      clientId: "client-1",
      settings: [],
    });
    expect(await secrets.get("connection/box-stale")).toBeNull();
    expect(connection(world.db, "box-stale")).toMatchObject({ state: "needs_auth", issuer: null, clientId: null, settings: [] });
  });

  it("keeps a gateway Google connection signed in and adds the Google MCP connector beside it", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old-gmail");
    writePluginDir(oldDir, {
      id: "gmail",
      version: "1.0.0",
      title: "Gmail",
      connectors: [{ id: "gmail", title: "Gmail", auth: "oauth", url: GMAIL }],
    });
    installCopied(world.db, world.data, oldDir, "gmail", "catalog");
    const seal = encodeOAuthSeal({
      issuer: "https://google.maru.chaeyn.com",
      tokenEndpoint: "https://google.maru.chaeyn.com/token",
      clientId: "https://google.maru.chaeyn.com/oauth/client-metadata.json",
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresAt: "2026-01-02T04:04:05.000Z",
      scopes: ["gmail"],
      resource: GMAIL,
    });
    insertConnection(world.db, "gmail-home", "gmail", "connected", "https://google.maru.chaeyn.com", "client-1");
    await secrets.put("connection/gmail-home", seal);
    const shipped = shippedCatalogRoot();
    if (shipped === null) throw new Error("shipped catalog missing");
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: shipped });
    expect(pluginRow(world.db, "gmail").version).toBe("1.1.6");
    expect(listed(world.db, "gmail").target).toEqual({ transport: "http", url: "https://gateway.invalid/mcp/gmail" });
    expect(connection(world.db, "gmail-home")).toMatchObject({ state: "connected", issuer: "https://google.maru.chaeyn.com" });
    expect(oauthResource(listed(world.db, "gmail"), "https://google.maru.chaeyn.com")).toBe(GMAIL);
    expect(await secrets.get("connection/gmail-home")).toBe(seal);
    expect(listed(world.db, "gmail-mcp")).toMatchObject({ plugin: "gmail", auth: "oauth", connections: [] });
    expect(listed(world.db, "gmail-mcp").target).toEqual({ transport: "http", url: GMAIL_MCP });
    expect(listed(world.db, "gmail-mcp").toolRules.map((rule) => rule.name)).toContain("get_message");
  });

  it("re-lists a Drive MCP connection moved to v1 and marks it needs_auth when Google refuses the grant", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old-drive");
    writePluginDir(oldDir, {
      id: "google-drive",
      version: "1.2.2",
      title: "Google Drive",
      connectors: [{ id: "drive-mcp", title: "Google Drive (Google MCP)", auth: "oauth", url: "https://drivemcp.googleapis.com/mcp/v1self" }],
    });
    installCopied(world.db, world.data, oldDir, "google-drive", "catalog");
    const seal = encodeOAuthSeal({
      issuer: "https://accounts.google.com",
      tokenEndpoint: "https://oauth2.googleapis.com/token",
      clientId: "client-1",
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresAt: "2026-01-02T04:04:05.000Z",
      scopes: ["https://www.googleapis.com/auth/drive.readonly"],
      resource: "https://drivemcp.googleapis.com/mcp/v1self",
    });
    insertConnection(world.db, "drive-work", "drive-mcp", "connected", "https://accounts.google.com", "client-1");
    await secrets.put("connection/drive-work", seal);
    const targets: unknown[] = [];
    const mcp: McpClient = {
      listTools(input) {
        targets.push(input.target);
        return Promise.resolve({ ok: false, error: "the grant is for the old resource", kind: "auth" });
      },
    };
    const shipped = shippedCatalogRoot();
    if (shipped === null) throw new Error("shipped catalog missing");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => Promise.reject(new Error("offline"));
    try {
      await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: shipped, mcp });
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(listed(world.db, "drive-mcp").target).toEqual({ transport: "http", url: DRIVE_MCP });
    expect(targets).toEqual([{ transport: "http", url: DRIVE_MCP }, { transport: "http", url: DRIVE_MCP }]);
    expect(connection(world.db, "drive-work")).toMatchObject({ state: "needs_auth", issuer: "https://accounts.google.com" });
    expect(await secrets.get("connection/drive-work")).toBe(seal);
  });

  it("adds the Google MCP connectors only once the switch is on", async () => {
    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "0");
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old-gmail");
    writePluginDir(oldDir, {
      id: "gmail",
      version: "1.0.0",
      title: "Gmail",
      connectors: [{ id: "gmail", title: "Gmail", auth: "oauth", url: GMAIL }],
    });
    installCopied(world.db, world.data, oldDir, "gmail", "catalog");
    const shipped = shippedCatalogRoot();
    if (shipped === null) throw new Error("shipped catalog missing");
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: shipped });
    expect(pluginRow(world.db, "gmail").version).toBe("1.1.6");
    expect(listConnectors(world.db).connectors.map((item) => item.id)).toEqual(["gmail"]);
    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: shipped });
    expect(listed(world.db, "gmail-mcp").target).toEqual({ transport: "http", url: GMAIL_MCP });
    expect(listed(world.db, "gmail").target).toEqual({ transport: "http", url: "https://gateway.invalid/mcp/gmail" });
  });

  it("refreshes guidelines and rules of an installed plugin when its catalog copy changes, keeping the person's settings", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const url = "https://example.com/notes";
    const oldDir = join(world.root, "old");
    writePluginDir(oldDir, notesPlugin(url, "Read only.", { list_items: { effect: "read" }, old_tool: { effect: "read" } }));
    installCopied(world.db, world.data, oldDir, "notes", "catalog");
    world.db.prepare("UPDATE connectors SET tool_rules = ?, trust_read_only = 1 WHERE id = 'notes'").run(
      JSON.stringify([
        { name: "list_items", effect: "write" },
        { name: "old_tool", effect: "read" },
        { name: "my_tool", effect: "write" },
      ]),
    );
    insertConnection(world.db, "notes-home", "notes", "connected", "https://example.com", "client-1");
    world.db.prepare("UPDATE connections SET settings = '[]' WHERE id = 'notes-home'").run();
    const mcp = listing(["list_items", "create_item"]);
    writeCatalog(world.catalog, [notesPlugin(url, "Read and write.", { list_items: { effect: "read" }, create_item: { effect: "write" } })]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog, mcp });
    const notes = listed(world.db, "notes");
    expect(notes.guidelines).toBe("Read and write.");
    expect(notes.trustReadOnly).toBe(true);
    expect(notes.toolRules).toEqual([
      { name: "list_items", effect: "write" },
      { name: "my_tool", effect: "write" },
      { name: "create_item", effect: "write" },
    ]);
    expect(notes.connections[0]?.tools.map((tool) => tool.name)).toEqual(["list_items", "create_item"]);
    expect(connection(world.db, "notes-home")).toMatchObject({ state: "connected", notes: "kept note" });
    const call = inspectConnectorCall(world.db, { connection: "notes/home", tool: "create_item", arguments: {} });
    expect(call.ok).toBe(true);
    const again = inspectConnectorCall(world.db, { connection: "notes/home", tool: "old_tool", arguments: {} });
    expect(again.ok).toBe(false);
  });

  it("keeps a guideline the person edited and heals an install whose rows lag behind its files", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const url = "https://example.com/notes";
    const oldDir = join(world.root, "old");
    writePluginDir(oldDir, notesPlugin(url, "Read only.", { list_items: { effect: "read" } }));
    installCopied(world.db, world.data, oldDir, "notes", "catalog");
    world.db.prepare("UPDATE connectors SET guidelines = 'My own words.' WHERE id = 'notes'").run();
    writeCatalog(world.catalog, [notesPlugin(url, "Read and write.", { list_items: { effect: "read" }, create_item: { effect: "write" } })]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "notes").guidelines).toBe("My own words.");
    expect(listed(world.db, "notes").toolRules.map((rule) => rule.name)).toEqual(["list_items", "create_item"]);

    const lagging = worldOf();
    writePluginDir(join(lagging.root, "old"), notesPlugin(url, "Read only.", { list_items: { effect: "read" } }));
    installCopied(lagging.db, lagging.data, join(lagging.root, "old"), "notes", "catalog");
    const next = notesPlugin(url, "Read and write.", { list_items: { effect: "read" }, create_item: { effect: "write" } });
    writeCatalog(lagging.catalog, [next]);
    writePluginDir(join(lagging.data, "plugins", "notes"), next);
    await updateInstalledCatalogPlugins(lagging.db, secrets, lagging.data, NOW, ACTOR, { catalogRoot: lagging.catalog });
    expect(listed(lagging.db, "notes").guidelines).toBe("Read and write.");
    expect(listed(lagging.db, "notes").toolRules.map((rule) => rule.name)).toEqual(["list_items", "create_item"]);
  });

  it("refreshes a guideline the person did not edit on every update and keeps one they changed", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const url = "https://example.com/notes";
    const tools = { list_items: { effect: "read" } };
    writePluginDir(join(world.root, "old"), notesPlugin(url, "Read only.", tools));
    installCopied(world.db, world.data, join(world.root, "old"), "notes", "catalog");
    writeCatalog(world.catalog, [{ ...notesPlugin(url, "Read and write.", tools), version: "1.1.0" }]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "notes").guidelines).toBe("Read and write.");
    writeCatalog(world.catalog, [{ ...notesPlugin(url, "Read, write, and ask.", tools), version: "1.2.0" }]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "notes").guidelines).toBe("Read, write, and ask.");
    world.db.prepare("UPDATE connectors SET guidelines = 'My own words.' WHERE id = 'notes'").run();
    writeCatalog(world.catalog, [{ ...notesPlugin(url, "Read, write, and delete.", tools), version: "1.3.0" }]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "notes").guidelines).toBe("My own words.");
    writeCatalog(world.catalog, [{ ...notesPlugin(url, "Read everything.", tools), version: "1.4.0" }]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "notes").guidelines).toBe("My own words.");
  });

  it("refreshes an install from before the record when its guideline is a known earlier catalog text, even if the plugin is current", async () => {
    const url = "https://example.com/notes";
    const tools = { list_items: { effect: "read" } };
    const spec = notesPlugin(url, "Read and write.", tools);
    const secrets = memorySecrets();
    const stale = worldOf();
    writePluginDir(join(stale.root, "old"), spec);
    installCopied(stale.db, stale.data, join(stale.root, "old"), "notes", "catalog");
    stale.db.prepare("UPDATE connectors SET guidelines = 'Search before creating a page.', guidelines_origin = NULL WHERE id = 'notes'").run();
    writeCatalog(stale.catalog, [spec]);
    await updateInstalledCatalogPlugins(stale.db, secrets, stale.data, NOW, ACTOR, { catalogRoot: stale.catalog });
    expect(listed(stale.db, "notes").guidelines).toBe("Read and write.");
    const edited = worldOf();
    writePluginDir(join(edited.root, "old"), spec);
    installCopied(edited.db, edited.data, join(edited.root, "old"), "notes", "catalog");
    edited.db.prepare("UPDATE connectors SET guidelines = 'My own words.', guidelines_origin = NULL WHERE id = 'notes'").run();
    writeCatalog(edited.catalog, [spec]);
    await updateInstalledCatalogPlugins(edited.db, secrets, edited.data, NOW, ACTOR, { catalogRoot: edited.catalog });
    expect(listed(edited.db, "notes").guidelines).toBe("My own words.");
  });

  it("does not downgrade a newer install, and updates when the same version's files differ", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    writeCatalog(world.catalog, [box({ version: "1.0.0", auth: "oauth", url: "https://example.com/old", guidelines: "keep me" })]);
    installCopied(world.db, world.data, join(world.catalog, "box"), "box", "catalog");
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(countSql(world.db, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(0);
    writeFileSync(join(world.data, "plugins", "box", "user-marker.txt"), "kept\n");
    world.db.prepare("UPDATE plugins SET version = '2.0.0' WHERE id = 'box'").run();
    writePluginDir(join(world.catalog, "box"), box({ version: "1.0.0", auth: "oauth", url: "https://example.com/new", guidelines: "shipped" }));
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(pluginRow(world.db, "box").version).toBe("2.0.0");
    expect(listed(world.db, "mail").target).toEqual({ transport: "http", url: "https://example.com/old" });
    expect(readFileSync(join(world.data, "plugins", "box", "user-marker.txt"), "utf8")).toBe("kept\n");
    expect(countSql(world.db, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(0);

    world.db.prepare("UPDATE plugins SET version = '1.0.0' WHERE id = 'box'").run();
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "mail").target).toEqual({ transport: "http", url: "https://example.com/new" });
    expect(listed(world.db, "mail").guidelines).toBe("shipped");
    expect(readFileSync(join(world.data, "plugins", "box", "classify.json"), "utf8")).toContain("shipped");
    expect(existsSync(join(world.data, "plugins", "box", "user-marker.txt"))).toBe(false);
    expect(countSql(world.db, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(1);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(countSql(world.db, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(1);
  });

  it("updates rows while the secret store is locked and deletes a stale secret after unlock", async () => {
    const world = worldOf();
    const secrets = lockingSecrets();
    const oldDir = join(world.root, "old");
    writePluginDir(oldDir, box({ version: "1.0.0", auth: "key", command: "node", fields: keyFields() }));
    installCopied(world.db, world.data, oldDir, "box", "catalog");
    await addConnection(world.db, secrets.store, { id: "box-home", connector: "mail", label: "home", fields: keyValues() }, NOW);
    world.db.prepare("UPDATE connections SET state = 'connected' WHERE id = 'box-home'").run();
    secrets.setLocked(true);
    writeCatalog(world.catalog, [box({ version: "1.1.0", auth: "oauth", url: "https://example.com/mcp" })]);
    await updateInstalledCatalogPlugins(world.db, secrets.store, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(secrets.gets).toBe(0);
    expect(secrets.values.has("connection/box-home")).toBe(true);
    expect(listed(world.db, "mail").auth).toBe("oauth");
    expect(listed(world.db, "mail").target).toEqual({ transport: "http", url: "https://example.com/mcp" });
    expect(connection(world.db, "box-home")).toMatchObject({ state: "needs_auth", settings: [] });
    secrets.setLocked(false);
    await updateInstalledCatalogPlugins(world.db, secrets.store, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(secrets.gets).toBeGreaterThan(0);
    expect(secrets.values.has("connection/box-home")).toBe(false);
    expect(countSql(world.db, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(1);
    expect(pluginRow(world.db, "box").version).toBe("1.1.0");
  });

  it("does not reinstall a removed plugin or edit a folder plugin", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old-box");
    writePluginDir(oldDir, box({ version: "0.1.0", auth: "oauth", url: "https://example.com/old" }));
    installCopied(world.db, world.data, oldDir, "box", "folder");
    writeFileSync(join(world.data, "plugins", "box", "user-marker.txt"), "kept\n");
    mkdirSync(join(world.data, "plugins", "other"), { recursive: true });
    writeFileSync(join(world.data, "plugins", "other", "user-marker.txt"), "stale\n");
    writeCatalog(world.catalog, [
      box({ version: "1.1.0", auth: "oauth", url: "https://example.com/new" }),
      { id: "other", version: "1.0.0", title: "Other", connectors: [{ id: "other", title: "Other", auth: "oauth", url: "https://example.com/other" }] },
    ]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(pluginRow(world.db, "box")).toEqual({ version: "0.1.0", source: "folder", installedAt: NOW });
    expect(listed(world.db, "mail").target).toEqual({ transport: "http", url: "https://example.com/old" });
    expect(readFileSync(join(world.data, "plugins", "box", "user-marker.txt"), "utf8")).toBe("kept\n");
    expect(countSql(world.db, "SELECT count(*) AS n FROM plugins WHERE id = 'other'")).toBe(0);
    expect(countSql(world.db, "SELECT count(*) AS n FROM connectors WHERE id = 'other'")).toBe(0);
    expect(readFileSync(join(world.data, "plugins", "other", "user-marker.txt"), "utf8")).toBe("stale\n");
    expect(countSql(world.db, "SELECT count(*) AS n FROM audit WHERE action = 'plugin.update'")).toBe(0);
  });

  it("adds a shipped connector, leaves a dropped one, and does not take another plugin's id", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old");
    writePluginDir(oldDir, {
      id: "box",
      version: "1.0.0",
      title: "Box",
      connectors: [
        { id: "mail", title: "Mail", auth: "oauth", url: "https://example.com/old" },
        { id: "extra", title: "Extra", auth: "oauth", url: "https://example.com/extra" },
      ],
    });
    const pocket = join(world.root, "pocket");
    writePluginDir(pocket, {
      id: "pocket",
      version: "1.0.0",
      title: "Pocket",
      connectors: [{ id: "files", title: "Files", auth: "oauth", url: "https://example.com/pocket" }],
    });
    installCopied(world.db, world.data, oldDir, "box", "catalog");
    installCopied(world.db, world.data, pocket, "pocket", "folder");
    const extraRules = listed(world.db, "extra").toolRules;
    writeCatalog(world.catalog, [
      {
        id: "box",
        version: "1.1.0",
        title: "Box",
        connectors: [
          { id: "mail", title: "Mail", auth: "oauth", url: "https://example.com/new" },
          { id: "files", title: "Files", auth: "oauth", url: "https://example.com/stolen" },
        ],
      },
    ]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(listed(world.db, "mail").target).toEqual({ transport: "http", url: "https://example.com/new" });
    expect(listed(world.db, "extra").target).toEqual({ transport: "http", url: "https://example.com/extra" });
    expect(listed(world.db, "extra").toolRules).toEqual(extraRules);
    expect(listed(world.db, "extra").plugin).toBe("box");
    expect(listed(world.db, "files").target).toEqual({ transport: "http", url: "https://example.com/pocket" });
    expect(listed(world.db, "files").plugin).toBe("pocket");
    expect(countSql(world.db, "SELECT count(*) AS n FROM connectors WHERE id = 'files'")).toBe(1);
  });

  it("replaces an owned skill, removes a retired one, and leaves a skill the user already has", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldDir = join(world.root, "old");
    writePluginDir(oldDir, {
      ...box({ version: "1.0.0", auth: "oauth", url: "https://example.com/old" }),
      skills: { box: "old box\n", retired: "retire me\n" },
    });
    installCopied(world.db, world.data, oldDir, "box", "catalog");
    mkdirSync(join(world.data, "skills", "foreign"), { recursive: true });
    writeFileSync(join(world.data, "skills", "foreign", "SKILL.md"), "user skill\n");
    writeCatalog(world.catalog, [
      {
        ...box({ version: "1.1.0", auth: "oauth", url: "https://example.com/new" }),
        skills: { box: "new box\n", foreign: "shipped foreign\n" },
      },
    ]);
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, { catalogRoot: world.catalog });
    expect(readFileSync(join(world.data, "skills", "box", "SKILL.md"), "utf8")).toContain("new box\n");
    expect(existsSync(join(world.data, "skills", "retired"))).toBe(false);
    expect(readFileSync(join(world.data, "skills", "foreign", "SKILL.md"), "utf8")).toBe("user skill\n");
    expect(pluginSkills(world.db, "box")).toEqual(["box"]);
  });

  it("continues after one shipped plugin cannot be read", async () => {
    const world = worldOf();
    const secrets = memorySecrets();
    const oldBad = join(world.root, "old-bad");
    const oldGood = join(world.root, "old-good");
    writePluginDir(oldBad, { id: "bad", version: "1.0.0", title: "Bad", connectors: [{ id: "badmail", title: "Bad", auth: "oauth", url: "https://example.com/bad" }] });
    writePluginDir(oldGood, { id: "good", version: "1.0.0", title: "Good", connectors: [{ id: "goodmail", title: "Good", auth: "oauth", url: "https://example.com/good" }] });
    installCopied(world.db, world.data, oldBad, "bad", "catalog");
    installCopied(world.db, world.data, oldGood, "good", "catalog");
    writeFileSync(join(world.data, "plugins", "bad", "user-marker.txt"), "kept\n");
    writeCatalog(world.catalog, [
      { id: "bad", version: "1.1.0", title: "Bad", connectors: [{ id: "badmail", title: "Bad", auth: "oauth", url: "https://example.com/bad-new" }] },
      { id: "good", version: "1.1.0", title: "Good", connectors: [{ id: "goodmail", title: "Good", auth: "oauth", url: "https://example.com/good-new" }] },
    ]);
    writeFileSync(join(world.catalog, "bad", "classify.json"), "{ \"nope\": true }\n");
    const logs: string[] = [];
    await updateInstalledCatalogPlugins(world.db, secrets, world.data, NOW, ACTOR, {
      catalogRoot: world.catalog,
      log(message) {
        logs.push(message);
      },
    });
    expect(logs.some((message) => message.startsWith("bad:"))).toBe(true);
    expect(pluginRow(world.db, "bad").version).toBe("1.0.0");
    expect(readFileSync(join(world.data, "plugins", "bad", "user-marker.txt"), "utf8")).toBe("kept\n");
    expect(listed(world.db, "badmail").target).toEqual({ transport: "http", url: "https://example.com/bad" });
    expect(pluginRow(world.db, "good").version).toBe("1.1.0");
    expect(listed(world.db, "goodmail").target).toEqual({ transport: "http", url: "https://example.com/good-new" });
  });
});

type FieldSpec = {
  readonly id: string;
  readonly label: string;
  readonly where: "header" | "env";
  readonly name: string;
  readonly secret: boolean;
};

type ConnectorSpec = {
  readonly id: string;
  readonly title: string;
  readonly auth: "key" | "oauth" | "none";
  readonly url?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly fields?: readonly FieldSpec[];
  readonly guidelines?: string;
  readonly tools?: Readonly<Record<string, unknown>>;
};

type PluginSpec = {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly summary?: string;
  readonly connectors: readonly ConnectorSpec[];
  readonly skills?: Readonly<Record<string, string>>;
  readonly extraFiles?: Readonly<Record<string, string>>;
};

function oldGoogle(): PluginSpec {
  const fields: FieldSpec[] = [
    { id: "client-id", label: "Client id", where: "env", name: "GOOGLE_CLIENT_ID", secret: false },
    { id: "client-secret", label: "Client secret", where: "env", name: "GOOGLE_CLIENT_SECRET", secret: true },
    { id: "refresh-token", label: "Refresh token", where: "env", name: "GOOGLE_REFRESH_TOKEN", secret: true },
  ];
  return {
    id: "google",
    version: "1.0.0",
    title: "Google",
    connectors: [
      {
        id: "gmail",
        title: "Gmail",
        auth: "key",
        url: "https://gmailmcp.googleapis.com/mcp/v1",
        command: "node",
        args: ["server/google.mjs", "gmail"],
        fields,
        tools: {
          gmail_search_messages: { effect: "read" },
          gmail_get_message: { effect: "read" },
          gmail_create_draft: { effect: "write" },
          gmail_send_message: { effect: "send", draft: { to: "to", body: "body", subject: "subject" } },
        },
      },
      {
        id: "calendar",
        title: "Calendar",
        auth: "key",
        url: "https://calendarmcp.googleapis.com/mcp/v1",
        command: "node",
        args: ["server/google.mjs", "calendar"],
        fields,
        tools: {
          calendar_list_events: { effect: "read" },
          calendar_create_event: { effect: "write" },
          calendar_delete_event: { effect: "irreversible" },
        },
      },
      {
        id: "drive",
        title: "Drive",
        auth: "key",
        url: "https://drivemcp.googleapis.com/mcp/v1",
        command: "node",
        args: ["server/google.mjs", "drive"],
        fields,
        tools: {
          drive_search_files: { effect: "read" },
          drive_get_file: { effect: "read" },
          drive_share_file: { effect: "irreversible" },
          drive_delete_file: { effect: "irreversible" },
        },
      },
    ],
    skills: { "google-workspace": "Create a client in the Google Cloud console.\n" },
    extraFiles: { "old-marker.txt": "old\n" },
  };
}

function box(spec: {
  readonly version: string;
  readonly auth: "key" | "oauth";
  readonly url?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly fields?: readonly FieldSpec[];
  readonly guidelines?: string;
}): PluginSpec {
  return {
    id: "box",
    version: spec.version,
    title: "Box",
    connectors: [
      {
        id: "mail",
        title: "Mail",
        auth: spec.auth,
        ...(spec.url === undefined ? {} : { url: spec.url }),
        ...(spec.command === undefined ? {} : { command: spec.command, args: spec.args ?? ["mail"] }),
        ...(spec.fields === undefined ? {} : { fields: spec.fields }),
        ...(spec.guidelines === undefined ? {} : { guidelines: spec.guidelines }),
      },
    ],
  };
}

function keyFields(): FieldSpec[] {
  return [
    { id: "token", label: "Token", where: "env", name: "TOKEN", secret: true },
    { id: "note", label: "Note", where: "env", name: "NOTE", secret: false },
  ];
}

function keyValues(): { readonly field: string; readonly value: string }[] {
  return [
    { field: "token", value: CANARY },
    { field: "note", value: "hello" },
  ];
}

function writeCatalog(root: string, plugins: readonly PluginSpec[]): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "catalog.json"),
    `${JSON.stringify({
      plugins: plugins.map((plugin) => ({
        id: plugin.id,
        title: plugin.title,
        summary: plugin.summary ?? plugin.title,
        version: plugin.version,
        icon: plugin.id,
        category: "more",
        developer: "Classify",
        website: "https://example.com",
        description: plugin.summary ?? plugin.title,
        recommended: false,
      })),
    })}\n`,
  );
  for (const plugin of plugins) writePluginDir(join(root, plugin.id), plugin);
}

function writePluginDir(dir: string, spec: PluginSpec): void {
  const servers: Record<string, unknown> = {};
  const connectors: Record<string, unknown> = {};
  for (const connector of spec.connectors) {
    if (connector.url === undefined && connector.command === undefined) throw new Error(`connector ${connector.id} needs a target`);
    const bridge = connector.url !== undefined && connector.command !== undefined;
    if (connector.url !== undefined) servers[connector.id] = { url: connector.url };
    if (connector.command !== undefined) {
      servers[bridge ? `${connector.id}-bridge` : connector.id] = { command: connector.command, args: connector.args ?? [] };
    }
    connectors[connector.id] = {
      ...(bridge ? { servers: [connector.id, `${connector.id}-bridge`] } : { server: connector.id }),
      title: connector.title,
      auth: connector.auth,
      guidelines: connector.guidelines ?? "Read first.",
      fields: connector.fields ?? [],
      tools: connector.tools ?? { list_items: { effect: "read" } },
    };
  }
  const skills = spec.skills ?? { [spec.id]: "Use the plugin.\n" };
  const files: Record<string, string> = {
    "plugin.json": `${JSON.stringify({ name: spec.id, version: spec.version, description: spec.title })}\n`,
    "mcp.json": `${JSON.stringify({ mcpServers: servers })}\n`,
    "classify.json": `${JSON.stringify({ connectors })}\n`,
    ...spec.extraFiles,
  };
  for (const [name, body] of Object.entries(skills)) {
    files[`skills/${name}/SKILL.md`] = `---\ndescription: Use this skill.\n---\n${body}`;
  }
  for (const [rel, body] of Object.entries(files)) {
    const path = join(dir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }
}

function notesPlugin(url: string, guidelines: string, tools: Readonly<Record<string, unknown>>): PluginSpec {
  return {
    id: "notes",
    version: "1.0.0",
    title: "Notes",
    connectors: [{ id: "notes", title: "Notes", auth: "none", url, guidelines, tools }],
  };
}

function listing(names: readonly string[]): McpClient {
  return {
    listTools() {
      return Promise.resolve({
        ok: true,
        tools: names.map((name) => ({ name, title: name, description: name, inputSchema: { type: "object" } })),
      });
    },
  };
}

function worldOf(): { readonly root: string; readonly data: string; readonly catalog: string; readonly db: DatabaseSync } {
  const root = tempRoot();
  const db = open();
  return { root, data: join(root, "data"), catalog: join(root, "catalog"), db };
}

function installCopied(db: DatabaseSync, data: string, dir: string, id: string, source: "catalog" | "folder"): void {
  installPlugin(db, data, { key: KEY, folder: dir }, NOW, ACTOR);
  if (source === "catalog") markCatalog(db, id);
}

function markCatalog(db: DatabaseSync, id: string): void {
  db.prepare("UPDATE plugins SET source = 'catalog' WHERE id = ?").run(id);
}

function insertConnection(db: DatabaseSync, id: string, connector: string, state: string, issuer: string, clientId: string): void {
  db.prepare(
    `INSERT INTO connections (
      id, connector_id, label, state, issuer, client_id, granted_scopes, settings, notes, tools, last_error, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, '["read"]', '[]', 'kept note', '[]', NULL, ?)`,
  ).run(id, connector, id.endsWith("home") ? "home" : "stale", state, issuer, clientId, NOW);
}

function expectGateway(db: DatabaseSync): void {
  expect(listed(db, "gmail").auth).toBe("oauth");
  expect(listed(db, "calendar").auth).toBe("oauth");
  expect(listed(db, "drive").auth).toBe("oauth");
  expect(listed(db, "gmail").keyFields).toEqual([]);
  expect(listed(db, "calendar").keyFields).toEqual([]);
  expect(listed(db, "drive").keyFields).toEqual([]);
  expect(listed(db, "gmail").target).toEqual({ transport: "http", url: "https://gateway.invalid/mcp/gmail" });
  expect(listed(db, "calendar").target).toEqual({ transport: "http", url: "https://gateway.invalid/mcp/calendar" });
  expect(listed(db, "drive").target).toEqual({ transport: "http", url: "https://gateway.invalid/mcp/drive" });
  expect(listed(db, "calendar-mcp").target).toEqual({ transport: "http", url: CALENDAR_MCP });
  expect(listed(db, "drive-mcp").target).toEqual({ transport: "http", url: DRIVE_MCP });
}

function listed(db: DatabaseSync, id: string) {
  const connector = listConnectors(db).connectors.find((item) => item.id === id);
  if (connector === undefined) throw new Error(`missing connector ${id}`);
  return connector;
}

function connection(db: DatabaseSync, id: string) {
  const match = listConnectors(db).connectors.flatMap((item) => item.connections).find((item) => item.id === id);
  if (match === undefined) throw new Error(`missing connection ${id}`);
  return match;
}

function pluginRow(db: DatabaseSync, id: string): { readonly version: string; readonly source: string; readonly installedAt: string } {
  const row = db.prepare("SELECT version, source, installed_at FROM plugins WHERE id = ?").get(id);
  if (row === undefined) throw new Error(`missing plugin ${id}`);
  return { version: text(row, "version"), source: text(row, "source"), installedAt: text(row, "installed_at") };
}

function pluginSkills(db: DatabaseSync, id: string): unknown {
  const row = db.prepare("SELECT skills FROM plugins WHERE id = ?").get(id);
  if (row === undefined) throw new Error(`missing plugin ${id}`);
  return JSON.parse(text(row, "skills")) as unknown;
}

function countSql(db: DatabaseSync, sql: string, ...params: string[]): number {
  const row = db.prepare(sql).get(...params);
  const value = row?.n;
  if (typeof value !== "number") throw new Error("count failed");
  return value;
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-plugin-update-"));
  directories.push(dir);
  return dir;
}

function memorySecrets(): SecretStore {
  const values = new Map<string, string>();
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put(id, value) {
      values.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(values.get(id) ?? null),
    delete(id) {
      values.delete(id);
      return Promise.resolve();
    },
    ids: () => Promise.resolve([...values.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function lockingSecrets(): {
  readonly store: SecretStore;
  readonly values: Map<string, string>;
  gets: number;
  setLocked(locked: boolean): void;
} {
  const values = new Map<string, string>();
  let locked = false;
  const state = { gets: 0 };
  const store: SecretStore = {
    filePath: "memory",
    source: () => "unlock",
    locked: () => locked,
    reason: () => "",
    put(id, value) {
      if (locked) return Promise.reject(new Error("locked"));
      values.set(id, value);
      return Promise.resolve();
    },
    get(id) {
      state.gets += 1;
      if (locked) return Promise.reject(new Error("locked"));
      return Promise.resolve(values.get(id) ?? null);
    },
    delete(id) {
      if (locked) return Promise.reject(new Error("locked"));
      values.delete(id);
      return Promise.resolve();
    },
    ids: () => Promise.resolve([...values.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  return {
    store,
    values,
    get gets() {
      return state.gets;
    },
    set gets(value: number) {
      state.gets = value;
    },
    setLocked(next: boolean) {
      locked = next;
    },
  };
}
