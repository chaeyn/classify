/// <reference types="node" />

import { deflateRawSync, inflateRawSync } from "node:zlib";
import { TextDecoder, TextEncoder } from "node:util";
import {
  DEFAULT_COLOR,
  type AckFrame,
  type Cell,
  type Cursor,
  type CursorShape,
  type InputFrame,
  type Modes,
  type MouseEncoding,
  type MouseTracking,
  type ScreenFrame,
  type ScreenOp,
  type TerminalFrame,
} from "./model.js";

export const TERMINAL_FRAME_VERSION = 1;
export const COMPRESSION_THRESHOLD = 256;

const COMPRESSED_FLAG = 0x80;
const VERSION_MASK = 0x7f;

const FRAME_SCREEN = 1;
const FRAME_ACK = 2;
const FRAME_INPUT = 3;

const OP_SIZE = 1;
const OP_CURSOR = 2;
const OP_MODES = 3;
const OP_TITLE = 4;
const OP_ROWS = 5;
const OP_SCROLL = 6;
const OP_BELL = 7;

const ATTR_MASK = 0x1ff;
const CELL_FG = 1 << 9;
const CELL_BG = 1 << 10;
const CELL_WIDTH_ZERO = 1 << 11;
const CELL_WIDTH_TWO = 1 << 12;
const CELL_FLAGS_MASK =
  ATTR_MASK | CELL_FG | CELL_BG | CELL_WIDTH_ZERO | CELL_WIDTH_TWO;

const RGB_FLAG = 0x1000000;
const MAX_RGB = 0x1ffffff;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

function writeVaruint(out: number[], value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`varuint out of range: ${String(value)}`);
  }
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
}

function writeSigned(out: number[], value: number): void {
  writeVaruint(out, value >= 0 ? value * 2 : -value * 2 - 1);
}

function writeBytes(out: number[], bytes: Uint8Array): void {
  for (const byte of bytes) out.push(byte);
}

function writeString(out: number[], text: string): void {
  const bytes = encoder.encode(text);
  writeVaruint(out, bytes.length);
  writeBytes(out, bytes);
}

class Reader {
  private at = 0;

  constructor(private readonly data: Uint8Array) {}

  get remaining(): number {
    return this.data.length - this.at;
  }

  byte(): number {
    const value = this.data[this.at];
    if (value === undefined) throw new Error("unexpected end of frame");
    this.at++;
    return value;
  }

  varuint(): number {
    let value = 0;
    let factor = 1;
    for (;;) {
      const byte = this.byte();
      value += (byte & 0x7f) * factor;
      if (!Number.isSafeInteger(value)) throw new Error("varuint is too large");
      if ((byte & 0x80) === 0) return value;
      factor *= 0x80;
      if (factor > Number.MAX_SAFE_INTEGER) {
        throw new Error("varuint is too large");
      }
    }
  }

  signed(): number {
    const value = this.varuint();
    return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
  }

  bytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || length > this.remaining) {
      throw new Error("byte string is outside the frame");
    }
    const result = this.data.slice(this.at, this.at + length);
    this.at += length;
    return result;
  }

  string(): string {
    return decoder.decode(this.bytes(this.varuint()));
  }
}

function encodeColor(out: number[], color: number): void {
  if (
    !Number.isSafeInteger(color) ||
    color < 0 ||
    color > MAX_RGB ||
    (color > 256 && color < RGB_FLAG)
  ) {
    throw new Error(`invalid color ${String(color)}`);
  }
  writeVaruint(out, color);
}

function encodeCell(out: number[], cell: Cell): void {
  if (!Number.isSafeInteger(cell.attrs) || (cell.attrs & ~ATTR_MASK) !== 0) {
    throw new Error(`invalid cell attributes ${String(cell.attrs)}`);
  }
  if (cell.width < 0 || cell.width > 2 || !Number.isInteger(cell.width)) {
    throw new Error(`invalid cell width ${String(cell.width)}`);
  }
  let flags = cell.attrs;
  if (cell.fg !== DEFAULT_COLOR) flags |= CELL_FG;
  if (cell.bg !== DEFAULT_COLOR) flags |= CELL_BG;
  if (cell.width === 0) flags |= CELL_WIDTH_ZERO;
  if (cell.width === 2) flags |= CELL_WIDTH_TWO;
  writeVaruint(out, flags);
  if (cell.fg !== DEFAULT_COLOR) encodeColor(out, cell.fg);
  if (cell.bg !== DEFAULT_COLOR) encodeColor(out, cell.bg);
  writeString(out, cell.char);
}

const CURSOR_SHAPES: readonly CursorShape[] = ["block", "bar", "underline"];
const MOUSE_TRACKING: readonly MouseTracking[] =
  ["none", "x10", "vt200", "drag", "any"];
