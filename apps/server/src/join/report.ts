import type { Params } from "@chaeyn/classify-protocol";
import { serverVersion } from "../release/version.js";
import type { JoinWriter } from "./join-write.js";
import type { JoinRecord } from "./files.js";
import type { PrimaryLink } from "./link.js";
import { REPORT_INTERVAL_MS } from "../devices/capacity.js";

export type ReportTimer = (run: () => void, intervalMs: number) => () => void;

interface ReporterOptions {
  readonly read: () => Params<"device.report"> | Promise<Params<"device.report">>;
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
  let reporting = false;
  const run = async (): Promise<void> => {
    if (reporting || !options.connected()) return;
    reporting = true;
    try {
      const report = await options.read();
      if (!options.connected()) return;
      await options.send(report);
    } catch (error) {
      options.fail(error instanceof Error ? error.message : "report failed");
    } finally {
      reporting = false;
    }
  };
  const report = (): void => {
    void run();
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

export async function reportMachine(link: Pick<PrimaryLink, "call">, writer: JoinWriter<JoinRecord>, machineId: string): Promise<void> {
  const params = { machineId, version: serverVersion() };
  const { previousSignature } = writer.current();
  if (previousSignature === undefined) {
    await link.call("machine.report", params);
    return;
  }
  const result = await link.call("machine.report", { ...params, previousSignature });
  if (result.ok) {
    await writer.edit(({ previousSignature: _previous, ...record }) => record);
  } else if (result.error.code === "invalid_params") {
    await link.call("machine.report", params);
  }
}
