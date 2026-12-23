import { randomUUID } from "node:crypto";
import { lstat, rm, unlink } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import {
  parse,
  teamMemoryEvent,
  type Params,
  type TeamMemoryEvent,
  type TeamMemoryOp,
  type TeamMemoryRule,
} from "@chaeyn/classify-protocol";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { requestApproval } from "../approvals/store.js";
import { readMemoryText, writeMemoryText } from "../bots/files.js";
import { copiesUntrusted, untrustedText } from "../bots/soul.js";
import { insertMessage } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { errorCode } from "../daemon/errors.js";
import { estimateTokens } from "../loop/tokens.js";
import { teamFolder, teamMemoryFolder } from "../permissions/paths.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { QUICK_REFUSAL } from "../quick/context.js";
import { containsSecret } from "../tools/redact.js";
import { activeItems, addItem, appendLine, itemKey, ITEM_TEXT_CAP, retireItem, type MemoryItem } from "./items.js";

export const TEAM_MEMORY_TOKEN_CAP = 600;
const KEY_LIMIT = 256;
const locks = new Map<string, Promise<unknown>>();
const remembered = new WeakMap<DatabaseSync, Map<string, unknown>>();

type TeamMemoryHost = Pick<Services, "db" | "hub" | "now" | "dataDir">;

interface TeamMemoryView {
  readonly rules: TeamMemoryRule[];
  readonly tokens: number;
  readonly cap: number;
}

interface TeamMemoryChangeResult extends TeamMemoryView {
  readonly message: string;
}

export interface TeamInfo {
  readonly id: string;
  readonly title: string;
}

interface RuleFiles {
  readonly facts: string;
  readonly superseded: string;
}

type ChangeRequest =
  | { readonly op: "add"; readonly text: string }
  | { readonly op: "edit"; readonly old: string; readonly text: string }
  | { readonly op: "remove"; readonly old: string }
  | { readonly op: "clear" }
  | { readonly op: "undo"; readonly message: string };

interface UndoRow {
  readonly messageId: string;
  readonly data: Record<string, unknown>;
  readonly event: TeamMemoryEvent;
}

interface PlannedChange {
  readonly op: TeamMemoryOp;
  readonly before: string | null;
  readonly after: string | null;
  readonly files: RuleFiles;
  readonly description: string;
  readonly exact: ChangeRequest;
  readonly undo: UndoRow | null;
}

export async function removeTeamFolder(dataDir: string, teamId: string): Promise<void> {
  const root = teamFolder(dataDir, teamId);
  let info;
  try {
    info = await lstat(root);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink()) {
    await unlink(root);
    return;
  }
  await rm(root, { recursive: true, force: true });
}

export function readTeamMemory(
  host: TeamMemoryHost,
  caller: Caller,
  params: Params<"team.memory.read">,
): TeamMemoryView {
  const team = resolveTeam(host.db, caller, params.team);
  return viewOf(readFiles(host, team.id).facts);
}

export async function changeTeamMemory(
  host: TeamMemoryHost,
  caller: Caller,
  params: Params<"team.memory.change">,
): Promise<TeamMemoryChangeResult> {
  const team = resolveTeam(host.db, caller, params.team);
  const request = requestOf(params);
  if (caller.kind === "bot") {
    const access = botAccess(host, caller);
    if (access === "approve") return approveAndApply(host, caller, team, request, params.key);
  }
  return serial(team.id, () => {
    const stored = rememberedResult(host.db, params.key) as TeamMemoryChangeResult | undefined;
    if (stored !== undefined) return stored;
    guardNewText(host, caller, request);
    const result = applyPlanned(host, caller, team, request, false);
    rememberResult(host.db, params.key, result);
    return result;
  });
}

