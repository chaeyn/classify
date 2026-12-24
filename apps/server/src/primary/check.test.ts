import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import {
  removeTempDirs,
  tempDatabaseFile,
} from "../db/temp-database.test-util.js";
import { readPrimary, registerPrimary } from "../devices/devices.js";
import { setBackupSchedule } from "../backup/schedule.js";
import { checkMove, type CheckSource, type MoveCheck } from "./check.js";
import { copyStep, outsideFolders, walkData } from "./outside.js";

const NOW = "2026-01-02T03:04:05.000Z";
const LATER = "2026-01-02T04:04:05.000Z";
const SSH_REACH = { kind: "ssh", host: "test-box", port: 8787 } as const;
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

describe("primary.check", () => {
  it("has no blocker on an idle source with an ssh target", () => {
    const { db } = world();
    expect(check(db).blockers).toEqual([]);
  });

  it("names a queued or running turn", () => {
    const { db, conversation } = world();
    insertTurn(db, "turn-run", conversation, "running", 0);
    insertTurn(db, "turn-wait", conversation, "running", 1);
    insertTurn(db, "turn-done", conversation, "done", 0);
    expect(check(db).blockers).toEqual([
      { on: "source", text: "Turn turn-run of Test is running." },
      { on: "source", text: "Turn turn-wait of Test is queued." },
    ]);
  });

  it("ignores Worker transcript draft turns", () => {
    const { db, conversation } = world();
    insertTurn(db, "turn-run", conversation, "running", 0);
    db.prepare(
      "INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('conv-worker', 'bot-1', 'worker', 'Fix', ?)",
    ).run(NOW);
    insertTurn(db, "turn-draft", "conv-worker", "running", 0, "worker-stream");
    expect(check(db).blockers).toEqual([
      { on: "source", text: "Turn turn-run of Test is running." },
    ]);
  });

  it("names a pending approval that has not expired", () => {
    const { db, conversation } = world();
    insertApproval(db, "appr-1", conversation, "pending", LATER);
    insertApproval(db, "appr-old", conversation, "pending", NOW);
    insertApproval(db, "appr-done", conversation, "deny", LATER);
    expect(check(db).blockers).toEqual([
      { on: "source", text: "Test waits for an approval: Run a command" },
    ]);
  });

  it("names a running, waiting, or blocked Worker on any device", () => {
    const { db, conversation } = world();
    for (const status of ["running", "waiting", "blocked", "done", "queued"]) {
      insertWorker(db, `w-${status}`, conversation, status, "dev-ssh");
    }
    expect(check(db).blockers.map((blocker) => blocker.text)).toEqual([
      "Worker w-blocked (Fix the build) of Test is blocked.",
      "Worker w-running (Fix the build) of Test is running.",
      "Worker w-waiting (Fix the build) of Test is waiting.",
    ]);
  });

  it("does not block on a Worker that never started", () => {
    const { db, conversation } = world();
    insertWorker(db, "w-never", conversation, "needs-input", "dev-ssh");
    expect(check(db).blockers).toEqual([]);
  });

  it("blocks while another move holds the source", () => {
    const { db } = world();
    expect(
      check(db, { moving: "The main device is moving to test-box." }).blockers,
    ).toEqual([{ on: "source", text: "Another move is in progress." }]);
  });

  it("blocks while the secret store is locked", () => {
    const { db } = world();
    expect(check(db, { secretsLocked: true }).blockers).toEqual([
      {
        on: "source",
        text: "The secret store is locked. Run classify unlock first.",
      },
    ]);
  });

  it("blocks a target that is the primary, an app, or an offline joined device", () => {
    const { db } = world();
    insertDevice(db, "dev-app", "Laptop app", "client");
    insertDevice(db, "dev-off", "Desk", "joined");
    const primary = readPrimary(db) ?? "";
    expect(check(db, {}, primary).blockers).toEqual([
      { on: "target", text: "primary is already the main device." },
    ]);
    expect(check(db, {}, "dev-app").blockers).toEqual([
      {
        on: "target",
        text: "Laptop app is an app, not a computer that runs Classify Server.",
      },
    ]);
    expect(check(db, {}, "dev-off").blockers).toEqual([
      { on: "target", text: "Desk is offline." },
    ]);
  });

  it("refuses a device that does not exist", () => {
    const { db } = world();
    expect(() => check(db, {}, "dev-none")).toThrow("no device dev-none");
  });

  it("notes the apps and devices that will not follow by themselves", () => {
    const { db } = world();
    insertDevice(db, "dev-app", "Laptop app", "client");
    insertDevice(db, "dev-off", "Desk", "joined");
    insertDevice(db, "dev-ssh2", "build-box", "ssh");
    expect(check(db).notes).toEqual([
      "Laptop app asks once before it switches to test-box.",
      "Desk is offline and will not follow by itself. Run classify primary follow there.",
    ]);
  });

  it("lists the vault, the work folders, and the link targets outside the data folder", async () => {
    const { db, conversation } = world();
    const root = realpathSync(dirname(tempDatabaseFile()));
    const dataDir = join(root, "data");
    const vault = join(root, "home", "Classify Vault");
    const work = join(root, "home", "code", "app");
    const shared = join(root, "shared");
    for (const path of [join(dataDir, "bots"), join(vault, "Maru", "Test"), work, shared])
      mkdirSync(path, { recursive: true });
    symlinkSync(join(vault, "Maru", "Test"), join(dataDir, "bots", "memory"));
    symlinkSync(shared, join(dataDir, "shared"));
    symlinkSync(join(dataDir, "bots"), join(dataDir, "inside"));
    db.prepare("INSERT INTO settings (key, value) VALUES ('vault.path', ?)").run(
      JSON.stringify(vault),
    );
    const primary = readPrimary(db) ?? "";
    insertWorker(db, "wrk-here", conversation, "done", primary);
    db.prepare("UPDATE workers SET folder = ? WHERE id = 'wrk-here'").run(work);
    insertWorker(db, "wrk-far", conversation, "done", "dev-ssh");
    db.prepare("UPDATE workers SET folder = ? WHERE id = 'wrk-far'").run(
      join(root, "far"),
    );
    insertWorker(db, "wrk-gone", conversation, "done", primary);
    db.prepare("UPDATE workers SET folder = ? WHERE id = 'wrk-gone'").run(
      join(root, "gone"),
    );

    const walk = await walkData(dataDir);
    const folders = await outsideFolders({
      db,
      dataDir,
      links: walk.links,
      primary,
      to: "test-box",
    });

    expect(folders.map(({ kind, path }) => ({ kind, path }))).toEqual([
      { kind: "vault", path: vault },
      { kind: "work", path: work },
      { kind: "link", path: shared },
    ]);
  });

  it.each(["Classify Vault", "it's $HOME `x`"])(
    "gives a copy step that brings back %s through ssh",
    (name) => {
      const root = realpathSync(dirname(tempDatabaseFile()));
      const folder = join(root, "home", name);
      mkdirSync(join(folder, "Maru"), { recursive: true });
      writeFileSync(join(folder, "Maru", "facts.md"), "kept\n");
      const bin = join(root, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "ssh"),
        `#!/bin/sh\n[ "$1" = test-box ] || exit 9\ncat > "${root}/in.tar"\nrm -rf "$GONE"\nexec sh -c "$2" < "${root}/in.tar"\n`,
        { mode: 0o755 },
      );

      execFileSync("sh", ["-c", copyStep(folder, "test-box")], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, GONE: join(root, "home") },
      });

      expect(readFileSync(join(folder, "Maru", "facts.md"), "utf8")).toBe("kept\n");
    },
  );

  it("notes a backup folder to choose on the target", async () => {
    const { db } = world();
    await setBackupSchedule(
      {
        db,
        dataDir: "/home/test/data",
        now: () => new Date(NOW),
        hub: {
          flush() {
            return undefined;
          },
        },
        deviceOf: () => Promise.resolve(1),
      },
      { key: "k-backup", folder: "/home/test/backups" },
    );
    expect(check(db).notes).toEqual(["Choose a backup folder on test-box."]);
  });

  it("lists each agent CLI on both sides and marks a sign-in that will not carry over", () => {
    const { db } = world();
    const primary = readPrimary(db) ?? "";
    insertAgent(db, primary, "claude", 1);
    insertAgent(db, primary, "codex", 1);
    insertAgent(db, "dev-ssh", "codex", 1);
    insertAgent(db, "dev-ssh", "cursor", null);
    expect(check(db).signIns).toEqual([
      {
        name: "claude",
        source: { version: "1.0.0", signedIn: true },
        target: null,
        signInAfter: true,
      },
      {
        name: "codex",
        source: { version: "1.0.0", signedIn: true },
        target: { version: "1.0.0", signedIn: true },
        signInAfter: false,
      },
      {
        name: "cursor",
        source: null,
        target: { version: "1.0.0", signedIn: null },
        signInAfter: false,
      },
    ]);
  });
});