const MOUSE_ENCODING: readonly MouseEncoding[] =
  ["default", "utf8", "sgr", "sgrPixels"];

function encodeCursor(out: number[], cursor: Cursor): void {
  const shape = CURSOR_SHAPES.indexOf(cursor.shape);
  if (shape < 0) throw new Error(`invalid cursor shape ${cursor.shape}`);
  writeVaruint(out, cursor.x);
  writeVaruint(out, cursor.y);
  out.push(
    (cursor.visible ? 1 : 0) |
      (cursor.blinking ? 2 : 0) |
      (shape << 2),
  );
}

function encodeModes(out: number[], modes: Modes): void {
  const tracking = MOUSE_TRACKING.indexOf(modes.mouseTracking);
  const encoding = MOUSE_ENCODING.indexOf(modes.mouseEncoding);
  if (tracking < 0 || encoding < 0) throw new Error("invalid mouse mode");
  let flags = 0;
  if (modes.alternateScreen) flags |= 1 << 0;
  if (modes.applicationCursorKeys) flags |= 1 << 1;
  if (modes.applicationKeypad) flags |= 1 << 2;
  if (modes.bracketedPaste) flags |= 1 << 3;
  if (modes.focusEvents) flags |= 1 << 4;
  if (modes.originMode) flags |= 1 << 5;
  if (modes.wraparound) flags |= 1 << 6;
  if (modes.insertMode) flags |= 1 << 7;
  flags |= tracking << 8;
  flags |= encoding << 11;
  writeVaruint(out, flags);
}

function encodeOp(out: number[], op: ScreenOp): void {
  switch (op.kind) {
    case "size":
      out.push(OP_SIZE);
      writeVaruint(out, op.cols);
      writeVaruint(out, op.rows);
      return;
    case "cursor":
      out.push(OP_CURSOR);
      encodeCursor(out, op.cursor);
      return;
    case "modes":
      out.push(OP_MODES);
      encodeModes(out, op.modes);
      return;
    case "title":
      out.push(OP_TITLE);
      writeString(out, op.title);
      return;
    case "rows":
      out.push(OP_ROWS);
      writeVaruint(out, op.row);
      writeVaruint(out, op.runs.length);
      for (const run of op.runs) {
        writeVaruint(out, run.x);
        writeVaruint(out, run.cells.length);
        for (const cell of run.cells) encodeCell(out, cell);
      }
      return;
    case "scroll":
      out.push(OP_SCROLL);
      writeVaruint(out, op.top);
      writeVaruint(out, op.bottom);
      writeSigned(out, op.n);
      return;
    case "bell":
      out.push(OP_BELL);
      return;
  }
}

function encodeBody(frame: TerminalFrame): number[] {
  const out: number[] = [];
  switch (frame.kind) {
    case "screen":
      out.push(FRAME_SCREEN);
      writeVaruint(out, frame.stream);
      writeVaruint(out, frame.state);
      writeVaruint(out, frame.base);
      writeVaruint(out, frame.echoAck);
      writeVaruint(out, frame.ops.length);
      for (const op of frame.ops) encodeOp(out, op);
      return out;
    case "ack":
      out.push(FRAME_ACK);
      writeVaruint(out, frame.stream);
      writeVaruint(out, frame.state);
      return out;
    case "input":
      out.push(FRAME_INPUT);
      writeVaruint(out, frame.stream);
      writeVaruint(out, frame.seq);
      writeBytes(out, frame.bytes);
      return out;
  }
}

export function encodeFrame(frame: TerminalFrame): Uint8Array {
  const body = encodeBody(frame);
  if (body.length > COMPRESSION_THRESHOLD) {
    const compressed = deflateRawSync(Uint8Array.from(body));
    const out = new Uint8Array(compressed.length + 1);
    out[0] = TERMINAL_FRAME_VERSION | COMPRESSED_FLAG;
    out.set(compressed, 1);
    return out;
  }
  const out = new Uint8Array(body.length + 1);
  out[0] = TERMINAL_FRAME_VERSION;
  out.set(Uint8Array.from(body), 1);
  return out;
}

function decodeCursor(reader: Reader): Cursor {
  const x = reader.varuint();
  const y = reader.varuint();
  const flags = reader.byte();
  if ((flags & ~0x0f) !== 0) throw new Error("invalid cursor flags");
  const shape = CURSOR_SHAPES[(flags >> 2) & 0x03];
  if (shape === undefined) throw new Error("invalid cursor shape");
  return {
    x,
    y,
    visible: (flags & 1) !== 0,
    blinking: (flags & 2) !== 0,
    shape,
  };
}

