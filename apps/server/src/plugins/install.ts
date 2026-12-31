import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync, copyFileSync, chmodSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parse, pluginRecord, type CatalogPlugin, type Params, type PluginRecord, type Result } from "@chaeyn/classify-protocol";
import { writeAudit } from "../approvals/audit.js";
import { removeConnector, type McpClient } from "../connectors/connectors.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { errorCode } from "../daemon/errors.js";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";
import type { Hub } from "../protocol/hub.js";
import { loadCatalog, shippedCatalogRoot } from "./catalog.js";
import { guidelineHash } from "./earlier-guidelines.js";
import { readPlugin, type ParsedConnector, type PluginManifest } from "./read.js";
import { catalogPluginsForSearch } from "./search.js";

const PLUGIN_COLUMNS = "id, version, title, source, manifest_hash, installed_at, skills";
const SKILL_NAME = /^[a-z0-9-]{1,64}$/;

export function installPlugin(
  db: DatabaseSync,
  dataDir: string,
  params: Params<"plugin.install">,
  now: string,
  actor: string,
): Result<"plugin.install"> {
  const catalog = params.catalog;
  const folder = params.folder;
  if ((catalog === undefined) === (folder === undefined)) {
    throw new MethodError("invalid_params", "plugin install needs a catalog id or a folder");
  }
  const source = catalog !== undefined ? "catalog" : "folder";
  const dir = catalog !== undefined ? catalogDir(catalog) : requireFolder(folder);
  const manifest = readPlugin(dir);
  if (source === "catalog" && manifest.id !== catalog) {
    throw new MethodError("invalid_params", "a catalog plugin does not match its folder");
  }
  removeTree(join(dataDir, "plugins", `.tmp-${manifest.id}`));
  for (const skill of manifest.skills) removeTree(join(dataDir, "skills", `.tmp-${skill.name}`));
  const existing = readPluginRecord(db, manifest.id);
  if (existing !== null && existing.hash !== manifest.hash) throw new MethodError("conflict", "already installed");
  if (existing !== null) {
    restoreMissing(dataDir, dir, manifest, existing.skills);
    writeAudit(db, now, actor, "plugin.install", manifest.id);
    return { plugin: existing, skipped: skippedOf(join(dataDir, "plugins", manifest.id), manifest.skipped) };
  }
  assertFree(db, dataDir, manifest);
  const trustReadOnly = source === "catalog";
  const connectors = manifest.connectors.map((connector) => ({ ...connector, trustReadOnly }));
  const pluginDest = join(dataDir, "plugins", manifest.id);
  const pluginStage = join(dataDir, "plugins", `.tmp-${manifest.id}`);
  const skills = manifest.skills.map((skill) => ({
    name: skill.name,
    source: join(dir, "skills", skill.name),
    dest: join(dataDir, "skills", skill.name),
    stage: join(dataDir, "skills", `.tmp-${skill.name}`),
  }));
  const staged: string[] = [];
  try {
    stageCopy(dir, pluginStage);
    staged.push(pluginStage);
    for (const skill of skills) {
      stageCopy(skill.source, skill.stage);
      staged.push(skill.stage);
    }
    withTransaction(db, () => {
      insertPlugin(db, manifest, source, now);
      for (const connector of connectors) insertPluginConnector(db, manifest.id, connector, dataDir);
      for (const connector of connectors) appendEvent(db, { type: "connector", ref: connector.id, createdAt: now });
      appendEvent(db, { type: "plugin", ref: manifest.id, createdAt: now });
      writeAudit(db, now, actor, "plugin.install", manifest.id);
    });
  } catch (error) {
    for (const path of staged) removeTree(path);
    if (error instanceof MethodError) throw error;
    if (isUnique(error)) throw new MethodError("conflict", "already installed", { cause: error });
    throw error;
  }
  publish(pluginStage, pluginDest);
  for (const skill of skills) publish(skill.stage, skill.dest);
  const plugin = readPluginRecord(db, manifest.id);
  if (plugin === null) throw new Error("plugin insert did not return a row");
  return { plugin, skipped: manifest.skipped };
}

