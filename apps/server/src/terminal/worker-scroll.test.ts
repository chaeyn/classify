import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  applyFrame,
  createScreen,
  decodeFrame,
  encodeFrame,
  type ScreenState,
} from "@chaeyn/classify-protocol/terminal-state";
import { callMethod } from "../cli/client.js";
import {
  bootTmuxWorld,
  closeTmuxWorlds,
} from "../workers/tmux-world.test-util.js";
import { loadNodePty } from "./attach.js";
import { ScreenEmulator } from "./screen.js";
import { scriptPty } from "./script-pty.test-util.js";

afterEach(async () => {
  await closeTmuxWorlds();
});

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
  check: () => Promise<boolean> | boolean,
  what: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function agentScript(): string {
  return `#!${process.execPath}
if (process.argv[2] === "--version") { process.stdout.write("1.0.0\\n"); process.exit(0); }
if (process.argv[2] === "auth") { process.stdout.write('{"loggedIn":true}\\n'); process.exit(0); }
process.stdout.write("\\x1b[?1049h");
for (let i = 1; i <= 60; i++) process.stdout.write("WORKER-LINE-" + String(i).padStart(2, "0") + "\\r\\n");
process.stdout.write("PROMPT> ");
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", (buf) => {
  const text = buf.toString("utf8");
  if (text.includes("\\x1b[A")) { process.stdout.write("\\r\\nARROW:UP\\r\\n"); return; }
  if (text.includes("\\x1b[B")) { process.stdout.write("\\r\\nARROW:DOWN\\r\\n"); return; }
  process.stdout.write("\\r\\ngot:" + text.replace(/\\r/g, "") + "\\r\\nPROMPT> ");
});
`;
}

async function startWorker() {
  const world = await bootTmuxWorld(
    undefined,
    undefined,
    undefined,
    async () => {
      try {
        return await loadNodePty();
      } catch {
        return scriptPty;
      }
    },
  );
  const bin = world.runEnv.PATH?.split(":")[0];
  if (bin === undefined) throw new Error("no test bin");
  writeFileSync(join(bin, "claude"), agentScript(), { mode: 0o755 });
  const started = await callMethod(
    world.daemon.socketPath,
    "worker.start",
    {
      id: "wrk-scroll",
      title: "Scroll Worker",
      kind: "local-agent",
      prompt: "Say hello",
      bot: "bot-1",
      engine: "claude",
      folder: world.work,
    },
    60_000,
  );
  expect(started.status).toBe("running");
  return world;
}

async function openStateClient(port: number, path: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${String(port)}${path}`);
  let screen = createScreen(80, 24);
  socket.on("message", (data, isBinary) => {
    if (!isBinary) return;
    const bytes = Buffer.isBuffer(data)
      ? new Uint8Array(data)
      : Array.isArray(data)
        ? new Uint8Array(Buffer.concat(data))
        : new Uint8Array(data);
    const frame = decodeFrame(bytes);
    if (frame.kind !== "screen") return;
    screen = applyFrame(screen, frame);
    socket.send(
      Buffer.from(encodeFrame({ kind: "ack", stream: 0, state: frame.state })),
    );
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => {
      resolve();
    });
    socket.once("error", reject);
  });
  socket.send(JSON.stringify({ type: "resize", cols: 80, rows: 24 }));
  return {
    socket,
    text: () => screenText(screen),
    input: (text: string, seq: number) => {
      socket.send(
        Buffer.from(
          encodeFrame({
            kind: "input",
            stream: 0,
            seq,
            bytes: new TextEncoder().encode(text),
          }),
        ),
      );
    },
    scroll: (lines: number) => {
      socket.send(JSON.stringify({ type: "scroll", lines }));
    },
  };
}

async function openRawClient(port: number, path: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${String(port)}${path}`);
  const emulator = new ScreenEmulator(80, 24);
  let writing: Promise<void> = Promise.resolve();
  socket.on("message", (data, isBinary) => {
    if (!isBinary) return;
    const bytes = Buffer.isBuffer(data)
      ? new Uint8Array(data)
      : Array.isArray(data)
        ? new Uint8Array(Buffer.concat(data))
        : new Uint8Array(data);
    writing = writing.then(() => emulator.write(bytes));
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => {
      resolve();
    });
    socket.once("error", reject);
  });
  socket.send(JSON.stringify({ type: "resize", cols: 80, rows: 24 }));
  return {
    socket,
    text: async () => {
      await writing;
      return screenText(emulator.state());
    },
    input: (text: string) => {
      socket.send(Buffer.from(text, "utf8"), { binary: true });
    },
    scroll: (lines: number) => {
      socket.send(JSON.stringify({ type: "scroll", lines }));
    },
    close: () => {
      socket.close();
      emulator.dispose();
    },
  };
}

interface ScrollClient {
  readonly text: () => string | Promise<string>;
  readonly input: (text: string, seq: number) => void;
  readonly scroll: (lines: number) => void;
}

function expectScroll(client: ScrollClient, mode: "watch" | "control") {
  return async () => {
    await waitFor(async () => {
      const text = await client.text();
      return text.includes("WORKER-LINE-60") && text.includes("PROMPT>");
    }, "the live screen");
    const live = await client.text();
    expect(live).not.toContain("WORKER-LINE-25");

    client.scroll(-15);
    await waitFor(
      async () => (await client.text()).includes("WORKER-LINE-25"),
      "earlier output",
    );
    const scrolled = await client.text();
    expect(scrolled).not.toContain("ARROW:");

    if (mode === "control") {
      client.input("x", 1);
      await waitFor(
        async () => (await client.text()).includes("got:x"),
        "the typed input",
      );
      const typed = await client.text();
      expect(typed).not.toContain("ARROW:");
      expect(typed).toContain("WORKER-LINE-60");
    } else {
      client.scroll(100);
      await waitFor(async () => {
        const text = await client.text();
        return text.includes("WORKER-LINE-60") && text.includes("PROMPT>");
      }, "the live screen after scrolling back to the bottom");
      const bottom = await client.text();
      expect(bottom).not.toContain("ARROW:");
      expect(bottom).not.toContain("WORKER-LINE-25");
    }
  };
}

describe("Worker terminal scroll", () => {
  for (const path of ["state", "raw"] as const) {
    for (const mode of ["watch", "control"] as const) {
      it(`scrolls ${path} path in ${mode} without sending arrow keys`, async () => {
        const world = await startWorker();
        const opened = await callMethod(
          world.daemon.socketPath,
          path === "state" ? "terminal.openState" : "terminal.open",
          { target: { kind: "worker", id: "wrk-scroll" }, mode },
          60_000,
          world.runEnv,
        );
        if (path === "state") {
          const client = await openStateClient(world.daemon.port, opened.path);
          try {
            await expectScroll(
              {
                text: client.text,
                input: client.input,
                scroll: client.scroll,
              },
              mode,
            )();
          } finally {
            client.socket.close();
          }
          return;
        }
        const client = await openRawClient(world.daemon.port, opened.path);
        try {
          await expectScroll(
            {
              text: client.text,
              input: (text) => {
                client.input(text);
              },
              scroll: client.scroll,
            },
            mode,
          )();
        } finally {
          client.close();
        }
      });
    }
  }
});
