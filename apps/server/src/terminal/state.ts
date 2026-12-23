import { StringDecoder } from "node:string_decoder";
import {
  decodeFrame,
  diffScreens,
  encodeFrame,
  screenEquals,
  type ScreenState,
} from "@chaeyn/classify-protocol/terminal-state";
import { ScreenEmulator } from "./screen.js";

const STREAM = 0;
const MIN_INTERVAL_MS = 16;
const MAX_INTERVAL_MS = 250;
const RELAY_MIN_INTERVAL_MS = 50;
const DEFAULT_SRTT_MS = 100;
const ECHO_DELAY_MS = 50;
const INITIAL_STATE_MS = 50;
const SOCKET_OPEN = 1;

interface StateSocket {
  readonly readyState: number;
  send(data: Uint8Array, options: { readonly binary: true }): void;
}

interface TerminalStateOptions {
  readonly socket: StateSocket;
  readonly cols: number;
  readonly rows: number;
  readonly mode: "watch" | "control";
  readonly relay?: boolean;
  readonly now?: () => number;
  readonly writePty: (text: string) => void;
  readonly resizePty: (cols: number, rows: number) => void;
  readonly onTyped?: (text: string) => void;
}

export interface TerminalStateSession {
  start(): void;
  push(chunk: string): void;
  resize(cols: number, rows: number): void;
  message(bytes: Uint8Array): void;
  idle(): Promise<void>;
  close(): void;
}

interface SentState {
  readonly state: number;
  readonly screen: ScreenState;
  readonly at: number;
}

interface AckedState {
  readonly state: number;
  readonly screen: ScreenState;
}

