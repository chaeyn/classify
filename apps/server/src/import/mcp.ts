import { lstatSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  id,
  isPlainObject,
  keyField,
  label,
  parse,
  slug,
  toolRule,
  type ConnectorAuth,
  type KeyField,
  type ToolRule,
} from "@chaeyn/classify-protocol";
import { addConnector, addNeedsAuthConnection, readConnector, updateConnector } from "../connectors/connectors.js";
import { textOrNull, type Row } from "../db/rows.js";
import { errorCode } from "../daemon/errors.js";
import { canonicalJson } from "../permissions/canonical.js";
import { effectFor } from "../permissions/effect.js";
import { loadCatalog, shippedCatalogRoot } from "../plugins/catalog.js";
import { installPlugin, readPluginRecord } from "../plugins/install.js";
import { readPlugin, type ParsedConnector } from "../plugins/read.js";
import {
  sourceKey,
  type ImportFacts,
  type KnownConnector,
  type PlannedConnector,
  type PlannedConnection,
  type PlannedTarget,
  type Skipped,
} from "./model.js";

const TOOL_NAME = /^[A-Za-z0-9_-]{1,128}$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const MANIFEST = "openclaw.plugin.json";
const SECRET_MIN = 8;

interface CatalogHit {
  readonly pluginId: string;
  readonly connector: ParsedConnector;
  readonly ambiguous: boolean;
}

interface PreparedServer {
  readonly name: string;
  readonly display: string;
  readonly target: PlannedTarget;
  readonly auth: ConnectorAuth;
  readonly keyFields: readonly KeyField[];
  readonly hidden: readonly string[];
  readonly enabled: boolean;
  readonly sse: boolean;
  readonly skipped: Skipped[];
}

interface McpPlan {
  readonly connectors: readonly PlannedConnector[];
  readonly skipped: readonly Skipped[];
  readonly source: number;
}

export function planOpenClawMcp(stateDir: string, workspaces: readonly string[], facts: ImportFacts): McpPlan {
  const root = resolve(stateDir);
  const config = readConfigObject(root);
  const servers = mcpServers(config);
  const catalog = catalogByUrl();
  const skipped: Skipped[] = [];
  const connectors: PlannedConnector[] = [];
  const usedIds = new Set<string>();
  const operatorNames = new Set(servers.keys());
  for (const name of [...servers.keys()].sort()) {
    const prepared = prepareServer(name, servers.get(name), root);
    if (prepared === null) {
      skipped.push({ kind: "mcp", sourceId: oneLine(name), reason: "server needs a url or a command" });
      continue;
    }
    const placed = placeServer(prepared, catalog, facts, usedIds);
    for (const item of prepared.skipped) skipped.push(item);
    if (placed.connector !== null) connectors.push(placed.connector);
    if (placed.skip !== undefined) skipped.push(placed.skip);
  }
  const pluginFiles = listPluginManifests(root, workspaces, loadPaths(config));
  for (const file of pluginFiles) notePluginServers(root, file, operatorNames, skipped);
  connectors.sort((left, right) => (left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0));
  return { connectors, skipped, source: servers.size + pluginServerCount(skipped) };
}

export function connectorsPending(connectors: readonly PlannedConnector[], sources: ReadonlySet<string>): boolean {
  for (const connector of connectors) {
    if (!sources.has(sourceKey("connector", connector.sourceId))) return true;
    if (connector.connection !== null && !sources.has(sourceKey("connection", connector.connection.sourceId))) return true;
  }
  return false;
}

export function applyImportedConnectors(
  db: DatabaseSync,
  dataDir: string,
  connectors: readonly PlannedConnector[],
  now: string,
): void {
  for (const planned of connectors) {
    if (!hasSource(db, "connector", planned.sourceId)) {
      writeConnector(db, dataDir, planned, now);
      insertSource(db, "connector", planned.sourceId, planned.id);
    }
    const connection = planned.connection;
    if (connection === null || hasSource(db, "connection", connection.sourceId)) continue;
    const stored = addNeedsAuthConnection(db, { id: connection.id, connector: planned.id, label: connection.label }, now);
    if (stored === null) continue;
    insertSource(db, "connection", connection.sourceId, stored.id);
  }
}

