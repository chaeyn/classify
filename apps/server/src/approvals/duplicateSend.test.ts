import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { isNearDuplicateSend, normalizeSendText, replaceDuplicateSends } from "./duplicateSend.js";

afterEach(() => {
  removeTempDirs();
});

const NOW = "2026-01-02T03:04:05.000Z";

describe("near-duplicate send text", () => {
  it("normalizes case, width, markdown, quotes, punctuation and whitespace", () => {
    expect(normalizeSendText("  **Hello** `code` — \"quote\"!  ")).toBe("hello code quote");
    expect(normalizeSendText("ＡＢＣ１２３")).toBe("abc123");
    expect(normalizeSendText("배포 123 완료!")).toBe("배포 123 완료");
    expect(normalizeSendText("Line one\n\n  line two")).toBe("line one line two");
  });

  it("matches equal text and a mangled send against its complete plain version", () => {
    expect(isNearDuplicateSend("The build passed.", "the build passed")).toBe(true);
    expect(
      isNearDuplicateSend("Your  run failed; see  for details.", "Your npm test run failed; see log.txt for details."),
    ).toBe(true);
    expect(
      isNearDuplicateSend(
        "Run , check , fix  and rerun .",
        "Run npm test, check a.ts, fix foo and rerun npm test.",
      ),
    ).toBe(true);
    expect(
      isNearDuplicateSend(
        "Here is the summary:  and  were updated. Check the  for details.",
        "Here is the summary: alpha and beta were updated. Check the report.md for details.",
      ),
    ).toBe(true);
  });

  it("matches containment with a high length ratio and close trigrams", () => {
    expect(isNearDuplicateSend("The build passed with warnings.", "The build passed with warnings. See log.")).toBe(true);
    expect(
      isNearDuplicateSend(
        "The build passed with no warnings at all.",
        "The build passed with no warning at all.",
      ),
    ).toBe(true);
    expect(isNearDuplicateSend("I will fix the bug", "I will fix the bug in auth and deploy now")).toBe(false);
  });

  it("ignores clearly different messages, short texts and empty normalization", () => {
    expect(
      isNearDuplicateSend(
        "The deploy finished successfully and the site is up.",
        "The deploy failed and the rollback is ready.",
      ),
    ).toBe(false);
    expect(isNearDuplicateSend("Yes.", "No.")).toBe(false);
    expect(isNearDuplicateSend("See you", "See you soon")).toBe(false);
    expect(isNearDuplicateSend("", "")).toBe(false);
    expect(isNearDuplicateSend("` `", "!!")).toBe(false);
    expect(isNearDuplicateSend("The quick brown fox jumps over the lazy dog.", "A completely unrelated sentence about weather.")).toBe(false);
    expect(isNearDuplicateSend("배포가 끝났습니다.", "테스트가 실패했습니다.")).toBe(false);
  });
});

describe("replaceDuplicateSends", () => {
  it("does not replace a near-duplicate from another conversation or turn", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
      ).run();
      createBot(db, { id: "bot-1", name: "One" }, NOW);
      createBot(db, { id: "bot-2", name: "Two" }, NOW);
      const conversations = listBots(db).conversations;
      const first = conversations.find((item) => item.bot === "bot-1")?.id;
      const second = conversations.find((item) => item.bot === "bot-2")?.id;
      if (first === undefined || second === undefined) throw new Error("missing conversations");
      db.prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts) VALUES
         ('turn-1', ?, 'user', 'running', ?, '[]'),
         ('turn-2', ?, 'user', 'running', ?, '[]')`,
      ).run(first, NOW, second, NOW);
      insertMessage(db, {
        id: "earlier-other",
        conversationId: second,
        kind: "progress",
        authorBotId: "bot-1",
        turnId: "turn-2",
        text: "Your npm test run failed; see log.txt for details.",
        data: { send: true },
        createdAt: NOW,
        unread: true,
      });
      insertMessage(db, {
        id: "earlier-progress-line",
        conversationId: first,
        kind: "progress",
        authorBotId: "bot-1",
        turnId: "turn-1",
        text: "Your npm test run failed; see log.txt for details.",
        data: {},
        createdAt: NOW,
        unread: false,
      });
      insertMessage(db, {
        id: "new-row",
        conversationId: first,
        kind: "progress",
        authorBotId: "bot-1",
        turnId: "turn-1",
        text: "Your  run failed; see  for details.",
        data: { send: true },
        createdAt: NOW,
        unread: true,
      });
      expect(
        replaceDuplicateSends(db, {
          conversationId: first,
          turnId: "turn-1",
          botId: "bot-1",
          newId: "new-row",
          newText: "Your  run failed; see  for details.",
          now: NOW,
        }),
      ).toEqual([]);
      for (const id of ["earlier-other", "earlier-progress-line"]) {
        const row = db.prepare("SELECT replaced_by FROM messages WHERE id = ?").get(id);
        expect(row?.["replaced_by"]).toBeNull();
      }
    } finally {
      db.close();
    }
  });
});
