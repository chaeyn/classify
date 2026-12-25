import { describe, expect, it } from "vitest";
import { acknowledgesWorkerEnd, parseWakeEvent, statesWorkerEnd } from "./wake-events.js";

describe("worker wake acknowledgment", () => {
  it("parses the worker end status and leaves PR lines as PR events", () => {
    expect(parseWakeEvent("Worker wrk-1 done. Build")).toEqual({
      workerId: "wrk-1",
      prNumber: null,
      prState: null,
      workerStatus: "done",
    });
    expect(parseWakeEvent("Worker wrk-1 failed. Exit 2")).toMatchObject({ workerId: "wrk-1", workerStatus: "failed" });
    expect(parseWakeEvent("Worker wrk-1 cancelled. Stop")).toMatchObject({ workerStatus: "cancelled" });
    expect(parseWakeEvent("Worker wrk-1 has made no progress for a while and may be stuck. Build")).toMatchObject({
      workerStatus: "stale",
    });
    expect(parseWakeEvent("Worker wrk-1 PR #7 checks passed. Build")).toMatchObject({
      prNumber: 7,
      prState: "checks-passed",
      workerStatus: null,
    });
  });

  it("accepts only a structured worker step or a worker update or finish command as an end step", () => {
    const workerStep = { tool: "worker", status: "done", summary: "Updated Worker wrk-1", worker: "wrk-1" };
    expect(acknowledgesWorkerEnd(workerStep, "wrk-1")).toBe(true);
    expect(acknowledgesWorkerEnd({ ...workerStep, summary: "Started Worker" }, "wrk-1")).toBe(false);
    expect(acknowledgesWorkerEnd({ ...workerStep, status: "running" }, "wrk-1")).toBe(false);
    expect(acknowledgesWorkerEnd({ ...workerStep, worker: "wrk-2" }, "wrk-1")).toBe(false);
    const shell = (command: string, status = "done"): Record<string, unknown> => ({
      tool: "shell",
      status,
      summary: command,
      arguments: JSON.stringify({ command }),
    });
    expect(acknowledgesWorkerEnd(shell("classify worker update --id wrk-1 --status done"), "wrk-1")).toBe(true);
    expect(acknowledgesWorkerEnd(shell("classify worker finish --id=wrk-1 --status=failed"), "wrk-1")).toBe(true);
    expect(acknowledgesWorkerEnd(shell("node /srv/classify.mjs worker finish --id wrk-1 --status done"), "wrk-1")).toBe(true);
    expect(acknowledgesWorkerEnd(shell("classify worker update --id wrk-1 --status done", "failed"), "wrk-1")).toBe(false);
    expect(acknowledgesWorkerEnd(shell("echo classify worker update --id wrk-1 --status done"), "wrk-1")).toBe(false);
    expect(acknowledgesWorkerEnd(shell("classify worker update --id wrk-1 --progress 50%"), "wrk-1")).toBe(false);
    expect(acknowledgesWorkerEnd(shell("classify worker ls"), "wrk-1")).toBe(false);
    expect(acknowledgesWorkerEnd(shell("classify worker start --title Build --kind command --command true --id wrk-1"), "wrk-1")).toBe(false);
    expect(acknowledgesWorkerEnd(shell("classify worker finish --id wrk-2 --status done"), "wrk-1")).toBe(false);
  });

  it("requires a message to state the worker end next to the id", () => {
    const done = parseWakeEvent("Worker wrk-1 done. Build");
    if (done === null) throw new Error("missing event");
    expect(statesWorkerEnd("Worker wrk-1 done. Done.", done)).toBe(true);
    expect(statesWorkerEnd("wrk-1 finished and reported.", done)).toBe(true);
    expect(statesWorkerEnd("Still working on wrk-1.", done)).toBe(false);
    expect(statesWorkerEnd("Started wrk-1 and it will be done soon.", done)).toBe(false);
    expect(statesWorkerEnd("Worker wrk-10 done.", done)).toBe(false);
    const failed = parseWakeEvent("Worker wrk-1 failed. Build");
    if (failed === null) throw new Error("missing event");
    expect(statesWorkerEnd("wrk-1 failed with exit 2.", failed)).toBe(true);
    expect(statesWorkerEnd("wrk-1 is done.", failed)).toBe(false);
  });
});
