import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CONNECTION_TOOL_DESCRIPTION_MAX,
  CONNECTION_TOOL_TITLE_MAX,
  CONNECTION_TOOLS_MAX,
  connection as connectionSchema,
  connectionTool as connectionToolSchema,
  connector as connectorSchema,
  isPlainObject,
  parse,
  type Connection,
  type ConnectionState,
  type Connector,
  type ConnectorTarget,
  type KeyField,
  type Params,
  type Result,
  type SettingValue,
} from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import { dropConnectorAllowlist } from "../permissions/allowlist.js";
import { canonicalJson } from "../permissions/canonical.js";
import { effectFor, ruleEffect } from "../permissions/effect.js";
import { DaemonError } from "../daemon/errors.js";
import { MethodError } from "../protocol/errors.js";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";
import type { Hub } from "../protocol/hub.js";
import { STDIO_START_ERROR } from "./client.js";
import { cancelElicitationsForConnection, cancelElicitationsForConnector } from "./elicitation.js";
import { refreshConnectorIcon, type DeclaredIcon } from "./icon.js";
import { forgetWorkspaceConnection, forgetWorkspaceConnector, isWorkspaceConnector } from "./workspace-data.js";
import { forgetWorkspaceConnectionFiles, forgetWorkspaceConnectorFiles } from "./workspace-files.js";
import {
  assertOAuthCredential,
  oauthResource,
  encodeOAuthSeal,
  parseOAuthSeal,
  sealSecretValues,
  scopesNote,
  unionScopes,
  useOAuthCredential,
  type OAuthAccess,
} from "./oauth.js";

const CONNECTOR_COLUMNS =
  "id, title, plugin_id, transport, url, command, args, cwd, auth, key_fields, guidelines, tool_rules, trust_read_only, default_connection_id, enabled, icon";

const CONNECTION_COLUMNS =
  "id, connector_id, label, state, detail, issuer, client_id, granted_scopes, settings, notes, tools, tools_fetched_at, last_error, created_at, account";

const MAX_BLOB_CHARS = 8192;

export interface McpToolList {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
}

type ListFailureKind = "auth" | "permission" | "error";

type CallFailureKind = ListFailureKind | "call";

export const CALL_FAILURES_BEFORE_ERROR = 3;

const callFailures = new WeakMap<DatabaseSync, Map<string, number>>();

function countCallFailure(db: DatabaseSync, id: string): number {
  const counts = callFailures.get(db) ?? new Map<string, number>();
  callFailures.set(db, counts);
  const next = (counts.get(id) ?? 0) + 1;
  counts.set(id, next);
  return next;
}

function clearCallFailures(db: DatabaseSync, id: string): void {
  callFailures.get(db)?.delete(id);
}

export type CallToolOutcome =
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly error: string;
      readonly kind: CallFailureKind;
      readonly deferred?: boolean;
      readonly scope?: string;
    };

export interface ElicitationPrompt {
  readonly message: string;
  readonly requestedSchema: Readonly<Record<string, unknown>>;
}

export type ElicitationReply =
  | { readonly action: "accept"; readonly content: Readonly<Record<string, unknown>> }
  | { readonly action: "decline" }
  | { readonly action: "cancel" }
  | { readonly action: "failed"; readonly error: string };

export type ElicitationHandler = (request: ElicitationPrompt) => Promise<ElicitationReply>;

export interface CallConnectionOptions {
  readonly onElicitation?: ElicitationHandler;
  readonly signal?: AbortSignal;
}

export type ConnectionSignal = "disable" | "enable" | "attempt" | "listed" | "auth" | "permission" | "failed";

type CallConnectionResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly state: ConnectionState; readonly message: string };

export interface McpClient {
  listTools(input: {
    readonly target: ConnectorTarget;
    readonly auth: "key" | "none" | "oauth";
    readonly headers: Readonly<Record<string, string>>;
    readonly env: Readonly<Record<string, string>>;
    readonly session?: string;
    readonly onAttempt?: (note?: string) => void;
  }): Promise<
    | {
        readonly ok: true;
        readonly tools: readonly McpToolList[];
        readonly note?: string;
        readonly icons?: readonly DeclaredIcon[];
      }
    | { readonly ok: false; readonly unavailable: true }
    | {
        readonly ok: false;
        readonly error: string;
        readonly kind?: ListFailureKind;
        readonly deferred?: boolean;
        readonly scope?: string;
      }
  >;
  deferred?(session: string): boolean;
  callTool?(input: {
    readonly target: ConnectorTarget;
    readonly auth: "key" | "none" | "oauth";
    readonly headers: Readonly<Record<string, string>>;
    readonly env: Readonly<Record<string, string>>;
    readonly session?: string;
    readonly name: string;
    readonly arguments: Record<string, unknown>;
    readonly meta?: Readonly<Record<string, string>>;
    readonly onElicitation?: ElicitationHandler;
    readonly signal?: AbortSignal;
  }): Promise<CallToolOutcome>;
  stop?(session: string): void;
  close?(): Promise<void>;
}

export const unavailableMcpClient: McpClient = {
  listTools() {
    return Promise.resolve({ ok: false, unavailable: true });
  },
};

export function nextConnectionState(state: ConnectionState, signal: ConnectionSignal): ConnectionState {
  if (state === "disabled") return signal === "enable" ? "loading" : "disabled";
  switch (signal) {
    case "disable":
      return "disabled";
    case "enable":
      return state;
    case "attempt":
      return "loading";
    case "listed":
      return "connected";
    case "auth":
      return "needs_auth";
    case "permission":
      return "needs_permission";
    case "failed":
      return "error";
    default: {
      const unreachable: never = signal;
      return unreachable;
    }
  }
}

export function definitionHash(tool: {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: unknown;
}): string {
  const body = canonicalJson({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
  });
  return createHash("sha256").update(body).digest("hex");
}

export function listConnectors(db: DatabaseSync): { connectors: Connector[] } {
  const connectors = db
    .prepare(`SELECT ${CONNECTOR_COLUMNS} FROM connectors ORDER BY id`)
    .all()
    .map((row) => toConnector(db, row));
  return { connectors };
}

export function readConnector(db: DatabaseSync, id: string): Connector | null {
  const row = db.prepare(`SELECT ${CONNECTOR_COLUMNS} FROM connectors WHERE id = ?`).get(id);
  return row === undefined ? null : toConnector(db, row);
}

export function readConnection(db: DatabaseSync, id: string): Connection | null {
  const row = db.prepare(`SELECT ${CONNECTION_COLUMNS} FROM connections WHERE id = ?`).get(id);
  return row === undefined ? null : toConnection(row);
}

export function findConnection(db: DatabaseSync, connectorId: string, label: string): Connection | null {
  const row = db
    .prepare(`SELECT ${CONNECTION_COLUMNS} FROM connections WHERE connector_id = ? AND label = ?`)
    .get(connectorId, label);
  return row === undefined ? null : toConnection(row);
}