function pluginServerCount(skipped: readonly Skipped[]): number {
  let count = 0;
  for (const item of skipped) {
    if (item.kind === "mcp" && item.reason === "plugin server not imported") count += 1;
  }
  return count;
}

function readConfigObject(stateDir: string): unknown {
  const file = join(stateDir, "openclaw.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new Error("openclaw.json is missing", { cause: error });
    throw error;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("openclaw.json is not JSON");
  }
}

function mcpServers(config: unknown): Map<string, unknown> {
  const servers = new Map<string, unknown>();
  if (!isPlainObject(config) || !isPlainObject(config.mcp) || !isPlainObject(config.mcp.servers)) return servers;
  for (const name of Object.keys(config.mcp.servers)) {
    if (name.length === 0 || name.length > 200 || name.includes("\0")) continue;
    servers.set(name, config.mcp.servers[name]);
  }
  return servers;
}

function loadPaths(config: unknown): string[] {
  if (!isPlainObject(config) || !isPlainObject(config.plugins) || !isPlainObject(config.plugins.load)) return [];
  const paths = config.plugins.load.paths;
  if (!Array.isArray(paths)) return [];
  const found: string[] = [];
  for (const item of paths) {
    if (typeof item === "string" && item.length > 0 && item.length <= 1024 && !item.includes("\0")) found.push(item);
  }
  return found;
}

function prepareServer(name: string, value: unknown, stateDir: string): PreparedServer | null {
  if (!isPlainObject(value)) return null;
  const secrets = secretValues(value);
  const display = containsSecret(name, secrets) ? "server" : oneLine(name);
  const skipped: Skipped[] = [];
  if (containsSecret(name, secrets)) {
    skipped.push({ kind: "mcp", sourceId: "server", reason: "server name is a secret value" });
    return blocked(display, skipped);
  }
  const command = typeof value.command === "string" ? value.command : undefined;
  const url = typeof value.url === "string" ? value.url : undefined;
  const hasCommand = command !== undefined && command.trim().length > 0;
  if (!hasCommand && url === undefined) return null;
  if (hasCommand && containsSecret(command, secrets)) {
    skipped.push({ kind: "mcp", sourceId: display, reason: "command argument is a secret value" });
    return blocked(display, skipped);
  }
  const transport = typeof value.transport === "string" ? value.transport : undefined;
  if (hasCommand) {
    const args = commandArgs(value, secrets, display, skipped);
    if (args === null) return blocked(display, skipped);
    const cwd = commandCwd(value, stateDir, secrets, display, skipped);
    if (cwd === null) return blocked(display, skipped);
    if (transport !== undefined && transport !== "stdio" && transport !== "sse" && transport !== "streamable-http") {
      skipped.push({ kind: "mcp", sourceId: display, reason: "transport not supported" });
      return blocked(display, skipped);
    }
    const fields = keyFieldsOf(value, secrets, display, skipped);
    const hidden = hiddenTools(value, display, skipped);
    const oauth = value.auth === "oauth";
    const auth: ConnectorAuth = oauth ? "oauth" : fields.length > 0 ? "key" : "local";
    skipped.push({ kind: "mcp", sourceId: display, reason: "command disabled until confirmed" });
    return {
      name,
      display,
      target: { transport: "stdio", command, args, cwd: cwd.cwd },
      auth,
      keyFields: fields,
      hidden,
      enabled: false,
      sse: false,
      skipped,
    };
  }
  if (url === undefined || containsSecret(url, secrets)) {
    skipped.push({ kind: "mcp", sourceId: display, reason: "url contains a secret value" });
    return blocked(display, skipped);
  }
  const problem = remoteUrlProblem(url);
  if (problem !== null) {
    skipped.push({ kind: "mcp", sourceId: display, reason: problem });
    return blocked(display, skipped);
  }
  if (transport !== undefined && transport !== "sse" && transport !== "streamable-http" && transport !== "stdio") {
    skipped.push({ kind: "mcp", sourceId: display, reason: "transport not supported" });
    return blocked(display, skipped);
  }
  if (transport === "stdio") {
    skipped.push({ kind: "mcp", sourceId: display, reason: "stdio transport requires a command" });
    return blocked(display, skipped);
  }
  const sse = transport === "sse";
  const fields = keyFieldsOf(value, secrets, display, skipped);
  const hidden = hiddenTools(value, display, skipped);
  const oauth = value.auth === "oauth";
  const auth: ConnectorAuth = oauth ? "oauth" : fields.length > 0 ? "key" : "none";
  const enabled = value.enabled !== false && !sse;
  if (sse) skipped.push({ kind: "mcp", sourceId: display, reason: "sse imported disabled" });
  return { name, display, target: { transport: "http", url }, auth, keyFields: fields, hidden, enabled, sse, skipped };
}

