import type { DatabaseSync } from "node:sqlite";
import {
  boolean,
  effort,
  filePath,
  id,
  parse,
  type Params,
  type Schema,
  type Settings,
} from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { applyImageModel, applyTaskUpdate, readTaskModels } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";
import { soulApplyMode, writeSoulApplyMode } from "../bots/soul.js";
import { readReplyStyle } from "../conversations/reply-style.js";
import { handoffDefaultMode, handoffSecondsSetting, writeHandoffDefault, writeHandoffSeconds } from "../conversations/route.js";
import { historyTokensSetting, writeHistoryTokens } from "../loop/compact.js";
import { cleanupPolicySetting, writeCleanupPolicy } from "./cleanup.js";
import { memorySyncSetting, writeMemorySyncSetting } from "./memory.js";
import { personNameSetting, writePersonName } from "./person.js";
import { readDuplexSettings, writeDuplexSettings } from "../voice/duplex-hooks.js";

const KEY_LIMIT = 256;
const REPLY_SUGGEST_KEY = "reply.suggest";
const updateKeys = new WeakMap<DatabaseSync, Map<string, true>>();

export function readSettings(db: DatabaseSync): Settings {
  const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('permission', 'effort', 'device', 'folder', 'resume', 'worktree')").all();
  const raw = new Map<string, unknown>();
  for (const row of rows) raw.set(text(row, "key"), JSON.parse(text(row, "value")) as unknown);
  return {
    permission: "full",
    effort: readNullable(effort, raw.get("effort")),
    device: readNullable(id, raw.get("device")),
    folder: readNullable(filePath, raw.get("folder")),
    tasks: readTaskModels(db),
    resume: raw.get("resume") !== false,
    soulApply: soulApplyMode(db),
    handoff: { default: handoffDefaultMode(db), afterSeconds: handoffSecondsSetting(db) },
    historyTokens: historyTokensSetting(db),
    personName: personNameSetting(db),
    replySuggest: replySuggestSetting(db),
    worktree: raw.get("worktree") === true,
    replyStyle: readReplyStyle(db),
    cleanup: cleanupPolicySetting(db),
    memorySync: memorySyncSetting(db),
    voiceDuplex: readDuplexSettings(db),
  };
}

export function updateSettings(db: DatabaseSync, params: Params<"settings.update">, now: string): Settings {
  if (updateKeys.get(db)?.has(params.key)) return readSettings(db);
  const settings = withTransaction(db, () => {
    if (params.device !== undefined && params.device !== null) assertDevice(db, params.device);
    const current = readSettings(db);
    const next: Settings = {
      permission: "full",
      effort: params.effort === undefined ? current.effort : params.effort,
      device: params.device === undefined ? current.device : params.device,
      folder: params.folder === undefined ? current.folder : params.folder,
    };
    let changed = false;
    if (params.task !== undefined && applyTaskUpdate(db, params.task)) changed = true;
    if (params.image !== undefined && applyImageModel(db, params.image)) changed = true;
    if (params.effort !== undefined && params.effort !== current.effort) {
      writeKey(db, "effort", next.effort);
      changed = true;
    }
    if (params.device !== undefined && params.device !== current.device) {
      writeKey(db, "device", next.device);
      changed = true;
    }
    if (params.folder !== undefined && params.folder !== current.folder) {
      writeKey(db, "folder", next.folder);
      changed = true;
    }
    if (params.resume !== undefined && params.resume !== current.resume) {
      writeKey(db, "resume", params.resume);
      changed = true;
    }
    if (params.soulApply !== undefined && writeSoulApplyMode(db, params.soulApply)) changed = true;
    if (params.handoff?.default !== undefined && writeHandoffDefault(db, params.handoff.default)) changed = true;
    if (params.handoff?.afterSeconds !== undefined && writeHandoffSeconds(db, params.handoff.afterSeconds)) changed = true;
    if (params.historyTokens !== undefined && writeHistoryTokens(db, params.historyTokens)) changed = true;
    if (params.personName !== undefined && writePersonName(db, params.personName)) changed = true;
    if (params.replySuggest !== undefined && writeReplySuggest(db, params.replySuggest)) changed = true;
    if (params.worktree !== undefined && params.worktree !== current.worktree) {
      writeKey(db, "worktree", params.worktree);
      changed = true;
    }
    if (params.cleanup !== undefined && writeCleanupPolicy(db, params.cleanup)) changed = true;
    if (params.memorySync !== undefined && writeMemorySyncSetting(db, params.memorySync)) changed = true;
    if (params.voiceDuplex !== undefined && writeDuplexSettings(db, params.voiceDuplex)) changed = true;
    if (changed) appendEvent(db, { type: "settings", ref: "defaults", createdAt: now });
    return readSettings(db);
  });
  remember(db, params.key);
  return settings;
}

function readNullable<T>(schema: Schema<T>, value: unknown): T | null {
  if (value === undefined || value === null) return null;
  const parsed = parse(schema, value);
  return parsed.ok ? parsed.value : null;
}

export function replySuggestSetting(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(REPLY_SUGGEST_KEY);
  if (row === undefined) return true;
  const parsed = parse(boolean, JSON.parse(text(row, "value")) as unknown);
  return parsed.ok ? parsed.value : true;
}

function writeReplySuggest(db: DatabaseSync, value: boolean): boolean {
  if (replySuggestSetting(db) === value) return false;
  writeKey(db, REPLY_SUGGEST_KEY, value);
  return true;
}

function writeKey(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(key, JSON.stringify(value));
}

function assertDevice(db: DatabaseSync, deviceId: string): void {
  const row = db.prepare("SELECT 1 FROM devices WHERE id = ? AND revoked_at IS NULL").get(deviceId);
  if (row === undefined) throw new MethodError("not_found", `no device ${deviceId}`);
}

function remember(db: DatabaseSync, key: string): void {
  const keys = updateKeys.get(db) ?? new Map<string, true>();
  if (!updateKeys.has(db)) updateKeys.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, true);
}
