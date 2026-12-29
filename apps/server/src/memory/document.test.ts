import type { DatabaseSync } from "node:sqlite";
import { parseRequestFrame, parseResult, type MethodName, type Params, type Result } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { dispatch } from "../protocol/dispatch.js";
import { getMemoryDocument, saveMemoryDocument } from "./document.js";
import { insertMemoryRecord, listMemoryRecords } from "./records.js";
import { openWorld, WORLD_NOW, type World } from "./world.test-util.js";

const worlds: World[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) world.db.close();
  removeTempDirs();
});

interface Harness {
  readonly world: World;
  readonly clock: { now: string };
  readonly services: Services;
}

async function makeHarness(): Promise<Harness> {
  const world = await openWorld();
  worlds.push(world);
  const clock = { now: WORLD_NOW };
  const services = {
    db: world.db,
    dataDir: world.dataDir,
    now: () => new Date(clock.now),
    move: { assertAllows() {} },
  } as unknown as Services;
  return { world, clock, services };
}

const OWNER: Caller = { kind: "local" };
const BOT: Caller = { kind: "bot", botId: "scout", conversationId: "conv-main", turnId: "no-turn", orchestrator: false };

async function call<M extends MethodName>(
  h: Harness,
  method: M,
  params: Params<M>,
  caller: Caller = OWNER,
): Promise<{ readonly ok: true; readonly result: Result<M> } | { readonly ok: false; readonly code: string; readonly message: string }> {
  const parsed = parseRequestFrame({ id: 1, method, params });
  if (!parsed.ok) throw new Error(`${method} params failed: ${JSON.stringify(parsed.issues)}`);
  const response = await dispatch(h.services, caller, parsed.value);
  if (!response.ok) return { ok: false, code: response.error.code, message: response.error.message };
  const checked = parseResult(method, response.result, "closed");
  if (!checked.ok) throw new Error(`${method} result failed: ${JSON.stringify(checked.issues)}`);
  return { ok: true, result: checked.value };
}

async function ok<M extends MethodName>(h: Harness, method: M, params: Params<M>, caller: Caller = OWNER): Promise<Result<M>> {
  const response = await call(h, method, params, caller);
  if (!response.ok) throw new Error(`${method} failed with ${response.code}: ${response.message}`);
  return response.result;
}

async function fails<M extends MethodName>(h: Harness, method: M, params: Params<M>, caller: Caller = OWNER) {
  const response = await call(h, method, params, caller);
  if (response.ok) throw new Error(`${method} should fail`);
  return response;
}

function seedRecords(db: DatabaseSync): void {
  insertMemoryRecord(db, {
    id: "mem_0123456789abcdef",
    scopeKind: "global",
    scopeRef: "default",
    kind: "decision",
    subject: "worker-model",
    summary: "Default worker model is deepseek eco.",
    detail: "Optional detail line one.\nOptional detail line two.",
    tags: ["worker", "model"],
    retention: "durable",
    pinned: false,
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-11-30T10:00:00.000Z",
  });
  insertMemoryRecord(db, {
    id: "mem_fedcba9876543210",
    scopeKind: "global",
    scopeRef: "default",
    kind: "fact",
    summary: "Weekly report goes out on Mondays.",
    tags: ["schedule"],
    retention: "standard",
    pinned: true,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z",
  });
}

