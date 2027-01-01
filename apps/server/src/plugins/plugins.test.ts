import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseEventData } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addConnection, listConnectors } from "../connectors/connectors.js";
import { eventsAfter, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { renderEvent } from "../protocol/events.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";
import { listSkills } from "../skills/skills.js";
import { loadCatalog, shippedCatalogRoot } from "./catalog.js";
import { catalogPlugins, installPlugin, removePlugin } from "./install.js";
import { readPlugin } from "./read.js";
import { catalogPluginsForSearch } from "./search.js";

const NOW = "2026-01-02T03:04:05.000Z";
const ACTOR = "local";
const KEY = "k-plugin-1";
const CANARY = "synthetic-key-do-not-log-0123456789";

const tokenField = {
  id: "token",
  label: "Token",
  where: "header" as const,
  name: "Authorization",
  secret: true,
};

const databases: DatabaseSync[] = [];
const directories: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("plugins", () => {
  it("installs a folder as rows and skills without running the connector command", () => {
    const root = tempRoot();
    const marker = join(root, "marker");
    const script = join(root, "touch-marker.sh");
    writeFileSync(script, "#!/bin/sh\ntouch -- \"$1\"\n");
    chmodSync(script, 0o700);
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { command: script, args: [marker] } } },
      manifest: notesManifest(),
      extras: {
        "node_modules/left.txt": "skip\n",
        ".git/config": "skip\n",
      },
    });
    const db = open();
    const data = join(root, "data");
    const installed = installPlugin(db, data, { key: KEY, folder: plugin }, NOW, ACTOR);
    expect(existsSync(marker)).toBe(false);
    expect(installed.plugin).toMatchObject({
      id: "notes",
      version: "1.0.0",
      title: "Notes",
      source: "folder",
      installedAt: NOW,
      skills: ["notes"],
    });
    expect(installed.plugin.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(installed.skipped).toEqual([]);
    expect(count(db, "plugins")).toBe(1);
    const connector = listed(db, "notes");
    expect(connector.plugin).toBe("notes");
    expect(connector.trustReadOnly).toBe(false);
    expect(connector.auth).toBe("key");
    expect(connector.enabled).toBe(true);
    expect(connector.target).toEqual({
      transport: "stdio",
      command: script,
      args: [marker],
      cwd: "plugins/notes",
    });
    expect(readFileSync(join(data, "skills", "notes", "SKILL.md"), "utf8")).toContain("Search notes.");
    expect(listSkills(data)).toEqual([{ name: "notes", description: "Search notes." }]);
    expect(modeOf(join(data, "plugins", "notes"))).toBe(0o700);
    expect(modeOf(join(data, "skills", "notes"))).toBe(0o700);
    expect(modeOf(join(data, "skills", "notes", "SKILL.md"))).toBe(0o600);
    expect(existsSync(join(data, "plugins", "notes", "node_modules"))).toBe(false);
    expect(existsSync(join(data, "plugins", "notes", ".git"))).toBe(false);
    expect(auditCount(db, "plugin.install")).toBe(1);
  });

  it("removes the rows, the copied files, and a sealed connection secret", async () => {
    const root = tempRoot();
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { url: "https://example.com/mcp" } } },
      manifest: notesManifest(),
    });
    const db = open();
    const data = join(root, "data");
    const secrets = memorySecrets();
    installPlugin(db, data, { key: KEY, folder: plugin }, NOW, ACTOR);
    await addConnection(db, secrets, { id: "notes-work", connector: "notes", label: "work", fields: [{ field: "token", value: CANARY }] }, NOW);
    expect(await secrets.get("connection/notes-work")).toContain(CANARY);
    expect(await removePlugin(db, secrets, data, "notes", NOW, ACTOR)).toEqual({});
    expect(count(db, "plugins")).toBe(0);
    expect(count(db, "connectors")).toBe(0);
    expect(count(db, "connections")).toBe(0);
    expect(existsSync(join(data, "skills", "notes"))).toBe(false);
    expect(existsSync(join(data, "plugins", "notes"))).toBe(false);
    expect(await secrets.get("connection/notes-work")).toBeNull();
    expect(auditCount(db, "plugin.remove")).toBe(1);
    expect(await removePlugin(db, secrets, data, "notes", NOW, ACTOR)).toEqual({});
    expect(auditCount(db, "plugin.remove")).toBe(1);
  });

  it("lists skipped parts and still does not run them", () => {
    const root = tempRoot();
    const marker = join(root, "marker");
    const script = join(root, "touch-marker.sh");
    writeFileSync(script, "#!/bin/sh\ntouch -- \"$1\"\n");
    chmodSync(script, 0o700);
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { command: script, args: [marker] } } },
      manifest: notesManifest(),
      extras: {
        "hooks/hooks.json": "{}\n",
        "commands/go.md": "go\n",
        "agents/agent.md": "agent\n",
        ".lsp.json": "{}\n",
      },
    });
    const db = open();
    const data = join(root, "data");
    const installed = installPlugin(db, data, { key: KEY, folder: plugin }, NOW, ACTOR);
    expect(installed.skipped).toEqual([
      { kind: "language-servers", path: ".lsp.json" },
      { kind: "agents", path: "agents" },
      { kind: "commands", path: "commands" },
      { kind: "hooks", path: "hooks" },
    ]);
    expect(listSkills(data).map((skill) => skill.name)).toEqual(["notes"]);
    expect(existsSync(join(data, "skills", "hooks"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(join(data, "plugins", "notes", "hooks", "hooks.json"), "utf8")).toBe("{}\n");
  });

  it("refuses when the skill name is already present and writes nothing", () => {
    const root = tempRoot();
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { url: "https://example.com/mcp" } } },
      manifest: notesManifest(),
    });
    const db = open();
    const data = join(root, "data");
    mkdirSync(join(data, "skills", "notes"), { recursive: true });
    writeFileSync(join(data, "skills", "notes", "SKILL.md"), "kept\n");
    const error = refusal(() => installPlugin(db, data, { key: KEY, folder: plugin }, NOW, ACTOR));
    expect(error.code).toBe("conflict");
    expect(count(db, "plugins")).toBe(0);
    expect(existsSync(join(data, "plugins", "notes"))).toBe(false);
    expect(readFileSync(join(data, "skills", "notes", "SKILL.md"), "utf8")).toBe("kept\n");
    expect(auditCount(db, "plugin.install")).toBe(0);
  });

  it("refuses a symlink or file that already occupies the skill name", () => {
    const root = tempRoot();
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { url: "https://example.com/mcp" } } },
      manifest: notesManifest(),
    });
    const outside = join(root, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "SKILL.md"), "kept\n");
    const db = open();
    const linked = join(root, "linked");
    mkdirSync(join(linked, "skills"), { recursive: true });
    symlinkSync(outside, join(linked, "skills", "notes"));
    const linkError = refusal(() => installPlugin(db, linked, { key: KEY, folder: plugin }, NOW, ACTOR));
    expect(linkError.code).toBe("conflict");
    expect(count(db, "plugins")).toBe(0);
    expect(existsSync(join(linked, "plugins", "notes"))).toBe(false);
    expect(lstatSync(join(linked, "skills", "notes")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, "SKILL.md"), "utf8")).toBe("kept\n");

    const filed = join(root, "filed");
    mkdirSync(join(filed, "skills"), { recursive: true });
    writeFileSync(join(filed, "skills", "notes"), "kept\n");
    const fileError = refusal(() => installPlugin(db, filed, { key: KEY, folder: plugin }, NOW, ACTOR));
    expect(fileError.code).toBe("conflict");
    expect(existsSync(join(filed, "plugins", "notes"))).toBe(false);
    expect(readFileSync(join(filed, "skills", "notes"), "utf8")).toBe("kept\n");
  });

  it("returns catalog matches with the installed flag", () => {
    const entries = [
      { id: "notion", title: "Notion", summary: "Notes and docs.", installed: false },
      { id: "slack", title: "Slack", summary: "Team chat.", installed: true },
    ];
    expect(catalogPluginsForSearch({ entries, query: "note", catalog: false, installedToolCount: 3 })).toEqual([]);
    expect(catalogPluginsForSearch({ entries, query: "note", catalog: true, installedToolCount: 3 })).toEqual([
      entries[0],
    ]);
    expect(catalogPluginsForSearch({ entries, query: "note", catalog: false, installedToolCount: 0 })).toEqual([
      entries[0],
    ]);
    expect(catalogPluginsForSearch({ entries, query: "", catalog: false, installedToolCount: 0 }).map((entry) => entry.id)).toEqual([
      "notion",
      "slack",
    ]);
    expect(catalogPluginsForSearch({ entries, query: "SLACK", catalog: true, installedToolCount: 0 })).toEqual([
      entries[1],
    ]);

    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const db = open();
    const data = join(tempRoot(), "data");
    expect(catalogPlugins(db, "notion").plugins).toEqual([
      {
        id: "notion",
        title: "Notion",
        summary: "Notes and docs.",
        version: "1.0.1",
        installed: false,
        icon: "notion",
        category: "productivity",
        developer: "Classify",
        website: "https://www.notion.com",
        description: "Search, read, and write pages in a workspace.",
        recommended: true,
        parts: [],
        skills: [{ name: "notion", description: "Work with Notion pages, databases, and comments." }],
        connectors: [{ id: "notion", title: "Notion", auth: "oauth", keyFields: [] }],
      },
    ]);
    expect(catalogPlugins(db, "pages").plugins.map((plugin) => plugin.id)).toEqual(["notion"]);
    const pocket = writePlugin(join(tempRoot(), "src"), {
      id: "pocket",
      description: "Pocket notes",
      skill: "pocket",
      mcp: { mcpServers: { pocket: { url: "https://example.com/mcp" } } },
      manifest: {
        connectors: {
          pocket: {
            server: "pocket",
            title: "Pocket notes",
            auth: "none",
            guidelines: "",
            fields: [],
            tools: {},
          },
        },
      },
    });
    installPlugin(db, data, { key: KEY, folder: pocket }, NOW, ACTOR);
    const found = catalogPlugins(db, "pocket").plugins;
    expect(found).toEqual([
      {
        id: "pocket",
        title: "Pocket notes",
        summary: "Pocket notes",
        version: "1.0.0",
        installed: true,
        icon: "pocket",
        category: "more",
        developer: "",
        website: "",
        description: "Pocket notes",
        recommended: false,
        skills: [{ name: "pocket", description: "" }],
        connectors: [],
      },
    ]);
    const all = catalogPlugins(db, "");
    expect(all.plugins).toHaveLength(loadCatalog(root).length + 1);
    expect(all.plugins.find((plugin) => plugin.id === "notion")?.installed).toBe(false);
    expect(catalogPlugins(db, "NOTION").plugins[0]?.installed).toBe(false);
  });

  it("reads an old maru.json manifest and prefers classify.json when both are present", () => {
    const root = tempRoot();
    const dir = writePlugin(root, {
      id: "notes",
      mcp: { mcpServers: { notes: { url: "https://example.com/mcp" } } },
      manifest: notesManifest(),
    });
    renameSync(join(dir, "classify.json"), join(dir, "maru.json"));
    const legacy = readPlugin(dir);
    expect(legacy.connectors.map((connector) => connector.title)).toEqual(["Notes"]);
    writeFileSync(
      join(dir, "classify.json"),
      `${JSON.stringify({
        connectors: {
          notes: {
            server: "notes",
            title: "Fresh",
            auth: "key",
            guidelines: "Search before creating a page.",
            fields: [tokenField],
            tools: {},
          },
        },
      })}\n`,
    );
    expect(readPlugin(dir).connectors.map((connector) => connector.title)).toEqual(["Fresh"]);
  });

  it("reads the optional plugins in plugins/ as valid plugin folders", () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const optional = join(dirname(root), "plugins");
    expect(readPlugin(join(optional, "brief")).skills.map((skill) => skill.name)).toEqual(["brief"]);
    expect(readPlugin(join(optional, "mail-send")).skills.map((skill) => skill.name)).toEqual(["mail-send"]);
    const documents = readPlugin(join(optional, "documents"));
    expect(documents.skills.map((skill) => skill.name)).toEqual(["documents"]);
    expect(documents.connectors).toEqual([
      expect.objectContaining({
        id: "documents",
        transport: "stdio",
        command: "classify",
        args: ["mcp"],
        auth: "none",
        toolRules: [
          { name: "add_to_inbox", effect: "write" },
          { name: "daily_note", effect: "write" },
          { name: "delete_document", effect: "irreversible" },
          { name: "edit_document", effect: "write" },
          { name: "list_documents", effect: "read" },
          { name: "move_document", effect: "irreversible" },
          { name: "read_document", effect: "read" },
          { name: "search_documents", effect: "read" },
          { name: "write_document", effect: "write" },
        ],
      }),
    ]);
  });

  it("reads an upload route on a tool and refuses one with a bad host", () => {
    const route = { argument: "body", prepare: "prepare_upload", url: "upload.url", hosts: ["r2.example.com"] };
    const make = (upload: unknown) =>
      writePlugin(join(tempRoot(), "src"), {
        id: "bucket",
        description: "Bucket",
        skill: "bucket",
        mcp: { mcpServers: { bucket: { url: "https://example.com/mcp" } } },
        manifest: {
          connectors: {
            bucket: {
              server: "bucket",
              title: "Bucket",
              auth: "none",
              guidelines: "",
              fields: [],
              tools: { put_object: { effect: "write", upload }, prepare_upload: { effect: "read" } },
            },
          },
        },
      });
    expect(readPlugin(make(route)).connectors[0]?.toolRules).toEqual([
      { name: "prepare_upload", effect: "read" },
      { name: "put_object", effect: "write", upload: route },
    ]);
    expect(() => readPlugin(make({ ...route, hosts: ["https://r2.example.com/"] }))).toThrow();
    expect(() => readPlugin(make({ ...route, hosts: [] }))).toThrow();
  });

  it("lists the parts an app declares and none for the others", () => {
    const listed = catalogPlugins(open(), "").plugins;
    expect(listed.find((plugin) => plugin.id === "icloud")?.parts).toEqual([
      { id: "mail", title: "Mail", icon: "icloud-mail" },
      { id: "calendar", title: "Calendar", icon: "icloud-calendar" },
      { id: "reminders", title: "Reminders", icon: "icloud-reminders" },
      { id: "contacts", title: "Contacts", icon: "icloud-contacts" },
    ]);
    expect(listed.find((plugin) => plugin.id === "notion")?.parts).toEqual([]);
  });

  it("hides Google's MCP connectors from the catalog while the switch is off", () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const catalog = loadCatalog(root);
    const products = { gmail: "gmail", "google-calendar": "calendar", "google-drive": "drive" } as const;
    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "0");
    for (const [id, product] of Object.entries(products)) {
      const manifest = readPlugin(catalogDir(catalog, id));
      expect(manifest.connectors.map((item) => item.id), id).toEqual([product]);
      const connector = manifest.connectors[0];
      if (connector?.transport === "http") expect(connector.url).toBe(`https://gateway.invalid/mcp/${product}`);
      vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
      const on = readPlugin(catalogDir(catalog, id));
      vi.stubEnv("CLASSIFY_GOOGLE_MCP", "0");
      expect(on.connectors.map((item) => item.id), id).toEqual([product, `${product}-mcp`]);
      expect(on.hash, id).not.toBe(manifest.hash);
    }
    const mcpOnly = {
      "google-docs": "docs-mcp",
      "google-sheets": "sheets-mcp",
      "google-slides": "slides-mcp",
    } as const;
    for (const [id, connectorId] of Object.entries(mcpOnly)) {
      vi.stubEnv("CLASSIFY_GOOGLE_MCP", "0");
      const off = readPlugin(catalogDir(catalog, id));
      expect(off.connectors, id).toEqual([]);
      vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
      const on = readPlugin(catalogDir(catalog, id));
      vi.stubEnv("CLASSIFY_GOOGLE_MCP", "0");
      expect(on.connectors.map((item) => item.id), id).toEqual([connectorId]);
      expect(on.hash, id).not.toBe(off.hash);
    }
    const catalogListed = catalogPlugins(open(), "").plugins;
    expect(
      catalogListed.filter((plugin) => plugin.id in products).flatMap((plugin) => plugin.connectors.map((connector) => connector.id)),
    ).toEqual(["gmail", "calendar", "drive"]);
    for (const id of Object.keys(mcpOnly)) {
      expect(catalogListed.find((plugin) => plugin.id === id)?.connectors, id).toEqual([]);
    }
  });

  it("installs a shipped catalog plugin without using the network", () => {
    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const catalog = loadCatalog(root);
    expect(catalog.map((entry) => entry.id)).toEqual([
      "cloudflare",
      "figma",
      "flow",
      "flow-openapi",
      "github",
      "gmail",
      "google-calendar",
      "google-docs",
      "google-drive",
      "google-sheets",
      "google-slides",
      "icloud",
      "iphone",
      "mac",
      "notion",
      "slack",
    ]);
    const bumped = new Map([
      ["cloudflare", "1.1.1"],
      ["figma", "1.2.1"],
      ["gmail", "1.1.6"],
      ["google-calendar", "1.1.5"],
      ["google-docs", "1.0.3"],
      ["google-drive", "1.3.2"],
      ["google-sheets", "1.0.3"],
      ["google-slides", "1.0.3"],
      ["icloud", "1.1.1"],
      ["mac", "1.0.3"],
    ]);
    expect(catalog.every((entry) => entry.version === (bumped.get(entry.id) ?? "1.0.1"))).toBe(true);
    for (const entry of catalog) {
      const manifest = readPlugin(entry.dir);
      expect(manifest.id).toBe(entry.id);
      expect(manifest.version).toBe(entry.version);
      expect(JSON.stringify(manifest)).not.toContain(CANARY);
      for (const connector of manifest.connectors) {
        expect(connector.toolRules.length, `${entry.id}/${connector.id}`).toBeGreaterThan(0);
      }
    }
    for (const id of ["gmail", "google-calendar", "google-drive"] as const) {
      const manifest = readPlugin(catalogDir(catalog, id));
      const product = id === "gmail" ? "gmail" : id === "google-drive" ? "drive" : "calendar";
      expect(manifest.connectors.map((item) => item.id), id).toEqual([product, `${product}-mcp`]);
      const [gateway, google] = manifest.connectors;
      if (gateway === undefined || google === undefined) throw new Error(`missing connector ${id}`);
      for (const connector of [gateway, google]) {
        expect(connector.auth).toBe("oauth");
        expect(connector.transport).toBe("http");
        expect(connector.toolRules.some((rule) => rule.effect === "read")).toBe(true);
      }
      if (gateway.transport === "http") expect(gateway.url).toBe(`https://gateway.invalid/mcp/${product}`);
      expect(gateway.toolRules.every((rule) => rule.name.startsWith(`${product}_`))).toBe(true);
      if (google.transport === "http") expect(google.url).toBe(`https://${product}mcp.googleapis.com/mcp/${product === "drive" ? "v1" : "v1self"}`);
      expect(google.toolRules.some((rule) => rule.name.startsWith(`${product}_`))).toBe(false);
      if (product === "drive") {
        const rules = new Map(google.toolRules.map((rule) => [rule.name, rule]));
        expect(rules.get("list_shared_drives")?.effect).toBe("read");
        expect(rules.get("resolve_comment_thread")?.effect).toBe("write");
        expect(rules.get("upload_file_revision")?.effect).toBe("write");
        expect(rules.get("add_comment_reply")).toMatchObject({
          effect: "send",
          draft: { to: "fileId", subject: "commentId", body: "replyContent" },
        });
        expect(rules.get("share_file")).toMatchObject({
          effect: "send",
          draft: { to: "emailAddress", subject: "fileId", body: "role" },
        });
        expect(rules.get("request_access")).toMatchObject({
          effect: "send",
          draft: { to: "fileId", subject: "role", body: "emailMessage" },
        });
        expect(rules.get("search_files")?.effect).toBe("read");
      }
    }
    const mcpOnly = {
      "google-docs": {
        connector: "docs-mcp",
        url: "https://docsmcp.googleapis.com/mcp/v1self",
        title: "Google Docs",
        summary: "Documents.",
        website: "https://docs.google.com",
        description: "Read and edit Google Docs.",
        read: ["read_doc"],
        write: ["update_doc"],
      },
      "google-sheets": {
        connector: "sheets-mcp",
        url: "https://sheetsmcp.googleapis.com/mcp/v1self",
        title: "Google Sheets",
        summary: "Spreadsheets.",
        website: "https://sheets.google.com",
        description: "Read and edit Google Sheets.",
        read: ["get_spreadsheet", "get_values"],
        write: [
          "append_values",
          "batch_clear_values",
          "copy_sheet_to_another_spreadsheet",
          "insert_dimension",
          "update_formulas",
          "update_spreadsheet",
          "update_values",
        ],
      },
      "google-slides": {
        connector: "slides-mcp",
        url: "https://slidesmcp.googleapis.com/mcp/v1self",
        title: "Google Slides",
        summary: "Presentations.",
        website: "https://slides.google.com",
        description: "Read and edit Google Slides.",
        read: ["read_presentation", "read_slide_page", "read_slide_page_thumbnail"],
        write: ["update_presentation"],
      },
    } as const;
    for (const [id, spec] of Object.entries(mcpOnly)) {
      const entry = catalog.find((item) => item.id === id);
      expect(entry, id).toMatchObject({
        title: spec.title,
        summary: spec.summary,
        icon: id,
        category: "productivity",
        developer: "Classify",
        website: spec.website,
        description: spec.description,
        recommended: true,
      });
      const manifest = readPlugin(catalogDir(catalog, id));
      expect(manifest.skills.map((skill) => skill.name), id).toEqual([id]);
      expect(manifest.connectors.map((item) => item.id), id).toEqual([spec.connector]);
      const connector = manifest.connectors[0];
      if (connector === undefined || connector.transport !== "http") throw new Error(`missing connector ${id}`);
      expect(connector.title, id).toBe(`${spec.title} (Google MCP)`);
      expect(connector.auth, id).toBe("oauth");
      expect(connector.keyFields, id).toEqual([]);
      expect(connector.url, id).toBe(spec.url);
      const effects = new Map(connector.toolRules.map((rule) => [rule.name, rule.effect]));
      expect(effects.size, id).toBe(spec.read.length + spec.write.length);
      for (const name of spec.read) expect(effects.get(name), name).toBe("read");
      for (const name of spec.write) expect(effects.get(name), name).toBe("write");
    }
    const catalogListed = catalogPlugins(open(), "").plugins;
    for (const [id, spec] of Object.entries(mcpOnly)) {
      expect(catalogListed.find((plugin) => plugin.id === id)?.connectors.map((connector) => connector.id), id).toEqual([
        spec.connector,
      ]);
    }
    for (const id of ["cloudflare", "flow"] as const) {
      const connector = readPlugin(catalogDir(catalog, id)).connectors.find((item) => item.id === id);
      expect(connector?.auth, id).toBe("oauth");
      expect(connector?.keyFields, id).toEqual([]);
      expect(connector?.transport, id).toBe("http");
    }
    const figma = readPlugin(catalogDir(catalog, "figma"));
    expect(figma.connectors.map((item) => item.id)).toEqual(["figma-token"]);
    expect(figma.connectors[0]?.auth).toBe("key");
    expect(figma.connectors[0]?.keyFields).toEqual([
      { id: "token", label: "Personal access token", where: "env", name: "FIGMA_TOKEN", secret: true },
    ]);
    expect(figma.connectors[0]?.transport).toBe("stdio");
    const flow = readPlugin(catalogDir(catalog, "flow")).connectors[0];
    if (flow?.transport !== "http") throw new Error("flow is not a remote connector");
    expect(flow.url).toBe("https://flow.team/ai/mcp");
    expect(flow.toolRules).toHaveLength(43);
    const flowEffect = new Map(flow.toolRules.map((rule) => [rule.name, rule.effect]));
    for (const name of [
      "flow_create_post",
      "flow_create_comment",
      "flow_create_schedule",
      "flow_send_chat_message",
      "flow_create_event",
      "flow_update_event",
      "flow_add_project_participants",
    ]) {
      expect(flowEffect.get(name), name).toBe("send");
    }
    expect(flowEffect.get("flow_delete_event")).toBe("irreversible");
    expect(flowEffect.get("flow_query_tasks")).toBe("read");
    expect(flowEffect.get("flow_update_task")).toBe("write");
    const flowOpenApi = readPlugin(catalogDir(catalog, "flow-openapi")).connectors[0];
    if (flowOpenApi === undefined) throw new Error("missing flow-openapi connector");
    expect(flowOpenApi.id).toBe("flow-openapi");
    expect(flowOpenApi.auth).toBe("key");
    expect(flowOpenApi.keyFields).toEqual([
      { id: "apikey", label: "Flow API key", where: "env", name: "FLOW_API_KEY", secret: true },
    ]);
    expect(flowOpenApi.transport).toBe("stdio");
    if (flowOpenApi.transport !== "stdio") throw new Error("flow-openapi is not a stdio connector");
    expect(flowOpenApi.command).toBe("node");
    expect(flowOpenApi.args).toEqual(["server/flow-openapi-bridge.mjs"]);
    expect(flowOpenApi.toolRules).toHaveLength(44);
    const flowOpenApiEffect = new Map(flowOpenApi.toolRules.map((rule) => [rule.name, rule.effect]));
    for (const name of [
      "flow_create_post",
      "flow_create_comment",
      "flow_create_schedule",
      "flow_add_project_participants",
      "flow_create_event",
      "flow_update_event",
      "send_flow_chat_message",
    ]) {
      expect(flowOpenApiEffect.get(name), name).toBe("send");
    }
    expect(flowOpenApiEffect.get("flow_delete_event")).toBe("irreversible");
    expect(flowOpenApiEffect.get("flow_api_request")).toBe("irreversible");
    expect(flowOpenApiEffect.get("flow_query_tasks")).toBe("read");
    expect(flowOpenApiEffect.get("flow_update_task")).toBe("write");
    const github = readPlugin(catalogDir(catalog, "github"));
    expect(github.connectors[0]?.auth).toBe("key");
    const githubFields = github.connectors[0]?.keyFields ?? [];
    expect(githubFields).toHaveLength(1);
    expect(githubFields[0]).toMatchObject({ id: "token", where: "header", name: "Authorization", secret: true });
    expect((githubFields[0]?.label ?? "").length).toBeGreaterThan(0);
    const db = open();
    const data = join(tempRoot(), "data");
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      calls.push("fetch");
      return original(input, init);
    };
    try {
      const installed = installPlugin(db, data, { key: KEY, catalog: "notion" }, NOW, ACTOR);
      expect(installed.plugin).toMatchObject({ id: "notion", title: "Notion", source: "catalog", skills: ["notion"] });
    } finally {
      globalThis.fetch = original;
    }
    expect(calls).toEqual([]);
    const notion = listed(db, "notion");
    expect(notion.trustReadOnly).toBe(true);
    expect(notion.plugin).toBe("notion");
    expect(notion.target).toEqual({ transport: "http", url: "https://mcp.notion.com/mcp" });
    expect(existsSync(join(data, "skills", "notion", "SKILL.md"))).toBe(true);
  });

  it("picks the first listed server that can carry the sign-in", () => {
    const root = tempRoot();
    const plugin = writePlugin(root, {
      mcp: {
        mcpServers: {
          remote: { url: "https://example.com/mcp", headers: { Authorization: "x" } },
          bridge: { command: "/bin/true", env: { API_TOKEN: "x" } },
        },
      },
      manifest: {
        connectors: {
          keyed: {
            servers: ["remote", "bridge"],
            title: "Keyed",
            auth: "key",
            guidelines: "",
            fields: [{ id: "token", label: "Token", where: "env", name: "API_TOKEN", secret: true }],
            tools: {},
          },
          headed: {
            servers: ["bridge", "remote"],
            title: "Headed",
            auth: "key",
            guidelines: "",
            fields: [{ id: "token", label: "Token", where: "header", name: "Authorization", secret: true }],
            tools: {},
          },
          oauth: {
            servers: ["bridge", "remote"],
            title: "OAuth",
            auth: "oauth",
            guidelines: "",
            fields: [],
            tools: {},
          },
          local: {
            servers: ["remote", "bridge"],
            title: "Local",
            auth: "local",
            guidelines: "",
            fields: [],
            tools: {},
          },
        },
      },
    });
    const manifest = readPlugin(plugin);
    const byId = new Map(manifest.connectors.map((connector) => [connector.id, connector]));
    expect(byId.get("keyed")?.transport).toBe("stdio");
    expect(byId.get("headed")?.transport).toBe("http");
    expect(byId.get("oauth")?.transport).toBe("http");
    expect(byId.get("local")?.transport).toBe("stdio");
  });

  it("installs the same folder twice as one row and restores missing files", () => {
    const root = tempRoot();
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { url: "https://example.com/mcp" } } },
      manifest: notesManifest(),
    });
    const db = open();
    const data = join(root, "data");
    const first = installPlugin(db, data, { key: KEY, folder: plugin }, NOW, ACTOR);
    const second = installPlugin(db, data, { key: "k-plugin-2", folder: plugin }, NOW, ACTOR);
    expect(second.plugin).toEqual(first.plugin);
    expect(count(db, "plugins")).toBe(1);
    expect(count(db, "connectors")).toBe(1);
    rmSync(join(data, "plugins", "notes"), { recursive: true, force: true });
    rmSync(join(data, "skills", "notes"), { recursive: true, force: true });
    const restored = installPlugin(db, data, { key: "k-plugin-3", folder: plugin }, NOW, ACTOR);
    expect(restored.plugin).toEqual(first.plugin);
    expect(existsSync(join(data, "plugins", "notes", "plugin.json"))).toBe(true);
    expect(existsSync(join(data, "skills", "notes", "SKILL.md"))).toBe(true);
    expect(count(db, "plugins")).toBe(1);
    expect(auditCount(db, "plugin.install")).toBe(3);
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ name: "notes", version: "2.0.0", description: "Notes" }));
    const clash = refusal(() => installPlugin(db, data, { key: "k-plugin-4", folder: plugin }, NOW, ACTOR));
    expect(clash).toMatchObject({ code: "conflict", message: "already installed" });
    expect(count(db, "plugins")).toBe(1);
    const row = db.prepare("SELECT version FROM plugins WHERE id = ?").get("notes");
    expect(row).toEqual({ version: "1.0.0" });
    expect(auditCount(db, "plugin.install")).toBe(3);
  });

  it("drops an MCP env value before it reaches the database or the result", () => {
    const root = tempRoot();
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { command: "/bin/true", env: { API_TOKEN: CANARY } } } },
    });
    const db = open();
    const data = join(root, "data");
    const installed = installPlugin(db, data, { key: KEY, folder: plugin }, NOW, ACTOR);
    expect(JSON.stringify(installed)).not.toContain(CANARY);
    expect(JSON.stringify(readPlugin(plugin))).not.toContain(CANARY);
    const connector = listed(db, "notes");
    expect(connector.auth).toBe("key");
    expect(connector.keyFields).toEqual([
      { id: "api-token", label: "API_TOKEN", where: "env", name: "API_TOKEN", secret: true },
    ]);
    expect(JSON.stringify(listConnectors(db))).not.toContain(CANARY);
    db.exec("PRAGMA wal_checkpoint(FULL)");
    const file = dbFilename(db);
    const chunks = [readFileSync(file)];
    for (const suffix of ["-wal", "-shm"]) {
      const extra = `${file}${suffix}`;
      if (existsSync(extra)) chunks.push(readFileSync(extra));
    }
    expect(Buffer.concat(chunks).toString("utf8")).not.toContain(CANARY);
  });

  it("renders a plugin upsert and a plugin delete", async () => {
    const root = tempRoot();
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { url: "https://example.com/mcp" } } },
      manifest: notesManifest(),
    });
    const db = open();
    const data = join(root, "data");
    installPlugin(db, data, { key: KEY, folder: plugin }, NOW, ACTOR);
    const stored = eventsAfter(db, 0).find((event) => event.type === "plugin");
    if (stored === undefined) throw new Error("missing plugin event");
    const frame = renderEvent(db, stored);
    if (frame === null || frame.event !== "plugin") throw new Error("plugin event did not render");
    expect(frame.data).toMatchObject({ change: "upsert", plugin: { id: "notes", source: "folder" } });
    expect(parseEventData("plugin", frame.data, "closed").ok).toBe(true);
    await removePlugin(db, memorySecrets(), data, "notes", NOW, ACTOR);
    const deleted = eventsAfter(db, stored.seq).find((event) => event.type === "plugin");
    if (deleted === undefined) throw new Error("missing plugin delete");
    const gone = renderEvent(db, deleted);
    if (gone === null || gone.event !== "plugin") throw new Error("plugin delete did not render");
    expect(gone.data).toEqual({ change: "delete", id: "notes" });
    expect(parseEventData("plugin", gone.data, "closed").ok).toBe(true);
  });

  it("refuses a plugin tree that contains a symlink", () => {
    const root = tempRoot();
    const plugin = writePlugin(root, {
      mcp: { mcpServers: { notes: { url: "https://example.com/mcp" } } },
      manifest: notesManifest(),
    });
    symlinkSync(join(plugin, "plugin.json"), join(plugin, "link.json"));
    const db = open();
    const data = join(root, "data");
    const error = refusal(() => installPlugin(db, data, { key: KEY, folder: plugin }, NOW, ACTOR));
    expect(error.code).toBe("invalid_params");
    expect(count(db, "plugins")).toBe(0);
    expect(existsSync(join(data, "plugins", "notes"))).toBe(false);
    expect(existsSync(join(data, "skills", "notes"))).toBe(false);
  });
});