async function approveAndApply(
  host: TeamMemoryHost,
  caller: Extract<Caller, { kind: "bot" }>,
  team: TeamInfo,
  request: ChangeRequest,
  key: string,
): Promise<TeamMemoryChangeResult> {
  const stored = rememberedResult(host.db, key) as TeamMemoryChangeResult | undefined;
  if (stored !== undefined) return stored;
  guardNewText(host, caller, request);
  const preview = planChange(host, team.id, readFiles(host, team.id), request, today(host), false);
  const detail = JSON.stringify({
    team: team.id,
    op: preview.exact.op,
    before: preview.before,
    after: preview.after,
    change: preview.exact,
  });
  const answer = await requestApproval({
    db: host.db,
    hub: host.hub,
    now: host.now().toISOString(),
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    tool: "team.memory.change",
    summary: `Team ${team.title}: ${preview.description}`,
    detail,
    actor: `bot:${caller.botId}`,
  });
  if (answer !== "allow") {
    if (answer === "expire") throw new MethodError("forbidden", APPROVAL_EXPIRED);
    throw new MethodError("forbidden", "the approval was denied");
  }
  return serial(team.id, () => {
    const existing = rememberedResult(host.db, key) as TeamMemoryChangeResult | undefined;
    if (existing !== undefined) return existing;
    const result = applyPlanned(host, caller, team, preview.exact, true);
    rememberResult(host.db, key, result);
    return result;
  });
}

function applyPlanned(
  host: TeamMemoryHost,
  caller: Caller,
  team: TeamInfo,
  request: ChangeRequest,
  exactMatch: boolean,
): TeamMemoryChangeResult {
  const current = readFiles(host, team.id);
  const plan = planChange(host, team.id, current, request, today(host), exactMatch);
  writeFiles(host, team.id, current, plan.files);
  const view = viewOf(plan.files.facts);
  if (plan.undo !== null) {
    markUndone(host, plan.undo);
    return { ...view, message: plan.undo.messageId };
  }
  const actor = actorOf(host.db, caller);
  const rowId = randomUUID();
  insertChangeRow(host, team.id, rowId, actor.botId, rowText(actor.name, plan), {
    team: team.id,
    op: plan.op,
    before: plan.before,
    after: plan.after,
    undone: false,
  });
  return { ...view, message: rowId };
}

function planChange(
  host: TeamMemoryHost,
  teamId: string,
  state: RuleFiles,
  request: ChangeRequest,
  date: string,
  exactMatch: boolean,
): PlannedChange {
  switch (request.op) {
    case "add":
      return planAdd(state, request.text, date);
    case "edit":
      return planEdit(state, request.old, request.text, date, exactMatch);
    case "remove":
      return planRemove(state, request.old, date, exactMatch);
    case "clear":
      return planClear(state, date);
    case "undo":
      return planUndo(host, teamId, state, request.message, date);
  }
}

function planAdd(state: RuleFiles, input: string, date: string): PlannedChange {
  const clean = cleanRuleText(input);
  if (sameWords(state.facts, clean) !== undefined) throw duplicateRule();
  const added = addItem(state.facts, clean, date);
  if (!added.added) throw duplicateRule();
  assertTokenCap(state.facts, added.text);
  return {
    op: "add",
    before: null,
    after: clean,
    files: { facts: added.text, superseded: state.superseded },
    description: `Add team rule: ${clean}`,
    exact: { op: "add", text: clean },
    undo: null,
  };
}

function planEdit(state: RuleFiles, query: string, input: string, date: string, exactMatch: boolean): PlannedChange {
  const clean = cleanRuleText(input);
  const item = findRule(state.facts, query, exactMatch);
  if (sameWords(state.facts, clean) !== undefined) throw duplicateRule();
  const moved = retireItem(state.facts, item.index, date, clean);
  if (moved === null) throw new MethodError("conflict", "This rule changed since.");
  const added = addItem(moved.facts, clean, date);
  if (!added.added) throw duplicateRule();
  assertTokenCap(state.facts, added.text);
  return {
    op: "edit",
    before: item.text,
    after: clean,
    files: { facts: added.text, superseded: appendLine(state.superseded, moved.line) },
    description: `Change team rule: ${item.text} -> ${clean}`,
    exact: { op: "edit", old: item.text, text: clean },
    undo: null,
  };
}

