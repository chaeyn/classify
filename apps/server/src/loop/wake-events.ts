import { basename } from "node:path";
import { commandSegments } from "../permissions/segments.js";

type PrWakeState = "checks-passed" | "checks-failed" | "merged" | "closed";
type WorkerEndStatus = "done" | "failed" | "cancelled" | "stale";

export interface WakeEvent {
  readonly workerId: string;
  readonly prNumber: number | null;
  readonly prState: PrWakeState | null;
  readonly workerStatus: WorkerEndStatus | null;
}

const WORKER_ID = "[A-Za-z0-9][A-Za-z0-9._:-]*";
const PR_STATES: Readonly<Record<string, PrWakeState>> = {
  "checks passed": "checks-passed",
  "checks failed": "checks-failed",
  merged: "merged",
  closed: "closed",
};
const PR_LINE = new RegExp(`^Worker (${WORKER_ID}) PR #(\\d+) (checks passed|checks failed|merged|closed)(?:\\.|$)`);
const WORKER_LINE = new RegExp(`^Worker (${WORKER_ID}) (.*)$`);
const ENDED_STATUSES: ReadonlySet<string> = new Set(["done", "failed", "cancelled"]);
const CLI_STEMS: ReadonlySet<string> = new Set(["classify", "maru"]);
const END_WORDS: Readonly<Record<WorkerEndStatus, string>> = {
  done: "done|finished|complete|completed|succeeded|success|ended",
  failed: "failed|failure|crashed|errored|error",
  cancelled: "cancelled|canceled|stopped|aborted",
  stale: "stale|stuck|made no progress",
};
const ANY_END_WORD = "done|finished|complete|completed|succeeded|failed|failure|crashed|errored|cancelled|canceled|stopped|aborted|stale|stuck|made no progress";
const END_FILLER = "(?:(?:is|was|has|have|are|were|now|just|already|been)\\s+)*";

export function parseWakeEvent(line: string): WakeEvent | null {
  const pr = PR_LINE.exec(line);
  if (pr !== null) {
    const workerId = pr[1];
    const number = Number(pr[2]);
    const prState = PR_STATES[pr[3] ?? ""];
    if (workerId === undefined || !Number.isSafeInteger(number) || prState === undefined) return null;
    return { workerId, prNumber: number, prState, workerStatus: null };
  }
  const worker = WORKER_LINE.exec(line);
  if (worker === null || worker[1] === undefined) return null;
  return {
    workerId: worker[1],
    prNumber: null,
    prState: null,
    workerStatus: workerEndStatus((worker[2] ?? "").trim()),
  };
}

function workerEndStatus(rest: string): WorkerEndStatus | null {
  const first = (/^[A-Za-z]+/u.exec(rest)?.[0] ?? "").toLowerCase();
  if (first === "done") return "done";
  if (first === "failed") return "failed";
  if (first === "cancelled" || first === "canceled") return "cancelled";
  if (first === "stale" || rest.startsWith("has made no progress")) return "stale";
  return null;
}

function terminalPrWake(state: PrWakeState): boolean {
  return state === "merged" || state === "closed";
}

function prStateSupersedes(next: PrWakeState, previous: PrWakeState): boolean {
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

export function statesWorkerEnd(value: string, event: WakeEvent): boolean {
  if (event.prNumber !== null) return false;
  const id = event.workerId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const words = event.workerStatus === null ? ANY_END_WORD : END_WORDS[event.workerStatus];
  const pattern = new RegExp(`(?<![A-Za-z0-9._:-])${id}(?![A-Za-z0-9._:-])\\s+${END_FILLER}(?:${words})\\b`, "i");
  return value.split("\n").some((line) => pattern.test(line));
}

export function acknowledgesWorkerEnd(data: Readonly<Record<string, unknown>>, workerId: string): boolean {
  if (data["status"] !== "done") return false;
  if (data["tool"] === "worker") {
    return data["worker"] === workerId && data["summary"] !== "Started Worker";
  }
  if (data["tool"] === "shell") {
    const command = shellCommand(data["arguments"]);
    return command !== null && commandFinishesWorker(command, workerId);
  }
  return false;
}

function shellCommand(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const command = (parsed as Record<string, unknown>)["command"];
    return typeof command === "string" ? command : null;
  } catch {
    return null;
  }
}

function cliStem(token: string): string | null {
  const stem = basename(token).replace(/\.(?:m?js|cjs|ts)$/u, "").toLowerCase();
  return CLI_STEMS.has(stem) ? stem : null;
}

function cliAt(argv: readonly string[]): number {
  if (argv[0] !== undefined && cliStem(argv[0]) !== null) return 0;
  const runner = argv[0] === undefined ? "" : basename(argv[0]).toLowerCase();
  if (runner === "node" || runner === "bun" || runner === "deno") {
    return argv[1] !== undefined && cliStem(argv[1]) !== null ? 1 : -1;
  }
  return -1;
}

function commandFinishesWorker(command: string, workerId: string): boolean {
  for (const argv of commandSegments(command)) {
    const at = cliAt(argv);
    if (at < 0) continue;
    if (argv[at + 1] !== "worker") continue;
    const action = argv[at + 2];
    if (action !== "update" && action !== "finish") continue;
    const flags = commandFlags(argv.slice(at + 3));
    if (flags.id !== workerId) continue;
    if (flags.status !== undefined && ENDED_STATUSES.has(flags.status)) return true;
  }
  return false;
}

function commandFlags(argv: readonly string[]): { readonly id: string | undefined; readonly status: string | undefined } {
  let id: string | undefined;
  let status: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) continue;
    const next = argv[index + 1];
    if (token === "--id" && next !== undefined) {
      id = next;
      index += 1;
    } else if (token.startsWith("--id=")) {
      id = token.slice("--id=".length);
    } else if (token === "--status" && next !== undefined) {
      status = next;
      index += 1;
    } else if (token.startsWith("--status=")) {
      status = token.slice("--status=".length);
    }
  }
  return { id, status };
}