function blocked(display: string, skipped: Skipped[]): PreparedServer {
  return {
    name: display,
    display,
    target: { transport: "http", url: "https://invalid.example" },
    auth: "none",
    keyFields: [],
    hidden: [],
    enabled: false,
    sse: false,
    skipped,
  };
}

function placeServer(
  prepared: PreparedServer,
  catalog: ReadonlyMap<string, CatalogHit>,
  facts: ImportFacts,
  usedIds: Set<string>,
): { readonly connector: PlannedConnector | null; readonly skip?: Skipped } {
  const rejected = prepared.skipped.some((item) => item.reason !== "command disabled until confirmed" && item.reason !== "sse imported disabled" && !item.reason.startsWith("tool filter") && item.reason !== "catalog field not added" && item.reason !== "secret field not copied" && item.reason !== "key field left out");
  if (rejected) return { connector: null };
  const display = prepared.display;
  const sourceId = `mcp:${display}`;
  const slugId = slugify(prepared.name);
  if (!parse(slug, slugId).ok) return { connector: null, skip: { kind: "mcp", sourceId: display, reason: "server name is not a slug" } };
  const catalogHit = prepared.target.transport === "http" ? catalog.get(urlKey(prepared.target.url) ?? "") : undefined;
  if (catalogHit?.ambiguous === true) {
    return { connector: null, skip: { kind: "mcp", sourceId: display, reason: "more than one catalog connector" } };
  }
  const catalogPlugin = catalogHit === undefined ? null : catalogHit.pluginId;
  const id = catalogHit === undefined ? slugId : catalogHit.connector.id;
  if (usedIds.has(id)) return { connector: null, skip: { kind: "mcp", sourceId: display, reason: "duplicate connector" } };
  const known = facts.connectors.find((item) => item.id === id);
  if (known !== undefined && !facts.sources.has(sourceKey("connector", sourceId)) && !sameConnector(known, prepared, catalogPlugin)) {
    return { connector: null, skip: { kind: "mcp", sourceId: display, reason: "already present" } };
  }
  usedIds.add(id);
  const baseRules = catalogHit === undefined ? [] : catalogHit.connector.toolRules;
  const auth: ConnectorAuth = catalogHit === undefined ? prepared.auth : catalogHit.connector.auth;
  const keyFields = catalogHit === undefined ? prepared.keyFields : [];
  if (catalogHit !== undefined) noteCatalogFields(prepared, display);
  const title = catalogHit === undefined ? titleOf(prepared.name, slugId) : catalogHit.connector.title;
  if (title === null) return { connector: null, skip: { kind: "mcp", sourceId: display, reason: "server name is not a title" } };
  const toolRules = withHidden(baseRules, prepared.hidden);
  const connection = oauthConnection(prepared.name, slugId, auth, id, facts, known);
  if (connection.skip !== undefined) prepared.skipped.push(connection.skip);
  const target = catalogHit?.connector.transport === "http"
    ? { transport: "http" as const, url: catalogHit.connector.url }
    : prepared.target;
  return {
    connector: {
      sourceId,
      id,
      title,
      catalogPlugin,
      auth,
      keyFields,
      toolRules,
      enabled: prepared.enabled,
      connection: connection.connection,
      target,
    },
  };
}