function planRemove(state: RuleFiles, query: string, date: string, exactMatch: boolean): PlannedChange {
  const item = findRule(state.facts, query, exactMatch);
  const moved = retireItem(state.facts, item.index, date, "removed");
  if (moved === null) throw new MethodError("conflict", "This rule changed since.");
  return {
    op: "remove",
    before: item.text,
    after: null,
    files: { facts: moved.facts, superseded: appendLine(state.superseded, moved.line) },
    description: `Remove team rule: ${item.text}`,
    exact: { op: "remove", old: item.text },
    undo: null,
  };
}

function planClear(state: RuleFiles, date: string): PlannedChange {
  const active = activeItems(state.facts);
  if (active.length === 0) throw new MethodError("conflict", "Team memory has no rules.");
  const before = active.map((item) => item.text).join("\n");
  let facts = state.facts;
  let superseded = state.superseded;
  for (let left = active.length; left > 0; left -= 1) {
    const item = activeItems(facts)[0];
    if (item === undefined) break;
    const moved = retireItem(facts, item.index, date, "cleared");
    if (moved === null) break;
    facts = moved.facts;
    superseded = appendLine(superseded, moved.line);
  }
  if (activeItems(facts).length > 0) facts = "";
  return {
    op: "clear",
    before,
    after: null,
    files: { facts, superseded },
    description: `Clear all team rules (${String(active.length)})`,
    exact: { op: "clear" },
    undo: null,
  };
}

function planUndo(host: TeamMemoryHost, teamId: string, state: RuleFiles, messageId: string, date: string): PlannedChange {
  const row = readUndoRow(host.db, teamId, messageId);
  const event = row.event;
  if (event.undone) throw new MethodError("conflict", "This change was already undone.");
  const undo: UndoRow = row;
  if (event.op === "add") {
    const after = event.after;
    if (after === null) throw new MethodError("not_found", `no team rule change ${messageId}`);
    const item = activeItems(state.facts).find((candidate) => candidate.text === after);
    if (item === undefined) throw new MethodError("conflict", "This rule changed since.");
    const moved = retireItem(state.facts, item.index, date, "undo");
    if (moved === null) throw new MethodError("conflict", "This rule changed since.");
    return {
      op: event.op,
      before: event.before,
      after: event.after,
      files: { facts: moved.facts, superseded: appendLine(state.superseded, moved.line) },
      description: `Undo adding a team rule: ${after}`,
      exact: { op: "undo", message: messageId },
      undo,
    };
  }
  if (event.op === "edit") {
    const before = event.before;
    const after = event.after;
    if (before === null || after === null) throw new MethodError("not_found", `no team rule change ${messageId}`);
    const active = activeItems(state.facts);
    const current = active.find((candidate) => candidate.text === after);
    if (current === undefined || active.some((candidate) => itemKey(candidate.text) === itemKey(before))) {
      throw new MethodError("conflict", "This rule changed since.");
    }
    const moved = retireItem(state.facts, current.index, date, before);
    if (moved === null) throw new MethodError("conflict", "This rule changed since.");
    const added = addItem(moved.facts, before, date);
    if (!added.added) throw new MethodError("conflict", "This rule changed since.");
    assertTokenCap(state.facts, added.text);
    return {
      op: event.op,
      before: event.before,
      after: event.after,
      files: { facts: added.text, superseded: appendLine(state.superseded, moved.line) },
      description: `Undo changing a team rule: ${after} -> ${before}`,
      exact: { op: "undo", message: messageId },
      undo,
    };
  }
  if (event.op === "remove") {
    const before = event.before;
    if (before === null) throw new MethodError("not_found", `no team rule change ${messageId}`);
    if (sameWords(state.facts, before) !== undefined) throw new MethodError("conflict", "This rule changed since.");
    const added = addItem(state.facts, before, date);
    if (!added.added) throw new MethodError("conflict", "This rule changed since.");
    assertTokenCap(state.facts, added.text);
    return {
      op: event.op,
      before: event.before,
      after: event.after,
      files: { facts: added.text, superseded: state.superseded },
      description: `Undo removing a team rule: ${before}`,
      exact: { op: "undo", message: messageId },
      undo,
    };
  }
  if (activeItems(state.facts).length > 0) throw new MethodError("conflict", "This rule changed since.");
  const lines = (event.before ?? "").split("\n").filter((line) => line.trim().length > 0);
  let facts = state.facts;
  for (const line of lines) {
    const added = addItem(facts, line, date);
    if (added.added) facts = added.text;
  }
  assertTokenCap(state.facts, facts);
  return {
    op: event.op,
    before: event.before,
    after: event.after,
    files: { facts, superseded: state.superseded },
    description: `Undo clearing team rules (${String(lines.length)})`,
    exact: { op: "undo", message: messageId },
    undo,
  };
}

