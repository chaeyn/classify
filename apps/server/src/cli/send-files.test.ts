import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGE_ATTACHMENTS_MAX } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { readConversationPage } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { botFolder } from "../permissions/paths.js";
import { callMethod } from "./client.js";
import { run } from "./run.js";

const running: RunningDaemon[] = [];
const turns: string[] = [];

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify send with several files", () => {
  it("posts one message with every file in order and the text once", async () => {
    const fixture = await serve();
    const bot = await asBot(fixture, "shots-bot");
    for (const name of ["dark.png", "light.png", "compact.png"]) writeFileSync(join(bot.folder, name), `bytes-${name}`);

    const sent = await run(
      ["send", "--file", "dark.png", "--file", "light.png", "--file", "compact.png", "Three", "captures"],
      { env: bot.env, cwd: bot.folder, home: fixture.home },
    );
    expect(sent.stderr).toBe("");
    expect(sent.exitCode).toBe(0);

    const posts = readPage(fixture.dataDir, bot.conversation).messages.filter((item) => item.kind === "assistant");
    expect(posts).toHaveLength(1);
    const post = posts[0];
    if (post?.kind !== "assistant") throw new Error("missing post");
    expect(post.post).toBe("file");
    expect(post.text).toBe("Three captures");
    expect(post.attachments.map((item) => [item.name, item.type, item.size])).toEqual([
      ["dark.png", "image/png", "bytes-dark.png".length],
      ["light.png", "image/png", "bytes-light.png".length],
      ["compact.png", "image/png", "bytes-compact.png".length],
    ]);

    const db = openDatabase(join(fixture.dataDir, DATABASE_FILENAME));
    try {
      for (const item of post.attachments) {
        const row = db.prepare("SELECT conversation_id FROM media WHERE id = ?").get(item.media);
        if (row === undefined) throw new Error("missing media row");
        expect(text(row, "conversation_id")).toBe(bot.conversation);
      }
    } finally {
      db.close();
    }
  });

  it("posts nothing when one of the files is missing", async () => {
    const fixture = await serve();
    const bot = await asBot(fixture, "missing-bot");
    writeFileSync(join(bot.folder, "here.png"), "here");

    const sent = await run(["send", "--file", "here.png", "--file", "gone.png"], {
      env: bot.env,
      cwd: bot.folder,
      home: fixture.home,
    });
    expect(sent.exitCode).not.toBe(0);
    expect(sent.stderr).toContain("gone.png");
    expect(readPage(fixture.dataDir, bot.conversation).messages.filter((item) => item.kind === "assistant")).toEqual([]);
  });

  it("refuses a post that names both file and files, and more files than a message holds", async () => {
    const fixture = await serve();
    const bot = await asBot(fixture, "both-bot");
    writeFileSync(join(bot.folder, "a.png"), "a");
    writeFileSync(join(bot.folder, "b.png"), "b");
    const base = { text: "", key: randomUUID(), post: "file" as const };

    await expect(
      callMethod(
        fixture.daemon.socketPath,
        "conversation.post",
        { ...base, id: randomUUID(), file: "a.png", files: ["a.png", "b.png"] },
        undefined,
        bot.env,
      ),
    ).rejects.toThrow("give file or files, not both");

    const many = Array.from({ length: MESSAGE_ATTACHMENTS_MAX + 1 }, () => "a.png");
    await expect(
      callMethod(fixture.daemon.socketPath, "conversation.post", { ...base, id: randomUUID(), files: many }, undefined, bot.env),
    ).rejects.toThrow(`must have 2 to ${String(MESSAGE_ATTACHMENTS_MAX)} items`);
    expect(readPage(fixture.dataDir, bot.conversation).messages.filter((item) => item.kind === "assistant")).toEqual([]);
  });
});

async function serve(): Promise<{ daemon: RunningDaemon; dataDir: string; home: string }> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
  running.push(daemon);
  return { daemon, dataDir, home };
}

async function asBot(
  fixture: { daemon: RunningDaemon; dataDir: string; home: string },
  botId: string,
): Promise<{ conversation: string; env: NodeJS.ProcessEnv; folder: string }> {
  await callMethod(fixture.daemon.socketPath, "bot.create", { id: botId, name: "Shots bot" });
  const listed = await callMethod(fixture.daemon.socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === botId)?.id;
  if (conversation === undefined) throw new Error("missing conversation");
  const turnId = randomUUID();
  turns.push(turnId);
  const db = openDatabase(join(fixture.dataDir, DATABASE_FILENAME));
  try {
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES (?, ?, 'user', 'running', ?, '[]', 0)`,
    ).run(turnId, conversation, new Date().toISOString());
  } finally {
    db.close();
  }
  const token = beginTurnToken({ turnId, botId, conversationId: conversation });
  mkdirSync(botFolder(fixture.dataDir, botId), { recursive: true });
  return {
    conversation,
    env: { MARU_HOME: fixture.dataDir, [TURN_TOKEN_ENV]: token },
    folder: botFolder(fixture.dataDir, botId),
  };
}

function readPage(dataDir: string, conversation: string): ReturnType<typeof readConversationPage> {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return readConversationPage(db, { conversation });
  } finally {
    db.close();
  }
}
