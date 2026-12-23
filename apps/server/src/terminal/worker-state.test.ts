import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  applyFrame,
  createScreen,
  decodeFrame,
  encodeFrame,
  type ScreenFrame,
  type ScreenState,
} from "@chaeyn/classify-protocol/terminal-state";
import { callMethod } from "../cli/client.js";
import {
  bootTmuxWorld,
  closeTmuxWorlds,
} from "../workers/tmux-world.test-util.js";
import { loadNodePty } from "./attach.js";
import { scriptPty } from "./script-pty.test-util.js";

afterEach(async () => {
  await closeTmuxWorlds();
});

const AGENT = `#!/bin/sh
printf 'WORKER-SCREEN-READY\\r\\n'
while IFS= read -r line; do printf 'got:%s\\r\\n' "$line"; done
`;

function screenText(screen: ScreenState): string {
  const lines: string[] = [];
  for (let row = 0; row < screen.rows; row++) {
    let line = "";
    for (let x = 0; x < screen.cols; x++)
      line += screen.cells[row * screen.cols + x]?.char ?? " ";
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}

async function waitFor(
  check: () => boolean,
  what: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("Worker terminal state sync", () => {
  it("shows a real tmux Worker screen and later diffs over terminal.openState", async () => {
    const world = await bootTmuxWorld(undefined, undefined, undefined, async () => {
      try {
        return await loadNodePty();
      } catch {
        return scriptPty;
      }
    });
    const bin = world.runEnv.PATH?.split(":")[0];
    if (bin === undefined) throw new Error("no test bin");
    writeFileSync(join(bin, "claude"), AGENT, { mode: 0o755 });
    chmodSync(join(bin, "claude"), 0o755);
    const started = await callMethod(
      world.daemon.socketPath,
      "worker.start",
      {
        id: "wrk-state",
        title: "State Worker",
        kind: "local-agent",
        prompt: "Say hello",
        bot: "bot-1",
        engine: "claude",
        folder: world.work,
      },
      60_000,
    );
    expect(started.status).toBe("running");
    const opened = await callMethod(
      world.daemon.socketPath,
      "terminal.openState",
      { target: { kind: "worker", id: "wrk-state" }, mode: "control" },
      60_000,
      world.runEnv,
    );
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(world.daemon.port)}${opened.path}`,
    );
    const frames: ScreenFrame[] = [];
    let screen = createScreen(80, 24);
    const encoder = new TextEncoder();
    socket.on("message", (data, isBinary) => {
      if (!isBinary) return;
      const bytes = Buffer.isBuffer(data)
        ? new Uint8Array(data)
        : Array.isArray(data)
          ? new Uint8Array(Buffer.concat(data))
          : new Uint8Array(data);
      const frame = decodeFrame(bytes);
      if (frame.kind !== "screen") return;
      frames.push(frame);
      screen = applyFrame(screen, frame);
      socket.send(
        Buffer.from(
          encodeFrame({ kind: "ack", stream: 0, state: frame.state }),
        ),
      );
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => {
        resolve();
      });
      socket.once("error", reject);
    });
    socket.send(JSON.stringify({ type: "resize", cols: 100, rows: 30 }));
    try {
      await waitFor(() => frames.length > 0, "the first screen frame");
      await waitFor(
        () => screenText(screen).includes("WORKER-SCREEN-READY"),
        "the Worker screen",
      );
      const before = frames.length;
      socket.send(
        Buffer.from(
          encodeFrame({
            kind: "input",
            stream: 0,
            seq: 1,
            bytes: encoder.encode("ping\r"),
          }),
        ),
      );
      await waitFor(() => frames.length > before, "a later screen diff");
      await waitFor(
        () => screenText(screen).includes("got:ping"),
        "the echoed output",
      );
      expect(frames.at(-1)?.state).toBeGreaterThan(frames[0]?.state ?? 0);
    } finally {
      socket.close();
    }
  });
});
