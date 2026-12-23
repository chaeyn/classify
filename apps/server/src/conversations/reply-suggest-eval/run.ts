import { DatabaseSync } from "node:sqlite";
import { SUGGESTION_KINDS, type SuggestionKind } from "@chaeyn/classify-protocol";
import {
  backoffFromHistory,
  BASE_CONFIDENCE,
  matchesSuggestion,
  thresholdFromHistory,
  type LearningRow,
  type SuggestionOutcome,
} from "../reply-learning.js";
import { parseSuggestionAnswer } from "../reply-suggest.js";
import type { EvalCase } from "./cases.js";

const EPOCH = Date.parse("2026-01-01T00:00:00.000Z");
const CASE_SPACING_MS = 60_000;

export const SWEEP_BASES: readonly number[] = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];

interface CaseResult {
  readonly id: string;
  readonly kind: SuggestionKind;
  readonly shown: boolean;
  readonly good: boolean;
  readonly skipped: boolean;
}

interface Summary {
  readonly answers: number;
  readonly shown: number;
  readonly good: number;
  readonly skipped: number;
  readonly precision: number;
  readonly coverage: number;
}

export function runEval(cases: readonly EvalCase[], base = BASE_CONFIDENCE): CaseResult[] {
  const history: LearningRow[] = [];
  const results: CaseResult[] = [];
  for (const [index, item] of cases.entries()) {
    const at = EPOCH + index * CASE_SPACING_MS;
    const createdAt = new Date(at).toISOString();
    const afterSeq = index + 1;
    if (backoffFromHistory(history, afterSeq)) {
      results.push({ id: item.id, kind: item.kind, shown: false, good: false, skipped: true });
      continue;
    }
    const answerText = item.chat.filter((line) => line.role === "bot").at(-1)?.text ?? "";
    const modelAnswer = JSON.stringify({
      reply: item.reply,
      cuts: item.cuts,
      kind: item.kind,
      confidence: item.confidence,
    });
    const parsed = parseSuggestionAnswer(modelAnswer, answerText, (kind) =>
      thresholdFromHistory(history, kind, afterSeq, new Date(at + 1000), base),
    );
    if (parsed.text !== null && parsed.cuts !== null) {
      const good = item.next !== null && matchesSuggestion(parsed.text, parsed.cuts, item.next);
      const outcome: SuggestionOutcome = good ? "accepted" : "ignored";
      history.push({ kind: parsed.kind ?? item.kind, outcome, createdAt });
      results.push({ id: item.id, kind: item.kind, shown: true, good, skipped: false });
    } else {
      history.push({ kind: parsed.kind ?? item.kind, outcome: "unseen", createdAt });
      results.push({ id: item.id, kind: item.kind, shown: false, good: false, skipped: false });
    }
  }
  return results;
}

export function summarize(results: readonly CaseResult[]): Summary {
  const answers = results.length;
  const shown = results.filter((result) => result.shown).length;
  const good = results.filter((result) => result.shown && result.good).length;
  const skipped = results.filter((result) => result.skipped).length;
  return {
    answers,
    shown,
    good,
    skipped,
    precision: shown === 0 ? 0 : good / shown,
    coverage: answers === 0 ? 0 : shown / answers,
  };
}

function rates(hits: number, total: number): string {
  return `${(total === 0 ? 0 : hits / total).toFixed(3)} (${String(hits)}/${String(total)})`;
}

export function renderReport(cases: readonly EvalCase[], base = BASE_CONFIDENCE): string {
  const results = runEval(cases, base);
  const summary = summarize(results);
  const lines = [
    `reply suggestion eval: ${String(summary.answers)} answers, base ${base.toFixed(2)}`,
    `precision of shown suggestions ${rates(summary.good, summary.shown)}`,
    `share of answers with a suggestion ${rates(summary.shown, summary.answers)}`,
    `skipped by cost backoff ${String(summary.skipped)}`,
    "by kind:",
  ];
  for (const kind of SUGGESTION_KINDS) {
    const rows = results.filter((result) => result.kind === kind);
    const kindSummary = summarize(rows);
    lines.push(
      `  ${kind.padEnd(11)} suggested ${rates(kindSummary.shown, kindSummary.answers)}  precision ${rates(kindSummary.good, kindSummary.shown)}`,
    );
  }
  lines.push("base sweep:");
  for (const candidate of SWEEP_BASES) {
    const swept = summarize(runEval(cases, candidate));
    lines.push(
      `  base ${candidate.toFixed(2)}  precision ${rates(swept.good, swept.shown)}  share ${rates(swept.shown, swept.answers)}`,
    );
  }
  return lines.join("\n");
}

interface ServerReport {
  readonly rows: number;
  readonly shown: number;
  readonly good: number;
  readonly adjusted: number;
  readonly precision: number;
  readonly coverage: number;
}

export function evaluateServerDatabase(filename: string): ServerReport {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT outcome FROM reply_suggestions WHERE outcome IS NOT NULL AND outcome <> 'unseen'")
      .all();
    const totalRow = db.prepare("SELECT count(*) AS n FROM reply_suggestions").get();
    const total = typeof totalRow?.["n"] === "number" ? totalRow["n"] : 0;
    let good = 0;
    let adjusted = 0;
    for (const row of rows) {
      const outcome = row["outcome"];
      if (outcome === "accepted" || outcome === "matched") {
        good += 1;
        adjusted += 1;
      } else if (outcome === "edited") {
        adjusted += 0.5;
      }
    }
    const shown = rows.length;
    return {
      rows: total,
      shown,
      good,
      adjusted,
      precision: shown === 0 ? 0 : good / shown,
      coverage: total === 0 ? 0 : shown / total,
    };
  } finally {
    db.close();
  }
}

export function renderServerReport(report: ServerReport): string {
  return [
    `reply suggestion server rows: ${String(report.rows)} rows`,
    `shown ${String(report.shown)} (${(report.coverage * 100).toFixed(1)}% of rows)`,
    `precision ${report.precision.toFixed(3)} (${String(report.good)}/${String(report.shown)})`,
    `edited-weighted precision ${(report.shown === 0 ? 0 : report.adjusted / report.shown).toFixed(3)}`,
  ].join("\n");
}
