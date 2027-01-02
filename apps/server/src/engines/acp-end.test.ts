import { describe, expect, it } from "vitest";
import { decideAcpEnd, openStepIds, type AcpEndInput } from "./acp-end.js";
import type { TranscriptRow } from "./transcript.js";

function input(overrides: Partial<AcpEndInput>): AcpEndInput {
  return {
    code: 0,
    turnOpen: false,
    stepOpen: false,
    failure: null,
    link: null,
    endSignal: "agent-exit",
    stopping: false,
    exitText: "Grok Build exited with code 0",
    ...overrides,
  };
}

describe("openStepIds", () => {
  it("returns the ids of steps that are still running", () => {
    const rows: readonly TranscriptRow[] = [
      { kind: "user", text: "go" },
      { kind: "step", id: "call-1", tool: "Read", summary: "{}", state: "running" },
      { kind: "step", id: "call-2", tool: "Read", summary: "{}", state: "done" },
      { kind: "assistant", text: "working" },
    ];
    expect(openStepIds(rows)).toEqual(["call-1"]);
  });
});

describe("decideAcpEnd", () => {
  it("stops a worker the owner asked to stop", () => {
    expect(decideAcpEnd(input({ stopping: true, code: null }))).toEqual({
      run: "stopped",
      progress: null,
      signal: "agent-exit",
      detail: "stopped",
    });
  });

  it("fails a transport close and a relay end even when the exit code is zero", () => {
    expect(decideAcpEnd(input({ endSignal: "transport-close", link: "the ssh connection to test-box dropped" }))).toEqual({
      run: "failed",
      progress: "the ssh connection to test-box dropped",
      signal: "transport-close",
      detail: "transport-close",
    });
    expect(decideAcpEnd(input({ endSignal: "relay-eof", code: 0 }))).toMatchObject({
      run: "failed",
      signal: "relay-eof",
      detail: "relay-eof",
    });
    expect(decideAcpEnd(input({ endSignal: null, link: "ssh to test-box failed: Connection timed out." }))).toMatchObject({
      run: "failed",
      signal: "transport-close",
      progress: "ssh to test-box failed: Connection timed out.",
    });
  });

  it("treats a zero exit as success only after the turn and its steps have finished", () => {
    expect(decideAcpEnd(input({}))).toEqual({ run: "succeeded", progress: null, signal: "turn-end", detail: "0" });
    expect(decideAcpEnd(input({ endSignal: null }))).toMatchObject({ run: "succeeded", signal: "turn-end" });
  });

  it("fails a zero exit while the turn or a step is still open", () => {
    expect(decideAcpEnd(input({ turnOpen: true }))).toEqual({
      run: "failed",
      progress: "Grok Build exited with code 0",
      signal: "agent-exit",
      detail: "0",
    });
    expect(decideAcpEnd(input({ stepOpen: true }))).toMatchObject({ run: "failed", signal: "agent-exit", detail: "0" });
    expect(decideAcpEnd(input({ code: 3, exitText: "Grok Build exited with code 3" }))).toEqual({
      run: "failed",
      progress: "Grok Build exited with code 3",
      signal: "agent-exit",
      detail: "3",
    });
    expect(decideAcpEnd(input({ code: null, failure: "the acp agent exited", exitText: "Grok Build ended on a signal" }))).toEqual({
      run: "failed",
      progress: "the acp agent exited",
      signal: "agent-exit",
      detail: "signal",
    });
  });

  it("keeps a turn failure when the agent exits with code zero", () => {
    expect(decideAcpEnd(input({ code: 0, failure: "turn failed: 500 synthetic provider failure" }))).toEqual({
      run: "failed",
      progress: "turn failed: 500 synthetic provider failure",
      signal: "agent-exit",
      detail: "0",
    });
  });
});
