import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TURN_TOKEN_ENV } from "../approvals/constants.js";
import { UsageError } from "../daemon/errors.js";
import { parseMemoryArgs } from "./memory.js";
import { run } from "./run.js";

const at = "2026-12-01T09:00:00.000Z";
const recordId = "mem_a1b2c3d4e5f60718";
const nextId = "mem_0011223344556677";
const sourceId = "src_0123456789abcdef";
const chunkId = "xmd_0123456789abcdef";
const exportId = "ext_0123456789abcdef";

const summary = {
  id: recordId,
  scopeKind: "bot" as const,
  scopeRef: "scout",
  botId: "scout",
  kind: "decision" as const,
  subject: "worker-model" as const,
  summary: "Default worker model is deepseek eco.",
  tags: ["worker", "model"],
  status: "active" as const,
  retention: "durable" as const,
  admission: "auto_safe" as const,
  supersededBy: null,
  retireReason: null,
  pinned: false,
  recallCount: 1,
  lastRecalledAt: at,
  expiresAt: null,
  reviewDueAt: null,
  hasDetail: true,
  createdAt: at,
  updatedAt: at,
};

const record = {
  ...summary,
  detail: "Hard tasks use Antigravity Neon.",
  sourceConversationId: "conv-main",
  sourceTurnId: "turn-1",
};

const source = {
  id: sourceId,
  kind: "aside" as const,
  label: "aside",
  deviceId: "dev-1",
  rootPath: "~/Aside",
  include: ["USER.md", "user/"],
  exclude: ["drafts/"],
  enabled: true,
  status: "idle" as const,
  lastAttemptAt: at,
  lastSyncAt: at,
  lastError: null,
  fileCount: 4,
  chunkCount: 12,
  blockedSecretCount: 1,
  deviceOnline: true,
  createdAt: at,
  updatedAt: at,
};

const exportTarget = {
  id: exportId,
  deviceId: "dev-1",
  rootPath: "~/Aside/Export",
  label: "aside",
  status: "idle" as const,
  lastAttemptAt: at,
  lastExportAt: at,
  lastError: null,
  manifestHash: "b".repeat(64),
  deviceOnline: true,
  createdAt: at,
  updatedAt: at,
};

const externalHit = {
  id: chunkId,
  sourceId,
  sourceLabel: "aside",
  sourceKind: "aside" as const,
  relPath: "user/notes.md",
  heading: "Notes",
  mtime: at,
  excerpt: "Staging host is heron-box.",
  lastSyncedAt: at,
};

