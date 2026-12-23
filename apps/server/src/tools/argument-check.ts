import { isPlainObject } from "@chaeyn/classify-protocol";

interface ArgumentCheck {
  readonly problem: string | null;
  readonly unknown: readonly string[];
}

export function checkArguments(schema: unknown, args: unknown): ArgumentCheck {
  if (!isPlainObject(args) || !isPlainObject(schema) || !isPlainObject(schema["properties"])) return { problem: null, unknown: [] };
  const known = Object.keys(schema["properties"]);
  const required = Array.isArray(schema["required"]) ? schema["required"].filter((key) => typeof key === "string") : [];
  const missing = required.filter((key) => !Object.hasOwn(args, key));
  const unknown = Object.keys(args).filter((key) => !known.includes(key));
  const strict = schema["additionalProperties"] === false;
  if (missing.length === 0 && !(strict && unknown.length > 0)) return { problem: null, unknown };
  const lines = unknown.map((key) => unknownLine(key, known, missing));
  for (const key of missing) lines.push(`Missing required argument "${key}".`);
  return { problem: lines.join(" "), unknown };
}

function unknownLine(key: string, known: readonly string[], missing: readonly string[]): string {
  const near = closest(key, missing) ?? closest(key, known);
  return near === null ? `Unknown argument "${key}".` : `Unknown argument "${key}". Did you mean "${near}"?`;
}

function closest(key: string, candidates: readonly string[]): string | null {
  let best: string | null = null;
  let bestDistance = Math.max(2, Math.floor(key.length / 3)) + 1;
  for (const candidate of candidates) {
    const distance = editDistance(key.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      row.push(Math.min((previous[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost));
    }
    previous = row;
  }
  return previous[right.length] ?? 0;
}
