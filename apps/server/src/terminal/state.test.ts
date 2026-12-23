import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyFrame,
  createScreen,
  decodeFrame,
  encodeFrame,
  screenEquals,
  type ScreenFrame,
  type ScreenState,
} from "@chaeyn/classify-protocol/terminal-state";
import { ScreenEmulator } from "./screen.js";
import { createTerminalStateSession, type TerminalStateSession } from "./state.js";

const encoder = new TextEncoder();

function fakeSocket() {
  const sent: Uint8Array[] = [];
  return {
    sent,
    readyState: 1,
    send(data: Uint8Array) {
      sent.push(data);
    },
    frames() {
      return sent.map((bytes) => decodeFrame(bytes));
    },
  };
}

function screenText(screen: ScreenState): string {
  const lines: string[] = [];
  for (let row = 0; row < screen.rows; row++) {
    let line = "";
    for (let x = 0; x < screen.cols; x++) {
      line += screen.cells[row * screen.cols + x]?.char ?? " ";
    }
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}

interface Harness {
  readonly session: TerminalStateSession;
  readonly socket: ReturnType<typeof fakeSocket>;
  readonly writes: string[];
  readonly resizes: { readonly cols: number; readonly rows: number }[];
}

function harness(mode: "watch" | "control" = "control"): Harness {
  const socket = fakeSocket();
  const writes: string[] = [];
  const resizes: { cols: number; rows: number }[] = [];
  const session = createTerminalStateSession({
    socket,
    cols: 10,
    rows: 3,
    mode,
    writePty: (text) => writes.push(text),
    resizePty: (cols, rows) => resizes.push({ cols, rows }),
  });
  return { session, socket, writes, resizes };
}

function screens(socket: ReturnType<typeof fakeSocket>): ScreenFrame[] {
  return socket.frames().filter((frame): frame is ScreenFrame => frame.kind === "screen");
}

function ack(state: number): Uint8Array {
  return encodeFrame({ kind: "ack", stream: 0, state });
}

function input(seq: number, text: string): Uint8Array {
  return encodeFrame({ kind: "input", stream: 0, seq, bytes: encoder.encode(text) });
}

async function settle(session: TerminalStateSession, ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await session.idle();
  if (ms > 0) await vi.advanceTimersByTimeAsync(ms);
  await session.idle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("terminal state session", () => {
  it("sends a full initial state and then diffs against the acknowledged state", async () => {
    const h = harness();
    h.session.start();
    await settle(h.session, 50);
    const initial = screens(h.socket);
    expect(initial).toHaveLength(1);
    expect(initial[0]).toMatchObject({ state: 1, base: 0, echoAck: 0 });
    expect(initial[0]?.ops.some((op) => op.kind === "size")).toBe(true);
    let screen = applyFrame(createScreen(10, 3), initial[0] as ScreenFrame);

    h.session.message(ack(1));
    h.session.push("hello");
    await settle(h.session, 16);
    const next = screens(h.socket).at(-1);
    expect(next).toMatchObject({ state: 2, base: 1 });
    expect(next?.ops.some((op) => op.kind === "size")).toBe(false);
    screen = applyFrame(screen, next as ScreenFrame);
    expect(screenText(screen)).toContain("hello");
  });

  it("sends only the newest state after the pacing interval", async () => {
    const h = harness();
    h.session.start();
    await settle(h.session, 50);
    h.session.message(ack(1));
    h.session.push("a");
    await settle(h.session);
    await vi.advanceTimersByTimeAsync(5);
    h.session.push("b");
    await settle(h.session);
    expect(screens(h.socket)).toHaveLength(1);
    await settle(h.session, 11);
    const sent = screens(h.socket);
    expect(sent).toHaveLength(2);
    let screen = createScreen(10, 3);
    for (const frame of sent) screen = applyFrame(screen, frame);
    expect(screenText(screen)).toContain("ab");
  });

  it("resends the newest state against the last ack after the resend timeout", async () => {
    const h = harness();
    h.session.start();
    await settle(h.session, 50);
    await vi.advanceTimersByTimeAsync(20);
    h.session.message(ack(1));
    h.session.push("x");
    await settle(h.session);
    expect(screens(h.socket)).toHaveLength(2);
    await settle(h.session, 89);
    expect(screens(h.socket)).toHaveLength(2);
    await settle(h.session, 1);
    const sent = screens(h.socket);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({ state: 2, base: 1 });
  });

  it("sends a full frame when the client acks a state the server no longer keeps", async () => {
    const h = harness();
    h.session.start();
    await settle(h.session, 50);
    h.session.message(ack(1));
    h.session.push("a");
    await settle(h.session, 16);
    h.session.push("b");
    await settle(h.session, 16);
    expect(screens(h.socket).at(-1)).toMatchObject({ state: 3, base: 1 });
    h.session.message(ack(2));
    await settle(h.session);
    const last = screens(h.socket).at(-1);
    expect(last).toMatchObject({ state: 3, base: 0 });
    expect(last?.ops.some((op) => op.kind === "size")).toBe(true);
  });

  it("sends a full frame when the client acks older than the kept grid", async () => {
    const h = harness();
    h.session.start();
    await settle(h.session, 50);
    h.session.message(ack(1));
    h.session.push("a");
    await settle(h.session, 16);
    h.session.message(ack(2));
    h.session.push("b");
    await settle(h.session, 16);
    h.session.message(ack(3));
    await settle(h.session);
    h.session.message(ack(1));
    await settle(h.session);
    const last = screens(h.socket).at(-1);
    expect(last).toMatchObject({ state: 3, base: 0 });
    expect(last?.ops.some((op) => op.kind === "size")).toBe(true);
  });

  it("acknowledges input only after it has been in the pty for 50 ms", async () => {
    const h = harness();
    h.session.start();
    await settle(h.session, 50);
    h.session.message(ack(1));
    h.session.message(input(5, "x"));
    expect(h.writes).toEqual(["x"]);
    h.session.push("a");
    await settle(h.session, 16);
    expect(screens(h.socket).at(-1)).toMatchObject({ state: 2, echoAck: 0 });
    h.session.message(ack(2));
    await vi.advanceTimersByTimeAsync(60);
    h.session.push("b");
    await settle(h.session);
    expect(screens(h.socket).at(-1)).toMatchObject({ state: 3, echoAck: 5 });
  });

  it("resizes the emulator and the pty", async () => {
    const h = harness();
    h.session.start();
    h.session.resize(20, 5);
    await settle(h.session);
    const sent = screens(h.socket);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ state: 1, base: 0 });
    expect(sent[0]?.ops).toContainEqual({ kind: "size", cols: 20, rows: 5 });
    expect(h.resizes).toEqual([{ cols: 20, rows: 5 }]);
  });

  it("keeps the screen current with 5% frame loss and a 150 ms delay", async () => {
    const delivered: ScreenFrame[] = [];
    const trace: string[] = [];
    let sends = 0;
    let acks = 0;
    const socket = {
      readyState: 1,
      send(data: Uint8Array) {
        const frame = decodeFrame(data);
        if (frame.kind !== "screen") return;
        sends += 1;
        const drop = sends % 20 === 0;
        trace.push(
          `t=${String(Date.now())} send state=${String(frame.state)} base=${String(frame.base)}${drop ? " DROP" : ""}`,
        );
        if (drop) return;
        delivered.push(frame);
      },
    };
    const session = createTerminalStateSession({
      socket,
      cols: 10,
      rows: 3,
      mode: "control",
      writePty: () => undefined,
      resizePty: () => undefined,
    });
    const expected = new ScreenEmulator(10, 3);
    let client = createScreen(10, 3);
    let clientState = 0;
    let lastDelivery = 0;
    let maxGap = 0;
    const deliver = (at: number) => {
      while (delivered.length > 0) {
        const frame = delivered.shift();
        if (frame === undefined) break;
        if (frame.state <= clientState) continue;
        if (frame.base !== 0 && frame.base !== clientState) {
          trace.push(`t=${String(at)} mismatch state=${String(frame.state)} base=${String(frame.base)} client=${String(clientState)}`);
          if (clientState > 0) session.message(ack(clientState));
          continue;
        }
        client = applyFrame(client, frame);
        clientState = frame.state;
        maxGap = Math.max(maxGap, at - lastDelivery);
        lastDelivery = at;
        trace.push(`t=${String(at)} deliver state=${String(frame.state)} gap=${String(maxGap)}`);
        acks += 1;
        if (acks % 20 !== 0) session.message(ack(frame.state));
        else trace.push(`t=${String(at)} ack DROP state=${String(frame.state)}`);
      }
    };

    session.start();
    await vi.advanceTimersByTimeAsync(50);
    deliver(50);
    for (let at = 1; at <= 20; at++) {
      const chunk = `line ${String(at)}\r\n`;
      session.push(chunk);
      const writing = expected.write(chunk);
      await vi.advanceTimersByTimeAsync(0);
      await writing;
      await vi.advanceTimersByTimeAsync(150);
      deliver(50 + at * 150);
    }
    await vi.advanceTimersByTimeAsync(1000);
    deliver(50 + 20 * 150 + 1000);

    expect(sends).toBeGreaterThan(20);
    expect(maxGap, trace.join("\n")).toBeLessThanOrEqual(500);
    expect(screenEquals(client, expected.state()), trace.join("\n")).toBe(true);
    expected.dispose();
  });

  it("ignores input in watch mode", async () => {
    const h = harness("watch");
    h.session.start();
    await settle(h.session, 50);
    h.session.message(input(1, "x"));
    expect(h.writes).toEqual([]);
  });
});