export const FILES_PIECE_BYTES = 64 * 1024;
const FILES_FRAME_HEADER_BYTES = 5;
export const FILES_FRAME_PULL = 1;
export const FILES_FRAME_PUSH = 2;
export const FILES_FRAME_END = 3;
const MAX_ASK = 0xffffffff;

type FileFrameKind = typeof FILES_FRAME_PULL | typeof FILES_FRAME_PUSH | typeof FILES_FRAME_END;

export interface FileFrame {
  readonly kind: FileFrameKind;
  readonly ask: number;
  readonly payload: Uint8Array;
}

export function encodeFileFrame(kind: FileFrameKind, ask: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (!Number.isInteger(ask) || ask < 1 || ask > MAX_ASK) throw new Error("connect: a file frame needs an ask number");
  if (kind !== FILES_FRAME_END && payload.length > FILES_PIECE_BYTES) {
    throw new Error("connect: a file piece is over 64 KiB");
  }
  const frame = new Uint8Array(FILES_FRAME_HEADER_BYTES + payload.length);
  frame[0] = kind;
  new DataView(frame.buffer).setUint32(1, ask, false);
  frame.set(payload, FILES_FRAME_HEADER_BYTES);
  return frame;
}

export function decodeFileFrame(data: Uint8Array): FileFrame | null {
  if (data.length < FILES_FRAME_HEADER_BYTES) return null;
  const kind = data[0];
  if (kind !== FILES_FRAME_PULL && kind !== FILES_FRAME_PUSH && kind !== FILES_FRAME_END) return null;
  const ask = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, false);
  if (ask === 0) return null;
  const payload = data.subarray(FILES_FRAME_HEADER_BYTES);
  if (kind !== FILES_FRAME_END && payload.length > FILES_PIECE_BYTES) return null;
  if (kind === FILES_FRAME_END && payload.length > 0) return null;
  return { kind, ask, payload };
}
