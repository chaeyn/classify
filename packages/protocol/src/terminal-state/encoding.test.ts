import { describe, expect, it } from "vitest";
import {
  COMPRESSION_THRESHOLD,
  TERMINAL_FRAME_VERSION,
  decodeFrame,
  encodeFrame,
} from "./encoding.js";
import {
  CELL_ATTR,
  DEFAULT_CELL,
  paletteColor,
  rgbColor,
  type Cell,
  type ScreenFrame,
} from "./model.js";

function cell(partial: Partial<Cell>): Cell {
  return { ...DEFAULT_CELL, ...partial };
}

describe("terminal frame encoding", () => {
  it("round-trips every op, cell attribute, color, and large counter", () => {
    const frame: ScreenFrame = {
      kind: "screen",
      stream: 2 ** 33 + 7,
      state: 2 ** 32 + 5,
      base: 2 ** 32,
      echoAck: 2 ** 40,
      ops: [
        { kind: "size", cols: 120, rows: 40 },
        {
          kind: "cursor",
          cursor: {
            x: 119,
            y: 39,
            visible: false,
            blinking: false,
            shape: "bar",
          },
        },
        {
          kind: "modes",
          modes: {
            alternateScreen: true,
            applicationCursorKeys: true,
            applicationKeypad: true,
            bracketedPaste: true,
            mouseTracking: "any",
            mouseEncoding: "sgrPixels",
            focusEvents: true,
            originMode: true,
            wraparound: false,
            insertMode: true,
          },
        },
        { kind: "title", title: "build — 한글 🦊" },
        {
          kind: "rows",
          row: 3,
          runs: [
            {
              x: 0,
              cells: [
                cell({ char: "A", attrs: CELL_ATTR.bold | CELL_ATTR.underline }),
                cell({ char: "한", width: 2, fg: paletteColor(196), bg: rgbColor(1, 2, 3) }),
                cell({ char: "", width: 0 }),
                cell({ char: "🦊", width: 2, fg: rgbColor(255, 128, 0), attrs: CELL_ATTR.inverse }),
              ],
            },
          ],
        },
        { kind: "scroll", top: 2, bottom: 30, n: -3 },
        { kind: "bell" },
      ],
    };
    expect(decodeFrame(encodeFrame(frame))).toEqual(frame);
  });

  it("keeps small frames uncompressed and compresses large ones", () => {
    const small = encodeFrame({ kind: "ack", stream: 1, state: 2 });
    expect(small[0]).toBe(TERMINAL_FRAME_VERSION);
    expect(small.length).toBeLessThanOrEqual(COMPRESSION_THRESHOLD);

    const large = encodeFrame({
      kind: "screen",
      stream: 1,
      state: 1,
      base: 0,
      echoAck: 0,
      ops: [
        { kind: "size", cols: 200, rows: 60 },
        ...Array.from({ length: 60 }, (_, row) => ({
          kind: "rows" as const,
          row,
          runs: [
            {
              x: 0,
              cells: Array.from({ length: 200 }, (_, x) =>
                cell({
                  char: String.fromCharCode(33 + ((x + row) % 90)),
                  fg: paletteColor((x + row) % 256),
                }),
              ),
            },
          ],
        })),
      ],
    });
    expect(large[0]).toBe(TERMINAL_FRAME_VERSION | 0x80);
    const decoded = decodeFrame(large);
    expect(decoded.kind).toBe("screen");
    if (decoded.kind === "screen") {
      expect(decoded.ops).toHaveLength(61);
      expect(decoded.ops[1]).toMatchObject({ kind: "rows", row: 0 });
    }
  });

  it("round-trips input bytes including binary values", () => {
    const frame = {
      kind: "input" as const,
      stream: 9,
      seq: 123456,
      bytes: Uint8Array.from([0, 1, 2, 127, 128, 255]),
    };
    expect(decodeFrame(encodeFrame(frame))).toEqual(frame);
  });

  it("rejects an unknown version and truncated frames", () => {
    expect(() => decodeFrame(Uint8Array.from([2, 1]))).toThrow(/version/);
    const valid = encodeFrame({ kind: "ack", stream: 1, state: 1 });
    expect(() => decodeFrame(valid.slice(0, valid.length - 1))).toThrow();
    expect(() => decodeFrame(Uint8Array.from([1]))).toThrow();
  });
});