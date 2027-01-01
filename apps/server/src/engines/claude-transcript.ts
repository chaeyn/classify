import { field } from "../providers/agent/jsonrpc.js";
import { claudeLimitFromRateLimit, isClaudeLimitText, type ClaudeLimit } from "../providers/agent/usage.js";
import { resetFromEpochSeconds } from "../providers/usage.js";
import { redactStoredText } from "../tools/redact.js";
import { deriveStepMeta } from "../tools/step-meta.js";
import { bounded, clip, splitLines } from "./transcript.js";
import type { TranscriptFollower, TranscriptRow, TranscriptState } from "./transcript.js";

const SUMMARY_MAX = 200;
const ARGUMENTS_MAX = 4000;
const RESULT_MAX = 8000;

const SKIPPED_USER_TAGS = [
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
] as const;

const SKIPPED_USER_TEXT = ["[Request interrupted by user]", "[Request interrupted by user for tool use]"] as const;

type RowState = "running" | "done" | "error";

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLine(line: string): Readonly<Record<string, unknown>> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed["isSidechain"] === true || parsed["isMeta"] === true || parsed["isCompactSummary"] === true) return null;
  const type = parsed["type"];
  if (type !== "user" && type !== "assistant") return null;
  return parsed;
}

function settleStep(rows: readonly TranscriptRow[], block: Readonly<Record<string, unknown>>): readonly TranscriptRow[] {
  const id = block["tool_use_id"];
  if (typeof id !== "string") return rows;
  const state: RowState = block["is_error"] === true ? "error" : "done";
  const index = rows.findIndex((row) => row.kind === "step" && row.id === id);
  const target = rows[index];
  if (target === undefined || target.kind !== "step") return rows;
  const output = toolResultText(block["content"]);
  const next = [...rows];
  next[index] = {
    ...target,
    state,
    ...(output.length === 0 ? {} : { result: bounded(redactStoredText(output), RESULT_MAX) }),
  };
  return next;
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block["type"] === "text" && typeof block["text"] === "string") parts.push(block["text"]);
  }
  return parts.join("\n");
}

function isSkippedUserText(text: string): boolean {
  if (SKIPPED_USER_TEXT.some((phrase) => text === phrase)) return true;
  return SKIPPED_USER_TAGS.some((tag) => text.startsWith(tag));
}

interface UserParts {
  readonly text: string;
  readonly rows: readonly TranscriptRow[];
  readonly sawToolResult: boolean;
}

function userParts(rows: readonly TranscriptRow[], content: unknown): UserParts | null {
  if (typeof content === "string") return { text: content, rows, sawToolResult: false };
  if (!Array.isArray(content)) return null;
  const texts: string[] = [];
  let next = rows;
  let sawToolResult = false;
  for (const block of content) {
    if (!isRecord(block)) continue;
    const type = block["type"];
    if (type === "text" && typeof block["text"] === "string") {
      texts.push(block["text"]);
      continue;
    }
    if (type === "tool_result") {
      sawToolResult = true;
      next = settleStep(next, block);
    }
  }
  return { text: texts.join("\n"), rows: next, sawToolResult };
}

function applyUser(state: TranscriptState, line: Readonly<Record<string, unknown>>): TranscriptState {
  const message = line["message"];
  if (!isRecord(message)) return state;
  const parts = userParts(state.rows, message["content"]);
  if (parts === null) return state;
  const skipped = isSkippedUserText(parts.text);
  if (skipped && !parts.sawToolResult) return state;
  const text = skipped ? "" : parts.text;
  if (text === "" && parts.rows === state.rows) return state;
  const rows = text === "" ? parts.rows : [...parts.rows, { kind: "user", text } as const];
  return { rows, turnEnded: false, rest: state.rest };
}

function applyAssistant(state: TranscriptState, line: Readonly<Record<string, unknown>>): TranscriptState {
  const message = line["message"];
  const content = isRecord(message) ? message["content"] : undefined;
  const stopReason = isRecord(message) ? message["stop_reason"] : undefined;
  const stopped = stopReason === "end_turn" || stopReason === "stop_sequence";
  if (typeof content === "string") {
    const rows = content === "" ? state.rows : [...state.rows, { kind: "assistant", text: content } as const];
    return { rows, turnEnded: stopped || content !== "" || state.turnEnded, rest: state.rest };
  }
  if (!Array.isArray(content)) return { rows: state.rows, turnEnded: stopped || state.turnEnded, rest: state.rest };
  let rows = state.rows;
  let hasText = false;
  let hasToolUse = false;
  for (const block of content as readonly unknown[]) {
    if (!isRecord(block)) continue;
    const type = block["type"];
    if (type === "text" && typeof block["text"] === "string" && block["text"] !== "") {
      hasText = true;
      rows = [...rows, { kind: "assistant", text: block["text"] } as const];
      continue;
    }
    if (type === "tool_use") {
      hasToolUse = true;
      if (typeof block["id"] === "string" && typeof block["name"] === "string") {
        const input = block["input"] ?? null;
        const inputJson = JSON.stringify(input);
        const meta = deriveStepMeta({ tool: block["name"], arguments: input });
        rows = [
          ...rows,
          {
            kind: "step",
            id: block["id"],
            tool: block["name"],
            summary: clip(inputJson, SUMMARY_MAX),
            state: "running",
            arguments: bounded(redactStoredText(inputJson), ARGUMENTS_MAX),
            stepKind: meta.kind,
            ...(meta.purpose === undefined ? {} : { purpose: meta.purpose }),
          } as const,
        ];
      }
    }
  }
  const worked = hasText || hasToolUse;
  const ended = worked ? stopped || (hasText && !hasToolUse) : stopped || state.turnEnded;
  return { rows, turnEnded: ended, rest: state.rest };
}

