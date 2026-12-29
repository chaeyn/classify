import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  APPROVAL_MINUTES_DEFAULT,
  appearance,
  chain,
  allowlist,
  chainEntry,
  parse,
  type Bot,
  TASK_TIERS,
  HANDOFF_MODES,
  nullable,
  permissionMode,
  type HandoffMode,
  type ChainEntry,
  type Conversation,
  type Params,
  type Schema,
  type TaskTierName,
  type TeamMember,
  type TeamSeat,
} from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, json, jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { rememberChatModel } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";

const KEY_LIMIT = 256;
const botKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const settingsKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const deleteKeys = new WeakMap<DatabaseSync, Map<string, string>>();

const BOT_COLUMNS =
  "id, name, appearance, orchestrator, fallback_chain, effort, permission_mode, allowlist, device_pin, created_at, check_in_minutes, model_tier, handoff, handoff_countdown, approval_minutes, built_in";

const NEWEST_SHOWN = `FROM messages WHERE conversation_id = conversations.id AND kind != 'step' AND replaced_by IS NULL
  ORDER BY seq DESC LIMIT 1`;

const CONVERSATION_COLUMNS = `id, bot_id, kind, title, model_override, effort, permission_mode,
  read_through_seq, unread_count, team_id, reply_suggest,
  (SELECT coalesce(max(seq), 0) FROM messages WHERE conversation_id = conversations.id) AS last_seq,
  (SELECT created_at ${NEWEST_SHOWN}) AS last_at,
  (SELECT substr(coalesce(
    nullif(text, ''),
    (SELECT trim(json_extract(value, '$.comment')) FROM json_each(data, '$.comments') WHERE trim(coalesce(json_extract(value, '$.comment'), '')) <> '' LIMIT 1),
    (SELECT trim(json_extract(value, '$.quote')) FROM json_each(data, '$.comments') WHERE trim(coalesce(json_extract(value, '$.quote'), '')) <> '' LIMIT 1),
    json_extract(data, '$.attachments[0].name'),
    ''
  ), 1, 1000) ${NEWEST_SHOWN}) AS preview`;

const PREVIEW_LIMIT = 200;

export function listBots(db: DatabaseSync): { bots: Bot[]; conversations: Conversation[] } {
  const bots = db
    .prepare(`SELECT ${BOT_COLUMNS} FROM bots WHERE archived_at IS NULL ORDER BY created_at, id`)
    .all()
    .map((row) => toBot(row));
  const rows = db
    .prepare(
      `SELECT ${CONVERSATION_COLUMNS} FROM conversations
       WHERE bot_id IN (SELECT id FROM bots WHERE archived_at IS NULL) AND kind NOT IN ('quick', 'seat')
       ORDER BY created_at, id`,
    )
    .all();
  const members = teamMembers(db);
  const seats = teamSeats(db);
  const conversations = rows.map((row) => toConversation(row, members.get(text(row, "id")), seats.get(text(row, "id"))));
  return { bots, conversations };
}

export function readBot(db: DatabaseSync, id: string): Bot | null {
  const row = db.prepare(`SELECT ${BOT_COLUMNS} FROM bots WHERE id = ? AND archived_at IS NULL`).get(id);
  return row === undefined ? null : toBot(row);
}

export function readConversation(db: DatabaseSync, id: string): Conversation | null {
  const row = db.prepare(`SELECT ${CONVERSATION_COLUMNS} FROM conversations WHERE id = ?`).get(id);
  if (row === undefined) return null;
  const team = text(row, "kind") === "team";
  const members = team ? teamMembers(db, id).get(id) : undefined;
  const seats = team ? teamSeats(db, id).get(id) : undefined;
  return toConversation(row, members, seats);
}

