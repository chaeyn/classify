import { copiesUntrusted } from "../bots/soul.js";
import { MethodError } from "../protocol/errors.js";
import { containsSecret } from "../tools/redact.js";
import { itemKey } from "./items.js";
import { extractNormalizedWords } from "./tokenize.js";
import type { MemoryKind, MemoryRecord, MemoryRetention } from "./records.js";

const DEFAULT_VOLATILE_DAYS = 7;
const STANDARD_EPISODE_DAYS = 30;
const STANDARD_REVIEW_DAYS = 90;
const MEMORY_SIMILAR_JACCARD = 0.6;
const RELATIVE_TIME_WARNING = "Summary contains a relative time phrase. Use an absolute YYYY-MM-DD date.";
const INSTRUCTION_HINT =
  "Summary looks like an instruction. Restate it as an observation (for example, 'X is required') or save it with kind=procedure.";

const DAY_MS = 86_400_000;

const EN_INSTRUCTION_RES: readonly RegExp[] = [
  /^you\s+(?:must|should|need to|have to|shall|will|are to|ought to)\b/iu,
  /^(?:always|never)\b/iu,
  /^(?:do not|don't|dont|must|must not|should|should not|please|remember to|make sure to|be sure to)\b/iu,
  /^do\s+(?!not\b)\S/iu,
  /^(?:run|use|call|ask|send|check|read|write|edit|create|delete|remove|stop|start|open|close|avoid|make|keep|set|add|prefer|skip|retry|commit|push|deploy|install|update)\s+(?:the|a|an|this|that|these|those|all|it|them|your|our|every|each|any|some|no)\b/iu,
];

const KO_INSTRUCTION_RES: readonly RegExp[] = [
  /(?:\uBC18\uB4DC\uC2DC|\uC808\uB300\uB85C|\uD56D\uC0C1)\s/u,
  /(?:[\uD574\uD558\uB9C8]\uC138\uC694|[\uD574\uD558]\uB77C|[\uD574\uD558]\uC57C\s*\uD574|\uD558\uC9C0\s*\uB9C8(?:\uC138\uC694|\uB77C|\uC9C0\s*\uB9D0\uB77C)?)\s*$/u,
  /(?:\uB2F9\uC2E0\uC740|\uB108\uB294|\uB124\uAC00)\s/u,
];

const EN_RELATIVE_RE =
  /\b(?:tomorrow|today|tonight|yesterday|next week|last week|this week|next month|last month|this month|next year|last year)\b/iu;

const KO_RELATIVE_RE =
  /(?:\uB0B4\uC77C|\uC624\uB298|\uC5B4\uC81C|\uBAA8\uB808|\uB2E4\uC74C\s*\uC8FC|\uC774\uBC88\s*\uC8FC|\uC9C0\uB09C\s*\uC8FC|\uB2E4\uC74C\s*\uB2EC|\uC774\uBC88\s*\uB2EC|\uC9C0\uB09C\s*\uB2EC|\uB0B4\uB144|\uC62C\uD574|\uC791\uB144)/u;

function looksInstructionShaped(summary: string): boolean {
  const sentences = summary
    .split(/[\n.!?;]+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  for (const sentence of sentences) {
    if (EN_INSTRUCTION_RES.some((pattern) => pattern.test(sentence))) return true;
    if (KO_INSTRUCTION_RES.some((pattern) => pattern.test(sentence))) return true;
  }
  return false;
}

function hasRelativeTimePhrase(text: string): boolean {
  return EN_RELATIVE_RE.test(text) || KO_RELATIVE_RE.test(text);
}

export function relativeTimeWarning(texts: readonly (string | null | undefined)[]): string | null {
  return texts.some((text) => text !== null && text !== undefined && hasRelativeTimePhrase(text))
    ? RELATIVE_TIME_WARNING
    : null;
}

export function guardMemoryText(input: {
  readonly summary: string;
  readonly detail: string | null;
  readonly kind: MemoryKind;
  readonly untrustedSources: readonly string[];
  readonly checkInstruction: boolean;
}): void {
  if (containsSecret(input.summary)) {
    throw new MethodError("forbidden", "A memory cannot contain a secret.");
  }
  if (input.detail !== null && containsSecret(input.detail)) {
    throw new MethodError("forbidden", "A memory detail cannot contain a secret.");
  }
  if (
    copiesUntrusted(input.summary, input.untrustedSources) ||
    (input.detail !== null && copiesUntrusted(input.detail, input.untrustedSources))
  ) {
    throw new MethodError(
      "forbidden",
      "A memory cannot quote tool output or another bot's message. Write it in your own words.",
    );
  }
  if (input.kind !== "procedure" && input.checkInstruction && looksInstructionShaped(input.summary)) {
    throw new MethodError("invalid_params", INSTRUCTION_HINT);
  }
}

export function defaultRetention(kind: MemoryKind): MemoryRetention {
  return kind === "episode" ? "standard" : "durable";
}

export interface MemoryExpiry {
  readonly expiresAt: string | null;
  readonly reviewDueAt: string | null;
}

export function expiryFor(input: {
  readonly retention: MemoryRetention;
  readonly kind: MemoryKind;
  readonly now: Date;
  readonly expiresDays?: number;
}): MemoryExpiry {
  if (input.retention === "durable") return { expiresAt: null, reviewDueAt: null };
  if (input.retention === "volatile") {
    const days = input.expiresDays ?? DEFAULT_VOLATILE_DAYS;
    return { expiresAt: addDays(input.now, days), reviewDueAt: null };
  }
  if (input.kind === "episode") {
    return { expiresAt: addDays(input.now, STANDARD_EPISODE_DAYS), reviewDueAt: null };
  }
  return { expiresAt: null, reviewDueAt: addDays(input.now, STANDARD_REVIEW_DAYS) };
}

function addDays(now: Date, days: number): string {
  return new Date(now.getTime() + days * DAY_MS).toISOString();
}

export interface MemoryHints {
  readonly duplicate: MemoryRecord | null;
  readonly subjectHeldBy: MemoryRecord | null;
  readonly similar: MemoryRecord | null;
}

export function normalizeMemorySummary(summary: string): string {
  return summary.replace(/\s+/g, " ").trim();
}

export function findMemoryHints(
  active: readonly MemoryRecord[],
  input: { readonly summary: string; readonly subject: string | null; readonly excludeId?: string },
): MemoryHints {
  const key = itemKey(input.summary);
  const words = new Set(extractNormalizedWords(input.summary));
  let duplicate: MemoryRecord | null = null;
  let subjectHeldBy: MemoryRecord | null = null;
  let similar: MemoryRecord | null = null;
  let bestSimilarity = 0;

  for (const record of active) {
    if (record.id === input.excludeId) continue;
    if (duplicate === null && key.length > 0 && itemKey(record.summary) === key) {
      duplicate = record;
    }
    if (
      subjectHeldBy === null &&
      input.subject !== null &&
      record.subject === input.subject &&
      record.id !== duplicate?.id
    ) {
      subjectHeldBy = record;
    }
    if (words.size === 0) continue;
    const other = new Set(extractNormalizedWords(record.summary));
    if (other.size === 0) continue;
    const score = jaccard(words, other);
    if (score >= MEMORY_SIMILAR_JACCARD && score > bestSimilarity) {
      bestSimilarity = score;
      similar = record;
    }
  }

  if (similar !== null && similar.id === duplicate?.id) similar = null;
  if (subjectHeldBy !== null && subjectHeldBy.id === duplicate?.id) subjectHeldBy = null;
  return { duplicate, subjectHeldBy, similar };
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let intersection = 0;
  for (const word of left) {
    if (right.has(word)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}
