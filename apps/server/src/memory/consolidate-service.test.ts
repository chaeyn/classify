import { parseRequestFrame, parseResult, type MethodName, type Params, type Result } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { openWorld, WORLD_NOW, BOT, type World } from "./world.test-util.js";

const worlds: World[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) world.db.close();
  removeTempDirs();
});

async function makeHarness(): Promise<{ readonly world: World; readonly services: Services }> {
  const world = await openWorld();
  worlds.push(world);
  const clock = { now: WORLD_NOW };
  const services = {
    db: world.db,
    dataDir: world.dataDir,
    now: () => new Date(clock.now),
    move: { assertAllows() {} },
  } as unknown as Services;
  return { world, services };
}

async function call<M extends MethodName>(
  services: Services,
  caller: Caller,
  method: M,
  params: Params<M>,
): Promise<{ readonly ok: true; readonly result: Result<M> } | { readonly ok: false; readonly code: string; readonly message: string }> {
  const parsed = parseRequestFrame({ id: 1, method, params });
  if (!parsed.ok) throw new Error(`${method} params failed`);
  const response = await dispatch(services, caller, parsed.value);
  if (!response.ok) return { ok: false, code: response.error.code, message: response.error.message };
  const checked = parseResult(method, response.result, "closed");
  if (!checked.ok) throw new Error(`${method} result failed: ${checked.issues.map((issue) => issue.path).join(",")}`);
  return { ok: true, result: checked.value };
}

const OWNER: Caller = { kind: "local" };
const DEVICE: Caller = { kind: "device", id: "dev-1" };
const BOT_CALLER: Caller = {
  kind: "bot",
  botId: BOT,
  conversationId: "conv-main",
  turnId: "turn-1",
  orchestrator: true,
};

describe("memory consolidation RPC methods", () => {
  it("lets the owner and a paired device run, read status, log, and undo", async () => {
    const { services } = await makeHarness();
    const run = await call(services, OWNER, "memory.consolidate.run", {});
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.result.run?.status).toBe("skipped");
    const status = await call(services, DEVICE, "memory.consolidate.status", {});
    expect(status.ok).toBe(true);
    if (!status.ok) return;
    expect(status.result.lastRun?.id).toBe(run.result.run?.id);
    const log = await call(services, OWNER, "memory.consolidate.log", {});
    expect(log.ok).toBe(true);
    if (!log.ok) return;
    expect(log.result.text).toBe("");
    const undo = await call(services, OWNER, "memory.consolidate.undo", { runId: run.result.run?.id ?? "" });
    expect(undo.ok).toBe(true);
    if (!undo.ok) return;
    expect(undo.result.reversed).toBe(0);
  });

  it("refuses a bot for all four consolidation methods", async () => {
    const { services } = await makeHarness();
    for (const [method, params] of [
      ["memory.consolidate.run", {}],
      ["memory.consolidate.status", {}],
      ["memory.consolidate.log", {}],
      ["memory.consolidate.undo", { runId: "mcr_0123456789abcdef" }],
    ] as const) {
      const result = await call(services, BOT_CALLER, method, params as never);
      expect(result.ok, method).toBe(false);
      if (result.ok) continue;
      expect(result.code, method).toBe("forbidden");
    }
  });

  it("accepts a dry run without writing rows", async () => {
    const { services } = await makeHarness();
    const result = await call(services, OWNER, "memory.consolidate.run", { dryRun: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.dryRun).toBe(true);
    expect(result.result.run).toBeNull();
  });
});
