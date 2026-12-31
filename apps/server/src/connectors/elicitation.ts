import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ELICITATION_STATES,
  elicitation as elicitationSchema,
  isPlainObject,
  parse,
  type Elicitation,
  type ElicitationState,
  type Params,
} from "@chaeyn/classify-protocol";
import { approvalExpiry } from "../approvals/store.js";
import { listenTurnEnd } from "../approvals/token.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { Hub } from "../protocol/hub.js";
import type { ElicitationPrompt, ElicitationReply } from "./connectors.js";

const WAITING_STATUS = "Waiting for confirmation";
const SCHEMA_LIMIT = 32_000;
const EXPIRED_MESSAGE = "The confirmation timed out before the person answered, so nothing ran.";
const TURN_ENDED_MESSAGE = "The turn ended before the person answered the confirmation, so nothing ran.";
const CALL_CANCELLED_MESSAGE = "The call was cancelled before the person answered the confirmation.";
const CONNECTION_REMOVED_MESSAGE = "The connection was removed before the person answered the confirmation.";
const CONNECTOR_REMOVED_MESSAGE = "The connector was removed before the person answered the confirmation.";
const FORM_INVALID = "The tool sent a form this server cannot show.";

export interface AskElicitationInput {
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly now: () => Date;
  readonly botId: string;
  readonly conversationId: string;
  readonly turnId: string;
  readonly step: string;
  readonly connectionId: string;
  readonly connector: string;
  readonly label: string;
  readonly address: string;
  readonly tool: string;
  readonly prompt: ElicitationPrompt;
  readonly signal?: AbortSignal;
}

type Settler = (reply: ElicitationReply) => void;

const waiters = new Map<string, Settler>();

export function askElicitation(input: AskElicitationInput): Promise<ElicitationReply> {
  if (input.signal?.aborted === true) return Promise.resolve(failed(CALL_CANCELLED_MESSAGE));
  const schema = formSchema(input.prompt.requestedSchema);
  if (schema === null) return Promise.resolve(failed(FORM_INVALID));
  const createdAt = input.now().toISOString();
  const expiresAt = approvalExpiry(input.db, input.botId, createdAt);
  const id = randomUUID();
  let ready: Settler = () => undefined;
  const promise = new Promise<ElicitationReply>((resolve) => {
    ready = resolve;
  });
  let settled = false;
  const timer: { current?: ReturnType<typeof setTimeout> } = {};
  let stopTurn = (): void => undefined;
  let stopSignal = (): void => undefined;
  const finish = (reply: ElicitationReply): void => {
    if (settled) return;
    settled = true;
    waiters.delete(id);
    if (timer.current !== undefined) clearTimeout(timer.current);
    stopTurn();
    stopSignal();
    markWaiting(input.db, input.hub, input.turnId, input.now().toISOString(), false);
    ready(reply);
  };
  waiters.set(id, finish);
  try {
    withTransaction(input.db, () => {
      input.db
        .prepare(
          `INSERT INTO elicitations (
            id, bot_id, conversation_id, turn_id, step, connection_id, connector_id, label, address, tool,
            message, requested_schema, state, created_at, expires_at, decided_by, decided_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL)`,
        )
        .run(
          id,
          input.botId,
          input.conversationId,
          input.turnId,
          input.step,
          input.connectionId,
          input.connector,
          input.label,
          input.address,
          input.tool,
          input.prompt.message,
          JSON.stringify(schema),
          createdAt,
          expiresAt,
        );
      appendEvent(input.db, { type: "elicitation", ref: id, createdAt });
    });
  } catch (error) {
    waiters.delete(id);
    throw error;
  }
  const delay = Math.max(0, Date.parse(expiresAt) - input.now().getTime());
  timer.current = setTimeout(() => {
    try {
      expireOne(input.db, input.hub, id, input.now().toISOString());
    } catch {
      // oxlint-disable-line no-empty
    }
  }, delay);
  timer.current.unref();
  stopTurn = listenTurnEnd(input.turnId, () => {
    cancelOne(input.db, input.hub, id, input.now().toISOString(), TURN_ENDED_MESSAGE);
  });
  const onAbort = (): void => {
    cancelOne(input.db, input.hub, id, input.now().toISOString(), CALL_CANCELLED_MESSAGE);
  };
  markWaiting(input.db, input.hub, input.turnId, createdAt, true);
  input.hub.flush();
  const signal = input.signal;
  if (signal !== undefined) {
    signal.addEventListener("abort", onAbort, { once: true });
    stopSignal = () => {
      signal.removeEventListener("abort", onAbort);
    };
    if (signal.aborted) onAbort();
  }
  return promise;
}