function noteCatalogFields(prepared: PreparedServer, display: string): void {
  for (const field of prepared.keyFields) {
    prepared.skipped.push({ kind: "mcp", sourceId: `${display} ${field.name}`, reason: "catalog field not added" });
  }
}

function oauthConnection(
  name: string,
  slugId: string,
  auth: ConnectorAuth,
  connectorId: string,
  facts: ImportFacts,
  known: KnownConnector | undefined,
): { readonly connection: PlannedConnection | null; readonly skip?: Skipped } {
  if (auth !== "oauth") return { connection: null };
  const display = oneLine(name);
  const sourceId = `mcp-connection:${display}`;
  const connectionId = `mcp-${slugId}`;
  const label = slugId;
  const owned = facts.sources.has(sourceKey("connection", sourceId));
  if (!owned && facts.accountIds.has(connectionId)) {
    return { connection: null, skip: { kind: "mcp", sourceId: display, reason: "connection id is taken" } };
  }
  if (!owned && known !== undefined && known.labels.includes(label)) {
    return { connection: null, skip: { kind: "mcp", sourceId: display, reason: "label is taken" } };
  }
  if (!parse(id, connectionId).ok || !parse(slug, label).ok) {
    return { connection: null, skip: { kind: "mcp", sourceId: display, reason: "connection id is taken" } };
  }
  return {
    connection: { sourceId, id: connectionId, label },
    skip: { kind: "mcp", sourceId: display, reason: "sign in again" },
  };
}

function sameConnector(known: KnownConnector, prepared: PreparedServer, catalogPlugin: string | null): boolean {
  if (catalogPlugin !== null) return known.pluginId === catalogPlugin;
  if (known.transport !== prepared.target.transport) return false;
  if (prepared.target.transport === "http") return known.url === prepared.target.url;
  return known.command === prepared.target.command && known.cwd === prepared.target.cwd && sameArgs(known.args, prepared.target.args);
}

function sameArgs(stored: string | null, args: readonly string[]): boolean {
  if (stored === null) return args.length === 0;
  try {
    const parsed = JSON.parse(stored) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== args.length) return false;
    return parsed.every((item, index) => item === args[index]);
  } catch {
    return false;
  }
}

function catalogByUrl(): Map<string, CatalogHit> {
  const hits = new Map<string, CatalogHit>();
  const root = shippedCatalogRoot();
  if (root === null) return hits;
  for (const entry of loadCatalog(root)) {
    const manifest = readPlugin(entry.dir);
    for (const connector of manifest.connectors) {
      if (connector.transport !== "http") continue;
      const key = urlKey(connector.url);
      if (key === null) continue;
      const prior = hits.get(key);
      if (prior !== undefined) {
        hits.set(key, { pluginId: prior.pluginId, connector: prior.connector, ambiguous: true });
        continue;
      }
      hits.set(key, { pluginId: entry.id, connector, ambiguous: false });
    }
  }
  return hits;
}

function writeConnector(db: DatabaseSync, dataDir: string, planned: PlannedConnector, now: string): void {
  if (planned.catalogPlugin !== null && readPluginRecord(db, planned.catalogPlugin) === null) {
    installPlugin(db, dataDir, { key: importKey(planned.id), catalog: planned.catalogPlugin }, now, "import");
  }
  const current = readConnector(db, planned.id);
  if (current === null) {
    if (planned.catalogPlugin !== null) throw new Error(`catalog connector ${planned.id} was not installed`);
    addConnector(
      db,
      {
        id: planned.id,
        title: planned.title,
        target: planned.target,
        auth: planned.auth,
        keyFields: [...planned.keyFields],
        toolRules: [...planned.toolRules],
      },
      now,
    );
  }
  const stored = readConnector(db, planned.id);
  if (stored === null) throw new Error("connector insert did not return a row");
  if (stored.enabled === planned.enabled && canonicalJson(stored.toolRules) === canonicalJson(planned.toolRules)) return;
  updateConnector(
    db,
    { id: planned.id, key: importKey(planned.id), enabled: planned.enabled, toolRules: [...planned.toolRules] },
    now,
  );
}

function importKey(connectorId: string): string {
  const key = `import-${connectorId}`;
  if (!parse(id, key).ok) throw new Error("import key is invalid");
  return key;
}

