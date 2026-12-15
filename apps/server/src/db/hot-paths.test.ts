import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { insertMessage, listStoredMessages } from "../conversations/messages.js";
import { migrate, openDatabase } from "./database.js";
import { removeTempDirs, tempDatabaseFile } from "./temp-database.test-util.js";

afterEach(() => {
  removeTempDirs();
});

const NOW = "2026-01-02T03:04:05.000Z";
const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HOT_STATEMENTS: readonly { readonly file: string; readonly sql: string; readonly index: string }[] = [
  {
    file: "conversations/handoff.ts",
    sql: "SELECT id, conversation_id, data FROM messages WHERE turn_id = ? AND kind = 'event'",
    index: "messages_turn",
  },
  {
    file: "conversations/handoff.ts",
    sql: "SELECT id, data FROM messages WHERE turn_id = ? AND kind = 'user' LIMIT 1",
    index: "messages_turn",
  },
  {
    file: "memory/attach.ts",
    sql: "SELECT id, text, data FROM messages WHERE turn_id = ? AND kind = 'user' ORDER BY seq DESC LIMIT 1",
    index: "messages_turn",
  },
  {
    file: "loop/engine.ts",
    sql: "SELECT id, data FROM messages WHERE turn_id = ? AND kind = 'step'",
    index: "messages_turn",
  },
  {
    file: "conversations/messages.ts",
    sql: "SELECT id FROM turns WHERE conversation_id = ? AND status = 'running'",
    index: "turns_running",
  },
  {
    file: "loop/engine.ts",
    sql: "SELECT id FROM turns WHERE status = 'running' AND queued = 0",
    index: "turns_running",
  },
  {
    file: "loop/engine.ts",
    sql: `SELECT conversation_id FROM turns WHERE status = 'interrupted' AND interrupt_reason = 'restart'
          UNION
          SELECT conversation_id FROM turns WHERE status = 'running' AND queued = 1`,
    index: "turns_restart",
  },
  {
    file: "conversations/choice.ts",
    sql: `SELECT id, data FROM messages
          WHERE conversation_id = ? AND kind = 'assistant' AND replaced_by IS NULL
            AND json_extract(data, '$.choice') IS NOT NULL`,
    index: "messages_choice",
  },
  {
    file: "conversations/route.ts",
    sql: `SELECT id FROM messages
          WHERE conversation_id = ? AND kind = 'user' AND json_extract(data, '$.route.expiresAt') IS NOT NULL`,
    index: "messages_route",
  },
  {
    file: "conversations/route.ts",
    sql: "SELECT id, json_extract(data, '$.route.expiresAt') AS at FROM messages WHERE kind = 'user' AND json_extract(data, '$.route.expiresAt') IS NOT NULL",
    index: "messages_route",
  },
  {
    file: "conversations/handoff.ts",
    sql: `SELECT json_extract(data, '$.from') AS from_id
          FROM messages
          WHERE conversation_id = ?
            AND kind = 'event'
            AND json_extract(data, '$.type') = 'bot-message'
            AND json_extract(data, '$.handoff.source') IS NOT NULL
            AND json_extract(data, '$.handoff.reply') IS NULL`,
    index: "messages_handoff",
  },
  {
    file: "workers/pane-stream.ts",
    sql: `SELECT workers.id AS id FROM workers
          JOIN devices ON devices.id = workers.device_id
          WHERE devices.kind IN ('primary', 'ssh') AND devices.revoked_at IS NULL
            AND workers.status = 'running'
            AND workers.tmux_target IS NOT NULL
            AND workers.engine IN ('claude', 'claude-code')
          ORDER BY workers.id`,
    index: "workers_running",
  },
  {
    file: "conversations/reactions.ts",
    sql: `SELECT r.emoji AS emoji, r.message_id AS message_id
          FROM reactions AS r
          JOIN messages AS m ON m.id = r.message_id
          WHERE m.conversation_id = ?
            AND r.actor = 'user'
            AND r.removed_at IS NULL
            AND r.created_at < ?
            AND r.created_at > ?
          ORDER BY r.created_at, r.message_id, r.emoji`,
    index: "reactions_actor_time (actor=? AND created_at>? AND created_at<?)",
  },
  {
    file: "routines/routines.ts",
    sql: `SELECT status, ended_at FROM routine_runs
          WHERE routine_id = ? AND ended_at IS NOT NULL AND status IN ('done', 'error', 'quiet')
          ORDER BY ended_at DESC LIMIT 1`,
    index: "routine_runs_ended",
  },
  {
    file: "memory/recall.ts",
    sql: `SELECT m.seq AS seq, m.kind AS kind, m.text AS text, m.created_at AS created_at, m.author_bot_id AS author
          FROM messages_fts
          CROSS JOIN messages AS m ON m.rowid = messages_fts.rowid
          WHERE messages_fts MATCH ? AND m.conversation_id = ? AND m.seq <= ? AND m.replaced_by IS NULL
            AND ((m.kind = 'user' AND m.author_bot_id IS NULL AND COALESCE(json_extract(m.data, '$.route.hidden'), 0) = 0)
              OR (m.kind = 'assistant' AND COALESCE(json_extract(m.data, '$.post'), 'reply') = 'reply'))
          ORDER BY bm25(messages_fts), m.seq DESC
          LIMIT ?`,
    index: "SEARCH m USING INTEGER PRIMARY KEY (rowid=?)",
  },
];

function squash(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

describe("hot-path statements", () => {
  it.each(HOT_STATEMENTS)("$index serves the statement in $file", ({ file, sql, index }) => {
    expect(squash(readFileSync(path.join(src, file), "utf8"))).toContain(squash(sql));
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((row) => String(row["detail"]));
      expect(plan.join("\n")).toContain(index);
      expect(plan.filter((detail) => /^SCAN (messages|turns|workers|routine_runs)\b(?! USING)/.test(detail))).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("lists artifacts from the messages that carry attachments", async () => {
    const { listArtifacts } = await import("../media/artifact-list.js");
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      const seen: string[] = [];
      const prepare = db.prepare.bind(db);
      db.prepare = (sql: string) => {
        seen.push(sql);
        return prepare(sql);
      };
      listArtifacts(db, {});
      const list = seen.find((sql) => sql.includes("json_each(messages.data, '$.attachments')"));
      if (list === undefined) throw new Error("no artifact list statement");
      const plan = prepare(`EXPLAIN QUERY PLAN ${list}`)
        .all()
        .map((row) => String(row["detail"]));
      expect(plan.join("\n")).toContain("messages_attachments");
    } finally {
      db.close();
    }
  });
});

describe("listStoredMessages", () => {
  it("returns only the rows after the given seq", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      createBot(db, { id: "bot-1", name: "Bot" }, NOW);
      const conversation = listBots(db).conversations[0];
      if (conversation === undefined) throw new Error("no conversation");
      for (let index = 1; index <= 6; index += 1) {
        insertMessage(db, {
          id: `m-${String(index)}`,
          conversationId: conversation.id,
          kind: "user",
          authorBotId: null,
          text: `message ${String(index)}`,
          data: {},
          turnId: null,
          createdAt: NOW,
          unread: false,
        });
      }
      const seqs = (afterSeq?: number | null): number[] => listStoredMessages(db, conversation.id, afterSeq).map((row) => row.message.seq);
      expect(seqs()).toEqual([1, 2, 3, 4, 5, 6]);
      expect(seqs(null)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(seqs(4)).toEqual([5, 6]);
      expect(seqs(6)).toEqual([]);
    } finally {
      db.close();
    }
  });
});
