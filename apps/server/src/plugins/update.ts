import { lstatSync, rmSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  compareReleaseVersions,
  isPlainObject,
  parse,
  settingValue,
  type KeyField,
  type SettingValue,
  toolRule,
  type ToolRule,
} from "@chaeyn/classify-protocol";
import { writeAudit } from "../approvals/audit.js";
import { testConnection, type McpClient } from "../connectors/connectors.js";
import { parseOAuthSeal } from "../connectors/oauth.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { canonicalJson } from "../permissions/canonical.js";
import { errorCode } from "../daemon/errors.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";
import { GUIDELINE_HASHES_BEFORE_ORIGIN, guidelineHash } from "./earlier-guidelines.js";
import { loadCatalog, shippedCatalogRoot, type CatalogEntry } from "./catalog.js";
import { insertPluginConnector, replaceTree, storedCwd } from "./install.js";
import { readPlugin, type ParsedConnector, type PluginManifest } from "./read.js";
import { seedGooglePlugins } from "./seed-google.js";

type PluginUpdateOptions = {
  readonly catalogRoot?: string | null;
  readonly log?: (message: string) => void;
  readonly mcp?: McpClient;
};

type InstalledPlugin = {
  readonly id: string;
  readonly version: string;
  readonly hash: string;
  readonly skills: readonly string[];
};

type ConnectionRow = {
  readonly id: string;
  readonly state: string;
  readonly settings: readonly SettingValue[];
};

type SecretOp =
  | { readonly kind: "delete"; readonly id: string }
  | { readonly kind: "put"; readonly id: string; readonly blob: string };

type ConnectionPatch = {
  readonly id: string;
  readonly state: string;
  readonly settings: string;
  readonly clearSignIn: boolean;
};

export async function updateInstalledCatalogPlugins(
  db: DatabaseSync,
  secrets: SecretStore,
  dataDir: string,
  now: string,
  actor: string,
  options: PluginUpdateOptions = {},
): Promise<void> {
  const shippedRoot = shippedCatalogRoot();
  const root = options.catalogRoot === undefined ? shippedRoot : options.catalogRoot;
  if (root === null) return;
  if (root === shippedRoot) seedGooglePlugins(db, dataDir, now, options.log);
  const catalog = new Map(loadCatalog(root).map((entry) => [entry.id, entry]));
  for (const installed of catalogInstalls(db)) {
    const shipped = catalog.get(installed.id);
    if (shipped === undefined) continue;
    try {
      const updated = await updateOne(db, secrets, dataDir, now, actor, installed, shipped);
      if (updated && options.mcp !== undefined) await relistTools(db, secrets, options.mcp, installed.id, now);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "plugin update failed";
      options.log?.(`${installed.id}: ${detail}`);
    }
  }
}

async function updateOne(
  db: DatabaseSync,
  secrets: SecretStore,
  dataDir: string,
  now: string,
  actor: string,
  installed: InstalledPlugin,
  shipped: CatalogEntry,
): Promise<boolean> {
  const order = compareReleaseVersions(installed.version, shipped.version);
  if (order === 1) {
    await dropStaleSecrets(db, secrets, installed.id, now);
    return false;
  }
  const manifest = readPlugin(shipped.dir);
  if (manifest.id !== shipped.id) return false;
  if (order !== -1 && installed.hash === manifest.hash) {
    settleGuidelines(db, manifest);
    await dropStaleSecrets(db, secrets, installed.id, now);
    return false;
  }
  const baseline = installedBaseline(dataDir, installed);
  const skills = copyPlugin(dataDir, shipped.dir, manifest, installed.skills);
  const patches = await planPatches(db, secrets, manifest);
  if (!secrets.locked()) await applySecrets(secrets, patches.secrets);
  withTransaction(db, () => {
    writePluginRow(db, manifest, skills);
    for (const connector of manifest.connectors) {
      writeConnector(db, dataDir, manifest.id, connector, baseline.get(connector.id), now);
    }
    for (const patch of patches.connections) writeConnection(db, patch, now);
    appendEvent(db, { type: "plugin", ref: manifest.id, createdAt: now });
    writeAudit(db, now, actor, "plugin.update", manifest.id);
  });
  await dropStaleSecrets(db, secrets, manifest.id, now);
  return true;
}

