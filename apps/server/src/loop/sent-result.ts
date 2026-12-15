import { redactStoredText } from "../tools/redact.js";
import { estimateTokens } from "./tokens.js";

export const SENT_RESULT_CHARS = 5_000;
const HEAD_CHARS = (SENT_RESULT_CHARS * 3) / 4;
const TAIL_CHARS = SENT_RESULT_CHARS / 5;
export const RESULT_LINE_CHARS = 1_000;
export const SAME_RESULT_MIN_TOKENS = 200;
export const RESULT_PATH = /^result:([A-Za-z0-9-]{1,64})$/;

type Line = { readonly start: number; readonly end: number };

export function sentResult(text: string, id: string, seen?: Map<string, string>): string {
  const redacted = redactStoredText(text);
  if (seen !== undefined && redacted.length >= SAME_RESULT_MIN_TOKENS && estimateTokens(redacted) >= SAME_RESULT_MIN_TOKENS) {
    const earlier = seen.get(redacted);
    if (earlier !== undefined) return `[Same text as result:${earlier}. It has not changed.]`;
    seen.set(redacted, id);
  }
  if (redacted.length <= SENT_RESULT_CHARS) return redacted;
  const lines = resultLines(redacted);
  let head = 0;
  while (head < lines.length && (lines[head]?.end ?? 0) <= HEAD_CHARS) head += 1;
  let tail = lines.length;
  while (tail > head && redacted.length - (lines[tail - 1]?.start ?? 0) <= TAIL_CHARS) tail -= 1;
  const shown = fitting(lines, head, tail);
  const hint = `[Lines ${String(head + 1)} to ${String(tail)} of ${String(lines.length)} are left out. To read them, call read with path result:${id} and offset ${String(head)}. One call shows up to ${String(shown)} of these lines.]`;
  const before = head === 0 ? "" : `${redacted.slice(0, lines[head - 1]?.end ?? 0)}\n`;
  const after = tail === lines.length ? "" : `\n${redacted.slice(lines[tail]?.start ?? redacted.length)}`;
  return `${before}${hint}${after}`;
}

export function resultPart(text: string, offset: number, limit: number): string {
  const lines = resultLines(text);
  const last = Math.min(lines.length, offset + limit) - 1;
  const first = lines[offset];
  const end = lines[last];
  if (first === undefined || end === undefined || last < offset) return "";
  return text.slice(first.start, end.end);
}

function fitting(lines: readonly Line[], from: number, to: number): number {
  let longest = 0;
  for (let index = from; index < to; index += 1) {
    const line = lines[index];
    if (line !== undefined) {
      const length = line.end - line.start;
      if (length > longest) longest = length;
    }
  }
  return Math.max(1, Math.min(to - from, Math.floor((SENT_RESULT_CHARS + 1) / (longest + 1))));
}

function resultLines(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const stop = newline === -1 ? text.length : newline;
    let piece = start;
    while (stop - piece > RESULT_LINE_CHARS) {
      const cut = piece + RESULT_LINE_CHARS;
      const split = isHighSurrogate(text.charCodeAt(cut - 1)) ? cut - 1 : cut;
      lines.push({ start: piece, end: split });
      piece = split;
    }
    lines.push({ start: piece, end: stop });
    start = stop + 1;
  }
  return lines;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
