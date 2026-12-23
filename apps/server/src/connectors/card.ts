import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ConnectionState, Connector, Message } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { clipText, insertMessage, readProtocolMessage } from "../conversations/messages.js";
import { MethodError } from "../protocol/errors.js";
import { loadCatalog, shippedCatalogRoot, type CatalogEntry } from "../plugins/catalog.js";
import { readPluginRecord } from "../plugins/install.js";
import { listConnectors, readConnector } from "./connectors.js";

type ConnectReason = "install" | "sign-in" | "permission";
type ConnectSource = "call" | "routine" | "propose";

export interface ConnectIntent {
  readonly plugin: string | null;
  readonly connector: string;
  readonly label: string;
  readonly connectionId: string;
  readonly reason: "sign-in" | "permission";
  readonly title: string;
}

interface ConnectDraft {
  readonly conversationId: string;
  readonly turnId: string | null;
  readonly botId: string | null;
  readonly plugin: string | null;
  readonly connector: string | null;
  readonly label: string | null;
  readonly connectionId: string | null;
  readonly reason: ConnectReason;
  readonly title: string;
  readonly source: ConnectSource;
}

interface AddedConnection {
  readonly id: string;
  readonly connector: string;
  readonly label: string;
  readonly plugin: string | null;
}

interface ConnectContinuation {
  readonly conversationId: string;
  readonly prompt: string;
}

interface OpenCard {
  readonly id: string;
  readonly conversationId: string;
  readonly plugin: string | null;
  readonly connector: string | null;
  readonly label: string | null;
  readonly connectionId: string | null;
  readonly reason: ConnectReason;
  readonly state: string;
  readonly source: ConnectSource;
  readonly text: string;
}

export function connectIntent(
  connector: { readonly id: string; readonly title: string; readonly plugin: string | null },
  connection: { readonly id: string; readonly label: string },
  state: "needs_auth" | "needs_permission",
): ConnectIntent {
  return {
    plugin: connector.plugin,
    connector: connector.id,
    label: connection.label,
    connectionId: connection.id,
    reason: state === "needs_auth" ? "sign-in" : "permission",
    title: connector.title,
  };
}

export function writeConnectCard(db: DatabaseSync, draft: ConnectDraft, now: string): Message {
  if (draft.plugin === null && draft.connector === null) {
    throw new Error("a connect card needs a plugin or a connector");
  }
  return withTransaction(db, () => {
    const open = findOpen(db, draft);
    if (open !== null) return refresh(db, open, draft, now);
    const id = randomUUID();
    const stored = insertMessage(db, {
      id,
      conversationId: draft.conversationId,
      kind: "connect",
      authorBotId: draft.botId,
      turnId: draft.turnId,
      text: clipText(sentence(draft)),
      data: storedData(draft, stateFor(draft.reason), draft.source),
      createdAt: now,
      unread: false,
    });
    appendEvent(db, { type: "message", ref: id, createdAt: now });
    return stored;
  });
}

export function resolveConnectCards(db: DatabaseSync, added: AddedConnection, now: string): ConnectContinuation[] {
  return withTransaction(db, () => {
    const continuations = new Map<string, string>();
    for (const card of openCards(db, null)) {
      if (!matches(card, added)) continue;
      db.prepare("UPDATE messages SET text = ?, data = ? WHERE id = ?").run(
        "Connected",
        JSON.stringify(dataOf(card)),
        card.id,
      );
      appendEvent(db, { type: "message", ref: card.id, createdAt: now });
      appendEvent(db, { type: "conversation", ref: card.conversationId, createdAt: now });
      if (card.source === "call" && !continuations.has(card.conversationId)) {
        continuations.set(card.conversationId, `${added.connector}/${added.label} is connected. Continue.`);
      }
    }
    return [...continuations].map(([conversationId, prompt]) => ({ conversationId, prompt }));
  });
}

export function proposeConnectCard(
  db: DatabaseSync,
  caller: { readonly botId: string; readonly conversationId: string; readonly turnId: string | null },
  target: string,
  label: string | null,
  now: string,
): Message {
  const connector = readConnector(db, target);
  if (connector !== null) return proposeInstalled(db, caller, connector, label, now);
  const entry = catalogEntry(target);
  if (entry === null) throw new MethodError("not_found", `no plugin or connector ${target}`);
  return proposeCatalog(db, caller, entry, label, now);
}

