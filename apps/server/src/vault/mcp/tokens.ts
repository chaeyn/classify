import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { writeAudit } from "../../approvals/audit.js";
import { text, textOrNull, type Row } from "../../db/rows.js";
import { MethodError } from "../../protocol/errors.js";

const TOKEN_PREFIX = "classify_mcp_";
const TOKEN_PATTERN = /^(?:classify|maru)_mcp_[A-Za-z0-9_-]{43}$/;

type McpScope = "read" | "write";

interface McpTokenRecord {
  readonly id: string;
  readonly name: string;
  readonly scope: McpScope;
  readonly created: string;
  readonly lastUsed: string | null;
  readonly revoked: string | null;
}

interface McpTokenAuth {
  readonly id: string;
  readonly name: string;
  readonly scope: McpScope;
}

interface RememberedAdd {
  readonly token: string;
  readonly id: string;
}

const rememberedAdds = new WeakMap<DatabaseSync, Map<string, RememberedAdd>>();
const rememberedRemoves = new WeakMap<DatabaseSync, Set<string>>();

export function hashMcpToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function listMcpTokens(db: DatabaseSync): { readonly tokens: McpTokenRecord[] } {
  const rows = db
    .prepare("SELECT id, name, scope, created, last_used, revoked FROM mcp_tokens ORDER BY created, id")
    .all();
  return { tokens: rows.map((row) => recordOf(row)) };
}

export function addMcpToken(
  db: DatabaseSync,
  now: string,
  name: string,
  readOnly: boolean,
  key: string,
  actor: string,
): { readonly token: string; readonly record: McpTokenRecord } {
  const memory = addMemory(db);
  const prior = memory.get(key);
  if (prior !== undefined) {
    const row = db.prepare("SELECT id, name, scope, created, last_used, revoked FROM mcp_tokens WHERE id = ?").get(prior.id);
    if (row !== undefined) return { token: prior.token, record: recordOf(row) };
  }
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  if (!TOKEN_PATTERN.test(token)) throw new MethodError("internal", "the token could not be created");
  const id = `mcp${randomBytes(8).toString("hex")}`;
  const scope: McpScope = readOnly ? "read" : "write";
  db.prepare(
    "INSERT INTO mcp_tokens (id, name, scope, hash, created, last_used, revoked) VALUES (?, ?, ?, ?, ?, NULL, NULL)",
  ).run(id, name, scope, hashMcpToken(token), now);
  writeAudit(db, now, actor, "mcp.token.add", name);
  memory.set(key, { token, id });
  return { token, record: { id, name, scope, created: now, lastUsed: null, revoked: null } };
}

export function removeMcpToken(db: DatabaseSync, now: string, id: string, key: string, actor: string): void {
  const memory = removeMemory(db);
  if (memory.has(key)) return;
  const row = db.prepare("SELECT name, revoked FROM mcp_tokens WHERE id = ?").get(id);
  if (row === undefined) throw new MethodError("not_found", `no MCP token ${id}`);
  if (textOrNull(row, "revoked") === null) {
    db.prepare("UPDATE mcp_tokens SET revoked = ? WHERE id = ?").run(now, id);
    writeAudit(db, now, actor, "mcp.token.remove", text(row, "name"));
  }
  memory.add(key);
}

export function authenticateMcpToken(db: DatabaseSync, now: string, token: string): McpTokenAuth | null {
  if (!TOKEN_PATTERN.test(token)) return null;
  const row = db.prepare("SELECT id, name, scope, revoked FROM mcp_tokens WHERE hash = ?").get(hashMcpToken(token));
  if (row === undefined || textOrNull(row, "revoked") !== null) return null;
  const scope = text(row, "scope");
  if (scope !== "read" && scope !== "write") return null;
  const id = text(row, "id");
  db.prepare("UPDATE mcp_tokens SET last_used = ? WHERE id = ?").run(now, id);
  return { id, name: text(row, "name"), scope };
}

function recordOf(row: Row): McpTokenRecord {
  const scope = text(row, "scope");
  if (scope !== "read" && scope !== "write") throw new MethodError("internal", "the token scope is invalid");
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    scope,
    created: text(row, "created"),
    lastUsed: textOrNull(row, "last_used"),
    revoked: textOrNull(row, "revoked"),
  };
}

function addMemory(db: DatabaseSync): Map<string, RememberedAdd> {
  const existing = rememberedAdds.get(db);
  if (existing !== undefined) return existing;
  const created = new Map<string, RememberedAdd>();
  rememberedAdds.set(db, created);
  return created;
}

function removeMemory(db: DatabaseSync): Set<string> {
  const existing = rememberedRemoves.get(db);
  if (existing !== undefined) return existing;
  const created = new Set<string>();
  rememberedRemoves.set(db, created);
  return created;
}
