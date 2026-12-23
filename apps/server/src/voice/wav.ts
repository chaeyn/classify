import { VOICE_SAMPLE_RATE } from "@chaeyn/classify-protocol";

interface Pcm {
  readonly audio: Uint8Array;
  readonly rate: number;
}

export function wavHeader(dataBytes: number, rate = VOICE_SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

export function readWav(file: Buffer): Pcm {
  if (file.length < 12 || file.toString("ascii", 0, 4) !== "RIFF" || file.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("the engine did not write a WAV file");
  }
  let format: { rate: number; channels: number; bits: number; encoding: number } | undefined;
  let offset = 12;
  while (offset + 8 <= file.length) {
    const id = file.toString("ascii", offset, offset + 4);
    const size = file.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= file.length) {
      format = {
        encoding: file.readUInt16LE(body),
        channels: file.readUInt16LE(body + 2),
        rate: file.readUInt32LE(body + 4),
        bits: file.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      if (format === undefined) throw new Error("the WAV file has no format");
      if (format.encoding !== 1 || format.channels !== 1 || format.bits !== 16) {
        throw new Error("the WAV file is not 16-bit mono PCM");
      }
      const end = Math.min(file.length, body + size);
      const data = file.subarray(body, end - ((end - body) % 2));
      return { audio: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), rate: format.rate };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("the WAV file has no audio");
}
