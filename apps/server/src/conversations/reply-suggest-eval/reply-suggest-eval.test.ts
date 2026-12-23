import { describe, expect, it } from "vitest";
import { SUGGESTION_KINDS } from "@chaeyn/classify-protocol";
import { BASE_CONFIDENCE } from "../reply-learning.js";
import { CASES } from "./cases.js";
import {
  evaluateServerDatabase,
  renderReport,
  renderServerReport,
  runEval,
  summarize,
  SWEEP_BASES,
} from "./run.js";

const SERVER_DB = process.env["REPLY_SUGGEST_EVAL_DB"] ?? "";

describe("reply suggestion eval set", () => {
  it("covers every kind with invented chats and replies", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(60);
    expect(new Set(CASES.map((item) => item.id)).size).toBe(CASES.length);
    for (const kind of SUGGESTION_KINDS) {
      expect(CASES.filter((item) => item.kind === kind).length, kind).toBeGreaterThanOrEqual(10);
    }
    for (const item of CASES) {
      expect(item.chat.length, item.id).toBeGreaterThan(0);
      if (item.reply !== null) {
        expect(item.cuts.at(-1), item.id).toBe(item.reply.length);
        for (let index = 1; index < item.cuts.length; index += 1) {
          expect(item.cuts[index] ?? 0, item.id).toBeGreaterThan(item.cuts[index - 1] ?? 0);
        }
      }
    }
    expect(
      CASES.some((item) => {
        const reply = item.reply ?? "";
        for (let index = 0; index < reply.length; index += 1) {
          if (reply.charCodeAt(index) > 0x7e) return true;
        }
        return false;
      }),
    ).toBe(true);
  });

  it("reports precision, share, per-kind numbers, and the base sweep", () => {
    const report = renderReport(CASES);
    process.stdout.write(`\n${report}\n`);
    const summary = summarize(runEval(CASES, BASE_CONFIDENCE));
    expect(summary.shown).toBeGreaterThan(0);
    expect(summary.precision).toBeGreaterThanOrEqual(0.8);
    expect(summary.coverage).toBeGreaterThanOrEqual(0.6);
    expect(SWEEP_BASES).toContain(BASE_CONFIDENCE);
    expect(report).toContain("precision of shown suggestions");
    expect(report).toContain("share of answers with a suggestion");
    for (const kind of SUGGESTION_KINDS) {
      const rows = runEval(CASES, BASE_CONFIDENCE).filter((result) => result.kind === kind);
      expect(rows.some((result) => result.shown), kind).toBe(true);
      expect(report).toContain(kind);
    }
  });

  it.skipIf(SERVER_DB.length === 0)("prints numbers for the person's own server rows", () => {
    const report = renderServerReport(evaluateServerDatabase(SERVER_DB));
    process.stdout.write(`\n${report}\n`);
    expect(report).toContain("reply suggestion server rows");
  });
});
