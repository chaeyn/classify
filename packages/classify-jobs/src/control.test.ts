import { describe, expect, it } from "vitest";
import {
  controlInboxPath,
  defaultWorkerCapabilities,
  emptyControlFile,
  enqueueControlRequest,
  parseControlFile,
  resolveWorkerCapabilities,
  type WorkerRecord,
} from "./index.js";

const base: WorkerRecord = {
  version: 1,
  id: "20261117-demo",
  title: "Demo local agent",
  kind: "local-agent",
  where: { kind: "gateway", label: "gateway host" },
  status: "running",
  startedAt: "2026-11-17T10:00:00.000Z",
  updatedAt: "2026-11-17T10:05:00.000Z",
  stoppable: true,
};

describe("worker control", () => {
  it("defaults local-agent capabilities", () => {
    expect(defaultWorkerCapabilities("local-agent", { stoppable: true })).toEqual(
      expect.arrayContaining(["steer", "takeControl", "release", "stop"]),
    );
  });

  it("hides stop when stoppable is false", () => {
    expect(resolveWorkerCapabilities({ ...base, stoppable: false })).not.toContain("stop");
  });

  it("adds open when a link exists", () => {
    expect(
      resolveWorkerCapabilities({
        ...base,
        links: { url: "https://example.com/run/1" },
      }),
    ).toContain("open");
  });

  it("hides controls Desktop has no path for", () => {
    const { stoppable: _stoppable, ...unset } = base;
    const cloud: WorkerRecord = { ...unset, kind: "cloud-agent" };
    expect(resolveWorkerCapabilities(cloud)).toEqual([]);
    expect(resolveWorkerCapabilities(base)).toEqual(expect.arrayContaining(["steer", "stop"]));
    expect(resolveWorkerCapabilities(base)).not.toContain("takeControl");
    expect(
      resolveWorkerCapabilities({ ...base, attach: { kind: "tmux", target: "maru-jobs:demo" } }),
    ).toEqual(expect.arrayContaining(["steer", "stop", "takeControl", "release"]));
  });

  it("round-trips a control inbox enqueue", () => {
    const file = emptyControlFile(base.id);
    const next = enqueueControlRequest(file, {
      version: 1,
      id: "req-1",
      workerId: base.id,
      action: "steer",
      text: "focus on tests",
      createdAt: "2026-11-17T10:06:00.000Z",
      status: "pending",
    });
    const parsed = parseControlFile(JSON.parse(JSON.stringify(next)));
    expect(parsed?.pending).toHaveLength(1);
    expect(parsed?.pending[0]?.action).toBe("steer");
  });

  it("offers provider controls only when an adapter channel is declared", () => {
    const { stoppable: _stoppable, ...unset } = base;
    const ci: WorkerRecord = { ...unset, kind: "ci" };
    expect(resolveWorkerCapabilities(ci)).toEqual([]);
    const github: WorkerRecord = {
      ...ci,
      control: { kind: "provider", provider: "github", remoteId: "12345" },
    };
    expect(resolveWorkerCapabilities(github)).toEqual(expect.arrayContaining(["rerun", "stop"]));
    const cloud: WorkerRecord = {
      ...unset,
      kind: "cloud-agent",
      control: { kind: "provider", provider: "cursor-cloud", remoteId: "bc-1" },
    };
    expect(resolveWorkerCapabilities(cloud)).toEqual(expect.arrayContaining(["steer", "stop"]));
  });

  it("routes file and provider channels through the worker's inbox file", () => {
    expect(controlInboxPath("w1", { kind: "provider", provider: "github", remoteId: "9" })).toBe(
      "work/jobs/w1.control.json",
    );
    expect(controlInboxPath("w1", { kind: "file", path: "work/jobs/x.control.json" })).toBe(
      "work/jobs/x.control.json",
    );
    expect(controlInboxPath("w1", { kind: "session", sessionKey: "agent:a:sub" })).toBeUndefined();
  });

  it("parses a rerun request", () => {
    const parsed = parseControlFile({
      version: 1,
      workerId: "w1",
      pending: [
        { version: 1, id: "r", workerId: "w1", action: "rerun", createdAt: "x", status: "pending" },
      ],
      processed: [],
    });
    expect(parsed?.pending[0]?.action).toBe("rerun");
  });
});
