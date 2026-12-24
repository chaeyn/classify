import type { DatabaseSync } from "node:sqlite";
import { array, id, parse, TEAM_MEMBER_LIMIT, type BotAppearance, type BotTeam, type ClientPrefs, type Params } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, json, text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";

const KEY_LIMIT = 256;
const prefsKeys = new WeakMap<DatabaseSync, Map<string, true>>();
const memberIds = array(id, { min: 2, max: TEAM_MEMBER_LIMIT });
const APPEARANCE_REF = "appearance:";

type PrefsRef =
  | { readonly change: "pins" }
  | { readonly change: "hidden" }
  | { readonly change: "groups" }
  | { readonly change: "appearance"; readonly bot: string };

export function readPrefs(db: DatabaseSync): ClientPrefs {
  return {
    pins: readPins(db),
    hidden: readHidden(db),
    teams: readTeams(db),
    groups: readTeams(db),
    appearance: readAppearances(db),
  };
}

export function readPins(db: DatabaseSync): string[] {
  return readIds(db, "client_prefs_pins");
}

export function readHidden(db: DatabaseSync): string[] {
  return readIds(db, "client_prefs_hidden");
}

export function isBotHidden(db: DatabaseSync, botId: string): boolean {
  return db.prepare("SELECT 1 FROM client_prefs_hidden WHERE bot_id = ?").get(botId) !== undefined;
}

function readIds(db: DatabaseSync, table: "client_prefs_pins" | "client_prefs_hidden"): string[] {
  return db
    .prepare(`SELECT bot_id FROM ${table} ORDER BY ord`)
    .all()
    .map((row) => text(row, "bot_id"));
}

export function readTeams(db: DatabaseSync): BotTeam[] {
  return db
    .prepare("SELECT * FROM client_prefs_groups ORDER BY ord")
    .all()
    .map((row) => {
      const members = parse(memberIds, json(row, "member_ids"));
      return {
        id: text(row, "id"),
        name: text(row, "name"),
        coordinatorId: text(row, "coordinator_id"),
        memberIds: members.ok ? members.value : [],
        sessionKey: text(row, "session_key"),
        createdAt: int(row, "created_at"),
        updatedAt: int(row, "updated_at"),
      };
    });
}

export function readAppearance(db: DatabaseSync, bot: string): BotAppearance {
  const row = db.prepare("SELECT * FROM client_prefs_appearance WHERE bot_id = ?").get(bot);
  if (row === undefined) return { bot };
  const avatarId = textOrNull(row, "avatar_id");
  const colorSlot = row["color_slot"];
  const displayName = textOrNull(row, "display_name");
  return {
    bot,
    ...(avatarId === null ? {} : { avatarId }),
    ...(typeof colorSlot === "number" ? { colorSlot } : {}),
    ...(displayName === null ? {} : { displayName }),
  };
}

function readAppearances(db: DatabaseSync): BotAppearance[] {
  return db
    .prepare("SELECT bot_id FROM client_prefs_appearance ORDER BY bot_id")
    .all()
    .map((row) => readAppearance(db, text(row, "bot_id")));
}

export function setPins(db: DatabaseSync, params: Params<"prefs.pins.set">, now: string): { pins: readonly string[] } {
  if (seen(db, params.key)) return { pins: readPins(db) };
  assertUnique(params.pins, "pin");
  const pins = withTransaction(db, () => {
    const nextPins = [...params.pins];
    const currentPins = readPins(db);
    const currentHidden = readHidden(db);
    const nextHidden = currentHidden.filter((bot) => !nextPins.includes(bot));
    const pinsChanged = !same(currentPins, nextPins);
    const hiddenChanged = !same(currentHidden, nextHidden);
    if (!pinsChanged && !hiddenChanged) return nextPins;
    if (pinsChanged) writeIds(db, "client_prefs_pins", nextPins);
    if (hiddenChanged) writeIds(db, "client_prefs_hidden", nextHidden);
    if (pinsChanged) appendEvent(db, { type: "prefs", ref: "pins", createdAt: now });
    if (hiddenChanged) appendEvent(db, { type: "prefs", ref: "hidden", createdAt: now });
    return readPins(db);
  });
  remember(db, params.key);
  return { pins };
}

export function setHidden(db: DatabaseSync, params: Params<"prefs.hidden.set">, now: string): { hidden: readonly string[] } {
  if (seen(db, params.key)) return { hidden: readHidden(db) };
  assertUnique(params.hidden, "hidden");
  const hidden = withTransaction(db, () => {
    const nextHidden = [...params.hidden];
    const currentHidden = readHidden(db);
    const currentPins = readPins(db);
    const nextPins = currentPins.filter((bot) => !nextHidden.includes(bot));
    const hiddenChanged = !same(currentHidden, nextHidden);
    const pinsChanged = !same(currentPins, nextPins);
    if (!hiddenChanged && !pinsChanged) return nextHidden;
    if (hiddenChanged) writeIds(db, "client_prefs_hidden", nextHidden);
    if (pinsChanged) writeIds(db, "client_prefs_pins", nextPins);
    if (hiddenChanged) appendEvent(db, { type: "prefs", ref: "hidden", createdAt: now });
    if (pinsChanged) appendEvent(db, { type: "prefs", ref: "pins", createdAt: now });
    return readHidden(db);
  });
  remember(db, params.key);
  return { hidden };
}

