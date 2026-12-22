export type PrWakeState = "checks-passed" | "checks-failed" | "merged" | "closed";

export interface WakeEvent {
  readonly workerId: string;
  readonly prNumber: number | null;
  readonly prState: PrWakeState | null;
}

const WORKER_ID = "[A-Za-z0-9][A-Za-z0-9._:-]*";
const PR_STATES: Readonly<Record<string, PrWakeState>> = {
  "checks passed": "checks-passed",
  "checks failed": "checks-failed",
  merged: "merged",
  closed: "closed",
};
const PR_LINE = new RegExp(`^Worker (${WORKER_ID}) PR #(\\d+) (checks passed|checks failed|merged|closed)(?:\\.|$)`);
const WORKER_LINE = new RegExp(`^Worker (${WORKER_ID}) `);

export function parseWakeEvent(line: string): WakeEvent | null {
  const pr = PR_LINE.exec(line);
  if (pr !== null) {
    const workerId = pr[1];
    const number = Number(pr[2]);
    const prState = PR_STATES[pr[3] ?? ""];
    if (workerId === undefined || !Number.isSafeInteger(number) || prState === undefined) return null;
    return { workerId, prNumber: number, prState };
  }
  const worker = WORKER_LINE.exec(line);
  if (worker === null || worker[1] === undefined) return null;
  return { workerId: worker[1], prNumber: null, prState: null };
}

export function terminalPrWake(state: PrWakeState): boolean {
  return state === "merged" || state === "closed";
}

export function prStateSupersedes(next: PrWakeState, previous: PrWakeState): boolean {
  if (next === previous) return false;
  if (terminalPrWake(next)) return true;
  return !terminalPrWake(previous);
}

export function wakeEventSupersedes(next: string, previous: string): boolean {
  const nextEvent = parseWakeEvent(next);
  const previousEvent = parseWakeEvent(previous);
  if (
    nextEvent === null ||
    previousEvent === null ||
    nextEvent.prNumber === null ||
    previousEvent.prNumber === null ||
    nextEvent.prState === null ||
    previousEvent.prState === null
  ) {
    return false;
  }
  if (nextEvent.workerId !== previousEvent.workerId || nextEvent.prNumber !== previousEvent.prNumber) return false;
  return prStateSupersedes(nextEvent.prState, previousEvent.prState);
}

export function wakeEventSupersededBy(next: string, previous: string): boolean {
  const nextEvent = parseWakeEvent(next);
  const previousEvent = parseWakeEvent(previous);
  if (
    nextEvent === null ||
    previousEvent === null ||
    nextEvent.prNumber === null ||
    previousEvent.prNumber === null ||
    nextEvent.prState === null ||
    previousEvent.prState === null
  ) {
    return false;
  }
  if (nextEvent.workerId !== previousEvent.workerId || nextEvent.prNumber !== previousEvent.prNumber) return false;
  if (nextEvent.prState === previousEvent.prState) return true;
  return terminalPrWake(previousEvent.prState) && !terminalPrWake(nextEvent.prState);
}

export function mentionsPr(value: string, number: number): boolean {
  const count = String(number);
  return [
    new RegExp(`#${count}(?!\\d)`),
    new RegExp(`/pull/${count}(?!\\d)`),
    new RegExp(`\\bPR\\s*#?${count}(?!\\d)`, "i"),
    new RegExp(`\\bpull request\\s*#?${count}(?!\\d)`, "i"),
    new RegExp(`\\bgh\\s+pr\\s+\\w+\\s+${count}(?!\\d)`, "i"),
  ].some((pattern) => pattern.test(value));
}

export function mentionsWorker(value: string, workerId: string): boolean {
  const escaped = workerId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9._:-])${escaped}(?![A-Za-z0-9._:-])`).test(value);
}
