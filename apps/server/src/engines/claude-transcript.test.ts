import { describe, expect, it } from "vitest";
import { claudeErrorAfter, claudeLimitAfter, followClaude } from "./claude-transcript.js";
import { EMPTY_TRANSCRIPT, clip, splitLines } from "./transcript.js";
import type { TranscriptState } from "./transcript.js";

function lines(entries: readonly unknown[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join("\n");
}

function sessionLines(): readonly unknown[] {
  return [
    { type: "user", message: { role: "user", content: "Read the example file" } },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Reading it now." }],
        stop_reason: "tool_use",
      },
    },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "tool-1", name: "Read", input: { file_path: "/tmp/example.txt" } }],
        stop_reason: "tool_use",
      },
    },
    {
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tool-1", content: "hello" }],
      },
    },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "The file says hello." }],
        stop_reason: "end_turn",
      },
    },
  ];
}

function followAll(text: string): TranscriptState {
  return followClaude(EMPTY_TRANSCRIPT, text);
}

describe("splitLines", () => {
  it("keeps the unfinished tail as rest", () => {
    expect(splitLines("", "one\ntw")).toEqual({ lines: ["one"], rest: "tw" });
  });

  it("joins rest with the chunk", () => {
    expect(splitLines("tw", "o\n")).toEqual({ lines: ["two"], rest: "" });
  });

  it("keeps blank complete lines", () => {
    expect(splitLines("", "one\n\n")).toEqual({ lines: ["one", ""], rest: "" });
  });

  it("returns nothing for a chunk without a newline", () => {
    expect(splitLines("", "one")).toEqual({ lines: [], rest: "one" });
  });
});

describe("clip", () => {
  it("returns short text unchanged", () => {
    expect(clip("abc", 3)).toBe("abc");
  });

  it("appends an ellipsis when it cuts", () => {
    expect(clip("abcd", 3)).toBe("abc…");
  });

  it("keeps the ellipsis when max is zero", () => {
    expect(clip("abc", 0)).toBe("…");
  });
});