export function flushRoutineConnectCards(
  db: DatabaseSync,
  input: { readonly conversationId: string; readonly turnId: string; readonly botId: string | null; readonly now: string },
): void {
  const rows = db
    .prepare("SELECT data FROM messages WHERE turn_id = ? AND kind = 'step' AND replaced_by IS NULL")
    .all(input.turnId);
  for (const row of rows) {
    const intent = intentOf(recordField(parseJson(textOrNull(row, "data")))?.["extra"]);
    if (intent === null) continue;
    writeConnectCard(
      db,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
        botId: input.botId,
        plugin: intent.plugin,
        connector: intent.connector,
        label: intent.label,
        connectionId: intent.connectionId,
        reason: intent.reason,
        title: intent.title,
        source: "routine",
      },
      input.now,
    );
  }
}

function proposeInstalled(
  db: DatabaseSync,
  caller: { readonly botId: string; readonly conversationId: string; readonly turnId: string | null },
  connector: Connector,
  label: string | null,
  now: string,
): Message {
  const chosen = label === null ? connector.connections : connector.connections.filter((item) => item.label === label);
  if (label !== null && chosen.length === 0) {
    return writeConnectCard(db, draftFor(caller, connector, label, null, "sign-in"), now);
  }
  if (chosen.length > 0 && chosen.every((item) => item.state === "connected")) {
    throw new MethodError("conflict", "already connected");
  }
  const reason = chosen.length > 0 && chosen.every((item) => item.state === "needs_permission") ? "permission" : "sign-in";
  const one = chosen.length === 1 ? chosen[0] : undefined;
  return writeConnectCard(
    db,
    draftFor(caller, connector, label ?? one?.label ?? null, one?.id ?? null, reason),
    now,
  );
}

function proposeCatalog(
  db: DatabaseSync,
  caller: { readonly botId: string; readonly conversationId: string; readonly turnId: string | null },
  entry: CatalogEntry,
  label: string | null,
  now: string,
): Message {
  const installed = readPluginRecord(db, entry.id);
  if (installed === null) {
    return writeConnectCard(
      db,
      {
        conversationId: caller.conversationId,
        turnId: caller.turnId,
        botId: caller.botId,
        plugin: entry.id,
        connector: null,
        label,
        connectionId: null,
        reason: "install",
        title: entry.title,
        source: "propose",
      },
      now,
    );
  }
  const owned = listConnectors(db).connectors.filter((connector) => connector.plugin === entry.id);
  const only = owned.length === 1 ? owned[0] : undefined;
  return writeConnectCard(
    db,
    {
      conversationId: caller.conversationId,
      turnId: caller.turnId,
      botId: caller.botId,
      plugin: entry.id,
      connector: only?.id ?? null,
      label,
      connectionId: null,
      reason: "sign-in",
      title: entry.title,
      source: "propose",
    },
    now,
  );
}

function draftFor(
  caller: { readonly botId: string; readonly conversationId: string; readonly turnId: string | null },
  connector: Connector,
  label: string | null,
  connectionId: string | null,
  reason: ConnectReason,
): ConnectDraft {
  return {
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    botId: caller.botId,
    plugin: connector.plugin,
    connector: connector.id,
    label,
    connectionId,
    reason,
    title: connector.title,
    source: "propose",
  };
}

function findOpen(db: DatabaseSync, draft: ConnectDraft): OpenCard | null {
  const open = openCards(db, draft.conversationId);
  if (draft.connectionId !== null) {
    const byConnection = open.find((card) => card.connectionId === draft.connectionId);
    if (byConnection !== undefined) return byConnection;
  }
  return (
    open.find(
      (card) =>
        card.plugin === draft.plugin &&
        card.connector === draft.connector &&
        card.label === draft.label &&
        card.reason === draft.reason,
    ) ?? null
  );
}

function refresh(db: DatabaseSync, open: OpenCard, draft: ConnectDraft, now: string): Message {
  const source = mergedSource(open.source, draft.source);
  const state = stateFor(draft.reason);
  const body = clipText(sentence(draft));
  const same =
    open.reason === draft.reason &&
    open.state === state &&
    open.label === draft.label &&
    open.plugin === draft.plugin &&
    open.connector === draft.connector &&
    open.connectionId === draft.connectionId &&
    open.source === source &&
    open.text === body;
  if (same) {
    const stored = readProtocolMessage(db, open.id);
    if (stored === null) throw new Error("connect card is missing");
    return stored;
  }
  const next = storedData(draft, state, source);
  db.prepare("UPDATE messages SET text = ?, data = ? WHERE id = ?").run(body, JSON.stringify(next), open.id);
  appendEvent(db, { type: "message", ref: open.id, createdAt: now });
  appendEvent(db, { type: "conversation", ref: open.conversationId, createdAt: now });
  const stored = readProtocolMessage(db, open.id);
  if (stored === null) throw new Error("connect card is missing");
  return stored;
}