export async function removePlugin(
  db: DatabaseSync,
  secrets: SecretStore,
  dataDir: string,
  id: string,
  now: string,
  actor: string,
  mcp?: McpClient,
  hub?: Hub,
): Promise<Record<string, never>> {
  const row = readPluginRecord(db, id);
  const folder = join(dataDir, "plugins", id);
  const folderInfo = lstatOrNull(folder);
  if (row === null && folderInfo === null) return {};
  let skills: readonly string[] = [];
  if (row !== null) {
    skills = row.skills;
    const connectorIds = db
      .prepare("SELECT id FROM connectors WHERE plugin_id = ? ORDER BY id")
      .all(id)
      .map((entry) => text(entry, "id"));
    for (const connectorId of connectorIds) await removeConnector(db, secrets, connectorId, now, mcp, dataDir, hub);
    withTransaction(db, () => {
      if (readPluginRecord(db, id) === null) return;
      db.prepare("DELETE FROM plugins WHERE id = ?").run(id);
      appendEvent(db, { type: "plugin", ref: id, createdAt: now });
    });
  } else if (folderInfo !== null && folderInfo.isDirectory()) {
    skills = skillNamesIn(folder);
  }
  let removedFile = false;
  for (const name of skills) {
    const skillPath = join(dataDir, "skills", name);
    const info = lstatOrNull(skillPath);
    if (info === null || !info.isDirectory()) continue;
    removeTree(skillPath);
    removedFile = true;
  }
  if (lstatOrNull(folder) !== null) {
    removeTree(folder);
    removedFile = true;
  }
  if (row !== null || removedFile) writeAudit(db, now, actor, "plugin.remove", id);
  return {};
}

export function catalogPlugins(db: DatabaseSync, query: string): Result<"plugin.catalog"> {
  const root = shippedCatalogRoot();
  const loaded = root === null ? [] : loadCatalog(root);
  const installed = listPluginRecords(db);
  const installedIds = new Set(installed.map((plugin) => plugin.id));
  const catalogIds = new Set(loaded.map((entry) => entry.id));
  const catalogEntries = loaded.map((entry) => catalogEntryPlugin(entry, installedIds.has(entry.id)));
  const extras = installed
    .filter((plugin) => !catalogIds.has(plugin.id))
    .map((plugin) => extraCatalogPlugin(plugin));
  const plugins = [...listedMatches(catalogEntries, query), ...listedMatches(extras, query)].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  return { plugins: plugins.slice(0, 200) };
}

export function placeCatalogTree(source: string, dest: string, stage: string): void {
  place(source, dest, stage);
}

export function removeInstalledTree(target: string): void {
  removeTree(target);
}

export function catalogTreeIsDirectory(target: string): boolean {
  return isRealDirectory(target);
}

export function insertCatalogPluginRow(db: DatabaseSync, manifest: PluginManifest, now: string): void {
  insertPlugin(db, manifest, "catalog", now);
}

export function readPluginRecord(db: DatabaseSync, id: string): PluginRecord | null {
  const row = db.prepare(`SELECT ${PLUGIN_COLUMNS} FROM plugins WHERE id = ?`).get(id);
  return row === undefined ? null : toPlugin(row);
}

function catalogEntryPlugin(entry: ReturnType<typeof loadCatalog>[number], installed: boolean): CatalogPlugin {
  const manifest = readPlugin(entry.dir);
  return {
    id: entry.id,
    title: entry.title,
    summary: entry.summary,
    version: entry.version,
    installed,
    icon: entry.icon,
    category: entry.category,
    developer: entry.developer,
    website: entry.website,
    description: entry.description,
    recommended: entry.recommended,
    parts: entry.parts,
    skills: manifest.skills.map((skill) => ({ name: skill.name, description: skill.description })),
    connectors: manifest.connectors.map((connector) => ({
      id: connector.id,
      title: connector.title,
      auth: connector.auth,
      keyFields: connector.keyFields.map((field) => ({ id: field.id, label: field.label, secret: field.secret })),
    })),
  };
}

function extraCatalogPlugin(plugin: PluginRecord): CatalogPlugin {
  return {
    id: plugin.id,
    title: plugin.title,
    summary: plugin.title,
    version: plugin.version,
    installed: true,
    icon: plugin.id,
    category: "more",
    developer: "",
    website: "",
    description: plugin.title,
    recommended: false,
    skills: plugin.skills.map((name) => ({ name, description: "" })),
    connectors: [],
  };
}