function applyLine(state: TranscriptState, line: string): TranscriptState {
  const parsed = parseLine(line);
  if (parsed === null) return state;
  if (parsed["type"] === "user") return applyUser(state, parsed);
  return applyAssistant(state, parsed);
}

const COMMAND_USER_TAGS = new Set(["<command-message>", "<command-name>", "<command-args>"]);
const SKIPPED_FIRST_USER_TAGS = SKIPPED_USER_TAGS.filter((tag) => !COMMAND_USER_TAGS.has(tag));

function firstUserText(head: string): string | null {
  for (const line of head.split("\n")) {
    if (line.trim() === "") continue;
    const parsed = parseLine(line);
    if (parsed === null || parsed["type"] !== "user") continue;
    const message = parsed["message"];
    if (!isRecord(message)) continue;
    const parts = userParts([], message["content"]);
    if (parts === null || parts.text === "") continue;
    if (SKIPPED_USER_TEXT.some((phrase) => parts.text === phrase)) continue;
    if (SKIPPED_FIRST_USER_TAGS.some((tag) => parts.text.startsWith(tag))) continue;
    return parts.text;
  }
  return null;
}

function follow(state: TranscriptState, chunk: string): TranscriptState {
  const { lines, rest } = splitLines(state.rest, chunk);
  let next: TranscriptState = { rows: state.rows, turnEnded: state.turnEnded, rest: "" };
  for (const line of lines) next = applyLine(next, line);
  return { rows: next.rows, turnEnded: next.turnEnded, rest };
}

export const followClaude: TranscriptFollower = Object.assign(follow, { firstUserText });

const API_ERROR_MARK = '"isApiErrorMessage":true';
const ASSISTANT_MARK = '"type":"assistant"';
const USER_MARK = '"type":"user"';
const ERROR_MAX = 300;
const OLD_LIMIT = /^Claude AI usage limit reached\|(\d+)/;

export function claudeLimitAfter(chunk: string, before: ClaudeLimit | null, now: Date): ClaudeLimit | null {
  let found = before;
  for (const line of chunk.split("\n")) {
    if (line.includes(API_ERROR_MARK)) found = limitOfLine(line, now) ?? found;
    else if (line.includes(ASSISTANT_MARK)) found = null;
  }
  return found;
}

function limitOfLine(line: string, now: Date): ClaudeLimit | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed["type"] !== "assistant" || parsed["isApiErrorMessage"] !== true || parsed["error"] !== "rate_limit") return null;
  const info = field(parsed, "apiErrorParams", "rate_limit_info");
  const reset = field(info, "resetsAt");
  if (typeof reset === "number" && reset * 1000 <= now.getTime()) return null;
  const reported = claudeLimitFromRateLimit(info, now);
  if (reported !== null) return reported;
  const said = errorText(parsed["message"]);
  const old = OLD_LIMIT.exec(said);
  if (old !== null) return Number(old[1]) * 1000 <= now.getTime() ? null : { resetsAt: resetFromEpochSeconds(Number(old[1]), now) };
  return parsed["apiError"] === "usage_limit_reached" || isClaudeLimitText(said) ? { resetsAt: null } : null;
}

function errorText(message: unknown): string {
  const content = isRecord(message) ? message["content"] : undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const first = (content as readonly unknown[]).find((block) => isRecord(block) && typeof block["text"] === "string");
  return isRecord(first) && typeof first["text"] === "string" ? first["text"] : "";
}

export function claudeErrorAfter(chunk: string, before: string | null, now: Date): string | null {
  let found = before;
  for (const line of chunk.split("\n")) {
    if (line.includes(API_ERROR_MARK)) found = errorOfLine(line, now);
    else if (line.includes(ASSISTANT_MARK) || line.includes(USER_MARK)) found = null;
  }
  return found;
}

function errorOfLine(line: string, now: Date): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed["type"] !== "assistant" || parsed["isApiErrorMessage"] !== true) return null;
  if (limitOfLine(line, now) !== null) return null;
  const said = errorText(parsed["message"]).trim();
  const named = typeof parsed["error"] === "string" ? `API Error: ${parsed["error"]}` : "API Error";
  return clip(said === "" ? named : said, ERROR_MAX);
}
