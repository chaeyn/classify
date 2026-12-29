import { redactStoredText } from "../tools/redact.js";
import { deriveStepMeta } from "../tools/step-meta.js";
import { bounded, clip, splitLines } from "./transcript.js";
import type { TranscriptFollower, TranscriptRow, TranscriptState } from "./transcript.js";

const SUMMARY_MAX = 200;
const ARGUMENTS_MAX = 4000;
const RESULT_MAX = 8000;
const HIDDEN_PREFIXES = ["<environment_context>", "<user_instructions>", "<turn_aborted>"] as const;

type Fields = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLine(line: string): Fields | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const texts: string[] = [];
  for (const block of content as readonly unknown[]) {
    if (!isRecord(block)) continue;
    const type = block["type"];
    if (type !== "input_text" && type !== "output_text") continue;
    if (typeof block["text"] === "string") texts.push(block["text"]);
  }
  return texts.join("\n");
}

function isHidden(text: string): boolean {
  return HIDDEN_PREFIXES.some((prefix) => text.startsWith(prefix));
}

function applyMessage(state: TranscriptState, payload: Fields): TranscriptState {
  const role = payload["role"];
  const text = textOf(payload["content"]);
  if (role === "assistant") {
    if (text === "") return state;
    return { ...state, rows: [...state.rows, { kind: "assistant", text }] };
  }
  if (role !== "user") return state;
  if (text === "" || isHidden(text)) return state;
  return { ...state, rows: [...state.rows, { kind: "user", text }], turnEnded: false };
}

function applyCall(state: TranscriptState, payload: Fields, source: "arguments" | "input"): TranscriptState {
  const id = payload["call_id"];
  const tool = payload["name"];
  if (typeof id !== "string" || typeof tool !== "string") return state;
  const raw = payload[source];
  const rawText = typeof raw === "string" ? raw : raw === undefined || raw === null ? "" : JSON.stringify(raw);
  const summary = clip(typeof raw === "string" ? raw : "", SUMMARY_MAX);
  const direct = directPurpose(payload);
  const meta = deriveStepMeta({
    tool,
    ...(rawText.length === 0 ? {} : { arguments: rawText }),
    ...(direct === undefined ? {} : { purpose: direct }),
  });
  return {
    ...state,
    rows: [
      ...state.rows,
      {
        kind: "step",
        id,
        tool,
        summary,
        state: "running",
        ...(rawText.length === 0 ? {} : { arguments: bounded(redactStoredText(rawText), ARGUMENTS_MAX) }),
        stepKind: meta.kind,
        ...(meta.purpose === undefined ? {} : { purpose: meta.purpose }),
      },
    ],
  };
}

function directPurpose(payload: Fields): string | undefined {
  for (const value of [payload["toolSummary"], payload["tool_summary"]]) {
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return undefined;
}

function settleCall(state: TranscriptState, payload: Fields, failed: boolean, output?: unknown): TranscriptState {
  const id = payload["call_id"];
  if (typeof id !== "string") return state;
  const index = state.rows.findIndex((row) => row.kind === "step" && row.id === id);
  const target = state.rows[index];
  if (target === undefined || target.kind !== "step") return state;
  const result = outputText(output);
  const rows: TranscriptRow[] = [...state.rows];
  rows[index] = {
    ...target,
    state: failed ? "error" : "done",
    ...(result.length === 0 ? {} : { result: bounded(redactStoredText(result), RESULT_MAX) }),
  };
  return { ...state, rows };
}

function applyOutput(state: TranscriptState, payload: Fields): TranscriptState {
  const output = payload["output"];
  return settleCall(state, payload, isRecord(output) && output["success"] === false, output);
}

function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const parts: string[] = [];
    for (const block of output) {
      if (!isRecord(block)) continue;
      const type = block["type"];
      if ((type === "input_text" || type === "output_text" || type === "text") && typeof block["text"] === "string") {
        parts.push(block["text"]);
      }
    }
    return parts.join("\n");
  }
  if (isRecord(output) && output["content"] !== undefined) return outputText(output["content"]);
  return "";
}

function applyItem(state: TranscriptState, payload: Fields): TranscriptState {
  const type = payload["type"];
  if (type === "message") return applyMessage(state, payload);
  if (type === "function_call") return applyCall(state, payload, "arguments");
  if (type === "function_call_output") return applyOutput(state, payload);
  if (type === "custom_tool_call") return applyCall(state, payload, "input");
  if (type === "custom_tool_call_output") return settleCall(state, payload, false, payload["output"]);
  return state;
}

function applyEvent(state: TranscriptState, payload: Fields): TranscriptState {
  const type = payload["type"];
  if (type === "task_complete" || type === "turn_aborted") return { ...state, turnEnded: true };
  if (type === "task_started") return { ...state, turnEnded: false };
  return state;
}

function applyLine(state: TranscriptState, line: string): TranscriptState {
  const parsed = parseLine(line);
  if (parsed === null) return state;
  const payload = parsed["payload"];
  if (!isRecord(payload)) return state;
  if (parsed["type"] === "response_item") return applyItem(state, payload);
  if (parsed["type"] === "event_msg") return applyEvent(state, payload);
  return state;
}

function firstUserText(head: string): string | null {
  for (const line of head.split("\n")) {
    if (line.trim() === "") continue;
    const parsed = parseLine(line);
    if (parsed === null || parsed["type"] !== "response_item") continue;
    const payload = parsed["payload"];
    if (!isRecord(payload) || payload["type"] !== "message" || payload["role"] !== "user") continue;
    const text = textOf(payload["content"]);
    if (text === "" || isHidden(text)) continue;
    return text;
  }
  return null;
}

function follow(state: TranscriptState, chunk: string): TranscriptState {
  const { lines, rest } = splitLines(state.rest, chunk);
  let next: TranscriptState = { rows: state.rows, turnEnded: state.turnEnded, rest: "" };
  for (const line of lines) next = applyLine(next, line);
  return { rows: next.rows, turnEnded: next.turnEnded, rest };
}

export const followCodex: TranscriptFollower = Object.assign(follow, { firstUserText });