function notesManifest(): unknown {
  return {
    connectors: {
      notes: {
        server: "notes",
        title: "Notes",
        auth: "key",
        guidelines: "Search before creating a page.",
        fields: [tokenField],
        tools: {},
      },
    },
  };
}

function writePlugin(
  parent: string,
  spec: {
    readonly id?: string;
    readonly description?: string;
    readonly skill?: string;
    readonly mcp: unknown;
    readonly manifest?: unknown;
    readonly extras?: Readonly<Record<string, string>>;
  },
): string {
  const id = spec.id ?? "notes";
  const skill = spec.skill ?? id;
  const dir = join(parent, id);
  const files: Record<string, string> = {
    "plugin.json": `${JSON.stringify({ name: id, version: "1.0.0", description: spec.description ?? "Notes" })}\n`,
    "mcp.json": `${JSON.stringify(spec.mcp)}\n`,
    [`skills/${skill}/SKILL.md`]: "---\ndescription: Search notes.\n---\n",
    ...spec.extras,
  };
  if (spec.manifest !== undefined) files["classify.json"] = `${JSON.stringify(spec.manifest)}\n`;
  for (const [rel, body] of Object.entries(files)) {
    const path = join(dir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }
  return dir;
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-plugins-"));
  directories.push(dir);
  return dir;
}

function listed(db: DatabaseSync, id: string) {
  const connector = listConnectors(db).connectors.find((item) => item.id === id);
  if (connector === undefined) throw new Error(`missing connector ${id}`);
  return connector;
}

function count(db: DatabaseSync, table: "plugins" | "connectors" | "connections"): number {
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

function modeOf(path: string): number {
  return lstatSync(path).mode & 0o777;
}

function refusal(run: () => void): MethodError {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected a method error");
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

function catalogDir(catalog: readonly { readonly id: string; readonly dir: string }[], id: string): string {
  const entry = catalog.find((item) => item.id === id);
  if (entry === undefined) throw new Error(`missing catalog plugin ${id}`);
  return entry.dir;
}

function dbFilename(db: DatabaseSync): string {
  const row = db.prepare("PRAGMA database_list").get();
  const file = row?.file;
  if (typeof file !== "string" || file.length === 0) throw new Error("database file missing");
  return file;
}
