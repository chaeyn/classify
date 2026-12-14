import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createBot,
  listBots,
  updateConversationSettings,
} from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import {
  removeTempDirs,
  tempDatabaseFile,
} from "../db/temp-database.test-util.js";
import { updateSettings } from "../settings/settings.js";
import {
  bundledChatDefault,
  manifestChatDefault,
  manifestEfforts,
} from "./chat-default.js";
import { readTaskModels, resolveTurn, syncTaskModels } from "./tasks.js";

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

function insertAccount(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, 'anthropic', 'api-key', ?, NULL, 'unknown', NULL, 'fresh', NULL, NULL)`,
  ).run(id, id);
}

function insertModel(db: DatabaseSync, account: string, model: string): void {
  db.prepare(
    `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
     VALUES (?, ?, ?, '[]', NULL, ?)`,
  ).run(account, model, model, NOW);
}

function conversationOf(db: DatabaseSync): string {
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return conversation.id;
}

describe("manifest chat default", () => {
  it("reads the shipped default chat model and its efforts", () => {
    const chat = bundledChatDefault();
    expect(chat?.slug).toBe("claude-opus-5-5");
    expect(chat?.name).toBe("Claude Opus 5.5");
    expect(chat?.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(manifestChatDefault()?.slug).toBe("claude-opus-5-5");
    expect(manifestEfforts("gpt-5-4")).toEqual(["low", "medium", "high"]);
    expect(manifestEfforts("not-a-model")).toEqual([]);
  });

  it("prefers the manifest default for the Default tier when that model is listed", () => {
    const db = open();
    insertAccount(db, "acct");
    insertModel(db, "acct", "claude-opus-4-6");
    insertModel(db, "acct", "claude-sonnet-4-6");
    insertModel(db, "acct", "claude-haiku-4-5");
    insertModel(db, "acct", "claude-opus-5-5");
    expect(syncTaskModels(db, NOW)).toBe(true);
    const tasks = readTaskModels(db);
    expect(tasks.default.model).toEqual({
      model: "claude-opus-5-5",
    });
    expect(tasks.default.effort).toBe("medium");
    expect(tasks.default.chain).toEqual([{ model: "claude-sonnet-4-6" }]);
    expect(tasks.standard.model).toEqual({
      model: "claude-sonnet-4-6",
    });
  });

  it("uses the bot model and effort until the conversation overrides them", () => {
    const db = open();
    insertAccount(db, "acct");
    insertModel(db, "acct", "claude-opus-5-5");
    insertModel(db, "acct", "claude-sonnet-5-5");
    createBot(
      db,
      {
        id: "bot-1",
        name: "Bot",
        chain: [{ account: "acct", model: "claude-opus-5-5" }],
        effort: "medium",
      },
      NOW,
    );
    const conversation = conversationOf(db);
    expect(resolveTurn(db, conversation)).toMatchObject({
      chain: [{ account: "acct", model: "claude-opus-5-5" }],
      effort: "medium",
    });
    updateConversationSettings(
      db,
      {
        conversation,
        key: "override",
        model: { account: "acct", model: "claude-sonnet-5-5" },
        effort: "high",
      },
      NOW,
    );
    expect(resolveTurn(db, conversation)).toMatchObject({
      chain: [
        { account: "acct", model: "claude-sonnet-5-5" },
        { account: "acct", model: "claude-opus-5-5" },
      ],
      effort: "high",
    });
    updateConversationSettings(
      db,
      { conversation, key: "clear", model: null, effort: null },
      NOW,
    );
    expect(resolveTurn(db, conversation)).toMatchObject({
      chain: [{ account: "acct", model: "claude-opus-5-5" }],
      effort: "medium",
    });
  });

  it("resets the Default tier to the manifest model", () => {
    const db = open();
    insertAccount(db, "acct");
    insertModel(db, "acct", "claude-opus-5-5");
    insertModel(db, "acct", "claude-sonnet-4-6");
    insertModel(db, "acct", "claude-haiku-4-5");
    syncTaskModels(db, NOW);
    updateSettings(
      db,
      {
        key: "hand",
        task: {
          tier: "default",
          model: { account: "acct", model: "claude-haiku-4-5" },
        },
      },
      NOW,
    );
    updateSettings(
      db,
      { key: "reset", task: { tier: "default", reset: true } },
      NOW,
    );
    expect(readTaskModels(db).default.model).toEqual({
      model: "claude-opus-5-5",
    });
  });
});
