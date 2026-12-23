import { describe, expect, it } from "vitest";
import {
  applyStaleStatus,
  jobRecordPath,
  mergeJobSources,
  parseJobRecord,
  parseJobRecordJson,
  pickRosterJob,
  serializeJobRecord,
  type JobRecord,
} from "./index.js";

const base: JobRecord = {
  version: 1,
  id: "20261117-demo",
  title: "Demo local agent",
  kind: "local-agent",
  where: { kind: "gateway", label: "gateway host" },
  status: "running",
  startedAt: "2026-11-17T10:00:00.000Z",
  updatedAt: "2026-11-17T10:05:00.000Z",
  progress: "Installing deps",
  parentSessionKey: "agent:chief:main",
  agentId: "chief",
  stoppable: true,
};

describe("parseJobRecord", () => {
  it("accepts a full valid record", () => {
    const result = parseJobRecord(base);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.record.id).toBe("20261117-demo");
  });

  it("rejects secrets in progress", () => {
    const result = parseJobRecord({
      ...base,
      progress: "token=ghp_abcdefghijklmnopqrstuvwxyz012345",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects non-http links", () => {
    const result = parseJobRecord({
      ...base,
      links: { url: "javascript:alert(1)" },
    });
    expect(result.ok).toBe(false);
  });

  it("keeps what the worker reports about itself", () => {
    const result = parseJobRecord({
      ...base,
      instruction: "Fix the flaky login test",
      engine: "claude",
      output: "ready\necho: focus on tests",
      attach: { kind: "tmux", target: "maru-jobs:20261117-demo" },
    });
    expect(result).toMatchObject({
      ok: true,
      record: {
        instruction: "Fix the flaky login test",
        engine: "claude",
        output: "ready\necho: focus on tests",
        attach: { kind: "tmux", target: "maru-jobs:20261117-demo" },
      },
    });
  });

  it("drops output that looks like a credential but keeps the worker", () => {
    const result = parseJobRecord({ ...base, output: "export API_KEY=abc123" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.record.output).toBeUndefined();
  });

  it("rejects an attach target that is not a tmux session:window", () => {
    const result = parseJobRecord({ ...base, attach: { kind: "tmux", target: "a; rm -rf /" } });
    expect(result.ok).toBe(false);
  });

  it("rejects an exec record: the bot's own shell work is not a Worker", () => {
    expect(parseJobRecord({ ...base, kind: "exec" }).ok).toBe(false);
  });

  it("keeps a parsed transcript and drops a turn that looks like a credential", () => {
    const result = parseJobRecord({
      ...base,
      transcript: [
        { kind: "user", text: "Fix the flaky login test." },
        { kind: "tool", tool: "Bash", title: "npm test", status: "done" },
        { kind: "assistant", text: "token=ghp_abcdefghijklmnopqrstuvwxyz012345" },
        { kind: "assistant", text: "All 12 tests pass." },
      ],
    });
    expect(result.ok && result.record.transcript).toEqual([
      { kind: "user", text: "Fix the flaky login test." },
      { kind: "tool", tool: "Bash", title: "npm test", status: "done" },
      { kind: "assistant", text: "All 12 tests pass." },
    ]);
    expect(parseJobRecord({ ...base, transcript: [{ kind: "system", text: "x" }] }).ok).toBe(false);
  });

  it("round-trips JSON", () => {
    const text = serializeJobRecord(base);
    const parsed = parseJobRecordJson(text);
    expect(parsed).toEqual({ ok: true, record: base });
    expect(jobRecordPath(base.id)).toBe("work/jobs/20261117-demo.json");
  });
});

describe("mergeJobSources", () => {
  it("keeps skill records and drops matching native duplicates", () => {
    const merged = mergeJobSources({
      records: [
        {
          ...base,
          id: "local-wrap",
          kind: "local-agent",
        },
        {
          ...base,
          id: "research-wrap",
          kind: "subagent",
          updatedAt: "2026-11-17T10:04:00.000Z",
          nativeRef: "session:agent:chief:subagent:2",
        },
      ],
      subagents: [
        {
          sessionKey: "agent:chief:subagent:2",
          label: "Claimed",
          status: "running",
          startedAt: "2026-11-17T10:01:00.000Z",
          parentSessionKey: "agent:chief:main",
          agentId: "chief",
        },
        {
          sessionKey: "agent:chief:subagent:1",
          label: "Research",
          status: "running",
          startedAt: "2026-11-17T10:02:00.000Z",
          parentSessionKey: "agent:chief:main",
          agentId: "chief",
        },
      ],
      cronRuns: [
        {
          runId: "r1",
          jobId: "morning",
          name: "Morning brief",
          status: "ok",
          startedAt: "2026-11-17T09:00:00.000Z",
          agentId: "chief",
        },
      ],
      nowMs: Date.parse("2026-11-17T10:06:00.000Z"),
    });

    expect(merged.map((job) => [job.id, job.source])).toEqual([
      ["local-wrap", "record"],
      ["research-wrap", "record"],
      ["subagent:agent:chief:subagent:1", "subagent"],
      ["cron:morning:r1", "cron"],
    ]);
  });

  it("marks stale records past the TTL", () => {
    const { record, stale } = applyStaleStatus(
      base,
      Date.parse("2026-11-17T10:30:00.000Z"),
      10 * 60 * 1000,
    );
    expect(stale).toBe(true);
    expect(record.status).toBe("stale");
  });

  it("picks the most important active job for the roster", () => {
    const jobs = mergeJobSources({
      records: [
        { ...base, id: "a", status: "queued", updatedAt: "2026-11-17T10:04:00.000Z" },
        { ...base, id: "b", status: "blocked", updatedAt: "2026-11-17T10:03:00.000Z" },
        { ...base, id: "c", status: "done", updatedAt: "2026-11-17T10:05:00.000Z" },
      ],
      nowMs: Date.parse("2026-11-17T10:06:00.000Z"),
    });
    expect(pickRosterJob(jobs)?.id).toBe("b");
  });
});
