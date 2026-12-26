import type { DatabaseSync } from "node:sqlite";
import type { Connection } from "@chaeyn/classify-protocol";
import { addConnection, readConnection, readConnector, testConnection, type McpClient } from "../connectors/connectors.js";
import { readDevice } from "../devices/devices.js";
import { installPlugin } from "../plugins/install.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";
import { MAC_CONNECTOR, MAC_FIELD, MAC_PLUGIN } from "./route.js";

interface SeedHost {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly secrets: SecretStore;
  readonly mcp: McpClient;
  readonly now: () => Date;
}

const DRIVER = "cua-driver";

export async function seedMacConnection(host: SeedHost, device: string, agents: readonly { readonly name: string }[]): Promise<string | null> {
  if (!agents.some((agent) => agent.name === DRIVER)) return null;
  const row = readDevice(host.db, device);
  if (row === null || row.revoked || flagSet(host.db, device)) return null;
  const now = host.now().toISOString();
  if (readConnector(host.db, MAC_CONNECTOR) === null) {
    try {
      installPlugin(host.db, host.dataDir, { key: `mac-seed-${device}`, catalog: MAC_PLUGIN }, now, "local");
    } catch (error) {
      if (!(error instanceof MethodError && error.code === "conflict")) throw error;
    }
  }
  const id = macSeededConnectionId(device);
  const existing = macConnections(host.db).find(
    (connection) => connection.settings.some((setting) => setting.field === MAC_FIELD && setting.value === device),
  );
  if (existing === undefined) {
    await addConnection(host.db, host.secrets, { id, connector: MAC_CONNECTOR, label: labelFor(host.db, row.name), fields: [{ field: MAC_FIELD, value: device }] }, now);
    await testConnection(host.db, host.secrets, host.mcp, id, now);
  }
  markMacSeeded(host.db, device);
  return existing?.id ?? id;
}

export function macSeededConnectionId(device: string): string {
  return `mac-${device}`.slice(0, 64);
}

export function markMacSeeded(db: DatabaseSync, device: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(flagKey(device), "true");
}

function labelFor(db: DatabaseSync, name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "mac";
  const taken = new Set(macConnections(db).map((connection) => connection.label));
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const next = `${base}-${String(suffix)}`;
    if (!taken.has(next)) return next;
  }
  return "mac";
}

function macConnections(db: DatabaseSync): Connection[] {
  const rows = db.prepare("SELECT id FROM connections WHERE connector_id = ? ORDER BY created_at, id").all(MAC_CONNECTOR) as { id: string }[];
  return rows.map((row) => readConnection(db, row.id)).filter((connection) => connection !== null);
}

function flagKey(device: string): string {
  return `computer.seeded.${device}`;
}

function flagSet(db: DatabaseSync, device: string): boolean {
  return db.prepare("SELECT value FROM settings WHERE key = ?").get(flagKey(device)) !== undefined;
}