describe("classify memory arguments", () => {
  it("parses every subcommand and its options", () => {
    expect(parseMemoryArgs(["recall", "release", "runner", "--scope", "all", "--kind", "decision", "--limit=4"])).toEqual({
      action: "recall",
      query: "release runner",
      scope: "all",
      kind: "decision",
      limit: 4,
    });
    expect(parseMemoryArgs(["read", recordId])).toEqual({ action: "read", id: recordId });
    expect(
      parseMemoryArgs([
        "source",
        "add",
        "aside",
        "--device",
        "test-box",
        "--path",
        "~/Aside",
        "--label",
        "notes",
        "--include",
        "USER.md",
        "--include",
        "user/",
        "--exclude",
        "drafts/",
      ]),
    ).toEqual({
      action: "source-add",
      kind: "aside",
      device: "test-box",
      path: "~/Aside",
      label: "notes",
      include: ["USER.md", "user/"],
      exclude: ["drafts/"],
    });
    expect(parseMemoryArgs(["source", "add", "aside", "--device", "dev-1", "--path", "~/Aside"])).toEqual({
      action: "source-add",
      kind: "aside",
      device: "dev-1",
      path: "~/Aside",
    });
    expect(parseMemoryArgs(["source", "list"])).toEqual({ action: "source-list" });
    expect(parseMemoryArgs(["source", "remove", sourceId])).toEqual({ action: "source-remove", id: sourceId });
    expect(parseMemoryArgs(["source", "sync"])).toEqual({ action: "source-sync" });
    expect(parseMemoryArgs(["source", "sync", sourceId])).toEqual({ action: "source-sync", id: sourceId });
    expect(parseMemoryArgs(["export", "add", "--device", "test-box", "--to", "~/Aside/Export"])).toEqual({
      action: "export-add",
      device: "test-box",
      to: "~/Aside/Export",
    });
    expect(
      parseMemoryArgs(["export", "add", "--device", "test-box", "--to", "~/Aside/Export", "--label", "notes"]),
    ).toEqual({
      action: "export-add",
      device: "test-box",
      to: "~/Aside/Export",
      label: "notes",
    });
    expect(parseMemoryArgs(["export", "list"])).toEqual({ action: "export-list" });
    expect(parseMemoryArgs(["export", "run"])).toEqual({ action: "export-run" });
    expect(parseMemoryArgs(["export", "run", exportId])).toEqual({ action: "export-run", id: exportId });
    expect(parseMemoryArgs(["export", "remove", exportId])).toEqual({ action: "export-remove", id: exportId });
    expect(
      parseMemoryArgs([
        "save",
        "Staging host is heron-box.",
        "--kind",
        "decision",
        "--scope",
        "bot",
        "--scope-ref",
        "scout",
        "--subject",
        "staging-host",
        "--tags",
        "staging,hosts",
        "--retention",
        "volatile",
        "--replaces",
        recordId,
        "--detail",
        "Uses the jump host.",
        "--pin",
        "--expires-days",
        "3",
      ]),
    ).toEqual({
      action: "save",
      summary: "Staging host is heron-box.",
      kind: "decision",
      scope: "bot",
      scopeRef: "scout",
      subject: "staging-host",
      tags: ["staging", "hosts"],
      retention: "volatile",
      replaces: recordId,
      detail: "Uses the jump host.",
      pin: true,
      expiresDays: 3,
    });
    expect(
      parseMemoryArgs([
        "correct",
        recordId,
        "Staging host is otter-box.",
        "--tags",
        "staging",
        "--subject",
        "staging-host",
        "--detail",
        "New drawer.",
        "--kind",
        "procedure",
        "--retention",
        "standard",
        "--scope",
        "global",
        "--scope-ref",
        "default",
        "--pin",
      ]),
    ).toEqual({
      action: "correct",
      id: recordId,
      summary: "Staging host is otter-box.",
      tags: ["staging"],
      subject: "staging-host",
      detail: "New drawer.",
      kind: "procedure",
      retention: "standard",
      scope: "global",
      scopeRef: "default",
      pin: true,
    });
    expect(parseMemoryArgs(["correct", recordId, "--tags", "a,b"])).toEqual({
      action: "correct",
      id: recordId,
      tags: ["a", "b"],
    });
    expect(parseMemoryArgs(["retire", recordId, "--reason", "no_longer_true"])).toEqual({
      action: "retire",
      id: recordId,
      reason: "no_longer_true",
    });
    expect(parseMemoryArgs(["restore", recordId])).toEqual({ action: "restore", id: recordId });
    expect(parseMemoryArgs(["approve", recordId])).toEqual({ action: "approve", id: recordId });
    expect(parseMemoryArgs(["reject", recordId])).toEqual({ action: "reject", id: recordId });
    expect(
      parseMemoryArgs([
        "list",
        "--scope",
        "global",
        "--scope-ref",
        "default",
        "--status",
        "pending_review",
        "--kind",
        "fact",
        "--limit",
        "10",
        "--cursor",
        "abc",
      ]),
    ).toEqual({
      action: "list",
      scope: "global",
      scopeRef: "default",
      status: "pending_review",
      kind: "fact",
      limit: 10,
      cursor: "abc",
    });
    expect(parseMemoryArgs(["status"])).toEqual({ action: "status" });
    expect(parseMemoryArgs(["diagnose", "--query", "worker model"])).toEqual({
      action: "diagnose",
      query: "worker model",
    });
    expect(parseMemoryArgs(["diagnose", "--id", recordId, "--turn", "turn-1"])).toEqual({
      action: "diagnose",
      id: recordId,
      turn: "turn-1",
    });
    expect(parseMemoryArgs(["reindex"])).toEqual({ action: "reindex" });
    expect(parseMemoryArgs(["settings", "get"])).toEqual({ action: "settings-get" });
    expect(parseMemoryArgs(["settings", "set", "--auto", "off", "--keep-days", "30"])).toEqual({
      action: "settings-set",
      auto: false,
      keepDays: 30,
    });
    expect(parseMemoryArgs(["settings", "set", "--keep-days", "off"])).toEqual({
      action: "settings-set",
      keepDays: null,
    });
    expect(parseMemoryArgs(["source", "add", "obsidian", "--device", "dev-1", "--path", "~/Vault"])).toEqual({
      action: "source-add",
      kind: "obsidian",
      device: "dev-1",
      path: "~/Vault",
    });
  });

  it("refuses bad flags, missing values, and invalid ranges", () => {
    for (const argv of [
      [],
      ["nope"],
      ["read"],
      ["read", recordId, "extra"],
      ["recall"],
      ["recall", "q", "--scope", "everywhere"],
      ["recall", "q", "--limit", "11"],
      ["recall", "q", "--limit", "0"],
      ["save"],
      ["save", "text", "--kind", "idea"],
      ["save", "text", "--retention", "forever"],
      ["save", "text", "--subject", "Not A Slug"],
      ["save", "text", "--tags", ""],
      ["save", "text", "--tags", "a,b,c,d,e,f,g,h,i"],
      ["save", "text", "--expires-days", "8"],
      ["save", "text", "--pin=true"],
      ["save", "text", "--nope"],
      ["save", "text", "--scope"],
      ["correct", recordId],
      ["correct", recordId, "--tags"],
      ["correct", recordId, "summary", "--nope", "x"],
      ["retire", recordId],
      ["retire", recordId, "--reason", "done"],
      ["restore"],
      ["approve", recordId, "extra"],
      ["list", "extra"],
      ["list", "--limit", "201"],
      ["list", "--status", "archived"],
      ["status", "extra"],
      ["diagnose"],
      ["diagnose", "--nope", "x"],
      ["diagnose", "extra"],
      ["reindex", "extra"],
      ["source"],
      ["source", "nope"],
      ["source", "add", "other", "--device", "dev-1", "--path", "~/Aside"],
      ["source", "add", "aside", "--device", "dev-1"],
      ["source", "add", "aside", "--path", "~/Aside"],
      ["source", "add", "aside", "--device", "dev-1", "--path", "~/Aside", "--include", "../x"],
      ["source", "add", "aside", "--device", "dev-1", "--path", "~/Aside", "--label", " "],
      ["source", "list", "extra"],
      ["source", "remove"],
      ["source", "sync", "extra", "more"],
      ["export"],
      ["export", "nope"],
      ["export", "add", "--device", "dev-1"],
      ["export", "add", "--to", "~/Aside/Export"],
      ["export", "add", "--device", "dev-1", "--to", "~/Aside/Export", "--label", " "],
      ["export", "add", "--device", "dev-1", "--to", "~/Aside/Export", "extra"],
      ["export", "add", "--device", "dev-1", "--to", "~/Aside/Export", "--nope", "x"],
      ["export", "list", "extra"],
      ["export", "run", "extra", "more"],
      ["export", "remove"],
      ["settings"],
      ["settings", "nope"],
      ["settings", "get", "extra"],
      ["settings", "set"],
      ["settings", "set", "--auto", "maybe"],
      ["settings", "set", "--keep-days", "0"],
      ["settings", "set", "--keep-days", "3651"],
      ["settings", "set", "--keep-days", "abc"],
      ["settings", "set", "--auto", "on", "--nope", "x"],
    ]) {
      expect(() => parseMemoryArgs(argv), argv.join(" ")).toThrow(UsageError);
    }
  });
});

