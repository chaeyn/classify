import type { DatabaseSync } from "node:sqlite";
import { isPlainObject, type DraftPreview, type Params, type Result } from "@chaeyn/maru-protocol";
import { readBot } from "../bots/bots.js";
import { callConnection, type McpClient } from "../connectors/connectors.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { jsonOrNull, textOrNull } from "../db/rows.js";
import { approvalBinding, canonicalJson } from "../permissions/canonical.js";
import type { FetchLike } from "../providers/types.js";
import { MethodError } from "../protocol/errors.js";
import type { Hub } from "../protocol/hub.js";
import type { Caller } from "../protocol/dispatch.js";
import type { SecretStore } from "../secrets/store.js";
import { inspectConnectorCall, parseConnectorPreview, type ConnectorPlanPreview } from "../tools/connector.js";
import {
  displayTokenArguments,
  displayTokenValues,
  hasTokenArgument,
  isTokenArgument,
  withoutTokenArguments,
} from "../tools/token-args.js";
import { AUTHOR_META, BOT_META } from "../vault/mcp/meta.js";
import { writeAudit } from "./audit.js";
import { buildDraftPreview, type DraftMapping } from "./draft.js";
import { expireDue } from "./store.js";

export interface EditableCall {
  readonly address: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly mapping: DraftMapping | null;
  readonly plan: unknown;
}

export interface EditHost {
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly secrets: SecretStore;
  readonly mcp: McpClient;
  readonly fetch: FetchLike;
  readonly now: () => Date;
}

interface PendingEdit {
  readonly approvalId: string;
  readonly botId: string;
  readonly messageId: string;
  readonly wrapper: Record<string, unknown>;
  readonly address: string;
  readonly tool: string;
  readonly mapping: DraftMapping | null;
  readonly tokenKey: string | null;
  toolArguments: Record<string, unknown>;
  plan: unknown;
  observed: unknown;
  binding: string;
  edited: boolean;
}

interface EditResult {
  readonly arguments: Record<string, unknown>;
  readonly observed: unknown;
  readonly preview: DraftPreview;
  readonly recipientChanged: boolean;
}

const pending = new Map<string, PendingEdit>();

const BODY_ARGUMENTS: ReadonlySet<string> = new Set([
  "contents",
  "content",
  "text",
  "body",
  "message",
  "subject",
  "title",
  "description",
  "comment",
  "caption",
  "note",
  "prompt",
]);

const RECIPIENT_ARGUMENTS: ReadonlySet<string> = new Set([
  "to",
  "cc",
  "bcc",
  "recipient",
  "recipients",
  "attendee",
  "attendees",
  "member",
  "members",
  "user",
  "users",
  "email",
  "emails",
]);

export function observedOf(plan: unknown): unknown {
  if (!isPlainObject(plan)) return null;
  const observed = plan["observed"];
  if (observed === undefined || observed === null) return null;
  return displayTokenValues(observed);
}

export function registerPendingEdit(input: {
  readonly approvalId: string;
  readonly botId: string;
  readonly messageId: string;
  readonly wrapper: Record<string, unknown>;
  readonly call: EditableCall;
  readonly binding: string;
}): void {
  const toolArguments = structuredClone(input.call.arguments);
  pending.set(input.approvalId, {
    approvalId: input.approvalId,
    botId: input.botId,
    messageId: input.messageId,
    wrapper: structuredClone(input.wrapper),
    address: input.call.address,
    tool: input.call.tool,
    mapping: input.call.mapping,
    tokenKey: tokenKeyIn(toolArguments),
    toolArguments,
    plan: input.call.plan,
    observed: observedOf(input.call.plan),
    binding: input.binding,
    edited: false,
  });
}

export function unregisterPendingEdit(approvalId: string): void {
  pending.delete(approvalId);
}

export function pendingBinding(approvalId: string): string | null {
  return pending.get(approvalId)?.binding ?? null;
}

export function pendingCallArguments(approvalId: string): {
  readonly wrapper: Record<string, unknown>;
  readonly toolArguments: Record<string, unknown>;
  readonly edited: boolean;
} | null {
  const item = pending.get(approvalId);
  if (item === undefined) return null;
  return { wrapper: item.wrapper, toolArguments: item.toolArguments, edited: item.edited };
}

