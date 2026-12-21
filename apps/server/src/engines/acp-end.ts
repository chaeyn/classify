import type { TranscriptRow } from "./transcript.js";

const ACP_END_SIGNALS = ["turn-end", "agent-exit", "transport-close", "relay-eof"] as const;

export type AcpEndSignal = (typeof ACP_END_SIGNALS)[number];

type AcpEndRun = "succeeded" | "failed" | "stopped";

export interface AcpEndInput {
  readonly code: number | null;
  readonly turnOpen: boolean;
  readonly stepOpen: boolean;
  readonly failure: string | null;
  readonly link: string | null;
  readonly endSignal: AcpEndSignal | null;
  readonly stopping: boolean;
  readonly exitText: string;
}

interface AcpEndDecision {
  readonly run: AcpEndRun;
  readonly progress: string | null;
  readonly signal: AcpEndSignal;
  readonly detail: string;
}

export function openStepIds(rows: readonly TranscriptRow[]): readonly string[] {
  const ids: string[] = [];
  for (const row of rows) {
    if (row.kind === "step" && row.state === "running") ids.push(row.id);
  }
  return ids;
}

export function decideAcpEnd(input: AcpEndInput): AcpEndDecision {
  if (input.stopping) return { run: "stopped", progress: null, signal: "agent-exit", detail: "stopped" };
  if (linkClosed(input)) {
    const signal = input.endSignal === "relay-eof" ? "relay-eof" : "transport-close";
    return { run: "failed", progress: input.link ?? input.failure ?? input.exitText, signal, detail: signal };
  }
  if (turnFinished(input)) return { run: "succeeded", progress: null, signal: "turn-end", detail: "0" };
  return {
    run: "failed",
    progress: input.code === null && input.failure !== null ? input.failure : input.exitText,
    signal: "agent-exit",
    detail: input.code === null ? "signal" : String(input.code),
  };
}

function linkClosed(input: AcpEndInput): boolean {
  if (input.endSignal === "transport-close" || input.endSignal === "relay-eof") return true;
  return input.link !== null && input.endSignal !== "agent-exit";
}

function turnFinished(input: AcpEndInput): boolean {
  if (input.turnOpen || input.stepOpen || input.failure !== null || input.code !== 0) return false;
  return input.endSignal === null || input.endSignal === "agent-exit";
}
