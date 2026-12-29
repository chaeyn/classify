import type { WorkStepKind } from "@chaeyn/classify-protocol";

export type TranscriptRow =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "assistant"; readonly text: string }
  | {
      readonly kind: "step";
      readonly id: string;
      readonly tool: string;
      readonly summary: string;
      readonly state: "running" | "done" | "error";
      readonly arguments?: string;
      readonly result?: string;
      readonly purpose?: string;
      readonly stepKind?: WorkStepKind;
    };

export interface TranscriptState {
  readonly rows: readonly TranscriptRow[];
  readonly turnEnded: boolean;
  readonly rest: string;
}

export const EMPTY_TRANSCRIPT: TranscriptState = { rows: [], turnEnded: false, rest: "" };

export interface TranscriptFollower {
  (state: TranscriptState, chunk: string): TranscriptState;
  readonly firstUserText: (head: string) => string | null;
}

export function splitLines(rest: string, chunk: string): { readonly lines: readonly string[]; readonly rest: string } {
  const parts = `${rest}${chunk}`.split("\n");
  const tail = parts.pop() ?? "";
  return { lines: parts, rest: tail };
}

export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

export function bounded(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return max === 1 ? "…" : "";
  return `${text.slice(0, max - 1)}…`;
}

interface TranscriptLineChange {
  readonly index: number;
  readonly row: TranscriptRow;
}

export interface TranscriptLineDelta {
  readonly line: string;
  readonly added: readonly TranscriptRow[];
  readonly changed: readonly TranscriptLineChange[];
}

interface TranscriptLines {
  readonly state: TranscriptState;
  readonly lines: readonly TranscriptLineDelta[];
}

function sameRow(before: TranscriptRow | undefined, after: TranscriptRow): boolean {
  if (before === undefined || before.kind !== after.kind) return false;
  if (before.kind === "step" && after.kind === "step") {
    return (
      before.id === after.id &&
      before.tool === after.tool &&
      before.summary === after.summary &&
      before.state === after.state &&
      before.arguments === after.arguments &&
      before.result === after.result &&
      before.purpose === after.purpose &&
      before.stepKind === after.stepKind
    );
  }
  return before.kind !== "step" && after.kind !== "step" && before.text === after.text;
}

function lineDelta(
  before: readonly TranscriptRow[],
  after: readonly TranscriptRow[],
): Pick<TranscriptLineDelta, "added" | "changed"> {
  const changed: TranscriptLineChange[] = [];
  const count = Math.min(before.length, after.length);
  for (let index = 0; index < count; index += 1) {
    const row = after[index];
    if (row === undefined || sameRow(before[index], row)) continue;
    changed.push({ index, row });
  }
  return { added: after.slice(before.length), changed };
}

export function followLines(
  follower: TranscriptFollower,
  text: string,
  start: TranscriptState = EMPTY_TRANSCRIPT,
): TranscriptLines {
  const split = splitLines(start.rest, text);
  const lines: TranscriptLineDelta[] = [];
  let state: TranscriptState = { rows: start.rows, turnEnded: start.turnEnded, rest: "" };
  for (const line of split.lines) {
    const before = state.rows;
    state = follower(state, `${line}\n`);
    lines.push({ line, ...lineDelta(before, state.rows) });
  }
  return { state: { rows: state.rows, turnEnded: state.turnEnded, rest: split.rest }, lines };
}
