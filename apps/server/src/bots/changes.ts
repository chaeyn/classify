import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  Bot,
  BotApplyChange,
  Conversation,
  Params,
  PermissionMode,
  Result,
} from "@chaeyn/maru-protocol";
import { writeAudit } from "../approvals/audit.js";
import { insertMessage } from "../conversations/messages.js";
import { planTeamUpdate, type TeamUpdatePlan, type TeamUpdateRequest } from "../conversations/teams.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { readBot, readConversation } from "./bots.js";

const KEY_LIMIT = 256;
const applyKeys = new WeakMap<DatabaseSync, Map<string, Result<"bot.apply">>>();
const PERMISSION_RANK: Readonly<Record<PermissionMode, number>> = {
  "read-only": 0,
  guarded: 1,
  workspace: 2,
  full: 3,
};

export type ManagedMethod = "bot.create" | "bot.update" | "bot.delete" | "team.create" | "team.update" | "team.delete";

export interface AppliedBotChange {
  readonly method: ManagedMethod;
  readonly summary: string;
}

export function permissionRank(mode: PermissionMode | null | undefined): number {
  return PERMISSION_RANK[mode ?? "full"];
}

function callerBot(db: DatabaseSync, caller: Extract<Caller, { kind: "bot" }>): Bot {
  const bot = readBot(db, caller.botId);
  if (bot === null) throw new MethodError("forbidden", "the bot is not available");
  return bot;
}

export function requireFullBot(db: DatabaseSync, caller: Extract<Caller, { kind: "bot" }>): Bot {
  const bot = readBot(db, caller.botId);
  if (bot === null || (bot.permission ?? "full") !== "full") {
    throw new MethodError("forbidden", "only a full-permission bot can change bots and teams");
  }
  return bot;
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function rawHas(params: unknown, key: string): boolean {
  return typeof params === "object" && params !== null && Object.hasOwn(params, key);
}

export function guardBotCreate(
  db: DatabaseSync,
  caller: Extract<Caller, { kind: "bot" }>,
  params: Params<"bot.create">,
): void {
  const actor = callerBot(db, caller);
  const requested = params.permission ?? "full";
  if (permissionRank(requested) > permissionRank(actor.permission)) {
    throw new MethodError("forbidden", "a bot cannot create a bot with broader permissions than itself");
  }
}

export function guardBotUpdate(
  db: DatabaseSync,
  caller: Extract<Caller, { kind: "bot" }>,
  params: Params<"bot.update">,
): void {
  const actor = callerBot(db, caller);
  const target = readBot(db, params.id);
  if (target === null) throw new MethodError("not_found", `no bot ${params.id}`);
  if (rawHas(params, "orchestrator")) {
    throw new MethodError(
      "forbidden",
      target.id === actor.id ? "a bot cannot change its own orchestrator flag" : "a bot cannot change a bot's orchestrator flag",
    );
  }
  if (target.id === actor.id) {
    if (params.permission !== undefined && (params.permission ?? "full") !== (target.permission ?? "full")) {
      throw new MethodError("forbidden", "a bot cannot change its own permission mode");
    }
    if (params.allowlist !== undefined && !sameStrings(params.allowlist, target.allowlist)) {
      throw new MethodError("forbidden", "a bot cannot change its own allowlist");
    }
    if (params.chain !== undefined || params.tier !== undefined || params.effort !== undefined) {
      throw new MethodError("forbidden", "a bot cannot change its own model or account settings");
    }
    return;
  }
  if (permissionRank(target.permission) > permissionRank(actor.permission)) {
    throw new MethodError("forbidden", "a bot cannot modify a bot with broader permissions than itself");
  }
  if (params.permission !== undefined) {
    const next = params.permission ?? "full";
    if (permissionRank(next) > permissionRank(actor.permission)) {
      throw new MethodError("forbidden", "a bot cannot update a bot with broader permissions than itself");
    }
  }
}

function liveOrchestratorCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM bots WHERE archived_at IS NULL AND orchestrator = 1").get();
  return typeof row?.n === "number" ? row.n : 0;
}

export function guardBotDelete(
  db: DatabaseSync,
  caller: Extract<Caller, { kind: "bot" }>,
  params: Params<"bot.delete">,
): void {
  const actor = callerBot(db, caller);
  const target = readBot(db, params.id);
  if (target === null) throw new MethodError("not_found", `no bot ${params.id}`);
  if (target.id === actor.id) throw new MethodError("forbidden", "a bot cannot delete itself");
  if (permissionRank(target.permission) > permissionRank(actor.permission)) {
    throw new MethodError("forbidden", "a bot cannot delete a bot with broader permissions than itself");
  }
  if (target.orchestrator && liveOrchestratorCount(db) <= 1) {
    throw new MethodError("forbidden", "a bot cannot delete the last orchestrator bot");
  }
}

function guardRemovedMembers(
  db: DatabaseSync,
  actor: Bot,
  removed: readonly string[],
): void {
  for (const id of removed) {
    const bot = readBot(db, id);
    if (bot !== null && permissionRank(bot.permission) > permissionRank(actor.permission)) {
      throw new MethodError("forbidden", "a bot cannot remove a bot with broader permissions from a team");
    }
  }
}