function decodeModes(reader: Reader): Modes {
  const flags = reader.varuint();
  if ((flags & ~0x1fff) !== 0) throw new Error("invalid mode flags");
  const tracking = MOUSE_TRACKING[(flags >> 8) & 0x07];
  const encoding = MOUSE_ENCODING[(flags >> 11) & 0x03];
  if (tracking === undefined || encoding === undefined) {
    throw new Error("invalid mouse mode");
  }
  return {
    alternateScreen: (flags & (1 << 0)) !== 0,
    applicationCursorKeys: (flags & (1 << 1)) !== 0,
    applicationKeypad: (flags & (1 << 2)) !== 0,
    bracketedPaste: (flags & (1 << 3)) !== 0,
    focusEvents: (flags & (1 << 4)) !== 0,
    originMode: (flags & (1 << 5)) !== 0,
    wraparound: (flags & (1 << 6)) !== 0,
    insertMode: (flags & (1 << 7)) !== 0,
    mouseTracking: tracking,
    mouseEncoding: encoding,
  };
}

function decodeColor(reader: Reader): number {
  const color = reader.varuint();
  if (
    color > MAX_RGB ||
    (color > 256 && color < RGB_FLAG)
  ) {
    throw new Error(`invalid color ${String(color)}`);
  }
  return color;
}

function decodeCell(reader: Reader): Cell {
  const flags = reader.varuint();
  if ((flags & ~CELL_FLAGS_MASK) !== 0) {
    throw new Error("invalid cell flags");
  }
  if ((flags & CELL_WIDTH_ZERO) !== 0 && (flags & CELL_WIDTH_TWO) !== 0) {
    throw new Error("invalid cell width");
  }
  const fg = (flags & CELL_FG) !== 0 ? decodeColor(reader) : DEFAULT_COLOR;
  const bg = (flags & CELL_BG) !== 0 ? decodeColor(reader) : DEFAULT_COLOR;
  const char = reader.string();
  const width =
    (flags & CELL_WIDTH_ZERO) !== 0
      ? 0
      : (flags & CELL_WIDTH_TWO) !== 0
        ? 2
        : 1;
  return { char, width, fg, bg, attrs: flags & ATTR_MASK };
}

function decodeOp(reader: Reader): ScreenOp {
  const kind = reader.byte();
  switch (kind) {
    case OP_SIZE:
      return { kind: "size", cols: reader.varuint(), rows: reader.varuint() };
    case OP_CURSOR:
      return { kind: "cursor", cursor: decodeCursor(reader) };
    case OP_MODES:
      return { kind: "modes", modes: decodeModes(reader) };
    case OP_TITLE:
      return { kind: "title", title: reader.string() };
    case OP_ROWS: {
      const row = reader.varuint();
      const runCount = reader.varuint();
      const runs = [];
      for (let at = 0; at < runCount; at++) {
        const x = reader.varuint();
        const count = reader.varuint();
        const cells: Cell[] = [];
        for (let cell = 0; cell < count; cell++) cells.push(decodeCell(reader));
        runs.push({ x, cells });
      }
      return { kind: "rows", row, runs };
    }
    case OP_SCROLL:
      return {
        kind: "scroll",
        top: reader.varuint(),
        bottom: reader.varuint(),
        n: reader.signed(),
      };
    case OP_BELL:
      return { kind: "bell" };
    default:
      throw new Error(`unknown screen op ${String(kind)}`);
  }
}

function decodeBody(reader: Reader): TerminalFrame {
  const kind = reader.byte();
  switch (kind) {
    case FRAME_SCREEN: {
      const stream = reader.varuint();
      const state = reader.varuint();
      const base = reader.varuint();
      const echoAck = reader.varuint();
      const opCount = reader.varuint();
      const ops: ScreenOp[] = [];
      for (let at = 0; at < opCount; at++) ops.push(decodeOp(reader));
      return { kind: "screen", stream, state, base, echoAck, ops };
    }
    case FRAME_ACK:
      return { kind: "ack", stream: reader.varuint(), state: reader.varuint() };
    case FRAME_INPUT:
      return {
        kind: "input",
        stream: reader.varuint(),
        seq: reader.varuint(),
        bytes: reader.bytes(reader.remaining),
      };
    default:
      throw new Error(`unknown frame kind ${String(kind)}`);
  }
}

export function decodeFrame(bytes: Uint8Array): TerminalFrame {
  const reader = new Reader(bytes);
  const header = reader.byte();
  if ((header & VERSION_MASK) !== TERMINAL_FRAME_VERSION) {
    throw new Error(`unsupported frame version ${String(header & VERSION_MASK)}`);
  }
  const body =
    (header & COMPRESSED_FLAG) !== 0
      ? inflateRawSync(reader.bytes(reader.remaining))
      : reader.bytes(reader.remaining);
  const bodyReader = new Reader(body);
  const frame = decodeBody(bodyReader);
  if (bodyReader.remaining !== 0) throw new Error("trailing bytes in frame");
  return frame;
}

export type { AckFrame, InputFrame, ScreenFrame, TerminalFrame };