export function listElicitations(db: DatabaseSync, hub: Hub, now: string): Elicitation[] {
  expireDueElicitations(db, hub, now);
  return db
    .prepare("SELECT * FROM elicitations ORDER BY created_at, id")
    .all()
    .map((row) => toElicitation(row))
    .filter((item): item is Elicitation => item !== null);
}

export function readElicitation(db: DatabaseSync, id: string): Elicitation | null {
  const row = db.prepare("SELECT * FROM elicitations WHERE id = ?").get(id);
  return row === undefined ? null : toElicitation(row);
}

export function answerElicitation(
  db: DatabaseSync,
  hub: Hub,
  params: Params<"elicitation.answer">,
  decidedBy: string,
  now: string,
): Elicitation {
  const row = db.prepare("SELECT * FROM elicitations WHERE id = ?").get(params.id);
  if (row === undefined) throw new MethodError("not_found", `no elicitation ${params.id}`);
  if (
    text(row, "address") !== params.connection ||
    text(row, "tool") !== params.tool ||
    text(row, "step") !== params.step
  ) {
    throw new MethodError("conflict", "this answer does not match the pending request");
  }
  const state = text(row, "state");
  if (state !== "pending") {
    const existing = readElicitation(db, params.id);
    if (existing === null) throw new MethodError("not_found", `no elicitation ${params.id}`);
    return existing;
  }
  let next: "accepted" | "declined" | "cancelled";
  let reply: ElicitationReply;
  if (params.action === "accept") {
    const schema = recordOf(parseJson(text(row, "requested_schema")));
    const content = params.content ?? {};
    const problem = schema === null ? FORM_INVALID : validateElicitationContent(schema, content);
    if (problem !== null) throw new MethodError("invalid_params", problem);
    next = "accepted";
    reply = { action: "accept", content };
  } else if (params.action === "decline") {
    next = "declined";
    reply = { action: "decline" };
  } else {
    next = "cancelled";
    reply = { action: "cancel" };
  }
  conclude(db, hub, params.id, next, decidedBy, now, reply);
  const stored = readElicitation(db, params.id);
  if (stored === null) throw new MethodError("not_found", `no elicitation ${params.id}`);
  return stored;
}

export function expireDueElicitations(db: DatabaseSync, hub: Hub | null, now: string): number {
  const due = db
    .prepare("SELECT id FROM elicitations WHERE state = 'pending' AND expires_at <= ?")
    .all(now)
    .map((row) => text(row, "id"));
  let count = 0;
  for (const id of due) if (expireOne(db, hub, id, now)) count += 1;
  return count;
}

export function cancelElicitationsForConnection(
  db: DatabaseSync,
  hub: Hub | null,
  connectionId: string,
  now: string,
): number {
  const ids = db
    .prepare("SELECT id FROM elicitations WHERE state = 'pending' AND connection_id = ?")
    .all(connectionId)
    .map((row) => text(row, "id"));
  let count = 0;
  for (const id of ids) if (cancelOne(db, hub, id, now, CONNECTION_REMOVED_MESSAGE)) count += 1;
  return count;
}

export function cancelElicitationsForConnector(
  db: DatabaseSync,
  hub: Hub | null,
  connectorId: string,
  now: string,
): number {
  const ids = db
    .prepare("SELECT id FROM elicitations WHERE state = 'pending' AND connector_id = ?")
    .all(connectorId)
    .map((row) => text(row, "id"));
  let count = 0;
  for (const id of ids) if (cancelOne(db, hub, id, now, CONNECTOR_REMOVED_MESSAGE)) count += 1;
  return count;
}

