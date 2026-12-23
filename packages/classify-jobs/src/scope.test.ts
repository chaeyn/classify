import { describe, expect, it } from "vitest";
import { isWorkerInScope, type WorkerRecord } from "./index.js";

const worker = (fields: Partial<WorkerRecord>): WorkerRecord => ({
  version: 1,
  id: "w",
  title: "Worker",
  kind: "local-agent",
  where: { kind: "gateway", label: "gateway host" },
  status: "running",
  startedAt: "2026-11-17T10:00:00.000Z",
  updatedAt: "2026-11-17T10:00:00.000Z",
  ...fields,
});

const chief = worker({ parentSessionKey: "agent:chief:main" });
const otherBotHeartbeat = worker({ kind: "cron", agentId: "other-bot" });
const groupRun = worker({ parentSessionKey: "agent:chief:group-launch" });

describe("isWorkerInScope", () => {
  it("shows a Worker only under the bot that owns it", () => {
    expect(isWorkerInScope(chief, { agentId: "chief" })).toBe(true);
    expect(isWorkerInScope(chief, { agentId: "writer" })).toBe(false);
    expect(isWorkerInScope(otherBotHeartbeat, { agentId: "chief" })).toBe(false);
    expect(isWorkerInScope(worker({}), { agentId: "chief" })).toBe(false);
  });

  it("keeps group thread Workers in their thread", () => {
    const thread = { agentId: "chief", sessionKey: "agent:chief:group-launch" };
    expect(isWorkerInScope(groupRun, thread)).toBe(true);
    expect(isWorkerInScope(chief, thread)).toBe(false);
    expect(isWorkerInScope(groupRun, { agentId: "chief", sessionKey: "agent:chief:main" })).toBe(
      false,
    );
    expect(isWorkerInScope(groupRun, { agentId: "chief" })).toBe(true);
  });
});
