import { describe, expect, it } from "vitest";
import { decodeFileFrame, encodeFileFrame, FILES_FRAME_END, FILES_FRAME_PULL, FILES_FRAME_PUSH, FILES_PIECE_BYTES } from "./files.js";

describe("file channel frames", () => {
  it("round-trips a pull piece, a push piece, and an end frame", () => {
    const payload = new Uint8Array([1, 2, 3]);
    expect(decodeFileFrame(encodeFileFrame(FILES_FRAME_PULL, 7, payload))).toEqual({
      kind: FILES_FRAME_PULL,
      ask: 7,
      payload,
    });
    expect(decodeFileFrame(encodeFileFrame(FILES_FRAME_PUSH, 0xffffffff, payload))).toEqual({
      kind: FILES_FRAME_PUSH,
      ask: 0xffffffff,
      payload,
    });
    expect(decodeFileFrame(encodeFileFrame(FILES_FRAME_END, 2))).toEqual({
      kind: FILES_FRAME_END,
      ask: 2,
      payload: new Uint8Array(0),
    });
  });

  it("accepts 64 KiB pieces and refuses anything larger or malformed", () => {
    const full = new Uint8Array(FILES_PIECE_BYTES);
    expect(decodeFileFrame(encodeFileFrame(FILES_FRAME_PULL, 1, full))?.payload.length).toBe(FILES_PIECE_BYTES);
    expect(() => encodeFileFrame(FILES_FRAME_PULL, 1, new Uint8Array(FILES_PIECE_BYTES + 1))).toThrow("over 64 KiB");
    expect(decodeFileFrame(new Uint8Array([1, 0]))).toBeNull();
    expect(decodeFileFrame(new Uint8Array([9, 0, 0, 0, 1]))).toBeNull();
    expect(decodeFileFrame(new Uint8Array([FILES_FRAME_PULL, 0, 0, 0, 0]))).toBeNull();
    expect(decodeFileFrame(new Uint8Array([FILES_FRAME_END, 0, 0, 0, 1, 5]))).toBeNull();
    expect(() => encodeFileFrame(FILES_FRAME_PULL, 0)).toThrow("ask number");
  });
});