export function cancelPendingElicitations(db: DatabaseSync, now: string): number {
  const ids = db
    .prepare("SELECT id FROM elicitations WHERE state = 'pending'")
    .all()
    .map((row) => text(row, "id"));
  let count = 0;
  for (const id of ids) if (cancelOne(db, null, id, now, TURN_ENDED_MESSAGE)) count += 1;
  return count;
}

export function validateElicitationContent(schema: Record<string, unknown>, content: Record<string, unknown>): string | null {
  const fields = recordOf(schema["properties"]);
  if (fields === null) return FORM_INVALID;
  const required = Array.isArray(schema["required"]) ? schema["required"] : [];
  for (const key of required) {
    if (typeof key !== "string") return FORM_INVALID;
    if (!Object.hasOwn(content, key) || content[key] === undefined) return `${key} is required`;
  }
  for (const [key, value] of Object.entries(content)) {
    const field = recordOf(fields[key]);
    if (field === null) return `${key} is not part of this form`;
    const problem = fieldProblem(key, field, value);
    if (problem !== null) return problem;
  }
  return null;
}

function fieldProblem(name: string, field: Record<string, unknown>, value: unknown): string | null {
  const type = typeOf(field);
  if (type === null) return `${name} cannot be checked`;
  if (type === "array") {
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
      return `${name} must be a list of strings`;
    }
    const items = recordOf(field["items"]);
    if (items !== null) {
      const choices = choicesOf(items);
      if (choices !== null && !value.every((entry) => choices.some((choice) => sameValue(choice, entry)))) {
        return `${name} must be one of ${choices.map((choice) => String(choice)).join(", ")}`;
      }
    }
    return null;
  }
  const choices = choicesOf(field);
  if (choices !== null && !choices.some((choice) => sameValue(choice, value))) {
    return `${name} must be one of ${choices.map((choice) => String(choice)).join(", ")}`;
  }
  if (type === "any") return null;
  if (type === "string") {
    if (typeof value !== "string") return `${name} must be a string`;
    if (typeof field["minLength"] === "number" && value.length < field["minLength"]) {
      return `${name} must be at least ${String(field["minLength"])} characters`;
    }
    if (typeof field["maxLength"] === "number" && value.length > field["maxLength"]) {
      return `${name} must be at most ${String(field["maxLength"])} characters`;
    }
    return null;
  }
  if (type === "number" || type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return type === "integer" ? `${name} must be an integer` : `${name} must be a number`;
    }
    if (type === "integer" && !Number.isSafeInteger(value)) return `${name} must be an integer`;
    if (typeof field["minimum"] === "number" && value < field["minimum"]) {
      return `${name} must be at least ${String(field["minimum"])}`;
    }
    if (typeof field["maximum"] === "number" && value > field["maximum"]) {
      return `${name} must be at most ${String(field["maximum"])}`;
    }
    return null;
  }
  if (type === "boolean") return typeof value === "boolean" ? null : `${name} must be true or false`;
  return null;
}

function choicesOf(field: Record<string, unknown>): readonly unknown[] | null {
  if (Array.isArray(field["enum"])) {
    const values: readonly unknown[] = field["enum"];
    return values;
  }
  if (Array.isArray(field["oneOf"])) {
    const choices: unknown[] = [];
    for (const entry of field["oneOf"]) {
      const record = recordOf(entry);
      if (record === null) return null;
      if (Object.hasOwn(record, "const")) choices.push(record["const"]);
      else if (Array.isArray(record["enum"]) && record["enum"].length === 1) choices.push(record["enum"][0]);
      else return null;
    }
    return choices;
  }
  return null;
}

function typeOf(field: Record<string, unknown>): string | null {
  const type = field["type"];
  if (typeof type === "string") return supportedType(type) ? type : null;
  if (Array.isArray(type)) {
    const names = type.filter((item): item is string => typeof item === "string" && supportedType(item));
    if (names.length === 1) return names[0] ?? null;
    if (names.length > 1) return names.includes("string") ? "string" : names.includes("number") ? "number" : null;
    return null;
  }
  if (Array.isArray(field["enum"]) || Array.isArray(field["oneOf"])) return "any";
  return null;
}