export async function sealConnectionSecret(
  db: DatabaseSync,
  secrets: SecretStore,
  connectionId: string,
  field: string,
  value: string,
  now: string,
): Promise<void> {
  const connection = readConnection(db, connectionId);
  if (connection === null) throw new MethodError("not_found", `no connection ${connectionId}`);
  const connector = mustConnector(db, connection.connector);
  const defined = connector.keyFields.find((item) => item.id === field);
  if (connector.auth !== "key" || defined === undefined || !defined.secret) {
    throw new MethodError("invalid_params", `the connector ${connector.id} has no secret field ${field}`);
  }
  if (secrets.locked()) throw lockedError(secrets);
  let blob: string | null;
  try {
    blob = await secrets.get(connectionSecretId(connectionId));
  } catch (error) {
    rethrowSeal(error);
  }
  const current = blob === null ? {} : readBlob(blob);
  await sealFields(secrets, connector, connectionId, { ...current, [field]: value });
  withTransaction(db, () => {
    appendEvent(db, { type: "connection", ref: connectionId, createdAt: now });
  });
}

export function addConnector(db: DatabaseSync, params: Params<"connector.add">, now: string): Connector {
  const existing = readConnector(db, params.id);
  if (existing !== null) return existing;
  const keyFields = params.keyFields ?? [];
  assertDistinctFields(keyFields);
  assertAuthFields(params.auth, keyFields);
  if (params.target.transport === "http") assertRemoteUrl(params.target.url);
  return withTransaction(db, () => {
    const again = readConnector(db, params.id);
    if (again !== null) return again;
    insertConnector(db, params, keyFields);
    appendEvent(db, { type: "connector", ref: params.id, createdAt: now });
    return mustConnector(db, params.id);
  });
}

export function updateConnector(
  db: DatabaseSync,
  params: Params<"connector.update">,
  now: string,
  mcp?: McpClient,
): Connector {
  const current = readConnector(db, params.id);
  if (current === null) throw new MethodError("not_found", `no connector ${params.id}`);
  if (
    params.enabled === undefined &&
    params.guidelines === undefined &&
    params.toolRules === undefined &&
    params.trustReadOnly === undefined
  ) {
    throw new MethodError("invalid_params", "connector update needs a field to change");
  }
  const enabled = params.enabled ?? current.enabled;
  const guidelines = params.guidelines ?? current.guidelines;
  const toolRules = params.toolRules ?? current.toolRules;
  const trustReadOnly = params.trustReadOnly ?? current.trustReadOnly;
  const rulesChanged =
    trustReadOnly !== current.trustReadOnly || canonicalJson(toolRules) !== canonicalJson(current.toolRules);
  const changed =
    enabled !== current.enabled || guidelines !== current.guidelines || rulesChanged;
  if (!changed) return current;
  const enabledFlipped = enabled !== current.enabled;
  withTransaction(db, () => {
    db.prepare(
      "UPDATE connectors SET enabled = ?, guidelines = ?, tool_rules = ?, trust_read_only = ? WHERE id = ?",
    ).run(enabled ? 1 : 0, guidelines, JSON.stringify(toolRules), trustReadOnly ? 1 : 0, params.id);
    appendEvent(db, { type: "connector", ref: params.id, createdAt: now });
    if (rulesChanged) recomputeToolEffects(db, params.id, now);
    if (!enabledFlipped) return;
    const signal: ConnectionSignal = enabled ? "enable" : "disable";
    for (const connectionId of connectionIds(db, params.id)) applyConnection(db, connectionId, now, { signal });
  });
  if (enabledFlipped && !enabled) {
    for (const connectionId of connectionIds(db, params.id)) mcp?.stop?.(connectionId);
  }
  return mustConnector(db, params.id);
}

export async function removeConnector(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  now: string,
  mcp?: McpClient,
  dataDir?: string,
  hub?: Hub,
): Promise<Record<string, never>> {
  const current = readConnector(db, id);
  if (current === null) return {};
  const ids = current.connections.map((connection) => connection.id);
  cancelElicitationsForConnector(db, hub ?? null, id, now);
  await deleteSealed(secrets, ids, sealsCredential(current));
  if (dataDir !== undefined && isWorkspaceConnector(current)) forgetWorkspaceConnectorFiles(dataDir, id);
  withTransaction(db, () => forgetWorkspaceConnector(db, id, now));
  const deleted = withTransaction(db, () => {
    if (readConnector(db, id) === null) return false;
    db.prepare("UPDATE connectors SET default_connection_id = NULL WHERE id = ?").run(id);
    for (const connectionId of ids) {
      db.prepare("DELETE FROM connections WHERE id = ?").run(connectionId);
      appendEvent(db, { type: "connection", ref: connectionId, createdAt: now });
    }
    db.prepare("DELETE FROM connectors WHERE id = ?").run(id);
    appendEvent(db, { type: "connector", ref: id, createdAt: now });
    return true;
  });
  if (deleted) {
    for (const connectionId of ids) mcp?.stop?.(connectionId);
  }
  return {};
}

export function addNeedsAuthConnection(
  db: DatabaseSync,
  params: { readonly id: string; readonly connector: string; readonly label: string },
  now: string,
): Connection | null {
  const connector = readConnector(db, params.connector);
  if (connector === null || connector.auth !== "oauth") return null;
  const existing = readConnection(db, params.id);
  if (existing !== null) return existing.connector === params.connector ? existing : null;
  if (accountExists(db, params.id)) return null;
  if (labelTaken(db, params.connector, params.label, null)) return null;
  return insertConnection(db, params, [], "needs_auth", now);
}

export async function addConnection(
  db: DatabaseSync,
  secrets: SecretStore,
  params: Params<"connection.add">,
  now: string,
  deps?: { readonly fetch?: FetchLike; readonly mcp?: McpClient },
): Promise<Connection> {
  const connector = readConnector(db, params.connector);
  if (connector === null) throw new MethodError("not_found", `no connector ${params.connector}`);
  if (params.oauth !== undefined && params.fields !== undefined) {
    throw new MethodError("invalid_params", "a connection takes fields or an oauth credential");
  }
  if (connector.auth === "local") refuseLaterAuth();
  if (connector.auth === "oauth") {
    return addOAuthConnection(db, secrets, connector, params, now, deps?.fetch, deps?.mcp ?? unavailableMcpClient);
  }
  if (params.oauth !== undefined) {
    throw new MethodError("invalid_params", "this connector does not take an oauth credential");
  }
  const existing = readConnection(db, params.id);
  if (existing !== null) {
    await repairBlob(secrets, connector, existing.id, params.fields ?? []);
    return existing;
  }
  if (accountExists(db, params.id)) throw new MethodError("conflict", "that id is already an account");
  if (labelTaken(db, params.connector, params.label, null)) {
    throw new MethodError("conflict", "that label is already used");
  }
  if (connector.auth === "none") {
    if ((params.fields ?? []).length > 0) {
      throw new MethodError("invalid_params", "a connection with no auth takes no fields");
    }
    return insertConnection(db, params, [], "loading", now);
  }
  const split = splitFields(connector.keyFields, params.fields ?? []);
  await sealFields(secrets, connector, params.id, split.secret);
  try {
    return insertConnection(db, params, split.plain, "needs_auth", now);
  } catch (error) {
    const stored = readConnection(db, params.id);
    if (stored !== null) return stored;
    await discardSecret(secrets, params.id);
    if (isUnique(error)) throw new MethodError("conflict", "that label is already used");
    throw error;
  }
}