export function createTerminalStateSession(
  options: TerminalStateOptions,
): TerminalStateSession {
  const now = options.now ?? Date.now;
  const emulator = new ScreenEmulator(options.cols, options.rows);
  const decoder = new StringDecoder("utf8");
  let latest = emulator.state();
  let stateNo = 0;
  let latestEchoAck = 0;
  let echoAck = 0;
  let dirty = false;
  let started = false;
  let closed = false;
  let lastSent: SentState | null = null;
  let lastAcked: AckedState | null = null;
  let forceFull = false;
  let srtt: number | null = null;
  let lastSendAt: number | null = null;
  let sendTimer: ReturnType<typeof setTimeout> | null = null;
  let resendTimer: ReturnType<typeof setTimeout> | null = null;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let pending: Promise<void> = Promise.resolve();
  let inputLog: { readonly seq: number; readonly at: number }[] = [];

  const clearTimer = (timer: ReturnType<typeof setTimeout> | null): void => {
    if (timer !== null) clearTimeout(timer);
  };

  const intervalMs = (): number => {
    const base = srtt ?? DEFAULT_SRTT_MS;
    const interval = Math.min(
      MAX_INTERVAL_MS,
      Math.max(MIN_INTERVAL_MS, base / 2),
    );
    return options.relay === true
      ? Math.max(RELAY_MIN_INTERVAL_MS, interval)
      : interval;
  };

  const captureEcho = (at: number): number => {
    const cutoff = at - ECHO_DELAY_MS;
    while (inputLog.length > 0 && (inputLog[0]?.at ?? Infinity) <= cutoff) {
      const entry = inputLog.shift();
      if (entry !== undefined && entry.seq > echoAck) echoAck = entry.seq;
    }
    return echoAck;
  };

  const sendCurrent = (): void => {
    if (closed || !started) return;
    if (sendTimer !== null) {
      clearTimeout(sendTimer);
      sendTimer = null;
    }
    if (stateNo === 0) {
      stateNo = 1;
      latest = emulator.state();
      latestEchoAck = captureEcho(now());
    }
    const acked = lastAcked;
    const base = !forceFull && acked !== null ? acked.screen : null;
    const baseState = !forceFull && acked !== null ? acked.state : 0;
    const ops = diffScreens(base, latest);
    if (ops.length === 0 && !dirty) return;
    const frame = {
      kind: "screen" as const,
      stream: STREAM,
      state: stateNo,
      base: baseState,
      echoAck: latestEchoAck,
      ops,
    };
    if (options.socket.readyState === SOCKET_OPEN) {
      options.socket.send(encodeFrame(frame), { binary: true });
    }
    const at = now();
    lastSent = { state: stateNo, screen: latest, at };
    lastSendAt = at;
    dirty = false;
    forceFull = false;
    scheduleResend();
  };

  const scheduleResend = (): void => {
    clearTimer(resendTimer);
    const base = srtt ?? DEFAULT_SRTT_MS;
    resendTimer = setTimeout(() => {
      resendTimer = null;
      if (closed || !started || lastSent === null) return;
      if (lastAcked !== null && lastAcked.state >= lastSent.state) return;
      sendCurrent();
    }, base * 2 + ECHO_DELAY_MS);
  };

  const maybeSend = (): void => {
    if (closed || !started || !dirty) return;
    if (lastSendAt === null) {
      sendCurrent();
      return;
    }
    const elapsed = now() - lastSendAt;
    const interval = intervalMs();
    if (elapsed >= interval) {
      sendCurrent();
      return;
    }
    if (sendTimer === null) {
      sendTimer = setTimeout(() => {
        sendTimer = null;
        sendCurrent();
      }, interval - elapsed);
    }
  };

  const markDirty = (): void => {
    const next = emulator.state();
    if (screenEquals(next, latest)) return;
    latest = next;
    stateNo += 1;
    latestEchoAck = captureEcho(now());
    dirty = true;
  };

  const ensureStarted = (): boolean => {
    if (started) return false;
    started = true;
    clearTimer(initialTimer);
    initialTimer = null;
    return true;
  };

  const onAck = (stream: number, state: number): void => {
    if (stream !== STREAM) return;
    if (lastSent === null || state > lastSent.state) return;
    if (lastAcked !== null && state === lastAcked.state) return;
    if (lastAcked !== null && state < lastAcked.state) {
      lastAcked = null;
      forceFull = true;
      clearTimer(resendTimer);
      resendTimer = null;
      sendCurrent();
      return;
    }
    if (state === lastSent.state) {
      const rtt = Math.max(0, now() - lastSent.at);
      srtt = srtt === null ? rtt : srtt * 0.875 + rtt * 0.125;
      lastAcked = { state: lastSent.state, screen: lastSent.screen };
      forceFull = false;
    } else {
      lastAcked = null;
      forceFull = true;
    }
    clearTimer(resendTimer);
    resendTimer = null;
    if (forceFull) sendCurrent();
    else if (dirty) maybeSend();
  };

  const onInput = (stream: number, seq: number, bytes: Uint8Array): void => {
    if (stream !== STREAM || options.mode !== "control") return;
    const text = decoder.write(Buffer.from(bytes));
    if (text === "") return;
    options.onTyped?.(text);
    options.writePty(text);
    inputLog.push({ seq, at: now() });
  };

  return {
    start() {
      if (started || closed) return;
      initialTimer = setTimeout(() => {
        initialTimer = null;
        if (closed || started) return;
        ensureStarted();
        sendCurrent();
      }, INITIAL_STATE_MS);
    },
    push(chunk) {
      if (closed) return;
      pending = pending
        .then(() => emulator.write(chunk))
        .then(() => {
          if (closed) return;
          ensureStarted();
          markDirty();
          maybeSend();
        });
    },
    resize(cols, rows) {
      if (closed) return;
      emulator.resize(cols, rows);
      options.resizePty(cols, rows);
      const first = ensureStarted();
      markDirty();
      if (first) sendCurrent();
      else maybeSend();
    },
    message(bytes) {
      if (closed) return;
      let frame;
      try {
        frame = decodeFrame(bytes);
      } catch {
        return;
      }
      if (frame.kind === "ack") {
        onAck(frame.stream, frame.state);
        return;
      }
      if (frame.kind === "input") {
        onInput(frame.stream, frame.seq, frame.bytes);
      }
    },
    idle() {
      return pending;
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimer(sendTimer);
      clearTimer(resendTimer);
      clearTimer(initialTimer);
      sendTimer = null;
      resendTimer = null;
      initialTimer = null;
      inputLog = [];
      emulator.dispose();
    },
  };
}