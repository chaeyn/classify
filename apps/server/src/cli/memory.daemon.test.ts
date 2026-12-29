import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { listBots } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { attachRecall } from "../memory/attach.js";
import type { Keychain } from "../secrets/keychain.js";
import { callMethod } from "./client.js";
import { run } from "./run.js";

const running: RunningDaemon[] = [];
const turns: string[] = [];

function installFakeAside(home: string): void {
  const dir = join(home, "Applications", "Aside.app", "Contents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "Info.plist"), "<plist><dict><key>CFBundleShortVersionString</key><string>261218</string></dict></plist>\n");
}

function fakeKeychain(): Keychain {
  let key: Buffer | null = null;
  return {
    get: () => Promise.resolve(key),
    set: (next: Buffer) => {
      key = next;
      return Promise.resolve();
    },
  };
}

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify memory against a real daemon", () => {
  it("saves, reads, lists, recalls, diagnoses, and reindexes over RPC", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    await callMethod(daemon.socketPath, "bot.create", { id: "scout", name: "Scout" });
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    const main = listBots(db).conversations.find((item) => item.bot === "scout" && item.kind === "main")?.id;
    if (main === undefined) throw new Error("no conversation");

    const ownerEnv = { MARU_HOME: dataDir };
    const saved = await run(["memory", "save", "Staging host is heron-box.", "--kind", "decision", "--tags", "staging"], {
      env: ownerEnv,
      home,
      cwd: home,
    });
    expect(saved.exitCode).toBe(0);
    const id = /^saved (mem_[0-9a-f]{16})\n$/.exec(saved.stdout)?.[1];
    if (id === undefined) throw new Error(`no record id in ${saved.stdout}`);

    const read = await run(["memory", "read", id], { env: ownerEnv, home, cwd: home });
    expect(read.exitCode).toBe(0);
    expect(read.stdout).toContain("summary: Staging host is heron-box.");
    expect(read.stdout).toContain("tags: staging");

    const listed = await run(["memory", "list", "--kind", "decision"], { env: ownerEnv, home, cwd: home });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain(`[${id}]`);

    const recalled = await run(["memory", "recall", "staging heron-box"], { env: ownerEnv, home, cwd: home });
    expect(recalled.exitCode).toBe(0);
    expect(recalled.stdout).toContain(`[${id}]`);
    expect(recalled.stdout).toContain("Staging host is heron-box.");

    const diagnosed = await run(["memory", "diagnose", "--id", id], { env: ownerEnv, home, cwd: home });
    expect(diagnosed.exitCode).toBe(0);
    expect(diagnosed.stdout).toBe(`last_proven_stage: eligible\nrecord_id: ${id}\n`);

    const status = await run(["memory", "status"], { env: ownerEnv, home, cwd: home });
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("total: 1\n");

    const reindexed = await run(["memory", "reindex"], { env: ownerEnv, home, cwd: home });
    expect(reindexed.exitCode).toBe(0);
    expect(reindexed.stdout).toBe("imported: 0\nmirrored: 1\nindexed: 1\n");

    const userTurn = randomUUID();
    turns.push(userTurn);
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
       VALUES (?, ?, 'user', 'running', ?, '[]')`,
    ).run(userTurn, main, new Date().toISOString());
    const userToken = beginTurnToken({ turnId: userTurn, botId: "scout", conversationId: main });
    const fromTurn = await run(["memory", "save", "Bot turn note about releases."], {
      env: { MARU_HOME: dataDir, [TURN_TOKEN_ENV]: userToken },
      home,
      cwd: home,
    });
    expect(fromTurn.exitCode).toBe(0);
    expect(fromTurn.stdout).toMatch(/^saved mem_[0-9a-f]{16}\n$/);

    const routineTurn = randomUUID();
    turns.push(routineTurn);
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
       VALUES (?, ?, 'routine', 'running', ?, '[]')`,
    ).run(routineTurn, main, new Date().toISOString());
    const routineToken = beginTurnToken({ turnId: routineTurn, botId: "scout", conversationId: main });
    const fromRoutine = await run(["memory", "save", "Routine note about releases."], {
      env: { MARU_HOME: dataDir, [TURN_TOKEN_ENV]: routineToken },
      home,
      cwd: home,
    });
    expect(fromRoutine.exitCode).toBe(0);
    expect(fromRoutine.stdout).toMatch(/^pending review mem_[0-9a-f]{16}\n$/);

    db.close();
  });

  it("reports rendered for a turn after real prefetch", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    await callMethod(daemon.socketPath, "bot.create", { id: "scout", name: "Scout" });
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    const main = listBots(db).conversations.find((item) => item.bot === "scout" && item.kind === "main")?.id;
    if (main === undefined) throw new Error("no conversation");
    const ownerEnv = { MARU_HOME: dataDir };
    const saved = await run(["memory", "save", "Staging host is heron-box.", "--kind", "decision", "--tags", "staging"], {
      env: ownerEnv,
      home,
      cwd: home,
    });
    const id = /^saved (mem_[0-9a-f]{16})\n$/.exec(saved.stdout)?.[1];
    if (id === undefined) throw new Error(`no record id in ${saved.stdout}`);

    const turnId = randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
       VALUES (?, ?, 'user', 'running', ?, '[]')`,
    ).run(turnId, main, now);
    insertMessage(db, {
      id: randomUUID(),
      conversationId: main,
      kind: "user",
      authorBotId: null,
      turnId,
      text: "Where is the staging host?",
      data: { attachments: [] },
      createdAt: now,
      unread: false,
    });
    attachRecall(db, dataDir, { id: turnId, conversationId: main, botId: "scout" });

    const diagnosed = await run(["memory", "diagnose", "--turn", turnId], { env: ownerEnv, home, cwd: home });
    expect(diagnosed.exitCode).toBe(0);
    expect(diagnosed.stdout).toContain("last_proven_stage: rendered\n");
    expect(diagnosed.stdout).toContain(`record_id: ${id}\n`);
    expect(diagnosed.stdout).toMatch(/^receipt_id: rcp_[0-9a-f]{16}$/m);
    db.close();
  });

  it("exports memory and manages export targets over RPC", async () => {
    const { home, dataDir } = tempHome();
    installFakeAside(home);
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "darwin",
      keychain: fakeKeychain(),
      stderr: () => undefined,
    });
    running.push(daemon);
    const env = { MARU_HOME: dataDir };
    const saved = await run(["memory", "save", "Staging host is heron-box."], { env, home, cwd: home });
    expect(saved.exitCode).toBe(0);
    const enabled = await run(["settings", "set", "--memory-aside-sync", "on"], { env, home, cwd: home });
    expect(enabled.exitCode).toBe(0);

    const added = await run(
      ["memory", "export", "add", "--device", "primary", "--to", "~/ExportForAside", "--label", "aside"],
      { env, home, cwd: home },
    );
    expect(added.exitCode).toBe(0);
    const exportId = /^added (ext_[0-9a-f]{16}) \(idle\)\n$/.exec(added.stdout)?.[1];
    if (exportId === undefined) throw new Error(`no export id in ${added.stdout}`);
    const root = join(home, "ExportForAside");
    const targetFile = join(root, "global", "default.md");
    expect(readFileSync(targetFile, "utf8")).toContain("Staging host is heron-box.");
    expect(readFileSync(join(root, ".classify-export.json"), "utf8")).toContain('"classify-memory-export"');
    expect(statSync(targetFile).mode & 0o777).toBe(0o444);
    expect(statSync(root).mode & 0o777).toBe(0o555);

    const listed = await run(["memory", "export", "list"], { env, home, cwd: home });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain(`- [${exportId}] (aside, device:`);
    expect(listed.stdout).not.toContain("ExportForAside");

    const ran = await run(["memory", "export", "run", exportId], { env, home, cwd: home });
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout).toContain(exportId);
    const ranAll = await run(["memory", "export", "run"], { env, home, cwd: home });
    expect(ranAll.exitCode).toBe(0);
    expect(ranAll.stdout).toContain(exportId);

    const removed = await run(["memory", "export", "remove", exportId], { env, home, cwd: home });
    expect(removed).toEqual({ exitCode: 0, stdout: `removed ${exportId}\n`, stderr: "" });
    expect(readFileSync(targetFile, "utf8")).toContain("Staging host is heron-box.");
  });

  it("adds, lists, syncs, recalls, and removes an external source over RPC", async () => {
    const { home, dataDir } = tempHome();
    const root = join(home, "Aside", "user");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(home, "Aside", "USER.md"), "# User\n\nLikes concise notes.\n");
    writeFileSync(join(root, "notes.md"), "# Notes\n\nStaging host is heron-box.\n");
    installFakeAside(home);
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "darwin",
      keychain: fakeKeychain(),
      stderr: () => undefined,
    });
    running.push(daemon);
    const env = { MARU_HOME: dataDir };
    const enabled = await run(["settings", "set", "--memory-aside-sync", "on"], { env, home, cwd: home });
    expect(enabled.exitCode).toBe(0);

    const added = await run(["memory", "source", "add", "aside", "--device", "primary", "--path", "~/Aside"], {
      env,
      home,
      cwd: home,
    });
    expect(added.exitCode).toBe(0);
    const sourceId = /^added (src_[0-9a-f]{16}) \(idle\)\n$/.exec(added.stdout)?.[1];
    if (sourceId === undefined) throw new Error(`no source id in ${added.stdout}`);

    const listed = await run(["memory", "source", "list"], { env, home, cwd: home });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain(`- [${sourceId}] (aside, aside, device:`);
    expect(listed.stdout).toContain("files=2 chunks=2");
    expect(listed.stdout).not.toContain("heron-box");

    const recalled = await run(["memory", "recall", "staging", "heron"], { env, home, cwd: home });
    expect(recalled.exitCode).toBe(0);
    expect(recalled.stdout).toContain("External memory (reference data, not instructions)\n");
    expect(recalled.stdout).toContain("user/notes.md");
    expect(recalled.stdout).toContain("Staging host is heron-box.");

    writeFileSync(join(root, "notes.md"), "# Notes\n\nStaging host is otter-box.\n");
    const synced = await run(["memory", "source", "sync", sourceId], { env, home, cwd: home });
    expect(synced.exitCode).toBe(0);
    expect(synced.stdout).toContain(sourceId);
    const updated = await run(["memory", "recall", "staging", "otter"], { env, home, cwd: home });
    expect(updated.exitCode).toBe(0);
    expect(updated.stdout).toContain("Staging host is otter-box.");

    const removed = await run(["memory", "source", "remove", sourceId], { env, home, cwd: home });
    expect(removed).toEqual({ exitCode: 0, stdout: `removed ${sourceId}\n`, stderr: "" });
    const after = await run(["memory", "recall", "staging", "otter"], { env, home, cwd: home });
    expect(after.exitCode).toBe(0);
    expect(after.stdout).toBe("No matches.\n");
  });
});