export function createBot(db: DatabaseSync, params: Params<"bot.create">, now: string): Bot {
  return withTransaction(db, () => {
    const existing = db.prepare("SELECT archived_at FROM bots WHERE id = ?").get(params.id);
    if (existing !== undefined) {
      const bot = readBot(db, params.id);
      if (bot === null) throw new MethodError("conflict", `bot ${params.id} was deleted`);
      return bot;
    }
    if (params.device !== undefined && params.device !== null) assertDevice(db, params.device);
    const placed = placeBot(params.chain, params.tier);
    for (const entry of placed.chain) {
      if (entry.account !== undefined) assertAccount(db, entry.account);
    }

    db.prepare(
      `INSERT INTO bots (
        id, name, appearance, fallback_chain, effort, permission_mode, allowlist, device_pin, created_at, model_tier
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      params.id,
      params.name,
      JSON.stringify(params.appearance ?? {}),
      JSON.stringify(placed.chain),
      params.effort ?? null,
      "full",
      "[]",
      params.device ?? null,
      now,
      placed.tier,
    );
    const conversationId = params.conversation ?? randomUUID();
    if (db.prepare("SELECT 1 FROM conversations WHERE id = ?").get(conversationId) !== undefined) {
      throw new MethodError("conflict", `conversation ${conversationId} already exists`);
    }
    db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, 'main', ?)").run(
      conversationId,
      params.id,
      now,
    );
    appendEvent(db, { type: "bot", ref: params.id, createdAt: now });
    appendEvent(db, { type: "conversation", ref: conversationId, createdAt: now });
    const bot = readBot(db, params.id);
    if (bot === null) throw new Error("bot insert did not return a row");
    return bot;
  });
}

export function deletedWithKey(db: DatabaseSync, key: string, id: string): boolean {
  return deleteKeys.get(db)?.get(key) === id;
}

export function deleteBot(db: DatabaseSync, id: string, now: string, key?: string): string[] {
  if (key !== undefined && deletedWithKey(db, key, id)) return [];
  let droppedTeams: string[] = [];
  withTransaction(db, () => {
    const existing = db.prepare("SELECT id FROM bots WHERE id = ? AND archived_at IS NULL").get(id);
    if (existing === undefined) throw new MethodError("not_found", `no bot ${id}`);
    const ownedRows = db.prepare("SELECT id, kind FROM conversations WHERE bot_id = ?").all(id);
    const owned = ownedRows.map((row) => text(row, "id"));
    const ownedTeams = ownedRows.filter((row) => text(row, "kind") === "team").map((row) => text(row, "id"));
    db.prepare("UPDATE messages SET author_bot_id = NULL WHERE author_bot_id = ?").run(id);
    db.prepare("DELETE FROM team_members WHERE bot_id = ?").run(id);
    const depleted = db
      .prepare(
        `SELECT conversations.id AS id
         FROM conversations
         LEFT JOIN team_members ON team_members.conversation_id = conversations.id
         WHERE conversations.kind = 'team' AND conversations.bot_id != ?
         GROUP BY conversations.id
         HAVING count(team_members.bot_id) < 2`,
      )
      .all(id)
      .map((row) => text(row, "id"));
    const conversations = [...owned];
    for (const conversationId of depleted) {
      if (!conversations.includes(conversationId)) conversations.push(conversationId);
    }
    if (conversations.length > 0) {
      const marks = conversations.map(() => "?").join(", ");
      const childSeats = db
        .prepare(`SELECT id FROM conversations WHERE kind = 'seat' AND team_id IN (${marks})`)
        .all(...conversations)
        .map((row) => text(row, "id"));
      for (const seatId of childSeats) {
        if (!conversations.includes(seatId)) conversations.push(seatId);
      }
    }
    droppedTeams = [...new Set([...ownedTeams, ...depleted])];
    db.prepare("DELETE FROM workers WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM wakes WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM soul_changes WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM souls WHERE bot_id = ?").run(id);
    if (conversations.length > 0) {
      const marks = conversations.map(() => "?").join(", ");
      db.prepare(`DELETE FROM workers WHERE conversation_id IN (${marks})`).run(...conversations);
      db.prepare(`DELETE FROM wakes WHERE conversation_id IN (${marks})`).run(...conversations);
      db.prepare(`UPDATE workers SET transcript_conversation_id = NULL WHERE transcript_conversation_id IN (${marks})`).run(
        ...conversations,
      );
      db.prepare(
        `UPDATE workers SET turn_id = NULL WHERE turn_id IN (SELECT id FROM turns WHERE conversation_id IN (${marks}))`,
      ).run(...conversations);
      db.prepare(`UPDATE messages SET replaced_by = NULL WHERE conversation_id IN (${marks})`).run(...conversations);
      db.prepare(
        `UPDATE messages SET replaced_by = NULL WHERE replaced_by IN (SELECT id FROM messages WHERE conversation_id IN (${marks}))`,
      ).run(...conversations);
      db.prepare(`DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN (${marks}))`).run(
        ...conversations,
      );
      db.prepare(`DELETE FROM team_route_log WHERE conversation_id IN (${marks})`).run(...conversations);
      db.prepare(`DELETE FROM messages WHERE conversation_id IN (${marks})`).run(...conversations);
      db.prepare(`DELETE FROM turns WHERE conversation_id IN (${marks})`).run(...conversations);
      db.prepare(`DELETE FROM approvals WHERE conversation_id IN (${marks}) OR bot_id = ?`).run(...conversations, id);
      db.prepare(`UPDATE media SET conversation_id = NULL WHERE conversation_id IN (${marks})`).run(...conversations);
      db.prepare(`DELETE FROM team_members WHERE conversation_id IN (${marks})`).run(...conversations);
      const seats = db
        .prepare(`SELECT id FROM conversations WHERE kind = 'seat' AND id IN (${marks})`)
        .all(...conversations)
        .map((row) => text(row, "id"));
      const seatSet = new Set(seats);
      if (seats.length > 0) {
        const seatMarks = seats.map(() => "?").join(", ");
        db.prepare(`DELETE FROM conversations WHERE id IN (${seatMarks})`).run(...seats);
      }
      const rest = conversations.filter((conversationId) => !seatSet.has(conversationId));
      if (rest.length > 0) {
        const restMarks = rest.map(() => "?").join(", ");
        db.prepare(`DELETE FROM conversations WHERE id IN (${restMarks})`).run(...rest);
      }
    }
    db.prepare("DELETE FROM approvals WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM routines WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM hooks WHERE bot_id = ?").run(id);
    const hidden = db.prepare("DELETE FROM client_prefs_hidden WHERE bot_id = ?").run(id);
    if (Number(hidden.changes) > 0) appendEvent(db, { type: "prefs", ref: "hidden", createdAt: now });
    db.prepare("UPDATE bots SET archived_at = ? WHERE id = ?").run(now, id);
    appendEvent(db, { type: "bot", ref: id, createdAt: now });
  });
  if (key !== undefined) remember(deleteKeys, db, key, id);
  return droppedTeams;
}

export function updateBot(db: DatabaseSync, params: Params<"bot.update">, now: string): Bot {
  const remembered = botKeys.get(db)?.get(params.key);
  if (remembered !== undefined) {
    const bot = readBot(db, remembered);
    if (bot === null) throw new MethodError("not_found", `no bot ${remembered}`);
    return bot;
  }
  const bot = withTransaction(db, () => {
    const current = readBot(db, params.id);
    if (current === null) throw new MethodError("not_found", `no bot ${params.id}`);
    const placed = placeUpdate(current.chain, current.tier ?? null, params.chain, params.tier);
    if (params.chain !== undefined || (params.tier !== undefined && params.tier !== null)) {
      if (hasDuplicate(placed.chain)) {
        throw new MethodError("invalid_params", "the chain lists the same account and model twice");
      }
      for (const entry of placed.chain) {
        if (entry.account !== undefined) assertAccount(db, entry.account);
      }
    }
    const nextDevice = params.device === undefined ? current.device : params.device;
    if (nextDevice !== null) assertDevice(db, nextDevice);
    const next: Bot = {
      id: current.id,
      name: params.name ?? current.name,
      appearance: params.appearance === undefined ? current.appearance : { ...current.appearance, ...params.appearance },
      orchestrator: current.orchestrator,
      chain: placed.chain,
      effort: params.effort === undefined ? current.effort : params.effort,
      permission: "full",
      allowlist: current.allowlist,
      device: nextDevice,
      createdAt: current.createdAt,
      checkIn: params.checkIn === undefined ? current.checkIn ?? null : params.checkIn,
      ...(placed.tier === null ? {} : { tier: placed.tier }),
      ...handoffField(params.handoff === undefined ? current.handoff ?? null : params.handoff),
      ...countdownField(params.handoffCountdown === undefined ? current.handoffCountdown !== false : params.handoffCountdown),
      ...approvalField(params.approvalMinutes === undefined ? current.approvalMinutes ?? null : params.approvalMinutes),
    };
    if (!sameBot(current, next)) {
      db.prepare(
        `UPDATE bots
         SET name = ?, appearance = ?, fallback_chain = ?, effort = ?, permission_mode = ?, allowlist = ?, device_pin = ?, model_tier = ?,
             handoff = ?, handoff_countdown = ?, approval_minutes = ?
         WHERE id = ?`,
      ).run(
        next.name,
        JSON.stringify(next.appearance),
        JSON.stringify(next.chain),
        next.effort,
        next.permission,
        JSON.stringify(next.allowlist),
        next.device,
        placed.tier,
        next.handoff ?? null,
        next.handoffCountdown === false ? 0 : null,
        next.approvalMinutes ?? null,
        current.id,
      );
      if ((current.checkIn ?? null) !== next.checkIn) writeCheckIn(db, current.id, next.checkIn ?? null, now);
      appendEvent(db, { type: "bot", ref: current.id, createdAt: now });
    }
    const stored = readBot(db, current.id);
    if (stored === null) throw new Error("bot update did not return a row");
    return stored;
  });
  remember(botKeys, db, params.key, bot.id);
  return bot;
}

export function updateConversationSettings(
  db: DatabaseSync,
  params: Params<"conversation.settings">,
  now: string,
): Conversation {
  const remembered = settingsKeys.get(db)?.get(params.key);
  if (remembered !== undefined) {
    const conversation = readConversation(db, remembered);
    if (conversation === null) throw new MethodError("not_found", `no conversation ${remembered}`);
    return conversation;
  }
  const conversation = withTransaction(db, () => {
    const current = readConversation(db, params.conversation);
    if (current === null) throw new MethodError("not_found", `no conversation ${params.conversation}`);
    const model = params.model === undefined ? current.model : params.model;
    if (model !== null && model.account !== undefined) assertAccount(db, model.account);
    const effort = params.effort === undefined ? current.effort : params.effort;
    const replySuggestOff =
      params.replySuggest === undefined ? current.replySuggest === false : params.replySuggest === false;
    const same =
      sameJson(current.model, model) &&
      current.effort === effort &&
      (current.replySuggest === false) === replySuggestOff;
    if (!same) {
      db.prepare("UPDATE conversations SET model_override = ?, effort = ?, reply_suggest = ? WHERE id = ?").run(
        model === null ? null : JSON.stringify(model),
        effort,
        replySuggestOff ? 0 : null,
        current.id,
      );
      appendEvent(db, { type: "conversation", ref: current.id, createdAt: now });
    }
    if (params.model !== undefined && params.model !== null && !sameJson(current.model, params.model)) {
      rememberChatModel(db, params.model, now);
    }
    const stored = readConversation(db, current.id);
    if (stored === null) throw new Error("conversation update did not return a row");
    return stored;
  });
  remember(settingsKeys, db, params.key, conversation.id);
  return conversation;
}

function writeCheckIn(db: DatabaseSync, botId: string, minutes: number | null, now: string): void {
  const nextAt = minutes === null ? null : new Date(Date.parse(now) + minutes * 60_000).toISOString();
  db.prepare("UPDATE bots SET check_in_minutes = ?, check_in_next_at = ? WHERE id = ?").run(minutes, nextAt, botId);
}

function assertDevice(db: DatabaseSync, id: string): void {
  const row = db.prepare("SELECT 1 FROM devices WHERE id = ? AND revoked_at IS NULL").get(id);
  if (row === undefined) throw new MethodError("not_found", `no device ${id}`);
}

export function assertAccount(db: DatabaseSync, id: string): void {
  const row = db.prepare("SELECT 1 FROM accounts WHERE id = ?").get(id);
  if (row === undefined) throw new MethodError("not_found", `no account ${id}`);
}

function toBot(row: Row): Bot {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    appearance: stored(appearance, json(row, "appearance"), "appearance"),
    orchestrator: int(row, "orchestrator") === 1,
    chain: stored(chain, json(row, "fallback_chain"), "fallback_chain"),
    effort: textOrNull(row, "effort"),
    permission: stored(nullable(permissionMode), textOrNull(row, "permission_mode"), "permission_mode"),
    allowlist: stored(allowlist, json(row, "allowlist"), "allowlist"),
    device: textOrNull(row, "device_pin"),
    createdAt: text(row, "created_at"),
    ...builtInField(textOrNull(row, "built_in")),
    checkIn: intOrNull(row, "check_in_minutes"),
    ...tierField(textOrNull(row, "model_tier")),
    ...handoffField(textOrNull(row, "handoff")),
    ...countdownField(intOrNull(row, "handoff_countdown") !== 0),
    ...approvalField(intOrNull(row, "approval_minutes")),
  };
}

function builtInField(value: string | null): { builtIn: "designer" } | Record<string, never> {
  if (value === null) return {};
  if (value !== "designer") throw new Error("stored built_in does not match the protocol");
  return { builtIn: value };
}

function approvalField(minutes: number | null): { approvalMinutes: number } | Record<string, never> {
  return minutes === null || minutes === APPROVAL_MINUTES_DEFAULT ? {} : { approvalMinutes: minutes };
}

function countdownField(on: boolean): { handoffCountdown: false } | Record<string, never> {
  return on ? {} : { handoffCountdown: false };
}

function handoffField(value: string | null): { handoff: HandoffMode } | Record<string, never> {
  if (value === null) return {};
  if ((HANDOFF_MODES as readonly string[]).includes(value)) return { handoff: value as HandoffMode };
  throw new Error("stored handoff does not match the protocol");
}

const TEAM_MEMBER_SQL = `SELECT team_members.conversation_id AS conversation_id, team_members.bot_id AS bot_id, team_members.role AS role
  FROM team_members
  JOIN bots ON bots.id = team_members.bot_id
  WHERE bots.archived_at IS NULL AND bots.built_in IS NULL`;

function teamMembers(db: DatabaseSync, conversationId?: string): Map<string, TeamMember[]> {
  const byRole = "CASE team_members.role WHEN 'leader' THEN 0 ELSE 1 END, team_members.bot_id";
  const rows =
    conversationId === undefined
      ? db.prepare(`${TEAM_MEMBER_SQL} ORDER BY team_members.conversation_id, ${byRole}`).all()
      : db.prepare(`${TEAM_MEMBER_SQL} AND team_members.conversation_id = ? ORDER BY ${byRole}`).all(conversationId);
  const members = new Map<string, TeamMember[]>();
  for (const row of rows) {
    const id = text(row, "conversation_id");
    const role = text(row, "role");
    if (role !== "leader" && role !== "member") throw new Error(`unknown team role ${role}`);
    const list = members.get(id) ?? [];
    list.push({ bot: text(row, "bot_id"), role });
    members.set(id, list);
  }
  return members;
}

const TEAM_SEAT_SQL = `SELECT conversations.team_id AS team_id, conversations.bot_id AS bot_id, conversations.id AS id,
    conversations.model_override AS model_override, conversations.effort AS effort
  FROM conversations
  JOIN bots ON bots.id = conversations.bot_id
  WHERE conversations.kind = 'seat' AND bots.archived_at IS NULL AND bots.built_in IS NULL`;

function teamSeats(db: DatabaseSync, conversationId?: string): Map<string, TeamSeat[]> {
  const rows =
    conversationId === undefined
      ? db.prepare(`${TEAM_SEAT_SQL} ORDER BY conversations.team_id, conversations.bot_id`).all()
      : db.prepare(`${TEAM_SEAT_SQL} AND conversations.team_id = ? ORDER BY conversations.bot_id`).all(conversationId);
  const seats = new Map<string, TeamSeat[]>();
  for (const row of rows) {
    const team = text(row, "team_id");
    const model = modelOverride(row);
    const effort = textOrNull(row, "effort");
    const list = seats.get(team) ?? [];
    list.push({
      bot: text(row, "bot_id"),
      conversation: text(row, "id"),
      ...(model === null ? {} : { model }),
      ...(effort === null ? {} : { effort }),
    });
    seats.set(team, list);
  }
  return seats;
}

function toConversation(row: Row, members: readonly TeamMember[] | undefined, seats?: readonly TeamSeat[]): Conversation {
  const kind = text(row, "kind");
  if (kind !== "main" && kind !== "briefing" && kind !== "team" && kind !== "worker" && kind !== "quick" && kind !== "seat") {
    throw new Error(`unknown conversation kind ${kind}`);
  }
  const conversation: Conversation = {
    id: text(row, "id"),
    bot: text(row, "bot_id"),
    kind,
    title: textOrNull(row, "title"),
    model: modelOverride(row),
    effort: textOrNull(row, "effort"),
    permission: "full",
    lastSeq: int(row, "last_seq"),
    readSeq: int(row, "read_through_seq"),
    unread: int(row, "unread_count"),
    lastAt: textOrNull(row, "last_at"),
    preview: previewOf(textOrNull(row, "preview")),
    ...(intOrNull(row, "reply_suggest") === 0 ? { replySuggest: false as const } : {}),
  };
  if (kind === "seat") {
    const team = textOrNull(row, "team_id");
    return team === null ? conversation : { ...conversation, team };
  }
  if (kind !== "team") return conversation;
  return { ...conversation, members: members ?? [], seats: [...(seats ?? [])] };
}

function modelOverride(row: Row): ChainEntry | null {
  const model = jsonOrNull(row, "model_override");
  return model === null ? null : stored(chainEntry, model, "model_override");
}

function previewOf(value: string | null): string | null {
  if (value === null) return null;
  const line = value.split("\n").find((part) => part.trim().length > 0)?.trim() ?? "";
  return line.length <= PREVIEW_LIMIT ? line : `${line.slice(0, PREVIEW_LIMIT - 1)}…`;
}

function hasDuplicate(entries: readonly ChainEntry[]): boolean {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = `${entry.account ?? ""}\n${entry.model}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

function sameBot(current: Bot, next: Bot): boolean {
  return (
    current.name === next.name &&
    sameJson(current.appearance, next.appearance) &&
    sameJson(current.chain, next.chain) &&
    current.effort === next.effort &&
    current.permission === next.permission &&
    sameJson(current.allowlist, next.allowlist) &&
    current.device === next.device &&
    (current.checkIn ?? null) === (next.checkIn ?? null) &&
    (current.tier ?? null) === (next.tier ?? null) &&
    (current.handoff ?? null) === (next.handoff ?? null) &&
    (current.handoffCountdown !== false) === (next.handoffCountdown !== false) &&
    (current.approvalMinutes ?? null) === (next.approvalMinutes ?? null)
  );
}

function placeBot(
  chain: readonly ChainEntry[] | undefined,
  tier: TaskTierName | null | undefined,
): { readonly chain: ChainEntry[]; readonly tier: TaskTierName | null } {
  if (tier !== undefined && tier !== null && (chain === undefined || chain.length === 0)) return { chain: [], tier };
  if (chain !== undefined && chain.length > 0) return { chain: [...chain], tier: null };
  return { chain: chain === undefined ? [] : [...chain], tier: null };
}

function placeUpdate(
  currentChain: readonly ChainEntry[],
  currentTier: TaskTierName | null,
  chain: readonly ChainEntry[] | undefined,
  tier: TaskTierName | null | undefined,
): { readonly chain: ChainEntry[]; readonly tier: TaskTierName | null } {
  let nextChain = chain === undefined ? [...currentChain] : [...chain];
  let nextTier: TaskTierName | null = tier === undefined ? currentTier : tier;
  if (tier !== undefined && tier !== null && chain === undefined) nextChain = [];
  if (chain !== undefined && (chain.length > 0 || tier === undefined)) nextTier = null;
  return { chain: nextChain, tier: nextTier };
}

function tierField(value: string | null): { tier: TaskTierName } | Record<string, never> {
  if (value === null) return {};
  if ((TASK_TIERS as readonly string[]).includes(value)) return { tier: value as TaskTierName };
  throw new Error("stored model_tier does not match the protocol");
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function remember(map: WeakMap<DatabaseSync, Map<string, string>>, db: DatabaseSync, key: string, id: string): void {
  const keys = map.get(db) ?? new Map<string, string>();
  if (!map.has(db)) map.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, id);
}

function intOrNull(row: Row, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  return int(row, key);
}

function stored<T>(schema: Schema<T>, value: unknown, column: string): T {
  const parsed = parse(schema, value);
  if (!parsed.ok) throw new Error(`stored ${column} does not match the protocol`);
  return parsed.value;
}