function writeIds(db: DatabaseSync, table: "client_prefs_pins" | "client_prefs_hidden", ids: readonly string[]): void {
  db.prepare(`DELETE FROM ${table}`).run();
  const insert = db.prepare(`INSERT INTO ${table} (bot_id, ord) VALUES (?, ?)`);
  ids.forEach((bot, index) => insert.run(bot, index));
}

export function setGroups(db: DatabaseSync, params: Params<"prefs.groups.set">, now: string): { groups: readonly BotTeam[] } {
  return { groups: setTeams(db, { teams: params.groups, key: params.key }, now).teams };
}

export function setTeams(db: DatabaseSync, params: Params<"prefs.teams.set">, now: string): { teams: readonly BotTeam[] } {
  if (seen(db, params.key)) return { teams: readTeams(db) };
  assertUnique(
    params.teams.map((team) => team.id),
    "team",
  );
  for (const team of params.teams) assertTeam(team);
  const teams = withTransaction(db, () => {
    if (same(readTeams(db), params.teams)) return params.teams;
    db.prepare("DELETE FROM client_prefs_groups").run();
    const insert = db.prepare(
      `INSERT INTO client_prefs_groups (id, ord, name, coordinator_id, member_ids, session_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    params.teams.forEach((team, index) =>
      insert.run(
        team.id,
        index,
        team.name,
        team.coordinatorId,
        JSON.stringify(team.memberIds),
        team.sessionKey,
        team.createdAt,
        team.updatedAt,
      ),
    );
    appendEvent(db, { type: "prefs", ref: "groups", createdAt: now });
    return readTeams(db);
  });
  remember(db, params.key);
  return { teams };
}

export function setAppearance(db: DatabaseSync, params: Params<"prefs.appearance.set">, now: string): BotAppearance {
  if (seen(db, params.key)) return readAppearance(db, params.bot);
  const next: BotAppearance = {
    bot: params.bot,
    ...(params.avatarId === undefined ? {} : { avatarId: params.avatarId }),
    ...(params.colorSlot === undefined ? {} : { colorSlot: params.colorSlot }),
    ...(params.displayName === undefined ? {} : { displayName: params.displayName.trim() }),
  };
  if (next.displayName === "") throw new MethodError("invalid_params", "displayName must not be blank");
  const appearance = withTransaction(db, () => {
    if (same(readAppearance(db, params.bot), next)) return next;
    if (Object.keys(next).length === 1) {
      db.prepare("DELETE FROM client_prefs_appearance WHERE bot_id = ?").run(params.bot);
    } else {
      db.prepare(
        `INSERT INTO client_prefs_appearance (bot_id, avatar_id, color_slot, display_name) VALUES (?, ?, ?, ?)
         ON CONFLICT (bot_id) DO UPDATE SET
           avatar_id = excluded.avatar_id, color_slot = excluded.color_slot, display_name = excluded.display_name`,
      ).run(params.bot, next.avatarId ?? null, next.colorSlot ?? null, next.displayName ?? null);
    }
    appendEvent(db, { type: "prefs", ref: `${APPEARANCE_REF}${params.bot}`, createdAt: now });
    return readAppearance(db, params.bot);
  });
  remember(db, params.key);
  return appearance;
}

export function parsePrefsRef(ref: string): PrefsRef | null {
  if (ref === "pins" || ref === "hidden" || ref === "groups") return { change: ref };
  if (ref.startsWith(APPEARANCE_REF) && ref.length > APPEARANCE_REF.length) {
    return { change: "appearance", bot: ref.slice(APPEARANCE_REF.length) };
  }
  return null;
}

function assertTeam(team: BotTeam): void {
  if (!parse(memberIds, team.memberIds).ok) {
    throw new MethodError("invalid_params", `team ${team.id} must have 2 to ${String(TEAM_MEMBER_LIMIT)} members`);
  }
  assertUnique(team.memberIds, `member of team ${team.id}:`);
  if (!team.memberIds.includes(team.coordinatorId)) {
    throw new MethodError("invalid_params", `team ${team.id} must include its coordinator ${team.coordinatorId}`);
  }
  if (team.name.trim() === "") throw new MethodError("invalid_params", `team ${team.id} needs a name`);
}

function assertUnique(ids: readonly string[], what: string): void {
  const seenIds = new Set<string>();
  for (const value of ids) {
    if (seenIds.has(value)) throw new MethodError("invalid_params", `${what} ${value} is listed twice`);
    seenIds.add(value);
  }
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function seen(db: DatabaseSync, key: string): boolean {
  return prefsKeys.get(db)?.has(key) === true;
}

function remember(db: DatabaseSync, key: string): void {
  const keys = prefsKeys.get(db) ?? new Map<string, true>();
  if (!prefsKeys.has(db)) prefsKeys.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, true);
}
