import { WORKER_STATUSES } from "@chaeyn/classify-protocol";

export type RunFact = "running" | "succeeded" | "failed" | "stopped" | "interrupted" | "gone";

type WorkerStatus = (typeof WORKER_STATUSES)[number];

export interface WorkerFacts {
  readonly status: WorkerStatus;
  readonly stopRequested: boolean;
  readonly run: RunFact;
  readonly turnEnded: boolean;
  readonly followUp: boolean;
  readonly stalled?: boolean;
}

const FROZEN: ReadonlySet<WorkerStatus> = new Set(["failed", "cancelled"]);
const REOPENED: ReadonlySet<WorkerStatus> = new Set(["done", "waiting", "blocked", "needs-input", "stale"]);
const EXITED: ReadonlySet<RunFact> = new Set(["succeeded", "stopped", "interrupted", "gone"]);

export function nextWorkerStatus(facts: WorkerFacts): WorkerStatus | null {
  if (FROZEN.has(facts.status)) return null;
  if (facts.status === "stale" && facts.stalled === undefined && facts.run === "running") return null;
  const status = targetStatus(facts);
  return status === null || status === facts.status ? null : status;
}

function targetStatus(facts: WorkerFacts): WorkerStatus | null {
  if (facts.followUp && facts.run === "running" && REOPENED.has(facts.status)) return "running";
  if (facts.run === "running" && !facts.turnEnded) {
    if (facts.stalled === true && facts.status === "running") return "stale";
    if (facts.stalled === false && facts.status === "stale") return "running";
  }
  if (facts.run === "failed") return facts.stopRequested ? "cancelled" : "failed";
  if (EXITED.has(facts.run)) return facts.stopRequested ? "cancelled" : "done";
  if (facts.run !== "running") return null;
  if (facts.turnEnded && (facts.status === "running" || facts.status === "queued" || facts.status === "stale")) {
    return facts.stopRequested ? "cancelled" : "done";
  }
  if (facts.status === "queued") return "running";
  return null;
}