function installedBaseline(dataDir: string, installed: InstalledPlugin): ReadonlyMap<string, ParsedConnector> {
  try {
    const previous = readPlugin(join(dataDir, "plugins", installed.id));
    if (previous.hash !== installed.hash) return new Map();
    return new Map(previous.connectors.map((connector) => [connector.id, connector]));
  } catch (error) {
    if (error instanceof MethodError) return new Map();
    throw error;
  }
}

async function relistTools(db: DatabaseSync, secrets: SecretStore, mcp: McpClient, pluginId: string, now: string): Promise<void> {
  const ids = db
    .prepare(
      `SELECT connections.id AS id FROM connections
       JOIN connectors ON connectors.id = connections.connector_id
       WHERE connectors.plugin_id = ? AND connectors.enabled = 1 AND connections.state = 'connected'
       ORDER BY connections.id`,
    )
    .all(pluginId)
    .map((row) => text(row, "id"));
  for (const id of ids) {
    try {
      await testConnection(db, secrets, mcp, id, now);
    } catch {
      continue;
    }
  }
}

function copyPlugin(dataDir: string, source: string, manifest: PluginManifest, previousSkills: readonly string[]): string[] {
  replaceTree(source, join(dataDir, "plugins", manifest.id), join(dataDir, "plugins", `.tmp-${manifest.id}`));
  const skills: string[] = [];
  for (const skill of manifest.skills) {
    const dest = join(dataDir, "skills", skill.name);
    const kind = directoryKind(dest);
    const owned = previousSkills.includes(skill.name) || kind === "missing";
    if (!owned || kind === "other") continue;
    replaceTree(join(source, "skills", skill.name), dest, join(dataDir, "skills", `.tmp-${skill.name}`));
    skills.push(skill.name);
  }
  for (const name of previousSkills) {
    if (skills.includes(name)) continue;
    const dest = join(dataDir, "skills", name);
    if (directoryKind(dest) !== "dir") continue;
    rmSync(dest, { recursive: true, force: true });
  }
  return skills;
}

async function planPatches(
  db: DatabaseSync,
  secrets: SecretStore,
  manifest: PluginManifest,
): Promise<{ readonly secrets: SecretOp[]; readonly connections: ConnectionPatch[] }> {
  const secretOps: SecretOp[] = [];
  const connections: ConnectionPatch[] = [];
  for (const connector of manifest.connectors) {
    const row = db.prepare("SELECT auth FROM connectors WHERE id = ? AND plugin_id = ?").get(connector.id, manifest.id);
    if (row === undefined) continue;
    const previousAuth = text(row, "auth");
    for (const connection of connectionRows(db, connector.id)) {
      const planned = await planConnection(secrets, previousAuth, connector, connection);
      if (planned.secret !== null) secretOps.push(planned.secret);
      if (planned.patch !== null) connections.push(planned.patch);
    }
  }
  return { secrets: secretOps, connections };
}

async function planConnection(
  secrets: SecretStore,
  previousAuth: string,
  next: ParsedConnector,
  connection: ConnectionRow,
): Promise<{ readonly secret: SecretOp | null; readonly patch: ConnectionPatch | null }> {
  if (previousAuth !== next.auth) {
    return {
      secret: secrets.locked() ? null : { kind: "delete", id: secretId(connection.id) },
      patch: dropped(connection),
    };
  }
  if (next.auth === "key") return planKey(secrets, next.keyFields, connection);
  if (next.auth === "oauth") return planOAuth(secrets, connection);
  return { secret: null, patch: null };
}

