import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot } from "../bots/bots.js";
import { insertMessage, type NewMessage } from "../conversations/messages.js";
import { eventsAfter, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { setHidden } from "../prefs/prefs.js";
import { renderEvent } from "../protocol/events.js";
import { writeTurnNotice } from "./notice.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];
let keys = 0;

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  createBot(db, { id: "bot-1", name: "Bot", conversation: "main-1" }, NOW);
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('team-1', 'bot-1', 'team', ?)").run(NOW);
  db.prepare(
    "INSERT INTO conversations (id, bot_id, kind, team_id, created_at) VALUES ('seat-1', 'bot-1', 'seat', 'team-1', ?)",
  ).run(NOW);
  return db;
}

function hide(db: DatabaseSync, hidden: readonly string[]): void {
  keys += 1;
  setHidden(db, { hidden: [...hidden], key: `hide-${String(keys)}` }, NOW);
}

function reply(conversationId: string, id: string): NewMessage {
  return {
    id,
    conversationId,
    kind: "assistant",
    authorBotId: "bot-1",
    turnId: null,
    text: "Reply line\nmore",
    data: { post: "reply", attachments: [], model: null },
    createdAt: NOW,
    unread: true,
  };
}

function emit(db: DatabaseSync, message: NewMessage): readonly string[] {
  const before = eventsAfter(db, 0).at(-1)?.seq ?? 0;
  insertMessage(db, message);
  writeTurnNotice(db, message.conversationId, message.id, NOW);
  return eventsAfter(db, before)
    .filter((event) => event.type === "notice")
    .flatMap((event) => {
      const frame = renderEvent(db, event);
      return frame?.event === "notice" ? [frame.data.kind] : [];
    });
}

describe("writeTurnNotice", () => {
  it("skips a reply in a hidden bot's main conversation and keeps it when unhidden", () => {
    const db = open();
    hide(db, ["bot-1"]);
    expect(emit(db, reply("main-1", "hidden-reply"))).toEqual([]);
    hide(db, []);
    expect(emit(db, reply("main-1", "shown-reply"))).toEqual(["reply"]);
  });

  it("keeps failed, input, and approval notices in a hidden bot's main conversation", () => {
    const db = open();
    hide(db, ["bot-1"]);
    expect(
      emit(db, {
        id: "failed",
        conversationId: "main-1",
        kind: "event",
        authorBotId: null,
        turnId: null,
        text: "the turn failed",
        data: { type: "turn-failed" },
        createdAt: NOW,
        unread: false,
      }),
    ).toEqual(["failed"]);
    expect(
      emit(db, {
        id: "input",
        conversationId: "main-1",
        kind: "assistant",
        authorBotId: "bot-1",
        turnId: null,
        text: "Pick one",
        data: {
          post: "reply",
          attachments: [],
          model: null,
          choice: {
            question: "Pick one",
            options: [
              { key: "A", label: "Yes" },
              { key: "B", label: "No" },
            ],
          },
        },
        createdAt: NOW,
        unread: true,
      }),
    ).toEqual(["input"]);
    expect(
      emit(db, {
        id: "approval",
        conversationId: "main-1",
        kind: "assistant",
        authorBotId: "bot-1",
        turnId: null,
        text: "Run a command",
        data: {
          post: "reply",
          attachments: [],
          model: null,
          run: { command: "ls", reason: "Check", binding: "a".repeat(64), approval: "appr-1" },
        },
        createdAt: NOW,
        unread: true,
      }),
    ).toEqual(["approval"]);
  });

  it("keeps replies in a hidden bot's team conversation and seat", () => {
    const db = open();
    hide(db, ["bot-1"]);
    expect(emit(db, reply("team-1", "team-reply"))).toEqual(["reply"]);
    expect(emit(db, reply("seat-1", "seat-reply"))).toEqual(["reply"]);
    const rows = eventsAfter(db, 0).filter((event) => event.type === "notice");
    const conversations = rows.flatMap((event) => {
      const frame = renderEvent(db, event);
      return frame?.event === "notice" ? [frame.data.conversation] : [];
    });
    expect(conversations).toEqual(["team-1", "team-1"]);
  });
});