function world(): { db: DatabaseSync; conversation: string } {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  registerPrimary(db, NOW);
  db.prepare(
    `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
     VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(
    db,
    {
      id: "bot-1",
      name: "Test",
      chain: [{ account: "acct-1", model: "model-a" }],
    },
    NOW,
  );
  insertDevice(db, "dev-ssh", "test-box", "ssh");
  const conversation = listBots(db).conversations[0]?.id;
  if (conversation === undefined) throw new Error("no conversation");
  return { db, conversation };
}

function check(
  db: DatabaseSync,
  source: Partial<CheckSource> = {},
  target = "dev-ssh",
): MoveCheck {
  return checkMove(
    {
      db,
      now: () => new Date(NOW),
      secretsLocked: false,
      moving: null,
      ...source,
    },
    { target, reach: SSH_REACH },
  );
}

function insertDevice(
  db: DatabaseSync,
  id: string,
  name: string,
  kind: "joined" | "client" | "ssh",
): void {
  db.prepare(
    "INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES (?, ?, ?, ?, ?)",
  ).run(id, name, kind, kind === "ssh" ? name : null, NOW);
}

function insertTurn(
  db: DatabaseSync,
  id: string,
  conversation: string,
  status: string,
  queued: number,
  trigger = "user",
): void {
  db.prepare(
    "INSERT INTO turns (id, conversation_id, trigger, status, queued, started_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, conversation, trigger, status, queued, NOW);
}

function insertApproval(
  db: DatabaseSync,
  id: string,
  conversation: string,
  status: string,
  expiresAt: string,
): void {
  db.prepare(
    "INSERT INTO approvals (id, bot_id, conversation_id, tool, summary, status, expires_at) VALUES (?, 'bot-1', ?, 'shell', 'Run a command', ?, ?)",
  ).run(id, conversation, status, expiresAt);
}

function insertWorker(
  db: DatabaseSync,
  id: string,
  conversation: string,
  status: string,
  device: string,
): void {
  db.prepare(
    `INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, device_id, capabilities, started_at, updated_at)
     VALUES (?, 'bot-1', ?, 'terminal', 'p', ?, 'Fix the build', ?, '[]', ?, ?)`,
  ).run(id, conversation, status, device, NOW, NOW);
}

function insertAgent(
  db: DatabaseSync,
  device: string,
  name: string,
  signedIn: number | null,
): void {
  db.prepare(
    "INSERT INTO agents (device_id, name, version, signed_in, checked_at) VALUES (?, ?, '1.0.0', ?, ?)",
  ).run(device, name, signedIn, NOW);
}
