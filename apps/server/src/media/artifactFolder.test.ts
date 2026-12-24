import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { readConversationPage } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { botFolder } from "../permissions/paths.js";
import { collectArtifactFolder } from "./artifactFolder.js";
import { mediaPath } from "./store.js";

const dirs: string[] = [];
const running: RunningDaemon[] = [];
const turns: string[] = [];

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-artifact-folder-"));
  dirs.push(dir);
  return dir;
}

function folderWith(dir: string, files: Readonly<Record<string, string>>): string {
  const root = join(dir, "board");
  mkdirSync(root, { recursive: true });
  for (const [path, body] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, body);
  }
  return root;
}

describe("collectArtifactFolder", () => {
  it("lists regular files, including hidden ones, and requires index.html", async () => {
    const dir = scratch();
    const root = folderWith(dir, { "index.html": "<p>hi</p>", "js/app.js": "1", ".hidden": "h" });
    const files = await collectArtifactFolder({ root, limitBytes: 100, secretsPath: join(dir, "missing.enc") });
    expect(files.map((file) => file.path)).toEqual([".hidden", "index.html", "js/app.js"]);

    const nested = join(dir, "nested");
    mkdirSync(join(nested, "sub"), { recursive: true });
    writeFileSync(join(nested, "sub", "index.html"), "x");
    await expect(
      collectArtifactFolder({ root: nested, limitBytes: 100, secretsPath: join(dir, "missing.enc") }),
    ).rejects.toThrow("the folder has no index.html");

    const named = join(dir, "named");
    mkdirSync(join(named, "index.html"), { recursive: true });
    writeFileSync(join(named, "index.html", "page.txt"), "x");
    await expect(
      collectArtifactFolder({ root: named, limitBytes: 100, secretsPath: join(dir, "missing.enc") }),
    ).rejects.toThrow("the folder has no index.html");
  });

  it("stores a Korean file name as NFC", async () => {
    const composed = "계획.js";
    const decomposed = composed.normalize("NFD");
    expect(decomposed).not.toBe(composed);
    const dir = scratch();
    const root = folderWith(dir, { "index.html": "<p>hi</p>", [decomposed]: "1" });
    const files = await collectArtifactFolder({ root, limitBytes: 100, secretsPath: join(dir, "missing.enc") });
    expect(files.map((file) => file.path).sort()).toEqual(["index.html", composed]);
    const korean = files.find((file) => file.path === composed);
    expect(korean?.absolute.endsWith(decomposed)).toBe(true);
  });

  it("refuses a folder over either limit", async () => {
    const dir = scratch();
    const root = folderWith(dir, { "index.html": "12345", "app.js": "123456" });
    await expect(
      collectArtifactFolder({ root, limitBytes: 10, secretsPath: join(dir, "missing.enc") }),
    ).rejects.toThrow("the folder is over the size limit");
    const exact = await collectArtifactFolder({ root, limitBytes: 11, secretsPath: join(dir, "missing.enc") });
    expect(exact).toHaveLength(2);

    const many = join(dir, "many");
    mkdirSync(many);
    writeFileSync(join(many, "index.html"), "x");
    for (let index = 0; index < 200; index += 1) writeFileSync(join(many, `f${String(index)}.txt`), "x");
    await expect(
      collectArtifactFolder({ root: many, limitBytes: 10_000, secretsPath: join(dir, "missing.enc") }),
    ).rejects.toThrow("the folder has more than 200 files");
  });

  it("refuses a symlink that leaves the folder, a symlink inside it, and the secrets file", async () => {
    const dir = scratch();
    const root = folderWith(dir, { "index.html": "<p></p>" });
    writeFileSync(join(dir, "outside.txt"), "nope");
    symlinkSync(join(dir, "outside.txt"), join(root, "leak.txt"));
    await expect(
      collectArtifactFolder({ root, limitBytes: 100, secretsPath: join(dir, "secrets.enc") }),
    ).rejects.toThrow("a symlink points outside the folder: leak.txt");
    rmSync(join(root, "leak.txt"));

    symlinkSync(join(root, "index.html"), join(root, "alias.html"));
    await expect(
      collectArtifactFolder({ root, limitBytes: 100, secretsPath: join(dir, "secrets.enc") }),
    ).rejects.toThrow("the folder may only contain regular files");
    rmSync(join(root, "alias.html"));

    const secrets = join(dir, "secrets.enc");
    writeFileSync(secrets, "sealed");
    symlinkSync(secrets, join(root, "sealed.enc"));
    await expect(collectArtifactFolder({ root, limitBytes: 100, secretsPath: secrets })).rejects.toThrow(
      "refusing to copy the secrets file",
    );
    rmSync(join(root, "sealed.enc"));

    linkSync(secrets, join(root, "hard.bin"));
    await expect(collectArtifactFolder({ root, limitBytes: 100, secretsPath: secrets })).rejects.toThrow(
      "refusing to copy the secrets file",
    );
    rmSync(join(root, "hard.bin"));

    execFileSync("mkfifo", [join(root, "pipe")]);
    await expect(collectArtifactFolder({ root, limitBytes: 100, secretsPath: secrets })).rejects.toThrow(
      "the folder may only contain regular files",
    );
  });

  it("refuses a file name that contains a control character", async () => {
    const dir = scratch();
    const root = folderWith(dir, { "index.html": "x" });
    writeFileSync(join(root, "bad\nname.txt"), "x");
    await expect(
      collectArtifactFolder({ root, limitBytes: 100, secretsPath: join(dir, "secrets.enc") }),
    ).rejects.toThrow("a file name is not allowed");
  });
});

