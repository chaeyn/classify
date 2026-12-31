import type { DatabaseSync } from "node:sqlite";
import { GOOGLE_GATEWAY_PLACEHOLDER, googleMcpEnabled, type Connector } from "@chaeyn/classify-protocol";
import { appendEvent } from "../db/database.js";
import { text } from "../db/rows.js";

export const WORKSPACE_DATA_DAYS = 30;
export const WORKSPACE_DATA_REMOVED = "Removed. Classify keeps data from Google Workspace for at most 30 days.";

const SWEEP_AGE_DAYS = WORKSPACE_DATA_DAYS - 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const RETIRED_GATEWAY = "google.maru.chaeyn.com";

export function isWorkspaceUrl(value: string | null): boolean {
  if (value === null) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.hostname === RETIRED_GATEWAY || url.origin === GOOGLE_GATEWAY_PLACEHOLDER) return url.pathname.startsWith("/mcp/");
  return url.hostname.endsWith(".googleapis.com") && url.pathname.startsWith("/mcp/");
}

export function isWorkspaceConnector(connector: Connector): boolean {
  return connector.target.transport === "http" && isWorkspaceUrl(connector.target.url);
}

export function forgetOldWorkspaceData(db: DatabaseSync, now: Date): number {
  if (!googleMcpEnabled()) return 0;
  const cutoff = new Date(now.getTime() - SWEEP_AGE_DAYS * DAY_MS).toISOString();
  let removed = 0;
  for (const connector of workspaceConnectors(db)) {
    removed += forget(db, `${connector}/`, cutoff, now.toISOString());
  }
  return removed;
}

export function forgetWorkspaceConnection(db: DatabaseSync, connector: string, label: string, now: string): number {
  if (!googleMcpEnabled() || !connectorIsWorkspace(db, connector)) return 0;
  return forget(db, `${connector}/${label} `, null, now);
}

export function forgetWorkspaceConnector(db: DatabaseSync, connector: string, now: string): number {
  if (!googleMcpEnabled() || !connectorIsWorkspace(db, connector)) return 0;
  return forget(db, `${connector}/`, null, now);
}

function workspaceConnectors(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT id, url FROM connectors WHERE transport = 'http' ORDER BY id")
    .all()
    .filter((row) => isWorkspaceUrl(typeof row.url === "string" ? row.url : null))
    .map((row) => text(row, "id"));
}

function connectorIsWorkspace(db: DatabaseSync, connector: string): boolean {
  const row = db.prepare("SELECT url FROM connectors WHERE id = ?").get(connector);
  return row !== undefined && isWorkspaceUrl(typeof row.url === "string" ? row.url : null);
}

function forget(db: DatabaseSync, address: string, before: string | null, now: string): number {
  const pattern = `The following is data from ${escapeLike(address)}%`;
  const rows = db
    .prepare(
      `SELECT id, data FROM messages
       WHERE kind = 'step' AND (? IS NULL OR created_at < ?)
       AND json_extract(data, '$.result') LIKE ? ESCAPE '\\'`,
    )
    .all(before, before, pattern);
  const update = db.prepare("UPDATE messages SET text = ?, data = ? WHERE id = ?");
  for (const row of rows) {
    const kept = parseData(row.data);
    delete kept.output;
    update.run(
      WORKSPACE_DATA_REMOVED,
      JSON.stringify({ ...kept, summary: WORKSPACE_DATA_REMOVED, result: WORKSPACE_DATA_REMOVED }),
      text(row, "id"),
    );
    appendEvent(db, { type: "message", ref: text(row, "id"), createdAt: now });
  }
  return rows.length;
}

function parseData(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (found) => `\\${found}`);
}