async function planKey(
  secrets: SecretStore,
  fields: readonly KeyField[],
  connection: ConnectionRow,
): Promise<{ readonly secret: SecretOp | null; readonly patch: ConnectionPatch | null }> {
  const nextSettings = plainSettings(connection.settings, fields);
  const settingsPatch = sameSettings(connection.settings, nextSettings)
    ? null
    : patchOf(connection, connection.state, JSON.stringify(nextSettings), false);
  if (secrets.locked()) return { secret: null, patch: settingsPatch };
  const blob = await readSecret(secrets, connection.id);
  const parsed = blob === null ? null : readKeyBlob(blob);
  const kept = parsed === null ? {} : keepSecrets(parsed, fields);
  const secret = secretRewrite(connection.id, blob !== null, parsed, kept);
  const missing = fields.some((field) => field.secret && kept[field.id] === undefined);
  const state = missing ? openState(connection.state) : connection.state;
  const patch =
    settingsPatch === null && state === connection.state
      ? null
      : patchOf(connection, state, JSON.stringify(nextSettings), false);
  return { secret, patch };
}

async function planOAuth(
  secrets: SecretStore,
  connection: ConnectionRow,
): Promise<{ readonly secret: SecretOp | null; readonly patch: ConnectionPatch | null }> {
  if (secrets.locked()) return { secret: null, patch: null };
  const blob = await readSecret(secrets, connection.id);
  if (blob === null || parseOAuthSeal(blob) !== null) return { secret: null, patch: null };
  return { secret: { kind: "delete", id: secretId(connection.id) }, patch: dropped(connection) };
}

function dropped(connection: ConnectionRow): ConnectionPatch {
  return patchOf(connection, openState(connection.state), "[]", true);
}

function patchOf(connection: ConnectionRow, state: string, settings: string, clearSignIn: boolean): ConnectionPatch {
  return { id: connection.id, state, settings, clearSignIn };
}

function openState(state: string): string {
  return state === "disabled" ? "disabled" : "needs_auth";
}

function secretRewrite(
  id: string,
  hadBlob: boolean,
  current: Record<string, string> | null,
  kept: Record<string, string>,
): SecretOp | null {
  if (Object.keys(kept).length === 0) return hadBlob ? { kind: "delete", id: secretId(id) } : null;
  if (current !== null && sameMap(current, kept)) return null;
  return { kind: "put", id: secretId(id), blob: JSON.stringify({ v: 1, fields: kept }) };
}

async function applySecrets(secrets: SecretStore, ops: readonly SecretOp[]): Promise<void> {
  for (const op of ops) {
    if (op.kind === "delete") await secrets.delete(op.id);
    else await secrets.put(op.id, op.blob);
  }
}

async function dropStaleSecrets(db: DatabaseSync, secrets: SecretStore, pluginId: string, now: string): Promise<void> {
  if (secrets.locked()) return;
  const connectors = db
    .prepare("SELECT id, auth FROM connectors WHERE plugin_id = ? ORDER BY id")
    .all(pluginId)
    .map((row) => ({ id: text(row, "id"), auth: text(row, "auth") }));
  for (const connector of connectors) {
    for (const connection of connectionRows(db, connector.id)) {
      const blob = await readSecret(secrets, connection.id);
      if (blob === null || credentialApplies(connector.auth, blob)) continue;
      await secrets.delete(secretId(connection.id));
      const patch =
        connector.auth === "key"
          ? patchOf(connection, openState(connection.state), JSON.stringify(connection.settings), false)
          : dropped(connection);
      withTransaction(db, () => {
        writeConnection(db, patch, now);
      });
    }
  }
}

function credentialApplies(auth: string, blob: string): boolean {
  if (auth === "oauth") return parseOAuthSeal(blob) !== null;
  if (auth === "key") return readKeyBlob(blob) !== null;
  return false;
}

function writePluginRow(db: DatabaseSync, manifest: PluginManifest, skills: readonly string[]): void {
  db.prepare("UPDATE plugins SET version = ?, title = ?, manifest_hash = ?, skills = ? WHERE id = ? AND source = 'catalog'").run(
    manifest.version,
    manifest.title,
    manifest.hash,
    JSON.stringify(skills),
    manifest.id,
  );
}

