import type { DatabaseSync } from "node:sqlite";
import { jsonOrNull, text, textOrNull } from "../db/rows.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { resolveProjectIdentity, type ProjectIdentityResult } from "./project-identity.js";
import type { MemoryScopeEntry, MemoryScopeKind, MemoryRecord } from "./records.js";

type MemoryCallerKind = "owner" | "interactive" | "automated" | "worker";

export interface MemoryCallerPolicy {
  readonly kind: MemoryCallerKind;
  readonly canWrite: boolean;
  readonly canManage: boolean;
  readonly autoActive: boolean;
  readonly botId: string | null;
  readonly conversationId: string | null;
  readonly turnId: string | null;
  readonly workerId: string | null;
}

const INTERACTIVE_CONVERSATION_KINDS: ReadonlySet<string> = new Set(["main", "team", "seat"]);
const PROJECT_REF_RE = /^(?:repo|prj):[0-9a-f]{32}$/;
const PROJECT_UNRESOLVED_HINT =
  "Project scope is unresolved. Initialize .classify/project-id or save under the bot or global scope.";

export function memoryCallerPolicy(db: DatabaseSync, caller: Caller): MemoryCallerPolicy {
  if (caller.kind === "local" || caller.kind === "device") {
    return {
      kind: "owner",
      canWrite: true,
      canManage: true,
      autoActive: true,
      botId: null,
      conversationId: null,
      turnId: null,
      workerId: null,
    };
  }
  if (caller.workerId !== undefined) {
    return {
      kind: "worker",
      canWrite: false,
      canManage: false,
      autoActive: false,
      botId: caller.botId,
      conversationId: caller.conversationId,
      turnId: caller.turnId,
      workerId: caller.workerId,
    };
  }
  const base = {
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    workerId: null,
  };
  const row = db
    .prepare(
      `SELECT turns.trigger AS trigger, turns.team AS team, conversations.kind AS kind
       FROM turns JOIN conversations ON conversations.id = turns.conversation_id
       WHERE turns.id = ?`,
    )
    .get(caller.turnId);
  if (row === undefined) {
    return { ...base, kind: "automated", canWrite: true, canManage: false, autoActive: false };
  }
  const trigger = text(row, "trigger");
  const kind = text(row, "kind");
  const role = teamRole(jsonOrNull(row, "team"));
  const interactive =
    trigger === "user" &&
    role !== "read" &&
    INTERACTIVE_CONVERSATION_KINDS.has(kind);
  if (interactive) {
    return { ...base, kind: "interactive", canWrite: true, canManage: false, autoActive: true };
  }
  return { ...base, kind: "automated", canWrite: true, canManage: false, autoActive: false };
}

export function requireMemoryWritable(policy: MemoryCallerPolicy): void {
  if (!policy.canWrite) throw new MethodError("forbidden", "A Worker can call only read-only memory methods.");
}

export function requireMemoryManager(policy: MemoryCallerPolicy, action = "review or reindex memory"): void {
  if (!policy.canManage) throw new MethodError("forbidden", `only the person can ${action}`);
}

export function requireMemoryLifecycle(policy: MemoryCallerPolicy, action: string): void {
  if (policy.kind === "worker") {
    throw new MethodError("forbidden", "A Worker can call only read-only memory methods.");
  }
  if (policy.kind === "automated") {
    throw new MethodError("forbidden", `A background turn cannot ${action} memory. The person can do it from chat or Settings.`);
  }
}

export function resolveSaveScope(
  db: DatabaseSync,
  caller: Caller,
  params: { readonly scopeKind?: MemoryScopeKind; readonly scopeRef?: string },
): MemoryScopeEntry {
  const scopeKind: MemoryScopeKind =
    params.scopeKind ?? (caller.kind === "bot" ? "bot" : "global");
  if (scopeKind === "global") {
    const ref = params.scopeRef ?? "default";
    if (ref !== "default") throw new MethodError("invalid_params", "Global memory uses scopeRef default.");
    return { kind: "global", ref };
  }
  if (scopeKind === "bot") {
    const ref = params.scopeRef ?? (caller.kind === "bot" ? caller.botId : undefined);
    if (ref === undefined) throw new MethodError("invalid_params", "Bot scope needs scopeRef or a bot turn.");
    requireBotExists(db, ref);
    return { kind: "bot", ref };
  }
  if (scopeKind === "team") {
    const ref = params.scopeRef ?? primaryTeamForCaller(db, caller);
    if (ref === undefined) throw new MethodError("invalid_params", "Team scope needs scopeRef or a team turn.");
    requireTeamExists(db, ref);
    return { kind: "team", ref };
  }
  const ref = params.scopeRef ?? projectRefForCaller(db, caller);
  if (ref === undefined) throw new MethodError("invalid_params", PROJECT_UNRESOLVED_HINT);
  requireProjectRef(ref);
  return { kind: "project", ref };
}