function hasSource(db: DatabaseSync, kind: string, sourceId: string): boolean {
  return db.prepare("SELECT 1 AS ok FROM import_sources WHERE kind = ? AND source_id = ?").get(kind, sourceId) !== undefined;
}

function insertSource(db: DatabaseSync, kind: string, sourceId: string, rowId: string): void {
  db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES (?, ?, ?)").run(kind, sourceId, rowId);
}

function secretValues(server: Record<string, unknown>): Set<string> {
  const secrets = new Set<string>();
  addSecrets(secrets, server.env);
  addSecrets(secrets, server.headers);
  addSecrets(secrets, server.oauth);
  if (typeof server.clientCert === "string") addSecrets(secrets, server.clientCert);
  if (typeof server.clientKey === "string") addSecrets(secrets, server.clientKey);
  return secrets;
}

function addSecrets(secrets: Set<string>, value: unknown): void {
  if (typeof value === "string") {
    if (value.length >= SECRET_MIN) secrets.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) addSecrets(secrets, item);
    return;
  }
  if (!isPlainObject(value)) return;
  for (const key of Object.keys(value)) addSecrets(secrets, value[key]);
}

function containsSecret(value: string, secrets: ReadonlySet<string>): boolean {
  for (const secret of secrets) {
    if (value.includes(secret)) return true;
  }
  return false;
}

function commandArgs(server: Record<string, unknown>, secrets: ReadonlySet<string>, display: string, skipped: Skipped[]): string[] | null {
  if (!Object.hasOwn(server, "args")) return [];
  if (!Array.isArray(server.args) || server.args.length > 64) {
    skipped.push({ kind: "mcp", sourceId: display, reason: "command arguments are invalid" });
    return null;
  }
  const args: string[] = [];
  for (const item of server.args) {
    if (typeof item !== "string" || item.length > 1024) {
      skipped.push({ kind: "mcp", sourceId: display, reason: "command arguments are invalid" });
      return null;
    }
    if (containsSecret(item, secrets)) {
      skipped.push({ kind: "mcp", sourceId: display, reason: "command argument is a secret value" });
      return null;
    }
    args.push(item);
  }
  return args;
}

function commandCwd(
  server: Record<string, unknown>,
  stateDir: string,
  secrets: ReadonlySet<string>,
  display: string,
  skipped: Skipped[],
): { readonly cwd: string | null } | null {
  if (!Object.hasOwn(server, "cwd") || server.cwd === undefined) return { cwd: null };
  if (typeof server.cwd !== "string" || server.cwd.length < 1 || server.cwd.includes("\0")) {
    skipped.push({ kind: "mcp", sourceId: display, reason: "working directory is invalid" });
    return null;
  }
  if (containsSecret(server.cwd, secrets)) {
    skipped.push({ kind: "mcp", sourceId: display, reason: "working directory is a secret value" });
    return null;
  }
  const cwd = isAbsolute(server.cwd) ? server.cwd : resolve(stateDir, server.cwd);
  if (cwd.length > 1024) {
    skipped.push({ kind: "mcp", sourceId: display, reason: "working directory is invalid" });
    return null;
  }
  return { cwd };
}

function keyFieldsOf(server: Record<string, unknown>, secrets: ReadonlySet<string>, display: string, skipped: Skipped[]): KeyField[] {
  const fields: KeyField[] = [];
  const seen = new Set<string>();
  pushNames(fields, seen, namesOf(server.headers), "header", secrets, display, skipped);
  pushNames(fields, seen, namesOf(server.env), "env", secrets, display, skipped);
  if (typeof server.clientCert === "string" && server.clientCert.length > 0) {
    pushNames(fields, seen, ["clientCert"], "env", secrets, display, skipped);
  }
  if (typeof server.clientKey === "string" && server.clientKey.length > 0) {
    pushNames(fields, seen, ["clientKey"], "env", secrets, display, skipped);
  }
  return fields;
}

function namesOf(value: unknown): string[] {
  if (!isPlainObject(value)) return [];
  return Object.keys(value);
}

