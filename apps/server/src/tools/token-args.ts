import { isPlainObject } from "@chaeyn/classify-protocol";

const CONFIRMATION_TOKEN = "confirmation token";

const TOKEN_ARGUMENT = /^(?:confirm|confirmation|approve|approval)?token$/i;

export function isTokenArgument(name: string): boolean {
  return TOKEN_ARGUMENT.test(name.replace(/[-_]/g, ""));
}

export function hasTokenArgument(args: Readonly<Record<string, unknown>>): boolean {
  return containsToken(args);
}

export function withoutTokenArguments(args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return stripTokens(args) as Record<string, unknown>;
}

export function displayTokenArguments(args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return displayTokenValues(args) as Record<string, unknown>;
}

function containsToken(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsToken);
  if (!isPlainObject(value)) return false;
  return Object.entries(value).some(([name, item]) => isTokenArgument(name) || containsToken(item));
}

function stripTokens(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripTokens);
  if (!isPlainObject(value)) return value;
  const kept: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value)) {
    if (!isTokenArgument(name)) kept[name] = stripTokens(item);
  }
  return kept;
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
  const wrapped = /<<classify-data:[^>]+>>\n([\s\S]*?)\n<<classify-data:[^>]+>>/.exec(text);
  const wrappedBody = wrapped?.[1];
  if (wrappedBody !== undefined) {
    const body = redactedJson(wrappedBody);
    if (body !== null) return text.replace(wrappedBody, body);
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
  return text.replace(
    /("(?:[^"\\]|\\.)*")(\s*:\s*)("(?:[^"\\]|\\.)*")/g,
    (whole: string, rawName: string, gap: string) => {
      try {
        const name = JSON.parse(rawName) as unknown;
        return typeof name === "string" && isTokenArgument(name)
          ? `${rawName}${gap}"${CONFIRMATION_TOKEN}"`
          : whole;
      } catch {
        return whole;
      }
    },
  );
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
    const results = value.map((item) => redact(item));
    const changed = results.some((result) => result.changed);
    return { value: changed ? results.map((result) => result.value) : value, changed };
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