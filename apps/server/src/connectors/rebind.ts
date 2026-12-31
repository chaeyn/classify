import type { DatabaseSync } from "node:sqlite";
import type { Connection, SettingValue } from "@chaeyn/classify-protocol";
import type { AccountLog } from "../accounts/accounts.js";
import { writeAudit } from "../approvals/audit.js";
import { MAC_CONNECTOR, MAC_FIELD } from "../computer/route.js";
import { macSeededConnectionId, markMacSeeded } from "../computer/seed.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";
import { readConnection, readConnector, removeConnection, testConnection, type McpClient } from "./connectors.js";

const HOST_FIELD = "host";
const ICLOUD_MAC_CONNECTOR = "icloud-mac";
const ICLOUD_MAC_FIELD = "mac";

interface RebindHost {
  readonly db: DatabaseSync;
  readonly secrets: SecretStore;
  readonly mcp: McpClient;
  readonly now: () => Date;
  readonly dataDir?: string;
  readonly fetch?: FetchLike;
  readonly log?: AccountLog;
}

interface ReboundConnection {
  readonly id: string;
  readonly connector: string;
  readonly label: string;
  readonly field: string;
  readonly from: string;
  readonly to: string;
}

interface PrunedConnection {
  readonly id: string;
  readonly connector: string;
  readonly label: string;
  readonly from: string;
  readonly to: string;
}

interface RebindOutcome {
  readonly rebound: readonly ReboundConnection[];
  readonly removed: readonly PrunedConnection[];
  readonly reconnect: Promise<void>;
}

interface PlannedRemoval {
  readonly id: string;
  readonly connector: string;
  readonly label: string;
  readonly from: string;
}

export async function rebindJoinedConnectors(
  host: RebindHost,
  deviceId: string,
  machineId: string,
): Promise<RebindOutcome> {
  const now = host.now().toISOString();
  const actor = `device:${deviceId}`;
  const planned = withTransaction(host.db, (): { rebound: ReboundConnection[]; toRemove: PlannedRemoval[] } => {
    const device = host.db
      .prepare("SELECT kind, machine_id, revoked_at FROM devices WHERE id = ?")
      .get(deviceId);
    if (
      device === undefined ||
      text(device, "kind") !== "joined" ||
      textOrNull(device, "revoked_at") !== null ||
      textOrNull(device, "machine_id") !== machineId
    ) {
      return { rebound: [], toRemove: [] };
    }

    const revokedRows = host.db
      .prepare(
        "SELECT id FROM devices WHERE kind = 'joined' AND machine_id = ? AND revoked_at IS NOT NULL AND id <> ?",
      )
      .all(machineId, deviceId);
    if (revokedRows.length === 0) return { rebound: [], toRemove: [] };
    const revokedIds = new Set(revokedRows.map((row) => text(row, "id")));

    const connections = allConnections(host.db);
    const rebound: ReboundConnection[] = [];
    const toRemove: PlannedRemoval[] = [];
    const staleMac: { readonly connection: Connection; readonly from: string }[] = [];
    const liveMac: Connection[] = [];

    for (const connection of connections) {
      if (connection.connector === MAC_CONNECTOR) {
        const hostValue = settingValue(connection, MAC_FIELD);
        if (hostValue === deviceId) {
          liveMac.push(connection);
        } else if (hostValue !== null && revokedIds.has(hostValue)) {
          staleMac.push({ connection, from: hostValue });
        }
        continue;
      }
      const match = matchedDeviceSetting(connection, revokedIds);
      if (match === null) continue;
      rebindSetting(host.db, connection, match.field, deviceId, actor, match.from, now);
      rebound.push({
        id: connection.id,
        connector: connection.connector,
        label: connection.label,
        field: match.field,
        from: match.from,
        to: deviceId,
      });
    }

    if (staleMac.length > 0) {
      const defaultId = readConnector(host.db, MAC_CONNECTOR)?.defaultConnection ?? null;
      const autoSeededId = macSeededConnectionId(deviceId);
      const replaceableAutoSeed =
        liveMac.length === 1 &&
        liveMac[0] !== undefined &&
        liveMac[0].id === autoSeededId &&
        liveMac[0].id !== defaultId &&
        liveMac[0].notes === "";

      if (liveMac.length === 0 || replaceableAutoSeed) {
        const keeper = staleMac.find((item) => item.connection.id === defaultId) ?? staleMac[0];
        if (keeper !== undefined) {
          rebindSetting(host.db, keeper.connection, MAC_FIELD, deviceId, actor, keeper.from, now);
          rebound.push({
            id: keeper.connection.id,
            connector: keeper.connection.connector,
            label: keeper.connection.label,
            field: MAC_FIELD,
            from: keeper.from,
            to: deviceId,
          });
          markMacSeeded(host.db, deviceId);
          for (const item of staleMac) {
            if (item.connection.id === keeper.connection.id) continue;
            toRemove.push({
              id: item.connection.id,
              connector: item.connection.connector,
              label: item.connection.label,
              from: item.from,
            });
          }
          if (replaceableAutoSeed && liveMac[0] !== undefined) {
            toRemove.push({
              id: liveMac[0].id,
              connector: liveMac[0].connector,
              label: liveMac[0].label,
              from: deviceId,
            });
          }
        }
      } else {
        markMacSeeded(host.db, deviceId);
        for (const item of staleMac) {
          toRemove.push({
            id: item.connection.id,
            connector: item.connection.connector,
            label: item.connection.label,
            from: item.from,
          });
        }
      }
    }

    return { rebound, toRemove };
  });

  const removed: PrunedConnection[] = [];
  for (const item of planned.toRemove) {
    await removeConnection(host.db, host.secrets, item.id, now, host.mcp, host.dataDir);
    writeAudit(host.db, now, actor, "connection.prune", `${item.id} ${item.from}->${deviceId}`);
    removed.push({
      id: item.id,
      connector: item.connector,
      label: item.label,
      from: item.from,
      to: deviceId,
    });
  }

  if (planned.rebound.length > 0 || removed.length > 0) {
    host.log?.("info", "connector-rebind", {
      device: deviceId,
      machineId,
      rebound: planned.rebound.map((item) => `${item.connector}/${item.label}(${item.id}:${item.from})`).join(","),
      removed: removed.map((item) => `${item.connector}/${item.label}(${item.id}:${item.from})`).join(","),
    });
  }

  for (const item of planned.rebound) {
    host.mcp.stop?.(item.id);
  }

  const reconnect = reconnectRebound(host, planned.rebound, deviceId, now);
  return { rebound: planned.rebound, removed, reconnect };
}