describe("followClaude", () => {
  it("turns a session into ordered rows", () => {
    const state = followAll(`${lines(sessionLines())}\n`);
    expect(state.rows.map((row) => row.kind)).toEqual(["user", "assistant", "step", "assistant"]);
    expect(state.rows).toEqual([
      { kind: "user", text: "Read the example file" },
      { kind: "assistant", text: "Reading it now." },
      {
        kind: "step",
        id: "tool-1",
        tool: "Read",
        summary: JSON.stringify({ file_path: "/tmp/example.txt" }),
        state: "done",
        arguments: JSON.stringify({ file_path: "/tmp/example.txt" }),
        result: "hello",
        stepKind: "read",
      },
      { kind: "assistant", text: "The file says hello." },
    ]);
  });

  it("marks a failed tool result as an error", () => {
    const text = `${lines([
      {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id: "tool-2", name: "Read", input: { file_path: "/tmp/example.txt" } }],
          stop_reason: "tool_use",
        },
      },
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "tool-2", content: "missing", is_error: true }],
        },
      },
    ])}\n`;
    const state = followAll(text);
    expect(state.rows).toEqual([
      {
        kind: "step",
        id: "tool-2",
        tool: "Read",
        summary: JSON.stringify({ file_path: "/tmp/example.txt" }),
        state: "error",
        arguments: JSON.stringify({ file_path: "/tmp/example.txt" }),
        result: "missing",
        stepKind: "read",
      },
    ]);
  });

  it("ends the turn only on the closing line", () => {
    const entries = sessionLines();
    const throughTool = followAll(`${lines(entries.slice(0, 3))}\n`);
    expect(throughTool.turnEnded).toBe(false);
    const complete = followAll(`${lines(entries)}\n`);
    expect(complete.turnEnded).toBe(true);
  });

  it("gives the same state for one chunk and two", () => {
    const text = `${lines(sessionLines())}\n`;
    const cut = text.indexOf("The file says");
    const one = followAll(text);
    const two = followClaude(followClaude(EMPTY_TRANSCRIPT, text.slice(0, cut)), text.slice(cut));
    expect(two).toEqual(one);
  });

  it("ignores broken and sidechain lines", () => {
    const text = `${lines([
      { type: "user", message: { content: "kept" } },
      { type: "user", message: { content: "sidechain" }, isSidechain: true },
      { type: "user", message: { content: "meta" }, isMeta: true },
      { type: "summary", summary: "ignored" },
    ])}\n{"type":"user",`;
    const state = followAll(text);
    expect(state.rows).toEqual([{ kind: "user", text: "kept" }]);
    expect(state.rest).toBe('{"type":"user",');
  });

  it("keeps a finished turn finished through metadata-only lines", () => {
    const ended = followAll(`${lines(sessionLines())}\n`);
    const metadata = `${lines([
      { type: "system", subtype: "turn_duration", durationMs: 1234 },
      { type: "user", message: { role: "user", content: "" } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: "not shown" }], stop_reason: null } },
      { type: "progress", data: { type: "agent_progress" } },
    ])}\n`;
    const next = followClaude(ended, metadata);
    expect(next.rows).toEqual(ended.rows);
    expect(next.turnEnded).toBe(true);
  });

  it("does not keep the turn ended after a later tool call", () => {
    const text = `${lines([
      {
        type: "assistant",
        message: {
          content: [{ type: "text", text: "API Error: The response stopped arriving" }],
          stop_reason: "end_turn",
        },
      },
      {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id: "tool-4", name: "Bash", input: { command: "true" } }],
          stop_reason: "tool_use",
        },
      },
    ])}\n`;
    expect(followAll(text).turnEnded).toBe(false);
  });

  it("reopens the turn on a new user line", () => {
    const ended = followAll(`${lines(sessionLines())}\n`);
    expect(ended.turnEnded).toBe(true);
    const reopened = followClaude(ended, `${JSON.stringify({ type: "user", message: { content: "again" } })}\n`);
    expect(reopened.turnEnded).toBe(false);
    expect(reopened.rows.at(-1)).toEqual({ kind: "user", text: "again" });
  });

  it("joins text blocks and skips empty ones", () => {
    const state = followAll(
      `${lines([
        { type: "user", message: { content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] } },
        { type: "assistant", message: { content: [{ type: "thinking", thinking: "hmm" }], stop_reason: null } },
        { type: "user", message: { content: "" } },
      ])}\n`,
    );
    expect(state.rows).toEqual([{ kind: "user", text: "one\ntwo" }]);
    expect(state.turnEnded).toBe(false);
  });

  it("clips a long tool input", () => {
    const input = { file_path: `/${"a".repeat(300)}` };
    const state = followAll(
      `${lines([
        { type: "assistant", message: { content: [{ type: "tool_use", id: "tool-3", name: "Read", input }] } },
      ])}\n`,
    );
    const row = state.rows[0];
    expect(row?.kind).toBe("step");
    if (row?.kind !== "step") return;
    expect(row.summary).toBe(clip(JSON.stringify(input), 200));
    expect(row.summary.endsWith("…")).toBe(true);
  });

  it("does not mutate the input state", () => {
    const before = followAll("");
    const frozen: TranscriptState = { rows: before.rows, turnEnded: false, rest: "" };
    followClaude(frozen, `${lines(sessionLines())}\n`);
    expect(frozen).toEqual({ rows: [], turnEnded: false, rest: "" });
  });

  it("skips a compaction summary and each wrapped user tag", () => {
    const tags = [
      "<command-message>",
      "<command-name>",
      "<command-args>",
      "<local-command-stdout>",
      "<local-command-stderr>",
      "<local-command-caveat>",
      "<system-reminder>",
      "<task-notification>",
      "<bash-input>",
      "<bash-stdout>",
      "<bash-stderr>",
    ];
    const wrapped = tags.map((tag) => ({ type: "user", message: { role: "user", content: `${tag}not a person` } }));
    const state = followAll(
      `${lines([
        { type: "user", message: { role: "user", content: "Add a test" } },
        { type: "user", isCompactSummary: true, message: { role: "user", content: "Earlier turns were compacted." } },
        ...wrapped,
        { type: "user", message: { role: "user", content: "[Request interrupted by user]" } },
        { type: "user", message: { role: "user", content: "[Request interrupted by user for tool use]" } },
        { type: "user", message: { role: "user", content: "See <system-reminder> in the notes" } },
        {
          type: "assistant",
          message: { role: "assistant", content: [{ type: "text", text: "Added it." }], stop_reason: "end_turn" },
        },
      ])}\n`,
    );
    expect(state.rows).toEqual([
      { kind: "user", text: "Add a test" },
      { kind: "user", text: "See <system-reminder> in the notes" },
      { kind: "assistant", text: "Added it." },
    ]);
  });

  it("keeps a finished turn ended when the next user line is skipped", () => {
    const ended = followAll(`${lines(sessionLines())}\n`);
    const next = followClaude(ended, `${JSON.stringify({ type: "user", message: { content: "<system-reminder>note" } })}\n`);
    expect(next.turnEnded).toBe(true);
    expect(next.rows).toEqual(ended.rows);
  });

  it("settles a step when skipped user text shares the line with a tool result", () => {
    const state = followAll(
      `${lines([
        {
          type: "assistant",
          message: { content: [{ type: "tool_use", id: "tool-9", name: "Read", input: { file_path: "/home/test/demo/parse.ts" } }] },
        },
        {
          type: "user",
          message: {
            content: [
              { type: "text", text: "<local-command-stdout>ok" },
              { type: "tool_result", tool_use_id: "tool-9", content: "ok" },
            ],
          },
        },
      ])}\n`,
    );
    expect(state.rows).toEqual([
      {
        kind: "step",
        id: "tool-9",
        tool: "Read",
        summary: JSON.stringify({ file_path: "/home/test/demo/parse.ts" }),
        state: "done",
        arguments: JSON.stringify({ file_path: "/home/test/demo/parse.ts" }),
        result: "ok",
        stepKind: "read",
      },
    ]);
  });

  it("leaves a running step when the user line is an interrupt notice", () => {
    const state = followAll(
      `${lines([
        {
          type: "assistant",
          message: { content: [{ type: "tool_use", id: "tool-8", name: "Bash", input: { command: "true" } }] },
        },
        { type: "user", message: { content: "[Request interrupted by user for tool use]" } },
      ])}\n`,
    );
    expect(state.rows).toEqual([
      {
        kind: "step",
        id: "tool-8",
        tool: "Bash",
        summary: JSON.stringify({ command: "true" }),
        state: "running",
        arguments: JSON.stringify({ command: "true" }),
        stepKind: "shell",
      },
    ]);
  });

  it("ends the turn on a text-only answer even when the gateway reports tool_use", () => {
    const state = followAll(
      `${lines([
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Done." }],
            stop_reason: "tool_use",
          },
        },
      ])}\n`,
    );
    expect(state.rows).toEqual([{ kind: "assistant", text: "Done." }]);
    expect(state.turnEnded).toBe(true);
  });

  it("ends the turn on a text-only answer when the gateway reports no stop reason", () => {
    const state = followAll(
      `${lines([
        {
          type: "assistant",
          message: { content: [{ type: "text", text: "Done." }], stop_reason: null },
        },
      ])}\n`,
    );
    expect(state.turnEnded).toBe(true);
  });

  it("ends the turn on a string answer even when the gateway reports tool_use", () => {
    const state = followAll(
      `${lines([
        {
          type: "assistant",
          message: { content: "Done.", stop_reason: "tool_use" },
        },
      ])}\n`,
    );
    expect(state.rows).toEqual([{ kind: "assistant", text: "Done." }]);
    expect(state.turnEnded).toBe(true);
  });

  it("keeps the turn open when a text answer also calls a tool", () => {
    const state = followAll(
      `${lines([
        {
          type: "assistant",
          message: {
            content: [
              { type: "text", text: "Reading it now." },
              { type: "tool_use", id: "tool-10", name: "Read", input: { file_path: "/tmp/a" } },
            ],
            stop_reason: "tool_use",
          },
        },
      ])}\n`,
    );
    expect(state.turnEnded).toBe(false);
  });

  it("keeps bounded arguments, purpose, and result text", () => {
    const longInput = { file_path: "/tmp/long.txt", content: "x".repeat(5000) };
    const longOutput = "y".repeat(9000);
    const state = followAll(
      `${lines([
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "tool-11",
                name: "Write",
                input: { ...longInput, description: "Write the long notes" },
              },
            ],
            stop_reason: "tool_use",
          },
        },
        {
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: "tool-11", content: longOutput }] },
        },
      ])}\n`,
    );
    const row = state.rows[0];
    if (row?.kind !== "step") throw new Error("expected a step");
    expect(row).toMatchObject({ tool: "Write", state: "done", stepKind: "edit", purpose: "Write the long notes" });
    expect(row.arguments?.length).toBe(4000);
    expect(row.arguments?.endsWith("…")).toBe(true);
    expect(row.result?.length).toBe(8000);
    expect(row.result?.endsWith("…")).toBe(true);
  });

  it("maps Skill calls and skill paths to the skill kind", () => {
    const secret = `ghp_${"a1B2".repeat(6)}`;
    const state = followAll(
      `${lines([
        {
          type: "assistant",
          message: {
            content: [
              { type: "tool_use", id: "tool-12", name: "Skill", input: { skill: "ui-audit" } },
              {
                type: "tool_use",
                id: "tool-13",
                name: "Bash",
                input: { command: `echo ${secret}`, description: "Run a safe check" },
              },
            ],
            stop_reason: "tool_use",
          },
        },
        {
          type: "user",
          message: {
            content: [
              { type: "tool_result", tool_use_id: "tool-12", content: "skill read" },
              { type: "tool_result", tool_use_id: "tool-13", content: `output ${secret}` },
            ],
          },
        },
      ])}\n`,
    );
    const [skill, bash] = state.rows;
    if (skill?.kind !== "step" || bash?.kind !== "step") throw new Error("expected steps");
    expect(skill).toMatchObject({ stepKind: "skill", arguments: '{"skill":"ui-audit"}', result: "skill read" });
    expect(bash).toMatchObject({ stepKind: "shell", purpose: "Run a safe check", result: "[redacted]" });
    expect(bash.arguments).toBe("[redacted]");
    expect(bash.stepKind).toBe("shell");
  });
});

