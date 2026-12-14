import { describe, expect, it } from "vitest";
import { applyOps } from "./apply.js";
import { diffScreens } from "./diff.js";
import {
  CELL_ATTR,
  DEFAULT_CELL,
  DEFAULT_MODES,
  createScreen,
  paletteColor,
  screenEquals,
  type Cell,
  type ScreenOp,
  type ScreenState,
} from "./model.js";

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function patterned(cols: number, rows: number, seed: number): ScreenState {
  const next = random(seed);
  const cells: Cell[] = Array.from({ length: cols * rows }, () => ({
    char: String.fromCharCode(33 + Math.floor(next() * 90)),
    width: 1,
    fg: next() > 0.5 ? paletteColor(Math.floor(next() * 256)) : 0,
    bg: next() > 0.8 ? paletteColor(Math.floor(next() * 256)) : 0,
    attrs: next() > 0.7 ? CELL_ATTR.bold : 0,
  }));
  return {
    ...createScreen(cols, rows, cells),
    cursor: { x: at(cols), y: at(rows), visible: true, blinking: true, shape: "block" },
    title: `screen ${String(seed)}`,
  };
}

function at(max: number): number {
  return Math.floor(max / 2);
}

function withCells(
  screen: ScreenState,
  edits: readonly { x: number; y: number; cell: Cell }[],
): ScreenState {
  const cells = screen.cells.slice();
  for (const edit of edits) cells[edit.y * screen.cols + edit.x] = edit.cell;
  return { ...screen, cells };
}

function scrollOps(ops: readonly ScreenOp[]) {
  return ops.filter((op) => op.kind === "scroll");
}

describe("diffScreens", () => {
  it("produces a full frame from nothing", () => {
    const next = patterned(12, 6, 1);
    const applied = applyOps(createScreen(12, 6), diffScreens(null, next));
    expect(screenEquals(applied, next)).toBe(true);
  });

  it("round-trips random cell, cursor, mode, title, and bell changes", () => {
    const nextRandom = random(42);
    let previous = patterned(20, 10, 7);
    for (let iteration = 0; iteration < 100; iteration++) {
      const edits = Array.from(
        { length: 1 + Math.floor(nextRandom() * 20) },
        () => ({
          x: Math.floor(nextRandom() * previous.cols),
          y: Math.floor(nextRandom() * previous.rows),
          cell: {
            char: String.fromCharCode(33 + Math.floor(nextRandom() * 90)),
            width: 1,
            fg: nextRandom() > 0.5 ? paletteColor(Math.floor(nextRandom() * 256)) : 0,
            bg: nextRandom() > 0.5 ? paletteColor(Math.floor(nextRandom() * 256)) : 0,
            attrs: nextRandom() > 0.5 ? CELL_ATTR.italic : 0,
          },
        }),
      );
      const next: ScreenState = {
        ...withCells(previous, edits),
        cursor: {
          x: Math.floor(nextRandom() * previous.cols),
          y: Math.floor(nextRandom() * previous.rows),
          visible: nextRandom() > 0.5,
          blinking: nextRandom() > 0.5,
          shape: nextRandom() > 0.5 ? "bar" : "block",
        },
        modes: {
          ...DEFAULT_MODES,
          bracketedPaste: nextRandom() > 0.5,
          mouseTracking: nextRandom() > 0.5 ? "drag" : "none",
        },
        title: `iteration ${String(iteration)}`,
        bell: previous.bell + (nextRandom() > 0.8 ? 1 : 0),
      };
      const ops = diffScreens(previous, next);
      const applied = applyOps(previous, ops);
      expect(screenEquals(applied, next)).toBe(true);
      previous = next;
    }
  });

  it("sends one scroll op and the new row for a full-screen scroll", () => {
    const prev = patterned(30, 12, 3);
    const shifted = applyOps(prev, [
      { kind: "scroll", top: 0, bottom: 11, n: 1 },
    ]);
    const next = withCells(shifted, [
      { x: 0, y: 11, cell: { ...DEFAULT_CELL, char: "new" } },
    ]);
    const ops = diffScreens(prev, next);
    expect(scrollOps(ops)).toEqual([
      { kind: "scroll", top: 0, bottom: 11, n: 1 },
    ]);
    expect(screenEquals(applyOps(prev, ops), next)).toBe(true);
  });

  it("detects a scroll region and a downward scroll", () => {
    const prev = patterned(24, 20, 5);
    const up = applyOps(prev, [
      { kind: "scroll", top: 5, bottom: 15, n: 2 },
    ]);
    const upNext = withCells(up, [
      { x: 3, y: 14, cell: { ...DEFAULT_CELL, char: "x" } },
      { x: 3, y: 15, cell: { ...DEFAULT_CELL, char: "y" } },
    ]);
    const upOps = diffScreens(prev, upNext);
    expect(scrollOps(upOps)).toEqual([
      { kind: "scroll", top: 5, bottom: 15, n: 2 },
    ]);
    expect(screenEquals(applyOps(prev, upOps), upNext)).toBe(true);

    const down = applyOps(prev, [
      { kind: "scroll", top: 5, bottom: 15, n: -2 },
    ]);
    const downNext = withCells(down, [
      { x: 3, y: 5, cell: { ...DEFAULT_CELL, char: "a" } },
      { x: 3, y: 6, cell: { ...DEFAULT_CELL, char: "b" } },
    ]);
    const downOps = diffScreens(prev, downNext);
    expect(scrollOps(downOps)).toEqual([
      { kind: "scroll", top: 5, bottom: 15, n: -2 },
    ]);
    expect(screenEquals(applyOps(prev, downOps), downNext)).toBe(true);
  });

  it("handles a resize with a size op and corrected rows", () => {
    const prev = patterned(10, 5, 11);
    const next = patterned(14, 7, 12);
    const ops = diffScreens(prev, next);
    expect(ops[0]).toEqual({ kind: "size", cols: 14, rows: 7 });
    expect(screenEquals(applyOps(prev, ops), next)).toBe(true);
  });

  it("emits only the changed cells of a row", () => {
    const prev = patterned(40, 4, 2);
    const next = withCells(prev, [
      { x: 7, y: 2, cell: { ...DEFAULT_CELL, char: "Z" } },
    ]);
    const ops = diffScreens(prev, next);
    const rows = ops.filter((op) => op.kind === "rows");
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row?.kind === "rows") {
      expect(row.row).toBe(2);
      expect(row.runs).toHaveLength(1);
      expect(row.runs[0]?.x).toBe(7);
      expect(row.runs[0]?.cells).toHaveLength(1);
    }
  });

  it("does not emit a scroll for unrelated screens", () => {
    const prev = patterned(20, 10, 21);
    const next = patterned(20, 10, 22);
    expect(scrollOps(diffScreens(prev, next))).toEqual([]);
  });
});