function readUndoRow(db: DatabaseSync, teamId: string, messageId: string): UndoRow {
  const row = db.prepare("SELECT conversation_id, data FROM messages WHERE id = ? AND kind = 'event'").get(messageId);
  if (row === undefined || text(row, "conversation_id") !== teamId) {
    throw new MethodError("not_found", `no team rule change ${messageId}`);
  }
  const data = dataRecord(row);
  const parsed = parse(teamMemoryEvent, data["teamMemory"]);
  if (!parsed.ok || parsed.value.team !== teamId) throw new MethodError("not_found", `no team rule change ${messageId}`);
  return { messageId, data, event: parsed.value };
}

function findRule(source: string, query: string, exactMatch: boolean): MemoryItem {
  const items = activeItems(source);
  if (exactMatch) {
    const match = items.find((item) => item.text === query);
    if (match === undefined) throw new MethodError("conflict", "This rule changed since.");
    return match;
  }
  const needle = normalizeText(query).toLowerCase();
  if (needle.length === 0) throw new MethodError("invalid_params", "Name part of the rule with --old.");
  const matches = items.filter((item) => normalizeText(item.text).toLowerCase().includes(needle));
  if (matches.length === 1) return matches[0] as MemoryItem;
  const listing = items.length === 0 ? "(no rules)" : items.map((item) => `- ${item.text}`).join("\n");
  if (matches.length === 0) {
    throw new MethodError("invalid_params", `No team rule matches "${normalizeText(query)}".\nRules:\n${listing}`);
  }
  throw new MethodError(
    "invalid_params",
    `More than one team rule matches "${normalizeText(query)}". Use a longer part.\nRules:\n${listing}`,
  );
}