export function updateConnection(db: DatabaseSync, params: Params<"connection.update">, now: string): Connection {
  const current = readConnection(db, params.id);
  if (current === null) throw new MethodError("not_found", `no connection ${params.id}`);
  const connector = readConnector(db, current.connector);
  if (connector === null) throw new Error(`connection ${params.id} has no connector`);
  const label = params.label ?? current.label;
  if (params.label !== undefined && labelTaken(db, current.connector, params.label, current.id)) {
    throw new MethodError("conflict", "that label is already used");
  }
  const notes = params.notes ?? current.notes;
  const settings = params.settings === undefined ? current.settings : plainSettings(connector, params.settings);
  const fieldsChanged =
    label !== current.label || notes !== current.notes || canonicalJson(settings) !== canonicalJson(current.settings);
  const defaultChanged = params.default === true && connector.defaultConnection !== current.id;
  if (!fieldsChanged && !defaultChanged) return current;
  withTransaction(db, () => {
    if (fieldsChanged) {
      db.prepare("UPDATE connections SET label = ?, notes = ?, settings = ? WHERE id = ?").run(
        label,
        notes,
        JSON.stringify(settings),
        current.id,
      );
      appendEvent(db, { type: "connection", ref: current.id, createdAt: now });
    }
    if (defaultChanged) {
      db.prepare("UPDATE connectors SET default_connection_id = ? WHERE id = ?").run(current.id, current.connector);
      appendEvent(db, { type: "connector", ref: current.connector, createdAt: now });
    }
  });
  const stored = readConnection(db, params.id);
  if (stored === null) throw new Error("connection update lost the row");
  return stored;
}

export async function removeConnection(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  now: string,
  mcp?: McpClient,
  dataDir?: string,
  hub?: Hub,
): Promise<Record<string, never>> {
  const current = readConnection(db, id);
  if (current === null) return {};
  const connector = readConnector(db, current.connector);
  if (connector === null) throw new Error(`connection ${id} has no connector`);
  cancelElicitationsForConnection(db, hub ?? null, id, now);
  await deleteSealed(secrets, [id], sealsCredential(connector));
  if (dataDir !== undefined && isWorkspaceConnector(connector)) {
    forgetWorkspaceConnectionFiles(dataDir, current.connector, current.label);
  }
  withTransaction(db, () => forgetWorkspaceConnection(db, current.connector, current.label, now));
  const deleted = withTransaction(db, () => {
    const row = readConnection(db, id);
    if (row === null) return false;
    const owner = readConnector(db, row.connector);
    if (owner === null) throw new Error(`connection ${id} has no connector`);
    const wasDefault = owner.defaultConnection === id;
    if (wasDefault) {
      const oldest = db
        .prepare("SELECT id FROM connections WHERE connector_id = ? AND id <> ? ORDER BY created_at, id LIMIT 1")
        .get(row.connector, id);
      const next = oldest === undefined ? null : text(oldest, "id");
      db.prepare("UPDATE connectors SET default_connection_id = ? WHERE id = ?").run(next, row.connector);
    }
    db.prepare("DELETE FROM connections WHERE id = ?").run(id);
    appendEvent(db, { type: "connection", ref: id, createdAt: now });
    if (wasDefault) appendEvent(db, { type: "connector", ref: row.connector, createdAt: now });
    return true;
  });
  if (deleted) mcp?.stop?.(id);
  return {};
}

