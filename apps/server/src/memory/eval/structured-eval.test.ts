import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../../db/temp-database.test-util.js";
import { rank } from "../rank.js";
import { insertMemoryRecord } from "../records.js";
import { RECALL_BUDGET_CHARS, selectMemoryRecall } from "../selector.js";
import { EVAL_NOW, STRUCTURED_CASES, type StructuredEvalCase } from "./structured-cases.js";

interface EvalOutcome {
  readonly recalled: boolean;
  readonly stale: boolean;
  readonly note: boolean;
  readonly chars: number;
}

interface StructuredCaseResult {
  readonly id: string;
  readonly group: StructuredEvalCase["group"];
  readonly answerable: boolean;
  readonly hasStaleCheck: boolean;
  readonly before: EvalOutcome;
  readonly after: EvalOutcome;
}

afterEach(() => {
  removeTempDirs();
});

function runLegacySelector(item: StructuredEvalCase): string {
  const docs = item.records
    .filter((record) => (record.status ?? "active") === "active")
    .map((record) => ({
      value: record.summary,
      text: record.summary,
      time: record.updatedAt ?? record.createdAt ?? EVAL_NOW,
    }));
  const strong = rank(item.query, docs)
    .filter((entry) => entry.matched >= 2 && entry.coverage >= 0.5)
    .slice(0, 3);
  return strong.map((entry) => `- ${entry.value}`).join("\n");
}

function runStructuredCase(item: StructuredEvalCase): StructuredCaseResult {
  const db = openDatabase(tempDatabaseFile());
  try {
    migrate(db);
    for (const record of item.records) {
      insertMemoryRecord(db, record);
    }

    const legacyNote = runLegacySelector(item);
    const canonical = selectMemoryRecall(db, {
      query: item.query,
      allowlist: item.allowlist,
      now: EVAL_NOW,
    });
    const canonicalNote = canonical.rendered.text;

    const score = (note: string): EvalOutcome => ({
      recalled: item.expect !== null && note.includes(item.expect),
      stale: item.stale !== undefined && note.includes(item.stale),
      note: note.length > 0,
      chars: note.length,
    });

    return {
      id: item.id,
      group: item.group,
      answerable: item.expect !== null,
      hasStaleCheck: item.stale !== undefined,
      before: score(legacyNote),
      after: score(canonicalNote),
    };
  } finally {
    db.close();
  }
}

function summarize(results: readonly StructuredCaseResult[], side: "before" | "after") {
  const answerable = results.filter((entry) => entry.answerable);
  const negative = results.filter((entry) => !entry.answerable);
  const staleChecked = results.filter((entry) => entry.hasStaleCheck);
  const chars = results.map((entry) => entry[side].chars);

  return {
    recalledCount: answerable.filter((entry) => entry[side].recalled).length,
    answerableCount: answerable.length,
    staleCount: staleChecked.filter((entry) => entry[side].stale).length,
    staleCheckedCount: staleChecked.length,
    wrongNoteCount: negative.filter((entry) => entry[side].note).length,
    negativeCount: negative.length,
    meanChars: Math.round(chars.reduce((sum, value) => sum + value, 0) / Math.max(1, chars.length)),
    maxChars: Math.max(0, ...chars),
  };
}

function formatReport(results: readonly StructuredCaseResult[]): string {
  const before = summarize(results, "before");
  const after = summarize(results, "after");
  const mark = (value: boolean): string => (value ? "yes" : "no");
  const rows = results.map(
    (entry) =>
      `| ${entry.id} | ${entry.group} | ${mark(entry.before.recalled)} -> ${mark(entry.after.recalled)} | ${mark(entry.before.stale)} -> ${mark(entry.after.stale)} | ${String(entry.before.chars)} -> ${String(entry.after.chars)} |`,
  );
  return [
    "| Structured selector measure | Before (legacy rank) | After (selectMemoryRecall) |",
    "| --- | --- | --- |",
    `| Recalled (answerable) | ${String(before.recalledCount)}/${String(before.answerableCount)} | ${String(after.recalledCount)}/${String(after.answerableCount)} |`,
    `| Stale or cross-scope leak | ${String(before.staleCount)}/${String(before.staleCheckedCount)} | ${String(after.staleCount)}/${String(after.staleCheckedCount)} |`,
    `| Wrong note on unrelated query | ${String(before.wrongNoteCount)}/${String(before.negativeCount)} | ${String(after.wrongNoteCount)}/${String(after.negativeCount)} |`,
    `| Rendered characters per turn, mean | ${String(before.meanChars)} | ${String(after.meanChars)} |`,
    `| Rendered characters per turn, max | ${String(before.maxChars)} | ${String(after.maxChars)} |`,
    "",
    "| Case | Group | Recalled | Stale/leak | Rendered chars |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

describe("structured memory selector eval", () => {
  it("improves recall over legacy rank with zero stale leaks and zero wrong notes", () => {
    const results = STRUCTURED_CASES.map((item) => runStructuredCase(item));
    process.stdout.write(`\n${formatReport(results)}\n`);

    const before = summarize(results, "before");
    const after = summarize(results, "after");

    expect(after.recalledCount).toBe(after.answerableCount);
    expect(after.recalledCount).toBeGreaterThan(before.recalledCount);
    expect(after.staleCount).toBe(0);
    expect(after.wrongNoteCount).toBe(0);
    expect(after.maxChars).toBeLessThanOrEqual(RECALL_BUDGET_CHARS);
  });
});
