import { EXEC_OUTPUT_MAX, type ExecResult } from "@chaeyn/classify-protocol";
import { redactStoredText } from "../tools/redact.js";

export const TRIMMED = "… trimmed\n";
export const TYPED = "[typed]";

const ESCAPE = String.fromCharCode(27);
const ESCAPE_SEQUENCE = new RegExp(`${ESCAPE}(?:\\[[0-9;?]*[A-Za-z~]|.)`, "g");

const TYPED_MIN = 3;

export function tailOf(text: string, max = EXEC_OUTPUT_MAX): string {
  if (text.length <= max) return text;
  return TRIMMED + text.slice(text.length - max);
}

export function exitOf(code: number | null, signal: NodeJS.Signals | null, signals: Record<string, number>): number {
  if (code !== null) return Number.isInteger(code) && code >= 0 && code <= 255 ? code : 1;
  const number = signal === null ? undefined : signals[signal];
  return number === undefined ? 1 : Math.min(255, 128 + number);
}

export function typedLines(typed: string): string[] {
  const lines: string[] = [];
  let current = "";
  const plain = typed.replace(ESCAPE_SEQUENCE, "");
  for (const char of plain) {
    if (char === "\r" || char === "\n") {
      lines.push(current);
      current = "";
    } else if (char === "\u007f" || char === "\b") {
      current = current.slice(0, -1);
    } else if (char >= " ") {
      current += char;
    }
  }
  lines.push(current);
  return lines;
}

export function hideTyped(text: string, typed: string): string {
  const secrets = [...new Set(typedLines(typed).map((line) => line.trim()))]
    .filter((line) => line.length >= TYPED_MIN)
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of secrets) out = out.split(secret).join(TYPED);
  return out;
}

export function presentResult(result: ExecResult, typed = ""): ExecResult {
  const clean = (value: string): string => tailOf(redactStoredText(hideTyped(value, typed)));
  return { exitCode: result.exitCode, stdout: clean(result.stdout), stderr: clean(result.stderr) };
}
