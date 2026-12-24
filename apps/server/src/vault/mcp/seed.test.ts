import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../../cli/client.js";
import { migrate, openDatabase } from "../../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../../db/temp-database.test-util.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { removePlugin } from "../../plugins/install.js";
import type { SecretStore } from "../../secrets/store.js";
import { seedDocumentsPlugin, shippedDocumentsPlugin } from "./seed.js";

const NOW = "2026-01-02T03:04:05.000Z";
const databases: DatabaseSync[] = [];
const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
  removeTempHomes();
});

describe("documents plugin seed", () => {
  it("installs the shipped plugin once and leaves it removed", async () => {
    const db = open();
    const { dataDir } = tempHome();
    expect(shippedDocumentsPlugin()?.endsWith(join("plugins", "documents"))).toBe(true);
    seedDocumentsPlugin(db, dataDir, NOW);
    expect(pluginIds(db)).toEqual(["documents"]);
    expect(flag(db)).toBe(true);
    await removePlugin(db, memorySecrets(), dataDir, "documents", NOW, "local");
    expect(pluginIds(db)).toEqual([]);
    expect(flag(db)).toBe(true);
    seedDocumentsPlugin(db, dataDir, NOW);
    expect(pluginIds(db)).toEqual([]);
  });

  it("records a conflict and does not retry, and a missing folder sets nothing", () => {
    const db = open();
    const { dataDir } = tempHome();
    mkdirSync(join(dataDir, "skills", "documents"), { recursive: true });
    seedDocumentsPlugin(db, dataDir, NOW);
    expect(pluginIds(db)).toEqual([]);
    expect(flag(db)).toBe(true);
    seedDocumentsPlugin(db, dataDir, NOW);
    expect(pluginIds(db)).toEqual([]);

    const fresh = open();
    const { dataDir: empty } = tempHome();
    const from = pathToFileURL(join(tmpdir(), "classify-seed-missing", "seed.ts")).href;
    expect(shippedDocumentsPlugin(from)).toBeNull();
    seedDocumentsPlugin(fresh, empty, NOW, from);
    expect(flag(fresh)).toBe(false);
    expect(pluginIds(fresh)).toEqual([]);
  });

  it("installs the documents connector when the daemon starts", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    const listed = await callMethod(daemon.socketPath, "connector.list", {});
    const documents = listed.connectors.find((connector) => connector.id === "documents");
    expect(documents).toMatchObject({ auth: "none", title: "Notes" });
    expect(documents?.connections).toEqual([]);
  });
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  databases.push(db);
  migrate(db);
  return db;
}

function pluginIds(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT id FROM plugins ORDER BY id")
    .all()
    .map((row) => (typeof row.id === "string" ? row.id : ""));
}

function flag(db: DatabaseSync): boolean {
  return db.prepare("SELECT key FROM settings WHERE key = 'documents.plugin.seeded'").get() !== undefined;
}

function memorySecrets(): SecretStore {
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: () => Promise.resolve(),
    get: () => Promise.resolve(null),
    delete: () => Promise.resolve(),
    ids: () => Promise.resolve([]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}
