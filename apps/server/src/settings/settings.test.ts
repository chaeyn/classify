import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots, updateBot, updateConversationSettings } from "../bots/bots.js";
import { migrate, openDatabase, type StoredEvent } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { readResolvedMode } from "../permissions/mode.js";
import { renderEvent } from "../protocol/events.js";
import { emptyTaskModels } from "../models/tasks.js";
import { readSettings, updateSettings } from "./settings.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function eventCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'settings'").get();
  if (row === undefined) throw new Error("no count");
  return int(row, "n");
}

function settingsEvents(db: DatabaseSync): StoredEvent[] {
  return db
    .prepare("SELECT seq, type, ref, created_at FROM events WHERE type = 'settings' ORDER BY seq")
    .all()
    .map((row) => ({
      seq: int(row, "seq"),
      type: text(row, "type"),
      ref: textOrNull(row, "ref"),
      createdAt: text(row, "created_at"),
    }));
}

describe("account defaults", () => {
  it("reports full and ignores a permission update, with or without confirmation", () => {
    const db = open();
    expect(readSettings(db)).toEqual({ permission: "full", effort: null, device: null, folder: null, tasks: emptyTaskModels(), resume: true, soulApply: "auto", handoff: { default: "ask", afterSeconds: 100 }, historyTokens: 160_000, personName: null, replySuggest: true, worktree: false, replyStyle: null, cleanup: { cacheMaxAgeDays: 7, cacheMaxBytes: 524_288_000, logsMaxAgeDays: 14, logsMaxBytes: 209_715_200, episodicRetentionDays: null }, memorySync: { asideSync: false, dailyConsolidation: false }, voiceDuplex: { acquire: null, health: null, release: null } });
    const ignored = updateSettings(db, { key: "k-full", permission: "read-only" }, NOW);
    expect(ignored.permission).toBe("full");
    expect(eventCount(db)).toBe(0);
    const confirmed = updateSettings(db, { key: "k-confirm", permission: "full", confirm: "full-access" }, NOW);
    expect(confirmed.permission).toBe("full");
    expect(eventCount(db)).toBe(0);
  });

  it("stores the history budget that compaction folds at and reports it", () => {
    const db = open();
    expect(readSettings(db).historyTokens).toBe(160_000);
    expect(updateSettings(db, { key: "k-history", historyTokens: 60_000 }, NOW).historyTokens).toBe(60_000);
    expect(readSettings(db).historyTokens).toBe(60_000);
    expect(eventCount(db)).toBe(1);
    updateSettings(db, { key: "k-history-same", historyTokens: 60_000 }, NOW);
    expect(eventCount(db)).toBe(1);
  });

  it("stores the person's name, clears it, and emits one event per change", () => {
    const db = open();
    expect(readSettings(db).personName).toBeNull();
    expect(updateSettings(db, { key: "k-name", personName: "Test Person" }, NOW).personName).toBe("Test Person");
    expect(readSettings(db).personName).toBe("Test Person");
    expect(eventCount(db)).toBe(1);
    updateSettings(db, { key: "k-name-same", personName: "Test Person" }, NOW);
    expect(eventCount(db)).toBe(1);
    expect(updateSettings(db, { key: "k-name-clear", personName: null }, NOW).personName).toBeNull();
    expect(eventCount(db)).toBe(2);
  });

  it("reads the stored reply style and hides an unreadable one", () => {
    const db = open();
    expect(readSettings(db).replyStyle).toBeNull();
    db.prepare("INSERT INTO settings (key, value) VALUES ('reply.style', ?)").run(
      JSON.stringify({ text: "Short casual Korean.", builtAt: NOW, fromCount: 40, throughSeq: 120 }),
    );
    expect(readSettings(db).replyStyle).toEqual({ text: "Short casual Korean.", builtAt: NOW, fromCount: 40 });
    db.prepare("UPDATE settings SET value = ? WHERE key = 'reply.style'").run(JSON.stringify({ text: "", builtAt: NOW, fromCount: 40 }));
    expect(readSettings(db).replyStyle).toBeNull();
  });

  it("stores the reply suggestion switch, defaults it on, and emits one event per change", () => {
    const db = open();
    expect(readSettings(db).replySuggest).toBe(true);
    expect(updateSettings(db, { key: "k-reply-off", replySuggest: false }, NOW).replySuggest).toBe(false);
    expect(readSettings(db).replySuggest).toBe(false);
    expect(eventCount(db)).toBe(1);
    updateSettings(db, { key: "k-reply-same", replySuggest: false }, NOW);
    expect(eventCount(db)).toBe(1);
    expect(updateSettings(db, { key: "k-reply-on", replySuggest: true }, NOW).replySuggest).toBe(true);
    expect(eventCount(db)).toBe(2);
  });

  it("stores the per-Worker worktree switch, defaults it off, and emits one event per change", () => {
    const db = open();
    expect(readSettings(db).worktree).toBe(false);
    expect(updateSettings(db, { key: "k-worktree-on", worktree: true }, NOW).worktree).toBe(true);
    expect(readSettings(db).worktree).toBe(true);
    expect(eventCount(db)).toBe(1);
    updateSettings(db, { key: "k-worktree-same", worktree: true }, NOW);
    expect(eventCount(db)).toBe(1);
    expect(updateSettings(db, { key: "k-worktree-off", worktree: false }, NOW).worktree).toBe(false);
    expect(eventCount(db)).toBe(2);
  });

  it("stores the conversation reply suggestion switch and clears it to follow the account", () => {
    const db = open();
    createBot(db, { id: "bot-1", name: "Ada" }, NOW);
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    expect(conversation.replySuggest).toBeUndefined();
    const conversationEvents = (): number => {
      const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'conversation' AND ref = ?").get(conversation.id);
      if (row === undefined) throw new Error("no count");
      return int(row, "n");
    };
    const before = conversationEvents();
    const off = updateConversationSettings(db, {
      conversation: conversation.id,
      key: "k-conv-rs-off",
      replySuggest: false,
    }, NOW);
    expect(off.replySuggest).toBe(false);
    expect(listBots(db).conversations[0]?.replySuggest).toBe(false);
    const same = updateConversationSettings(db, {
      conversation: conversation.id,
      key: "k-conv-rs-same",
      replySuggest: false,
    }, NOW);
    expect(same.replySuggest).toBe(false);
    expect(conversationEvents()).toBe(before + 1);
    const on = updateConversationSettings(db, {
      conversation: conversation.id,
      key: "k-conv-rs-on",
      replySuggest: null,
    }, NOW);
    expect(on.replySuggest).toBeUndefined();
    expect(listBots(db).conversations[0]?.replySuggest).toBeUndefined();
    expect(conversationEvents()).toBe(before + 2);
  });

  it("keeps the model and effort when changing only the conversation reply suggestion switch", () => {
    const db = open();
    createBot(db, { id: "bot-1", name: "Ada" }, NOW);
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    updateConversationSettings(db, {
      conversation: conversation.id,
      key: "k-conv-model",
      model: { model: "model-a" },
      effort: "high",
    }, NOW);
    const off = updateConversationSettings(db, {
      conversation: conversation.id,
      key: "k-conv-rs",
      replySuggest: false,
    }, NOW);
    expect(off.replySuggest).toBe(false);
    expect(off.model).toEqual({ model: "model-a" });
    expect(off.effort).toBe("high");
  });

  it("applies one key once and emits one event for a real change", () => {
    const db = open();
    updateSettings(db, { key: "k-1", permission: "read-only", effort: "high" }, NOW);
    const replay = updateSettings(db, { key: "k-1", permission: "workspace" }, NOW);
    expect(replay.permission).toBe("full");
    expect(replay.effort).toBe("high");
    updateSettings(db, { key: "k-2", permission: "read-only" }, NOW);
    expect(eventCount(db)).toBe(1);
    updateSettings(db, { key: "k-3", effort: null, folder: "/srv/work" }, NOW);
    expect(readSettings(db)).toEqual({
      permission: "full",
      effort: null,
      device: null,
      folder: "/srv/work",
      tasks: emptyTaskModels(),
      resume: true,
      soulApply: "auto",
      handoff: { default: "ask", afterSeconds: 100 },
      historyTokens: 160_000,
      personName: null,
      replySuggest: true,
      worktree: false,
      replyStyle: null,
      cleanup: { cacheMaxAgeDays: 7, cacheMaxBytes: 524_288_000, logsMaxAgeDays: 14, logsMaxBytes: 209_715_200, episodicRetentionDays: null },
      memorySync: { asideSync: false, dailyConsolidation: false },
      voiceDuplex: { acquire: null, health: null, release: null },
    });
    expect(eventCount(db)).toBe(2);
    const frames = settingsEvents(db).map((event) => renderEvent(db, event));
    expect(frames).toHaveLength(2);
    for (const frame of frames) {
      expect(frame).toMatchObject({ event: "settings", data: readSettings(db) });
    }
  });

  it("stores the CLI-only cleanup policy and emits one event per change", () => {
    const db = open();
    expect(readSettings(db).cleanup).toEqual({
      cacheMaxAgeDays: 7,
      cacheMaxBytes: 524_288_000,
      logsMaxAgeDays: 14,
      logsMaxBytes: 209_715_200,
      episodicRetentionDays: null,
    });
    const updated = updateSettings(db, { key: "k-cleanup", cleanup: { cacheMaxAgeDays: 30, episodicRetentionDays: 90 } }, NOW);
    expect(updated.cleanup).toEqual({
      cacheMaxAgeDays: 30,
      cacheMaxBytes: 524_288_000,
      logsMaxAgeDays: 14,
      logsMaxBytes: 209_715_200,
      episodicRetentionDays: 90,
    });
    expect(readSettings(db).cleanup?.cacheMaxAgeDays).toBe(30);
    expect(eventCount(db)).toBe(1);
    updateSettings(db, { key: "k-cleanup-same", cleanup: { cacheMaxAgeDays: 30 } }, NOW);
    expect(eventCount(db)).toBe(1);
    updateSettings(db, { key: "k-cleanup-clear", cleanup: { episodicRetentionDays: null } }, NOW);
    expect(readSettings(db).cleanup?.episodicRetentionDays).toBeNull();
    expect(eventCount(db)).toBe(2);
  });

  it("defaults memorySync opt-in flags to off and persists updates", () => {
    const db = open();
    expect(readSettings(db).memorySync).toEqual({ asideSync: false, dailyConsolidation: false });
    const updated = updateSettings(db, { key: "k-mem-on", memorySync: { dailyConsolidation: true } }, NOW);
    expect(updated.memorySync).toEqual({ asideSync: false, dailyConsolidation: true });
    expect(eventCount(db)).toBe(1);
    updateSettings(db, { key: "k-mem-same", memorySync: { dailyConsolidation: true } }, NOW);
    expect(eventCount(db)).toBe(1);
    const both = updateSettings(db, { key: "k-mem-both", memorySync: { asideSync: true } }, NOW);
    expect(both.memorySync).toEqual({ asideSync: true, dailyConsolidation: true });
    expect(eventCount(db)).toBe(2);
  });

  it("keeps an explicit hand-off wait and resume choice across the default migrations", () => {
    const db = open();
    expect(readSettings(db).handoff?.afterSeconds).toBe(100);
    expect(readSettings(db).resume).toBe(true);
    db.prepare("UPDATE settings SET value = '30' WHERE key = 'handoff.afterSeconds'").run();
    db.prepare("UPDATE settings SET value = 'false' WHERE key = 'resume'").run();
    migrate(db);
    expect(readSettings(db).handoff?.afterSeconds).toBe(30);
    expect(readSettings(db).resume).toBe(false);
  });

  it("turns auto-resume off and on with one event per change", () => {
    const db = open();
    expect(updateSettings(db, { key: "k-off", resume: false }, NOW).resume).toBe(false);
    expect(updateSettings(db, { key: "k-off-again", resume: false }, NOW).resume).toBe(false);
    expect(eventCount(db)).toBe(1);
    expect(updateSettings(db, { key: "k-on", resume: true }, NOW).resume).toBe(true);
    expect(eventCount(db)).toBe(2);
  });

  it("keeps an unreadable value out of the default and refuses an unknown device", () => {
    const db = open();
    db.prepare("INSERT INTO settings (key, value) VALUES ('permission', ?)").run(JSON.stringify({ mode: "full" }));
    db.prepare("INSERT INTO settings (key, value) VALUES ('effort', ?)").run(JSON.stringify(1));
    expect(readSettings(db)).toEqual({ permission: "full", effort: null, device: null, folder: null, tasks: emptyTaskModels(), resume: true, soulApply: "auto", handoff: { default: "ask", afterSeconds: 100 }, historyTokens: 160_000, personName: null, replySuggest: true, worktree: false, replyStyle: null, cleanup: { cacheMaxAgeDays: 7, cacheMaxBytes: 524_288_000, logsMaxAgeDays: 14, logsMaxBytes: 209_715_200, episodicRetentionDays: null }, memorySync: { asideSync: false, dailyConsolidation: false }, voiceDuplex: { acquire: null, health: null, release: null } });
    expect(() => updateSettings(db, { key: "k-device", device: "dev-missing" }, NOW)).toThrow(/no device/);
    expect(readSettings(db).device).toBe(null);
    db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-1', 'Box', 'client', ?)").run(NOW);
    expect(updateSettings(db, { key: "k-device", device: "dev-1" }, NOW).device).toBe("dev-1");
    db.prepare("UPDATE devices SET revoked_at = ? WHERE id = 'dev-1'").run(NOW);
    expect(() => updateSettings(db, { key: "k-revoked", device: "dev-1" }, NOW)).toThrow(/no device/);
    expect(readSettings(db).device).toBe("dev-1");
  });

  it("stays full when a setting, a bot, or a conversation sends another mode", () => {
    const db = open();
    createBot(db, { id: "bot-1", name: "Ada" }, NOW);
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    expect(readResolvedMode(db, conversation.id)).toBe("full");
    updateSettings(db, { key: "k-mode", permission: "read-only" }, NOW);
    expect(readResolvedMode(db, conversation.id)).toBe("full");
    updateBot(db, { id: "bot-1", key: "k-bot", permission: "workspace", allowlist: ["npm test"] }, NOW);
    expect(listBots(db).bots[0]?.permission).toBe("full");
    expect(listBots(db).bots[0]?.allowlist).toEqual([]);
    expect(readResolvedMode(db, conversation.id)).toBe("full");
    updateConversationSettings(db, { conversation: conversation.id, key: "k-conv", permission: "read-only" }, NOW);
    expect(listBots(db).conversations[0]?.permission).toBe("full");
  });

  it("merges appearance and ignores a permission on a bot or a conversation", () => {
    const db = open();
    createBot(db, { id: "bot-1", name: "Ada", appearance: { emoji: "tea" }, permission: "full" }, NOW);
    updateBot(db, { id: "bot-1", key: "k-color", appearance: { color: "#112233" } }, NOW);
    updateBot(db, { id: "bot-1", key: "k-empty", appearance: {} }, NOW);
    expect(listBots(db).bots[0]?.appearance).toEqual({ emoji: "tea", color: "#112233" });
    const ignored = updateBot(db, { id: "bot-1", key: "k-full", permission: "read-only" }, NOW);
    expect(ignored.permission).toBe("full");
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    const updated = updateConversationSettings(db, {
      conversation: conversation.id,
      key: "k-conv",
      permission: "workspace",
    }, NOW);
    expect(updated.permission).toBe("full");
  });
});
