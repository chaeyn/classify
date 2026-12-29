import { describe, expect, it } from "vitest";
import { METHODS } from "./methods.js";
import { parse } from "./schema.js";

const at = "2026-01-02T03:04:05.000Z";

const summary = {
  id: "mem_a1b2c3d4e5f60718",
  scopeKind: "bot",
  scopeRef: "bot-test",
  botId: "bot-test",
  kind: "fact",
  subject: "worker-model",
  summary: "Default worker model is deepseek eco.",
  tags: ["worker"],
  status: "active",
  retention: "durable",
  admission: "auto_safe",
  supersededBy: null,
  retireReason: null,
  pinned: false,
  recallCount: 0,
  lastRecalledAt: null,
  expiresAt: null,
  reviewDueAt: null,
  hasDetail: false,
  createdAt: at,
  updatedAt: at,
};

const record = {
  ...summary,
  detail: null,
  sourceConversationId: null,
  sourceTurnId: null,
};

describe("memory protocol schemas", () => {
  it("rejects a list response summary that carries a detail field", () => {
    const result = parse(METHODS["memory.list"].result, { records: [{ ...summary, detail: "x" }], hasMore: false });
    expect(result.ok).toBe(false);
  });

  it("bounds list limits and recall limits", () => {
    expect(parse(METHODS["memory.list"].params, { limit: 50 }).ok).toBe(true);
    expect(parse(METHODS["memory.list"].params, { limit: 0 }).ok).toBe(false);
    expect(parse(METHODS["memory.list"].params, { limit: 201 }).ok).toBe(false);
    expect(parse(METHODS["memory.recall"].params, { query: "worker", limit: 10 }).ok).toBe(true);
    expect(parse(METHODS["memory.recall"].params, { query: "worker", limit: 11 }).ok).toBe(false);
  });

  it("validates subjects, tags, summaries, and details", () => {
    expect(parse(METHODS["memory.save"].params, { summary: "Fact." }).ok).toBe(true);
    expect(parse(METHODS["memory.save"].params, { summary: "Fact.", subject: "Worker-Model" }).ok).toBe(false);
    expect(parse(METHODS["memory.save"].params, { summary: "Fact.", subject: "worker-model" }).ok).toBe(true);
    expect(parse(METHODS["memory.save"].params, { summary: "Fact.", tags: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] }).ok).toBe(false);
    expect(parse(METHODS["memory.save"].params, { summary: "x".repeat(301) }).ok).toBe(false);
    expect(parse(METHODS["memory.save"].params, { summary: "Fact.", detail: "x".repeat(4001) }).ok).toBe(false);
    expect(parse(METHODS["memory.save"].params, { summary: "Fact.", expiresDays: 0 }).ok).toBe(false);
    expect(parse(METHODS["memory.save"].params, { summary: "Fact.", expiresDays: 8 }).ok).toBe(false);
  });

  it("requires a record and stage on read and diagnose results", () => {
    expect(parse(METHODS["memory.read"].result, { record }).ok).toBe(true);
    expect(parse(METHODS["memory.read"].result, { record: summary }).ok).toBe(false);
    expect(parse(METHODS["memory.read"].result, {}).ok).toBe(false);
    expect(parse(METHODS["memory.diagnose"].result, { lastProvenStage: "rendered" }).ok).toBe(true);
    expect(parse(METHODS["memory.diagnose"].result, { lastProvenStage: "delivered" }).ok).toBe(false);
    expect(parse(METHODS["memory.diagnose"].result, { lastProvenStage: "none", zzUnknown: 1 }).ok).toBe(false);
  });

  it("accepts optional external recall hits and keeps unknown fields closed", () => {
    const hit = {
      id: "xmd_0123456789abcdef",
      sourceId: "src_0123456789abcdef",
      sourceLabel: "aside",
      sourceKind: "aside",
      relPath: "user/notes.md",
      heading: "Notes",
      mtime: at,
      excerpt: "Staging host is heron-box.",
      lastSyncedAt: at,
    };
    expect(parse(METHODS["memory.recall"].result, { records: [] }).ok).toBe(true);
    expect(parse(METHODS["memory.recall"].result, { records: [], external: [hit] }).ok).toBe(true);
    expect(parse(METHODS["memory.recall"].result, { records: [], external: [{ ...hit, sourceKind: "other" }] }).ok).toBe(false);
    expect(parse(METHODS["memory.recall"].result, { records: [], external: [{ ...hit, zzUnknown: 1 }] }).ok).toBe(false);
  });

  it("validates external source configuration and results", () => {
    expect(parse(METHODS["memory.source.add"].params, { kind: "aside", device: "dev-1", path: "~/Aside" }).ok).toBe(true);
    expect(
      parse(METHODS["memory.source.add"].params, {
        kind: "aside",
        device: "dev-1",
        path: "~/Aside",
        label: "notes",
        include: ["USER.md"],
        exclude: ["drafts/"],
      }).ok,
    ).toBe(true);
    expect(parse(METHODS["memory.source.add"].params, { kind: "other", device: "dev-1", path: "~/Aside" }).ok).toBe(false);
    expect(parse(METHODS["memory.source.add"].params, { kind: "aside", device: "dev-1" }).ok).toBe(false);
    expect(parse(METHODS["memory.source.add"].params, { kind: "aside", device: "dev-1", path: "~/Aside", label: "" }).ok).toBe(false);
    expect(parse(METHODS["memory.source.sync"].params, {}).ok).toBe(true);
    expect(parse(METHODS["memory.source.sync"].params, { id: "src_0123456789abcdef" }).ok).toBe(true);
    const source = {
      id: "src_0123456789abcdef",
      kind: "aside",
      label: "aside",
      deviceId: "dev-1",
      rootPath: "~/Aside",
      include: ["USER.md"],
      exclude: [],
      enabled: true,
      status: "idle",
      lastAttemptAt: null,
      lastSyncAt: null,
      lastError: null,
      fileCount: 0,
      chunkCount: 0,
      blockedSecretCount: 0,
      deviceOnline: false,
      createdAt: at,
      updatedAt: at,
    };
    expect(parse(METHODS["memory.source.list"].result, { sources: [source] }).ok).toBe(true);
    expect(parse(METHODS["memory.source.list"].result, { sources: [{ ...source, status: "done" }] }).ok).toBe(false);
  });

  it("validates export target configuration and results", () => {
    expect(parse(METHODS["memory.export.add"].params, { device: "dev-1", path: "~/Aside/Export" }).ok).toBe(true);
    expect(
      parse(METHODS["memory.export.add"].params, {
        device: "dev-1",
        path: "/work/test-box/Aside/Export",
        label: "notes",
      }).ok,
    ).toBe(true);
    expect(parse(METHODS["memory.export.add"].params, { device: "dev-1" }).ok).toBe(false);
    expect(parse(METHODS["memory.export.add"].params, { device: "dev-1", path: "~/Aside/Export", label: "" }).ok).toBe(false);
    expect(parse(METHODS["memory.export.run"].params, {}).ok).toBe(true);
    expect(parse(METHODS["memory.export.run"].params, { id: "ext_0123456789abcdef" }).ok).toBe(true);
    const target = {
      id: "ext_0123456789abcdef",
      deviceId: "dev-1",
      rootPath: "~/Aside/Export",
      label: "aside",
      status: "idle",
      lastAttemptAt: null,
      lastExportAt: null,
      lastError: null,
      manifestHash: null,
      deviceOnline: false,
      createdAt: at,
      updatedAt: at,
    };
    expect(parse(METHODS["memory.export.list"].result, { targets: [target] }).ok).toBe(true);
    expect(parse(METHODS["memory.export.list"].result, { targets: [{ ...target, status: "syncing" }] }).ok).toBe(false);
    expect(parse(METHODS["memory.export.list"].result, { targets: [{ ...target, manifestHash: "short" }] }).ok).toBe(false);
  });

  it("validates consolidation operations, runs, and results", () => {
    const run = {
      id: "mcr_0123456789abcdef",
      localDate: "2026-12-29",
      status: "completed",
      startedAt: at,
      finishedAt: at,
      windowStart: at,
      windowEnd: at,
      sourceConversationIds: [],
      reviewedRecordIds: [],
      inputTokens: 0,
      outputTokens: 0,
      error: null,
      logPath: "memory/consolidation/2026-12-29.md",
      undoneAt: null,
      createdAt: at,
    };
    const change = {
      id: "mch_0123456789abcdef",
      runId: "mcr_0123456789abcdef",
      seq: 1,
      op: "add",
      recordId: "mem_a1b2c3d4e5f60718",
      relatedRecordId: null,
      sourceTurnIds: ["msg-1"],
      applied: true,
      beforeSummary: null,
      afterSummary: "Default worker model is deepseek eco.",
      undoneAt: null,
    };
    expect(parse(METHODS["memory.consolidate.run"].params, {}).ok).toBe(true);
    expect(parse(METHODS["memory.consolidate.run"].params, { dryRun: true }).ok).toBe(true);
    expect(parse(METHODS["memory.consolidate.run"].result, { dryRun: false, run, changes: [change] }).ok).toBe(true);
    expect(parse(METHODS["memory.consolidate.run"].result, { dryRun: true, run: null, changes: [] }).ok).toBe(true);
    expect(parse(METHODS["memory.consolidate.run"].result, { dryRun: false, run, changes: [{ ...change, op: "delete" }] }).ok).toBe(false);
    expect(parse(METHODS["memory.consolidate.status"].params, {}).ok).toBe(true);
    expect(
      parse(METHODS["memory.consolidate.status"].result, {
        enabled: true,
        lastRun: run,
        nextScheduledAt: at,
        fastModelConfigured: true,
        lastChangeCount: 1,
        pendingCount: 0,
      }).ok,
    ).toBe(true);
    expect(
      parse(METHODS["memory.consolidate.status"].result, {
        enabled: false,
        lastRun: null,
        nextScheduledAt: null,
        fastModelConfigured: false,
        lastChangeCount: 0,
        pendingCount: 0,
      }).ok,
    ).toBe(true);
    expect(parse(METHODS["memory.consolidate.log"].params, {}).ok).toBe(true);
    expect(parse(METHODS["memory.consolidate.log"].params, { date: "2026-12-29" }).ok).toBe(true);
    expect(parse(METHODS["memory.consolidate.log"].params, { date: "29-12-2026" }).ok).toBe(false);
    expect(parse(METHODS["memory.consolidate.log"].params, { runId: "mcr_0123456789abcdef" }).ok).toBe(true);
    expect(
      parse(METHODS["memory.consolidate.undo"].result, {
        runId: "mcr_0123456789abcdef",
        reversed: 1,
        skipped: 0,
        skippedRecordIds: [],
        undoneAt: at,
      }).ok,
    ).toBe(true);
    expect(parse(METHODS["memory.read"].result, { record: { ...record, admission: "consolidation" } }).ok).toBe(true);
    expect(
      parse(METHODS["memory.read"].result, { record: { ...record, status: "retired", retireReason: "consolidation_undo" } }).ok,
    ).toBe(true);
  });

  it("validates memory management methods, source kinds, and settings bounds", () => {
    expect(parse(METHODS["memory.source.add"].params, { kind: "obsidian", device: "dev-1", path: "~/Vault" }).ok).toBe(true);
    expect(parse(METHODS["memory.source.add"].params, { kind: "folder", device: "dev-1", path: "~/Notes" }).ok).toBe(true);
    expect(parse(METHODS["memory.source.add"].params, { kind: "file", device: "dev-1", path: "~/Notes/a.md" }).ok).toBe(true);
    expect(parse(METHODS["memory.source.set"].params, { id: "src_0123456789abcdef", enabled: false }).ok).toBe(true);
    expect(parse(METHODS["memory.source.set"].params, { id: "src_0123456789abcdef", enabled: "no" }).ok).toBe(false);
    expect(
      parse(METHODS["memory.source.providers"].result, {
        deviceId: "dev-1",
        checkedAt: at,
        kinds: [
          { kind: "aside", available: true, version: "261218", reason: null },
          { kind: "obsidian", available: false, version: null, reason: "not_installed" },
          { kind: "folder", available: true, version: null, reason: null },
          { kind: "file", available: true, version: null, reason: null },
        ],
      }).ok,
    ).toBe(true);
    expect(parse(METHODS["memory.source.providers"].result, {
      deviceId: "dev-1",
      checkedAt: at,
      kinds: [{ kind: "aside", available: false, version: null, reason: "other" }],
    }).ok).toBe(false);

    expect(parse(METHODS["memory.tree"].result, { scopes: [] }).ok).toBe(true);
    expect(parse(METHODS["memory.search"].params, { query: "worker" }).ok).toBe(true);
    expect(parse(METHODS["memory.search"].params, { query: "worker", limit: 50 }).ok).toBe(true);
    expect(parse(METHODS["memory.search"].params, { query: "worker", limit: 51 }).ok).toBe(false);
    expect(parse(METHODS["memory.search"].params, { query: "worker", status: "archived" }).ok).toBe(true);
    expect(parse(METHODS["memory.search"].params, { query: "worker", status: "deleted" }).ok).toBe(false);
    expect(parse(METHODS["memory.search"].params, { query: "x".repeat(401) }).ok).toBe(false);
    expect(parse(METHODS["memory.search"].result, { records: [], external: [], hasMore: false }).ok).toBe(true);

    expect(parse(METHODS["memory.document.get"].params, { scopeKind: "global", scopeRef: "default" }).ok).toBe(true);
    expect(parse(METHODS["memory.document.get"].params, { scopeKind: "global", scopeRef: "default", kind: "fact" }).ok).toBe(true);
    expect(
      parse(METHODS["memory.document.save"].result, {
        markdown: "# Global memory\n",
        version: "v1",
        applied: { added: 1, updated: 0, retired: 0 },
        warnings: [],
      }).ok,
    ).toBe(true);
    expect(
      parse(METHODS["memory.document.save"].result, {
        markdown: "# Global memory\n",
        version: "v1",
        applied: { added: 1, updated: 0 },
        warnings: [],
      }).ok,
    ).toBe(false);
    expect(
      parse(METHODS["memory.source.read"].result, {
        path: "notes.md",
        markdown: "Body",
        mtime: at,
        truncated: false,
      }).ok,
    ).toBe(true);
    expect(parse(METHODS["memory.history"].params, { limit: 100 }).ok).toBe(true);
    expect(parse(METHODS["memory.history"].params, { limit: 101 }).ok).toBe(false);
    expect(parse(METHODS["memory.settings.get"].result, { autoGenerate: true, keepDays: null }).ok).toBe(true);
    expect(parse(METHODS["memory.settings.update"].params, { keepDays: null }).ok).toBe(true);
    expect(parse(METHODS["memory.settings.update"].params, { keepDays: 3650 }).ok).toBe(true);
    expect(parse(METHODS["memory.settings.update"].params, { keepDays: 0 }).ok).toBe(false);
    expect(parse(METHODS["memory.settings.update"].params, { keepDays: 3651 }).ok).toBe(false);
    expect(parse(METHODS["memory.settings.update"].result, { autoGenerate: false, keepDays: 30 }).ok).toBe(true);
    expect(
      parse(METHODS["memory.agent.endpoint"].result, {
        stdio: { command: "classify", args: ["mcp", "serve"] },
        httpUrl: null,
      }).ok,
    ).toBe(true);
    expect(parse(METHODS["memory.agent.endpoint"].result, { stdio: { command: "classify", args: [] } }).ok).toBe(true);
    expect(parse(METHODS["memory.status"].result, {
      pendingReview: 0,
      total: 0,
      byStatus: { active: 0, pending_review: 0, superseded: 0, retired: 0, expired: 0 },
      byScope: [],
      expiringSoon: 0,
      stale: 0,
      lastReceipt: null,
      health: { ok: true, problems: [] },
      chunkCount: 2,
      lastUpdatedAt: null,
      lastRebuiltAt: at,
    }).ok).toBe(true);
  });

  it("requires the status count fields", () => {
    const missing = parse(METHODS["memory.status"].result, {
      pendingReview: 0,
      total: 0,
      byStatus: { active: 0, pending_review: 0, superseded: 0, retired: 0, expired: 0 },
      byScope: [],
      expiringSoon: 0,
      lastReceipt: null,
    });
    expect(missing.ok).toBe(false);
  });
});
