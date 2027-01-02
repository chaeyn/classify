import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME, LOG_DIRNAME, SOCKET_FILENAME, permissionBits } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { SCHEMA_VERSION } from "../db/schema.js";
import { SECRETS_FILENAME } from "../secrets/names.js";
import { backupData } from "./backup.js";

const MESSAGE = "backup-message-text";
const BOT_FILE = "bot-folder-fact";
const PLUGIN_FILE = "{\"name\":\"demo\"}\n";
const TEAM_RULE = "Test rule for backup.";
const running: RunningDaemon[] = [];

const WRITER_SOURCE = `
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";

if (parentPort === null) throw new Error("missing parent port");
const parent = parentPort;
const db = new DatabaseSync(workerData.filename, { timeout: 5000 });
db.exec("PRAGMA busy_timeout = 5000");
const current = db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE conversation_id = ?").get(workerData.conversationId);
if (current === undefined) throw new Error("missing seq");
let seq = Number(current.seq);
let stop = false;
parent.on("message", (message) => {
  if (message === "stop") stop = true;
});
const insert = db.prepare("INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, ?, 'user', ?, ?)");
let committed = 0;
while (!stop) {
  seq += 1;
  committed += 1;
  db.exec("BEGIN IMMEDIATE");
  try {
    insert.run("worker-" + String(committed), workerData.conversationId, seq, "worker-commit", "2026-01-01T00:00:00.000Z");
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  if (committed === 1) parent.postMessage("ready");
  await new Promise((resolve) => setImmediate(resolve));
}
db.close();
parent.postMessage("done");
parent.close();
`;

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("maru backup and restore", () => {
  it("backs up a live database and restores that file onto a fresh directory", async () => {
    const seeded = await seed();
    const file = join(seeded.home, "live.tar");
    const writer = startWriter(seeded.home, join(seeded.dataDir, DATABASE_FILENAME), seeded.conversationId);
    try {
      await writer.ready;
      const backed = await run(["backup", file], { env: seeded.env, home: seeded.home, platform: "linux" });
      expect(backed).toMatchObject({ exitCode: 0, stderr: "" });
    } finally {
      await writer.stop();
    }

    const listing = execFileSync("tar", ["-tf", file], { encoding: "utf8" });
    expect(listing).not.toContain("secrets.enc");
    expect(listing).not.toContain("server.key");
    expect(listing).not.toContain("server-noise.key");
    expect(listing).not.toContain("server.sock");
    expect(listing).not.toContain("logs/");
    expect(listing).not.toContain("maru.db-wal");
    expect(listing).not.toContain("maru.db-shm");
    expect(listing).toContain("bots/");
    expect(listing).toContain("teams/");
    expect(listing).toContain("plugins/");
    expect(listing).toContain("plugins/blank/");
    const extracted = join(seeded.home, "extracted");
    mkdirSync(extracted);
    execFileSync("tar", ["-xf", file, "-C", extracted]);
    expect(integrity(join(extracted, DATABASE_FILENAME))).toBe("ok");

    await seeded.daemon.close();
    const restored = join(seeded.home, "restored");
    const first = await run(["restore", file], { env: { MARU_HOME: restored }, home: seeded.home, platform: "linux" });
    expect(first).toMatchObject({ exitCode: 0, stderr: "" });
    expect(messageText(restored, "msg-1")).toBe(MESSAGE);
    expect(conversationId(restored, seeded.conversationId)).toBe(seeded.conversationId);
    expect(readFileSync(join(restored, "bots", "bot-1", "memory", "facts.md"), "utf8")).toBe(BOT_FILE);
    expect(readFileSync(join(restored, "teams", "team-1", "memory", "facts.md"), "utf8")).toContain(`- ${TEAM_RULE} (as of `);
    expect(readFileSync(join(restored, "plugins", "demo", "plugin.json"), "utf8")).toBe(PLUGIN_FILE);
    expect(existsSync(join(restored, "plugins", "blank"))).toBe(true);
    expect(lstatSync(join(restored, "plugins", "blank")).isDirectory()).toBe(true);
    expect(existsSync(join(restored, SECRETS_FILENAME))).toBe(false);
    expect(existsSync(join(restored, "server.key"))).toBe(false);
    expect(existsSync(join(restored, "server-noise.key"))).toBe(false);
    expect(permissionBits(lstatSync(join(restored, "bots", "bot-1", "memory", "facts.md")).mode)).toBe(seeded.factMode);
    const before = filesUnder(restored);
    const second = await run(["restore", file], { env: { MARU_HOME: restored }, home: seeded.home, platform: "linux" });
    expect(second).toMatchObject({ exitCode: 0, stderr: "" });
    expect(filesUnder(restored)).toEqual(before);
    expect(readdirSync(seeded.home).some((name) => name.startsWith("restored.aside-"))).toBe(false);
    expect(existsSync(join(seeded.home, "restored.restore.lock"))).toBe(false);

    const daemon = await startDaemon({
      dataDir: restored,
      home: seeded.home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
    });
    running.push(daemon);
    const status = await run(["status"], { env: { MARU_HOME: restored }, home: seeded.home, platform: "linux" });
    expect(status.exitCode).toBe(0);
  });

  it("drops secrets.enc from a hand-built archive", async () => {
    const seeded = await seed();
    const file = join(seeded.home, "base.tar");
    const backed = await run(["backup", file], { env: seeded.env, home: seeded.home, platform: "linux" });
    expect(backed.exitCode).toBe(0);
    await seeded.daemon.close();
    const packed = join(seeded.home, "packed");
    mkdirSync(packed);
    execFileSync("tar", ["-xf", file, "-C", packed]);
    writeFileSync(join(packed, SECRETS_FILENAME), "hand-secret\n");
    const hand = join(seeded.home, "hand.tar");
    execFileSync("tar", ["--format=ustar", "-cf", hand, "-C", packed, "."]);
    const restored = join(seeded.home, "restored");
    const result = await run(["restore", hand], { env: { MARU_HOME: restored }, home: seeded.home, platform: "linux" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(existsSync(join(restored, SECRETS_FILENAME))).toBe(false);
    expect(messageText(restored, "msg-1")).toBe(MESSAGE);
  });

  it("refuses a newer schema without changing the destination", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    await daemon.close();
    const pack = join(home, "pack");
    mkdirSync(pack);
    copyFileSync(join(dataDir, DATABASE_FILENAME), join(pack, DATABASE_FILENAME));
    const db = new DatabaseSync(join(pack, DATABASE_FILENAME));
    try {
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', ?)").run(
        SCHEMA_VERSION + 1,
        "2026-01-01T00:00:00.000Z",
      );
    } finally {
      db.close();
    }
    const archive = join(home, "newer.tar");
    execFileSync("tar", ["--format=ustar", "-cf", archive, "-C", pack, DATABASE_FILENAME]);
    const dest = join(home, "dest");
    mkdirSync(dest);
    writeFileSync(join(dest, "canary.txt"), "canary-bytes");
    const result = await run(["restore", archive], { env: { MARU_HOME: dest }, home, platform: "linux" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("newer than this build");
    expect(readFileSync(join(dest, "canary.txt"), "utf8")).toBe("canary-bytes");
  });

  it("refuses restore while the server is running", async () => {
    const seeded = await seed();
    const file = join(seeded.home, "live.tar");
    const backed = await run(["backup", file], { env: seeded.env, home: seeded.home, platform: "linux" });
    expect(backed.exitCode).toBe(0);
    const result = await run(["restore", file], { env: seeded.env, home: seeded.home, platform: "linux" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("server is running");
    expect(messageText(seeded.dataDir, "msg-1")).toBe(MESSAGE);
    const status = await run(["status"], { env: seeded.env, home: seeded.home, platform: "linux" });
    expect(status.exitCode).toBe(0);
  });

  it("keeps links and long paths, leaves out scratch folders, and carries a bot's memory", async () => {
    const seeded = await seed();
    await seeded.daemon.close();
    const longDir = `claude-accounts/acct-1/skills/synced/${"a".repeat(36)}_${"b".repeat(36)}/docx/scripts/office/${"s".repeat(60)}`;
    const longFile = `${longDir}/${"f".repeat(245 - longDir.length - 1)}`;
    mkdirSync(join(seeded.dataDir, longDir), { recursive: true });
    writeFileSync(join(seeded.dataDir, longFile), "long\n");
    const staging = join(seeded.dataDir, "claude-accounts", "acct-1", "skills", "synced", "s1", ".staging", "4242", ".replaced-x");
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, "old.md"), "old\n");
    mkdirSync(join(seeded.dataDir, "runs", "tmp-night"), { recursive: true });
    writeFileSync(join(seeded.dataDir, "runs", "tmp-night", "scratch.txt"), "scratch\n");
    mkdirSync(join(seeded.dataDir, "runs", "20260101-0000-kept", "tmp"), { recursive: true });
    writeFileSync(join(seeded.dataDir, "runs", "20260101-0000-kept", "tmp", "scratch.txt"), "scratch\n");
    mkdirSync(join(seeded.dataDir, "tmp", "junk"), { recursive: true });
    writeFileSync(join(seeded.dataDir, "tmp", "junk", "scratch.txt"), "scratch\n");
    writeFileSync(join(seeded.dataDir, "runs", "kept.txt"), "kept\n");
    const elsewhere = join(seeded.home, "elsewhere");
    symlinkSync(elsewhere, join(seeded.dataDir, "plugins", "linked"));
    const vaultFolder = join(seeded.home, "Test Vault", "Maru", "Test Bot");
    mkdirSync(vaultFolder, { recursive: true });
    writeFileSync(join(vaultFolder, "facts.md"), "vault-fact\n");
    mkdirSync(join(seeded.dataDir, "bots", "bot-9"));
    symlinkSync(vaultFolder, join(seeded.dataDir, "bots", "bot-9", "memory"));

    const file = join(seeded.home, "links.tar");
    expect(await run(["backup", file], { env: seeded.env, home: seeded.home, platform: "linux" })).toMatchObject({ exitCode: 0 });
    const listing = execFileSync("tar", ["-tf", file], { encoding: "utf8" });
    expect(listing).toContain(longFile);
    expect(listing).not.toContain(".staging");
    expect(listing).not.toContain("tmp-night");
    expect(listing).not.toContain("runs/20260101-0000-kept/tmp");
    expect(listing).not.toContain("tmp/junk");

    const restored = join(seeded.home, "restored");
    const first = await run(["restore", file], { env: { MARU_HOME: restored }, home: seeded.home, platform: "linux" });
    expect(first).toMatchObject({ exitCode: 0, stderr: "" });
    expect(readFileSync(join(restored, longFile), "utf8")).toBe("long\n");
    expect(readFileSync(join(restored, "runs", "kept.txt"), "utf8")).toBe("kept\n");
    expect(existsSync(join(restored, "runs", "tmp-night"))).toBe(false);
    expect(existsSync(join(restored, "runs", "20260101-0000-kept", "tmp"))).toBe(false);
    expect(existsSync(join(restored, "tmp"))).toBe(false);
    expect(existsSync(join(restored, "claude-accounts", "acct-1", "skills", "synced", "s1", ".staging"))).toBe(false);
    expect(readlinkSync(join(restored, "plugins", "linked"))).toBe(elsewhere);
    const memory = join(restored, "bots", "bot-9", "memory");
    expect(lstatSync(memory).isSymbolicLink()).toBe(true);
    expect(readlinkSync(memory)).toBe(vaultFolder);
    expect(existsSync(join(restored, "bot-memory"))).toBe(false);

    rmSync(join(seeded.home, "Test Vault"), { recursive: true, force: true });
    const elsewhereRestore = join(seeded.home, "restored-2");
    const second = await run(["restore", file], { env: { MARU_HOME: elsewhereRestore }, home: seeded.home, platform: "linux" });
    expect(second).toMatchObject({ exitCode: 0, stderr: "" });
    const carried = join(elsewhereRestore, "bots", "bot-9", "memory");
    expect(lstatSync(carried).isDirectory()).toBe(true);
    expect(readFileSync(join(carried, "facts.md"), "utf8")).toBe("vault-fact\n");
    expect(existsSync(join(elsewhereRestore, "bot-memory"))).toBe(false);
  });

  it("stages a backup under the data directory and removes the scratch folder on failure", async () => {
    const seeded = await seed();
    await seeded.daemon.close();
    const file = join(seeded.home, "failed.tar");
    await expect(
      backupData({
        dataDir: seeded.dataDir,
        file,
        extra: [{ kind: "file", path: "extra.txt", mode: 0o600, source: join(seeded.home, "missing") }],
      }),
    ).rejects.toThrow();
    expect(readdirSync(join(seeded.dataDir, "tmp"))).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  it("restores when server.sock is a regular file", async () => {
    const seeded = await seed();
    const file = join(seeded.home, "live.tar");
    await seeded.daemon.close();
    const backed = await run(["backup", file], { env: seeded.env, home: seeded.home, platform: "linux" });
    expect(backed.exitCode).toBe(0);
    rmSync(join(seeded.dataDir, SOCKET_FILENAME), { force: true });
    writeFileSync(join(seeded.dataDir, SOCKET_FILENAME), "not-a-socket\n");
    const result = await run(["restore", file], { env: seeded.env, home: seeded.home, platform: "linux" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(messageText(seeded.dataDir, "msg-1")).toBe(MESSAGE);
  });
});

interface Seed {
  readonly home: string;
  readonly dataDir: string;
  readonly daemon: RunningDaemon;
  readonly env: NodeJS.ProcessEnv;
  readonly conversationId: string;
  readonly factMode: number;
}

async function seed(): Promise<Seed> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
  running.push(daemon);
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-2", name: "Other" });
  await callMethod(daemon.socketPath, "team.create", {
    id: "team-1",
    title: "Alpha",
    coordinator: "bot-1",
    members: ["bot-1", "bot-2"],
  });
  await callMethod(daemon.socketPath, "team.memory.change", {
    op: "add",
    team: "team-1",
    key: "k-team-rule",
    text: TEAM_RULE,
  });
  await callMethod(daemon.socketPath, "bot.files.write", {
    bot: "bot-1",
    path: "memory/facts.md",
    text: BOT_FILE,
    key: "k-fact",
  });
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const main = listed.conversations.find((item) => item.kind === "main");
  if (main === undefined) throw new Error("no main conversation");
  insertUser(dataDir, main.id, "msg-1", MESSAGE);
  mkdirSync(join(dataDir, "plugins", "demo"), { recursive: true });
  mkdirSync(join(dataDir, "plugins", "blank"));
  writeFileSync(join(dataDir, "plugins", "demo", "plugin.json"), PLUGIN_FILE);
  writeFileSync(join(dataDir, SECRETS_FILENAME), "sealed\n");
  mkdirSync(join(dataDir, LOG_DIRNAME), { recursive: true });
  writeFileSync(join(dataDir, LOG_DIRNAME, "daemon.log"), "log-line\n", { flag: "a" });
  return {
    home,
    dataDir,
    daemon,
    env: { MARU_HOME: dataDir },
    conversationId: main.id,
    factMode: permissionBits(lstatSync(join(dataDir, "bots", "bot-1", "memory", "facts.md")).mode),
  };
}

function insertUser(dataDir: string, conversationId: string, id: string, text: string): void {
  const db = new DatabaseSync(join(dataDir, DATABASE_FILENAME), { timeout: 5_000 });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const row = db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE conversation_id = ?").get(conversationId);
    if (row === undefined) throw new Error("missing seq");
    const seq = row.seq;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq)) throw new Error("seq is not an integer");
    db.prepare("INSERT INTO messages (id, conversation_id, seq, kind, text, created_at) VALUES (?, ?, ?, 'user', ?, ?)").run(
      id,
      conversationId,
      seq + 1,
      text,
      "2026-01-01T00:00:00.000Z",
    );
  } finally {
    db.close();
  }
}

function messageText(dataDir: string, id: string): string {
  const db = new DatabaseSync(join(dataDir, DATABASE_FILENAME), { readOnly: true, timeout: 5_000 });
  try {
    const row = db.prepare("SELECT text FROM messages WHERE id = ?").get(id);
    if (row === undefined) throw new Error("missing message");
    const text = row.text;
    if (typeof text !== "string") throw new Error("message text is not text");
    return text;
  } finally {
    db.close();
  }
}

function conversationId(dataDir: string, id: string): string {
  const db = new DatabaseSync(join(dataDir, DATABASE_FILENAME), { readOnly: true });
  try {
    const row = db.prepare("SELECT id FROM conversations WHERE id = ?").get(id);
    if (row === undefined) throw new Error("missing conversation");
    const value = row.id;
    if (typeof value !== "string") throw new Error("conversation id is not text");
    return value;
  } finally {
    db.close();
  }
}

function integrity(database: string): string {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get();
    const value = row?.integrity_check;
    if (typeof value !== "string") throw new Error("integrity check returned no text");
    return value;
  } finally {
    db.close();
  }
}

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  const visit = (current: string, prefix: string): void => {
    const names = readdirSync(current).sort();
    for (const name of names) {
      const full = join(current, name);
      const rel = prefix.length === 0 ? name : `${prefix}/${name}`;
      const info = lstatSync(full);
      if (info.isDirectory()) {
        found.push(`${rel}/`);
        visit(full, rel);
        continue;
      }
      found.push(`${rel}:${String(info.size)}:${String(permissionBits(info.mode))}`);
    }
  };
  visit(dir, "");
  return found;
}

function startWriter(
  home: string,
  filename: string,
  conversationId: string,
): { readonly ready: Promise<void>; readonly stop: () => Promise<void> } {
  const script = join(home, "writer.mjs");
  writeFileSync(script, WRITER_SOURCE);
  const worker = new Worker(script, { execArgv: [], workerData: { filename, conversationId } });
  let failure: Error | undefined;
  const ready = new Promise<void>((resolve, reject) => {
    worker.on("message", (message: unknown) => {
      if (message === "ready") resolve();
    });
    worker.on("error", (error: Error) => {
      failure = error;
      reject(error);
    });
  });
  let exited = false;
  const exit = new Promise<void>((resolve) => {
    worker.once("exit", () => {
      exited = true;
      resolve();
    });
  });
  return {
    ready,
    stop: async () => {
      if (!exited) worker.postMessage("stop");
      const timer = setTimeout(() => {
        void worker.terminate();
      }, 5_000);
      await exit;
      clearTimeout(timer);
      if (failure !== undefined) throw failure;
    },
  };
}