export async function editApproval(
  host: EditHost,
  caller: Caller,
  params: Params<"approval.edit">,
): Promise<Result<"approval.edit">> {
  const now = host.now().toISOString();
  expireDue(host.db, host.hub, now);
  const row = host.db.prepare("SELECT id, kind, status, tool FROM approvals WHERE id = ?").get(params.id);
  if (row === undefined) throw new MethodError("not_found", `no approval ${params.id}`);
  const cached = readCachedEdit(host.db, params.id, params.key);
  if (cached !== null) return cached;
  if (textOrNull(row, "kind") !== "draft") throw new MethodError("invalid_params", "only a draft approval can be edited");
  if (textOrNull(row, "status") !== "pending") throw new MethodError("conflict", "the approval is no longer pending");
  const item = pending.get(params.id);
  if (item === undefined) throw new MethodError("unavailable", "this approval can no longer be edited");
  const changes = validateChanges(item, params.arguments);
  if (changes.size === 0) {
    const result = unchangedResult(item);
    withTransaction(host.db, () => {
      saveEditResult(host.db, params.id, params.key, result, now);
    });
    return result;
  }
  return applyEdit(host, caller, item, changes, params.key, now, textOrNull(row, "tool") ?? item.tool);
}

function validateChanges(item: PendingEdit, edited: Record<string, unknown>): Map<string, string> {
  const display = displayTokenArguments(item.toolArguments);
  const changes = new Map<string, string>();
  for (const [name, value] of Object.entries(edited)) {
    if (!Object.hasOwn(display, name)) throw new MethodError("invalid_params", `unknown argument "${name}"`);
    if (canonicalJson(value) === canonicalJson(display[name])) continue;
    if (
      isTokenArgument(name) ||
      !isEditableArgument(name, item.mapping) ||
      typeof display[name] !== "string" ||
      typeof value !== "string"
    ) {
      throw new MethodError("invalid_params", `argument "${name}" cannot be edited`);
    }
    changes.set(name, value);
  }
  return changes;
}

function unchangedResult(item: PendingEdit): EditResult {
  const display = displayTokenArguments(item.toolArguments);
  return {
    arguments: display,
    observed: item.observed,
    preview: buildDraftPreview({ address: item.address, arguments: display, mapping: item.mapping }),
    recipientChanged: false,
  };
}

async function applyEdit(
  host: EditHost,
  caller: Caller,
  item: PendingEdit,
  changes: Map<string, string>,
  key: string,
  now: string,
  approvalTool: string,
): Promise<Result<"approval.edit">> {
  const base = withoutTokenArguments(item.toolArguments);
  const nextArgs: Record<string, unknown> = { ...base };
  for (const [name, value] of changes) nextArgs[name] = value;
  const twoStep = hasTokenArgument(item.toolArguments);
  let nextPlan = item.plan;
  let nextArgsWithToken = nextArgs;
  let observed = item.observed;
  let changed = false;
  if (twoStep) {
    const planned = await planEdit(host, item, nextArgs);
    const tokenName = item.tokenKey ?? planned.tokenKey;
    nextArgsWithToken = { ...nextArgs, [tokenName]: planned.token };
    nextPlan = planned.plan;
    observed = observedOf(planned.plan);
    changed = recipientChanged(item, new Set(changes.keys()), planned.plan);
  }
  const display = displayTokenArguments(nextArgsWithToken);
  const preview = buildDraftPreview({ address: item.address, arguments: display, mapping: item.mapping });
  const result: EditResult = {
    arguments: display,
    observed,
    preview,
    recipientChanged: changed,
  };
  const binding = approvalBinding({ address: item.address, tool: item.tool, arguments: nextArgsWithToken });
  const wrapperArguments = JSON.stringify({ ...item.wrapper, arguments: nextArgsWithToken });
  const actor = actorOf(caller);
  withTransaction(host.db, () => {
    const updated = host.db
      .prepare(
        "UPDATE approvals SET detail = ?, preview = ?, binding = ?, edited = 1, observed = ? WHERE id = ? AND status = 'pending'",
      )
      .run(
        clipDetail(JSON.stringify(display)),
        JSON.stringify(preview),
        binding,
        observed === null ? null : JSON.stringify(observed),
        item.approvalId,
      );
    if (Number(updated.changes) === 0) throw new MethodError("conflict", "the approval is no longer pending");
    updateStepMessage(host.db, item.messageId, binding, wrapperArguments, now);
    appendEvent(host.db, { type: "approval", ref: item.approvalId, createdAt: now });
    writeAudit(host.db, now, actor, "tool.edit", `${item.approvalId} ${clipTool(approvalTool)}`);
    saveEditResult(host.db, item.approvalId, key, result, now);
  });
  item.toolArguments = nextArgsWithToken;
  item.binding = binding;
  item.edited = true;
  item.plan = nextPlan;
  item.observed = observed;
  host.hub.flush();
  return result;
}

