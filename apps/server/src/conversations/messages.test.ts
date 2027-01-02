import { afterEach, describe, expect, it } from "vitest";
import type { Message } from "@chaeyn/classify-protocol";
import { createBot, listBots } from "../bots/bots.js";
import { editMessage } from "./edit.js";
import { appendEvent, eventsAfter, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import {
  CONVERSATION_PAGE_BEFORE_SQL,
  CONVERSATION_PAGE_NEWEST_SQL,
  insertMessage,
  listStoredMessages,
  PAGE_LIMIT,
  storedMessageCacheBytes,
  storedMessageCacheCount,
  readConversationPage,
  updateStep,
  type ReadPage,
} from "./messages.js";

afterEach(() => {
  removeTempDirs();
});

const NOW = "2026-01-02T03:04:05.000Z";

describe("conversation.read", () => {
  it("reads the newest page, then older pages, with no gap and no repeated row", () => {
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
      const total = 120;
      for (let index = 1; index <= total; index += 1) {
        insertMessage(db, {
          id: `m-${String(index)}`,
          conversationId: conversation.id,
          kind: "user",
          authorBotId: null,
          turnId: null,
          text: `line ${String(index)}`,
          data: { attachments: [] },
          createdAt: NOW,
          unread: false,
        });
      }

      const pages: Message[][] = [];
      let before: number | undefined;
      let guard = 0;
      let more = true;
      while (more) {
        guard += 1;
        expect(guard).toBeLessThan(10);
        const page = readConversationPage(
          db,
          before === undefined
            ? { conversation: conversation.id, limit: 50 }
            : { conversation: conversation.id, before, limit: 50 },
        );
        expect(page.messages.length).toBeGreaterThan(0);
        expect(page.messages.length).toBeLessThanOrEqual(50);
        const seqs = page.messages.map((message) => message.seq);
        expect(seqs).toEqual([...seqs].sort((left, right) => left - right));
        pages.push(page.messages);
        before = page.messages[0]?.seq;
        more = page.more;
      }

      const chronological = pages.toReversed().flat();
      const seqs = chronological.map((message) => message.seq);
      expect(seqs).toEqual(Array.from({ length: total }, (_unused, index) => index + 1));
      expect(new Set(chronological.map((message) => message.id)).size).toBe(total);
      const newestFirst = pages[0]?.[0];
      const newestLast = pages[0]?.at(-1);
      expect(newestFirst?.kind === "user" ? newestFirst.text : "").toBe("line 71");
      expect(newestLast?.kind === "user" ? newestLast.text : "").toBe("line 120");
    } finally {
      db.close();
    }
  });

  it("shows a reply that lands during a read once", () => {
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
      const user = insertMessage(db, {
        id: "msg-user",
        conversationId: conversation.id,
        kind: "user",
        authorBotId: null,
        turnId: null,
        text: "hello",
        data: { attachments: [] },
        createdAt: NOW,
        unread: false,
      });
      appendEvent(db, { type: "message", ref: user.id, createdAt: NOW });

      const during = readConversationPage(db, { conversation: conversation.id });
      expect(during.messages.map((message) => message.id)).toEqual(["msg-user"]);
      expect(during.more).toBe(false);

      const reply = insertMessage(db, {
        id: "msg-reply",
        conversationId: conversation.id,
        kind: "assistant",
        authorBotId: "bot-1",
        turnId: null,
        text: "one reply",
        data: { post: "reply", attachments: [], model: null },
        createdAt: NOW,
        unread: true,
      });
      const stored = appendEvent(db, { type: "message", ref: reply.id, createdAt: NOW });
      expect(stored.seq).toBeGreaterThan(during.eventSeq);

      const landed = apply(during, eventsAfter(db, during.eventSeq).map((event) => ({ seq: event.seq, ref: event.ref })));
      expect(landed.filter((id) => id === "msg-reply")).toEqual(["msg-reply"]);

      const after = readConversationPage(db, { conversation: conversation.id });
      expect(after.messages.map((message) => message.id)).toEqual(["msg-user", "msg-reply"]);
      expect(after.eventSeq).toBeGreaterThanOrEqual(stored.seq);
      const again = apply(after, eventsAfter(db, after.eventSeq).map((event) => ({ seq: event.seq, ref: event.ref })));
      expect(again.filter((id) => id === "msg-reply")).toEqual(["msg-reply"]);
      expect(PAGE_LIMIT).toBe(50);
    } finally {
      db.close();
    }
  });

  it("reads from and to on event rows and omits malformed legacy values", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      insertMessage(db, {
        id: "msg-from-to",
        conversationId: conversation.id,
        kind: "event",
        authorBotId: "bot-1",
        turnId: null,
        text: "Message from Bot\nhello",
        data: { type: "bot-message", from: "bot-1", to: "bot-2" },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "msg-legacy",
        conversationId: conversation.id,
        kind: "event",
        authorBotId: "bot-1",
        turnId: null,
        text: "Message from Bot\nhello",
        data: { type: "bot-message" },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "msg-malformed",
        conversationId: conversation.id,
        kind: "event",
        authorBotId: "bot-1",
        turnId: null,
        text: "Message from Bot\nhello",
        data: { type: "bot-message", from: "bad id", to: 2 },
        createdAt: NOW,
        unread: false,
      });
      const page = readConversationPage(db, { conversation: conversation.id });
      expect(page.messages[0]).toMatchObject({ id: "msg-from-to", kind: "event", from: "bot-1", to: "bot-2" });
      expect(page.messages[1]).not.toHaveProperty("from");
      expect(page.messages[1]).not.toHaveProperty("to");
      expect(page.messages[2]).not.toHaveProperty("from");
      expect(page.messages[2]).not.toHaveProperty("to");
    } finally {
      db.close();
    }
  });

  it("reads an older page through the conversation seq index", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      const newest = db.prepare(`EXPLAIN QUERY PLAN ${CONVERSATION_PAGE_NEWEST_SQL}`).all("conversation", 50);
      const older = db.prepare(`EXPLAIN QUERY PLAN ${CONVERSATION_PAGE_BEFORE_SQL}`).all("conversation", 40, 50);
      const plan = (rows: readonly Record<string, unknown>[]) => rows.map((row) => String(row.detail)).join("\n");
      expect(plan(newest)).toContain("conversation_id=?");
      expect(plan(newest)).not.toContain("SCAN messages");
      expect(plan(older)).toContain("seq<?");
      expect(plan(older)).not.toContain("SCAN messages");
    } finally {
      db.close();
    }
  });
});