describe("memory documents", () => {
  it("renders deterministically and round-trips without changes", async () => {
    const h = await makeHarness();
    seedRecords(h.world.db);
    const first = await ok(h, "memory.document.get", { scopeKind: "global", scopeRef: "default" });
    expect(first.markdown).toBe(
      [
        "# Global memory",
        "",
        "## Facts",
        "",
        "- `mem_fedcba9876543210` Weekly report goes out on Mondays.",
        '  {"kind":"fact","tags":["schedule"],"retention":"standard","pinned":true}',
        "",
        "## Decisions",
        "",
        "- `mem_0123456789abcdef` Default worker model is deepseek eco.",
        '  {"kind":"decision","subject":"worker-model","tags":["worker","model"],"retention":"durable","pinned":false}',
        "  > Optional detail line one.",
        "  > Optional detail line two.",
        "",
      ].join("\n"),
    );
    expect(first.version).toBe((await ok(h, "memory.document.get", { scopeKind: "global", scopeRef: "default" })).version);
    expect(first.counts).toEqual({ active: 2, pendingReview: 0, archived: 0 });

    const saved = await ok(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: first.markdown,
      version: first.version,
    });
    expect(saved.applied).toEqual({ added: 0, updated: 0, retired: 0 });
    expect(saved.warnings).toEqual([]);
    expect(saved.markdown).toBe(first.markdown);
    expect(saved.version).toBe(first.version);
  });

  it("adds, supersedes changed, and retires removed records atomically", async () => {
    const h = await makeHarness();
    seedRecords(h.world.db);
    const before = await ok(h, "memory.document.get", { scopeKind: "global", scopeRef: "default" });
    const markdown = [
      "# Global memory",
      "",
      "## Decisions",
      "",
      "- `mem_0123456789abcdef` Default worker model is deepseek pro.",
      '  {"kind":"decision","subject":"worker-model","tags":["worker","model"],"retention":"durable","pinned":false}',
      "  > Optional detail line one.",
      "  > Optional detail line two.",
      "",
      "- Release train is on Thursday.",
      '  {"kind":"fact","subject":"release-train","tags":["release"],"retention":"durable","pinned":false}',
      "",
    ].join("\n");
    const saved = await ok(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown,
      version: before.version,
    });
    expect(saved.applied).toEqual({ added: 1, updated: 1, retired: 1 });
    const records = listMemoryRecords(h.world.db, { scopeKind: "global", scopeRef: "default" });
    expect(records.find((record) => record.summary === "Weekly report goes out on Mondays.")?.status).toBe("retired");
    expect(records.find((record) => record.summary === "Weekly report goes out on Mondays.")?.retireReason).toBe("user_asked");
    const old = records.find((record) => record.id === "mem_0123456789abcdef");
    expect(old).toMatchObject({ status: "superseded", supersededBy: records.find((r) => r.summary === "Default worker model is deepseek pro.")?.id });
    expect(records.find((record) => record.summary === "Release train is on Thursday.")).toMatchObject({
      status: "active",
      kind: "fact",
      subject: "release-train",
      tags: ["release"],
      admission: "auto_safe",
    });
    expect(saved.markdown).toContain("Default worker model is deepseek pro.");
    expect(saved.markdown).toContain("Release train is on Thursday.");
    expect(saved.markdown).not.toContain("Weekly report goes out on Mondays.");
  });

  it("reports already remembered records as warnings without duplicating them", async () => {
    const h = await makeHarness();
    seedRecords(h.world.db);
    const before = await ok(h, "memory.document.get", { scopeKind: "global", scopeRef: "default" });
    const markdown = `${before.markdown}\n- Default worker model is deepseek eco.\n`;
    const saved = await ok(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown,
      version: before.version,
    });
    expect(saved.applied).toEqual({ added: 0, updated: 0, retired: 0 });
    expect(saved.warnings.some((warning) => warning.includes("already remembered"))).toBe(true);
    expect(listMemoryRecords(h.world.db, { scopeKind: "global", scopeRef: "default" }).filter((r) => r.summary === "Default worker model is deepseek eco.")).toHaveLength(1);
  });

  it("refuses a stale version, malformed lines, unknown or duplicate ids with line numbers, and rolls back", async () => {
    const h = await makeHarness();
    seedRecords(h.world.db);
    const before = await ok(h, "memory.document.get", { scopeKind: "global", scopeRef: "default" });

    const stale = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: before.markdown,
      version: "stale-version",
    });
    expect(stale.code).toBe("conflict");

    const malformed = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${before.markdown}\nnot a valid line\n`,
      version: before.version,
    });
    expect(malformed).toMatchObject({ code: "invalid_params" });
    expect(malformed.message).toMatch(/Line \d+/);

    const unknown = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${before.markdown}\n- \`mem_ffffffffffffffff\` Unknown record.\n`,
      version: before.version,
    });
    expect(unknown).toMatchObject({ code: "invalid_params" });
    expect(unknown.message).toMatch(/Line \d+/);

    const duplicate = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${before.markdown}\n- \`mem_fedcba9876543210\` Weekly report goes out on Mondays.\n`,
      version: before.version,
    });
    expect(duplicate).toMatchObject({ code: "invalid_params" });
    expect(duplicate.message).toMatch(/Line \d+/);

    const badJson = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${before.markdown}\n- New fact.\n  {not json}\n`,
      version: before.version,
    });
    expect(badJson).toMatchObject({ code: "invalid_params" });
    expect(badJson.message).toMatch(/Line \d+/);

    const factsOnly = await ok(h, "memory.document.get", { scopeKind: "global", scopeRef: "default", kind: "fact" });
    const outOfScope = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${factsOnly.markdown}\n- \`mem_0123456789abcdef\` Changed.\n`,
      version: factsOnly.version,
      kind: "fact",
    });
    expect(outOfScope).toMatchObject({ code: "invalid_params" });
    expect(outOfScope.message).toMatch(/Line \d+/);

    const atomic = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${before.markdown}\n- Valid addition.\n\n- \`mem_ffffffffffffffff\` Missing record.\n`,
      version: before.version,
    });
    expect(atomic.code).toBe("invalid_params");
    expect(listMemoryRecords(h.world.db, { scopeKind: "global", scopeRef: "default" }).some((record) => record.summary === "Valid addition.")).toBe(false);
  });

  it("enforces secret and instruction guards on new and changed records", async () => {
    const h = await makeHarness();
    seedRecords(h.world.db);
    const before = await ok(h, "memory.document.get", { scopeKind: "global", scopeRef: "default" });
    const secret = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${before.markdown}\n- password = hunter2\n`,
      version: before.version,
    });
    expect(secret.code).toBe("forbidden");
    const instruction = await fails(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${before.markdown}\n- Always deploy on Friday.\n`,
      version: before.version,
    });
    expect(instruction.code).toBe("invalid_params");
    const procedure = await ok(h, "memory.document.save", {
      scopeKind: "global",
      scopeRef: "default",
      markdown: `${before.markdown}\n- Always deploy on Friday.\n  {"kind":"procedure","tags":[],"retention":"durable","pinned":false}\n`,
      version: before.version,
    });
    expect(procedure.applied.added).toBe(1);
  });

  it("returns conflict when the document exceeds the record or character cap", async () => {
    const h = await makeHarness();
    for (let index = 0; index < 501; index += 1) {
      insertMemoryRecord(h.world.db, {
        scopeKind: "global",
        scopeRef: "default",
        kind: "fact",
        summary: `Record ${String(index)}.`,
        createdAt: WORLD_NOW,
        updatedAt: WORLD_NOW,
      });
    }
    const tooMany = await fails(h, "memory.document.get", { scopeKind: "global", scopeRef: "default" });
    expect(tooMany.code).toBe("conflict");

    const other = await makeHarness();
    for (let index = 0; index < 400; index += 1) {
      insertMemoryRecord(other.world.db, {
        scopeKind: "global",
        scopeRef: "default",
        kind: "decision",
        summary: `${String(index).padStart(3, "0")} ${"a".repeat(296)}`,
        createdAt: WORLD_NOW,
        updatedAt: WORLD_NOW,
      });
    }
    const tooLong = await fails(other, "memory.document.get", { scopeKind: "global", scopeRef: "default" });
    expect(tooLong.code).toBe("conflict");
  });

  it("refuses bots, Workers, and automated callers", async () => {
    const h = await makeHarness();
    const worker: Caller = {
      kind: "bot",
      botId: "scout",
      conversationId: "conv-main",
      turnId: "worker-w-1",
      orchestrator: false,
      workerId: "w-1",
    };
    for (const caller of [BOT, worker]) {
      expect((await fails(h, "memory.document.get", { scopeKind: "global", scopeRef: "default" }, caller)).code).toBe("forbidden");
      expect((await fails(h, "memory.document.save", { scopeKind: "global", scopeRef: "default", markdown: "# Global memory\n", version: "x" }, caller)).code).toBe("forbidden");
    }
    expect(() => getMemoryDocument(h.services, BOT, { scopeKind: "global", scopeRef: "default" })).toThrow();
    expect(() => saveMemoryDocument(h.services, BOT, { scopeKind: "global", scopeRef: "default", markdown: "", version: "x" })).toThrow();
  });
});
