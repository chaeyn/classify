export const CELL_ATTR = {
  bold: 1 << 0,
  dim: 1 << 1,
  italic: 1 << 2,
  underline: 1 << 3,
  blink: 1 << 4,
  inverse: 1 << 5,
  invisible: 1 << 6,
  strikethrough: 1 << 7,
  overline: 1 << 8,
} as const;

export const DEFAULT_COLOR = 0;

const RGB_FLAG = 0x1000000;

export function paletteColor(index: number): number {
  return index + 1;
}

export function rgbColor(red: number, green: number, blue: number): number {
  return RGB_FLAG | (red << 16) | (green << 8) | blue;
}

export function colorFromRgb(value: number): number {
  return RGB_FLAG | (value & 0xffffff);
}

export interface Cell {
  readonly char: string;
  readonly width: number;
  readonly fg: number;
  readonly bg: number;
  readonly attrs: number;
}

export const DEFAULT_CELL: Cell = {
  char: " ",
  width: 1,
  fg: DEFAULT_COLOR,
  bg: DEFAULT_COLOR,
  attrs: 0,
};

export type CursorShape = "block" | "bar" | "underline";

export interface Cursor {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
  readonly blinking: boolean;
  readonly shape: CursorShape;
}

export type MouseTracking = "none" | "x10" | "vt200" | "drag" | "any";
export type MouseEncoding = "default" | "utf8" | "sgr" | "sgrPixels";

export interface Modes {
  readonly alternateScreen: boolean;
  readonly applicationCursorKeys: boolean;
  readonly applicationKeypad: boolean;
  readonly bracketedPaste: boolean;
  readonly mouseTracking: MouseTracking;
  readonly mouseEncoding: MouseEncoding;
  readonly focusEvents: boolean;
  readonly originMode: boolean;
  readonly wraparound: boolean;
  readonly insertMode: boolean;
}

export interface ScreenState {
  readonly cols: number;
  readonly rows: number;
  readonly cells: readonly Cell[];
  readonly cursor: Cursor;
  readonly modes: Modes;
  readonly title: string;
  readonly bell: number;
}

export interface CellRun {
  readonly x: number;
  readonly cells: readonly Cell[];
}

export type ScreenOp =
  | { readonly kind: "size"; readonly cols: number; readonly rows: number }
  | { readonly kind: "cursor"; readonly cursor: Cursor }
  | { readonly kind: "modes"; readonly modes: Modes }
  | { readonly kind: "title"; readonly title: string }
  | { readonly kind: "rows"; readonly row: number; readonly runs: readonly CellRun[] }
  | {
      readonly kind: "scroll";
      readonly top: number;
      readonly bottom: number;
      readonly n: number;
    }
  | { readonly kind: "bell" };

export interface ScreenFrame {
  readonly kind: "screen";
  readonly stream: number;
  readonly state: number;
  readonly base: number;
  readonly echoAck: number;
  readonly ops: readonly ScreenOp[];
}

export interface AckFrame {
  readonly kind: "ack";
  readonly stream: number;
  readonly state: number;
}

export interface InputFrame {
  readonly kind: "input";
  readonly stream: number;
  readonly seq: number;
  readonly bytes: Uint8Array;
}

export type TerminalFrame = ScreenFrame | AckFrame | InputFrame;

export const DEFAULT_CURSOR: Cursor = {
  x: 0,
  y: 0,
  visible: true,
  blinking: true,
  shape: "block",
};

export const DEFAULT_MODES: Modes = {
  alternateScreen: false,
  applicationCursorKeys: false,
  applicationKeypad: false,
  bracketedPaste: false,
  mouseTracking: "none",
  mouseEncoding: "default",
  focusEvents: false,
  originMode: false,
  wraparound: true,
  insertMode: false,
};

export function blankCells(cols: number, rows: number): Cell[] {
  return Array.from({ length: cols * rows }, () => DEFAULT_CELL);
}

export function createScreen(
  cols: number,
  rows: number,
  cells?: readonly Cell[],
): ScreenState {
  return {
    cols,
    rows,
    cells: cells ?? blankCells(cols, rows),
    cursor: DEFAULT_CURSOR,
    modes: DEFAULT_MODES,
    title: "",
    bell: 0,
  };
}

export function cloneScreen(screen: ScreenState): ScreenState {
  return { ...screen, cells: screen.cells.slice() };
}

export function cellEquals(a: Cell, b: Cell): boolean {
  return (
    a.char === b.char &&
    a.width === b.width &&
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.attrs === b.attrs
  );
}

export function cursorEquals(a: Cursor, b: Cursor): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.visible === b.visible &&
    a.blinking === b.blinking &&
    a.shape === b.shape
  );
}

export function modesEquals(a: Modes, b: Modes): boolean {
  return (
    a.alternateScreen === b.alternateScreen &&
    a.applicationCursorKeys === b.applicationCursorKeys &&
    a.applicationKeypad === b.applicationKeypad &&
    a.bracketedPaste === b.bracketedPaste &&
    a.mouseTracking === b.mouseTracking &&
    a.mouseEncoding === b.mouseEncoding &&
    a.focusEvents === b.focusEvents &&
    a.originMode === b.originMode &&
    a.wraparound === b.wraparound &&
    a.insertMode === b.insertMode
  );
}

export function rowEquals(
  a: ScreenState,
  b: ScreenState,
  row: number,
): boolean {
  if (a.cols !== b.cols) return false;
  const start = row * a.cols;
  for (let x = 0; x < a.cols; x++) {
    const left = a.cells[start + x];
    const right = b.cells[start + x];
    if (left === undefined || right === undefined) {
      if (left !== right) return false;
      continue;
    }
    if (!cellEquals(left, right)) return false;
  }
  return true;
}

export function screenEquals(a: ScreenState, b: ScreenState): boolean {
  if (a.cols !== b.cols || a.rows !== b.rows) return false;
  if (!cursorEquals(a.cursor, b.cursor)) return false;
  if (!modesEquals(a.modes, b.modes)) return false;
  if (a.title !== b.title || a.bell !== b.bell) return false;
  for (let row = 0; row < a.rows; row++) {
    if (!rowEquals(a, b, row)) return false;
  }
  return true;
}

export function hashRow(screen: ScreenState, row: number): number {
  let hash = 0x811c9dc5;
  const start = row * screen.cols;
  for (let x = 0; x < screen.cols; x++) {
    const cell = screen.cells[start + x] ?? DEFAULT_CELL;
    hash = Math.imul(hash ^ cell.width, 0x01000193);
    hash = Math.imul(hash ^ cell.fg, 0x01000193);
    hash = Math.imul(hash ^ cell.bg, 0x01000193);
    hash = Math.imul(hash ^ cell.attrs, 0x01000193);
    for (let at = 0; at < cell.char.length; at++) {
      hash = Math.imul(hash ^ cell.char.charCodeAt(at), 0x01000193);
    }
    hash = Math.imul(hash ^ 0x2c, 0x01000193);
  }
  return hash >>> 0;
}

export function rowHashes(screen: ScreenState): number[] {
  return Array.from({ length: screen.rows }, (_, row) => hashRow(screen, row));
}