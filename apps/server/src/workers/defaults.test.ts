import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { clearWorkerDefault, listWorkerDefaults, setWorkerDefault, workerDefaultsFor } from "./defaults.js";

const NOW = "2026-01-02T03:04:05.000Z";
const FOLDER = "/work/project";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Ada', ?)").run(NOW);
  return db;
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return error.code;
    throw error;
  }
  return "none";
}

describe("standing Worker defaults", () => {
  it("sets defaults and lists them by scope then target", () => {
    const db = open();
    const workspace = setWorkerDefault(db, { scope: "workspace", target: "/work/b", engine: "claude", model: "deep", key: "k1" }, NOW);
    expect(workspace).toEqual({ scope: "workspace", target: "/work/b", engine: "claude", model: "deep" });
    const bot = setWorkerDefault(db, { scope: "bot", target: "bot-1", engine: "codex", key: "k2" }, NOW);
    expect(bot).toEqual({ scope: "bot", target: "bot-1", engine: "codex" });
    setWorkerDefault(db, { scope: "workspace", target: "/work/a", model: "fast", key: "k3" }, NOW);
    expect(listWorkerDefaults(db)).toEqual([
      { scope: "bot", target: "bot-1", engine: "codex" },
      { scope: "workspace", target: "/work/a", model: "fast" },
      { scope: "workspace", target: "/work/b", engine: "claude", model: "deep" },
    ]);
  });

  it("replaces the default of the same target", () => {
    const db = open();
    setWorkerDefault(db, { scope: "workspace", target: FOLDER, engine: "claude", model: "deep", key: "k1" }, NOW);
    setWorkerDefault(db, { scope: "workspace", target: FOLDER, engine: "codex", key: "k2" }, NOW);
    expect(listWorkerDefaults(db)).toEqual([{ scope: "workspace", target: FOLDER, engine: "codex" }]);
  });

  it("clears a default and clears a missing default without an error", () => {
    const db = open();
    setWorkerDefault(db, { scope: "workspace", target: FOLDER, model: "deep", key: "k1" }, NOW);
    expect(clearWorkerDefault(db, { scope: "workspace", target: FOLDER, key: "k2" })).toEqual({});
    expect(listWorkerDefaults(db)).toEqual([]);
    expect(clearWorkerDefault(db, { scope: "bot", target: "bot-1", key: "k3" })).toEqual({});
  });

  it("refuses a default with neither an engine nor a model", () => {
    const db = open();
    expect(codeOf(() => setWorkerDefault(db, { scope: "workspace", target: FOLDER, key: "k1" }, NOW))).toBe("invalid_params");
    expect(listWorkerDefaults(db)).toEqual([]);
  });

  it("refuses a bot default for an unknown bot", () => {
    const db = open();
    expect(codeOf(() => setWorkerDefault(db, { scope: "bot", target: "bot-none", engine: "claude", key: "k1" }, NOW))).toBe("not_found");
    expect(listWorkerDefaults(db)).toEqual([]);
  });

  it("applies the same key once", () => {
    const db = open();
    setWorkerDefault(db, { scope: "workspace", target: FOLDER, engine: "claude", key: "same" }, NOW);
    expect(setWorkerDefault(db, { scope: "workspace", target: FOLDER, engine: "codex", key: "same" }, NOW)).toEqual({
      scope: "workspace",
      target: FOLDER,
      engine: "claude",
    });
    expect(listWorkerDefaults(db)).toEqual([{ scope: "workspace", target: FOLDER, engine: "claude" }]);
  });
});

describe("resolving Worker defaults", () => {
  it("lets a covering workspace default beat the bot default", () => {
    const db = open();
    setWorkerDefault(db, { scope: "bot", target: "bot-1", engine: "claude", model: "bot-model", key: "k1" }, NOW);
    setWorkerDefault(db, { scope: "workspace", target: "/work", engine: "codex", model: "work-model", key: "k2" }, NOW);
    expect(workerDefaultsFor(db, "bot-1", "/work/app/src")).toEqual({ engine: "codex", model: "work-model" });
    expect(workerDefaultsFor(db, "bot-2", "/work/app")).toEqual({ engine: "codex", model: "work-model" });
    expect(workerDefaultsFor(db, "bot-1", "/other")).toEqual({ engine: "claude", model: "bot-model" });
  });

  it("picks the deepest matching workspace and falls back per field to the bot default", () => {
    const db = open();
    setWorkerDefault(db, { scope: "bot", target: "bot-1", engine: "claude", model: "bot-model", key: "k1" }, NOW);
    setWorkerDefault(db, { scope: "workspace", target: "/work", model: "outer-model", key: "k2" }, NOW);
    setWorkerDefault(db, { scope: "workspace", target: "/work/app", engine: "codex", key: "k3" }, NOW);
    expect(workerDefaultsFor(db, "bot-1", "/work/app/src")).toEqual({ engine: "codex", model: "bot-model" });
  });

  it("returns nothing when no default matches", () => {
    const db = open();
    expect(workerDefaultsFor(db, "bot-1", FOLDER)).toEqual({});
  });
});
