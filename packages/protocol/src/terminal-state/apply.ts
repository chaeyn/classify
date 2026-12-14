import {
  DEFAULT_CELL,
  cloneScreen,
  type Cell,
  type ScreenFrame,
  type ScreenOp,
  type ScreenState,
} from "./model.js";

function checkSize(cols: number, rows: number): void {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
    throw new Error(`invalid screen size ${String(cols)}x${String(rows)}`);
  }
}

function copyRow(
  cells: Cell[],
  cols: number,
  from: number,
  to: number,
): void {
  const source = from * cols;
  const target = to * cols;
  for (let x = 0; x < cols; x++) {
    cells[target + x] = cells[source + x] ?? DEFAULT_CELL;
  }
}

function blankRow(cells: Cell[], cols: number, row: number): void {
  const start = row * cols;
  for (let x = 0; x < cols; x++) cells[start + x] = DEFAULT_CELL;
}

export function applyOps(
  screen: ScreenState,
  ops: readonly ScreenOp[],
): ScreenState {
  let current = cloneScreen(screen);
  for (const op of ops) {
    switch (op.kind) {
      case "size": {
        checkSize(op.cols, op.rows);
        const cells = blankCellsWith(op.cols, op.rows);
        const copyCols = Math.min(current.cols, op.cols);
        const copyRows = Math.min(current.rows, op.rows);
        for (let row = 0; row < copyRows; row++) {
          for (let x = 0; x < copyCols; x++) {
            cells[row * op.cols + x] =
              current.cells[row * current.cols + x] ?? DEFAULT_CELL;
          }
        }
        current = {
          ...current,
          cols: op.cols,
          rows: op.rows,
          cells,
        };
        break;
      }
      case "cursor":
        current = { ...current, cursor: op.cursor };
        break;
      case "modes":
        current = { ...current, modes: op.modes };
        break;
      case "title":
        current = { ...current, title: op.title };
        break;
      case "rows": {
        if (
          !Number.isInteger(op.row) ||
          op.row < 0 ||
          op.row >= current.rows
        ) {
          throw new Error(`row ${String(op.row)} is outside the screen`);
        }
        const cells = current.cells.slice();
        for (const run of op.runs) {
          if (
            !Number.isInteger(run.x) ||
            run.x < 0 ||
            run.x + run.cells.length > current.cols
          ) {
            throw new Error(`run at ${String(run.x)} is outside the row`);
          }
          for (let at = 0; at < run.cells.length; at++) {
            cells[op.row * current.cols + run.x + at] =
              run.cells[at] ?? DEFAULT_CELL;
          }
        }
        current = { ...current, cells };
        break;
      }
      case "scroll": {
        const { top, bottom, n } = op;
        if (
          !Number.isInteger(top) ||
          !Number.isInteger(bottom) ||
          !Number.isInteger(n) ||
          top < 0 ||
          bottom >= current.rows ||
          top > bottom
        ) {
          throw new Error("scroll region is outside the screen");
        }
        if (n === 0 || top === bottom) break;
        const cells = current.cells.slice();
        if (n > 0) {
          for (let row = top; row <= bottom; row++) {
            const source = row + n;
            if (source <= bottom) copyRow(cells, current.cols, source, row);
            else blankRow(cells, current.cols, row);
          }
        } else {
          for (let row = bottom; row >= top; row--) {
            const source = row + n;
            if (source >= top) copyRow(cells, current.cols, source, row);
            else blankRow(cells, current.cols, row);
          }
        }
        current = { ...current, cells };
        break;
      }
      case "bell":
        current = { ...current, bell: current.bell + 1 };
        break;
    }
  }
  return current;
}

function blankCellsWith(cols: number, rows: number): Cell[] {
  return Array.from({ length: cols * rows }, () => DEFAULT_CELL);
}

export function applyFrame(
  screen: ScreenState,
  frame: ScreenFrame,
): ScreenState {
  return applyOps(screen, frame.ops);
}