function pushNames(
  fields: KeyField[],
  seen: Set<string>,
  names: readonly string[],
  where: "header" | "env",
  secrets: ReadonlySet<string>,
  display: string,
  skipped: Skipped[],
): void {
  for (const name of names) {
    if (fields.length >= 16) {
      skipped.push({ kind: "mcp", sourceId: display, reason: "key field left out" });
      continue;
    }
    if (containsSecret(name, secrets) || !HEADER_NAME.test(name) || name.length > 128) {
      skipped.push({ kind: "mcp", sourceId: display, reason: "secret field not copied" });
      continue;
    }
    const fieldId = slugify(name);
    const parsed = parse(keyField, { id: fieldId, label: name.slice(0, 200), where, name, secret: true });
    if (!parsed.ok || seen.has(parsed.value.id)) {
      skipped.push({ kind: "mcp", sourceId: display, reason: "secret field not copied" });
      continue;
    }
    seen.add(parsed.value.id);
    fields.push(parsed.value);
  }
}

function hiddenTools(server: Record<string, unknown>, display: string, skipped: Skipped[]): string[] {
  const filter = server.toolFilter;
  if (filter === undefined) return [];
  if (!isPlainObject(filter)) {
    skipped.push({ kind: "mcp", sourceId: display, reason: "tool filter ignored" });
    return [];
  }
  const include = filterNames(filter.include, display, "include", skipped);
  const exclude = filterNames(filter.exclude, display, "exclude", skipped);
  if (include.exact.length > 0) {
    skipped.push({
      kind: "mcp",
      sourceId: display,
      reason: `tool filter include ${include.exact.join(", ")}; other tools stay visible`,
    });
  }
  return exclude.exact;
}

function filterNames(
  value: unknown,
  display: string,
  which: "include" | "exclude",
  skipped: Skipped[],
): { readonly exact: string[] } {
  if (value === undefined) return { exact: [] };
  if (!Array.isArray(value)) {
    skipped.push({ kind: "mcp", sourceId: display, reason: "tool filter ignored" });
    return { exact: [] };
  }
  const exact: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || item.length > 128) continue;
    if (!TOOL_NAME.test(item)) {
      skipped.push({ kind: "mcp", sourceId: `${display} ${which} ${oneLine(item)}`, reason: "tool filter pattern not applied" });
      continue;
    }
    if (!exact.includes(item)) exact.push(item);
  }
  exact.sort();
  return { exact };
}

function withHidden(rules: readonly ToolRule[], hidden: readonly string[]): ToolRule[] {
  const byName = new Map(rules.map((rule) => [rule.name, rule]));
  for (const name of hidden) {
    const existing = byName.get(name);
    if (existing !== undefined) {
      byName.set(name, { ...existing, hidden: true });
      continue;
    }
    const effect = effectFor({
      name,
      userEffect: null,
      pluginEffect: null,
      trustReadOnly: false,
      readOnlyHint: false,
      destructiveHint: false,
    });
    const parsed = parse(toolRule, { name, effect, hidden: true });
    if (parsed.ok) byName.set(name, parsed.value);
  }
  return [...byName.values()].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)).slice(0, 200);
}

function titleOf(name: string, slugId: string): string | null {
  const title = oneLine(name);
  if (parse(label, title).ok) return title;
  return parse(label, slugId).ok ? slugId : null;
}

function remoteUrlProblem(value: string): string | null {
  if (value.length < 1 || value.length > 2048) return "remote URL is not https or loopback";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "remote URL is not https or loopback";
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) return "url has a username or password";
  const hostname = parsed.hostname.replaceAll("[", "").replaceAll("]", "");
  const loopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  if (parsed.protocol === "https:" && hostname.length > 0) return null;
  if (parsed.protocol === "http:" && loopback) return null;
  return "remote URL is not https or loopback";
}

function urlKey(value: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) return null;
  const hostname = parsed.hostname.replaceAll("[", "").replaceAll("]", "").toLowerCase();
  let path = parsed.pathname;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  const port = parsed.port.length > 0 ? `:${parsed.port}` : "";
  return `${parsed.protocol}//${hostname}${port}${path}${parsed.search}`;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/g, "");
}