describe("maru send --file of a folder", () => {
  it("sends the folder as one artifact and refuses a folder that is not one", async () => {
    const fixture = await serve();
    const bot = await asBot(fixture, "folder-bot");
    const board = join(bot.folder, "board");
    mkdirSync(join(board, "js"), { recursive: true });
    const index = "<!doctype html><title>Board</title>";
    const script = "window.board=1";
    writeFileSync(join(board, "index.html"), index);
    writeFileSync(join(board, "js", "app.js"), script);
    writeFileSync(join(board, "data.json"), "{\"n\":3}");
    writeFileSync(join(board, "js", "copy.js"), script);

    const sent = await run(["send", "--file", "board", "A board"], { env: bot.env, cwd: bot.folder, home: fixture.home });
    expect(sent.exitCode).toBe(0);
    const page = readPage(fixture.dataDir, bot.conversation);
    const message = page.messages.find((item) => item.kind === "assistant" && item.text === "A board");
    if (message?.kind !== "assistant") throw new Error("missing folder post");
    const attachment = message.attachments[0];
    if (attachment === undefined) throw new Error("missing attachment");
    expect(attachment.name).toBe("board");
    expect(attachment.type).toBe("text/html");
    expect(attachment.files?.map((file) => file.path)).toEqual(["data.json", "index.html", "js/app.js", "js/copy.js"]);
    const indexFile = attachment.files?.find((file) => file.path === "index.html");
    const app = attachment.files?.find((file) => file.path === "js/app.js");
    const copy = attachment.files?.find((file) => file.path === "js/copy.js");
    expect(attachment.media).toBe(indexFile?.mediaId);
    expect(app?.mediaId).toBe(copy?.mediaId);
    expect(app?.mimeType).toBe("text/javascript");
    expect(attachment.files?.find((file) => file.path === "data.json")?.mimeType).toBe("application/json");
    expect(attachment.size).toBe(index.length + script.length + script.length + "{\"n\":3}".length);
    expect(readFileSync(mediaPath(fixture.dataDir, attachment.media), "utf8")).toBe(index);

    const db = openDatabase(join(fixture.dataDir, DATABASE_FILENAME));
    try {
      const ids = new Set(attachment.files?.map((file) => file.mediaId));
      for (const id of ids) {
        const row = db.prepare("SELECT conversation_id FROM media WHERE id = ?").get(id);
        if (row === undefined) throw new Error("missing media row");
        expect(text(row, "conversation_id")).toBe(bot.conversation);
      }
    } finally {
      db.close();
    }

    writeFileSync(join(bot.folder, "note.txt"), "hello");
    const single = await run(["send", "--file", "note.txt", "notes"], { env: bot.env, cwd: bot.folder, home: fixture.home });
    expect(single.exitCode).toBe(0);
    const note = readPage(fixture.dataDir, bot.conversation).messages.find(
      (item) => item.kind === "assistant" && item.text === "notes",
    );
    if (note?.kind !== "assistant") throw new Error("missing note");
    expect(note.attachments[0]).not.toHaveProperty("files");

    mkdirSync(join(bot.folder, "empty"));
    const missing = await run(["send", "--file", "empty"], { env: bot.env, cwd: bot.folder, home: fixture.home });
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr).toContain("the folder has no index.html");

    const linked = join(bot.folder, "linked");
    mkdirSync(linked);
    writeFileSync(join(linked, "index.html"), "x");
    writeFileSync(join(fixture.home, "outside.txt"), "nope");
    symlinkSync(join(fixture.home, "outside.txt"), join(linked, "leak.txt"));
    const leaked = await run(["send", "--file", "linked"], { env: bot.env, cwd: bot.folder, home: fixture.home });
    expect(leaked.exitCode).not.toBe(0);
    expect(leaked.stderr).toContain("a symlink points outside the folder: leak.txt");
  });

  it("refuses a folder over the size limit with a clear message", async () => {
    const fixture = await serve(8);
    const bot = await asBot(fixture, "limit-bot");
    const root = join(bot.folder, "big");
    mkdirSync(root);
    writeFileSync(join(root, "index.html"), "12345");
    writeFileSync(join(root, "app.js"), "1234");
    const over = await run(["send", "--file", "big"], { env: bot.env, cwd: bot.folder, home: fixture.home });
    expect(over.exitCode).not.toBe(0);
    expect(over.stderr).toContain("the folder is over the size limit");
  });
});

async function serve(mediaLimitBytes?: number): Promise<{ daemon: RunningDaemon; dataDir: string; home: string }> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    stderr: () => undefined,
    ...(mediaLimitBytes === undefined ? {} : { mediaLimitBytes }),
  });
  running.push(daemon);
  return { daemon, dataDir, home };
}

async function asBot(
  fixture: { daemon: RunningDaemon; dataDir: string; home: string },
  botId: string,
): Promise<{ conversation: string; env: NodeJS.ProcessEnv; folder: string }> {
  await callMethod(fixture.daemon.socketPath, "bot.create", { id: botId, name: "Folder bot" });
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