function listedMatches(entries: readonly CatalogPlugin[], query: string): CatalogPlugin[] {
  const matched = catalogPluginsForSearch({ entries, query, catalog: true, installedToolCount: 0 });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const result: CatalogPlugin[] = [];
  for (const match of matched) {
    const full = byId.get(match.id);
    if (full !== undefined) result.push(full);
  }
  return result;
}

function catalogDir(id: string): string {
  const root = shippedCatalogRoot();
  if (root === null) throw new MethodError("not_found", `no catalog plugin ${id}`);
  const entry = loadCatalog(root).find((item) => item.id === id);
  if (entry === undefined) throw new MethodError("not_found", `no catalog plugin ${id}`);
  return entry.dir;
}

function requireFolder(folder: string | undefined): string {
  if (folder === undefined) throw new MethodError("invalid_params", "plugin install needs a catalog id or a folder");
  if (!isAbsolute(folder)) throw new MethodError("invalid_params", "folder must be an absolute path");
  return folder;
}

function assertFree(db: DatabaseSync, dataDir: string, manifest: PluginManifest): void {
  for (const connector of manifest.connectors) {
    const owner = connectorOwner(db, connector.id);
    if (owner === undefined) continue;
    if (owner !== manifest.id) throw new MethodError("conflict", `connector ${connector.id} is already installed`);
    throw new MethodError("conflict", "already installed");
  }
  for (const skill of manifest.skills) {
    if (lstatOrNull(join(dataDir, "skills", skill.name)) !== null) {
      throw new MethodError("conflict", `skill ${skill.name} is already installed`);
    }
  }
}

function connectorOwner(db: DatabaseSync, id: string): string | null | undefined {
  const row = db.prepare("SELECT plugin_id FROM connectors WHERE id = ?").get(id);
  if (row === undefined) return undefined;
  return textOrNull(row, "plugin_id");
}

function restoreMissing(dataDir: string, source: string, manifest: PluginManifest, skills: readonly string[]): void {
  const dest = join(dataDir, "plugins", manifest.id);
  if (!isRealDirectory(dest)) place(source, dest, join(dataDir, "plugins", `.tmp-${manifest.id}`));
  for (const name of skills) {
    const skillDest = join(dataDir, "skills", name);
    if (lstatOrNull(skillDest) !== null) continue;
    place(join(source, "skills", name), skillDest, join(dataDir, "skills", `.tmp-${name}`));
  }
}

function skippedOf(installed: string, fallback: PluginManifest["skipped"]): PluginManifest["skipped"] {
  try {
    return readPlugin(installed).skipped;
  } catch (error) {
    if (error instanceof MethodError) return fallback;
    throw error;
  }
}