function writeConnector(
  db: DatabaseSync,
  dataDir: string,
  pluginId: string,
  connector: ParsedConnector,
  baseline: ParsedConnector | undefined,
  now: string,
): void {
  const owner = db.prepare("SELECT plugin_id FROM connectors WHERE id = ?").get(connector.id);
  if (owner === undefined) {
    insertPluginConnector(db, pluginId, { ...connector, trustReadOnly: true }, dataDir);
    appendEvent(db, { type: "connector", ref: connector.id, createdAt: now });
    return;
  }
  if (textOrNull(owner, "plugin_id") !== pluginId) return;
  const sql = `UPDATE connectors
     SET transport = ?, url = ?, command = ?, args = ?, cwd = ?, auth = ?, key_fields = ?
     WHERE id = ? AND plugin_id = ?`;
  if (connector.transport === "http") {
    db.prepare(sql).run(
      "http",
      connector.url,
      null,
      null,
      null,
      connector.auth,
      JSON.stringify(connector.keyFields),
      connector.id,
      pluginId,
    );
  } else {
    db.prepare(sql).run(
      "stdio",
      null,
      connector.command,
      JSON.stringify(connector.args),
      storedCwd(connector.cwd, dataDir, pluginId),
      connector.auth,
      JSON.stringify(connector.keyFields),
      connector.id,
      pluginId,
    );
  }
  refreshRules(db, connector, baseline);
  appendEvent(db, { type: "connector", ref: connector.id, createdAt: now });
}

function refreshRules(db: DatabaseSync, connector: ParsedConnector, baseline: ParsedConnector | undefined): void {
  const row = db.prepare("SELECT guidelines, guidelines_origin, tool_rules FROM connectors WHERE id = ?").get(connector.id);
  if (row === undefined) return;
  const guidelines = text(row, "guidelines");
  const edited = guidelinesEdited(guidelines, textOrNull(row, "guidelines_origin"), baseline);
  const nextRules = mergeRules(storedRules(text(row, "tool_rules")), baseline?.toolRules, connector.toolRules);
  db.prepare("UPDATE connectors SET guidelines = ?, guidelines_origin = ?, tool_rules = ? WHERE id = ?").run(
    edited ? guidelines : connector.guidelines,
    edited ? textOrNull(row, "guidelines_origin") : guidelineHash(connector.guidelines),
    JSON.stringify(nextRules),
    connector.id,
  );
}

function settleGuidelines(db: DatabaseSync, manifest: PluginManifest): void {
  withTransaction(db, () => {
    for (const connector of manifest.connectors) {
      const row = db
        .prepare("SELECT guidelines, guidelines_origin FROM connectors WHERE id = ? AND plugin_id = ?")
        .get(connector.id, manifest.id);
      if (row === undefined || textOrNull(row, "guidelines_origin") !== null) continue;
      const stored = text(row, "guidelines");
      const hash = guidelineHash(stored);
      if (stored !== connector.guidelines && !GUIDELINE_HASHES_BEFORE_ORIGIN.has(hash)) continue;
      db.prepare("UPDATE connectors SET guidelines = ?, guidelines_origin = ? WHERE id = ?").run(
        connector.guidelines,
        guidelineHash(connector.guidelines),
        connector.id,
      );
    }
  });
}

function guidelinesEdited(stored: string, origin: string | null, baseline: ParsedConnector | undefined): boolean {
  const hash = guidelineHash(stored);
  if (origin !== null) return hash !== origin;
  if (baseline !== undefined && stored === baseline.guidelines) return false;
  return !GUIDELINE_HASHES_BEFORE_ORIGIN.has(hash);
}

function mergeRules(
  stored: readonly ToolRule[],
  baseline: readonly ToolRule[] | undefined,
  shipped: readonly ToolRule[],
): ToolRule[] {
  const before = new Map((baseline ?? []).map((rule) => [rule.name, rule]));
  const next = new Map(shipped.map((rule) => [rule.name, rule]));
  const merged: ToolRule[] = [];
  for (const mine of stored) {
    const rule = next.get(mine.name);
    if (rule === undefined) {
      if (baseline !== undefined && !before.has(mine.name)) merged.push(mine);
      continue;
    }
    const original = before.get(mine.name);
    merged.push(original === undefined || canonicalJson(mine) === canonicalJson(original) ? rule : mine);
    next.delete(mine.name);
  }
  return [...merged, ...next.values()];
}

