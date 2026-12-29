import { describe, expect, it } from "vitest";
import { followCodex } from "./codex-transcript.js";
import { EMPTY_TRANSCRIPT } from "./transcript.js";
import type { TranscriptState } from "./transcript.js";

const STAMP = "2026-01-01T00:00:00.000Z";

function item(payload: unknown): unknown {
  return { timestamp: STAMP, type: "response_item", payload };
}

function event(type: string): unknown {
  return { timestamp: STAMP, type: "event_msg", payload: { type } };
}

function message(role: string, text: string): unknown {
  const type = role === "assistant" ? "output_text" : "input_text";
  return item({ type: "message", role, content: [{ type, text }] });
}

function text(entries: readonly unknown[]): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}

function beforeEnd(output: unknown = "example.txt"): readonly unknown[] {
  return [
    { timestamp: STAMP, type: "session_meta", payload: { id: "session-1", cwd: "/tmp/example" } },
    message("user", "<environment_context>\n<cwd>/tmp/example</cwd>\n</environment_context>"),
    event("task_started"),
    message("user", "List the files"),
    item({ type: "reasoning", summary: [{ type: "summary_text", text: "Thinking" }] }),
    message("assistant", "Listing them now."),
    item({ type: "function_call", name: "shell", arguments: '{"command":["ls"]}', call_id: "call-1" }),
    item({ type: "function_call_output", call_id: "call-1", output }),
    message("assistant", "There is one file."),
  ];
}

function session(): readonly unknown[] {
  return [...beforeEnd(), event("task_complete")];
}

function followAll(entries: readonly unknown[]): TranscriptState {
  return followCodex(EMPTY_TRANSCRIPT, text(entries));
}