function insertPlugin(db: DatabaseSync, manifest: PluginManifest, source: "catalog" | "folder", now: string): void {
  const skills = manifest.skills.map((skill) => skill.name);
  const parsed = parse(pluginRecord, {
    id: manifest.id,
    version: manifest.version,
    title: manifest.title,
    source,
    hash: manifest.hash,
    installedAt: now,
    skills,
  });
  if (!parsed.ok) throw new MethodError("invalid_params", "the plugin manifest is invalid");
  db.prepare(
    `INSERT INTO plugins (id, version, title, source, manifest_hash, installed_at, skills)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(parsed.value.id, parsed.value.version, parsed.value.title, parsed.value.source, parsed.value.hash, parsed.value.installedAt, JSON.stringify(parsed.value.skills));
}

export function insertPluginConnector(db: DatabaseSync, pluginId: string, connector: ParsedConnector, dataDir: string): void {
  const trust = connector.trustReadOnly ? 1 : 0;
  if (connector.transport === "http") {
    db.prepare(
      `INSERT INTO connectors (
        id, title, plugin_id, transport, url, command, args, cwd, auth,
        key_fields, guidelines, guidelines_origin, tool_rules, trust_read_only, default_connection_id, enabled
      ) VALUES (?, ?, ?, 'http', ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, NULL, 1)`,
    ).run(
      connector.id,
      connector.title,
      pluginId,
      connector.url,
      connector.auth,
      JSON.stringify(connector.keyFields),
      connector.guidelines,
      guidelineHash(connector.guidelines),
      JSON.stringify(connector.toolRules),
      trust,
    );
    return;
  }
  db.prepare(
    `INSERT INTO connectors (
      id, title, plugin_id, transport, url, command, args, cwd, auth,
      key_fields, guidelines, guidelines_origin, tool_rules, trust_read_only, default_connection_id, enabled
    ) VALUES (?, ?, ?, 'stdio', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)`,
  ).run(
    connector.id,
    connector.title,
    pluginId,
    connector.command,
    JSON.stringify(connector.args),
    storedCwd(connector.cwd, dataDir, pluginId),
    connector.auth,
    JSON.stringify(connector.keyFields),
    connector.guidelines,
    guidelineHash(connector.guidelines),
    JSON.stringify(connector.toolRules),
    trust,
  );
}

export function storedCwd(cwd: string | null, dataDir: string, pluginId: string): string {
  const pluginDir = join(dataDir, "plugins", pluginId);
  const resolved = cwd === null ? pluginDir : isAbsolute(cwd) ? cwd : resolve(pluginDir, cwd);
  const inside = relative(resolve(dataDir), resolved);
  const stored = inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? resolved : inside;
  if (stored.length < 1 || stored.length > 1024) throw new MethodError("invalid_params", "cwd is too long");
  return stored;
}

function listPluginRecords(db: DatabaseSync): PluginRecord[] {
  return db
    .prepare(`SELECT ${PLUGIN_COLUMNS} FROM plugins ORDER BY id`)
    .all()
    .map((row) => toPlugin(row));
}

function toPlugin(row: Row): PluginRecord {
  const id = text(row, "id");
  const parsed = parse(pluginRecord, {
    id,
    version: text(row, "version"),
    title: text(row, "title"),
    source: text(row, "source"),
    hash: text(row, "manifest_hash"),
    installedAt: text(row, "installed_at"),
    skills: JSON.parse(text(row, "skills")) as unknown,
  });
  if (!parsed.ok) throw new Error(`stored plugin ${id} is invalid`);
  return parsed.value;
}

function skillNamesIn(folder: string): string[] {
  const root = join(folder, "skills");
  const info = lstatOrNull(root);
  if (info === null || !info.isDirectory()) return [];
  const names: string[] = [];
  for (const name of readdirSync(root)) {
    if (!SKILL_NAME.test(name)) continue;
    const child = lstatOrNull(join(root, name));
    if (child !== null && child.isDirectory()) names.push(name);
  }
  return names;
}

function stageCopy(source: string, stage: string): void {
  ensureDir(dirname(stage));
  removeTree(stage);
  try {
    copyTree(source, stage);
  } catch (error) {
    removeTree(stage);
    throw error;
  }
}

export function replaceTree(source: string, dest: string, stage: string): void {
  place(source, dest, stage);
}

function place(source: string, dest: string, stage: string): void {
  stageCopy(source, stage);
  publish(stage, dest);
}

function publish(stage: string, dest: string): void {
  ensureDir(dirname(dest));
  removeTree(dest);
  renameSync(stage, dest);
}

function copyTree(source: string, dest: string): void {
  const info = lstatSync(source);
  if (info.isSymbolicLink()) throw new MethodError("invalid_params", "the plugin contains a symlink");
  if (!info.isDirectory()) throw new MethodError("invalid_params", "the plugin folder is not a directory");
  mkdirSync(dest, { recursive: true, mode: DIRECTORY_MODE });
  chmodSync(dest, DIRECTORY_MODE);
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const from = join(source, entry.name);
    const to = join(dest, entry.name);
    if (entry.isSymbolicLink()) throw new MethodError("invalid_params", "the plugin contains a symlink");
    if (entry.isDirectory()) {
      copyTree(from, to);
      continue;
    }
    if (!entry.isFile()) throw new MethodError("invalid_params", "the plugin contains an unsupported file");
    copyFileSync(from, to);
    chmodSync(to, FILE_MODE);
  }
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: DIRECTORY_MODE });
  chmodSync(dir, DIRECTORY_MODE);
}

function removeTree(target: string): void {
  const info = lstatOrNull(target);
  if (info === null) return;
  if (info.isSymbolicLink()) {
    unlinkSync(target);
    return;
  }
  rmSync(target, { recursive: true, force: true });
}

function isRealDirectory(target: string): boolean {
  const info = lstatOrNull(target);
  return info !== null && info.isDirectory();
}

function lstatOrNull(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
    throw error;
  }
}

function isUnique(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE constraint failed");
}