function oneLine(value: string): string {
  const cleaned = value.replace(/[\r\n]/g, " ").slice(0, 200);
  return cleaned.length > 0 ? cleaned : "server";
}

function listPluginManifests(stateDir: string, workspaces: readonly string[], paths: readonly string[]): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  collectManifests(join(stateDir, "extensions"), files, seen);
  for (const workspace of workspaces) collectManifests(join(workspace, ".openclaw", "extensions"), files, seen);
  for (const path of paths) {
    const absolute = isAbsolute(path) ? path : resolve(stateDir, path);
    const info = lstatOrNull(absolute);
    if (info === null || info.isSymbolicLink()) continue;
    if (info.isFile() && absolute.endsWith(MANIFEST)) addManifest(absolute, files, seen);
    if (info.isDirectory()) addManifest(join(absolute, MANIFEST), files, seen);
  }
  files.sort();
  return files;
}

function collectManifests(root: string, files: string[], seen: Set<string>): void {
  const info = lstatOrNull(root);
  if (info === null || info.isSymbolicLink() || !info.isDirectory()) return;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    addManifest(join(root, entry.name, MANIFEST), files, seen);
  }
}

function addManifest(file: string, files: string[], seen: Set<string>): void {
  const info = lstatOrNull(file);
  if (info === null || info.isSymbolicLink() || !info.isFile()) return;
  const key = resolve(file);
  if (seen.has(key)) return;
  seen.add(key);
  files.push(file);
}

function notePluginServers(stateDir: string, file: string, operatorNames: ReadonlySet<string>, skipped: Skipped[]): void {
  const info = lstatOrNull(file);
  if (info === null || !info.isFile() || info.size > 1_000_000) {
    skipped.push({ kind: "mcp", sourceId: pluginLabel(stateDir, file), reason: "plugin manifest is too large" });
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    skipped.push({ kind: "mcp", sourceId: pluginLabel(stateDir, file), reason: "plugin manifest is not JSON" });
    return;
  }
  if (!isPlainObject(parsed)) {
    skipped.push({ kind: "mcp", sourceId: pluginLabel(stateDir, file), reason: "plugin manifest is not JSON" });
    return;
  }
  const pluginId = pluginIdOf(parsed, file);
  const servers = parsed.mcpServers;
  if (!isPlainObject(servers)) return;
  for (const name of Object.keys(servers).sort()) {
    if (operatorNames.has(name)) continue;
    const server = servers[name];
    const secrets = isPlainObject(server) ? secretValues(server) : new Set<string>();
    const visible = !containsSecret(name, secrets);
    skipped.push({
      kind: "mcp",
      sourceId: visible ? `${pluginId} ${oneLine(name)}` : pluginId,
      reason: "plugin server not imported",
    });
  }
}

function pluginIdOf(manifest: Record<string, unknown>, file: string): string {
  if (typeof manifest.id === "string" && parse(slug, manifest.id).ok) return manifest.id;
  if (typeof manifest.name === "string" && parse(slug, manifest.name).ok) return manifest.name;
  const directory = file.split(sep).at(-2) ?? "plugin";
  return parse(slug, directory).ok ? directory : "plugin";
}

function pluginLabel(stateDir: string, file: string): string {
  const relativePath = file.startsWith(stateDir) ? file.slice(stateDir.length).replaceAll(sep, "/").replace(/^\//, "") : "plugin";
  return oneLine(relativePath);
}

function lstatOrNull(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
    throw error;
  }
}

export function knownConnectorFromRow(row: Row, labels: readonly string[]): KnownConnector | null {
  const transport = textOrNull(row, "transport");
  const connectorId = textOrNull(row, "id");
  if (connectorId === null || connectorId.length === 0) return null;
  if (transport !== "http" && transport !== "stdio") return null;
  return {
    id: connectorId,
    pluginId: textOrNull(row, "plugin_id"),
    transport,
    url: textOrNull(row, "url"),
    command: textOrNull(row, "command"),
    args: textOrNull(row, "args"),
    cwd: textOrNull(row, "cwd"),
    labels,
  };
}
