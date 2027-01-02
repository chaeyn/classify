import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { writeAudit } from "../approvals/audit.js";
import { withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import type { SecretStore } from "../secrets/store.js";
import { loadCatalog, shippedCatalogRoot } from "./catalog.js";
import {
  catalogTreeIsDirectory,
  insertCatalogPluginRow,
  insertPluginConnector,
  placeCatalogTree,
  readPluginRecord,
  removeInstalledTree,
} from "./install.js";
import { readPlugin, type ParsedConnector } from "./read.js";

const SOURCE = "google";
const OLD_SKILL = "google-workspace";

const SPLIT = [
  { plugin: "gmail", connector: "gmail" },
  { plugin: "google-calendar", connector: "calendar" },
  { plugin: "google-drive", connector: "drive" },
] as const;

type SplitTarget = {
  readonly plugin: string;
  readonly connectorId: string;
  readonly dir: string;
  readonly connector: ParsedConnector & { readonly transport: "http" };
};

type SplitSecrets = Pick<SecretStore, "locked" | "delete">;

export async function migrateGoogleSplit(
  db: DatabaseSync,
  dataDir: string,
  now: string,
  actor = "local",
  secrets?: SplitSecrets,
): Promise<void> {
  const installed = readPluginRecord(db, SOURCE);
  if (installed === null || installed.source !== "catalog") return;
  const targets = shippedTargets();
  if (targets === null) return;
  const created: string[] = [];
  const droppedSecrets: string[] = [];
  let committed = false;
  try {
    for (const target of targets) copyPlugin(target, dataDir, created);
    committed = withTransaction(db, () => {
      const current = readPluginRecord(db, SOURCE);
      if (current === null || current.source !== "catalog") return false;
      const kept = new Set<string>();
      for (const target of targets) {
        if (moveConnector(db, target, droppedSecrets, dataDir)) kept.add(target.plugin);
        else writeAudit(db, now, actor, "plugin.remove", target.plugin);
      }
      const leftovers = db.prepare("SELECT id FROM connectors WHERE plugin_id = ?").all(SOURCE);
      for (const row of leftovers) {
        db.prepare("DELETE FROM connectors WHERE id = ?").run(text(row, "id"));
      }
      db.prepare("DELETE FROM plugins WHERE id = ?").run(SOURCE);
      writeAudit(db, now, actor, "plugin.update", SOURCE);
      for (const target of targets) {
        if (kept.has(target.plugin)) continue;
        removeCreated(target, dataDir, created);
      }
      return true;
    });
    if (!committed) {
      for (const path of created) removeInstalledTree(path);
      return;
    }
  } catch (error) {
    if (!committed) {
      for (const path of created) removeInstalledTree(path);
    }
    throw error;
  }
  removeInstalledTree(join(dataDir, "plugins", SOURCE));
  removeInstalledTree(join(dataDir, "skills", OLD_SKILL));
  if (secrets === undefined || secrets.locked()) return;
  for (const id of droppedSecrets) await secrets.delete(`connection/${id}`);
}

function shippedTargets(): SplitTarget[] | null {
  const root = shippedCatalogRoot();
  if (root === null) return null;
  let catalog;
  try {
    catalog = loadCatalog(root);
  } catch {
    return null;
  }
  const targets: SplitTarget[] = [];
  for (const item of SPLIT) {
    const entry = catalog.find((candidate) => candidate.id === item.plugin);
    if (entry === undefined) return null;
    const manifest = readPlugin(entry.dir);
    const connector = manifest.connectors.find((candidate) => candidate.id === item.connector);
    if (
      connector === undefined ||
      connector.id !== item.connector ||
      connector.transport !== "http" ||
      connector.auth !== "oauth"
    ) {
      throw new Error(`shipped ${item.plugin} connector is not ${item.connector}`);
    }
    targets.push({ plugin: item.plugin, connectorId: item.connector, dir: entry.dir, connector });
  }
  return targets;
}

function copyPlugin(target: SplitTarget, dataDir: string, created: string[]): void {
  const pluginDest = join(dataDir, "plugins", target.plugin);
  if (!catalogTreeIsDirectory(pluginDest)) {
    placeCatalogTree(target.dir, pluginDest, join(dataDir, "plugins", `.tmp-${target.plugin}`));
    created.push(pluginDest);
  }
  const manifest = readPlugin(target.dir);
  for (const skill of manifest.skills) {
    const skillDest = join(dataDir, "skills", skill.name);
    if (catalogTreeIsDirectory(skillDest)) continue;
    placeCatalogTree(
      join(target.dir, "skills", skill.name),
      skillDest,
      join(dataDir, "skills", `.tmp-${skill.name}`),
    );
    created.push(skillDest);
  }
}

function moveConnector(db: DatabaseSync, target: SplitTarget, droppedSecrets: string[], dataDir: string): boolean {
  const ownerRow = db
    .prepare("SELECT plugin_id, auth FROM connectors WHERE id = ?")
    .get(target.connectorId);
  if (ownerRow === undefined) return false;
  const owner = ownerRow.plugin_id;
  const ownerId = owner === null ? null : text(ownerRow, "plugin_id");
  if (ownerId !== null && ownerId !== SOURCE && ownerId !== target.plugin) {
    throw new Error(`connector ${target.connectorId} belongs to ${ownerId}`);
  }
  const manifest = readPlugin(target.dir);
  if (readPluginRecord(db, target.plugin) === null) insertCatalogPluginRow(db, manifest, manifestInstalledAt(db));
  const previousAuth = text(ownerRow, "auth");
  db.prepare(
    `UPDATE connectors
     SET plugin_id = ?, transport = 'http', url = ?, command = NULL, args = NULL, cwd = NULL,
         auth = 'oauth', key_fields = '[]'
     WHERE id = ?`,
  ).run(target.plugin, target.connector.url, target.connectorId);
  if (previousAuth !== "oauth") dropKeySignIn(db, target.connectorId, droppedSecrets);
  for (const sibling of manifest.connectors) {
    if (sibling.id === target.connectorId) continue;
    if (db.prepare("SELECT 1 FROM connectors WHERE id = ?").get(sibling.id) !== undefined) continue;
    insertPluginConnector(db, target.plugin, { ...sibling, trustReadOnly: true }, dataDir);
  }
  return true;
}

function manifestInstalledAt(db: DatabaseSync): string {
  const row = db.prepare("SELECT installed_at FROM plugins WHERE id = ?").get(SOURCE);
  if (row === undefined) throw new Error("missing google plugin");
  return text(row, "installed_at");
}

function dropKeySignIn(db: DatabaseSync, connectorId: string, droppedSecrets: string[]): void {
  const connections = db.prepare("SELECT id FROM connections WHERE connector_id = ?").all(connectorId);
  for (const row of connections) droppedSecrets.push(text(row, "id"));
  db.prepare(
    `UPDATE connections
     SET state = CASE WHEN state = 'disabled' THEN 'disabled' ELSE 'needs_auth' END,
         settings = '[]', issuer = NULL, client_id = NULL, granted_scopes = '[]', last_error = NULL
     WHERE connector_id = ?`,
  ).run(connectorId);
}

function removeCreated(target: SplitTarget, dataDir: string, created: string[]): void {
  const pluginDest = join(dataDir, "plugins", target.plugin);
  if (created.includes(pluginDest)) removeInstalledTree(pluginDest);
  const manifest = readPlugin(target.dir);
  for (const skill of manifest.skills) {
    const skillDest = join(dataDir, "skills", skill.name);
    if (created.includes(skillDest)) removeInstalledTree(skillDest);
  }
}