function cleanRuleText(value: string): string {
  const clean = normalizeText(value);
  if (clean.length === 0) throw new MethodError("invalid_params", "A team rule cannot be empty.");
  if (itemKey(clean).length === 0) throw new MethodError("invalid_params", "A team rule needs words.");
  if (clean.length > ITEM_TEXT_CAP) {
    throw new MethodError("invalid_params", `A team rule is at most ${String(ITEM_TEXT_CAP)} characters.`);
  }
  return clean;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function sameWords(source: string, value: string): MemoryItem | undefined {
  const key = itemKey(value);
  if (key.length === 0) return undefined;
  return activeItems(source).find((item) => itemKey(item.text) === key);
}

function duplicateRule(): MethodError {
  return new MethodError("conflict", "That rule is already in team memory.");
}

function assertTokenCap(previousFacts: string, nextFacts: string): void {
  const next = tokensOf(nextFacts);
  if (next > TEAM_MEMORY_TOKEN_CAP && next >= tokensOf(previousFacts)) {
    throw new MethodError("conflict", "Team memory is full. Merge or remove a rule first.");
  }
}

function tokensOf(facts: string): number {
  return estimateTokens(activeItems(facts).map((item) => item.raw).join("\n"));
}

function viewOf(facts: string): TeamMemoryView {
  const rules = activeItems(facts).map((item) => ({ text: item.text, date: item.date }));
  return { rules, tokens: tokensOf(facts), cap: TEAM_MEMORY_TOKEN_CAP };
}

function readFiles(host: TeamMemoryHost, teamId: string): RuleFiles {
  const folder = teamMemoryFolder(host.dataDir, teamId);
  return {
    facts: readMemoryText(folder, "facts.md"),
    superseded: readMemoryText(folder, "superseded.md"),
  };
}

function writeFiles(host: TeamMemoryHost, teamId: string, previous: RuleFiles, next: RuleFiles): void {
  const folder = teamMemoryFolder(host.dataDir, teamId);
  if (next.superseded !== previous.superseded && !writeMemoryText(folder, "superseded.md", next.superseded)) {
    throw new MethodError("unavailable", "team memory could not be saved");
  }
  if (next.facts !== previous.facts && !writeMemoryText(folder, "facts.md", next.facts)) {
    throw new MethodError("unavailable", "team memory could not be saved");
  }
}

function insertChangeRow(
  host: TeamMemoryHost,
  teamId: string,
  rowId: string,
  authorBotId: string | null,
  body: string,
  teamMemory: TeamMemoryEvent,
): void {
  const now = host.now().toISOString();
  withTransaction(host.db, () => {
    insertMessage(host.db, {
      id: rowId,
      conversationId: teamId,
      kind: "event",
      authorBotId,
      turnId: null,
      text: body,
      data: { type: "team-memory", teamMemory },
      createdAt: now,
      unread: false,
    });
    appendEvent(host.db, { type: "message", ref: rowId, createdAt: now });
  });
  host.hub.flush();
}

function markUndone(host: TeamMemoryHost, undo: UndoRow): void {
  const now = host.now().toISOString();
  const next = { ...undo.data, teamMemory: { ...undo.event, undone: true } };
  withTransaction(host.db, () => {
    host.db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(next), undo.messageId);
    appendEvent(host.db, { type: "message", ref: undo.messageId, createdAt: now });
  });
  host.hub.flush();
}

export function actorOf(db: DatabaseSync, caller: Caller): { readonly botId: string | null; readonly name: string } {
  if (caller.kind !== "bot") return { botId: null, name: "The person" };
  const row = db.prepare("SELECT name FROM bots WHERE id = ?").get(caller.botId);
  const name = row === undefined ? "" : text(row, "name").trim();
  return { botId: caller.botId, name: name.length > 0 ? name : caller.botId };
}

function rowText(actor: string, plan: PlannedChange): string {
  switch (plan.op) {
    case "add":
      return `${actor} added a team rule: ${plan.after ?? ""}`;
    case "edit":
      return `${actor} changed a team rule: ${plan.before ?? ""} -> ${plan.after ?? ""}`;
    case "remove":
      return `${actor} removed a team rule: ${plan.before ?? ""}`;
    case "clear":
      return `${actor} cleared all team rules`;
  }
}

function guardNewText(host: TeamMemoryHost, caller: Caller, request: ChangeRequest): void {
  if (caller.kind !== "bot") return;
  if (request.op !== "add" && request.op !== "edit") return;
  if (containsSecret(request.text)) throw new MethodError("forbidden", "A team rule cannot contain a secret.");
  if (copiesUntrusted(request.text, untrustedText(host.db, caller.botId, caller.turnId))) {
    throw new MethodError(
      "forbidden",
      "A team rule cannot quote tool output or another bot's message. Write the rule in your own words.",
    );
  }
}

