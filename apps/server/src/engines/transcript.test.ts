import { describe, expect, it } from "vitest";
import { followClaude } from "./claude-transcript.js";
import { followCodex } from "./codex-transcript.js";
import { EMPTY_TRANSCRIPT, followLines, splitLines } from "./transcript.js";
import type { TranscriptFollower, TranscriptLineDelta, TranscriptRow, TranscriptState } from "./transcript.js";

const STAMP = "2026-01-02T03:04:05.000Z";

function replay(start: readonly TranscriptRow[], lines: readonly TranscriptLineDelta[]): TranscriptRow[] {
  const rows = [...start];
  for (const line of lines) {
    for (const change of line.changed) rows[change.index] = change.row;
    rows.push(...line.added);
  }
  return rows;
}

function expectSameFile(follower: TranscriptFollower, text: string, start: TranscriptState = EMPTY_TRANSCRIPT): TranscriptLineDelta[] {
  const fed = followLines(follower, text, start);
  const chunk = follower(start, text);
  expect(fed.state).toEqual(chunk);
  expect(replay(start.rows, fed.lines)).toEqual([...chunk.rows]);
  expect(fed.lines.map((delta) => delta.line)).toEqual([...splitLines(start.rest, text).lines]);
  return [...fed.lines];
}

function claudeFile(): string {
  const entries = [
    { type: "user", message: { role: "user", content: "Add a test" }, timestamp: STAMP },
    {
      type: "assistant",
      timestamp: "2026-01-02T03:04:09.000Z",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "tu_1", name: "Read", input: { file_path: "/home/test/demo/parse.ts" } }],
        stop_reason: "tool_use",
      },
    },
    {
      type: "user",
      timestamp: "2026-01-02T03:04:10.000Z",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: "export {}" }] },
    },
    { type: "user", isCompactSummary: true, message: { role: "user", content: "Earlier turns were compacted." } },
    { type: "user", message: { role: "user", content: "<system-reminder>ignore" } },
    {
      type: "assistant",
      timestamp: "2026-01-02T03:04:20.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "Added parse.test.ts." }], stop_reason: "end_turn" },
    },
  ];
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

function codexFile(): string {
  const entries = [
    { timestamp: STAMP, type: "session_meta", payload: { id: "00000000-0000-4000-8000-000000000002", cwd: "/home/test/demo" } },
    {
      timestamp: "2026-01-02T03:04:06.000Z",
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Fix the failing build" }] },
    },
    {
      timestamp: "2026-01-02T03:04:09.000Z",
      type: "response_item",
      payload: { type: "custom_tool_call", name: "apply_patch", input: "replace demo", call_id: "call_1", status: "completed" },
    },
    {
      timestamp: "2026-01-02T03:04:30.000Z",
      type: "response_item",
      payload: { type: "custom_tool_call_output", call_id: "call_1", output: [{ type: "input_text", text: "applied" }] },
    },
    { timestamp: "2026-01-02T03:04:31.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<turn_aborted>" }] } },
    {
      timestamp: "2026-01-02T03:04:40.000Z",
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "The build passes now." }] },
    },
    { timestamp: "2026-01-02T03:04:41.000Z", type: "event_msg", payload: { type: "task_complete" } },
  ];
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}

describe("followLines", () => {
  it("gives the same Claude Code rows as one chunk, and reports the settled step", () => {
    const text = claudeFile();
    const lines = expectSameFile(followClaude, text);
    expect(lines.map((delta) => delta.added.map((row) => row.kind))).toEqual([["user"], ["step"], [], [], [], ["assistant"]]);
    const settled = lines[2];
    expect(settled?.added).toEqual([]);
    expect(settled?.changed).toEqual([
      {
        index: 1,
        row: {
          kind: "step",
          id: "tu_1",
          tool: "Read",
          summary: JSON.stringify({ file_path: "/home/test/demo/parse.ts" }),
          state: "done",
          arguments: JSON.stringify({ file_path: "/home/test/demo/parse.ts" }),
          result: "export {}",
          stepKind: "read",
        },
      },
    ]);
    expect(followLines(followClaude, text).state.rows.map((row) => row.kind)).toEqual(["user", "step", "assistant"]);
  });

  it("gives the same Codex rows as one chunk, and reports the custom tool step", () => {
    const text = codexFile();
    const lines = expectSameFile(followCodex, text);
    expect(lines.map((delta) => delta.added.map((row) => row.kind))).toEqual([[], ["user"], ["step"], [], [], ["assistant"], []]);
    expect(lines[3]?.changed).toEqual([
      {
        index: 1,
        row: {
          kind: "step",
          id: "call_1",
          tool: "apply_patch",
          summary: "replace demo",
          state: "done",
          arguments: "replace demo",
          result: "applied",
          stepKind: "edit",
        },
      },
    ]);
    expect(followLines(followCodex, text).state.turnEnded).toBe(true);
  });

  it("matches a chunk follower when the file arrives in two pieces", () => {
    const text = claudeFile();
    const cut = Math.floor(text.length / 2);
    const first = followLines(followClaude, text.slice(0, cut));
    const second = followLines(followClaude, text.slice(cut), first.state);
    const chunk = followClaude(followClaude(EMPTY_TRANSCRIPT, text.slice(0, cut)), text.slice(cut));
    expect(second.state).toEqual(chunk);
    expect(second.state).toEqual(followClaude(EMPTY_TRANSCRIPT, text));
    expect(replay([], [...first.lines, ...second.lines])).toEqual([...chunk.rows]);
  });

  it("keeps an unfinished tail out of the line list", () => {
    const text = claudeFile();
    const whole = text.slice(0, -1);
    const fed = followLines(followClaude, whole);
    expect(fed.state).toEqual(followClaude(EMPTY_TRANSCRIPT, whole));
    expect(fed.state.rest.length).toBeGreaterThan(0);
    expect(fed.lines).toHaveLength(splitLines("", whole).lines.length);
  });

  it("does not mutate the start state", () => {
    const start: TranscriptState = { rows: [{ kind: "user", text: "kept" }], turnEnded: true, rest: "par" };
    const frozen = JSON.stringify(start);
    followLines(followCodex, "tial\n", start);
    expect(JSON.stringify(start)).toBe(frozen);
  });
});