function storedRules(value: string): ToolRule[] {
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed)) return [];
  const rules: ToolRule[] = [];
  for (const item of parsed) {
    const checked = parse(toolRule, item);
    if (checked.ok) rules.push(checked.value);
  }
  return rules;
}

function writeConnection(db: DatabaseSync, patch: ConnectionPatch, now: string): void {
  if (patch.clearSignIn) {
    db.prepare(
      `UPDATE connections
       SET state = ?, settings = ?, issuer = NULL, client_id = NULL, granted_scopes = '[]', last_error = NULL
       WHERE id = ?`,
    ).run(patch.state, patch.settings, patch.id);
  } else {
    db.prepare("UPDATE connections SET state = ?, settings = ? WHERE id = ?").run(patch.state, patch.settings, patch.id);
  }
  appendEvent(db, { type: "connection", ref: patch.id, createdAt: now });
}

function catalogInstalls(db: DatabaseSync): InstalledPlugin[] {
  return db
    .prepare("SELECT id, version, manifest_hash, skills FROM plugins WHERE source = 'catalog' ORDER BY id")
    .all()
    .map((row) => ({
      id: text(row, "id"),
      version: text(row, "version"),
      hash: text(row, "manifest_hash"),
      skills: skillNames(text(row, "skills")),
    }));
}

function connectionRows(db: DatabaseSync, connectorId: string): ConnectionRow[] {
  return db
    .prepare("SELECT id, state, settings FROM connections WHERE connector_id = ? ORDER BY id")
    .all(connectorId)
    .map((row) => ({
      id: text(row, "id"),
      state: text(row, "state"),
      settings: readSettings(text(row, "settings")),
    }));
}

function skillNames(value: string): string[] {
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed)) return [];
  const names: string[] = [];
  for (const item of parsed) {
    if (typeof item === "string") names.push(item);
  }
  return names;
}

function readSettings(value: string): SettingValue[] {
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed)) return [];
  const settings: SettingValue[] = [];
  for (const item of parsed) {
    const checked = parse(settingValue, item);
    if (checked.ok) settings.push(checked.value);
  }
  return settings;
}

function plainSettings(settings: readonly SettingValue[], fields: readonly KeyField[]): SettingValue[] {
  const plain = new Set(fields.filter((field) => !field.secret).map((field) => field.id));
  return settings.filter((item) => plain.has(item.field));
}

function sameSettings(left: readonly SettingValue[], right: readonly SettingValue[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const other = right[index];
    return other !== undefined && item.field === other.field && item.value === other.value;
  });
}

function keepSecrets(blob: Readonly<Record<string, string>>, fields: readonly KeyField[]): Record<string, string> {
  const next: Record<string, string> = {};
  for (const field of fields) {
    if (!field.secret) continue;
    const value = blob[field.id];
    if (value !== undefined) next[field.id] = value;
  }
  return next;
}

function sameMap(left: Readonly<Record<string, string>>, right: Readonly<Record<string, string>>): boolean {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

function readKeyBlob(blob: string): Record<string, string> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(blob) as unknown;
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || parsed.v !== 1 || !isPlainObject(parsed.fields)) return null;
  const fields: Record<string, string> = {};
  for (const key of Object.keys(parsed.fields)) {
    const value = parsed.fields[key];
    if (typeof value !== "string") return null;
    fields[key] = value;
  }
  return fields;
}

async function readSecret(secrets: SecretStore, id: string): Promise<string | null> {
  return secrets.get(secretId(id));
}

function secretId(id: string): string {
  return `connection/${id}`;
}

function directoryKind(target: string): "missing" | "dir" | "other" {
  const info = lstatOrNull(target);
  if (info === null) return "missing";
  if (info.isSymbolicLink() || !info.isDirectory()) return "other";
  return "dir";
}

function lstatOrNull(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
    throw error;
  }
}