export function guardTeamUpdate(
  db: DatabaseSync,
  caller: Extract<Caller, { kind: "bot" }>,
  params: TeamUpdateRequest,
  plan?: TeamUpdatePlan,
): void {
  const actor = callerBot(db, caller);
  guardRemovedMembers(db, actor, (plan ?? planTeamUpdate(db, params)).removed);
}

export function guardTeamDelete(
  db: DatabaseSync,
  caller: Extract<Caller, { kind: "bot" }>,
  params: Params<"team.delete">,
): void {
  callerBot(db, caller);
  const current = readConversation(db, params.id);
  if (current === null || current.kind !== "team") throw new MethodError("not_found", `no team ${params.id}`);
}

export function guardBotApply(
  db: DatabaseSync,
  caller: Extract<Caller, { kind: "bot" }>,
  changes: readonly BotApplyChange[],
): void {
  const actor = callerBot(db, caller);
  const seen = new Set<string>();
  for (const change of changes) {
    const key = `${change.method}:${change.id}`;
    if (seen.has(key)) throw new MethodError("invalid_params", "the batch lists the same change twice");
    seen.add(key);
  }
  const orchestratorTargets = new Set<string>();
  for (const change of changes) {
    if (change.method === "bot.delete") {
      const target = readBot(db, change.id);
      if (target === null) throw new MethodError("not_found", `no bot ${change.id}`);
      if (target.id === actor.id) throw new MethodError("forbidden", "a bot cannot delete itself");
      if (permissionRank(target.permission) > permissionRank(actor.permission)) {
        throw new MethodError("forbidden", "a bot cannot delete a bot with broader permissions than itself");
      }
      if (target.orchestrator) orchestratorTargets.add(target.id);
      continue;
    }
    if (change.method === "team.delete") {
      const current = readConversation(db, change.id);
      if (current === null || current.kind !== "team") throw new MethodError("not_found", `no team ${change.id}`);
      continue;
    }
    guardRemovedMembers(db, actor, planTeamUpdate(db, change).removed);
  }
  if (orchestratorTargets.size > 0 && liveOrchestratorCount(db) - orchestratorTargets.size < 1) {
    throw new MethodError("forbidden", "a bot cannot delete the last orchestrator bot");
  }
}

export function botLabel(db: DatabaseSync, id: string): string {
  const bot = readBot(db, id);
  return bot === null ? id : `${bot.name} (${id})`;
}

export function teamLabel(db: DatabaseSync, id: string): string {
  const row = db.prepare("SELECT title FROM conversations WHERE id = ? AND kind = 'team'").get(id);
  const title = row === undefined ? null : textOrNull(row, "title");
  return title === null || title.length === 0 ? id : `${title} (${id})`;
}

function addedMembers(plan: TeamUpdatePlan): string[] {
  const current = new Set((plan.current.members ?? []).map((member) => member.bot));
  return plan.memberIds.filter((id) => !current.has(id));
}

export function describeTeamUpdatePlan(db: DatabaseSync, plan: TeamUpdatePlan): string {
  const parts: string[] = [];
  if (!plan.sameTitle) parts.push(`title to ${plan.title ?? ""}`);
  if (!plan.sameOwner) parts.push(`coordinator to ${botLabel(db, plan.coordinator)}`);
  if (plan.removed.length > 0) parts.push(`remove ${plan.removed.map((id) => botLabel(db, id)).join(", ")}`);
  const added = addedMembers(plan);
  if (added.length > 0) parts.push(`add ${added.map((id) => botLabel(db, id)).join(", ")}`);
  const label = teamLabel(db, plan.current.id);
  return parts.length === 0 ? `update team ${label}` : `update team ${label}: ${parts.join(", ")}`;
}

function applyHeadline(change: BotApplyChange): string {
  switch (change.method) {
    case "bot.delete":
      return `delete bot ${change.id}`;
    case "team.delete":
      return `delete team ${change.id}`;
    case "team.update":
      return `update team ${change.id}`;
  }
}

function describeApplyChange(db: DatabaseSync, change: BotApplyChange): string {
  switch (change.method) {
    case "bot.delete":
      return `delete bot ${botLabel(db, change.id)}`;
    case "team.delete":
      return `delete team ${teamLabel(db, change.id)}`;
    case "team.update":
      return describeTeamUpdatePlan(db, planTeamUpdate(db, change));
  }
}