export function botAccess(host: TeamMemoryHost, caller: Extract<Caller, { kind: "bot" }>): "apply" | "approve" {
  const row = host.db.prepare("SELECT trigger, team, plan_step FROM turns WHERE id = ?").get(caller.turnId);
  if (row === undefined) throw new MethodError("forbidden", "Team rules change only in a live turn.");
  const trigger = text(row, "trigger");
  if (trigger !== "user") return "approve";
  const role = turnRole(textOrNull(row, "team"));
  if (textOrNull(row, "plan_step") !== null || role === "work" || role === "read") {
    throw new MethodError("forbidden", "The answerer saves team rules.");
  }
  return "apply";
}

function turnRole(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const role = (parsed as Record<string, unknown>)["role"];
    return typeof role === "string" ? role : null;
  } catch {
    return null;
  }
}

function requestOf(params: Params<"team.memory.change">): ChangeRequest {
  switch (params.op) {
    case "add":
      return { op: "add", text: params.text };
    case "edit":
      return { op: "edit", old: params.old, text: params.text };
    case "remove":
      return { op: "remove", old: params.old };
    case "clear":
      return { op: "clear" };
    case "undo":
      return { op: "undo", message: params.message };
  }
}

export function resolveTeam(db: DatabaseSync, caller: Caller, requested: string | undefined): TeamInfo {
  if (caller.kind === "bot") {
    const row = db.prepare("SELECT id, kind, team_id FROM conversations WHERE id = ?").get(caller.conversationId);
    const kind = row === undefined ? null : text(row, "kind");
    if (kind === "quick") throw new MethodError("forbidden", QUICK_REFUSAL);
    const conversationTeam = row === undefined ? null : kind === "team" ? text(row, "id") : textOrNull(row, "team_id");
    const teamId = requested ?? (kind === "team" || kind === "seat" ? conversationTeam : null);
    if (teamId === null) throw new MethodError("invalid_params", "Name the team with --team <id>.");
    const team = requireTeam(db, teamId);
    const member = db
      .prepare("SELECT 1 AS found FROM team_members WHERE conversation_id = ? AND bot_id = ?")
      .get(team.id, caller.botId);
    if (member === undefined) throw new MethodError("forbidden", "You are not a member of this team.");
    return team;
  }
  if (requested !== undefined) return requireTeam(db, requested);
  const rows = db.prepare("SELECT id, title FROM conversations WHERE kind = 'team' ORDER BY created_at, id").all();
  if (rows.length === 0) throw new MethodError("not_found", "no team exists");
  if (rows.length > 1) throw new MethodError("invalid_params", "Name the team with --team <id>.");
  return teamOf(rows[0] as Row);
}

function requireTeam(db: DatabaseSync, teamId: string): TeamInfo {
  const row = db.prepare("SELECT id, title FROM conversations WHERE id = ? AND kind = 'team'").get(teamId);
  if (row === undefined) throw new MethodError("not_found", `no team ${teamId}`);
  return teamOf(row);
}

function teamOf(row: Row): TeamInfo {
  const id = text(row, "id");
  const title = textOrNull(row, "title")?.trim() ?? "";
  return { id, title: title.length > 0 ? title : id };
}

function dataRecord(row: Row): Record<string, unknown> {
  const raw = textOrNull(row, "data");
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

function today(host: TeamMemoryHost): string {
  return host.now().toISOString().slice(0, 10);
}

export function rememberedResult(db: DatabaseSync, key: string): unknown {
  return remembered.get(db)?.get(key);
}

export function rememberResult(db: DatabaseSync, key: string, result: unknown): void {
  const keys = remembered.get(db) ?? new Map<string, unknown>();
  if (!remembered.has(db)) remembered.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, result);
}

export function serial<T>(teamId: string, work: () => T | Promise<T>): Promise<T> {
  const previous = locks.get(teamId) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.catch(() => undefined);
  locks.set(teamId, settled);
  void settled.then(() => {
    if (locks.get(teamId) === settled) locks.delete(teamId);
  });
  return next;
}