export async function testConnection(
  db: DatabaseSync,
  secrets: SecretStore,
  mcp: McpClient,
  id: string,
  now: string,
  fetchImpl?: FetchLike,
): Promise<Result<"connection.test">> {
  const current = readConnection(db, id);
  if (current === null) throw new MethodError("not_found", `no connection ${id}`);
  const connector = readConnector(db, current.connector);
  if (connector === null) throw new Error(`connection ${id} has no connector`);
  if (connector.auth === "local") refuseLaterAuth();
  if (connector.auth === "oauth") {
    return testOAuthConnection(db, secrets, mcp, connector, current, now, fetchImpl);
  }
  if (!connector.enabled || current.state === "disabled") {
    return { outcome: "failed", error: connectionStateMessage("disabled") };
  }
  const material = await loadMaterial(secrets, connector, current);
  if (mcp.deferred?.(id) === true) {
    return finishFailure(db, id, now, material.secrets, "failed", STDIO_START_ERROR);
  }
  let listed: Awaited<ReturnType<McpClient["listTools"]>>;
  try {
    listed = await mcp.listTools({
      target: connector.target,
      auth: connector.auth,
      headers: material.headers,
      env: material.env,
      session: id,
      onAttempt(note) {
        applyConnection(db, id, now, note === undefined ? { signal: "attempt" } : { signal: "attempt", message: note });
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "the MCP client failed";
    return finishFailure(db, id, now, material.secrets, "failed", message);
  }
  if (!listed.ok) {
    if ("unavailable" in listed) return { outcome: "failed", error: "the MCP client is not available yet" };
    return finishFailure(db, id, now, material.secrets, signalOf(listed.kind), listed.error);
  }
  const accepted = acceptTools(listed.tools, material.secrets, connector);
  if (!accepted.ok) return finishFailure(db, id, now, material.secrets, "failed", accepted.error);
  const warning = [listed.note === undefined ? null : redact(listed.note, material.secrets), accepted.warning]
    .filter((note) => note !== null)
    .join(" ");
  const stored = applyConnection(db, id, now, { signal: "listed", tools: accepted.tools, warning: warning === "" ? null : warning });
  if (stored === null) throw new MethodError("not_found", `no connection ${id}`);
  if (stored.state !== "connected") return { outcome: "failed", error: connectionStateMessage(stored.state) };
  await refreshConnectorIcon(db, connector, listed.icons ?? [], fetchImpl, now);
  return { outcome: "ok", tools: stored.tools.length };
}

export async function replaceCachedTools(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  tools: readonly McpToolList[],
  now: string,
): Promise<void> {
  const current = readConnection(db, id);
  if (current === null || current.state === "disabled") return;
  const connector = readConnector(db, current.connector);
  if (connector === null || connector.auth === "local") return;
  const material = await loadMaterial(secrets, connector, current);
  const accepted = acceptTools(tools, material.secrets, connector);
  if (!accepted.ok) {
    applyConnection(db, id, now, { signal: "failed", message: accepted.error });
    return;
  }
  withTransaction(db, () => {
    const row = readConnection(db, id);
    if (row === null || row.state === "disabled") return;
    const detail = row.state === "connected" ? listedDetail(accepted.warning, row.scopes) : row.detail;
    if (sameToolHashes(row.tools, accepted.tools) && row.detail === detail) return;
    const dropped = changedToolNames(row.tools, accepted.tools);
    if (dropped.length > 0) dropConnectorAllowlist(db, row.connector, dropped, now);
    db.prepare("UPDATE connections SET tools = ?, tools_fetched_at = ?, detail = ? WHERE id = ?").run(
      JSON.stringify(accepted.tools),
      now,
      detail,
      id,
    );
    appendEvent(db, { type: "connection", ref: id, createdAt: now });
  });
}

export async function callConnection(
  db: DatabaseSync,
  secrets: SecretStore,
  mcp: McpClient,
  id: string,
  tool: string,
  args: unknown,
  now: string,
  fetchImpl?: FetchLike,
  meta?: Readonly<Record<string, string>>,
  options?: CallConnectionOptions,
): Promise<CallConnectionResult> {
  const current = readConnection(db, id);
  if (current === null) throw new MethodError("not_found", `no connection ${id}`);
  const connector = readConnector(db, current.connector);
  if (connector === null) throw new Error(`connection ${id} has no connector`);
  if (connector.auth === "local") refuseLaterAuth();
  if (connector.auth === "oauth") {
    return callOAuthConnection(db, secrets, mcp, connector, current, tool, args, now, fetchImpl ?? fetch, options);
  }
  if (!isPlainObject(args)) throw new MethodError("invalid_params", "arguments must be an object");
  if (!connector.enabled || current.state === "disabled") return refused("disabled");
  if (current.state !== "connected") return refused(current.state);
  const material = await loadMaterial(secrets, connector, current);
  if (mcp.callTool === undefined) return finishCall(db, id, now, material.secrets, "error", "the MCP client is not available yet");
  try {
    const outcome = await mcp.callTool({
      target: connector.target,
      auth: connector.auth,
      headers: material.headers,
      env: material.env,
      session: id,
      name: tool,
      arguments: args,
      ...(meta === undefined ? {} : { meta }),
      ...(options?.onElicitation === undefined ? {} : { onElicitation: options.onElicitation }),
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
    if (outcome.ok) {
      clearCallFailures(db, id);
      return { ok: true, result: outcome.result };
    }
    if (outcome.deferred === true) return finishCall(db, id, now, material.secrets, "error", outcome.error, true);
    return finishCall(db, id, now, material.secrets, outcome.kind, outcome.error);
  } catch (error) {
    const message = error instanceof Error ? error.message : "the MCP client failed";
    return finishCall(db, id, now, material.secrets, "error", message);
  }
}

const OAUTH_REJECTED = "the authorization server rejected the credential";
const OAUTH_UNREACHABLE = "the authorization server could not be reached";

async function addOAuthConnection(
  db: DatabaseSync,
  secrets: SecretStore,
  connector: Connector,
  params: Params<"connection.add">,
  now: string,
  fetchImpl: FetchLike | undefined,
  mcp: McpClient,
): Promise<Connection> {
  const credential = params.oauth;
  if (credential === undefined) throw new MethodError("invalid_params", "an oauth connection needs a credential");
  const existing = readConnection(db, params.id);
  if (existing !== null && existing.connector !== params.connector) return existing;
  await assertOAuthCredential(connector, credential, fetchImpl ?? fetch);
  if (secrets.locked()) throw lockedError(secrets);
  const blob = encodeOAuthSeal(credential);
  if (existing !== null) {
    await putSeal(secrets, params.id, blob);
    withTransaction(db, () => {
      if (readConnection(db, params.id) === null) return;
      db.prepare(
        "UPDATE connections SET issuer = ?, client_id = ?, granted_scopes = ?, account = COALESCE(?, account), state = 'loading', detail = NULL, last_error = NULL WHERE id = ?",
      ).run(
        credential.issuer,
        credential.clientId,
        JSON.stringify([...credential.scopes]),
        credential.account ?? null,
        params.id,
      );
      appendEvent(db, { type: "connection", ref: params.id, createdAt: now });
    });
  } else {
    if (accountExists(db, params.id)) throw new MethodError("conflict", "that id is already an account");
    if (labelTaken(db, params.connector, params.label, null)) {
      throw new MethodError("conflict", "that label is already used");
    }
    await putSeal(secrets, params.id, blob);
    try {
      insertConnection(db, params, [], "loading", now, {
        issuer: credential.issuer,
        clientId: credential.clientId,
        scopes: credential.scopes,
      });
    } catch (error) {
      if (readConnection(db, params.id) === null) {
        await discardSecret(secrets, params.id);
        if (isUnique(error)) throw new MethodError("conflict", "that label is already used");
        throw error;
      }
    }
  }
  await settleOAuthList(db, secrets, mcp, connector, params.id, now, fetchImpl);
  return mustConnection(db, params.id);
}

async function testOAuthConnection(
  db: DatabaseSync,
  secrets: SecretStore,
  mcp: McpClient,
  connector: Connector,
  current: Connection,
  now: string,
  fetchImpl: FetchLike | undefined,
): Promise<Result<"connection.test">> {
  if (!connector.enabled || current.state === "disabled") {
    return { outcome: "failed", error: connectionStateMessage("disabled") };
  }
  const exchanged = await settleOAuthList(db, secrets, mcp, connector, current.id, now, fetchImpl);
  if (!exchanged.ok) return { outcome: "failed", error: exchanged.error };
  const stored = readConnection(db, current.id);
  if (stored === null) throw new MethodError("not_found", `no connection ${current.id}`);
  if (stored.state !== "connected") return { outcome: "failed", error: connectionStateMessage(stored.state) };
  return { outcome: "ok", tools: stored.tools.length };
}

async function callOAuthConnection(
  db: DatabaseSync,
  secrets: SecretStore,
  mcp: McpClient,
  connector: Connector,
  current: Connection,
  tool: string,
  args: unknown,
  now: string,
  fetchImpl: FetchLike,
  options?: CallConnectionOptions,
): Promise<CallConnectionResult> {
  if (!isPlainObject(args)) throw new MethodError("invalid_params", "arguments must be an object");
  if (!connector.enabled || current.state === "disabled") return refused("disabled");
  if (current.state !== "connected") return refused(current.state);
  if (mcp.callTool === undefined) return finishCall(db, current.id, now, [], "error", "the MCP client is not available yet");
  const callTool = mcp.callTool.bind(mcp);
  const exchanged = await withOAuth(
    db,
    secrets,
    current.id,
    now,
    fetchImpl,
    (access) =>
      callTool({
        target: oauthTarget(connector, current.issuer),
        auth: "oauth",
        headers: { Authorization: access.authorization },
        env: {},
        session: current.id,
        name: tool,
        arguments: args,
        ...(options?.onElicitation === undefined ? {} : { onElicitation: options.onElicitation }),
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),
    true,
  );
  if (!exchanged.ok) {
    const state = readConnection(db, current.id)?.state ?? "error";
    return { ok: false, state, message: state === "connected" ? exchanged.error : connectionStateMessage(state) };
  }
  clearCallFailures(db, current.id);
  return { ok: true, result: exchanged.value.result };
}

async function settleOAuthList(
  db: DatabaseSync,
  secrets: SecretStore,
  mcp: McpClient,
  connector: Connector,
  id: string,
  now: string,
  fetchImpl: FetchLike | undefined,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const exchanged = await withOAuth(db, secrets, id, now, fetchImpl ?? fetch, async (access) => {
    if (mcp.deferred?.(id) === true) return { ok: false as const, error: STDIO_START_ERROR, kind: "error" as const };
    try {
      const listed = await mcp.listTools({
        target: oauthTarget(connector, readConnection(db, id)?.issuer ?? null),
        auth: "oauth",
        headers: { Authorization: access.authorization },
        env: {},
        session: id,
        onAttempt() {
          applyConnection(db, id, now, { signal: "attempt" });
        },
      });
      if (!listed.ok && "unavailable" in listed) {
        return { ok: false as const, error: "the MCP client is not available yet", kind: "error" as const };
      }
      return listed;
    } catch (error) {
      const message = error instanceof Error ? error.message : "the MCP client failed";
      return { ok: false as const, error: message, kind: "error" as const };
    }
  });
  if (!exchanged.ok) return exchanged;
  const accepted = acceptTools(exchanged.value.tools, exchanged.secrets, connector);
  if (!accepted.ok) {
    const message = clip(redact(accepted.error, exchanged.secrets));
    applyConnection(db, id, now, { signal: "failed", message });
    return { ok: false, error: message };
  }
  const stored = applyConnection(db, id, now, { signal: "listed", tools: accepted.tools, warning: accepted.warning });
  if (stored === null) throw new MethodError("not_found", `no connection ${id}`);
  if (stored.state !== "connected") return { ok: false, error: connectionStateMessage(stored.state) };
  await refreshConnectorIcon(db, connector, exchanged.value.icons ?? [], fetchImpl, now);
  return { ok: true };
}

async function withOAuth<
  T extends
    | { readonly ok: true }
    | { readonly ok: false; readonly error?: string; readonly kind?: CallFailureKind; readonly scope?: string },
>(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  now: string,
  fetchImpl: FetchLike,
  run: (access: { readonly authorization: string; readonly secrets: readonly string[] }) => Promise<T>,
  calling = false,
): Promise<
  | { readonly ok: true; readonly value: Extract<T, { readonly ok: true }>; readonly secrets: readonly string[] }
  | { readonly ok: false; readonly error: string }
> {
  const first = await accessFor(db, secrets, id, now, fetchImpl);
  if (!first.ok) return failAccess(db, id, now, first, calling);
  const value = await run(first);
  if (isOk(value)) return { ok: true, value, secrets: first.secrets };
  const problem = failureOf(value);
  if (!problem.auth) return storeOAuthProblem(db, id, now, problem, first.secrets, calling);
  const second = await accessFor(db, secrets, id, now, fetchImpl, first.accessToken);
  if (!second.ok) return failAccess(db, id, now, second, calling);
  const retried = await run(second);
  if (isOk(retried)) return { ok: true, value: retried, secrets: second.secrets };
  const again = failureOf(retried);
  return storeOAuthProblem(db, id, now, again.auth ? { ...again, error: OAUTH_REJECTED } : again, second.secrets, calling);
}

function isOk<T extends { readonly ok: boolean }>(value: T): value is Extract<T, { readonly ok: true }> {
  return value.ok;
}

function failureOf(value: {
  readonly ok: boolean;
  readonly error?: string;
  readonly kind?: CallFailureKind;
  readonly scope?: string;
}): { readonly auth: boolean; readonly permission: boolean; readonly call: boolean; readonly error: string; readonly scope?: string } {
  return {
    auth: value.kind === "auth",
    permission: value.kind === "permission",
    call: value.kind === "call",
    error: value.error ?? "the MCP client failed",
    ...(value.scope === undefined ? {} : { scope: value.scope }),
  };
}

function storeOAuthProblem(
  db: DatabaseSync,
  id: string,
  now: string,
  problem: { readonly auth: boolean; readonly permission: boolean; readonly call?: boolean; readonly error: string; readonly scope?: string },
  hidden: readonly string[],
  calling = false,
): { readonly ok: false; readonly error: string } {
  const message = clip(redact(problem.error, hidden));
  if (calling && !problem.auth && !problem.permission) {
    settleCallFailure(db, id, now, problem.call === true ? "call" : "error", message);
    return { ok: false, error: message };
  }
  const signal = problem.auth ? "auth" : problem.permission ? "permission" : "failed";
  const scopes = problem.permission ? unionScopes(readConnection(db, id)?.scopes ?? [], problem.scope) : undefined;
  applyConnection(db, id, now, { signal, message, ...(scopes === undefined ? {} : { scopes }) });
  return { ok: false, error: message };
}

async function accessFor(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  now: string,
  fetchImpl: FetchLike,
  usedAccessToken?: string,
): Promise<OAuthAccess> {
  return useOAuthCredential({
    id,
    fetch: fetchImpl,
    now: new Date(now),
    scopes: readConnection(db, id)?.scopes ?? [],
    ...(usedAccessToken === undefined ? {} : { force: true, usedAccessToken }),
    readState: () => readConnection(db, id)?.state ?? null,
    readBlob: async () => {
      try {
        return await secrets.get(connectionSecretId(id));
      } catch (error) {
        rethrowSeal(error);
      }
    },
    writeBlob: (blob) => putSeal(secrets, id, blob),
    markNeedsAuth: () => {
      applyConnection(db, id, now, { signal: "auth", message: OAUTH_REJECTED });
    },
  });
}

function failAccess(
  db: DatabaseSync,
  id: string,
  now: string,
  access: Extract<OAuthAccess, { readonly ok: false }>,
  calling = false,
): { readonly ok: false; readonly error: string } {
  if (access.reason === "missing") throw new MethodError("unavailable", "this connection has no credential");
  if (access.reason === "needs_auth") {
    const row = readConnection(db, id);
    const message = row !== null && row.lastError !== null && row.lastError.length > 0 ? row.lastError : OAUTH_REJECTED;
    if (row !== null && row.state !== "needs_auth") {
      applyConnection(db, id, now, { signal: "auth", message });
    }
    return { ok: false, error: message };
  }
  if (calling) settleCallFailure(db, id, now, "error", OAUTH_UNREACHABLE);
  else applyConnection(db, id, now, { signal: "failed", message: OAUTH_UNREACHABLE });
  return { ok: false, error: OAUTH_UNREACHABLE };
}

async function putSeal(secrets: SecretStore, id: string, blob: string): Promise<void> {
  try {
    await secrets.put(connectionSecretId(id), blob);
  } catch (error) {
    rethrowSeal(error);
  }
}

function insertConnector(db: DatabaseSync, params: Params<"connector.add">, keyFields: readonly KeyField[]): void {
  const target = params.target;
  const http = target.transport === "http";
  db.prepare(
    `INSERT INTO connectors (
      id, title, plugin_id, transport, url, command, args, cwd, auth,
      key_fields, guidelines, tool_rules, trust_read_only, default_connection_id, enabled
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)`,
  ).run(
    params.id,
    params.title,
    target.transport,
    http ? target.url : null,
    http ? null : target.command,
    http ? null : JSON.stringify(target.args),
    http ? null : target.cwd,
    params.auth,
    JSON.stringify(keyFields),
    params.guidelines ?? "",
    JSON.stringify(params.toolRules ?? []),
    params.trustReadOnly === true ? 1 : 0,
  );
}

function insertConnection(
  db: DatabaseSync,
  params: Params<"connection.add">,
  plain: readonly SettingValue[],
  state: "loading" | "needs_auth",
  now: string,
  oauth?: { readonly issuer: string; readonly clientId: string; readonly scopes: readonly string[] },
): Connection {
  return withTransaction(db, () => {
    const already = readConnection(db, params.id);
    if (already !== null) return already;
    const before = db
      .prepare("SELECT count(*) AS n FROM connections WHERE connector_id = ?")
      .get(params.connector);
    const existingCount = before === undefined ? 0 : int(before, "n");
    db.prepare(
      `INSERT INTO connections (
        id, connector_id, label, state, detail, issuer, client_id, granted_scopes, settings, notes,
        tools, tools_fetched_at, last_error, created_at, account
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, '', '[]', NULL, NULL, ?, ?)`,
    ).run(
      params.id,
      params.connector,
      params.label,
      state,
      oauth?.issuer ?? null,
      oauth?.clientId ?? null,
      JSON.stringify(oauth?.scopes ?? []),
      JSON.stringify(plain),
      now,
      params.oauth?.account ?? null,
    );
    appendEvent(db, { type: "connection", ref: params.id, createdAt: now });
    if (existingCount === 0) {
      db.prepare("UPDATE connectors SET default_connection_id = ? WHERE id = ?").run(params.id, params.connector);
      appendEvent(db, { type: "connector", ref: params.connector, createdAt: now });
    }
    return mustConnection(db, params.id);
  });
}

async function sealFields(
  secrets: SecretStore,
  connector: Connector,
  id: string,
  secret: Readonly<Record<string, string>>,
): Promise<void> {
  if (!hasSecret(connector)) return;
  const blob = secretBlob(connector.keyFields, secret);
  if (blob.length > MAX_BLOB_CHARS) throw new MethodError("invalid_params", "the sealed fields are too long");
  if (secrets.locked()) throw lockedError(secrets);
  try {
    await secrets.put(connectionSecretId(id), blob);
  } catch (error) {
    rethrowSeal(error);
  }
}

async function repairBlob(
  secrets: SecretStore,
  connector: Connector,
  id: string,
  fields: readonly SettingValue[],
): Promise<void> {
  if (!hasSecret(connector) || secrets.locked()) return;
  let current: string | null;
  try {
    current = await secrets.get(connectionSecretId(id));
  } catch (error) {
    rethrowSeal(error);
  }
  if (current !== null) return;
  const split = trySplit(connector.keyFields, fields);
  if (split === undefined) return;
  await sealFields(secrets, connector, id, split.secret);
}

async function deleteSealed(secrets: SecretStore, ids: readonly string[], needed: boolean): Promise<void> {
  if (!needed || ids.length === 0) return;
  if (secrets.locked()) throw lockedError(secrets);
  for (const id of ids) {
    try {
      await secrets.delete(connectionSecretId(id));
    } catch (error) {
      rethrowSeal(error);
    }
  }
}

async function discardSecret(secrets: SecretStore, id: string): Promise<void> {
  try {
    await secrets.delete(connectionSecretId(id));
  } catch (error) {
    if (error instanceof Error) return;
    throw new Error("the sealed store failed", { cause: error });
  }
}

interface Split {
  readonly plain: SettingValue[];
  readonly secret: Readonly<Record<string, string>>;
}

function splitFields(keyFields: readonly KeyField[], fields: readonly SettingValue[]): Split {
  const parsed = trySplit(keyFields, fields);
  if (parsed === undefined) throw new MethodError("invalid_params", "the fields do not match this connector");
  return parsed;
}

function trySplit(keyFields: readonly KeyField[], fields: readonly SettingValue[]): Split | undefined {
  const seen = new Set<string>();
  const byId = new Map(keyFields.map((field) => [field.id, field]));
  const secret: Record<string, string> = {};
  const plain: SettingValue[] = [];
  for (const item of fields) {
    if (seen.has(item.field)) return undefined;
    seen.add(item.field);
    const defined = byId.get(item.field);
    if (defined === undefined) return undefined;
    if (defined.secret) secret[defined.id] = item.value;
    else plain.push({ field: item.field, value: item.value });
  }
  for (const field of keyFields) {
    if (field.secret && !Object.hasOwn(secret, field.id)) return undefined;
  }
  return { plain, secret };
}

function plainSettings(connector: Connector, settings: readonly SettingValue[]): SettingValue[] {
  const seen = new Set<string>();
  const byId = new Map(connector.keyFields.map((field) => [field.id, field]));
  const next: SettingValue[] = [];
  for (const item of settings) {
    if (seen.has(item.field)) throw new MethodError("invalid_params", "a field is repeated");
    seen.add(item.field);
    const defined = byId.get(item.field);
    if (defined === undefined) throw new MethodError("invalid_params", "unknown field");
    if (defined.secret) throw new MethodError("invalid_params", "a secret field cannot be a setting");
    next.push({ field: item.field, value: item.value });
  }
  return next;
}

function secretBlob(keyFields: readonly KeyField[], secret: Readonly<Record<string, string>>): string {
  const fields: Record<string, string> = {};
  for (const field of keyFields) {
    if (!field.secret) continue;
    const value = secret[field.id];
    if (value !== undefined) fields[field.id] = value;
  }
  return JSON.stringify({ v: 1, fields });
}

interface Material {
  readonly headers: Record<string, string>;
  readonly env: Record<string, string>;
  readonly secrets: readonly string[];
}

async function loadMaterial(secrets: SecretStore, connector: Connector, connection: Connection): Promise<Material> {
  if (connector.auth === "oauth") {
    if (secrets.locked()) throw lockedError(secrets);
    let blob: string | null;
    try {
      blob = await secrets.get(connectionSecretId(connection.id));
    } catch (error) {
      rethrowSeal(error);
    }
    const seal = blob === null ? null : parseOAuthSeal(blob);
    return { headers: {}, env: {}, secrets: seal === null ? [] : [...sealSecretValues(seal)] };
  }
  const values = new Map<string, string>();
  const hidden: string[] = [];
  if (connector.auth === "key" && hasSecret(connector)) {
    if (secrets.locked()) throw lockedError(secrets);
    let blob: string | null;
    try {
      blob = await secrets.get(connectionSecretId(connection.id));
    } catch (error) {
      rethrowSeal(error);
    }
    if (blob === null) throw new MethodError("unavailable", "this connection has no key");
    const sealed = readBlob(blob);
    for (const field of connector.keyFields) {
      if (!field.secret) continue;
      const value = sealed[field.id];
      if (value === undefined) throw new MethodError("unavailable", "this connection has no key");
      values.set(field.id, value);
      hidden.push(value);
    }
  }
  for (const setting of connection.settings) values.set(setting.field, setting.value);
  const headers: Record<string, string> = {};
  const env: Record<string, string> = {};
  for (const field of connector.keyFields) {
    const value = values.get(field.id);
    if (value === undefined) continue;
    if (field.where === "header") headers[field.name] = value;
    else env[field.name] = value;
  }
  return { headers, env, secrets: hidden };
}

function readBlob(blob: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(blob) as unknown;
  } catch {
    throw new MethodError("unavailable", "this connection has no key");
  }
  if (!isPlainObject(parsed) || parsed.v !== 1 || !isPlainObject(parsed.fields)) {
    throw new MethodError("unavailable", "this connection has no key");
  }
  const fields: Record<string, string> = {};
  for (const key of Object.keys(parsed.fields)) {
    const value = parsed.fields[key];
    if (typeof value !== "string") throw new MethodError("unavailable", "this connection has no key");
    fields[key] = value;
  }
  return fields;
}

interface ConnectionWrite {
  readonly signal: ConnectionSignal;
  readonly message?: string;
  readonly tools?: Connection["tools"];
  readonly warning?: string | null;
  readonly scopes?: readonly string[];
}

interface StoredFields {
  readonly state: ConnectionState;
  readonly detail: string | null;
  readonly lastError: string | null;
  readonly tools: Connection["tools"];
  readonly toolsFetchedAt: string | null;
}

function finishFailure(
  db: DatabaseSync,
  id: string,
  now: string,
  secrets: readonly string[],
  signal: "auth" | "permission" | "failed",
  error: string,
): Result<"connection.test"> {
  const message = clip(redact(error, secrets));
  applyConnection(db, id, now, { signal, message });
  return { outcome: "failed", error: message };
}

function finishCall(
  db: DatabaseSync,
  id: string,
  now: string,
  secrets: readonly string[],
  kind: CallFailureKind,
  error: string,
  immediate = false,
): CallConnectionResult {
  const message = clip(redact(error, secrets));
  if (kind === "auth" || kind === "permission") {
    clearCallFailures(db, id);
    const stored = applyConnection(db, id, now, { signal: kind, message });
    const state = stored?.state ?? "error";
    return { ok: false, state, message: connectionStateMessage(state) };
  }
  settleCallFailure(db, id, now, kind, message, immediate);
  const state = readConnection(db, id)?.state ?? "error";
  return { ok: false, state, message: state === "connected" ? message : connectionStateMessage(state) };
}

function settleCallFailure(
  db: DatabaseSync,
  id: string,
  now: string,
  kind: "call" | "error",
  message: string,
  immediate = false,
): void {
  if (kind === "call") {
    clearCallFailures(db, id);
    return;
  }
  if (!immediate && countCallFailure(db, id) < CALL_FAILURES_BEFORE_ERROR) return;
  clearCallFailures(db, id);
  applyConnection(db, id, now, { signal: "failed", message });
}

function refused(state: ConnectionState): CallConnectionResult {
  return { ok: false, state, message: connectionStateMessage(state) };
}

export function connectionStateMessage(state: ConnectionState): string {
  return `The connection is ${state}. Report that state to the user. Do not work around it.`;
}

function signalOf(kind: ListFailureKind | undefined): "auth" | "permission" | "failed" {
  if (kind === "auth") return "auth";
  if (kind === "permission") return "permission";
  return "failed";
}

function applyConnection(db: DatabaseSync, id: string, now: string, write: ConnectionWrite): Connection | null {
  return withTransaction(db, () => {
    const row = readConnection(db, id);
    if (row === null) return null;
    if (write.signal === "listed" && write.tools !== undefined) {
      const dropped = changedToolNames(row.tools, write.tools);
      if (dropped.length > 0) dropConnectorAllowlist(db, row.connector, dropped, now);
    }
    const next = project(row, write, now);
    const scopesChanged = write.scopes !== undefined && canonicalJson(write.scopes) !== canonicalJson(row.scopes);
    if (next === null && !scopesChanged) return row;
    const stored = next ?? {
      state: row.state,
      detail: row.detail,
      lastError: row.lastError,
      tools: row.tools,
      toolsFetchedAt: row.toolsFetchedAt,
    };
    const scopes = write.scopes !== undefined && scopesChanged ? write.scopes : row.scopes;
    db.prepare(
      "UPDATE connections SET state = ?, detail = ?, last_error = ?, tools = ?, tools_fetched_at = ?, granted_scopes = ? WHERE id = ?",
    ).run(stored.state, stored.detail, stored.lastError, JSON.stringify(stored.tools), stored.toolsFetchedAt, JSON.stringify(scopes), id);
    appendEvent(db, { type: "connection", ref: id, createdAt: now });
    return mustConnection(db, id);
  });
}

function project(row: Connection, write: ConnectionWrite, now: string): StoredFields | null {
  const state = nextConnectionState(row.state, write.signal);
  if (row.state === "disabled" && state === "disabled") return null;
  let detail = row.detail;
  let lastError = row.lastError;
  let tools = row.tools;
  let toolsFetchedAt = row.toolsFetchedAt;
  if (write.signal === "listed") {
    detail = listedDetail(write.warning ?? null, row.scopes);
    lastError = null;
    const incoming = write.tools ?? [];
    const same = sameToolHashes(row.tools, incoming);
    if (!same) tools = incoming;
    toolsFetchedAt = same ? (row.toolsFetchedAt ?? now) : now;
  } else if (write.signal === "auth" || write.signal === "failed") {
    detail = null;
    lastError = clip(write.message ?? "");
  } else if (write.signal === "attempt" && write.message !== undefined) {
    detail = clip(write.message);
  } else if (write.signal === "permission") {
    const message = clip(write.message ?? "");
    detail = message;
    lastError = message;
  }
  if (
    state === row.state &&
    detail === row.detail &&
    lastError === row.lastError &&
    toolsFetchedAt === row.toolsFetchedAt &&
    canonicalJson(tools) === canonicalJson(row.tools)
  ) {
    return null;
  }
  return { state, detail, lastError, tools, toolsFetchedAt };
}

function listedDetail(warning: string | null, scopes: readonly string[]): string | null {
  const notes = [scopesNote(scopes), warning].filter((note) => note !== null);
  return notes.length === 0 ? null : clip(notes.join(" "));
}

function sameToolHashes(stored: Connection["tools"], incoming: Connection["tools"]): boolean {
  if (stored.length !== incoming.length) return false;
  for (let index = 0; index < stored.length; index += 1) {
    const left = stored[index];
    const right = incoming[index];
    if (left === undefined || right === undefined || left.definitionHash !== right.definitionHash) return false;
  }
  return true;
}

function connectionIds(db: DatabaseSync, connectorId: string): string[] {
  return db
    .prepare("SELECT id FROM connections WHERE connector_id = ? ORDER BY created_at, id")
    .all(connectorId)
    .map((row) => text(row, "id"));
}

function recomputeToolEffects(db: DatabaseSync, connectorId: string, now: string): void {
  const connector = readConnector(db, connectorId);
  if (connector === null) return;
  for (const connection of connector.connections) {
    const tools = connection.tools.map((tool) => toolWithEffect(connector, tool));
    if (tools.every((tool, index) => tool === connection.tools[index])) continue;
    db.prepare("UPDATE connections SET tools = ? WHERE id = ?").run(JSON.stringify(tools), connection.id);
    appendEvent(db, { type: "connection", ref: connection.id, createdAt: now });
  }
}

function toolWithEffect(connector: Connector, tool: Connection["tools"][number]): Connection["tools"][number] {
  const effect = effectFor({
    name: tool.name,
    userEffect: ruleEffect(connector.toolRules, tool.name),
    pluginEffect: null,
    trustReadOnly: connector.trustReadOnly,
    readOnlyHint: tool.readOnlyHint === true,
    destructiveHint: tool.destructiveHint === true,
  });
  return effect === tool.effect ? tool : { ...tool, effect };
}

function changedToolNames(stored: Connection["tools"], incoming: Connection["tools"]): string[] {
  const next = new Map(incoming.map((tool) => [tool.name, tool.definitionHash]));
  const names: string[] = [];
  for (const tool of stored) {
    const hash = next.get(tool.name);
    if (hash === undefined || hash !== tool.definitionHash) names.push(tool.name);
  }
  return names;
}

type AcceptedTools =
  | { readonly ok: true; readonly tools: Connection["tools"]; readonly warning: string | null }
  | { readonly ok: false; readonly error: string };

function acceptTools(tools: readonly McpToolList[], secrets: readonly string[], connector: Connector): AcceptedTools {
  if (tools.length > CONNECTION_TOOLS_MAX) {
    return {
      ok: false,
      error: `the server returned ${String(tools.length)} tools; Classify accepts up to ${String(CONNECTION_TOOLS_MAX)}`,
    };
  }
  const stored: Connection["tools"][number][] = [];
  const skipped: string[] = [];
  for (const tool of tools) {
    const accepted = acceptTool(tool, secrets, connector);
    if (typeof accepted === "string") skipped.push(accepted);
    else stored.push(accepted);
  }
  if (skipped.length === 0) return { ok: true, tools: stored, warning: null };
  const count = `${String(skipped.length)} ${skipped.length === 1 ? "tool" : "tools"}`;
  return { ok: true, tools: stored, warning: clip(`Left out ${count} the server sent: ${skipped.join("; ")}`) };
}

function acceptTool(tool: McpToolList, secrets: readonly string[], connector: Connector): Connection["tools"][number] | string {
  const name = redact(tool.name, secrets);
  const title = cutText(redact(tool.title, secrets), CONNECTION_TOOL_TITLE_MAX);
  const description = cutText(redact(tool.description, secrets), CONNECTION_TOOL_DESCRIPTION_MAX);
  const inputSchema = redactValue(tool.inputSchema, secrets);
  const label = name.length === 0 ? "a tool with no name" : cutText(name, 128);
  let hash: string;
  try {
    hash = definitionHash({ name, title, description, inputSchema });
  } catch {
    return `${label}: inputSchema must be JSON`;
  }
  const effect = effectFor({
    name,
    userEffect: ruleEffect(connector.toolRules, name),
    pluginEffect: null,
    trustReadOnly: connector.trustReadOnly,
    readOnlyHint: tool.readOnlyHint === true,
    destructiveHint: tool.destructiveHint === true,
  });
  const parsed = parse(connectionToolSchema, {
    name,
    title,
    description,
    inputSchema,
    effect,
    definitionHash: hash,
    ...(tool.readOnlyHint === true ? { readOnlyHint: true } : {}),
    ...(tool.destructiveHint === true ? { destructiveHint: true } : {}),
  });
  if (parsed.ok) return parsed.value;
  const problems = parsed.issues.map((issue) => `${issue.path} ${issue.message}`.trim()).join(", ");
  return `${label}: ${problems}`;
}

function cutText(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

function redactValue(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return redact(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) out[redact(key, secrets)] = redactValue(value[key], secrets);
  return out;
}

function redact(message: string, secrets: readonly string[]): string {
  const needles = secrets.filter((secret) => secret.length >= 4).sort((left, right) => right.length - left.length);
  let out = message;
  for (const needle of needles) out = out.split(needle).join("[redacted]");
  return out;
}

function oauthTarget(connector: Connector, issuer: string | null): ConnectorTarget {
  const url = oauthResource(connector, issuer);
  return url === null || connector.target.transport !== "http" ? connector.target : { transport: "http", url };
}

function assertRemoteUrl(value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new MethodError("invalid_params", "a remote URL must be https, or http on localhost");
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new MethodError("invalid_params", "the URL must not include a username or password");
  }
  const hostname = parsed.hostname.replaceAll("[", "").replaceAll("]", "");
  const loopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  if (parsed.protocol === "https:" && hostname.length > 0) return;
  if (parsed.protocol === "http:" && loopback) return;
  throw new MethodError("invalid_params", "a remote URL must be https, or http on localhost");
}

function assertAuthFields(auth: Connector["auth"], fields: readonly KeyField[]): void {
  if (auth === "key" && fields.length === 0) {
    throw new MethodError("invalid_params", "a key connector needs at least one field");
  }
  if (auth === "none" && fields.length > 0) {
    throw new MethodError("invalid_params", "a connector with no auth cannot have key fields");
  }
}

function assertDistinctFields(fields: readonly KeyField[]): void {
  const ids = new Set(fields.map((field) => field.id));
  if (ids.size !== fields.length) throw new MethodError("invalid_params", "key field ids must be unique");
}

function refuseLaterAuth(): never {
  throw new MethodError("unavailable", "local sign-in is not available yet");
}

function hasSecret(connector: Connector): boolean {
  return connector.keyFields.some((field) => field.secret);
}

function sealsCredential(connector: Connector): boolean {
  return connector.auth === "oauth" || hasSecret(connector);
}

function connectionSecretId(id: string): string {
  return `connection/${id}`;
}

function accountExists(db: DatabaseSync, id: string): boolean {
  return db.prepare("SELECT id FROM accounts WHERE id = ?").get(id) !== undefined;
}

function labelTaken(db: DatabaseSync, connectorId: string, label: string, exceptId: string | null): boolean {
  const row = db.prepare("SELECT id FROM connections WHERE connector_id = ? AND label = ?").get(connectorId, label);
  if (row === undefined) return false;
  return text(row, "id") !== exceptId;
}

function isUnique(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE constraint failed");
}

function lockedError(secrets: SecretStore): MethodError {
  const reason = secrets.reason();
  const mismatch = reason.includes("does not open") || reason.includes("will not overwrite");
  return new MethodError(mismatch ? "unavailable" : "no_key_source", clip(reason.length > 0 ? reason : "no sealing key"));
}

function rethrowSeal(error: unknown): never {
  if (error instanceof MethodError) throw error;
  if (error instanceof DaemonError) {
    if (error.code === "no-key") throw new MethodError("no_key_source", clip(error.message), { cause: error });
    if (error.code === "invalid-secret" || error.code === "invalid-params") {
      throw new MethodError("invalid_params", clip(error.message), { cause: error });
    }
    throw new MethodError("unavailable", clip(error.message), { cause: error });
  }
  if (error instanceof Error) throw error;
  throw new Error("the sealed store failed", { cause: error });
}

function clip(message: string): string {
  return message.length > 2000 ? message.slice(0, 2000) : message;
}

function mustConnector(db: DatabaseSync, id: string): Connector {
  const connector = readConnector(db, id);
  if (connector === null) throw new Error("connector insert did not return a row");
  return connector;
}

function mustConnection(db: DatabaseSync, id: string): Connection {
  const connection = readConnection(db, id);
  if (connection === null) throw new Error("connection insert did not return a row");
  return connection;
}

function toConnector(db: DatabaseSync, row: Row): Connector {
  const id = text(row, "id");
  const connections = db
    .prepare(`SELECT ${CONNECTION_COLUMNS} FROM connections WHERE connector_id = ? ORDER BY created_at, id`)
    .all(id)
    .map((entry) => toConnection(entry));
  const parsed = parse(connectorSchema, {
    id,
    title: text(row, "title"),
    plugin: textOrNull(row, "plugin_id"),
    target: targetOf(row),
    auth: text(row, "auth"),
    keyFields: json(row, "key_fields"),
    guidelines: text(row, "guidelines"),
    toolRules: json(row, "tool_rules"),
    trustReadOnly: int(row, "trust_read_only") === 1,
    defaultConnection: textOrNull(row, "default_connection_id"),
    enabled: int(row, "enabled") === 1,
    connections,
    icon: textOrNull(row, "icon"),
  });
  if (!parsed.ok) throw new Error(`stored connector ${id} is invalid`);
  return parsed.value;
}

function toConnection(row: Row): Connection {
  const id = text(row, "id");
  const parsed = parse(connectionSchema, {
    id,
    connector: text(row, "connector_id"),
    label: text(row, "label"),
    state: text(row, "state"),
    detail: textOrNull(row, "detail"),
    issuer: textOrNull(row, "issuer"),
    clientId: textOrNull(row, "client_id"),
    scopes: json(row, "granted_scopes"),
    settings: json(row, "settings"),
    notes: text(row, "notes"),
    tools: json(row, "tools"),
    toolsFetchedAt: textOrNull(row, "tools_fetched_at"),
    lastError: textOrNull(row, "last_error"),
    createdAt: text(row, "created_at"),
    account: textOrNull(row, "account"),
  });
  if (!parsed.ok) throw new Error(`stored connection ${id} is invalid`);
  return parsed.value;
}

function targetOf(row: Row): unknown {
  const transport = text(row, "transport");
  if (transport === "http") return { transport, url: text(row, "url") };
  if (transport === "stdio") {
    return {
      transport,
      command: text(row, "command"),
      args: json(row, "args"),
      cwd: textOrNull(row, "cwd"),
    };
  }
  throw new Error(`stored connector ${text(row, "id")} has an unknown transport`);
}

