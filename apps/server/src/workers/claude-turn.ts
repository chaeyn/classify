import type { Worker } from "@chaeyn/classify-protocol";
import type { RunFact } from "./status.js";

export type ClaudeScreen = "working" | "idle" | "unknown";

export type TurnSignal = "run-fact" | "transcript";

export interface ClaudeWatch {
  readonly status: Worker["status"];
  readonly run: RunFact;
  readonly resultEnded: boolean;
  readonly transcriptEnded: boolean;
  readonly screen: ClaudeScreen;
  readonly followUp: boolean;
  readonly resumed: boolean;
  readonly error: string | null;
  readonly quiet: boolean;
}

export interface ClaudeDecision {
  readonly run: RunFact;
  readonly turnEnded: boolean;
  readonly reopen: boolean;
  readonly signal: TurnSignal | null;
  readonly detail: string | null;
  readonly resumed: boolean;
  readonly stalled: boolean;
}

const SPINNERS = new Set(["·", "✢", "✳", "✶", "✻", "✽", "∙", "•", "⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]);
const PROMPTS = new Set(["❯", ">"]);
const IDLE_CHARS = new Set([
  " ",
  "\t",
  "│",
  "|",
  "╭",
  "╮",
  "╰",
  "╯",
  "┌",
  "┐",
  "└",
  "┘",
  "━",
  "─",
  "-",
  "█",
  "▉",
  "▊",
  "▋",
  "▌",
  "▍",
  "▎",
  "▏",
  "▄",
  "▅",
  "▆",
  "▇",
  "░",
  "▒",
  "▓",
  "▀",
]);
const HARD_EXIT: ReadonlySet<RunFact> = new Set(["succeeded", "failed", "stopped"]);
const INTERRUPT = /esc to interrupt/i;
const API_ERROR_LINE = /^[●⏺⎿\s]*(API Error\b.*)$/;
const ERROR_MAX = 300;

export function readClaudeScreen(text: string): ClaudeScreen {
  const lines = visible(text).split("\n");
  if (lines.some((line) => isSpinnerLine(line))) return "working";
  if (lines.some((line) => isIdleLine(line))) return "idle";
  return "unknown";
}

export function readClaudeError(text: string): string | null {
  const lines = visible(text).split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const found = API_ERROR_LINE.exec((lines[index] ?? "").trim());
    if (found === null) continue;
    if (lines.slice(index + 1).some((line) => isTypedLine(line))) return null;
    return (found[1] ?? "").slice(0, ERROR_MAX);
  }
  return null;
}

export function claudeWatch(input: ClaudeWatch): ClaudeDecision {
  const resumed = nextResumed(input);
  const base = { reopen: false, resumed, stalled: false };
  if (HARD_EXIT.has(input.run)) {
    return { ...base, run: input.run, turnEnded: false, signal: "run-fact", detail: input.run };
  }
  if (input.resultEnded) {
    return { ...base, run: input.run, turnEnded: true, signal: "run-fact", detail: "result" };
  }
  if (input.screen === "working") {
    return { ...base, run: "running", turnEnded: false, reopen: input.status === "done", signal: null, detail: null };
  }
  const stale = input.followUp && !input.resumed;
  if (input.transcriptEnded && input.screen === "idle" && !stale) {
    return { ...base, run: "running", turnEnded: true, signal: "transcript", detail: "end_turn" };
  }
  const dead = input.run === "interrupted" || input.run === "gone";
  if (dead) return { ...base, run: input.run, turnEnded: false, signal: "run-fact", detail: input.run };
  if (input.error !== null && !stale) {
    return { ...base, run: "failed", turnEnded: false, signal: "run-fact", detail: input.error };
  }
  const stalled = input.quiet && input.screen !== "unknown";
  return { ...base, run: input.run, turnEnded: false, signal: null, detail: null, stalled };
}

function nextResumed(input: ClaudeWatch): boolean {
  if (!input.followUp) return false;
  if (!input.transcriptEnded || input.screen === "working") return true;
  return input.resumed;
}

function isSpinnerLine(line: string): boolean {
  if (INTERRUPT.test(line)) return true;
  const glyph = leadingGlyph(line);
  return glyph !== "" && SPINNERS.has(glyph);
}

function isIdleLine(line: string): boolean {
  let prompts = 0;
  for (const char of line) {
    if (PROMPTS.has(char)) {
      prompts += 1;
      continue;
    }
    if (!IDLE_CHARS.has(char)) return false;
  }
  return prompts === 1;
}

function isTypedLine(line: string): boolean {
  const rest = line.replace(/[│|╭╮╰╯─━\s]/g, "");
  const first = rest.charAt(0);
  return PROMPTS.has(first) && rest.length > 1;
}

function leadingGlyph(line: string): string {
  const trimmed = line.trim();
  const point = trimmed.codePointAt(0);
  return point === undefined ? "" : String.fromCodePoint(point);
}

function visible(text: string): string {
  const parts = text.split("\u001b");
  const first = parts[0];
  if (first === undefined || parts.length === 1) return text;
  let next = first;
  for (const part of parts.slice(1)) {
    next += part.startsWith("[") ? part.slice(csiEnd(part)) : part;
  }
  return next;
}

function csiEnd(part: string): number {
  for (let i = 1; i < part.length; i += 1) {
    const code = part.charCodeAt(i);
    if (code >= 0x40 && code <= 0x7e) return i + 1;
  }
  return part.length;
}
