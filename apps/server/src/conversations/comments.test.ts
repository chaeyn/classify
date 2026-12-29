import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MessageComment } from "@chaeyn/classify-protocol";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import {
  COMMENT_ONLY_NOTE,
  bodyWithComments,
  commentFallback,
  markedCommentsSection,
  resolveComments,
} from "./comments.js";
import { editMessage } from "./edit.js";
import { commentsOf, insertMessage, readProtocolMessage } from "./messages.js";
import { createTeam, seatOf } from "./teams.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function open(): { db: DatabaseSync; main: string } {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-a", name: "Ada", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  createBot(db, { id: "bot-b", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  const conversation = listBots(db).conversations.find((item) => item.bot === "bot-a" && item.kind === "main");
  if (conversation === undefined) throw new Error("no main conversation");
  return { db, main: conversation.id };
}

function seedMessages(db: DatabaseSync, conversation: string): void {
  insertMessage(db, {
    id: "m-person",
    conversationId: conversation,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: "Hello from the person",
    data: { attachments: [] },
    createdAt: NOW,
    unread: false,
  });
  insertMessage(db, {
    id: "m-bot",
    conversationId: conversation,
    kind: "assistant",
    authorBotId: "bot-a",
    turnId: null,
    text: "Hello from Ada",
    data: { attachments: [] },
    createdAt: NOW,
    unread: false,
  });
  insertMessage(db, {
    id: "m-event",
    conversationId: conversation,
    kind: "event",
    authorBotId: null,
    turnId: null,
    text: "system note",
    data: { type: "note" },
    createdAt: NOW,
    unread: false,
  });
}

function errorCode(work: () => void): string {
  try {
    work();
  } catch (error) {
    if (error instanceof MethodError) return error.code;
    throw error;
  }
  throw new Error("expected a MethodError");
}

describe("comment resolution", () => {
  it("trims fields, drops blank comments, resolves authors, and ignores client authors", () => {
    const { db, main } = open();
    seedMessages(db, main);
    const comments = resolveComments(
      db,
      main,
      [
        { source: "m-bot", quote: "  Hello from Ada  ", comment: "  say more  ", occurrence: 0, author: "Fake" } as unknown as {
          source: string;
          quote: string;
          comment?: string;
          occurrence?: number;
        },
        { source: "m-person", quote: " Hello from the person ", comment: "   " },
      ],
      { text: "Please update both." },
    );
    expect(comments).toEqual([
      { source: "m-bot", quote: "Hello from Ada", comment: "say more", occurrence: 0, author: "Ada" },
      { source: "m-person", quote: "Hello from the person" },
    ]);
    expect(resolveComments(db, main, [], { text: "text only" })).toEqual([]);
  });

  it("allows a comment-only message only when a comment has text", () => {
    const { db, main } = open();
    seedMessages(db, main);
    const commentOnly = resolveComments(
      db,
      main,
      [
        { source: "m-bot", quote: "Hello from Ada", comment: "change this" },
        { source: "m-person", quote: "Hello from the person" },
      ],
      { text: "" },
    );
    expect(commentOnly).toHaveLength(2);
    expect(errorCode(() => resolveComments(db, main, [{ source: "m-bot", quote: "Hello from Ada" }], { text: "" }))).toBe(
      "invalid_params",
    );
    expect(errorCode(() => resolveComments(db, main, [{ source: "m-bot", quote: "Hello from Ada", comment: "  " }], { text: "" }))).toBe(
      "invalid_params",
    );
    expect(errorCode(() => resolveComments(db, main, [], { text: "" }))).toBe("invalid_params");
    expect(resolveComments(db, main, [], { text: "", hasAttachments: true })).toEqual([]);
    expect(
      errorCode(() =>
        resolveComments(db, main, [{ source: "m-bot", quote: "Hello from Ada" }], { text: "", hasAttachments: true }),
      ),
    ).toBe("invalid_params");
  });

  it("rejects missing, foreign, and non-quotable sources with the right codes", () => {
    const { db, main } = open();
    seedMessages(db, main);
    const other = listBots(db).conversations.find((item) => item.bot === "bot-b" && item.kind === "main");
    if (other === undefined) throw new Error("no other conversation");
    insertMessage(db, {
      id: "m-other",
      conversationId: other.id,
      kind: "assistant",
      authorBotId: "bot-b",
      turnId: null,
      text: "Other answer",
      data: { attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    expect(errorCode(() => resolveComments(db, main, [{ source: "missing", quote: "x" }], { text: "hi" }))).toBe("not_found");
    expect(errorCode(() => resolveComments(db, main, [{ source: "m-other", quote: "x" }], { text: "hi" }))).toBe("not_found");
    expect(errorCode(() => resolveComments(db, main, [{ source: "m-event", quote: "system note" }], { text: "hi" }))).toBe(
      "invalid_params",
    );
  });

  it("rejects blank or over-limit fields and more than twenty comments", () => {
    const { db, main } = open();
    seedMessages(db, main);
    expect(errorCode(() => resolveComments(db, main, [{ source: "m-bot", quote: "   " }], { text: "hi" }))).toBe("invalid_params");
    expect(
      errorCode(() => resolveComments(db, main, [{ source: "m-bot", quote: "x".repeat(1001) }], { text: "hi" })),
    ).toBe("invalid_params");
    expect(
      errorCode(() =>
        resolveComments(db, main, [{ source: "m-bot", quote: "q", comment: "x".repeat(1001) }], { text: "hi" }),
      ),
    ).toBe("invalid_params");
    const many = Array.from({ length: 21 }, () => ({ source: "m-bot", quote: "q" }));
    expect(errorCode(() => resolveComments(db, main, many, { text: "hi" }))).toBe("invalid_params");
    expect(resolveComments(db, main, many.slice(0, 20), { text: "hi" })).toHaveLength(20);
  });

  it("accepts team seats of the same team and rejects another team's seat", () => {
    const { db } = open();
    createTeam(db, { id: "team-1", title: "One", coordinator: "bot-a", members: ["bot-a", "bot-b"] }, NOW);
    createTeam(db, { id: "team-2", title: "Two", coordinator: "bot-a", members: ["bot-a", "bot-b"] }, NOW);
    const seatOne = seatOf(db, "team-1", "bot-b", NOW);
    const seatTwo = seatOf(db, "team-2", "bot-b", NOW);
    insertMessage(db, {
      id: "team-answer",
      conversationId: "team-1",
      kind: "assistant",
      authorBotId: "bot-a",
      turnId: null,
      text: "Team answer",
      data: { attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "seat-answer",
      conversationId: seatOne,
      kind: "assistant",
      authorBotId: "bot-b",
      turnId: null,
      text: "Seat answer",
      data: { attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    insertMessage(db, {
      id: "other-seat-answer",
      conversationId: seatTwo,
      kind: "assistant",
      authorBotId: "bot-b",
      turnId: null,
      text: "Other seat answer",
      data: { attachments: [] },
      createdAt: NOW,
      unread: false,
    });
    const accepted = resolveComments(
      db,
      "team-1",
      [
        { source: "team-answer", quote: "Team answer", comment: "one" },
        { source: "seat-answer", quote: "Seat answer", comment: "two" },
      ],
      { text: "" },
    );
    expect(accepted.map((item) => item.source)).toEqual(["team-answer", "seat-answer"]);
    expect(errorCode(() => resolveComments(db, "team-1", [{ source: "other-seat-answer", quote: "x" }], { text: "hi" }))).toBe(
      "not_found",
    );
  });
});

describe("comment rendering", () => {
  const comments: readonly MessageComment[] = [
    { source: "m1", quote: "The weekly report goes out at 09:00.", comment: "move this to 10:00?", author: "Ada" },
    { source: "m2", quote: "keep the current retry count\n\nactually raise it", comment: "raise it to five" },
    { source: "m3", quote: "no note here" },
  ];

  it("renders numbered marked selections with blockquotes and optional comments", () => {
    expect(markedCommentsSection(comments)).toBe(
      [
        "The person marked parts of earlier messages:",
        "1. From Ada:",
        "   > The weekly report goes out at 09:00.",
        "   Comment: move this to 10:00?",
        "2. From the person:",
        "   > keep the current retry count",
        "   >",
        "   > actually raise it",
        "   Comment: raise it to five",
        "3. From the person:",
        "   > no note here",
      ].join("\n"),
    );
    expect(markedCommentsSection([])).toBe("");
  });

  it("places the block before body text and appends the note for a comment-only message", () => {
    expect(bodyWithComments(comments.slice(0, 1), "Please update.")).toBe(
      `${markedCommentsSection(comments.slice(0, 1))}\n\nPlease update.`,
    );
    expect(bodyWithComments(comments.slice(0, 1), "")).toBe(
      `${markedCommentsSection(comments.slice(0, 1))}\n\n${COMMENT_ONLY_NOTE}`,
    );
    expect(bodyWithComments([], "plain body")).toBe("plain body");
    expect(commentFallback(comments.slice(0, 1))).toBe("move this to 10:00?");
    expect(commentFallback([{ source: "m", quote: "just a quote" }])).toBe("just a quote");
  });
});

describe("stored comments and editing", () => {
  it("reads valid stored comments, skips malformed entries, and caps the list", () => {
    expect(commentsOf(undefined)).toEqual([]);
    expect(commentsOf("bad")).toEqual([]);
    expect(
      commentsOf([
        { source: "m1", quote: "q", comment: "c", author: "Ada", occurrence: 1 },
        "bad",
        { source: "m2", quote: "" },
        { source: "m3", quote: "q2" },
      ]),
    ).toEqual([
      { source: "m1", quote: "q", comment: "c", author: "Ada", occurrence: 1 },
      { source: "m3", quote: "q2" },
    ]);
    const many = Array.from({ length: 21 }, (_unused, index) => ({ source: `m${String(index)}`, quote: "q" }));
    expect(commentsOf(many)).toHaveLength(20);
  });

  it("keeps attachments and replyTo when comments are replaced or cleared", () => {
    const { db, main } = open();
    const attachment = { media: "media-1", name: "a.png", type: "image/png", size: 1 };
    const comments: MessageComment[] = [{ source: "m-source", quote: "quoted", comment: "note", author: "Ada" }];
    insertMessage(db, {
      id: "m-edit",
      conversationId: main,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "First",
      data: { attachments: [attachment], replyTo: "m-source", comments },
      createdAt: NOW,
      unread: false,
    });
    editMessage(db, { conversationId: main, messageId: "m-edit", text: "Edited", now: NOW });
    const kept = readProtocolMessage(db, "m-edit");
    expect(kept).toMatchObject({ kind: "user", text: "Edited", attachments: [attachment], replyTo: "m-source", comments });
    const replacement: MessageComment[] = [{ source: "m-source", quote: "other", comment: "new note", author: "Ada" }];
    editMessage(db, {
      conversationId: main,
      messageId: "m-edit",
      text: "",
      comments: replacement,
      now: NOW,
    });
    expect(readProtocolMessage(db, "m-edit")).toMatchObject({
      kind: "user",
      text: "",
      attachments: [attachment],
      replyTo: "m-source",
      comments: replacement,
    });
    expect(
      errorCode(() => {
        editMessage(db, {
          conversationId: main,
          messageId: "m-edit",
          text: "  ",
          comments: [{ source: "m-source", quote: "quote only" }],
          now: NOW,
        });
      }),
    ).toBe("invalid_params");
    editMessage(db, {
      conversationId: main,
      messageId: "m-edit",
      text: "Edited again",
      comments: [],
      now: NOW,
    });
    const cleared = readProtocolMessage(db, "m-edit");
    expect(cleared).toMatchObject({ kind: "user", text: "Edited again", attachments: [attachment], replyTo: "m-source" });
    expect(cleared !== null && cleared.kind === "user" ? "comments" in cleared : true).toBe(false);
    editMessage(db, {
      conversationId: main,
      messageId: "m-edit",
      text: "",
      comments: [],
      now: NOW,
    });
    expect(readProtocolMessage(db, "m-edit")).toMatchObject({ kind: "user", text: "", attachments: [attachment] });
    expect(
      errorCode(() => {
        editMessage(db, {
          conversationId: main,
          messageId: "m-edit",
          text: "",
          attachments: [],
          comments: [],
          now: NOW,
        });
      }),
    ).toBe("invalid_params");
  });

  it("falls back to the comment or quote for the newest conversation preview", () => {
    const { db, main } = open();
    insertMessage(db, {
      id: "m-empty",
      conversationId: main,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "",
      data: {
        attachments: [],
        comments: [
          { source: "m-source", quote: "quoted first", comment: "  " },
          { source: "m-source", quote: "second quote", comment: "comment fallback" },
        ],
      },
      createdAt: NOW,
      unread: false,
    });
    const listed = listBots(db).conversations.find((item) => item.id === main);
    expect(listed?.preview).toBe("comment fallback");
    insertMessage(db, {
      id: "m-quote",
      conversationId: main,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "",
      data: { attachments: [], comments: [{ source: "m-source", quote: "only a quote" }] },
      createdAt: NOW,
      unread: false,
    });
    expect(listBots(db).conversations.find((item) => item.id === main)?.preview).toBe("only a quote");
    insertMessage(db, {
      id: "m-text",
      conversationId: main,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "normal text",
      data: { attachments: [], comments: [{ source: "m-source", quote: "ignored", comment: "ignored" }] },
      createdAt: NOW,
      unread: false,
    });
    expect(listBots(db).conversations.find((item) => item.id === main)?.preview).toBe("normal text");
  });
});
