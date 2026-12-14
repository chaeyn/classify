import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildReport, renderConsole, renderMarkdown } from "./bench.test-util.js";
import { CASES } from "./cases.test-util.js";
import { runCase, type CaseResult } from "./run.test-util.js";
import { THREADS, threadCases } from "./threads.test-util.js";

const ENABLED =
  process.env["npm_lifecycle_event"] === "bench:team-route" || process.env["TEAM_ROUTE_BENCH"] === "1";
const KEY = process.env["TYPESAFE_API_KEY"] ?? "";
const ROOT = path.resolve(import.meta.dirname, "../../../../..");

function commit(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

describe.skipIf(!ENABLED)("team route benchmark", () => {
  it(
    "prints the comparison and writes docs/benchmarks/team-routing.md",
    async () => {
      const threads = THREADS.map((thread) => ({ id: thread.id, items: threadCases(thread) }));
      const liveResults = new Map<string, CaseResult>();
      if (KEY.length > 0) {
        for (const item of [...CASES, ...threads.flatMap((thread) => thread.items)]) {
          liveResults.set(item.id, await runCase(item, KEY));
        }
      }
      const report = buildReport({
        date: new Date().toISOString().slice(0, 10),
        commit: commit(),
        evalItems: CASES,
        threads,
        ...(KEY.length === 0 ? {} : { liveResults }),
      });
      process.stdout.write(`\n${renderConsole(report)}\n`);
      const dir = path.join(ROOT, "docs", "benchmarks");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "team-routing.md"), renderMarkdown(report));
      expect(report.set.evalPosts).toBe(CASES.length);
      expect(report.set.threadPosts).toBe(threads.reduce((total, thread) => total + thread.items.length, 0));
    },
    600_000,
  );
});