async function reconnectRebound(
  host: RebindHost,
  rebound: readonly ReboundConnection[],
  deviceId: string,
  now: string,
): Promise<void> {
  if (rebound.length === 0) return;
  await Promise.allSettled(
    rebound.map(async (item) => {
      const connection = readConnection(host.db, item.id);
      if (connection === null || connection.state === "disabled") return;
      const connector = readConnector(host.db, connection.connector);
      if (connector === null || !connector.enabled) return;
      try {
        await testConnection(host.db, host.secrets, host.mcp, item.id, now, host.fetch);
      } catch (error) {
        host.log?.("error", "connector-rebind-test", {
          device: deviceId,
          connection: item.id,
          message: error instanceof Error ? error.message : "connector reload failed",
        });
      }
    }),
  );
}

function allConnections(db: DatabaseSync): Connection[] {
  const rows = db.prepare("SELECT id FROM connections ORDER BY created_at, id").all() as { id: string }[];
  return rows.map((row) => readConnection(db, row.id)).filter((connection) => connection !== null);
}

function settingValue(connection: Connection, field: string): string | null {
  const value = connection.settings.find((setting) => setting.field === field)?.value.trim() ?? "";
  return value === "" ? null : value;
}

function matchedDeviceSetting(
  connection: Connection,
  targets: ReadonlySet<string>,
): { readonly field: string; readonly from: string } | null {
  if (connection.connector === ICLOUD_MAC_CONNECTOR) {
    const mac = settingValue(connection, ICLOUD_MAC_FIELD);
    if (mac !== null && targets.has(mac)) return { field: ICLOUD_MAC_FIELD, from: mac };
  }
  const host = settingValue(connection, HOST_FIELD);
  if (host !== null && targets.has(host)) return { field: HOST_FIELD, from: host };
  return null;
}

function rebindSetting(
  db: DatabaseSync,
  connection: Connection,
  field: string,
  deviceId: string,
  actor: string,
  from: string,
  now: string,
): void {
  const settings: SettingValue[] = connection.settings.map((setting) =>
    setting.field === field ? { field: setting.field, value: deviceId } : setting,
  );
  db.prepare("UPDATE connections SET settings = ? WHERE id = ?").run(JSON.stringify(settings), connection.id);
  appendEvent(db, { type: "connection", ref: connection.id, createdAt: now });
  writeAudit(db, now, actor, "connection.rebind", `${connection.id} ${from}->${deviceId}`);
}