describe("claudeLimitAfter", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const resetSeconds = Date.parse("2026-12-01T15:00:00Z") / 1000;
  const errorLine = (fields: Record<string, unknown>, said: string): string =>
    JSON.stringify({
      type: "assistant",
      isApiErrorMessage: true,
      error: "rate_limit",
      ...fields,
      message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: said }] },
    });
  const reply = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Done." }] } });

  it("reads the reset time Claude Code reports with a usage limit", () => {
    const line = errorLine(
      { apiError: "usage_limit_reached", apiErrorParams: { rate_limit_info: { status: "rejected", resetsAt: resetSeconds } } },
      "You've hit your session limit",
    );
    expect(claudeLimitAfter(`${line}\n`, null, now)).toEqual({ resetsAt: "2026-12-01T15:00:00.000Z" });
  });

  it("reads the older limit text with its reset time", () => {
    expect(claudeLimitAfter(errorLine({}, `Claude AI usage limit reached|${String(resetSeconds)}`), null, now)).toEqual({
      resetsAt: "2026-12-01T15:00:00.000Z",
    });
  });

  it("takes a limit text without a reset time", () => {
    expect(claudeLimitAfter(errorLine({}, "You've hit your weekly limit"), null, now)).toEqual({ resetsAt: null });
  });

  it("ignores other rate limits, other errors, and limits that already reset", () => {
    expect(claudeLimitAfter(errorLine({}, "API Error: Request rejected (429)"), null, now)).toBeNull();
    expect(claudeLimitAfter(errorLine({ error: "server_error" }, "You've hit your session limit"), null, now)).toBeNull();
    const reset = errorLine({ apiErrorParams: { rate_limit_info: { status: "rejected", resetsAt: resetSeconds - 86_400 } } }, "You've hit your session limit");
    expect(claudeLimitAfter(reset, null, now)).toBeNull();
  });

  it("drops a limit once Claude answers again", () => {
    const limit = { resetsAt: null };
    expect(claudeLimitAfter(`${reply}\n`, limit, now)).toBeNull();
    expect(claudeLimitAfter(`${reply}\n${errorLine({}, "You've hit your session limit")}\n`, null, now)).toEqual(limit);
    expect(claudeLimitAfter('{"type":"user","message":{"role":"user","content":"go on"}}\n', limit, now)).toBe(limit);
  });
});

