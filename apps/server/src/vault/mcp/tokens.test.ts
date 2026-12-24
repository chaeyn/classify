import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../db/database.js";
import { text } from "../../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../../db/temp-database.test-util.js";
import { dispatch, type Caller, type Services } from "../../protocol/dispatch.js";
import { addMcpToken, authenticateMcpToken, hashMcpToken, listMcpTokens, removeMcpToken } from "./tokens.js";

const NOW = "2026-01-02T03:04:05.000Z";
const LATER = "2026-01-03T03:04:05.000Z";
const databases: DatabaseSync[] = [];
const files: string[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
});

describe("MCP tokens", () => {
  it("shows a token once, stores only its hash, and replays one key as the same token", () => {
    const db = open();
    const added = addMcpToken(db, NOW, "agent", false, "k-add", "local");
    expect(added.token).toMatch(/^classify_mcp_[A-Za-z0-9_-]{43}$/);
    expect(added.record).toMatchObject({ name: "agent", scope: "write", created: NOW, lastUsed: null, revoked: null });
    const again = addMcpToken(db, LATER, "other", true, "k-add", "local");
    expect(again.token).toBe(added.token);
    expect(again.record.id).toBe(added.record.id);
    expect(count(db)).toBe(1);
    const listed = listMcpTokens(db);
    expect(JSON.stringify(listed)).not.toContain(added.token);
    expect(listed.tokens[0]?.scope).toBe("write");
    const row = db.prepare("SELECT hash FROM mcp_tokens").get();
    if (row === undefined) throw new Error("missing token row");
    expect(text(row, "hash")).toBe(hashMcpToken(added.token));
    db.exec("PRAGMA wal_checkpoint(FULL)");
    const file = files[0];
    if (file === undefined) throw new Error("no database file");
    expect(readFileSync(file).includes(added.token)).toBe(false);
    const audits = actions(db, "mcp.token.add");
    expect(audits).toEqual([{ actor: "local", target: "agent" }]);
  });

  it("authenticates a legacy maru_mcp_ bearer token", () => {
    const db = open();
    const added = addMcpToken(db, NOW, "legacy", false, "k-legacy", "local");
    const legacy = `maru_mcp_${"C".repeat(43)}`;
    db.prepare("UPDATE mcp_tokens SET hash = ? WHERE id = ?").run(hashMcpToken(legacy), added.record.id);
    expect(authenticateMcpToken(db, NOW, legacy)).toEqual({ id: added.record.id, name: "legacy", scope: "write" });
  });

  it("makes a read-only token and refuses a missing id", () => {
    const db = open();
    const added = addMcpToken(db, NOW, "reader", true, "k-read", "local");
    expect(added.record.scope).toBe("read");
    expect(() => {
      removeMcpToken(db, NOW, "mcpmissing", "k-missing", "local");
    }).toThrow(/no MCP token mcpmissing/);
    expect(actions(db, "mcp.token.remove")).toEqual([]);
  });

  it("revokes once, and a second key on an already revoked row writes no audit", () => {
    const db = open();
    const added = addMcpToken(db, NOW, "agent", false, "k-add", "local");
    removeMcpToken(db, LATER, added.record.id, "k-rm", "local");
    removeMcpToken(db, LATER, added.record.id, "k-rm", "local");
    removeMcpToken(db, "2026-01-04T03:04:05.000Z", added.record.id, "k-rm-2", "local");
    expect(listMcpTokens(db).tokens[0]?.revoked).toBe(LATER);
    expect(actions(db, "mcp.token.remove")).toEqual([{ actor: "local", target: "agent" }]);
    expect(count(db)).toBe(1);
  });

  it("treats a missing, wrong, or revoked bearer the same and records last use", () => {
    const db = open();
    const added = addMcpToken(db, NOW, "agent", false, "k-add", "local");
    const wrong = `classify_mcp_${"B".repeat(43)}`;
    expect(authenticateMcpToken(db, NOW, wrong)).toBeNull();
    expect(authenticateMcpToken(db, NOW, "classify_mcp_short")).toBeNull();
    expect(authenticateMcpToken(db, NOW, added.token)).toEqual({
      id: added.record.id,
      name: "agent",
      scope: "write",
    });
    expect(listMcpTokens(db).tokens[0]?.lastUsed).toBe(NOW);
    removeMcpToken(db, LATER, added.record.id, "k-rm", "local");
    expect(authenticateMcpToken(db, LATER, added.token)).toBeNull();
  });

  it("refuses a bot turn token", async () => {
    const caller: Caller = {
      kind: "bot",
      botId: "bot-1",
      conversationId: "conv-1",
      turnId: "turn-1",
      orchestrator: true,
    };
    const frame = await dispatch({ db: open() } as Services, caller, {
      id: 1,
      method: "mcp.token.add",
      params: { name: "agent", key: "k-bot" },
    });
    expect(frame.ok).toBe(false);
    if (frame.ok) return;
    expect(frame.error.message).toContain("bot");
  });
});

function open(): DatabaseSync {
  const file = tempDatabaseFile();
  files.push(file);
  const db = openDatabase(file);
  databases.push(db);
  migrate(db);
  return db;
}

function count(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM mcp_tokens").get();
  const value = row === undefined ? 0 : row.n;
  return typeof value === "number" ? value : 0;
}

function actions(db: DatabaseSync, action: string): { actor: string; target: string }[] {
  return db
    .prepare("SELECT actor, target FROM audit WHERE action = ? ORDER BY rowid")
    .all(action)
    .map((row) => ({ actor: text(row, "actor"), target: text(row, "target") }));
}