describe("followCodex", () => {
  it("reads the rows in order", () => {
    expect(followAll(session()).rows).toEqual([
      { kind: "user", text: "List the files" },
      { kind: "assistant", text: "Listing them now." },
      {
        kind: "step",
        id: "call-1",
        tool: "shell",
        summary: '{"command":["ls"]}',
        state: "done",
        arguments: '{"command":["ls"]}',
        result: "example.txt",
        stepKind: "shell",
      },
      { kind: "assistant", text: "There is one file." },
    ]);
  });

  it("adds nothing for the environment message and the reasoning item", () => {
    const state = followAll(session().slice(0, 2));
    expect(state.rows).toEqual([]);
    expect(followAll(session().slice(0, 5)).rows).toEqual([{ kind: "user", text: "List the files" }]);
  });

  it("adds nothing for user instructions, developer messages and empty text", () => {
    const state = followAll([
      message("user", "<user_instructions>be brief</user_instructions>"),
      message("developer", "internal"),
      message("system", "internal"),
      message("user", ""),
      message("assistant", ""),
    ]);
    expect(state.rows).toEqual([]);
  });

  it("joins several texts with a newline", () => {
    const state = followAll([
      item({
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "one" },
          { type: "input_text", text: "two" },
        ],
      }),
    ]);
    expect(state.rows).toEqual([{ kind: "user", text: "one\ntwo" }]);
  });

  it("leaves a step running until its output arrives", () => {
    const rows = followAll(session().slice(0, 7)).rows;
    expect(rows.at(-1)).toMatchObject({ kind: "step", state: "running" });
  });

  it("marks a step whose output failed as an error", () => {
    const rows = followAll(beforeEnd({ content: "no such file", success: false })).rows;
    expect(rows[2]).toMatchObject({ kind: "step", id: "call-1", state: "error" });
  });

  it("marks a step whose output object succeeded as done", () => {
    const rows = followAll(beforeEnd({ content: "example.txt", success: true })).rows;
    expect(rows[2]).toMatchObject({ kind: "step", state: "done" });
  });

  it("clips a long argument summary", () => {
    const long = "x".repeat(300);
    const rows = followAll([item({ type: "function_call", name: "shell", arguments: long, call_id: "call-2" })]).rows;
    expect(rows[0]).toMatchObject({ summary: `${"x".repeat(200)}…` });
  });

  it("ends the turn only at task_complete", () => {
    expect(followAll(beforeEnd()).turnEnded).toBe(false);
    expect(followAll(session()).turnEnded).toBe(true);
  });

  it("ends the turn at turn_aborted", () => {
    expect(followAll([...beforeEnd(), event("turn_aborted")]).turnEnded).toBe(true);
  });

  it("reopens the turn on a new task or user message", () => {
    expect(followAll([...session(), event("task_started")]).turnEnded).toBe(false);
    expect(followAll([...session(), message("user", "And again")]).turnEnded).toBe(false);
  });

  it("gives the same state for two chunks split mid-line", () => {
    const whole = text(session());
    const cut = Math.floor(whole.length / 2) + 7;
    const first = followCodex(EMPTY_TRANSCRIPT, whole.slice(0, cut));
    const second = followCodex(first, whole.slice(cut));
    expect(second).toEqual(followAll(session()));
    expect(first.rest).not.toBe("");
  });

  it("ignores a broken line", () => {
    const whole = `${text(session().slice(0, 4))}{"type": "response_item", "payl\n[1,2]\n${text(session().slice(4))}`;
    expect(followCodex(EMPTY_TRANSCRIPT, whole)).toEqual(followAll(session()));
  });

  it("does not mutate the input state", () => {
    const first = followAll(session().slice(0, 7));
    const frozen = JSON.stringify(first);
    followCodex(first, text(session().slice(7)));
    expect(JSON.stringify(first)).toBe(frozen);
  });

  it("reads a custom tool call as one step that ends done", () => {
    const call = item({
      type: "custom_tool_call",
      name: "apply_patch",
      input: "replace demo",
      call_id: "call-3",
      status: "completed",
    });
    const output = item({
      type: "custom_tool_call_output",
      call_id: "call-3",
      output: [{ type: "input_text", text: "applied" }],
    });
    expect(followAll([call]).rows).toEqual([
      {
        kind: "step",
        id: "call-3",
        tool: "apply_patch",
        summary: "replace demo",
        state: "running",
        arguments: "replace demo",
        stepKind: "edit",
      },
    ]);
    expect(followAll([message("user", "Apply the patch"), call, output, message("assistant", "Applied.")]).rows).toEqual([
      { kind: "user", text: "Apply the patch" },
      {
        kind: "step",
        id: "call-3",
        tool: "apply_patch",
        summary: "replace demo",
        state: "done",
        arguments: "replace demo",
        result: "applied",
        stepKind: "edit",
      },
      { kind: "assistant", text: "Applied." },
    ]);
  });

  it("hides a user message that starts with <turn_aborted>", () => {
    const hidden = followAll([...session(), message("user", "<turn_aborted>"), message("user", "<turn_aborted>\nstopped")]);
    expect(hidden.rows).toEqual(followAll(session()).rows);
    expect(hidden.turnEnded).toBe(true);
    const kept = followAll([message("user", "The note mentions <turn_aborted>")]);
    expect(kept.rows).toEqual([{ kind: "user", text: "The note mentions <turn_aborted>" }]);
  });

  it("keeps a purpose from toolSummary and a bounded output", () => {
    const args = '{"cmd":"ls","toolSummary":"List the project files"}';
    const state = followAll([
      item({ type: "function_call", name: "shell", arguments: args, call_id: "call-4" }),
      item({ type: "function_call_output", call_id: "call-4", output: "example.txt" }),
      item({ type: "function_call", name: "read", arguments: "{}", call_id: "call-5", toolSummary: "Open the notes" }),
    ]);
    expect(state.rows[0]).toMatchObject({
      kind: "step",
      tool: "shell",
      state: "done",
      stepKind: "shell",
      purpose: "List the project files",
      arguments: args,
      result: "example.txt",
    });
    expect(state.rows[1]).toMatchObject({ kind: "step", tool: "read", stepKind: "read", purpose: "Open the notes" });
  });

  it("bounds arguments and result and redacts secrets", () => {
    const secret = `ghp_${"z9Y8".repeat(6)}`;
    const state = followAll([
      item({ type: "function_call", name: "shell", arguments: "x".repeat(5000), call_id: "call-6" }),
      item({ type: "function_call_output", call_id: "call-6", output: "y".repeat(9000) }),
      item({ type: "function_call", name: "shell", arguments: `{"cmd":"echo ${secret}"}`, call_id: "call-7" }),
      item({ type: "function_call_output", call_id: "call-7", output: `output ${secret}` }),
    ]);
    const [long, secretRow] = state.rows;
    if (long?.kind !== "step" || secretRow?.kind !== "step") throw new Error("expected steps");
    expect(long.summary.length).toBe(201);
    expect(long.arguments?.length).toBe(4000);
    expect(long.arguments?.endsWith("…")).toBe(true);
    expect(long.result?.length).toBe(8000);
    expect(long.result?.endsWith("…")).toBe(true);
    expect(secretRow.arguments).toBe("[redacted]");
    expect(secretRow.result).toBe("[redacted]");
  });
});