export function resolveCorrectScope(
  db: DatabaseSync,
  caller: Caller,
  old: MemoryRecord,
  params: { readonly scopeKind?: MemoryScopeKind; readonly scopeRef?: string },
): MemoryScopeEntry {
  if (params.scopeKind === undefined && params.scopeRef === undefined) {
    return { kind: old.scopeKind, ref: old.scopeRef };
  }
  if (params.scopeKind === undefined && params.scopeRef !== undefined) {
    const ref = params.scopeRef;
    if (old.scopeKind === "global") {
      if (ref !== "default") throw new MethodError("invalid_params", "Global memory uses scopeRef default.");
      return { kind: "global", ref };
    }
    validateRefForKind(db, old.scopeKind, ref);
    return { kind: old.scopeKind, ref };
  }
  if (params.scopeKind === old.scopeKind && params.scopeRef === undefined) {
    return { kind: old.scopeKind, ref: old.scopeRef };
  }
  return resolveSaveScope(db, caller, params);
}

export interface TurnMemoryScope {
  readonly allowlist: readonly MemoryScopeEntry[];
  readonly projectStatus: ProjectIdentityResult["status"];
}

export function memoryTurnScope(
  db: DatabaseSync,
  caller: Pick<Extract<Caller, { kind: "bot" }>, "botId" | "conversationId" | "turnId" | "workerId">,
  options: { readonly folder?: string } = {},
): TurnMemoryScope {
  const botCaller: Caller = {
    kind: "bot",
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    orchestrator: false,
    ...(caller.workerId === undefined ? {} : { workerId: caller.workerId }),
  };
  const folder = caller.workerId !== undefined ? workerFolder(db, caller.workerId) : options.folder;
  const identity = folder === undefined ? null : resolveProjectIdentity(folder);
  const projectStatus: TurnMemoryScope["projectStatus"] = identity === null ? "outside_repo" : identity.status;
  const allowlist: MemoryScopeEntry[] = [
    { kind: "global", ref: "default" },
    { kind: "bot", ref: caller.botId },
    ...teamContextForCaller(db, botCaller).map((id): MemoryScopeEntry => ({ kind: "team", ref: id })),
  ];
  if (identity !== null && identity.status === "resolved") {
    allowlist.push({ kind: "project", ref: identity.projectRef });
  }
  return { allowlist, projectStatus };
}

export function memoryAllowlist(
  db: DatabaseSync,
  caller: Caller,
  policy: MemoryCallerPolicy,
  scope: "global" | "bot" | "team" | "project" | "all" | undefined,
  options: { readonly folder?: string } = {},
): MemoryScopeEntry[] {
  const wanted = scope ?? "all";
  if (policy.kind === "owner") {
    return ownerAllowlist(db, wanted);
  }
  const botId = policy.botId;
  if (botId === null) return wanted === "global" || wanted === "all" ? [{ kind: "global", ref: "default" }] : [];
  if (caller.kind !== "bot") {
    const globalEntry: MemoryScopeEntry = { kind: "global", ref: "default" };
    const botEntry: MemoryScopeEntry = { kind: "bot", ref: botId };
    if (wanted === "global") return [globalEntry];
    if (wanted === "bot") return [botEntry];
    return wanted === "all" ? [globalEntry, botEntry] : [];
  }
  const resolved = memoryTurnScope(db, caller, options).allowlist;
  const pick = (kind: MemoryScopeKind): MemoryScopeEntry[] => resolved.filter((entry) => entry.kind === kind);
  if (wanted === "global") return pick("global");
  if (wanted === "bot") return pick("bot");
  if (wanted === "team") return pick("team");
  if (wanted === "project") return pick("project");
  return [...resolved];
}

