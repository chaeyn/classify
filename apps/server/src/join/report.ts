import type { Params } from "@chaeyn/classify-protocol";
import { REPORT_INTERVAL_MS } from "../devices/capacity.js";

export type ReportTimer = (run: () => void, intervalMs: number) => () => void;

interface ReporterOptions {
  readonly read: () => Params<"device.report">;
  readonly send: (report: Params<"device.report">) => Promise<void>;
  readonly connected: () => boolean;
  readonly fail: (message: string) => void;
  readonly timer?: ReportTimer;
}

interface CapacityReporter {
  readonly report: () => void;
  readonly stop: () => void;
}

export function startCapacityReports(options: ReporterOptions): CapacityReporter {
  const report = (): void => {
    if (!options.connected()) return;
    options.send(options.read()).catch((error: unknown) => {
      options.fail(error instanceof Error ? error.message : "report failed");
    });
  };
  return { report, stop: (options.timer ?? everyInterval)(report, REPORT_INTERVAL_MS) };
}

function everyInterval(run: () => void, intervalMs: number): () => void {
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