async function planEdit(host: EditHost, item: PendingEdit, args: Record<string, unknown>): Promise<ConnectorPlanPreview> {
  const inspected = inspectConnectorCall(host.db, { connection: item.address, tool: item.tool, arguments: args });
  if (!inspected.ok) throw new MethodError("invalid_params", inspected.message);
  const bot = readBot(host.db, item.botId);
  const meta = bot === null ? { [BOT_META]: item.botId } : { [BOT_META]: item.botId, [AUTHOR_META]: bot.name };
  let outcome: Awaited<ReturnType<typeof callConnection>>;
  try {
    outcome = await callConnection(
      host.db,
      host.secrets,
      host.mcp,
      inspected.connection.id,
      item.tool,
      args,
      host.now().toISOString(),
      host.fetch,
      meta,
    );
  } catch (error) {
    const message = error instanceof Error && error.message.length > 0 ? error.message : "the connector could not refresh the draft";
    throw new MethodError("unavailable", message);
  }
  if (!outcome.ok) throw new MethodError("unavailable", outcome.message);
  const planned = parseConnectorPreview(outcome.result);
  if (planned === null) throw new MethodError("unavailable", "the connector did not return a plan for the edited text");
  return planned;
}

function recipientChanged(item: PendingEdit, edited: ReadonlySet<string>, newPlan: unknown): boolean {
  if (item.plan !== null && item.plan !== undefined) {
    if (newPlan === null || newPlan === undefined) return true;
    return canonicalJson(stripEdited(item.plan, edited)) !== canonicalJson(stripEdited(newPlan, edited));
  }
  if (!isPlainObject(newPlan)) return false;
  const oldArgs = withoutTokenArguments(item.toolArguments);
  for (const [name, value] of Object.entries(oldArgs)) {
    if (edited.has(name)) continue;
    if (Object.hasOwn(newPlan, name) && canonicalJson(newPlan[name]) !== canonicalJson(value)) return true;
  }
  return false;
}

function stripEdited(plan: unknown, edited: ReadonlySet<string>): unknown {
  if (!isPlainObject(plan)) return plan;
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(plan)) {
    if (edited.has(name) || isTokenArgument(name)) continue;
    out[name] = value;
  }
  return out;
}

function isEditableArgument(name: string, mapping: DraftMapping | null): boolean {
  if (isTokenArgument(name)) return false;
  if (isIdLike(name) || RECIPIENT_ARGUMENTS.has(name)) return false;
  if (mapping !== null && (name === mapping.body || name === mapping.subject)) return true;
  return BODY_ARGUMENTS.has(name);
}

function isIdLike(name: string): boolean {
  return name === "id" || name === "ids" || /[_-]ids?$/i.test(name) || /(?:Id|ID)$/.test(name);
}

function tokenKeyIn(args: Readonly<Record<string, unknown>>): string | null {
  for (const name of Object.keys(args)) {
    if (isTokenArgument(name)) return name;
  }
  return null;
}

function updateStepMessage(db: DatabaseSync, messageId: string, binding: string, argumentsJson: string, now: string): void {
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(messageId);
  if (row === undefined) return;
  const raw = textOrNull(row, "data");
  let data: Record<string, unknown> = {};
  if (raw !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return;
    }
    if (!isPlainObject(parsed)) return;
    data = parsed;
  }
  data["binding"] = binding;
  data["arguments"] = argumentsJson;
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(data), messageId);
  appendEvent(db, { type: "message", ref: messageId, createdAt: now });
}

function readCachedEdit(db: DatabaseSync, approvalId: string, key: string): EditResult | null {
  const row = db.prepare("SELECT result FROM approval_edits WHERE approval_id = ? AND key = ?").get(approvalId, key);
  if (row === undefined) return null;
  const parsed = jsonOrNull(row, "result");
  return isPlainObject(parsed) ? (parsed as unknown as EditResult) : null;
}

function saveEditResult(db: DatabaseSync, approvalId: string, key: string, result: EditResult, now: string): void {
  db.prepare(
    "INSERT OR IGNORE INTO approval_edits (approval_id, key, result, created_at) VALUES (?, ?, ?, ?)",
  ).run(approvalId, key, JSON.stringify(result), now);
}

function actorOf(caller: Caller): string {
  if (caller.kind === "local") return "local";
  if (caller.kind === "device") return `device:${caller.id}`;
  return `bot:${caller.botId}`;
}

function clipDetail(value: string): string {
  return value.slice(0, 4000);
}

function clipTool(value: string): string {
  const clipped = value.slice(0, 200);
  return clipped.length > 0 ? clipped : "tool";
}