function ownerAllowlist(
  db: DatabaseSync,
  scope: "global" | "bot" | "team" | "project" | "all",
): MemoryScopeEntry[] {
  if (scope === "global") return [{ kind: "global", ref: "default" }];
  const rows = db.prepare("SELECT DISTINCT scope_kind, scope_ref FROM memory_records ORDER BY scope_kind, scope_ref").all();
  const entries: MemoryScopeEntry[] = [];
  const seen = new Set<string>();
  const add = (kind: MemoryScopeKind, ref: string): void => {
    const key = `${kind}\0${ref}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ kind, ref });
  };
  if (scope === "all") add("global", "default");
  for (const row of rows) {
    const kind = text(row, "scope_kind") as MemoryScopeKind;
    if (scope !== "all" && kind !== scope) continue;
    add(kind, text(row, "scope_ref"));
  }
  return entries;
}

function teamContextForCaller(db: DatabaseSync, caller: Caller): string[] {
  if (caller.kind !== "bot") return [];
  const out: string[] = [];
  const turn = db.prepare("SELECT team FROM turns WHERE id = ?").get(caller.turnId);
  const turnTeam = turn === undefined ? null : teamConversation(jsonOrNull(turn, "team"));
  if (turnTeam !== null) return [turnTeam];
  const conversation = db.prepare("SELECT kind, team_id FROM conversations WHERE id = ?").get(caller.conversationId);
  if (conversation !== undefined) {
    const kind = text(conversation, "kind");
    if (kind === "team") return [caller.conversationId];
    const teamId = textOrNull(conversation, "team_id");
    if (kind === "seat" && teamId !== null) return [teamId];
  }
  const rows = db.prepare("SELECT conversation_id FROM team_members WHERE bot_id = ? ORDER BY conversation_id").all(caller.botId);
  for (const row of rows) {
    const id = text(row, "conversation_id");
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

function primaryTeamForCaller(db: DatabaseSync, caller: Caller): string | undefined {
  return teamContextForCaller(db, caller)[0];
}

function projectRefForCaller(db: DatabaseSync, caller: Caller): string | undefined {
  if (caller.kind !== "bot" || caller.workerId === undefined) return undefined;
  const folder = workerFolder(db, caller.workerId);
  if (folder === undefined) return undefined;
  const identity = resolveProjectIdentity(folder);
  return identity.status === "resolved" ? identity.projectRef : undefined;
}

function workerFolder(db: DatabaseSync, workerId: string): string | undefined {
  const row = db.prepare("SELECT folder FROM workers WHERE id = ?").get(workerId);
  if (row === undefined) return undefined;
  const folder = textOrNull(row, "folder");
  return folder === null || folder.trim().length === 0 ? undefined : folder;
}

function validateRefForKind(db: DatabaseSync, kind: MemoryScopeKind, ref: string): void {
  if (kind === "bot") requireBotExists(db, ref);
  else if (kind === "team") requireTeamExists(db, ref);
  else if (kind === "project") requireProjectRef(ref);
}

function requireBotExists(db: DatabaseSync, botId: string): void {
  const row = db.prepare("SELECT id FROM bots WHERE id = ?").get(botId);
  if (row === undefined) throw new MethodError("not_found", `no bot ${botId}`);
}

function requireTeamExists(db: DatabaseSync, teamId: string): void {
  const row = db.prepare("SELECT id FROM conversations WHERE id = ? AND kind = 'team'").get(teamId);
  if (row === undefined) throw new MethodError("not_found", `no team ${teamId}`);
}

function requireProjectRef(ref: string): void {
  if (!PROJECT_REF_RE.test(ref)) {
    throw new MethodError("invalid_params", "Project scopeRef must be repo:<32 hex> or prj:<32 hex>.");
  }
}

function teamRole(team: unknown): string | null {
  if (typeof team !== "object" || team === null || Array.isArray(team)) return null;
  const role = (team as Record<string, unknown>)["role"];
  return typeof role === "string" ? role : null;
}

function teamConversation(team: unknown): string | null {
  if (typeof team !== "object" || team === null || Array.isArray(team)) return null;
  const conversation = (team as Record<string, unknown>)["conversation"];
  return typeof conversation === "string" ? conversation : null;
}
