import { afterEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { insertMessage } from "./messages.js";
import { searchMessages } from "./search.js";

afterEach(() => {
  removeTempDirs();
});

const NOW = "2026-01-02T03:04:05.000Z";

function seed(): { db: DatabaseSync; main: string; other: string; team: string; quick: string } {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  createBot(db, { id: "bot-1", name: "Bot" }, NOW);
  createBot(db, { id: "bot-2", name: "Other" }, NOW);
  const conversations = listBots(db).conversations;
  const main = conversations.find((item) => item.bot === "bot-1" && item.kind === "main")?.id;
  const other = conversations.find((item) => item.bot === "bot-2" && item.kind === "main")?.id;
  if (main === undefined || other === undefined) throw new Error("no conversation");
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('team-1', 'bot-1', 'team', ?)").run(NOW);
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('quick-1', 'bot-1', 'quick', ?)").run(NOW);
  return { db, main, other, team: "team-1", quick: "quick-1" };
}

function say(db: DatabaseSync, id: string, conversationId: string, text: string, createdAt: string, kind: "user" | "assistant" = "user"): void {
  insertMessage(db, {
    id,
    conversationId,
    kind,
    authorBotId: null,
    turnId: null,
    text,
    data: kind === "user" ? { attachments: [] } : {},
    createdAt,
    unread: false,
  });
}

describe("message.search", () => {
  it("finds a message from a month ago and returns its place and a marked snippet", () => {
    const { db, main } = seed();
    try {
      say(db, "old", main, "We agreed the launch budget on Friday", "2025-12-01T10:00:00.000Z");
      say(db, "new", main, "Unrelated chatter", NOW);
      const { hits } = searchMessages(db, { query: "budget" });
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ message: "old", conversation: main, bot: "bot-1", createdAt: "2025-12-01T10:00:00.000Z" });
      expect(hits[0]?.snippet).toContain("«budget»");
      expect(hits[0]?.seq).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it("requires every word, matches the last word as a prefix, and lists the newest first", () => {
    const { db, main } = seed();
    try {
      say(db, "a", main, "launch budget approved", "2025-12-01T10:00:00.000Z");
      say(db, "b", main, "launch budgeting notes", "2025-12-02T10:00:00.000Z");
      say(db, "c", main, "budget only", "2025-12-03T10:00:00.000Z");
      expect(searchMessages(db, { query: "launch budg" }).hits.map((hit) => hit.message)).toEqual(["b", "a"]);
      expect(searchMessages(db, { query: "  " }).hits).toEqual([]);
      expect(searchMessages(db, { query: "!!!" }).hits).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("finds Korean words by their start", () => {
    const { db, main } = seed();
    try {
      say(db, "k", main, "다음 주 예산 회의를 잡자", NOW);
      expect(searchMessages(db, { query: "예산" }).hits.map((hit) => hit.message)).toEqual(["k"]);
    } finally {
      db.close();
    }
  });

  it("includes team rows and leaves out quick chat, replaced rows, and steps", () => {
    const { db, main, team, quick } = seed();
    try {
      say(db, "t", team, "zebra in the team chat", NOW);
      say(db, "q", quick, "zebra in quick chat", NOW);
      say(db, "gone", main, "zebra replaced", NOW);
      say(db, "kept", main, "zebra edited", NOW);
      db.prepare("UPDATE messages SET replaced_by = 'kept' WHERE id = 'gone'").run();
      db.prepare("INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES ('s', ?, 99, 'step', 'zebra step', ?)").run(main, NOW);
      const ids = searchMessages(db, { query: "zebra" }).hits.map((hit) => hit.message).sort();
      expect(ids).toEqual(["kept", "t"]);
    } finally {
      db.close();
    }
  });

  it("scopes before limiting and includes public replies from the selected team only", () => {
    const { db, main, team } = seed();
    try {
      db.prepare("INSERT INTO conversations (id, bot_id, kind, team_id, created_at) VALUES ('seat', 'bot-2', 'seat', ?, ?)").run(team, NOW);
      say(db, "answer", "seat", "금요일 검토", NOW, "assistant");
      say(db, "input", "seat", "금요일 private", NOW);
      say(db, "plan", "seat", "금요일 plan", NOW, "assistant");
      db.prepare("UPDATE messages SET data = ? WHERE id = 'plan'").run(JSON.stringify({ planStep: "step" }));
      say(db, "hidden", team, "금요일 hidden prompt", NOW);
      db.prepare("UPDATE messages SET data = ? WHERE id = 'hidden'").run(JSON.stringify({ turnPrompt: true }));
      for (let i = 0; i < 55; i += 1) say(db, `new-${String(i)}`, main, "금요일 검토", NOW);
      const query = "금요";
      const { hits } = searchMessages(db, { query, conversation: team, limit: 1 });
      expect(hits).toMatchObject([{ message: "answer", bot: "bot-2", conversation: "seat" }]);
      expect(searchMessages(db, { query, conversation: team }).hits).toEqual(hits);
      expect(searchMessages(db, { query, bot: "bot-2" }).hits).toEqual([]);
      expect(searchMessages(db, { query, conversation: "seat" }).hits).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("filters by bot and by date range, and caps the count", () => {
    const { db, main, other } = seed();
    try {
      say(db, "m1", main, "kiwi one", "2025-11-01T00:00:00.000Z");
      say(db, "m2", main, "kiwi two", "2025-12-01T00:00:00.000Z");
      say(db, "o1", other, "kiwi three", "2025-12-02T00:00:00.000Z");
      const ids = (params: Parameters<typeof searchMessages>[1]) => searchMessages(db, params).hits.map((hit) => hit.message);
      expect(ids({ query: "kiwi", bot: "bot-2" })).toEqual(["o1"]);
      expect(ids({ query: "kiwi", from: "2025-11-15T00:00:00.000Z" })).toEqual(["o1", "m2"]);
      expect(ids({ query: "kiwi", to: "2025-11-15T00:00:00.000Z" })).toEqual(["m1"]);
      expect(ids({ query: "kiwi", limit: 2 })).toEqual(["o1", "m2"]);
    } finally {
      db.close();
    }
  });
});