export function describeBotApply(
  db: DatabaseSync,
  changes: readonly BotApplyChange[],
): { readonly summary: string; readonly detail: string } {
  return {
    summary: `Bot changes (${String(changes.length)}): ${changes.map(applyHeadline).join(", ")}`,
    detail: changes.map((change, index) => `${String(index + 1)}. ${describeApplyChange(db, change)}`).join("\n"),
  };
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function botUpdateSummary(db: DatabaseSync, before: Bot | null, after: Bot): string | null {
  if (before === null) return null;
  const parts: string[] = [];
  if (before.name !== after.name) parts.push(`name to ${after.name}`);
  if (!sameJson(before.appearance, after.appearance)) parts.push("appearance");
  if (!sameJson(before.chain, after.chain) || (before.tier ?? null) !== (after.tier ?? null)) parts.push("model chain");
  if (before.effort !== after.effort) parts.push(`effort to ${after.effort ?? "default"}`);
  if ((before.permission ?? null) !== (after.permission ?? null)) parts.push(`permission to ${after.permission ?? "default"}`);
  if (!sameJson(before.allowlist, after.allowlist)) parts.push("allowlist");
  if (before.device !== after.device) parts.push(`device to ${after.device ?? "default"}`);
  if ((before.checkIn ?? null) !== (after.checkIn ?? null)) parts.push("check-in");
  if ((before.handoff ?? null) !== (after.handoff ?? null)) parts.push(`handoff to ${after.handoff ?? "default"}`);
  if ((before.handoffCountdown !== false) !== (after.handoffCountdown !== false)) parts.push("handoff countdown");
  if ((before.approvalMinutes ?? null) !== (after.approvalMinutes ?? null)) parts.push("approval window");
  if (parts.length === 0) return null;
  return `updated bot ${botLabel(db, after.id)}: ${parts.join(", ")}`;
}

export function teamUpdateSummary(
  db: DatabaseSync,
  before: Conversation | null,
  after: Conversation,
): string | null {
  if (before === null) return null;
  const parts: string[] = [];
  if (before.title !== after.title) parts.push(`title to ${after.title ?? ""}`);
  if (before.bot !== after.bot) parts.push(`coordinator to ${botLabel(db, after.bot)}`);
  const beforeMembers = (before.members ?? []).map((member) => member.bot);
  const afterMembers = (after.members ?? []).map((member) => member.bot);
  const removed = beforeMembers.filter((id) => !afterMembers.includes(id));
  const added = afterMembers.filter((id) => !beforeMembers.includes(id));
  if (removed.length > 0) parts.push(`removed ${removed.map((id) => botLabel(db, id)).join(", ")}`);
  if (added.length > 0) parts.push(`added ${added.map((id) => botLabel(db, id)).join(", ")}`);
  if (parts.length === 0) return null;
  return `updated team ${teamLabel(db, after.id)}: ${parts.join(", ")}`;
}

function actorName(db: DatabaseSync, botId: string): string {
  const row = db.prepare("SELECT name FROM bots WHERE id = ?").get(botId);
  const name = row === undefined ? "" : text(row, "name").trim();
  return name.length > 0 ? name : botId;
}

function noticeConversation(db: DatabaseSync, caller: Extract<Caller, { kind: "bot" }>): string | null {
  const row = db.prepare("SELECT kind, team_id FROM conversations WHERE id = ?").get(caller.conversationId);
  if (row !== undefined) {
    const kind = text(row, "kind");
    if (kind === "team") return caller.conversationId;
    if (kind !== "seat") return caller.conversationId;
    const teamId = textOrNull(row, "team_id");
    if (teamId !== null && db.prepare("SELECT 1 FROM conversations WHERE id = ? AND kind = 'team'").get(teamId) !== undefined) {
      return teamId;
    }
  }
  const main = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(caller.botId);
  return main === undefined ? null : text(main, "id");
}

export function recordBotChanges(
  services: Pick<Services, "db" | "hub" | "now">,
  caller: Extract<Caller, { kind: "bot" }>,
  changes: readonly AppliedBotChange[],
): void {
  if (changes.length === 0) return;
  const now = services.now().toISOString();
  const actor = `bot:${caller.botId}`;
  withTransaction(services.db, () => {
    for (const change of changes) {
      writeAudit(services.db, now, actor, change.method, change.summary);
    }
    const conversationId = noticeConversation(services.db, caller);
    if (conversationId === null) return;
    const name = actorName(services.db, caller.botId);
    const line =
      changes.length === 1
        ? `${name} ${changes[0]?.summary ?? ""}`
        : `${name} changed bots and teams: ${changes.map((change) => change.summary).join("; ")}`;
    const id = randomUUID();
    insertMessage(services.db, {
      id,
      conversationId,
      kind: "event",
      authorBotId: caller.botId,
      turnId: null,
      text: line,
      data: {
        type: "bot-change",
        actor: caller.botId,
        changes: changes.map((change) => ({ method: change.method, summary: change.summary })),
      },
      createdAt: now,
      unread: false,
    });
    appendEvent(services.db, { type: "message", ref: id, createdAt: now });
  });
  services.hub.flush();
}

export function botApplyResult(db: DatabaseSync, key: string): Result<"bot.apply"> | null {
  return applyKeys.get(db)?.get(key) ?? null;
}

export function rememberBotApply(db: DatabaseSync, key: string, result: Result<"bot.apply">): void {
  let keys = applyKeys.get(db);
  if (keys === undefined) {
    keys = new Map<string, Result<"bot.apply">>();
    applyKeys.set(db, keys);
  }
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, result);
}
