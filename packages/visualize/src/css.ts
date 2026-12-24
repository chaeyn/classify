const IDENTIFIER = /[A-Za-z0-9_-]/;
const CSS_WHITESPACE = new Set([" ", "\t", "\n", "\r", "\f"]);
const AT_RULES = ["@import", "@charset", "@namespace"];
const KEYWORDS = ["behavior", "-moz-binding"];
const FUNCTIONS = ["url", "expression"];

interface DecodedCss {
  readonly chars: readonly string[];
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

interface Range {
  readonly start: number;
  readonly end: number;
}

function isHex(char: string): boolean {
  return /^[0-9a-fA-F]$/.test(char);
}

function decodeCss(source: string): DecodedCss {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char !== "\\") {
      chars.push(char ?? "");
      starts.push(index);
      ends.push(index + 1);
      index += 1;
      continue;
    }
    if (index + 1 >= source.length) {
      chars.push("\\");
      starts.push(index);
      ends.push(index + 1);
      index += 1;
      continue;
    }
    const next = source[index + 1] ?? "";
    if (next === "\n" || next === "\r" || next === "\f") {
      index += next === "\r" && source[index + 2] === "\n" ? 3 : 2;
      continue;
    }
    if (isHex(next)) {
      let cursor = index + 1;
      let hex = "";
      while (cursor < source.length && hex.length < 6) {
        const digit = source[cursor] ?? "";
        if (!isHex(digit)) break;
        hex += digit;
        cursor += 1;
      }
      const following = source[cursor];
      if (following !== undefined && CSS_WHITESPACE.has(following)) {
        cursor += following === "\r" && source[cursor + 1] === "\n" ? 2 : 1;
      }
      const code = Number.parseInt(hex, 16);
      const valid =
        code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      chars.push(valid ? String.fromCodePoint(code) : "\ufffd");
      starts.push(index);
      ends.push(cursor);
      index = cursor;
      continue;
    }
    chars.push(next);
    starts.push(index);
    ends.push(index + 2);
    index += 2;
  }
  return { chars, starts, ends };
}

function lowerChars(chars: readonly string[]): string[] {
  return chars.map((char) => char.toLowerCase());
}

function matchesAt(lower: readonly string[], index: number, keyword: string): boolean {
  if (index + keyword.length > lower.length) return false;
  for (let offset = 0; offset < keyword.length; offset += 1) {
    if (lower[index + offset] !== keyword[offset]) return false;
  }
  return true;
}

function identifierBefore(lower: readonly string[], index: number): boolean {
  const previous = lower[index - 1];
  return previous !== undefined && IDENTIFIER.test(previous);
}

function identifierAfter(lower: readonly string[], index: number): boolean {
  const next = lower[index];
  return next !== undefined && IDENTIFIER.test(next);
}

function skipWhitespace(lower: readonly string[], index: number): number {
  let cursor = index;
  while (cursor < lower.length && CSS_WHITESPACE.has(lower[cursor] ?? "")) cursor += 1;
  return cursor;
}

function statementEnd(lower: readonly string[], from: number): number {
  for (let cursor = from; cursor < lower.length; cursor += 1) {
    const char = lower[cursor];
    if (char === ";") return cursor + 1;
    if (char === "}") return cursor;
  }
  return lower.length;
}

function closingParen(chars: readonly string[], open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let cursor = open; cursor < chars.length; cursor += 1) {
    const char = chars[cursor] ?? "";
    if (quote !== null) {
      if (char === "\\") {
        cursor += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) return cursor;
    }
  }
  return -1;
}

function originalRange(decoded: DecodedCss, start: number, end: number): Range | null {
  if (start >= end) return null;
  const first = decoded.starts[start];
  const last = decoded.ends[end - 1];
  if (first === undefined || last === undefined) return null;
  return { start: first, end: last };
}

function sanitizeOnce(source: string): string {
  const decoded = decodeCss(source);
  const lower = lowerChars(decoded.chars);
  const ranges: Range[] = [];

  for (const rule of AT_RULES) {
    let index = 0;
    while (index < lower.length) {
      if (matchesAt(lower, index, rule)) {
        const end = statementEnd(lower, index + rule.length);
        const range = originalRange(decoded, index, end);
        if (range !== null) ranges.push(range);
        index = end;
        continue;
      }
      index += 1;
    }
  }

  for (const word of KEYWORDS) {
    let index = 0;
    while (index < lower.length) {
      if (
        matchesAt(lower, index, word) &&
        !identifierBefore(lower, index) &&
        !identifierAfter(lower, index + word.length)
      ) {
        const range = originalRange(decoded, index, index + word.length);
        if (range !== null) ranges.push(range);
        index += word.length;
        continue;
      }
      index += 1;
    }
  }

  for (const fn of FUNCTIONS) {
    let index = 0;
    while (index < lower.length) {
      if (matchesAt(lower, index, fn) && !identifierBefore(lower, index)) {
        const open = skipWhitespace(lower, index + fn.length);
        if (lower[open] === "(") {
          const close = closingParen(decoded.chars, open);
          const end = close >= 0 ? close + 1 : statementEnd(lower, open + 1);
          const range = originalRange(decoded, index, end);
          if (range !== null) ranges.push(range);
          index = end;
          continue;
        }
      }
      index += 1;
    }
  }

  if (ranges.length === 0) return source;
  const merged = [...ranges].sort((left, right) => left.start - right.start);
  const ordered: Range[] = [];
  for (const range of merged) {
    const previous = ordered[ordered.length - 1];
    if (previous !== undefined && range.start <= previous.end) {
      ordered[ordered.length - 1] = {
        start: previous.start,
        end: Math.max(previous.end, range.end),
      };
    } else {
      ordered.push(range);
    }
  }
  let output = "";
  let cursor = 0;
  for (const range of ordered) {
    if (range.start > cursor) output += source.slice(cursor, range.start);
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < source.length) output += source.slice(cursor);
  return output;
}

export function sanitizeCss(source: string): string {
  let current = source;
  for (let pass = 0; pass < 20; pass += 1) {
    const next = sanitizeOnce(current);
    if (next === current) return current;
    current = next;
  }
  return "";
}