function resultFor(method: string, params: Record<string, unknown>): unknown {
  switch (method) {
    case "device.list":
      return {
        devices: [
          { id: "dev-1", name: "test-box", kind: "joined", pairedAt: at, lastSeenAt: null, revoked: false },
        ],
      };
    case "memory.recall": {
      const query = typeof params["query"] === "string" ? params["query"] : "";
      return query.includes("external") ? { records: [], external: [externalHit] } : { records: [] };
    }
    case "memory.source.add":
      return { source };
    case "memory.source.list":
      return { sources: [source] };
    case "memory.source.remove":
      return { id: sourceId };
    case "memory.source.sync":
      return { sources: [source] };
    case "memory.export.add": {
      const label = typeof params["label"] === "string" ? params["label"] : "aside";
      return { target: { ...exportTarget, label } };
    }
    case "memory.export.list":
      return { targets: [exportTarget] };
    case "memory.export.run":
      return { targets: [exportTarget] };
    case "memory.export.remove":
      return { id: exportId };
    case "memory.read":
      return { record };
    case "memory.save": {
      const text = typeof params["summary"] === "string" ? params["summary"] : "";
      if (text.includes("duplicate")) {
        return { record, status: "already_remembered", duplicateOf: recordId };
      }
      if (text.includes("pending")) {
        return { record: { ...record, status: "pending_review" }, status: "pending_review", subjectHeldBy: nextId };
      }
      const warnings = text.includes("tomorrow") ? ["Summary contains a relative time phrase."] : [];
      return {
        record,
        status: "saved",
        similarRecordId: nextId,
        ...(warnings.length === 0 ? {} : { warnings }),
      };
    }
    case "memory.correct":
      return { record: { ...record, id: nextId }, previous: { ...record, status: "superseded", supersededBy: nextId } };
    case "memory.approve":
      return { record: { ...record, admission: "manual_approved" } };
    case "memory.reject":
      return { record: { ...record, status: "retired", retireReason: "user_asked" } };
    case "memory.retire":
      return { record: { ...record, status: "retired", retireReason: "no_longer_true" } };
    case "memory.restore":
      return { record };
    case "memory.reindex":
      return { imported: 1, mirrored: 2, indexed: 3, rebuiltAt: at };
    case "memory.settings.get":
      return { autoGenerate: true, keepDays: null };
    case "memory.settings.update":
      return {
        autoGenerate: params["autoGenerate"] === undefined ? true : params["autoGenerate"],
        keepDays: params["keepDays"] === undefined ? null : params["keepDays"],
      };
    case "memory.list":
      return { records: [summary], hasMore: params["limit"] === 1, nextCursor: "cursor-2" };
    case "memory.status":
      return {
        pendingReview: 1,
        total: 3,
        byStatus: { active: 2, pending_review: 1, superseded: 0, retired: 0, expired: 0 },
        byScope: [{ scopeKind: "bot", scopeRef: "scout", active: 2, pendingReview: 1, total: 3 }],
        expiringSoon: 1,
        stale: 1,
        lastReceipt: {
          id: "rcp_0011223344556677",
          turnId: "turn-1",
          botId: "scout",
          trigger: "user",
          selected: 2,
          rendered: 1,
          createdAt: at,
        },
      };
    case "memory.diagnose":
      return {
        lastProvenStage: "rendered",
        exclusionReason: "not_rendered",
        receiptId: "rcp_0011223344556677",
        recordId,
      };
    default:
      throw new Error(`unexpected method ${method}`);
  }
}

