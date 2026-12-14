import { applyOps } from "./apply.js";
import {
  DEFAULT_CELL,
  cellEquals,
  cursorEquals,
  modesEquals,
  rowEquals,
  rowHashes,
  type Cell,
  type CellRun,
  type ScreenOp,
  type ScreenState,
} from "./model.js";

const MERGE_GAP = 2;

function fullRows(screen: ScreenState): ScreenOp[] {
  const ops: ScreenOp[] = [];
  for (let row = 0; row < screen.rows; row++) {
    const start = row * screen.cols;
    ops.push({
      kind: "rows",
      row,
      runs: [
        {
          x: 0,
          cells: screen.cells.slice(start, start + screen.cols),
        },
      ],
    });
  }
  return ops;
}

function fullDiff(next: ScreenState): ScreenOp[] {
  return [
    { kind: "size", cols: next.cols, rows: next.rows },
    { kind: "modes", modes: next.modes },
    { kind: "title", title: next.title },
    { kind: "cursor", cursor: next.cursor },
    ...fullRows(next),
  ];
}

interface ScrollCandidate {
  readonly top: number;
  readonly bottom: number;
  readonly n: number;
  readonly matched: number;
}

function better(
  current: ScrollCandidate | null,
  top: number,
  length: number,
  n: number,
): ScrollCandidate | null {
  if (length < 2) return current;
  const bottom = top + length - 1 + Math.abs(n);
  if (current === null || length > current.matched) {
    return { top, bottom, n, matched: length };
  }
  return current;
}

function detectScroll(
  prev: ScreenState,
  next: ScreenState,
): ScrollCandidate | null {
  const before = rowHashes(prev);
  const after = rowHashes(next);
  const rows = prev.rows;
  let best: ScrollCandidate | null = null;
  for (let n = 1; n < rows; n++) {
    let start = -1;
    for (let i = 0; i + n < rows; i++) {
      if (after[i] === before[i + n]) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        best = better(best, start, i - start, n);
        start = -1;
      }
    }
    if (start >= 0) best = better(best, start, rows - n - start, n);

    start = -1;
    for (let i = 0; i + n < rows; i++) {
      if (before[i] === after[i + n]) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        best = better(best, start, i - start, -n);
        start = -1;
      }
    }
    if (start >= 0) best = better(best, start, rows - n - start, -n);
  }
  return best;
}

function changedRows(prev: ScreenState, next: ScreenState): number {
  let count = 0;
  for (let row = 0; row < next.rows; row++) {
    if (!rowEquals(prev, next, row)) count++;
  }
  return count;
}

function mergeRuns(
  runs: readonly CellRun[],
  nextRow: readonly Cell[],
): CellRun[] {
  const merged: CellRun[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last !== undefined) {
      const end = last.x + last.cells.length;
      const gap = run.x - end;
      if (gap <= MERGE_GAP) {
        const cells = last.cells.slice();
        for (let x = end; x < run.x + run.cells.length; x++) {
          cells.push(nextRow[x] ?? DEFAULT_CELL);
        }
        merged[merged.length - 1] = { x: last.x, cells };
        continue;
      }
    }
    merged.push({ x: run.x, cells: run.cells.slice() });
  }
  return merged;
}

function rowRuns(
  prev: ScreenState,
  next: ScreenState,
  row: number,
): CellRun[] {
  const start = row * next.cols;
  const runs: CellRun[] = [];
  let x = 0;
  while (x < next.cols) {
    const before = prev.cells[start + x];
    const after = next.cells[start + x];
    if (before !== undefined && after !== undefined && cellEquals(before, after)) {
      x++;
      continue;
    }
    const from = x;
    while (x < next.cols) {
      const left = prev.cells[start + x];
      const right = next.cells[start + x];
      if (
        left !== undefined &&
        right !== undefined &&
        cellEquals(left, right)
      ) {
        break;
      }
      x++;
    }
    runs.push({
      x: from,
      cells: next.cells.slice(start + from, start + x),
    });
  }
  return mergeRuns(runs, next.cells.slice(start, start + next.cols));
}

export function diffScreens(
  prev: ScreenState | null,
  next: ScreenState,
): ScreenOp[] {
  if (prev === null || prev.cols !== next.cols || prev.rows !== next.rows) {
    return fullDiff(next);
  }
  const ops: ScreenOp[] = [];
  if (!modesEquals(prev.modes, next.modes)) {
    ops.push({ kind: "modes", modes: next.modes });
  }
  if (prev.title !== next.title) {
    ops.push({ kind: "title", title: next.title });
  }
  if (!cursorEquals(prev.cursor, next.cursor)) {
    ops.push({ kind: "cursor", cursor: next.cursor });
  }
  if (next.bell > prev.bell) {
    for (let at = prev.bell; at < next.bell; at++) ops.push({ kind: "bell" });
  }

  const candidate = detectScroll(prev, next);
  let base = prev;
  if (candidate !== null) {
    const scroll: ScreenOp = {
      kind: "scroll",
      top: candidate.top,
      bottom: candidate.bottom,
      n: candidate.n,
    };
    const shifted = applyOps(prev, [scroll]);
    if (changedRows(shifted, next) < changedRows(prev, next)) {
      ops.push(scroll);
      base = shifted;
    }
  }

  for (let row = 0; row < next.rows; row++) {
    if (rowEquals(base, next, row)) continue;
    const runs = rowRuns(base, next, row);
    if (runs.length > 0) ops.push({ kind: "rows", row, runs });
  }
  return ops;
}