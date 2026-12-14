import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyFrame } from "./apply.js";
import { diffScreens } from "./diff.js";
import { decodeFrame, encodeFrame } from "./encoding.js";
import {
  createScreen,
  screenEquals,
  type ScreenFrame,
  type ScreenState,
} from "./model.js";
import {
  ReferenceTerminal,
  describeDifference,
} from "./reference.test-util.js";

interface Recording {
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
  readonly chunks: readonly string[];
}

function load(name: string): Recording {
  const url = new URL(`../../fixtures/terminal-state/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as Recording;
}

async function replay(recording: Recording): Promise<{
  rawBytes: number;
  frameBytes: number;
  scrolls: number;
  states: number;
}> {
  const reference = new ReferenceTerminal(recording.cols, recording.rows);
  let previous: ScreenState | null = null;
  let client = createScreen(recording.cols, recording.rows);
  let rawBytes = 0;
  let frameBytes = 0;
  let scrolls = 0;
  try {
    for (const [index, encoded] of recording.chunks.entries()) {
      const chunk = Buffer.from(encoded, "base64");
      await reference.write(chunk);
      const next = reference.state();
      const ops = diffScreens(previous, next);
      if (ops.some((op) => op.kind === "scroll")) scrolls++;
      const frame: ScreenFrame = {
        kind: "screen",
        stream: 1,
        state: index + 1,
        base: previous === null ? 0 : index,
        echoAck: 0,
        ops,
      };
      const bytes = encodeFrame(frame);
      const decoded = decodeFrame(bytes);
      if (decoded.kind !== "screen") throw new Error("expected a screen frame");
      client = applyFrame(client, decoded);
      if (!screenEquals(client, next)) {
        throw new Error(
          `${recording.name} state ${String(index + 1)}: ${describeDifference(next, client)}`,
        );
      }
      previous = next;
      rawBytes += chunk.length;
      frameBytes += bytes.length;
    }
  } finally {
    reference.dispose();
  }
  return {
    rawBytes,
    frameBytes,
    scrolls,
    states: recording.chunks.length,
  };
}

describe("terminal fixtures", () => {
  for (const name of ["redraw", "scroll"]) {
    it(`replays the ${name} recording into the same screen at every state`, async () => {
      const recording = load(name);
      const result = await replay(recording);
      const ratio = (result.frameBytes / result.rawBytes) * 100;
      console.log(
        `${name}: ${String(result.states)} states, raw ${String(result.rawBytes)} bytes, frames ${String(result.frameBytes)} bytes (${ratio.toFixed(1)}%), scroll frames ${String(result.scrolls)}`,
      );
      if (name === "redraw") {
        expect(result.frameBytes).toBeLessThanOrEqual(result.rawBytes * 0.2);
      }
      if (name === "scroll") {
        expect(result.scrolls).toBeGreaterThan(0);
      }
    });
  }
});