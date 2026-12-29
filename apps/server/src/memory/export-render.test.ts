import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { insertMemoryRecord } from "./records.js";
import {
  exportScopePath,
  MEMORY_EXPORT_MARKER_KIND,
  MEMORY_EXPORT_MARKER_VERSION,
  MEMORY_EXPORT_MAX_BYTES,
  MEMORY_EXPORT_MAX_RECORDS,
  MEMORY_EXPORT_NOTICE,
  memoryExportManifestHash,
  memoryExportMarkerText,
  normalizeExportRelPath,
  renderMemoryExport,
  safeExportScopeRef,
} from "./export-render.js";

const open: DatabaseSync[] = [];

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  removeTempDirs();
});

function makeDb(): DatabaseSync {
  const db = openDatabase(join(tempDatabaseFile()));
  migrate(db);
  open.push(db);
  return db;
}

const at = "2026-12-21T09:00:00.000Z";

function renderFailure(db: DatabaseSync, now: string): MethodError {
  try {
    renderMemoryExport(db, now);
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected renderMemoryExport to fail");
}

describe("memory export scope paths", () => {
  it("sanitizes scope refs into deterministic file names", () => {
    expect(safeExportScopeRef("default")).toBe("default");
    expect(safeExportScopeRef("scout-1")).toBe("scout-1");
    expect(safeExportScopeRef(`repo:${"a".repeat(32)}`)).toBe(`repo-${"a".repeat(32)}`);
    expect(safeExportScopeRef(`prj:${"b".repeat(32)}`)).toBe(`prj-${"b".repeat(32)}`);
    expect(safeExportScopeRef("bad/ref")).toMatch(/^[0-9a-f]{64}$/);
    expect(safeExportScopeRef("bad/ref")).toBe(safeExportScopeRef("bad/ref"));
    expect(safeExportScopeRef("bad/ref")).not.toBe(safeExportScopeRef("other/ref"));
    expect(safeExportScopeRef("..")).toMatch(/^[0-9a-f]{64}$/);
    expect(exportScopePath("global", "default")).toBe("global/default.md");
    expect(exportScopePath("bot", "scout")).toBe("bot/scout.md");
    expect(exportScopePath("team", "team-1")).toBe("team/team-1.md");
    expect(exportScopePath("project", `repo:${"c".repeat(32)}`)).toBe(`project/repo-${"c".repeat(32)}.md`);
  });

  it("accepts only safe export markdown paths", () => {
    expect(normalizeExportRelPath("global/default.md")).toBe("global/default.md");
    expect(normalizeExportRelPath("bot/scout.md")).toBe("bot/scout.md");
    expect(normalizeExportRelPath("team/team-1.md")).toBe("team/team-1.md");
    expect(normalizeExportRelPath("project/prj-0123.md")).toBe("project/prj-0123.md");
    for (const value of [
      "",
      "/etc/passwd.md",
      "global/other.md",
      "bot/../scout.md",
      "bot/nested/scout.md",
      "bot/scout.txt",
      "bot/.hidden.md",
      "other/scout.md",
      "bot\\scout.md",
      ".classify-export.json",
    ]) {
      expect(normalizeExportRelPath(value), value).toBeNull();
    }
  });
});

describe("memory export rendering", () => {
  it("exports only active unexpired records grouped by scope and sorted by path", () => {
    const db = makeDb();
    insertMemoryRecord(db, {
      id: "mem_0000000000000001",
      scopeKind: "global",
      scopeRef: "default",
      kind: "decision",
      subject: "worker-model",
      summary: "Default worker model is deepseek eco.",
      tags: ["worker", "model"],
      detail: "Hard tasks use Antigravity Neon.",
      createdAt: at,
      updatedAt: at,
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000002",
      scopeKind: "bot",
      scopeRef: "scout",
      botId: "scout",
      kind: "fact",
      summary: "Scout reports to lead.",
      createdAt: at,
      updatedAt: at,
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000003",
      scopeKind: "team",
      scopeRef: "team-1",
      kind: "preference",
      summary: "Team prefers morning reviews.",
      createdAt: at,
      updatedAt: at,
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000004",
      scopeKind: "project",
      scopeRef: `repo:${"a".repeat(32)}`,
      kind: "fact",
      summary: "Project pins Node 24.",
      createdAt: at,
      updatedAt: at,
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000005",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Pending record stays out.",
      status: "pending_review",
      createdAt: at,
      updatedAt: at,
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000006",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Superseded record stays out.",
      status: "superseded",
      supersededBy: "mem_0000000000000001",
      retireReason: "superseded",
      createdAt: at,
      updatedAt: at,
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000007",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Retired record stays out.",
      status: "retired",
      retireReason: "user_asked",
      createdAt: at,
      updatedAt: at,
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000008",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Expired record stays out.",
      status: "active",
      expiresAt: "2026-12-20T00:00:00.000Z",
      createdAt: at,
      updatedAt: at,
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000009",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Unexpired volatile record is included.",
      expiresAt: "2026-12-25T00:00:00.000Z",
      createdAt: at,
      updatedAt: at,
    });
    db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-1', 'test-box', 'joined')").run();
    db.prepare(
      `INSERT INTO memory_external_sources (
        id, kind, label, device_id, root_path, include_json, exclude_json, status, created_at, updated_at
      ) VALUES ('src_0123456789abcdef', 'aside', 'aside', 'dev-1', '~/Aside', '[]', '[]', 'idle', ?, ?)`,
    ).run(at, at);
    db.prepare(
      `INSERT INTO memory_external_documents (
        id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
      ) VALUES ('xmd_0123456789abcdef', 'src_0123456789abcdef', 'user/notes.md', 0, '', 'External source text.', 'h1', 'h2', ?, 21, ?)`,
    ).run(at, at);

    const rendered = renderMemoryExport(db, "2026-12-21T10:00:00.000Z");
    expect(rendered.recordCount).toBe(5);
    expect(rendered.files.map((file) => file.path)).toEqual([
      "bot/scout.md",
      "global/default.md",
      "project/repo-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.md",
      "team/team-1.md",
    ]);
    const combined = rendered.files.map((file) => file.content).join("\n");
    expect(combined).not.toContain("Pending record stays out.");
    expect(combined).not.toContain("Superseded record stays out.");
    expect(combined).not.toContain("Retired record stays out.");
    expect(combined).not.toContain("Expired record stays out.");
    expect(combined).not.toContain("External source text.");
    expect(combined).toContain("Unexpired volatile record is included.");
    expect(rendered.files.every((file) => file.content.includes(MEMORY_EXPORT_NOTICE))).toBe(true);
    expect(rendered.files.every((file) => !/[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(file.content))).toBe(true);

    const global = rendered.files.find((file) => file.path === "global/default.md");
    expect(global?.content).toContain(
      "- [mem_0000000000000001] (decision, subject: worker-model, tags: worker, model, 2026-12-21) Default worker model is deepseek eco.\n  > Hard tasks use Antigravity Neon.\n",
    );
    expect(global?.content.startsWith("# Classify memory: global/default\n\n")).toBe(true);
    expect(rendered.manifestHash).toBe(memoryExportManifestHash(rendered.files));
    expect(rendered.files.every((file) => file.size === Buffer.byteLength(file.content, "utf8"))).toBe(true);
  });

  it("renders unchanged records byte-identical at a later time and orders records by update time then id", () => {
    const db = makeDb();
    insertMemoryRecord(db, {
      id: "mem_000000000000000b",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Older record.",
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      id: "mem_000000000000000c",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Newer record B.",
      createdAt: "2026-12-21T00:00:00.000Z",
      updatedAt: "2026-12-21T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      id: "mem_000000000000000a",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Newer record A.",
      createdAt: "2026-12-21T00:00:00.000Z",
      updatedAt: "2026-12-21T00:00:00.000Z",
    });

    const first = renderMemoryExport(db, "2026-12-21T10:00:00.000Z");
    const second = renderMemoryExport(db, "2026-12-29T10:00:00.000Z");
    expect(second).toEqual(first);
    const content = first.files[0]?.content ?? "";
    const ids = [...content.matchAll(/^- \[(mem_[0-9a-f]+)\]/gm)].map((match) => match[1]);
    expect(ids).toEqual([
      "mem_000000000000000a",
      "mem_000000000000000c",
      "mem_000000000000000b",
    ]);
  });

  it("passes rendered markdown through redactStoredText", () => {
    const db = makeDb();
    insertMemoryRecord(db, {
      id: "mem_0000000000000001",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Safe summary line.",
      detail: "token = plain-value-secret",
      createdAt: at,
      updatedAt: at,
    });
    const rendered = renderMemoryExport(db, "2026-12-21T10:00:00.000Z");
    const content = rendered.files[0]?.content ?? "";
    expect(content).not.toContain("plain-value-secret");
    expect(content).toContain("Safe summary line.");
  });

  it("fails with a clear error over the record cap and byte cap", () => {
    const db = makeDb();
    db.exec("BEGIN IMMEDIATE");
    for (let index = 0; index <= MEMORY_EXPORT_MAX_RECORDS; index += 1) {
      insertMemoryRecord(db, {
        id: `mem_cap_${String(index).padStart(8, "0")}`,
        scopeKind: "global",
        scopeRef: "default",
        kind: "fact",
        summary: "Record over the cap.",
        createdAt: at,
        updatedAt: at,
      });
    }
    db.exec("COMMIT");
    const recordCap = renderFailure(db, "2026-12-21T10:00:00.000Z");
    expect(recordCap.code).toBe("conflict");
    expect(recordCap.message).toContain(String(MEMORY_EXPORT_MAX_RECORDS));

    const largeDb = makeDb();
    largeDb.exec("BEGIN IMMEDIATE");
    const detail = "d".repeat(4_000);
    for (let index = 0; index < 2_700; index += 1) {
      insertMemoryRecord(largeDb, {
        id: `mem_big_${String(index).padStart(8, "0")}`,
        scopeKind: "global",
        scopeRef: "default",
        kind: "fact",
        summary: "Large record.",
        detail,
        createdAt: at,
        updatedAt: at,
      });
    }
    largeDb.exec("COMMIT");
    const byteCap = renderFailure(largeDb, "2026-12-21T10:00:00.000Z");
    expect(byteCap.code).toBe("conflict");
    expect(byteCap.message).toContain(String(MEMORY_EXPORT_MAX_BYTES));
  });

  it("builds a deterministic manifest hash and marker text", () => {
    const files = [
      { path: "team/team-1.md", sha256: "b".repeat(64), content: "", size: 0 },
      { path: "global/default.md", sha256: "a".repeat(64), content: "", size: 0 },
    ];
    expect(memoryExportManifestHash(files)).toBe(memoryExportManifestHash([...files].reverse()));
    const marker = memoryExportMarkerText({
      exportedAt: at,
      recordCount: 2,
      manifestHash: memoryExportManifestHash(files),
    });
    expect(JSON.parse(marker)).toEqual({
      kind: MEMORY_EXPORT_MARKER_KIND,
      version: MEMORY_EXPORT_MARKER_VERSION,
      exportedAt: at,
      recordCount: 2,
      manifestHash: memoryExportManifestHash(files),
    });
  });
});
