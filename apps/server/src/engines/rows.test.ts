import { describe, expect, it } from "vitest";
import { followClaude } from "./claude-transcript.js";
import { rowChanges, storedRow } from "./rows.js";
import { EMPTY_TRANSCRIPT } from "./transcript.js";
import type { TranscriptRow } from "./transcript.js";

const FAKE_TOKEN = `ghp_${"a1B2".repeat(6)}`;
const FAKE_BEARER = "Bearer synthetic.value-123";

const ROWS: readonly TranscriptRow[] = [
  { kind: "user", text: "Read the file" },
  { kind: "assistant", text: "Reading it." },
  { kind: "step", id: "tool-1", tool: "Read", summary: '{"file_path":"/tmp/example.txt"}', state: "running" },
];

describe("storedRow", () => {
  it("keeps plain text and maps the step states", () => {
    expect(ROWS.map(storedRow)).toEqual([
      { kind: "user", text: "Read the file" },
      { kind: "assistant", text: "Reading it." },
      { kind: "step", callId: "tool-1", tool: "Read", summary: '{"file_path":"/tmp/example.txt"}', status: "running" },
    ]);
    expect(storedRow({ kind: "step", id: "a", tool: "t", summary: "s", state: "done" })).toMatchObject({ status: "done" });
    expect(storedRow({ kind: "step", id: "a", tool: "t", summary: "s", state: "error" })).toMatchObject({ status: "failed" });
  });

  it("redacts a secret in every text, tool name and step summary", () => {
    const rows: readonly TranscriptRow[] = [
      { kind: "user", text: `first line\nuse ${FAKE_TOKEN} please\nlast line` },
      { kind: "assistant", text: `Authorization: ${FAKE_BEARER}` },
      { kind: "step", id: "tool-2", tool: `mcp ${FAKE_TOKEN}`, summary: `{"command":"curl -H '${FAKE_BEARER}'"}`, state: "done" },
    ];
    const stored = rows.map(storedRow);
    const flat = JSON.stringify(stored);
    expect(flat).not.toContain(FAKE_TOKEN);
    expect(flat).not.toContain("synthetic.value-123");
    expect(stored[0]).toEqual({ kind: "user", text: "first line\n[redacted]\nlast line" });
    expect(stored[1]).toEqual({ kind: "assistant", text: "[redacted]" });
    expect(stored[2]).toEqual({ kind: "step", callId: "tool-2", tool: "[redacted]", summary: "[redacted]", status: "done" });
  });

  it("redacts a secret that arrives through a follower", () => {
    const line = JSON.stringify({ type: "user", message: { role: "user", content: `export GITHUB=${FAKE_TOKEN}` } });
    const rows = followClaude(EMPTY_TRANSCRIPT, `${line}\n`).rows;
    const changes = rowChanges([], rows, 0);
    expect(changes).toHaveLength(1);
    expect(JSON.stringify(changes)).not.toContain(FAKE_TOKEN);
  });

  it("keeps step arguments, result, purpose, and kind", () => {
    const row: TranscriptRow = {
      kind: "step",
      id: "tool-3",
      tool: "shell",
      summary: "ran the check",
      state: "done",
      arguments: `{"command":"echo ${FAKE_TOKEN}","description":"Run the check"}`,
      result: `output\n${FAKE_BEARER}\ndone`,
      purpose: "Run the check",
      stepKind: "shell",
    };
    const stored = storedRow(row);
    expect(stored).toEqual({
      kind: "step",
      callId: "tool-3",
      tool: "shell",
      summary: "ran the check",
      status: "done",
      arguments: "[redacted]",
      result: "output\n[redacted]\ndone",
      purpose: "Run the check",
      stepKind: "shell",
    });
  });
});

describe("rowChanges", () => {
  it("inserts every row past the stored count", () => {
    expect(rowChanges([], ROWS, 0).map((change) => [change.type, change.index])).toEqual([
      ["insert", 0],
      ["insert", 1],
      ["insert", 2],
    ]);
    expect(rowChanges(ROWS.slice(0, 2), ROWS, 2).map((change) => [change.type, change.index])).toEqual([["insert", 2]]);
  });

  it("changes nothing when nothing moved", () => {
    expect(rowChanges(ROWS, ROWS, 3)).toEqual([]);
  });

  it("updates a stored step whose state moved", () => {
    const after: readonly TranscriptRow[] = [...ROWS.slice(0, 2), { kind: "step", id: "tool-1", tool: "Read", summary: "{}", state: "error" }];
    expect(rowChanges(ROWS, after, 3)).toEqual([
      { type: "update", index: 2, row: { kind: "step", callId: "tool-1", tool: "Read", summary: "{}", status: "failed" } },
    ]);
  });

  it("updates stored steps when the earlier rows are not in memory", () => {
    expect(rowChanges([], ROWS, 3).map((change) => [change.type, change.index])).toEqual([["update", 2]]);
  });

  it("updates a step when its result changes without a state change", () => {
    const before: readonly TranscriptRow[] = [ROWS[2] ?? { kind: "step", id: "x", tool: "t", summary: "s", state: "done", result: "old" }];
    const target = before[0];
    if (target === undefined || target.kind !== "step") throw new Error("expected a step");
    const after: readonly TranscriptRow[] = [{ ...target, result: "new" }];
    expect(rowChanges(before, after, 1)).toEqual([
      { type: "update", index: 0, row: { kind: "step", callId: "tool-1", tool: "Read", summary: '{"file_path":"/tmp/example.txt"}', status: "running", result: "new" } },
    ]);
  });
});