function openCards(db: DatabaseSync, conversationId: string | null): OpenCard[] {
  const rows =
    conversationId === null
      ? db.prepare("SELECT id, conversation_id, text, data FROM messages WHERE kind = 'connect' AND replaced_by IS NULL").all()
      : db
          .prepare(
            "SELECT id, conversation_id, text, data FROM messages WHERE conversation_id = ? AND kind = 'connect' AND replaced_by IS NULL",
          )
          .all(conversationId);
  const cards: OpenCard[] = [];
  for (const row of rows) {
    const card = openCard(row);
    if (card !== null && card.state !== "connected") cards.push(card);
  }
  return cards;
}

function openCard(row: Row): OpenCard | null {
  const data = recordField(parseJson(textOrNull(row, "data")));
  if (data === null) return null;
  const reason = data["reason"];
  const source = data["source"];
  const state = data["state"];
  if (!isReason(reason) || !isSource(source) || typeof state !== "string") return null;
  return {
    id: text(row, "id"),
    conversationId: text(row, "conversation_id"),
    plugin: stringOrNull(data["plugin"]),
    connector: stringOrNull(data["connector"]),
    label: stringOrNull(data["label"]),
    connectionId: stringOrNull(data["connectionId"]),
    reason,
    state,
    source,
    text: textOrNull(row, "text") ?? "",
  };
}

function matches(card: OpenCard, added: AddedConnection): boolean {
  if (card.connectionId !== null) return card.connectionId === added.id;
  const labelOk = card.label === null || card.label === added.label;
  if (!labelOk) return false;
  if (card.connector !== null && card.connector === added.connector) return true;
  return card.plugin !== null && added.plugin !== null && card.plugin === added.plugin;
}

function dataOf(card: OpenCard): Record<string, unknown> {
  return {
    plugin: card.plugin,
    connector: card.connector,
    label: card.label,
    reason: card.reason,
    state: "connected",
    connectionId: card.connectionId,
    source: card.source,
  };
}

function storedData(draft: ConnectDraft, state: ConnectionState, source: ConnectSource): Record<string, unknown> {
  return {
    plugin: draft.plugin,
    connector: draft.connector,
    label: draft.label,
    reason: draft.reason,
    state,
    connectionId: draft.connectionId,
    source,
  };
}

function sentence(draft: ConnectDraft): string {
  const named = draft.title.trim().length > 0 ? draft.title.trim() : (draft.connector ?? draft.plugin ?? "connector");
  const base =
    draft.reason === "install" ? `Connect ${named}` : draft.reason === "permission" ? `Allow ${named}` : `Sign in to ${named}`;
  return draft.label === null || draft.label.length === 0 ? base : `${base} (${draft.label})`;
}

function stateFor(reason: ConnectReason): ConnectionState {
  return reason === "permission" ? "needs_permission" : "needs_auth";
}

function mergedSource(stored: ConnectSource, next: ConnectSource): ConnectSource {
  if (stored === "call" || next === "call") return "call";
  return stored;
}

function intentOf(extra: unknown): ConnectIntent | null {
  const record = recordField(extra);
  const connect = recordField(record?.["connect"]);
  if (connect === null) return null;
  const reason = connect["reason"];
  const connector = connect["connector"];
  const label = connect["label"];
  const connectionId = connect["connectionId"];
  const title = connect["title"];
  const plugin = connect["plugin"];
  if (reason !== "sign-in" && reason !== "permission") return null;
  if (typeof connector !== "string" || connector.length === 0) return null;
  if (typeof label !== "string" || label.length === 0) return null;
  if (typeof connectionId !== "string" || connectionId.length === 0) return null;
  if (typeof title !== "string") return null;
  if (plugin !== null && typeof plugin !== "string") return null;
  return { plugin: plugin ?? null, connector, label, connectionId, reason, title };
}

function catalogEntry(id: string): CatalogEntry | null {
  const root = shippedCatalogRoot();
  if (root === null) return null;
  return loadCatalog(root).find((entry) => entry.id === id) ?? null;
}

function isReason(value: unknown): value is ConnectReason {
  return value === "install" || value === "sign-in" || value === "permission";
}

function isSource(value: unknown): value is ConnectSource {
  return value === "call" || value === "routine" || value === "propose";
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function recordField(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseJson(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