describe("listStoredMessages queued messages", () => {
  const openSeeded = (): { readonly db: ReturnType<typeof openDatabase>; readonly conversationId: string } => {
    const db = openDatabase(tempDatabaseFile());
    migrate(db);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run();
    createBot(db, { id: "bot-1", name: "Bot" }, NOW);
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    return { db, conversationId: conversation.id };
  };
  const seedTurn = (db: ReturnType<typeof openDatabase>, conversationId: string, id: string, queued: number): void => {
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES (?, ?, 'user', 'running', ?, '[]', ?)`,
    ).run(id, conversationId, NOW, queued);
  };
  const idsOf = (db: ReturnType<typeof openDatabase>, conversationId: string): { readonly stored: string[]; readonly page: string[] } => ({
    stored: listStoredMessages(db, conversationId).map((row) => row.message.id),
    page: readConversationPage(db, { conversation: conversationId })
      .messages.filter((message) => !message.replaced)
      .map((message) => message.id),
  });

  it("hides a waiting user message in both the page and model context until its turn starts", () => {
    const { db, conversationId } = openSeeded();
    try {
      seedTurn(db, conversationId, "turn-running", 0);
      seedTurn(db, conversationId, "turn-waiting", 1);
      insertMessage(db, {
        id: "msg-1",
        conversationId,
        kind: "user",
        authorBotId: null,
        turnId: "turn-running",
        text: "first",
        data: { attachments: [] },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "msg-waiting",
        conversationId,
        kind: "user",
        authorBotId: null,
        turnId: "turn-waiting",
        text: "second",
        data: { attachments: [] },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "msg-reply",
        conversationId,
        kind: "assistant",
        authorBotId: "bot-1",
        turnId: "turn-running",
        text: "answer",
        data: { post: "reply", attachments: [], model: null },
        createdAt: NOW,
        unread: false,
      });
      const waiting = idsOf(db, conversationId);
      expect(waiting.stored).toEqual(["msg-1", "msg-reply"]);
      expect(waiting.page).toEqual(waiting.stored);
      db.prepare("UPDATE turns SET queued = 0 WHERE id = 'turn-waiting'").run();
      const started = idsOf(db, conversationId);
      expect(started.stored).toEqual(["msg-1", "msg-waiting", "msg-reply"]);
      expect(started.page).toEqual(started.stored);
    } finally {
      db.close();
    }
  });

  it("shows a waiting team post copy in both when another turn for the post started", () => {
    const { db, conversationId } = openSeeded();
    try {
      seedTurn(db, conversationId, "turn-other", 0);
      seedTurn(db, conversationId, "turn-waiting", 1);
      db.prepare("UPDATE turns SET team = json_object('conversation', ?, 'post', 'post-1') WHERE id IN ('turn-other', 'turn-waiting')").run(conversationId);
      insertMessage(db, {
        id: "msg-post",
        conversationId,
        kind: "user",
        authorBotId: null,
        turnId: "turn-waiting",
        text: "shared post",
        data: { attachments: [] },
        createdAt: NOW,
        unread: false,
      });
      const shown = idsOf(db, conversationId);
      expect(shown.stored).toEqual(["msg-post"]);
      expect(shown.page).toEqual(shown.stored);
    } finally {
      db.close();
    }
  });
});

function apply(page: ReadPage, later: readonly { readonly seq: number; readonly ref: string | null }[]): string[] {
  const ids = page.messages.map((message) => message.id);
  for (const event of later) {
    if (event.seq <= page.eventSeq || event.ref === null) continue;
    if (!ids.includes(event.ref)) ids.push(event.ref);
  }
  return ids;
}

describe("listStoredMessages parse cache", () => {
  it("re-parses an edited message and drops rows it replaced", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      insertMessage(db, {
        id: "m-1",
        conversationId: conversation.id,
        kind: "user",
        authorBotId: null,
        turnId: null,
        text: "first",
        data: { attachments: [] },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "m-2",
        conversationId: conversation.id,
        kind: "user",
        authorBotId: null,
        turnId: null,
        text: "second",
        data: { attachments: [] },
        createdAt: NOW,
        unread: false,
      });
      const before = listStoredMessages(db, conversation.id);
      expect(before.map((row) => row.message.id)).toEqual(["m-1", "m-2"]);
      editMessage(db, { conversationId: conversation.id, messageId: "m-1", text: "first edited", now: NOW });
      const after = listStoredMessages(db, conversation.id);
      expect(after.map((row) => row.message.id)).toEqual(["m-1"]);
      expect(after[0]?.message.kind === "user" ? after[0].message.text : "").toBe("first edited");
      expect(after[0]).not.toBe(before[0]);
      expect(db.prepare("SELECT replaced_by FROM messages WHERE id = 'm-2'").get()).toEqual({ replaced_by: "m-1" });
    } finally {
      db.close();
    }
  });

  it("re-parses an updated step row", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      insertMessage(db, {
        id: "step-1",
        conversationId: conversation.id,
        kind: "step",
        authorBotId: "bot-1",
        turnId: null,
        text: "old summary",
        data: { tool: "shell", status: "running", summary: "old summary", callId: "call-1", arguments: "{}", batch: "batch-1" },
        createdAt: NOW,
        unread: false,
      });
      const before = listStoredMessages(db, conversation.id)[0];
      expect(before?.message.kind === "step" ? before.message.status : "").toBe("running");
      updateStep(db, "step-1", {
        tool: "shell",
        status: "done",
        summary: "new summary",
        narration: null,
        callId: "call-1",
        arguments: "{}",
        batch: "batch-1",
        result: "finished",
      });
      const after = listStoredMessages(db, conversation.id)[0];
      expect(after).not.toBe(before);
      expect(after?.message.kind === "step" ? after.message.status : "").toBe("done");
      expect(after?.step?.summary).toBe("new summary");
      expect(after?.step?.result).toBe("finished");
    } finally {
      db.close();
    }
  });

  it("keeps the eight most recently read conversations and drops the ninth", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      const ids: string[] = [];
      for (let index = 0; index < 9; index += 1) {
        createBot(db, { id: `bot-${String(index)}`, name: `Bot ${String(index)}` }, NOW);
      }
      const conversations = db.prepare("SELECT id FROM conversations WHERE kind = 'main' ORDER BY rowid").all();
      for (const [index, row] of conversations.entries()) {
        const id = String(row.id);
        ids.push(id);
        insertMessage(db, {
          id: `m-${String(index)}`,
          conversationId: id,
          kind: "user",
          authorBotId: null,
          turnId: null,
          text: `text ${String(index)}`,
          data: { attachments: [] },
          createdAt: NOW,
          unread: false,
        });
      }
      const first = listStoredMessages(db, ids[0] ?? "")[0];
      expect(first).toBeDefined();
      expect(listStoredMessages(db, ids[0] ?? "")[0]).toBe(first);
      for (let index = 1; index < 9; index += 1) {
        expect(listStoredMessages(db, ids[index] ?? "")[0]).toBeDefined();
      }
      expect(listStoredMessages(db, ids[0] ?? "")[0]).not.toBe(first);
    } finally {
      db.close();
    }
  });

  it("keeps at most 2000 cached rows across conversations and the newest rows of a large one", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot 1" }, NOW);
      createBot(db, { id: "bot-2", name: "Bot 2" }, NOW);
      const conversations = db.prepare("SELECT id FROM conversations WHERE kind = 'main' ORDER BY rowid").all();
      const first = String(conversations[0]?.id ?? "");
      const second = String(conversations[1]?.id ?? "");
      const insert = db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, replaced_by, created_at) VALUES (?, ?, ?, 'user', 'bot-1', ?, '{}', NULL, NULL, ?)",
      );
      db.exec("BEGIN");
      for (let index = 1; index <= 1500; index += 1) {
        insert.run(`a-${String(index)}`, first, index, `first ${String(index)}`, NOW);
        insert.run(`b-${String(index)}`, second, index, `second ${String(index)}`, NOW);
      }
      db.exec("COMMIT");
      expect(listStoredMessages(db, first)).toHaveLength(1500);
      expect(storedMessageCacheCount(db)).toBe(1500);
      const secondRows = listStoredMessages(db, second);
      expect(secondRows).toHaveLength(1500);
      expect(storedMessageCacheCount(db)).toBe(2000);
      const firstAgain = listStoredMessages(db, first);
      expect(storedMessageCacheCount(db)).toBe(2000);
      expect(listStoredMessages(db, second)[0]).not.toBe(secondRows[0]);
      expect(firstAgain[0]).toBeDefined();
    } finally {
      db.close();
    }
  });

  it("keeps only the newest 2000 rows cached for one large conversation", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot 1" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      const insert = db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, replaced_by, created_at) VALUES (?, ?, ?, 'user', 'bot-1', ?, '{}', NULL, NULL, ?)",
      );
      db.exec("BEGIN");
      for (let index = 1; index <= 2500; index += 1) {
        insert.run(`m-${String(index)}`, conversation.id, index, `text ${String(index)}`, NOW);
      }
      db.exec("COMMIT");
      const before = listStoredMessages(db, conversation.id);
      expect(before).toHaveLength(2500);
      expect(storedMessageCacheCount(db)).toBe(2000);
      const after = listStoredMessages(db, conversation.id);
      expect(storedMessageCacheCount(db)).toBe(2000);
      expect(after[0]).not.toBe(before[0]);
      expect(after[2499]).toBe(before[2499]);
    } finally {
      db.close();
    }
  });

  it("does not cache a step row larger than the parse cache budget and keeps small rows", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      const huge = "x".repeat(2_000_000);
      insertMessage(db, {
        id: "small-1",
        conversationId: conversation.id,
        kind: "user",
        authorBotId: null,
        turnId: null,
        text: "a small message",
        data: { attachments: [] },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "step-huge",
        conversationId: conversation.id,
        kind: "step",
        authorBotId: "bot-1",
        turnId: null,
        text: "huge output",
        data: { tool: "shell", status: "done", summary: "huge output", callId: "call-1", arguments: "{}", batch: "batch-1", result: huge },
        createdAt: NOW,
        unread: false,
      });
      const first = listStoredMessages(db, conversation.id);
      expect(first).toHaveLength(2);
      expect(first[1]?.step?.result).toBe(huge);
      expect(storedMessageCacheCount(db)).toBe(1);
      expect(storedMessageCacheBytes(db)).toBeLessThanOrEqual(4 * 1024 * 1024);
      const second = listStoredMessages(db, conversation.id);
      expect(second[0]).toBe(first[0]);
      expect(second[1]?.step?.result).toBe(huge);
      expect(second[1]).not.toBe(first[1]);
      expect(storedMessageCacheBytes(db)).toBeLessThanOrEqual(4 * 1024 * 1024);
    } finally {
      db.close();
    }
  });

  it("evicts cached rows to keep the parse cache within 4 MiB", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot 1" }, NOW);
      createBot(db, { id: "bot-2", name: "Bot 2" }, NOW);
      const conversations = db.prepare("SELECT id FROM conversations WHERE kind = 'main' ORDER BY rowid").all();
      const first = String(conversations[0]?.id ?? "");
      const second = String(conversations[1]?.id ?? "");
      const payload = "y".repeat(50_000);
      const insert = db.prepare(
        "INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, replaced_by, created_at) VALUES (?, ?, ?, 'step', 'bot-1', ?, ?, NULL, NULL, ?)",
      );
      db.exec("BEGIN");
      for (let index = 1; index <= 40; index += 1) {
        const data = JSON.stringify({ tool: "shell", status: "done", summary: "s", callId: `c-${String(index)}`, arguments: "{}", batch: "b", result: payload });
        insert.run(`a-${String(index)}`, first, index, "s", data, NOW);
        insert.run(`b-${String(index)}`, second, index, "s", data, NOW);
      }
      db.exec("COMMIT");
      const rows = listStoredMessages(db, first);
      expect(rows).toHaveLength(40);
      expect(rows[0]?.step?.result).toBe(payload);
      expect(storedMessageCacheBytes(db)).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(storedMessageCacheCount(db)).toBeGreaterThan(0);
      expect(storedMessageCacheCount(db)).toBeLessThan(40);
      const again = listStoredMessages(db, first);
      expect(again).toHaveLength(40);
      expect(again[0]?.step?.result).toBe(payload);
      expect(again.at(-1)?.step?.result).toBe(payload);
      expect(storedMessageCacheBytes(db)).toBeLessThanOrEqual(4 * 1024 * 1024);
    } finally {
      db.close();
    }
  });
});

describe("voice call recap messages", () => {
  it("maps a valid voiceCall payload on an assistant message and drops an invalid one", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      const recap = {
        callId: "call-1",
        startedAt: NOW,
        endedAt: "2026-01-02T03:04:15.000Z",
        durationSeconds: 10,
        durationMs: 10_000,
        transcript: [
          { role: "user", text: "Hello", at: 1 },
          { role: "assistant", text: "Hi", at: 2 },
        ],
      };
      insertMessage(db, {
        id: "recap-1",
        conversationId: conversation.id,
        kind: "assistant",
        authorBotId: "bot-1",
        turnId: null,
        text: "",
        data: { post: "reply", attachments: [], model: null, voiceCall: recap },
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "recap-bad",
        conversationId: conversation.id,
        kind: "assistant",
        authorBotId: "bot-1",
        turnId: null,
        text: "",
        data: { post: "reply", attachments: [], model: null, voiceCall: { callId: "call-2" } },
        createdAt: NOW,
        unread: false,
      });
      const rows = listStoredMessages(db, conversation.id).map((row) => row.message);
      const valid = rows.find((item) => item.id === "recap-1") as (Message & { voiceCall?: unknown }) | undefined;
      expect(valid?.voiceCall).toEqual(recap);
      const invalid = rows.find((item) => item.id === "recap-bad") as (Message & { voiceCall?: unknown }) | undefined;
      expect(invalid?.voiceCall).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
