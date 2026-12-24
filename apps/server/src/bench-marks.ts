import { performance } from "node:perf_hooks";
import process from "node:process";

const enabled = process.env["CLASSIFY_BENCH_MARKS"] === "1";

export function benchMark(label: string): void {
  if (!enabled) return;
  process.stderr.write(`${JSON.stringify({ event: "bench-mark", label, at: performance.timeOrigin + performance.now() })}\n`);
}