describe("claudeErrorAfter", () => {
  const now = new Date("2026-12-04T11:00:00.000Z");
  const apiError = (extra: Record<string, unknown> = {}): string =>
    `${JSON.stringify({
      type: "assistant",
      isApiErrorMessage: true,
      message: { role: "assistant", content: [{ type: "text", text: "API Error: Can't reach the API server (EAI_AGAIN)" }] },
      ...extra,
    })}\n`;

  it("reads the error entry Claude Code writes when it gives up", () => {
    expect(claudeErrorAfter(apiError(), null, now)).toBe("API Error: Can't reach the API server (EAI_AGAIN)");
  });

  it("clears the error once the session moves on", () => {
    const user = `${JSON.stringify({ type: "user", message: { role: "user", content: "continue" } })}\n`;
    const reply = `${JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } })}\n`;
    expect(claudeErrorAfter(user, "API Error: x", now)).toBeNull();
    expect(claudeErrorAfter(reply, "API Error: x", now)).toBeNull();
    expect(claudeErrorAfter("", "API Error: x", now)).toBe("API Error: x");
  });

  it("leaves a usage limit to the account switch", () => {
    const limit = apiError({
      error: "rate_limit",
      apiError: "usage_limit_reached",
      apiErrorParams: { rate_limit_info: { status: "rejected", resetsAt: Date.parse("2026-12-04T15:00:00Z") / 1000 } },
      message: { role: "assistant", content: [{ type: "text", text: "You've hit your session limit" }] },
    });
    expect(claudeErrorAfter(limit, null, now)).toBeNull();
  });
});