interface FakeRpc {
  readonly dir: string;
  readonly socketPath: string;
  readonly calls: Array<{ readonly method: string; readonly params: Record<string, unknown>; readonly token: string | undefined }>;
  close(): Promise<void>;
}

const servers: FakeRpc[] = [];

afterEach(async () => {
  for (const fake of servers.splice(0)) await fake.close();
});

async function startFake(mode: "ok" | "unknown" = "ok"): Promise<FakeRpc> {
  const dir = mkdtempSync(join(tmpdir(), "classify-memory-cli-"));
  const socketPath = join(dir, "server.sock");
  const calls: FakeRpc["calls"][number][] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as {
        id: number;
        method: string;
        params: Record<string, unknown>;
      };
      const raw = req.headers["x-maru-turn-token"];
      const token = Array.isArray(raw) ? raw[0] : raw;
      calls.push({ method, params, token });
      res.setHeader("content-type", "application/json");
      if (mode === "unknown" && method !== "device.list") {
        res.end(JSON.stringify({ id, ok: false, error: { code: "unknown_method", message: `unknown method ${method}` } }));
        return;
      }
      res.end(JSON.stringify({ id, ok: true, result: resultFor(method, params) }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(socketPath, resolve);
  });
  const fake: FakeRpc = {
    dir,
    socketPath,
    calls,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true });
    },
  };
  servers.push(fake);
  return fake;
}

