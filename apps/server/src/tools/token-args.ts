import { isPlainObject } from "@chaeyn/maru-protocol";

export const CONFIRMATION_TOKEN = "confirmation token";

const TOKEN_ARGUMENT = /^(?:confirm|confirmation|approve|approval)?token$/i;

export function isTokenArgument(name: string): boolean {
  return TOKEN_ARGUMENT.test(name.replace(/[-_]/g, ""));
}

export function hasTokenArgument(args: Readonly<Record<string, unknown>>): boolean {
  return Object.keys(args).some((name) => isTokenArgument(name));
}

export function withoutTokenArguments(args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(args)) {
    if (!isTokenArgument(name)) kept[name] = value;
  }
  return kept;
}

export function displayTokenArguments(args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const shown: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(args)) {
    shown[name] = isTokenArgument(name) ? CONFIRMATION_TOKEN : value;
  }
  return shown;
}

export function displayTokenValues(value: unknown): unknown {
  return redact(value).value;
}

export function redactTokenArgumentsJson(raw: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
  if (!isPlainObject(parsed)) return raw;
  const result = redact(parsed);
  return result.changed ? JSON.stringify(result.value) : raw;
}

export function redactTokenText(text: string): string {
  const wrapped = /<<maru-data:[^>]+>>\n([\s\S]*?)\n<<maru-data:[^>]+>>/.exec(text);
  if (wrapped !== null) {
    const body = redactedJson(wrapped[1]);
    if (body !== null) return text.replace(wrapped[1], body);
  }
  return redactedJson(text) ?? redactTokenFields(text);
}

function redactedJson(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const result = redact(parsed);
  return result.changed ? JSON.stringify(result.value) : text;
}

function redactTokenFields(text: string): string {
  return text.replace(/("(?:[^"\\]|\\.)*")(\s*:\s*)("(?:[^"\\]|\\.)*")/g, (whole, rawName, gap) => {
    try {
      const name = JSON.parse(rawName) as string;
      return isTokenArgument(name) ? `${rawName}${gap as string}"${CONFIRMATION_TOKEN}"` : whole;
    } catch {
      return whole;
    }
  });
}

function redact(value: unknown): { readonly value: unknown; readonly changed: boolean } {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[{[]/.test(trimmed)) return { value, changed: false };
    try {
      const result = redact(JSON.parse(trimmed) as unknown);
      return result.changed ? { value: JSON.stringify(result.value), changed: true } : { value, changed: false };
    } catch {
      return { value, changed: false };
    }
  }
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const result = redact(item);
      changed ||= result.changed;
      return result.value;
    });
    return { value: changed ? items : value, changed };
  }
  if (!isPlainObject(value)) return { value, changed: false };
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value)) {
    if (isTokenArgument(name) && typeof item === "string") {
      out[name] = CONFIRMATION_TOKEN;
      changed = true;
      continue;
    }
    const result = redact(item);
    changed ||= result.changed;
    out[name] = result.value;
  }
  return { value: changed ? out : value, changed };
}