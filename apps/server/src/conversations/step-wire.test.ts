import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { insertMessage, readConversationPage, updateStep } from "./messages.js";

afterEach(() => {
  removeTempDirs();
});

const NOW = "2026-01-02T03:04:05.000Z";

describe("step wire fields", () => {
  it("sends arguments and result, and omits an empty pair", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
      ).run();
      createBot(db, { id: "bot-1", name: "Bot" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      insertMessage(db, {
        id: "step-full",
        conversationId: conversation.id,
        kind: "step",
        authorBotId: null,
        turnId: null,
        text: "42% used",
        data: {
          tool: "shell",
          status: "done",
          summary: "42% used",
          narration: null,
          callId: "call-1",
          arguments: '{"command":"df -h"}',
          batch: "batch-1",
          result: "42% used\n/dev/disk",
        },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "step-bare",
        conversationId: conversation.id,
        kind: "step",
        authorBotId: null,
        turnId: null,
        text: "ran tests",
        data: {
          tool: "shell",
          status: "done",
          summary: "ran tests",
          narration: null,
          callId: "call-2",
          arguments: "{}",
          batch: "batch-2",
        },
        createdAt: NOW,
        unread: false,
      });

      const page = readConversationPage(db, { conversation: conversation.id });
      const full = page.messages.find((message) => message.id === "step-full");
      const bare = page.messages.find((message) => message.id === "step-bare");
      expect(full).toMatchObject({
        kind: "step",
        tool: "shell",
        summary: "42% used",
        arguments: '{"command":"df -h"}',
        result: "42% used\n/dev/disk",
      });
      expect(bare).toMatchObject({ kind: "step", tool: "shell", summary: "ran tests" });
      expect(bare && "arguments" in bare ? bare.arguments : undefined).toBeUndefined();
      expect(bare && "result" in bare ? bare.result : undefined).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("sends step kind, purpose, and images, and omits them when empty", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
      ).run();
      createBot(db, { id: "bot-1", name: "Bot" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      const image = { media: "a".repeat(64), name: "screenshot-1.png", type: "image/png", size: 12 };
      insertMessage(db, {
        id: "step-meta",
        conversationId: conversation.id,
        kind: "step",
        authorBotId: null,
        turnId: null,
        text: "captured",
        data: {
          tool: "mac_screenshot",
          status: "done",
          summary: "captured",
          narration: null,
          callId: "call-1",
          arguments: "{}",
          batch: "batch-1",
          kind: "screen",
          purpose: "Capture the settings window",
          images: [image, image, image, image, image],
        },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "step-bare",
        conversationId: conversation.id,
        kind: "step",
        authorBotId: null,
        turnId: null,
        text: "ran tests",
        data: {
          tool: "shell",
          status: "done",
          summary: "ran tests",
          narration: null,
          callId: "call-2",
          arguments: "{}",
          batch: "batch-2",
          kind: "not-a-kind",
          purpose: "",
          images: [],
        },
        createdAt: NOW,
        unread: false,
      });

      const page = readConversationPage(db, { conversation: conversation.id });
      const full = page.messages.find((message) => message.id === "step-meta");
      const bare = page.messages.find((message) => message.id === "step-bare");
      expect(full).toMatchObject({
        kind: "step",
        stepKind: "screen",
        purpose: "Capture the settings window",
        images: [image, image, image, image],
      });
      expect(full && "images" in full ? full.images : undefined).toHaveLength(4);
      expect(bare).toMatchObject({ kind: "step", tool: "shell", summary: "ran tests" });
      expect(bare && "stepKind" in bare ? bare.stepKind : undefined).toBeUndefined();
      expect(bare && "purpose" in bare ? bare.purpose : undefined).toBeUndefined();
      expect(bare && "images" in bare ? bare.images : undefined).toBeUndefined();

      updateStep(db, "step-bare", {
        tool: "shell",
        status: "done",
        summary: "ran tests",
        narration: null,
        callId: "call-2",
        arguments: "{}",
        batch: "batch-2",
        kind: "shell",
        purpose: "Run the test suite",
        images: [image],
      });
      const updated = readConversationPage(db, { conversation: conversation.id }).messages.find((message) => message.id === "step-bare");
      expect(updated).toMatchObject({
        kind: "step",
        stepKind: "shell",
        purpose: "Run the test suite",
        images: [image],
      });
    } finally {
      db.close();
    }
  });
});
