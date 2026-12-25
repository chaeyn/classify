import type { DatabaseSync } from "node:sqlite";
import { text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";

export interface InspectScope {
  readonly all: boolean;
  readonly conversationIds: ReadonlySet<string>;
  readonly botIds: ReadonlySet<string>;
  readonly teamIds: ReadonlySet<string>;
  readonly workerIds: ReadonlySet<string>;
  readonly logIds: ReadonlySet<string> | null;
}

const BOT_SCOPE_MESSAGE = "a bot can inspect only its own conversations and its team's conversations";
const WORKER_SCOPE_MESSAGE = "a Worker can inspect only its own Worker row";
const WORKER_OTHER_MESSAGE = "a bot can inspect only its own workers and its team's workers";

export function inspectScope(db: DatabaseSync, caller: Caller): InspectScope {
  if (caller.kind !== "bot") {
    return {
      all: true,
      conversationIds: new Set(),
      botIds: new Set(),
      teamIds: new Set(),
      workerIds: new Set(),
      logIds: null,
    };
  }
  if (caller.workerId !== undefined) {
    const teamId = conversationTeamId(db, caller.conversationId);
    return {
      all: false,
      conversationIds: new Set([caller.conversationId]),
      botIds: new Set([caller.botId]),
      teamIds: new Set(teamId === null ? [] : [teamId]),
      workerIds: new Set([caller.workerId]),
      logIds: new Set([caller.conversationId, caller.workerId]),
    };
  }
  const conversationIds = new Set<string>();
  for (const row of db.prepare("SELECT id FROM conversations WHERE bot_id = ?").all(caller.botId)) {
    conversationIds.add(text(row, "id"));
  }
  const teamIds = new Set<string>();
  const leaderTeams: string[] = [];
  const teamRows = db
    .prepare(
      `SELECT team_members.conversation_id AS team_id, team_members.role AS role
       FROM team_members
       JOIN conversations ON conversations.id = team_members.conversation_id AND conversations.kind = 'team'
       WHERE team_members.bot_id = ?`,
    )
    .all(caller.botId);
  for (const row of teamRows) {
    const teamId = text(row, "team_id");
    teamIds.add(teamId);
    conversationIds.add(teamId);
    if (text(row, "role") === "leader") leaderTeams.push(teamId);
  }
  const botIds = new Set<string>([caller.botId]);
  for (const teamId of leaderTeams) {
    for (const row of db.prepare("SELECT bot_id FROM team_members WHERE conversation_id = ?").all(teamId)) {
      botIds.add(text(row, "bot_id"));
    }
    for (const row of db.prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ?").all(teamId)) {
      conversationIds.add(text(row, "id"));
    }
  }
  const workerIds = new Set<string>();
  for (const row of db.prepare("SELECT id, bot_id, conversation_id FROM workers").all()) {
    if (text(row, "bot_id") === caller.botId || conversationIds.has(text(row, "conversation_id"))) {
      workerIds.add(text(row, "id"));
    }
  }
  const logIds = new Set<string>([...conversationIds, ...teamIds, ...workerIds, caller.botId]);
  return { all: false, conversationIds, botIds, teamIds, workerIds, logIds };
}

export function requireInspectConversation(db: DatabaseSync, scope: InspectScope, conversationId: string): void {
  if (scope.all) {
    if (db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(conversationId) === undefined) {
      throw new MethodError("not_found", `no conversation ${conversationId}`);
    }
    return;
  }
  if (!scope.conversationIds.has(conversationId)) throw new MethodError("forbidden", BOT_SCOPE_MESSAGE);
}

export function requireInspectTeam(db: DatabaseSync, scope: InspectScope, teamId: string): void {
  const row = db.prepare("SELECT 1 FROM conversations WHERE id = ? AND kind = 'team'").get(teamId);
  if (row === undefined) throw new MethodError("not_found", `no team ${teamId}`);
  if (scope.all || scope.teamIds.has(teamId)) return;
  throw new MethodError("forbidden", "You are not a member of this team.");
}

export function requireInspectBot(db: DatabaseSync, scope: InspectScope, botId: string): void {
  if (scope.all) {
    if (db.prepare("SELECT 1 FROM bots WHERE id = ?").get(botId) === undefined) {
      throw new MethodError("not_found", `no bot ${botId}`);
    }
    return;
  }
  if (!scope.botIds.has(botId)) throw new MethodError("forbidden", BOT_SCOPE_MESSAGE);
}

export function requireInspectWorker(scope: InspectScope, caller: Caller, workerId: string): void {
  if (scope.all) return;
  if (scope.workerIds.has(workerId)) return;
  if (caller.kind === "bot" && caller.workerId !== undefined) throw new MethodError("forbidden", WORKER_SCOPE_MESSAGE);
  throw new MethodError("forbidden", WORKER_OTHER_MESSAGE);
}

function conversationTeamId(db: DatabaseSync, conversationId: string): string | null {
  const row = db.prepare("SELECT team_id FROM conversations WHERE id = ?").get(conversationId);
  return row === undefined ? null : textOrNull(row, "team_id");
}
