import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, type Stats } from "node:fs";
import { join } from "node:path";
import {
  CONNECTION_TOOLS_MAX,
  GOOGLE_MCP_CONNECTORS,
  connectorAuth,
  googleMcpEnabled,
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
import { errorCode } from "../daemon/errors.js";
import { MethodError } from "../protocol/errors.js";
import { skillDescription } from "../skills/skills.js";

type SkippedKind = "hooks" | "commands" | "agents" | "language-servers";

type PluginSkill = {
  readonly name: string;
  readonly description: string;
};

export type ParsedConnector = {
  readonly id: string;
  readonly title: string;
  readonly auth: ConnectorAuth;
  readonly keyFields: readonly KeyField[];
  readonly guidelines: string;
  readonly toolRules: readonly ToolRule[];
  readonly trustReadOnly: boolean;
} & (
  | { readonly transport: "http"; readonly url: string }
  | { readonly transport: "stdio"; readonly command: string; readonly args: readonly string[]; readonly cwd: string | null }
);

export type PluginManifest = {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly description: string;
  readonly hash: string;
  readonly skills: readonly PluginSkill[];
  readonly skipped: readonly { readonly kind: SkippedKind; readonly path: string }[];
  readonly connectors: readonly ParsedConnector[];
};

type RawServer = {
  readonly headerNames: readonly string[];
  readonly envNames: readonly string[];
} & (
  | { readonly transport: "http"; readonly url: string }
  | { readonly transport: "stdio"; readonly command: string; readonly args: readonly string[]; readonly cwd: string | null }
);

const SKILL_NAME = /^[a-z0-9-]{1,64}$/;
const PLUGIN_MANIFEST_KEYS = new Set(["server", "servers", "title", "auth", "guidelines", "fields", "tools"]);

export function readPlugin(dir: string): PluginManifest {
  assertRealDirectory(dir);
  const skipped = skippedEntries(dir);
  if (skipped.length > 32) invalid("the plugin lists too many skipped parts");
  const pluginRel = pluginJsonRel(dir);
  const mcpRel = chooseMcp(dir);
  const manifestRel = manifestFile(dir);
  const identity = parsePluginJson(readJsonFile(join(dir, pluginRel), "plugin.json"));
  const skills = readSkills(dir);
  const servers = mcpRel === null ? new Map<string, RawServer>() : parseMcp(readJsonFile(join(dir, mcpRel), "the MCP file"));
  const parsed = manifestRel === null
    ? connectorsFromMcp(servers)
    : parseManifest(readJsonFile(join(dir, manifestRel), "classify.json"), servers);
  const connectors = googleMcpEnabled() ? parsed : parsed.filter((connector) => !isGoogleMcp(connector));
  const hashed = [pluginRel];
  if (mcpRel !== null) hashed.push(mcpRel);
  if (manifestRel !== null) hashed.push(manifestRel);
  for (const skill of skills) hashed.push(`skills/${skill.name}/SKILL.md`);
  const trimmed = identity.description.trim();
  return {
    id: identity.id,
    version: identity.version,
    title: trimmed.length === 0 ? identity.id : trimmed.slice(0, 200),
    description: trimmed.slice(0, 8000),
    hash: connectors.length === parsed.length ? hashFiles(dir, hashed) : hiddenHash(hashFiles(dir, hashed)),
    skills,
    skipped,
    connectors,
  };
}

function isGoogleMcp(connector: ParsedConnector): boolean {
  if (!GOOGLE_MCP_CONNECTORS.has(connector.id) || connector.transport !== "http") return false;
  try {
    return new URL(connector.url).hostname.endsWith(".googleapis.com");
  } catch {
    return false;
  }
}

function hiddenHash(hash: string): string {
  return createHash("sha256").update(hash).update("\ngoogle-mcp-off").digest("hex");
}

export function pluginIdentity(dir: string): { readonly id: string; readonly version: string } {
  const parsed = parsePluginJson(readJsonFile(join(dir, pluginJsonRel(dir)), "plugin.json"));
  return { id: parsed.id, version: parsed.version };
}

function skippedEntries(root: string): { readonly kind: SkippedKind; readonly path: string }[] {
  const skipped: { kind: SkippedKind; path: string }[] = [];
  walk(root, "");
  skipped.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return skipped;

  function walk(dir: string, rel: string): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") invalid("the plugin folder cannot be read");
      throw error;
    }
    for (const entry of entries) {
      const relPath = rel.length === 0 ? entry.name : `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) invalid("the plugin contains a symlink");
      if (rel.length === 0) {
        const kind = skippedKind(entry.name);
        if (kind !== undefined) {
          if (relPath.length > 256) invalid("a skipped path is invalid");
          skipped.push({ kind, path: relPath });
        }
      }
      if (!entry.isDirectory()) continue;
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      walk(join(dir, entry.name), relPath);
    }
  }
}

function skippedKind(name: string): SkippedKind | undefined {
  if (name === "hooks" || name === "hooks.json") return "hooks";
  if (name === "commands") return "commands";
  if (name === "agents") return "agents";
  if (name === ".lsp.json" || name === "lsp") return "language-servers";
  return undefined;
}

function readSkills(dir: string): PluginSkill[] {
  const root = join(dir, "skills");
  const info = lstatOrNull(root);
  if (info === null) return [];
  if (info.isSymbolicLink()) invalid("the plugin contains a symlink");
  if (!info.isDirectory()) invalid("skills is not a directory");
  const skills: PluginSkill[] = [];
  let names;
  try {
    names = readdirSync(root);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const full = join(root, name);
    const child = lstatSync(full);
    if (child.isSymbolicLink()) invalid("the plugin contains a symlink");
    if (!child.isDirectory()) continue;
    if (!SKILL_NAME.test(name)) invalid("a skill name must be a slug");
    const file = join(full, "SKILL.md");
    const skillFile = lstatOrNull(file);
    if (skillFile === null || !skillFile.isFile()) invalid("a skill needs SKILL.md");
    skills.push({ name, description: skillDescription(file) });
  }
  if (skills.length > 64) invalid("a plugin has too many skills");
  skills.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return skills;
}

function connectorsFromMcp(servers: ReadonlyMap<string, RawServer>): ParsedConnector[] {
  const connectors: ParsedConnector[] = [];
  for (const name of [...servers.keys()].sort()) {
    if (!parse(slug, name).ok) continue;
    const server = servers.get(name);
    if (server === undefined) continue;
    const fields = fieldsFromNames(server.headerNames, server.envNames);
    const auth: ConnectorAuth = fields.length > 0 ? "key" : server.transport === "http" ? "none" : "local";
    connectors.push(toParsed(name, name, auth, fields, "", [], server));
  }
  return connectors;
}

function parseManifest(value: unknown, servers: ReadonlyMap<string, RawServer>): ParsedConnector[] {
  if (!isPlainObject(value)) invalid("classify.json must be an object");
  for (const key of Object.keys(value)) {
    if (key !== "connectors") invalid("classify.json has an unknown field");
  }
  if (!isPlainObject(value.connectors)) invalid("classify.json connectors must be an object");
  const connectors: ParsedConnector[] = [];
  for (const id of Object.keys(value.connectors).sort()) {
    connectors.push(parseConnector(id, value.connectors[id], servers));
  }
  return connectors;
}

function parseConnector(id: string, value: unknown, servers: ReadonlyMap<string, RawServer>): ParsedConnector {
  if (!parse(slug, id).ok) invalid("a connector id must be a slug");
  if (!isPlainObject(value)) invalid("a connector must be an object");
  for (const key of Object.keys(value)) {
    if (!PLUGIN_MANIFEST_KEYS.has(key)) invalid("classify.json has an unknown field");
  }
  if (typeof value.title !== "string" || !parse(label, value.title).ok) invalid("a connector title is invalid");
  const auth = parse(connectorAuth, value.auth);
  if (!auth.ok) invalid("connector auth is invalid");
  if (typeof value.guidelines !== "string" || value.guidelines.length > 8000) invalid("connector guidelines are invalid");
  if (!Object.hasOwn(value, "fields") || !Object.hasOwn(value, "tools")) invalid("classify.json is missing a connector field");
  const fields = parseFields(value.fields);
  const toolRules = parseTools(value.tools);
  const server = chosenServer(value, servers, auth.value, fields);
  const keyFields = auth.value === "key" && fields.length === 0 ? fieldsFromNames(server.headerNames, server.envNames) : fields;
  if (auth.value === "key" && keyFields.length === 0) invalid("a key connector needs at least one field");
  if (auth.value === "none" && keyFields.length > 0) invalid("a connector with no auth cannot have key fields");
  return toParsed(id, value.title, auth.value, keyFields, value.guidelines, toolRules, server);
}

function chosenServer(
  value: Record<string, unknown>,
  servers: ReadonlyMap<string, RawServer>,
  auth: ConnectorAuth,
  fields: readonly KeyField[],
): RawServer {
  if (Object.hasOwn(value, "server") && typeof value.server !== "string") invalid("classify.json server is invalid");
  if (Object.hasOwn(value, "servers")) {
    if (!Array.isArray(value.servers)) invalid("classify.json servers are invalid");
    let first: RawServer | undefined;
    let usable: RawServer | undefined;
    for (const name of value.servers) {
      if (typeof name !== "string" || name.length === 0) invalid("classify.json servers are invalid");
      const server = servers.get(name);
      if (server === undefined) continue;
      if (first === undefined) first = server;
      if (usable === undefined && carries(server, auth, fields)) usable = server;
    }
    if (first === undefined) invalid("classify.json servers are missing from the MCP file");
    if (usable === undefined) invalid("classify.json servers cannot carry this sign-in");
    return usable;
  }
  if (typeof value.server !== "string" || value.server.length === 0) invalid("classify.json server is required");
  const server = servers.get(value.server);
  if (server === undefined) invalid("classify.json server is missing from the MCP file");
  return server;
}

function carries(server: RawServer, auth: ConnectorAuth, fields: readonly KeyField[]): boolean {
  if (auth === "local") return server.transport === "stdio";
  if (auth === "oauth") return server.transport === "http";
  if (fields.length === 0) return true;
  const where = server.transport === "http" ? "header" : "env";
  return fields.every((field) => field.where === where);
}

function parseFields(value: unknown): KeyField[] {
  if (!Array.isArray(value) || value.length > 16) invalid("classify.json fields are invalid");
  const fields: KeyField[] = [];
  const seen = new Set<string>();
  for (const field of value) {
    const parsed = parse(keyField, field);
    if (!parsed.ok) invalid("classify.json fields are invalid");
    if (seen.has(parsed.value.id)) invalid("key field ids must be unique");
    seen.add(parsed.value.id);
    fields.push(parsed.value);
  }
  return fields;
}

function parseTools(value: unknown): ToolRule[] {
  if (!isPlainObject(value)) invalid("classify.json tools must be an object");
  const rules: ToolRule[] = [];
  for (const name of Object.keys(value).sort()) {
    const body = value[name];
    if (!isPlainObject(body)) invalid("classify.json tools are invalid");
    if (Object.hasOwn(body, "name") && body.name !== name) invalid("classify.json tools are invalid");
    const parsed = parse(toolRule, { ...body, name });
    if (!parsed.ok) invalid("classify.json tools are invalid");
    rules.push(parsed.value);
  }
  if (rules.length > CONNECTION_TOOLS_MAX) invalid("classify.json tools are invalid");
  return rules;
}

function parseMcp(value: unknown): Map<string, RawServer> {
  if (!isPlainObject(value) || !isPlainObject(value.mcpServers)) invalid("the MCP file needs mcpServers");
  const servers = new Map<string, RawServer>();
  for (const name of Object.keys(value.mcpServers)) servers.set(name, parseServer(value.mcpServers[name]));
  return servers;
}

function parseServer(value: unknown): RawServer {
  if (!isPlainObject(value)) invalid("an MCP server must be an object");
  const headerNames = namesOf(value, "headers");
  const envNames = namesOf(value, "env");
  const hasUrl = Object.hasOwn(value, "url");
  const hasCommand = Object.hasOwn(value, "command");
  if (hasUrl === hasCommand) invalid("an MCP server needs a url or a command");
  if (hasUrl) {
    if (typeof value.url !== "string") invalid("an MCP server url must be a string");
    assertRemoteUrl(value.url);
    return { transport: "http", url: value.url, headerNames, envNames };
  }
  if (typeof value.command !== "string" || value.command.length < 1 || value.command.length > 1024) {
    invalid("an MCP server command is invalid");
  }
  return {
    transport: "stdio",
    command: value.command,
    args: parseArgs(value),
    cwd: parseCwd(value),
    headerNames,
    envNames,
  };
}

function namesOf(value: Record<string, unknown>, key: "headers" | "env"): string[] {
  if (!Object.hasOwn(value, key)) return [];
  const names = value[key];
  if (!isPlainObject(names)) invalid(`an MCP server ${key} must be an object`);
  return Object.keys(names);
}

function parseArgs(value: Record<string, unknown>): string[] {
  if (!Object.hasOwn(value, "args")) return [];
  if (!Array.isArray(value.args) || value.args.length > 64) invalid("an MCP server args are invalid");
  const args: string[] = [];
  for (const item of value.args) {
    if (typeof item !== "string" || item.length > 1024) invalid("an MCP server args are invalid");
    args.push(item);
  }
  return args;
}

function parseCwd(value: Record<string, unknown>): string | null {
  if (!Object.hasOwn(value, "cwd")) return null;
  if (typeof value.cwd !== "string" || value.cwd.length < 1 || value.cwd.length > 1024) invalid("an MCP server cwd is invalid");
  return value.cwd;
}

function fieldsFromNames(headerNames: readonly string[], envNames: readonly string[]): KeyField[] {
  const fields: KeyField[] = [];
  const seen = new Set<string>();
  for (const name of headerNames) fields.push(fieldFrom(name, "header", seen));
  for (const name of envNames) fields.push(fieldFrom(name, "env", seen));
  return fields;
}

function fieldFrom(name: string, where: "header" | "env", seen: Set<string>): KeyField {
  const id = slugify(name);
  const labelText = name.slice(0, 200);
  const parsed = parse(keyField, { id, label: labelText, where, name, secret: true });
  if (!parsed.ok || seen.has(parsed.value.id)) invalid("a key field name is invalid");
  seen.add(parsed.value.id);
  return parsed.value;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/g, "");
}

function toParsed(
  id: string,
  title: string,
  auth: ConnectorAuth,
  keyFields: readonly KeyField[],
  guidelines: string,
  toolRules: readonly ToolRule[],
  server: RawServer,
): ParsedConnector {
  const shared = { id, title, auth, keyFields, guidelines, toolRules, trustReadOnly: false as const };
  if (server.transport === "http") return { ...shared, transport: "http", url: server.url };
  return { ...shared, transport: "stdio", command: server.command, args: server.args, cwd: server.cwd };
}

function parsePluginJson(value: unknown): { readonly id: string; readonly version: string; readonly description: string } {
  if (!isPlainObject(value)) invalid("plugin.json must be an object");
  if (typeof value.name !== "string" || !parse(slug, value.name).ok) invalid("plugin name must be a slug");
  if (typeof value.version !== "string" || value.version.length < 1 || value.version.length > 64) invalid("plugin version is invalid");
  if (typeof value.description !== "string") invalid("plugin description is required");
  return { id: value.name, version: value.version, description: value.description };
}

function manifestFile(dir: string): string | null {
  if (isRealFile(join(dir, "classify.json"))) return "classify.json";
  if (isRealFile(join(dir, "maru.json"))) return "maru.json";
  return null;
}

function pluginJsonRel(dir: string): string {
  if (isRealFile(join(dir, "plugin.json"))) return "plugin.json";
  if (isRealFile(join(dir, ".claude-plugin", "plugin.json"))) return ".claude-plugin/plugin.json";
  invalid("plugin.json is required");
}

function chooseMcp(dir: string): string | null {
  const primary = isRealFile(join(dir, "mcp.json"));
  const alternate = isRealFile(join(dir, ".mcp.json"));
  if (primary && alternate) {
    const left = readFileSync(join(dir, "mcp.json"));
    const right = readFileSync(join(dir, ".mcp.json"));
    if (!left.equals(right)) invalid("mcp.json and .mcp.json differ");
    return "mcp.json";
  }
  if (primary) return "mcp.json";
  if (alternate) return ".mcp.json";
  return null;
}

function hashFiles(dir: string, paths: readonly string[]): string {
  const hash = createHash("sha256");
  const sorted = [...paths].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  for (const rel of sorted) {
    hash.update(rel);
    hash.update("\n");
    hash.update(readFileSync(join(dir, rel)));
  }
  return hash.digest("hex");
}

function assertRemoteUrl(value: string): void {
  if (value.length < 1 || value.length > 2048) invalid("a remote URL must be https, or http on localhost");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    invalid("a remote URL must be https, or http on localhost");
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new MethodError("invalid_params", "the URL must not include a username or password");
  }
  const hostname = parsed.hostname.replaceAll("[", "").replaceAll("]", "");
  const loopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  if (parsed.protocol === "https:" && hostname.length > 0) return;
  if (parsed.protocol === "http:" && loopback) return;
  invalid("a remote URL must be https, or http on localhost");
}

function assertRealDirectory(dir: string): void {
  const info = lstatOrNull(dir);
  if (info === null) invalid("the plugin folder cannot be read");
  if (info.isSymbolicLink()) invalid("the plugin contains a symlink");
  if (!info.isDirectory()) invalid("the plugin folder is not a directory");
}

function isRealFile(file: string): boolean {
  const info = lstatOrNull(file);
  return info !== null && info.isFile();
}

function lstatOrNull(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
    throw error;
  }
}

function readJsonFile(file: string, labelText: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    invalid(`${labelText} cannot be read`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    invalid(`${labelText} is not JSON`);
  }
}

function invalid(message: string): never {
  throw new MethodError("invalid_params", message);
}