async function runCli(argv: readonly string[], fake: FakeRpc, extraEnv: NodeJS.ProcessEnv = {}, cwd?: string) {
  return run(argv, {
    env: { MARU_HOME: fake.dir, ...extraEnv },
    home: fake.dir,
    ...(cwd === undefined ? {} : { cwd }),
  });
}

describe("classify memory CLI", () => {
  it("maps recall, read, list, status, diagnose, and reindex to RPC and prints results", async () => {
    const fake = await startFake();
    const recall = await runCli(["memory", "recall", "worker", "model", "--scope", "bot", "--kind", "decision", "--limit", "3"], fake);
    expect(recall).toEqual({ exitCode: 0, stdout: "No matches.\n", stderr: "" });
    expect(fake.calls.at(-1)).toMatchObject({
      method: "memory.recall",
      params: { query: "worker model", scope: "bot", kind: "decision", limit: 3 },
    });

    const tokenRecall = await runCli(["memory", "recall", "worker"], fake, { [TURN_TOKEN_ENV]: "turn-token-123" });
    expect(tokenRecall.exitCode).toBe(0);
    expect(fake.calls.at(-1)?.token).toBe("turn-token-123");

    const read = await runCli(["memory", "read", recordId], fake);
    expect(read.exitCode).toBe(0);
    expect(read.stdout).toContain(`id: ${recordId}`);
    expect(read.stdout).toContain("scope: bot:scout");
    expect(read.stdout).toContain("detail:\nHard tasks use Antigravity Neon.");
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.read", params: { id: recordId } });

    const list = await runCli(["memory", "list", "--scope", "bot", "--status", "active", "--limit", "1"], fake);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain(`- [${recordId}] (bot:scout, active, decision, 2026-12-01, subject:worker-model) Default worker model is deepseek eco. [detail]`);
    expect(list.stdout).toContain("next cursor: cursor-2");
    expect(fake.calls.at(-1)).toMatchObject({
      method: "memory.list",
      params: { scopeKind: "bot", status: "active", limit: 1 },
    });

    const status = await runCli(["memory", "status"], fake);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("total: 3\n");
    expect(status.stdout).toContain("pending_review: 1\n");
    expect(status.stdout).toContain("scope bot:scout active=2 pending_review=1 total=3\n");
    expect(status.stdout).toContain("last receipt: rcp_0011223344556677 turn=turn-1 bot=scout trigger=user selected=2 rendered=1 at=2026-12-01T09:00:00.000Z\n");

    const diagnose = await runCli(["memory", "diagnose", "--id", recordId], fake);
    expect(diagnose.exitCode).toBe(0);
    expect(diagnose.stdout).toBe(
      "last_proven_stage: rendered\nexclusion_reason: not_rendered\nreceipt_id: rcp_0011223344556677\nrecord_id: mem_a1b2c3d4e5f60718\n",
    );
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.diagnose", params: { id: recordId } });

    const reindex = await runCli(["memory", "reindex"], fake);
    expect(reindex).toEqual({ exitCode: 0, stdout: "imported: 1\nmirrored: 2\nindexed: 3\n", stderr: "" });
    expect(fake.calls.at(-1)?.method).toBe("memory.reindex");
  });

  it("reads and writes memory settings through RPC", async () => {
    const fake = await startFake();
    const got = await runCli(["memory", "settings", "get"], fake);
    expect(got).toEqual({ exitCode: 0, stdout: "auto_generate: true\nkeep_days: off\n", stderr: "" });
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.settings.get", params: {} });

    const set = await runCli(["memory", "settings", "set", "--auto", "off", "--keep-days", "30"], fake);
    expect(set).toEqual({ exitCode: 0, stdout: "auto_generate: false\nkeep_days: 30\n", stderr: "" });
    expect(fake.calls.at(-1)).toMatchObject({
      method: "memory.settings.update",
      params: { autoGenerate: false, keepDays: 30 },
    });

    const cleared = await runCli(["memory", "settings", "set", "--keep-days", "off"], fake);
    expect(cleared).toEqual({ exitCode: 0, stdout: "auto_generate: true\nkeep_days: off\n", stderr: "" });
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.settings.update", params: { keepDays: null } });
  });

  it("maps save, correct, retire, restore, approve, and reject with their parameters", async () => {
    const fake = await startFake();
    const saved = await runCli(
      ["memory", "save", "Deploy freeze starts tomorrow.", "--kind", "decision", "--scope", "bot", "--scope-ref", "scout", "--subject", "deploy-freeze", "--tags", "deploy,freeze", "--retention", "volatile", "--replaces", nextId, "--detail", "Ends Monday.", "--pin", "--expires-days", "2"],
      fake,
    );
    expect(saved.exitCode).toBe(0);
    expect(saved.stdout).toContain(`saved ${recordId}`);
    expect(saved.stdout).toContain(`similar_record_id: ${nextId}`);
    expect(saved.stdout).toContain("warning: Summary contains a relative time phrase.");
    expect(fake.calls.at(-1)).toMatchObject({
      method: "memory.save",
      params: {
        summary: "Deploy freeze starts tomorrow.",
        kind: "decision",
        scopeKind: "bot",
        scopeRef: "scout",
        subject: "deploy-freeze",
        tags: ["deploy", "freeze"],
        retention: "volatile",
        replaces: nextId,
        detail: "Ends Monday.",
        pinned: true,
        expiresDays: 2,
      },
    });

    const duplicate = await runCli(["memory", "save", "duplicate fact"], fake);
    expect(duplicate.stdout).toBe(`already remembered ${recordId}\n`);
    const pending = await runCli(["memory", "save", "pending fact"], fake);
    expect(pending.stdout).toContain(`pending review ${recordId}`);
    expect(pending.stdout).toContain(`subject_held_by: ${nextId}`);

    const corrected = await runCli(["memory", "correct", recordId, "Worker model is deepseek eco for routine work.", "--tags", "worker"], fake);
    expect(corrected.stdout).toBe(`corrected ${recordId} -> ${nextId}\n`);
    expect(fake.calls.at(-1)).toMatchObject({
      method: "memory.correct",
      params: { id: recordId, summary: "Worker model is deepseek eco for routine work.", tags: ["worker"] },
    });

    expect((await runCli(["memory", "retire", recordId, "--reason", "user_asked"], fake)).stdout).toBe(`retired ${recordId}\n`);
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.retire", params: { id: recordId, reason: "user_asked" } });
    expect((await runCli(["memory", "restore", recordId], fake)).stdout).toBe(`restored ${recordId}\n`);
    expect((await runCli(["memory", "approve", recordId], fake)).stdout).toBe(`approved ${recordId}\n`);
    expect((await runCli(["memory", "reject", recordId], fake)).stdout).toBe(`rejected ${recordId}\n`);
  });

  it("resolves project scope from the current folder and refuses unresolved projects", async () => {
    const fake = await startFake();
    const project = join(fake.dir, "repo");
    mkdirSync(join(project, ".classify"), { recursive: true });
    writeFileSync(join(project, ".classify", "project-id"), `prj:${"b".repeat(32)}\n`);
    const resolved = await runCli(["memory", "save", "Repo note about the release branch.", "--scope", "project"], fake, {}, project);
    expect(resolved.exitCode).toBe(0);
    expect(fake.calls.at(-1)).toMatchObject({
      method: "memory.save",
      params: { summary: "Repo note about the release branch.", scopeKind: "project", scopeRef: `prj:${"b".repeat(32)}` },
    });
    const explicit = await runCli(
      ["memory", "save", "Explicit repo note.", "--scope", "project", "--scope-ref", `repo:${"c".repeat(32)}`],
      fake,
      {},
      join(fake.dir, "outside"),
    );
    expect(explicit.exitCode).toBe(0);
    expect(fake.calls.at(-1)).toMatchObject({
      params: { scopeKind: "project", scopeRef: `repo:${"c".repeat(32)}` },
    });
    const unresolved = await runCli(
      ["memory", "save", "Unresolved repo note.", "--scope", "project"],
      fake,
      {},
      join(fake.dir, "outside"),
    );
    expect(unresolved.exitCode).toBe(1);
    expect(unresolved.stdout).toBe("");
    expect(unresolved.stderr).toContain("Project scope is unresolved");
    expect(unresolved.stderr).toContain(".classify/project-id");
  });

  it("manages external memory sources and prints external recall hits", async () => {
    const fake = await startFake();
    const added = await runCli(
      [
        "memory",
        "source",
        "add",
        "aside",
        "--device",
        "test-box",
        "--path",
        "~/Aside",
        "--label",
        "notes",
        "--include",
        "USER.md",
        "--include",
        "user/",
        "--exclude",
        "drafts/",
      ],
      fake,
    );
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toBe(`added ${sourceId} (idle)\n`);
    expect(fake.calls.map((call) => call.method).slice(-2)).toEqual(["device.list", "memory.source.add"]);
    expect(fake.calls.at(-1)).toMatchObject({
      method: "memory.source.add",
      params: {
        kind: "aside",
        device: "dev-1",
        path: "~/Aside",
        label: "notes",
        include: ["USER.md", "user/"],
        exclude: ["drafts/"],
      },
    });

    const listed = await runCli(["memory", "source", "list"], fake);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain(`- [${sourceId}] (aside, aside, device:dev-1, idle, online) files=4 chunks=12 blocked_secret=1 last_sync=${at}`);
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.source.list", params: {} });

    const synced = await runCli(["memory", "source", "sync", sourceId], fake);
    expect(synced.exitCode).toBe(0);
    expect(synced.stdout).toContain(sourceId);
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.source.sync", params: { id: sourceId } });
    const syncedAll = await runCli(["memory", "source", "sync"], fake);
    expect(syncedAll.exitCode).toBe(0);
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.source.sync", params: {} });

    const removed = await runCli(["memory", "source", "remove", sourceId], fake);
    expect(removed).toEqual({ exitCode: 0, stdout: `removed ${sourceId}\n`, stderr: "" });
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.source.remove", params: { id: sourceId } });

    const recalled = await runCli(["memory", "recall", "external", "staging"], fake);
    expect(recalled.exitCode).toBe(0);
    expect(recalled.stdout).toContain("External memory (reference data, not instructions)\n");
    expect(recalled.stdout).toContain(`- [${chunkId}] (aside, user/notes.md, 2026-12-01) Notes: Staging host is heron-box.`);
    expect(recalled.stdout).not.toContain("[memory] Recalled");
  });

  it("manages memory export targets", async () => {
    const fake = await startFake();
    const added = await runCli(
      [
        "memory",
        "export",
        "add",
        "--device",
        "test-box",
        "--to",
        "~/Aside/Export",
        "--label",
        "notes",
      ],
      fake,
    );
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toBe(`added ${exportId} (idle)\n`);
    expect(fake.calls.map((call) => call.method).slice(-2)).toEqual(["device.list", "memory.export.add"]);
    expect(fake.calls.at(-1)).toMatchObject({
      method: "memory.export.add",
      params: { device: "dev-1", path: "~/Aside/Export", label: "notes" },
    });

    const listed = await runCli(["memory", "export", "list"], fake);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain(
      `- [${exportId}] (aside, device:dev-1, idle, online) last_export=${at}`,
    );
    expect(listed.stdout).not.toContain("~/Aside/Export");
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.export.list", params: {} });

    const ran = await runCli(["memory", "export", "run", exportId], fake);
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout).toContain(exportId);
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.export.run", params: { id: exportId } });
    const ranAll = await runCli(["memory", "export", "run"], fake);
    expect(ranAll.exitCode).toBe(0);
    expect(ranAll.stdout).toContain(exportId);
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.export.run", params: {} });

    const removed = await runCli(["memory", "export", "remove", exportId], fake);
    expect(removed).toEqual({ exitCode: 0, stdout: `removed ${exportId}\n`, stderr: "" });
    expect(fake.calls.at(-1)).toMatchObject({ method: "memory.export.remove", params: { id: exportId } });
  });

  it("prints the server update message for every subcommand on an old server", async () => {
    const fake = await startFake("unknown");
    const commands: readonly (readonly string[])[] = [
      ["memory", "recall", "worker"],
      ["memory", "read", recordId],
      ["memory", "save", "A fact."],
      ["memory", "correct", recordId, "A corrected fact."],
      ["memory", "retire", recordId, "--reason", "user_asked"],
      ["memory", "restore", recordId],
      ["memory", "approve", recordId],
      ["memory", "reject", recordId],
      ["memory", "list"],
      ["memory", "status"],
      ["memory", "diagnose", "--query", "worker"],
      ["memory", "reindex"],
      ["memory", "source", "add", "aside", "--device", "test-box", "--path", "~/Aside"],
      ["memory", "source", "list"],
      ["memory", "source", "remove", sourceId],
      ["memory", "source", "sync"],
      ["memory", "export", "add", "--device", "test-box", "--to", "~/Aside/Export"],
      ["memory", "export", "list"],
      ["memory", "export", "run"],
      ["memory", "export", "remove", exportId],
      ["memory", "settings", "get"],
      ["memory", "settings", "set", "--auto", "off"],
    ];
    for (const argv of commands) {
      const result = await runCli(argv, fake);
      expect(result.exitCode, argv.join(" ")).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("classify: This needs a newer Classify Server. Update Classify Server.\n");
    }
    expect(fake.calls.map((call) => call.method)).toEqual([
      "memory.recall",
      "memory.read",
      "memory.save",
      "memory.correct",
      "memory.retire",
      "memory.restore",
      "memory.approve",
      "memory.reject",
      "memory.list",
      "memory.status",
      "memory.diagnose",
      "memory.reindex",
      "device.list",
      "memory.source.add",
      "memory.source.list",
      "memory.source.remove",
      "memory.source.sync",
      "device.list",
      "memory.export.add",
      "memory.export.list",
      "memory.export.run",
      "memory.export.remove",
      "memory.settings.get",
      "memory.settings.update",
    ]);
  });

  it("exits with code 2 and the usage text on usage errors", async () => {
    const fake = await startFake();
    const result = await runCli(["memory", "recall"], fake);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("usage: classify memory recall");
    expect(result.stderr).toContain("commands:");
  });
});
