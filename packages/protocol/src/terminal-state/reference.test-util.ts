import { Terminal } from "@xterm/headless";
import {
  CELL_ATTR,
  DEFAULT_CELL,
  colorFromRgb,
  paletteColor,
  type Cell,
  type CursorShape,
  type MouseEncoding,
  type ScreenState,
} from "./model.js";

function colorOf(
  cell: {
    isFgDefault(): boolean;
    isFgPalette(): boolean;
    getFgColor(): number;
    isBgDefault(): boolean;
    isBgPalette(): boolean;
    getBgColor(): number;
  },
  foreground: boolean,
): number {
  const isDefault = foreground ? cell.isFgDefault() : cell.isBgDefault();
  if (isDefault) return 0;
  const isPalette = foreground ? cell.isFgPalette() : cell.isBgPalette();
  const value = foreground ? cell.getFgColor() : cell.getBgColor();
  return isPalette ? paletteColor(value) : colorFromRgb(value);
}

function attrsOf(cell: {
  isBold(): number;
  isDim(): number;
  isItalic(): number;
  isUnderline(): number;
  isBlink(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
  isOverline(): number;
}): number {
  let attrs = 0;
  if (cell.isBold()) attrs |= CELL_ATTR.bold;
  if (cell.isDim()) attrs |= CELL_ATTR.dim;
  if (cell.isItalic()) attrs |= CELL_ATTR.italic;
  if (cell.isUnderline()) attrs |= CELL_ATTR.underline;
  if (cell.isBlink()) attrs |= CELL_ATTR.blink;
  if (cell.isInverse()) attrs |= CELL_ATTR.inverse;
  if (cell.isInvisible()) attrs |= CELL_ATTR.invisible;
  if (cell.isStrikethrough()) attrs |= CELL_ATTR.strikethrough;
  if (cell.isOverline()) attrs |= CELL_ATTR.overline;
  return attrs;
}

export class ReferenceTerminal {
  readonly term: Terminal;
  title = "";
  bell = 0;
  cursorVisible = true;
  cursorBlinking = true;
  cursorShape: CursorShape = "block";
  mouseEncoding: MouseEncoding = "default";

  constructor(cols: number, rows: number) {
    this.term = new Terminal({
      cols,
      rows,
      scrollback: 0,
      allowProposedApi: true,
      cursorBlink: true,
    });
    this.term.onTitleChange((title) => {
      this.title = title;
    });
    this.term.onBell(() => {
      this.bell++;
    });
    const trackPrivate = (set: boolean) =>
      (params: readonly (number | number[])[]): boolean => {
        for (const param of params) {
          if (typeof param !== "number") continue;
          if (param === 25) this.cursorVisible = set;
          if (param === 1005) this.mouseEncoding = set ? "utf8" : "default";
          if (param === 1006) this.mouseEncoding = set ? "sgr" : "default";
          if (param === 1016) {
            this.mouseEncoding = set ? "sgrPixels" : "default";
          }
        }
        return false;
      };
    this.term.parser.registerCsiHandler(
      { prefix: "?", final: "h" },
      trackPrivate(true),
    );
    this.term.parser.registerCsiHandler(
      { prefix: "?", final: "l" },
      trackPrivate(false),
    );
    this.term.parser.registerCsiHandler(
      { intermediates: " ", final: "q" },
      (params) => {
        const style = typeof params[0] === "number" ? params[0] : 1;
        this.cursorBlinking = style === 1 || style === 3 || style === 5;
        this.cursorShape =
          style === 3 || style === 4
            ? "underline"
            : style === 5 || style === 6
              ? "bar"
              : "block";
        return false;
      },
    );
  }

  write(chunk: Uint8Array): Promise<void> {
    return new Promise((resolve) => {
      this.term.write(chunk, () => {
        resolve();
      });
    });
  }

  state(): ScreenState {
    const buffer = this.term.buffer.active;
    const cells: Cell[] = [];
    for (let y = 0; y < this.term.rows; y++) {
      const line = buffer.getLine(y);
      for (let x = 0; x < this.term.cols; x++) {
        const cell = line?.getCell(x);
        if (cell === undefined) {
          cells.push(DEFAULT_CELL);
          continue;
        }
        const width = cell.getWidth();
        const raw = cell.getChars();
        cells.push({
          char: width === 1 && raw === "" ? " " : raw,
          width,
          fg: colorOf(cell, true),
          bg: colorOf(cell, false),
          attrs: attrsOf(cell),
        });
      }
    }
    const modes = this.term.modes;
    return {
      cols: this.term.cols,
      rows: this.term.rows,
      cells,
      cursor: {
        x: buffer.cursorX,
        y: buffer.cursorY,
        visible: this.cursorVisible,
        blinking: this.cursorBlinking,
        shape: this.cursorShape,
      },
      modes: {
        alternateScreen: buffer.type === "alternate",
        applicationCursorKeys: modes.applicationCursorKeysMode,
        applicationKeypad: modes.applicationKeypadMode,
        bracketedPaste: modes.bracketedPasteMode,
        mouseTracking: modes.mouseTrackingMode,
        mouseEncoding: this.mouseEncoding,
        focusEvents: modes.sendFocusMode,
        originMode: modes.originMode,
        wraparound: modes.wraparoundMode,
        insertMode: modes.insertMode,
      },
      title: this.title,
      bell: this.bell,
    };
  }

  dispose(): void {
    this.term.dispose();
  }
}

export function describeDifference(
  expected: ScreenState,
  actual: ScreenState,
): string {
  if (expected.cols !== actual.cols || expected.rows !== actual.rows) {
    return `size ${String(actual.cols)}x${String(actual.rows)} != ${String(expected.cols)}x${String(expected.rows)}`;
  }
  for (let y = 0; y < expected.rows; y++) {
    for (let x = 0; x < expected.cols; x++) {
      const at = y * expected.cols + x;
      const left = expected.cells[at];
      const right = actual.cells[at];
      if (left === undefined || right === undefined) continue;
      if (
        left.char !== right.char ||
        left.width !== right.width ||
        left.fg !== right.fg ||
        left.bg !== right.bg ||
        left.attrs !== right.attrs
      ) {
        return `cell ${String(x)},${String(y)}: ${JSON.stringify(right)} != ${JSON.stringify(left)}`;
      }
    }
  }
  if (JSON.stringify(expected.cursor) !== JSON.stringify(actual.cursor)) {
    return `cursor ${JSON.stringify(actual.cursor)} != ${JSON.stringify(expected.cursor)}`;
  }
  if (JSON.stringify(expected.modes) !== JSON.stringify(actual.modes)) {
    return `modes ${JSON.stringify(actual.modes)} != ${JSON.stringify(expected.modes)}`;
  }
  if (expected.title !== actual.title) {
    return `title ${JSON.stringify(actual.title)} != ${JSON.stringify(expected.title)}`;
  }
  return "screens differ";
}