function supportedType(type: string): boolean {
  return type === "string" || type === "number" || type === "integer" || type === "boolean" || type === "array";
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function formSchema(raw: Readonly<Record<string, unknown>>): Record<string, unknown> | null {
  if (!isPlainObject(raw)) return null;
  if (raw["type"] !== "object") return null;
  const fields = raw["properties"];
  if (!isPlainObject(fields)) return null;
  for (const field of Object.values(fields)) {
    if (!isPlainObject(field) || typeOf(field) === null) return null;
  }
  const required = raw["required"];
  if (required !== undefined) {
    if (!Array.isArray(required)) return null;
    for (const key of required) {
      if (typeof key !== "string" || !Object.hasOwn(fields, key)) return null;
    }
  }
  if (JSON.stringify(raw).length > SCHEMA_LIMIT) return null;
  return raw;
}

function expireOne(db: DatabaseSync, hub: Hub | null, id: string, now: string): boolean {
  return conclude(db, hub, id, "expired", null, now, failed(EXPIRED_MESSAGE));
}

function cancelOne(db: DatabaseSync, hub: Hub | null, id: string, now: string, message: string): boolean {
  return conclude(db, hub, id, "cancelled", null, now, failed(message));
}

function conclude(
  db: DatabaseSync,
  hub: Hub | null,
  id: string,
  state: Exclude<ElicitationState, "pending">,
  decidedBy: string | null,
  now: string,
  reply: ElicitationReply,
): boolean {
  let won: boolean;
  try {
    won = withTransaction(db, () => {
      const updated = db
        .prepare("UPDATE elicitations SET state = ?, decided_by = ?, decided_at = ? WHERE id = ? AND state = 'pending'")
        .run(state, decidedBy, now, id);
      if (Number(updated.changes) === 0) return false;
      appendEvent(db, { type: "elicitation", ref: id, createdAt: now });
      return true;
    });
  } catch {
    return false;
  }
  if (!won) return false;
  waiters.get(id)?.(reply);
  hub?.flush();
  return true;
}

function failed(error: string): ElicitationReply {
  return { action: "failed", error };
}

function markWaiting(db: DatabaseSync, hub: Hub, turnId: string, now: string, waiting: boolean): void {
  let wrote: boolean;
  try {
    wrote = withTransaction(db, () => {
      const updated = waiting
        ? db.prepare("UPDATE turns SET status_text = ? WHERE id = ? AND status = 'running'").run(WAITING_STATUS, turnId)
        : db
            .prepare("UPDATE turns SET status_text = NULL WHERE id = ? AND status = 'running' AND status_text = ?")
            .run(turnId, WAITING_STATUS);
      if (Number(updated.changes) === 0) return false;
      appendEvent(db, { type: "turn", ref: turnId, createdAt: now });
      return true;
    });
  } catch {
    return;
  }
  if (wrote) hub.flush();
}

function toElicitation(row: unknown): Elicitation | null {
  if (!isPlainObject(row)) return null;
  const state = text(row as Row, "state");
  if (!ELICITATION_STATES.some((item) => item === state)) return null;
  const requestedSchema = parseJson(text(row as Row, "requested_schema"));
  if (!isPlainObject(requestedSchema)) return null;
  const decidedBy = textOrNull(row as Row, "decided_by");
  const decidedAt = textOrNull(row as Row, "decided_at");
  const parsed = parse(elicitationSchema, {
    id: text(row as Row, "id"),
    bot: text(row as Row, "bot_id"),
    conversation: text(row as Row, "conversation_id"),
    turn: text(row as Row, "turn_id"),
    step: text(row as Row, "step"),
    connectionId: text(row as Row, "connection_id"),
    connector: text(row as Row, "connector_id"),
    label: text(row as Row, "label"),
    address: text(row as Row, "address"),
    tool: text(row as Row, "tool"),
    message: text(row as Row, "message"),
    requestedSchema,
    state,
    createdAt: text(row as Row, "created_at"),
    expiresAt: text(row as Row, "expires_at"),
    ...(decidedBy === null ? {} : { decidedBy }),
    ...(decidedAt === null ? {} : { decidedAt }),
  });
  return parsed.ok ? parsed.value : null;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return isPlainObject(value) ? value : null;
}

function parseJson(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
